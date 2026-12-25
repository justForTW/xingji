use crate::error::{AppError, Result};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// 适配器规范化事件（事件级流式，无 token 级，见 DECISION-001）。
#[derive(Debug, Clone)]
pub enum CarrierEvent {
    Status(String),
    ToolCall { id: String, tool: String, args: Value },
    Message { role: String, content: String },
    Citation { file_id: Option<i64>, version_id: Option<i64>, locator: String },
    Error(String),
    Done { final_response: String },
}

/// 载体抽象：真实 npm-vendor 载体（ProcessCarrier）或测试 mock 均实现之。
pub trait Carrier: Send {
    /// boot/initialize；失败必须返回 Err（失败关闭）。
    fn boot(&mut self) -> Result<()>;
    fn prompt(&mut self, session_id: &str, input: &str) -> Result<()>;
    /// 取下一个事件；None 表示本轮结束。
    fn next_event(&mut self) -> Result<Option<CarrierEvent>>;
    fn tool_result(&mut self, call_id: &str, result: Value) -> Result<()>;
    /// 终止本轮（真实载体=杀子进程）。
    fn cancel(&mut self);
}

/// 解析 newline-delimited JSON-RPC 帧为规范事件（session.event / session.status）。
pub fn parse_frame(line: &str) -> Result<Option<CarrierEvent>> {
    let line = line.trim();
    if line.is_empty() {
        return Ok(None);
    }
    let v: Value = serde_json::from_str(line)
        .map_err(|e| AppError::Internal(format!("协议帧解析失败：{e}")))?;
    let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
    match method {
        "session.event" => {
            let ev = v
                .get("params")
                .and_then(|p| p.get("event"))
                .ok_or_else(|| AppError::Internal("session.event 缺少 event".into()))?;
            let ty = ev.get("type").and_then(|t| t.as_str()).unwrap_or("");
            let s = |k: &str| ev.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            Ok(match ty {
                "status" => Some(CarrierEvent::Status(s("status"))),
                "tool_call" => Some(CarrierEvent::ToolCall {
                    id: s("id"),
                    tool: s("tool"),
                    args: ev.get("args").cloned().unwrap_or_else(|| json!({})),
                }),
                "message" => Some(CarrierEvent::Message { role: s("role"), content: s("content") }),
                "citation" => Some(CarrierEvent::Citation {
                    file_id: ev.get("fileId").and_then(|x| x.as_i64()),
                    version_id: ev.get("versionId").and_then(|x| x.as_i64()),
                    locator: s("locator"),
                }),
                "error" => Some(CarrierEvent::Error(s("message"))),
                "done" => Some(CarrierEvent::Done { final_response: s("finalResponse") }),
                _ => None,
            })
        }
        "session.status" => {
            let status = v
                .get("params")
                .and_then(|p| p.get("status"))
                .and_then(|s| s.as_str())
                .unwrap_or("");
            Ok(Some(CarrierEvent::Status(status.to_string())))
        }
        _ => Ok(None),
    }
}

/// Rust 直连 npm-vendor 载体：子进程 JSON-RPC stdio。路径可配置（生产作 sidecar 资源）。
/// 真实协议帧映射/MCP 工具桥接的细节在集成阶段对齐 spike；此处实现启动/往返/停止/失败关闭骨架。
pub struct ProcessCarrier {
    wrapper_path: String,
    profile: String,
    home: String,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    stdout: Option<BufReader<ChildStdout>>,
    next_id: u64,
    cancelled: Arc<AtomicBool>,
}

impl ProcessCarrier {
    pub fn new(wrapper_path: String, profile: String, home: String, cancelled: Arc<AtomicBool>) -> Self {
        ProcessCarrier {
            wrapper_path,
            profile,
            home,
            child: None,
            stdin: None,
            stdout: None,
            next_id: 1,
            cancelled,
        }
    }

    fn send(&mut self, value: Value) -> Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| AppError::Internal("载体未启动".into()))?;
        let line = serde_json::to_string(&value).map_err(|e| AppError::Internal(e.to_string()))?;
        stdin.write_all(line.as_bytes()).map_err(AppError::Io)?;
        stdin.write_all(b"\n").map_err(AppError::Io)?;
        stdin.flush().map_err(AppError::Io)?;
        Ok(())
    }

    fn request(&mut self, method: &str, params: Value) -> Result<u64> {
        let id = self.next_id;
        self.next_id += 1;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        Ok(id)
    }
}

impl Carrier for ProcessCarrier {
    fn boot(&mut self) -> Result<()> {
        let mut child = Command::new(&self.wrapper_path)
            .arg("--profile")
            .arg(&self.profile)
            .env("DSH_HOME", &self.home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| AppError::Internal(format!("载体启动失败（失败关闭）：{e}")))?;
        self.stdin = child.stdin.take();
        self.stdout = child.stdout.take().map(BufReader::new);
        self.child = Some(child);
        // initialize（provider/model 等由受控 profile + 环境变量提供）
        self.request("initialize", json!({ "capabilities": {} }))?;
        // 读到首个响应/事件即视为 boot 成功；EOF/错误 → 失败关闭
        let mut line = String::new();
        let reader = self.stdout.as_mut().ok_or_else(|| AppError::Internal("无 stdout".into()))?;
        match reader.read_line(&mut line) {
            Ok(0) => Err(AppError::Internal("载体 boot 即退出（失败关闭）".into())),
            Ok(_) => Ok(()),
            Err(e) => Err(AppError::Internal(format!("载体 boot 读取失败（失败关闭）：{e}"))),
        }
    }

    fn prompt(&mut self, session_id: &str, input: &str) -> Result<()> {
        self.request("session/prompt", json!({ "sessionId": session_id, "input": input }))?;
        Ok(())
    }

    fn next_event(&mut self) -> Result<Option<CarrierEvent>> {
        loop {
            if self.cancelled.load(Ordering::Relaxed) {
                return Ok(None);
            }
            let mut line = String::new();
            let reader = match self.stdout.as_mut() {
                Some(r) => r,
                None => return Ok(None),
            };
            let n = reader.read_line(&mut line).map_err(AppError::Io)?;
            if n == 0 {
                return Ok(None); // EOF：本轮结束
            }
            if let Some(ev) = parse_frame(&line)? {
                return Ok(Some(ev));
            }
        }
    }

    fn tool_result(&mut self, call_id: &str, result: Value) -> Result<()> {
        // 工具结果回灌（真实 MCP 桥接在集成阶段对齐）
        self.send(json!({
            "jsonrpc": "2.0",
            "method": "session/tool-result",
            "params": { "callId": call_id, "result": result },
        }))
    }

    fn cancel(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
        }
    }
}

impl Drop for ProcessCarrier {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}