use crate::error::{AppError, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Windows：隐藏控制台窗口（CREATE_NO_WINDOW）。载体在 Windows 上是
/// `dsh-node-wrapper.cmd`（cmd.exe 启动 node-vendor）；不隐藏会弹出一个 cmd.exe 窗口，
/// 用户关闭该窗口会杀掉 Node 载体 → 对话失败。DSH 的 MCP 子进程自身已 windowsHide。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
fn hide_console_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
}
#[cfg(not(windows))]
fn hide_console_window(_cmd: &mut Command) {}

/// 结束载体进程树：Windows 下 child 是 cmd.exe 壳，node 子进程需 `/T` 一并结束，
/// 否则取消/结束时可能残留 node 进程。其他平台直接 kill。
fn terminate_carrier(child: &mut Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let pid = child.id().to_string();
        let _ = Command::new("taskkill")
            .args(["/PID", pid.as_str(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// 适配器规范化事件（事件级流式，无 token 级，见 DECISION-001）。
#[derive(Debug, Clone)]
pub enum CarrierEvent {
    Status(String),
    ToolCall { id: String, tool: String, args: Value },
    ToolResult { call_id: String, is_error: bool, text: String },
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
    /// 工具是否由适配器本地执行（mock=true）；真实载体经 MCP 由 DSH 执行（false）。
    fn executes_tools_locally(&self) -> bool;
}

/// 解析规范化（mock/测试）协议帧。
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

/// 从 assistant/message 的 data 中提取文本（data.message.content[] 或 data.content[]）。
fn message_text(data: &Value) -> String {
    let content = data
        .get("message")
        .and_then(|m| m.get("content"))
        .or_else(|| data.get("content"));
    content_text(content)
}

fn content_text(content: Option<&Value>) -> String {
    match content.and_then(|c| c.as_array()) {
        Some(blocks) => blocks
            .iter()
            .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
            .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        None => String::new(),
    }
}

/// 解析真实 DSH JSON-RPC 帧（session.event 的 assistant/message、tool/call、tool/result、turn/end；
/// session.status）。对齐 spikes/harness SDK 协议。
pub fn parse_dsh_frame(line: &str) -> Result<Option<CarrierEvent>> {
    let line = line.trim();
    if line.is_empty() {
        return Ok(None);
    }
    let v: Value = serde_json::from_str(line)
        .map_err(|e| AppError::Internal(format!("协议帧解析失败：{e}")))?;
    let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
    match method {
        "session.event" => {
            let ev = match v.get("params").and_then(|p| p.get("event")) {
                Some(e) => e,
                None => return Ok(None),
            };
            let ty = ev.get("type").and_then(|t| t.as_str()).unwrap_or("");
            let data = ev.get("data").cloned().unwrap_or_else(|| json!({}));
            Ok(match ty {
                "assistant/message" => Some(CarrierEvent::Message {
                    role: "assistant".to_string(),
                    content: message_text(&data),
                }),
                "tool/call" => {
                    // 真实协议 arguments 为 JSON 字符串，需解析
                    let args_raw = data.get("arguments").cloned().unwrap_or_else(|| json!({}));
                    let args = match args_raw.as_str() {
                        Some(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
                        None => args_raw,
                    };
                    Some(CarrierEvent::ToolCall {
                        id: data.get("callId").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                        tool: data.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                        args,
                    })
                }
                "tool/result" => {
                    let msg = data.get("message").cloned().unwrap_or_else(|| json!({}));
                    Some(CarrierEvent::ToolResult {
                        call_id: msg.get("callId").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                        is_error: msg.get("isError").and_then(|x| x.as_bool()).unwrap_or(false),
                        text: content_text(msg.get("content")),
                    })
                }
                _ => None, // turn/end、agent/inbox/spliced 等：等待 session.status idle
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

/// 真实载体启动配置。
pub struct CarrierConfig {
    pub wrapper_path: String,
    pub profile: String,
    pub home: String,
    pub cwd: String,
    pub provider: String,
    pub model: String,
    pub max_tokens: i64,
    pub patches: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// Rust 直连 npm-vendor 载体：子进程 newline-delimited JSON-RPC stdio。
/// initialize → (session/resume) → session/query → 读 session.event/session.status 至 idle；cancel=杀子进程；失败关闭。
pub struct ProcessCarrier {
    config: CarrierConfig,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    rx: Option<std::sync::mpsc::Receiver<String>>,
    next_id: u64,
    cancelled: Arc<AtomicBool>,
    last_text: String,
    call_tools: HashMap<String, String>,
}

/// 单帧读取超时（秒）：大于 MCP toolCallTimeoutMs(60s)，载体挂起不永久阻塞本轮（失败关闭）。
const READ_TIMEOUT_SECS: u64 = 120;

impl ProcessCarrier {
    pub fn new(config: CarrierConfig, cancelled: Arc<AtomicBool>) -> Self {
        ProcessCarrier {
            config,
            child: None,
            stdin: None,
            rx: None,
            next_id: 1,
            cancelled,
            last_text: String::new(),
            call_tools: HashMap::new(),
        }
    }

    /// 从读线程取一帧：Ok(Some)=帧，Ok(None)=EOF/断开，Err=超时（失败关闭）。
    fn recv_line(&mut self) -> Result<Option<String>> {
        let rx = match self.rx.as_ref() {
            Some(r) => r,
            None => return Ok(None),
        };
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(READ_TIMEOUT_SECS);
        loop {
            if self.cancelled.load(Ordering::Relaxed) {
                return Ok(None);
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err(AppError::Internal("载体读取超时".into()));
            }
            match rx.recv_timeout(remaining.min(std::time::Duration::from_millis(100))) {
                Ok(line) => return Ok(Some(line)),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Ok(None),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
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

    /// 读到指定 id 的响应；期间的通知帧忽略。EOF/错误/超时 → 失败关闭。
    fn read_response(&mut self, id: u64) -> Result<Value> {
        loop {
            if self.cancelled.load(Ordering::Relaxed) {
                return Err(AppError::Internal("已取消".into()));
            }
            let line = match self.recv_line()? {
                Some(l) => l,
                None => return Err(AppError::Internal("载体提前退出（失败关闭）".into())),
            };
            let v: Value = match serde_json::from_str(line.trim()) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if v.get("id").and_then(|i| i.as_u64()) == Some(id) {
                if let Some(err) = v.get("error") {
                    return Err(AppError::Internal(format!("载体返回错误（失败关闭）：{err}")));
                }
                return Ok(v.get("result").cloned().unwrap_or_else(|| json!({})));
            }
        }
    }
}

impl Carrier for ProcessCarrier {
    fn boot(&mut self) -> Result<()> {
        let mut cmd = Command::new(&self.config.wrapper_path);
        cmd.arg("--profile").arg(&self.config.profile);
        for p in &self.config.patches {
            cmd.arg("--patch").arg(p);
        }
        cmd.env("DSH_HOME", &self.config.home);
        for (k, v) in &self.config.env {
            cmd.env(k, v);
        }
        if !self.config.cwd.is_empty() {
            cmd.current_dir(&self.config.cwd);
        }
        // v0.5.4：Windows 隐藏载体 cmd 窗口（否则 AI 对话弹 cmd.exe，关闭即对话失败）。
        hide_console_window(&mut cmd);
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| AppError::Internal(format!("载体启动失败（失败关闭）：{e}")))?;
        self.stdin = child.stdin.take();
        // 读线程：stdout 行 → channel；主线程 recv_timeout 避免永久阻塞。
        if let Some(out) = child.stdout.take() {
            let (tx, rx) = std::sync::mpsc::channel::<String>();
            std::thread::spawn(move || {
                let reader = BufReader::new(out);
                for line in reader.lines() {
                    match line {
                        Ok(l) => { if tx.send(l).is_err() { break; } }
                        Err(_) => break,
                    }
                }
            });
            self.rx = Some(rx);
        }
        self.child = Some(child);

        let id = self.request(
            "initialize",
            json!({
                "cwd": self.config.cwd,
                "provider": self.config.provider,
                "model": self.config.model,
                "maxTokens": self.config.max_tokens,
            }),
        )?;
        self.read_response(id)?;
        Ok(())
    }

    fn prompt(&mut self, session_id: &str, input: &str) -> Result<()> {
        // v0.5.2 修复：每轮对话都会启动新的载体进程。对**已持久化**的会话，
        // `session/query` 在 DSH 内会走 `agents.create({sessionId})`，从而报
        // `SessionAlreadyExistsError: session "<id>" already exists`（第二轮/重启后续聊必现）。
        // 正确姿势：先 `session/resume` 恢复持久化会话，再 `session/query` 投递本轮输入。
        // 新会话 resume 会返回“不存在”错误（DSH 明确不会创建替代会话），忽略即可，
        // 随后的 `session/query` 会正常创建新会话；resume 失败不会阻断 query。
        let rid = self.request("session/resume", json!({ "sessionId": session_id }))?;
        let _ = self.read_response(rid); // 新会话：not found（忽略）；已存在：已恢复到内存
        let id = self.request(
            "session/query",
            json!({
                "sessionId": session_id,
                "contentBlocks": [{ "type": "text", "text": input }],
            }),
        )?;
        self.read_response(id)?;
        Ok(())
    }

    fn next_event(&mut self) -> Result<Option<CarrierEvent>> {
        loop {
            if self.cancelled.load(Ordering::Relaxed) {
                return Ok(None);
            }
            let line = match self.recv_line()? {
                Some(l) => l,
                None => return Ok(None), // EOF：本轮结束
            };
            if let Some(ev) = parse_dsh_frame(&line)? {
                match ev {
                    CarrierEvent::Status(ref s) if s == "idle" => {
                        return Ok(Some(CarrierEvent::Done { final_response: self.last_text.clone() }));
                    }
                    CarrierEvent::Message { ref content, .. } => {
                        self.last_text = content.clone();
                        return Ok(Some(ev));
                    }
                    CarrierEvent::ToolCall { ref id, ref tool, .. } => {
                        self.call_tools.insert(id.clone(), tool.clone());
                        return Ok(Some(ev));
                    }
                    CarrierEvent::ToolResult { ref call_id, .. } => {
                        // 关联工具名（供引用推导/记录）
                        let _ = self.call_tools.get(call_id);
                        return Ok(Some(ev));
                    }
                    other => return Ok(Some(other)),
                }
            }
        }
    }

    fn tool_result(&mut self, _call_id: &str, _result: Value) -> Result<()> {
        // 真实载体：工具经 MCP 由 DSH 执行，结果自动回灌模型；适配器无需回灌。
        Ok(())
    }

    fn cancel(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
        // take 后置空：进程树已结束，Drop 不再对旧 pid 重复 taskkill（避免 pid 复用误杀）。
        if let Some(mut child) = self.child.take() {
            terminate_carrier(&mut child);
        }
    }

    fn executes_tools_locally(&self) -> bool {
        false
    }
}

impl Drop for ProcessCarrier {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            terminate_carrier(child);
        }
    }
}

/// 生成受控 profile patch 栈（pi-ai 供应商 + MCP stdio 桥接 + 禁 Shell/文件工具 + 沙箱 read-only
/// + initialize 等待 MCP 首连）。写入 home 目录，返回 patch 文件路径。对齐 spike-harness 实测配方。
pub fn build_controlled_patches(
    home: &str,
    mcp_bin: &str,
    db_path: &str,
    provider: &str,
    base_url: &str,
    model_key: &str,
    api_key_env: &str,
) -> Result<Vec<String>> {
    std::fs::create_dir_all(home).map_err(AppError::Io)?;
    let provider_patch = format!(
        "- insert:\n    - id: llm-pi-ai\n      name: '@deepseek-ai/dsh-llm-pi-ai'\n      config:\n        providers:\n          {provider}:\n            apiKeyEnv: {api_key_env}\n            api: openai-completions\n            baseURL: {base_url}\n            models:\n              - id: {model_key}\n"
    );
    // JSON string literals are also valid YAML scalars, including Windows paths.
    let mcp_bin = json!(mcp_bin);
    let db_path = json!(db_path);
    let controlled_patch = format!(
        "- insert:\n    - id: mcp-business\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: business\n        transport: stdio\n        command: {mcp_bin}\n        args: []\n        env:\n          XINGJI_DB_PATH: {db_path}\n          XINGJI_CHAT_SCOPE: !!js process.env.XINGJI_CHAT_SCOPE || ''\n          XINGJI_SESSION_SCOPE: !!js process.env.XINGJI_SESSION_SCOPE || ''\n        failOnStartupError: true\n        startupTimeoutMs: 20000\n- id: persistent-bash\n  disabled: true\n- id: persistent-pwsh\n  disabled: true\n- id: terminal-bash\n  disabled: true\n- id: terminal-pwsh\n  disabled: true\n- id: tool-fs\n  disabled: true\n- id: sandbox-policy\n  config:\n    mode: read-only\n    workspaceRoot: !!js process.cwd()\n- id: sdk-jsonrpc-server\n  config:\n    maxTokensAsSuccess: false\n    startupWaitMs: 5000\n"
    );
    let p1 = std::path::Path::new(home).join("provider.patch.yml");
    let p2 = std::path::Path::new(home).join("controlled.patch.yml");
    std::fs::write(&p1, provider_patch).map_err(AppError::Io)?;
    std::fs::write(&p2, controlled_patch).map_err(AppError::Io)?;
    Ok(vec![
        p1.to_string_lossy().into_owned(),
        p2.to_string_lossy().into_owned(),
    ])
}