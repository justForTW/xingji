use crate::error::{AppError, Result};
use crate::models::{
    ChatJob, ChatModel, ChatScope, Citation, DeleteResult, Message, Model, Session, ToolCall,
};
use crate::services::{ai_job, credential, file, harness, model, permission, tools};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// 传给 MCP 工具执行层的会话范围环境变量（ChatScope JSON）。
pub const CHAT_SCOPE_ENV: &str = "XINGJI_CHAT_SCOPE";
pub const SESSION_SCOPE_ENV: &str = "XINGJI_SESSION_SCOPE";

// ===== 会话 / 消息持久化（DTO 对齐契约 §5）=====

const SESSION_SELECT: &str = "SELECT id, title, model_id, scope_json, created_at, updated_at, \
    (SELECT COUNT(*) FROM ai_message WHERE session_id = ai_session.id) AS message_count FROM ai_session";

fn session_from_row(r: &Row) -> rusqlite::Result<Session> {
    let scope_json: Option<String> = r.get(3)?;
    let created_at: String = r.get(4)?;
    let updated_at: Option<String> = r.get(5)?;
    Ok(Session {
        id: r.get(0)?,
        title: r.get::<_, Option<String>>(1)?.unwrap_or_else(|| "新会话".into()),
        model_id: r.get(2)?,
        scope: scope_json.and_then(|s| serde_json::from_str::<ChatScope>(&s).ok()),
        created_at: created_at.clone(),
        updated_at: updated_at.unwrap_or(created_at),
        message_count: r.get(6)?,
    })
}

pub fn session_by_id(conn: &Connection, id: i64) -> Result<Session> {
    let sql = format!("{SESSION_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], session_from_row)
        .map_err(|e| super::map_query_error(e, "会话"))
}

/// 解析本轮对话模型（单一事实来源）：
/// 本轮指定 model_id → 会话绑定 model_id → chat 场景默认路由 → 无则明确报错。
/// 指定/绑定的模型不存在或停用直接报错（不静默换模型）；绝不回落 mock。
fn resolve_chat_model(
    conn: &Connection,
    model_id: Option<i64>,
    session_model_id: Option<i64>,
) -> Result<Model> {
    match model_id.or(session_model_id) {
        Some(id) => {
            model::ensure_enabled(conn, id).map_err(|e| match e {
                AppError::NotFound(_) => {
                    AppError::NotFound(format!("模型 {id} 不存在或未正确配置"))
                }
                other => other,
            })?;
            model::list_models(conn)?
                .into_iter()
                .find(|m| m.id == id)
                .ok_or_else(|| AppError::NotFound(format!("模型 {id} 不存在")))
        }
        None => model::resolve_route(conn, "chat").map_err(|e| match e {
            AppError::NotFound(_) => AppError::Validation(
                "对话场景尚未配置可用模型，请先在「模型管理」配置场景路由".into(),
            ),
            other => other,
        }),
    }
}

pub fn list_sessions(conn: &Connection) -> Result<Vec<Session>> {
    let mut stmt = conn.prepare(&format!("{SESSION_SELECT} ORDER BY id DESC"))?;
    let rows = stmt.query_map([], session_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn create_session(
    conn: &Connection,
    title: Option<&str>,
    model_id: Option<i64>,
    scope: Option<ChatScope>,
) -> Result<Session> {
    let mid = resolve_chat_model(conn, model_id, None)?.id;
    let title = title.filter(|t| !t.trim().is_empty()).unwrap_or("新会话");
    let scope_json = scope.as_ref().map(|s| serde_json::to_string(s).unwrap_or_default());
    conn.execute(
        "INSERT INTO ai_session(title, model_id, scope_json, updated_at) VALUES (?1, ?2, ?3, datetime('now'))",
        params![title, mid, scope_json],
    )?;
    let id = conn.last_insert_rowid();
    session_by_id(conn, id)
}

pub fn rename_session(conn: &Connection, id: i64, title: &str) -> Result<Session> {
    session_by_id(conn, id)?;
    conn.execute(
        "UPDATE ai_session SET title=?1, updated_at=datetime('now') WHERE id=?2",
        params![title, id],
    )?;
    session_by_id(conn, id)
}

pub fn delete_session(conn: &Connection, id: i64) -> Result<DeleteResult> {
    session_by_id(conn, id)?;
    conn.execute(
        "DELETE FROM ai_citation WHERE message_id IN (SELECT id FROM ai_message WHERE session_id=?1)",
        [id],
    )?;
    conn.execute("DELETE FROM ai_tool_call WHERE session_id=?1", [id])?;
    conn.execute("DELETE FROM ai_message WHERE session_id=?1", [id])?;
    conn.execute("DELETE FROM ai_session WHERE id=?1", [id])?;
    Ok(DeleteResult { deleted: true })
}

fn message_dto(conn: &Connection, id: i64) -> Result<Message> {
    let mut m = conn.query_row(
        "SELECT id, session_id, role, content, status, created_at FROM ai_message WHERE id=?1",
        [id],
        |r| {
            Ok(Message {
                id: r.get(0)?,
                session_id: r.get(1)?,
                role: r.get(2)?,
                content: r.get(3)?,
                status: r.get(4)?,
                created_at: r.get(5)?,
                citations: Vec::new(),
                tool_calls: Vec::new(),
            })
        },
    )?;
    m.citations = citations_for_message(conn, id)?;
    m.tool_calls = tool_calls_for_message(conn, id)?;
    Ok(m)
}

fn citations_for_message(conn: &Connection, message_id: i64) -> Result<Vec<Citation>> {
    let mut stmt = conn.prepare(
        "SELECT id, message_id, file_id, version_id, locator, task_id, label FROM ai_citation WHERE message_id=?1",
    )?;
    let rows = stmt.query_map([message_id], |r| {
        Ok(Citation {
            id: r.get(0)?,
            message_id: r.get(1)?,
            file_id: r.get(2)?,
            version_id: r.get(3)?,
            locator: r.get(4)?,
            task_id: r.get(5)?,
            label: r.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for c in rows {
        out.push(c?);
    }
    Ok(out)
}

fn tool_calls_for_message(conn: &Connection, message_id: i64) -> Result<Vec<ToolCall>> {
    let mut stmt = conn.prepare(
        "SELECT id, session_id, message_id, tool, result_status, detail, created_at FROM ai_tool_call WHERE message_id=?1",
    )?;
    let rows = stmt.query_map([message_id], |r| {
        Ok(ToolCall {
            id: r.get(0)?,
            session_id: r.get(1)?,
            message_id: r.get(2)?,
            tool: r.get(3)?,
            result_status: r.get(4)?,
            detail: r.get(5)?,
            created_at: r.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for t in rows {
        out.push(t?);
    }
    Ok(out)
}

fn add_message(conn: &Connection, session_id: i64, role: &str, content: Option<&str>, status: &str) -> Result<Message> {
    conn.execute(
        "INSERT INTO ai_message(session_id, role, content, status) VALUES (?1, ?2, ?3, ?4)",
        params![session_id, role, content, status],
    )?;
    let id = conn.last_insert_rowid();
    conn.execute("UPDATE ai_session SET updated_at=datetime('now') WHERE id=?1", [session_id])?;
    message_dto(conn, id)
}

fn set_message_status(conn: &Connection, message_id: i64, status: &str) -> Result<()> {
    conn.execute("UPDATE ai_message SET status=?1 WHERE id=?2", params![status, message_id])?;
    Ok(())
}

fn add_tool_call(
    conn: &Connection,
    session_id: i64,
    message_id: Option<i64>,
    tool: &str,
    result_status: &str,
    detail: Option<&str>,
) -> Result<ToolCall> {
    conn.execute(
        "INSERT INTO ai_tool_call(session_id, message_id, tool, result_status, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![session_id, message_id, tool, result_status, detail],
    )?;
    let id = conn.last_insert_rowid();
    conn.query_row(
        "SELECT id, session_id, message_id, tool, result_status, detail, created_at FROM ai_tool_call WHERE id=?1",
        [id],
        |r| {
            Ok(ToolCall {
                id: r.get(0)?,
                session_id: r.get(1)?,
                message_id: r.get(2)?,
                tool: r.get(3)?,
                result_status: r.get(4)?,
                detail: r.get(5)?,
                created_at: r.get(6)?,
            })
        },
    )
    .map_err(Into::into)
}

fn add_citation(
    conn: &Connection,
    message_id: i64,
    file_id: Option<i64>,
    version_id: Option<i64>,
    locator: &str,
) -> Result<Citation> {
    // 尽量带 taskId/label（由文件反查）
    let (task_id, label) = match file_id {
        Some(fid) => {
            let task_id = conn
                .query_row(
                    "SELECT w.task_id FROM physical_file pf JOIN workspace w ON w.id=pf.workspace_id WHERE pf.id=?1",
                    [fid],
                    |r| r.get::<_, Option<i64>>(0),
                )
                .ok()
                .flatten();
            let label = conn
                .query_row("SELECT relative_path FROM physical_file WHERE id=?1", [fid], |r| r.get::<_, String>(0))
                .ok();
            (task_id, label)
        }
        None => (None, None),
    };
    conn.execute(
        "INSERT INTO ai_citation(message_id, file_id, version_id, locator, task_id, label) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![message_id, file_id, version_id, locator, task_id, label],
    )?;
    let id = conn.last_insert_rowid();
    conn.query_row(
        "SELECT id, message_id, file_id, version_id, locator, task_id, label FROM ai_citation WHERE id=?1",
        [id],
        |r| {
            Ok(Citation {
                id: r.get(0)?,
                message_id: r.get(1)?,
                file_id: r.get(2)?,
                version_id: r.get(3)?,
                locator: r.get(4)?,
                task_id: r.get(5)?,
                label: r.get(6)?,
            })
        },
    )
    .map_err(Into::into)
}

pub fn list_messages(conn: &Connection, session_id: i64) -> Result<Vec<Message>> {
    let mut stmt = conn.prepare("SELECT id FROM ai_message WHERE session_id=?1 ORDER BY id ASC")?;
    let ids: Vec<i64> = stmt
        .query_map([session_id], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for id in ids {
        out.push(message_dto(conn, id)?);
    }
    Ok(out)
}

fn last_user_content(conn: &Connection, session_id: i64) -> Result<Option<String>> {
    let r = conn
        .query_row(
            "SELECT content FROM ai_message WHERE session_id=?1 AND role='user' ORDER BY id DESC LIMIT 1",
            [session_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?;
    Ok(r.flatten())
}

// ===== 取消注册（每会话当前轮 + scope paths，供撤销即时中止）=====

struct TurnEntry {
    flag: Arc<AtomicBool>,
    paths: Vec<String>,
}

static TURNS: Mutex<Option<HashMap<i64, TurnEntry>>> = Mutex::new(None);

fn with_turns<T>(f: impl FnOnce(&mut HashMap<i64, TurnEntry>) -> T) -> T {
    let mut g = TURNS.lock().unwrap();
    let map = g.get_or_insert_with(HashMap::new);
    f(map)
}

fn register_turn(session_id: i64, paths: Vec<String>) -> Arc<AtomicBool> {
    with_turns(|m| {
        let flag = Arc::new(AtomicBool::new(false));
        m.insert(session_id, TurnEntry { flag: flag.clone(), paths });
        flag
    })
}

pub fn unregister_turn(session_id: i64) {
    with_turns(|m| {
        m.remove(&session_id);
    });
}

pub fn turn_is_running(session_id: i64) -> bool {
    with_turns(|turns| turns.contains_key(&session_id))
}

pub fn cancel_turn(session_id: i64) -> bool {
    with_turns(|m| match m.get(&session_id) {
        Some(e) => {
            e.flag.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    })
}

/// 撤销授权目录时，即时中止 scope=paths 含该目录的进行中轮次（失败关闭）。
pub fn abort_turns_for_path(canonical_root: &str) {
    let root = std::path::Path::new(canonical_root);
    with_turns(|m| {
        for entry in m.values() {
            if entry.paths.iter().any(|p| std::path::Path::new(p).starts_with(root)) {
                entry.flag.store(true, Ordering::Relaxed);
            }
        }
    });
}

/// 计算本轮生效 scope 的 paths（kind=paths 时规范化），供撤销中止匹配。
fn scope_paths(scope: &Option<ChatScope>) -> Vec<String> {
    match scope {
        Some(s) if matches!(s.kind.trim().to_ascii_lowercase().as_str(), "path" | "paths") => s
            .paths
            .clone()
            .unwrap_or_default()
            .iter()
            .filter_map(|p| std::fs::canonicalize(super::normalize_path_input(p)).ok())
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
        _ => Vec::new(),
    }
}

/// 启动载体实际所需的凭据（由本轮已解析模型派生；只在进程内使用，绝不序列化/记录）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarrierCredentials {
    pub model_id: i64,
    pub provider: String,
    pub base_url: String,
    pub model_key: String,
    pub api_key: String,
}

/// 本轮 effective scope 序列化为 `XINGJI_CHAT_SCOPE` 环境变量值；None = 不设置（沿用全局授权）。
pub fn scope_env(scope: Option<&ChatScope>) -> Option<String> {
    scope.and_then(|s| serde_json::to_string(s).ok())
}

/// 准备一轮：**同一已解析模型**产出 ChatJob + 载体凭据（provider/baseUrl/modelKey/secretRef 同源），
/// 读取其 API Key、计算 effective scope（本轮 scope_override 或 session.scope）、校验范围、
/// 建 ai_job、注册取消标志（含 scope paths）。无可用模型/停用/缺凭据/范围非法均在此明确报错。
pub fn prepare_turn(
    conn: &Connection,
    session_id: i64,
    model_id: Option<i64>,
    scope_override: Option<ChatScope>,
) -> Result<(ChatJob, Arc<AtomicBool>, CarrierCredentials)> {
    let session = session_by_id(conn, session_id)?;
    let resolved = resolve_chat_model(conn, model_id, session.model_id)?;
    let secret_ref = resolved.secret_ref.clone();
    let api_key = match &secret_ref {
        Some(r) => credential::get(r)?.ok_or_else(|| {
            AppError::Validation(
                "未读取到 API Key（系统钥匙串中无此凭据）：请重新编辑模型并填写保存密钥".into(),
            )
        })?,
        None => String::new(),
    };
    let effective_scope = scope_override.or_else(|| session.scope.clone());
    // 提前校验范围类型/路径（未知 kind、非法值 fail-closed），避免建 job 后才发现。
    permission::ScopeFilter::from_scope(conn, effective_scope.as_ref())?;
    permission::ScopeFilter::from_scope(conn, session.scope.as_ref())?;
    let mut paths = scope_paths(&effective_scope);
    paths.extend(scope_paths(&session.scope));
    // 历史会话未绑定模型时，把本轮实际解析到的默认模型写回绑定；已有绑定不被单轮覆盖。
    if session.model_id.is_none() {
        conn.execute(
            "UPDATE ai_session SET model_id=?1 WHERE id=?2",
            params![resolved.id, session_id],
        )?;
    }
    let job_id = ai_job::create(conn, "chat_turn", session_id, "")?;
    let flag = register_turn(session_id, paths);
    let job = ChatJob {
        job_id,
        session_id,
        model: ChatModel {
            id: resolved.id,
            provider: resolved.provider.clone(),
            base_url: resolved.base_url.clone(),
            model_key: resolved.model_key.clone(),
            secret_ref,
        },
        scope: effective_scope,
    };
    let creds = CarrierCredentials {
        model_id: resolved.id,
        provider: resolved.provider,
        base_url: resolved.base_url,
        model_key: resolved.model_key,
        api_key,
    };
    Ok((job, flag, creds))
}

#[derive(Debug, PartialEq, Eq)]
pub enum TurnOutcome {
    Completed,
    Cancelled,
    Failed(String),
}

impl TurnOutcome {
    pub fn emit(&self, emit: &dyn Fn(&str, Value)) {
        let (phase, message) = match self {
            Self::Completed => ("done", "完成"),
            Self::Cancelled => ("stopped", "已停止"),
            Self::Failed(message) => {
                emit("error", json!({ "message": message }));
                ("error", message.as_str())
            }
        };
        emit("status", json!({ "phase": phase, "message": message }));
    }
}

pub fn finish_turn(conn: &Connection, job_id: i64, session_id: i64, outcome: &TurnOutcome) -> Result<()> {
    let (status, error) = match outcome {
        TurnOutcome::Completed => ("completed", None),
        TurnOutcome::Cancelled => ("cancelled", None),
        TurnOutcome::Failed(message) => ("failed", Some(message.as_str())),
    };
    let written = ai_job::set_status(conn, job_id, status, error);
    unregister_turn(session_id);
    written
}

/// 一轮对话：boot（失败关闭）→ prompt → 事件级流式（chat://event 形状对齐契约 §5）。
pub fn run_turn(
    conn: &Connection,
    session_id: i64,
    input: &str,
    carrier: &mut dyn harness::Carrier,
    emit: &dyn Fn(&str, Value),
    cancel: &AtomicBool,
    regenerate: bool,
) -> Result<()> {
    run_turn_scoped(conn, session_id, input, carrier, emit, cancel, regenerate, None)
}

/// 带会话范围执行一轮：本地工具执行与引用推导均按 全局授权 ∩ 会话范围 过滤
/// （真实载体经 `XINGJI_CHAT_SCOPE` 在 MCP 工具层执行同一范围）。
#[allow(clippy::too_many_arguments)]
pub fn run_turn_scoped(
    conn: &Connection,
    session_id: i64,
    input: &str,
    carrier: &mut dyn harness::Carrier,
    emit: &dyn Fn(&str, Value),
    cancel: &AtomicBool,
    regenerate: bool,
    scope: Option<&ChatScope>,
) -> Result<()> {
    execute_turn(conn, session_id, input, carrier, emit, cancel, regenerate, scope)?.emit(emit);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn execute_turn(
    conn: &Connection,
    session_id: i64,
    input: &str,
    carrier: &mut dyn harness::Carrier,
    emit: &dyn Fn(&str, Value),
    cancel: &AtomicBool,
    regenerate: bool,
    scope: Option<&ChatScope>,
) -> Result<TurnOutcome> {
    let session = session_by_id(conn, session_id)?;
    let filter = permission::ScopeFilter::from_scope(conn, session.scope.as_ref())?
        .intersect(permission::ScopeFilter::from_scope(conn, scope)?);
    if !regenerate {
        let um = add_message(conn, session_id, "user", Some(input), "已完成")?;
        emit("message", json!({ "message": um }));
    }

    let mut current_msg: Option<i64> = None;
    let mut cited = Vec::new();
    let mut explicit_citations = std::collections::HashSet::new();
    let mut calls = HashMap::new();
    let local_tools = carrier.executes_tools_locally();
    let outcome = (|| -> Result<TurnOutcome> {
        if cancel.load(Ordering::Relaxed) {
            return Ok(TurnOutcome::Cancelled);
        }
        carrier.boot()?;
        carrier.prompt(&session_id.to_string(), input)?;
        emit("status", json!({ "phase": "planning", "message": "思考中" }));
        loop {
            let event = carrier.next_event();
            if cancel.load(Ordering::Relaxed) {
                return Ok(TurnOutcome::Cancelled);
            }
            let Some(event) = event? else {
                return Ok(TurnOutcome::Failed("载体在回答完成前断开".into()));
            };
            match event {
                harness::CarrierEvent::Status(s) => {
                    if s == "running" {
                        emit("status", json!({ "phase": "planning", "message": "思考中" }));
                    }
                }
                harness::CarrierEvent::ToolCall { id, tool, args } => {
                    emit("status", json!({ "phase": "tool", "message": tool }));
                    if local_tools {
                        let result = tools::dispatch_filtered(conn, &tool, &args, &filter);
                        let (status, detail) = match &result {
                            Ok(value) => {
                                collect_tool_sources(conn, &filter, &tool, value, &mut cited);
                                ("完成", value.to_string())
                            }
                            Err(e) => ("已拒绝", e.to_string()),
                        };
                        let tc = add_tool_call(conn, session_id, current_msg, &tool, status, Some(&detail))?;
                        carrier.tool_result(&id, result.unwrap_or_else(|e| json!({ "error": e.to_string() })))?;
                        emit("tool_call", json!({ "messageId": current_msg, "toolCall": tc }));
                    } else {
                        calls.insert(id, tool);
                    }
                }
                harness::CarrierEvent::ToolResult { call_id, is_error, text } => {
                    let Some(tool) = calls.remove(&call_id) else { continue };
                    if !is_error {
                        if let Ok(value) = serde_json::from_str::<Value>(&text) {
                            collect_tool_sources(conn, &filter, &tool, &value, &mut cited);
                        }
                    }
                    let status = if is_error { "已拒绝" } else { "完成" };
                    let tc = add_tool_call(conn, session_id, current_msg, &tool, status, Some(&text))?;
                    emit("tool_call", json!({ "messageId": current_msg, "toolCall": tc }));
                }
                harness::CarrierEvent::Message { role, content } => {
                    let m = add_message(conn, session_id, &role, Some(&content), "已完成")?;
                    if role == "assistant" && !content.trim().is_empty() {
                        current_msg = Some(m.id);
                    }
                    emit("message", json!({ "message": m }));
                }
                harness::CarrierEvent::Citation { file_id: Some(fid), version_id, locator } => {
                    if let Some(mid) = current_msg {
                        if source_allowed(conn, &filter, fid, version_id)
                            && explicit_citations.insert((mid, fid, version_id))
                        {
                            let c = add_citation(conn, mid, Some(fid), version_id, &locator)?;
                            emit("citation", json!({ "messageId": mid, "citation": c }));
                        }
                    }
                }
                harness::CarrierEvent::Citation { .. } => {}
                harness::CarrierEvent::Error(message) => return Ok(TurnOutcome::Failed(message)),
                harness::CarrierEvent::Done { final_response } => {
                    if current_msg.is_none() && !final_response.trim().is_empty() {
                        let m = add_message(conn, session_id, "assistant", Some(&final_response), "已完成")?;
                        current_msg = Some(m.id);
                        emit("message", json!({ "message": m }));
                    }
                    let Some(mid) = current_msg else {
                        return Ok(TurnOutcome::Failed("载体完成时未返回回答".into()));
                    };
                    for (fid, vid, locator) in cited {
                        if source_allowed(conn, &filter, fid, vid)
                            && explicit_citations.insert((mid, fid, vid))
                        {
                            let c = add_citation(conn, mid, Some(fid), vid, &locator)?;
                            emit("citation", json!({ "messageId": mid, "citation": c }));
                        }
                    }
                    return Ok(TurnOutcome::Completed);
                }
            }
        }
    })();
    let outcome = match outcome {
        Err(_) if cancel.load(Ordering::Relaxed) => TurnOutcome::Cancelled,
        Err(e) => TurnOutcome::Failed(e.to_string()),
        Ok(outcome) => outcome,
    };
    match &outcome {
        TurnOutcome::Cancelled => {
            carrier.cancel();
            if let Some(mid) = current_msg {
                set_message_status(conn, mid, "已停止")?;
            }
        }
        TurnOutcome::Failed(_) => {
            if let Some(mid) = current_msg {
                set_message_status(conn, mid, "失败")?;
            } else {
                let message = add_message(conn, session_id, "assistant", None, "失败")?;
                emit("message", json!({ "message": message }));
            }
        }
        TurnOutcome::Completed => {}
    }
    Ok(outcome)
}

fn source_allowed(conn: &Connection, filter: &permission::ScopeFilter, fid: i64, vid: Option<i64>) -> bool {
    if let Some(vid) = vid {
        if !matches!(super::version::version_by_id(conn, vid), Ok(v) if v.file_id == Some(fid)) {
            return false;
        }
    }
    file::file_abs_path(conn, fid)
        .is_ok_and(|path| filter.authorize_path(conn, &path.to_string_lossy()).is_ok())
}

/// 记录成功工具结果里实际返回的来源。只读工具的调用参数本身不构成引用。
fn collect_tool_sources(
    conn: &Connection,
    filter: &permission::ScopeFilter,
    tool: &str,
    result: &Value,
    sources: &mut Vec<(i64, Option<i64>, String)>,
) {
    let mut push = |fid, vid, locator: &str| {
        if sources.len() < 50
            && source_allowed(conn, filter, fid, vid)
            && !sources.iter().any(|(f, v, _)| *f == fid && *v == vid)
        {
            sources.push((fid, vid, locator.to_owned()));
        }
    };
    match tool.rsplit("__").next().unwrap_or(tool) {
        "read_file" if result["content"].is_string() => {
            if let Some(path) = result["path"].as_str() {
                if let Ok(canon) = filter.authorize_path(conn, path) {
                    if let Ok(Some(fid)) = file::file_id_by_abs_path(conn, &canon) {
                        push(fid, None, path);
                    }
                }
            }
        }
        "search_document_content" => {
            for hit in result["hits"].as_array().into_iter().flatten() {
                if let (Some(fid), Some(locator)) = (hit["fileId"].as_i64(), hit["locator"].as_str()) {
                    push(fid, hit["versionId"].as_i64(), locator);
                }
            }
        }
        "compare_versions" => {
            for side in ["from", "to"] {
                if let Some(vid) = result[side]["versionId"].as_i64() {
                    if let Ok(v) = super::version::version_by_id(conn, vid) {
                        if let Some(fid) = v.file_id {
                            push(fid, Some(vid), v.label.as_deref().unwrap_or("版本对比"));
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

/// regenerate 时复用最后一条用户问题。
pub fn regenerate_input(conn: &Connection, session_id: i64) -> Result<String> {
    last_user_content(conn, session_id)?
        .ok_or_else(|| AppError::Validation("无可重新生成的用户问题".into()))
}
