use crate::error::Result;
use crate::models::{ChatJob, Citation, DeleteResult, Message, Session, ToolCall};
use crate::services::{ai_job, file, harness, permission, tools};
use rusqlite::{params, Connection, Row};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

// ===== 会话 / 消息持久化 =====

fn session_from_row(r: &Row) -> rusqlite::Result<Session> {
    Ok(Session { id: r.get(0)?, title: r.get(1)?, model_id: r.get(2)?, scope_id: r.get(3)?, created_at: r.get(4)? })
}

fn session_by_id(conn: &Connection, id: i64) -> Result<Session> {
    conn.query_row(
        "SELECT id, title, model_id, scope_id, created_at FROM ai_session WHERE id=?1",
        [id],
        session_from_row,
    )
    .map_err(|e| super::map_query_error(e, "会话"))
}

pub fn list_sessions(conn: &Connection) -> Result<Vec<Session>> {
    let mut stmt = conn.prepare("SELECT id, title, model_id, scope_id, created_at FROM ai_session ORDER BY id DESC")?;
    let rows = stmt.query_map([], session_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn create_session(conn: &Connection, title: Option<&str>, model_id: Option<i64>, scope_id: Option<i64>) -> Result<Session> {
    conn.execute(
        "INSERT INTO ai_session(title, model_id, scope_id) VALUES (?1, ?2, ?3)",
        params![title, model_id, scope_id],
    )?;
    let id = conn.last_insert_rowid();
    session_by_id(conn, id)
}

pub fn rename_session(conn: &Connection, id: i64, title: &str) -> Result<Session> {
    session_by_id(conn, id)?;
    conn.execute("UPDATE ai_session SET title=?1 WHERE id=?2", params![title, id])?;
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

fn add_message(conn: &Connection, session_id: i64, role: &str, content: Option<&str>, status: Option<&str>) -> Result<i64> {
    conn.execute(
        "INSERT INTO ai_message(session_id, role, content, status) VALUES (?1, ?2, ?3, ?4)",
        params![session_id, role, content, status],
    )?;
    Ok(conn.last_insert_rowid())
}

fn add_tool_call(conn: &Connection, session_id: i64, message_id: Option<i64>, tool: &str, result_status: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO ai_tool_call(session_id, message_id, tool, result_status) VALUES (?1, ?2, ?3, ?4)",
        params![session_id, message_id, tool, result_status],
    )?;
    Ok(())
}

fn add_citation(conn: &Connection, message_id: i64, file_id: Option<i64>, version_id: Option<i64>, locator: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO ai_citation(message_id, file_id, version_id, locator) VALUES (?1, ?2, ?3, ?4)",
        params![message_id, file_id, version_id, locator],
    )?;
    Ok(())
}

pub fn list_messages(conn: &Connection, session_id: i64) -> Result<Vec<Message>> {
    let mut stmt = conn.prepare(
        "SELECT id, session_id, role, content, status, created_at FROM ai_message WHERE session_id=?1 ORDER BY id ASC",
    )?;
    let rows = stmt.query_map([session_id], |r| {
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
    })?;
    let mut messages = Vec::new();
    for r in rows {
        messages.push(r?);
    }
    // 附加 citations / toolCalls
    let mut cstmt = conn.prepare(
        "SELECT id, message_id, file_id, version_id, locator FROM ai_citation \
         WHERE message_id IN (SELECT id FROM ai_message WHERE session_id=?1)",
    )?;
    let crows = cstmt.query_map([session_id], |r| {
        Ok(Citation { id: r.get(0)?, message_id: r.get(1)?, file_id: r.get(2)?, version_id: r.get(3)?, locator: r.get(4)? })
    })?;
    for c in crows {
        let c = c?;
        if let Some(m) = messages.iter_mut().find(|m| m.id == c.message_id) {
            m.citations.push(c);
        }
    }
    let mut tstmt = conn.prepare(
        "SELECT id, session_id, message_id, tool, result_status, created_at FROM ai_tool_call WHERE session_id=?1",
    )?;
    let trows = tstmt.query_map([session_id], |r| {
        Ok(ToolCall { id: r.get(0)?, session_id: r.get(1)?, message_id: r.get(2)?, tool: r.get(3)?, result_status: r.get(4)?, created_at: r.get(5)? })
    })?;
    for t in trows {
        let t = t?;
        if let Some(m) = messages.iter_mut().find(|m| Some(m.id) == t.message_id) {
            m.tool_calls.push(t);
        }
    }
    Ok(messages)
}

// ===== 取消注册（每会话当前轮）=====

static TURNS: Mutex<Option<HashMap<i64, Arc<AtomicBool>>>> = Mutex::new(None);

fn with_turns<T>(f: impl FnOnce(&mut HashMap<i64, Arc<AtomicBool>>) -> T) -> T {
    let mut g = TURNS.lock().unwrap();
    let map = g.get_or_insert_with(HashMap::new);
    f(map)
}

pub fn register_turn(session_id: i64) -> Arc<AtomicBool> {
    with_turns(|m| {
        let flag = Arc::new(AtomicBool::new(false));
        m.insert(session_id, flag.clone());
        flag
    })
}

pub fn unregister_turn(session_id: i64) {
    with_turns(|m| {
        m.remove(&session_id);
    });
}

pub fn cancel_turn(session_id: i64) -> bool {
    with_turns(|m| match m.get(&session_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    })
}

/// 准备一轮：校验会话、建 ai_job、注册取消标志。
pub fn prepare_turn(conn: &Connection, session_id: i64) -> Result<(ChatJob, Arc<AtomicBool>)> {
    session_by_id(conn, session_id)?;
    let job_id = ai_job::create(conn, "chat_turn", session_id, "")?;
    let flag = register_turn(session_id);
    Ok((ChatJob { job_id, session_id }, flag))
}

pub fn finish_turn(conn: &Connection, job_id: i64, session_id: i64) {
    let _ = ai_job::set_status(conn, job_id, "completed", None);
    unregister_turn(session_id);
}

/// 一轮对话：boot（失败关闭）→ prompt → 事件级流式处理（工具经权限层、引用经授权校验）。
pub fn run_turn(
    conn: &Connection,
    session_id: i64,
    input: &str,
    carrier: &mut dyn harness::Carrier,
    emit: &dyn Fn(&str, Value),
    cancel: &AtomicBool,
) -> Result<()> {
    add_message(conn, session_id, "user", Some(input), Some("completed"))?;
    emit("message", json!({ "role": "user", "content": input }));

    if let Err(e) = carrier.boot() {
        add_message(conn, session_id, "assistant", None, Some("failed"))?;
        emit("error", json!({ "message": e.to_string() }));
        emit("status", json!({ "status": "failed" }));
        return Ok(());
    }
    carrier.prompt(&session_id.to_string(), input)?;
    emit("status", json!({ "status": "running" }));

    let mut current_msg: Option<i64> = None;
    let mut cited: Vec<(i64, String)> = Vec::new();
    let mut call_info: HashMap<String, (String, Value)> = HashMap::new();
    let local_tools = carrier.executes_tools_locally();
    loop {
        if cancel.load(Ordering::Relaxed) {
            carrier.cancel();
            emit("status", json!({ "status": "cancelled" }));
            break;
        }
        let ev = match carrier.next_event() {
            Ok(Some(e)) => e,
            Ok(None) => break,
            Err(e) => {
                emit("error", json!({ "message": e.to_string() }));
                break;
            }
        };
        match ev {
            harness::CarrierEvent::Status(s) => emit("status", json!({ "status": s })),
            harness::CarrierEvent::ToolCall { id, tool, args } => {
                call_info.insert(id.clone(), (tool.clone(), args.clone()));
                if local_tools {
                    let result = tools::dispatch(conn, &tool, &args);
                    let (status, payload) = match &result {
                        Ok(v) => ("ok", v.clone()),
                        Err(e) => ("denied", json!({ "error": e.to_string() })),
                    };
                    add_tool_call(conn, session_id, current_msg, &tool, status)?;
                    let _ = carrier.tool_result(&id, payload.clone());
                    emit("tool_call", json!({ "tool": tool, "status": status, "result": payload }));
                } else {
                    // 真实载体：工具经 MCP 桥接由 DSH 执行；此处仅记录 + 从文件访问推导引用
                    if let Some(c) = derive_citation(conn, &tool, &args) {
                        if !cited.iter().any(|(f, _)| *f == c.0) {
                            cited.push(c);
                        }
                    }
                    emit("tool_call", json!({ "tool": tool, "status": "running" }));
                }
            }
            harness::CarrierEvent::ToolResult { call_id, is_error, text } => {
                let tool = call_info.get(&call_id).map(|(t, _)| t.clone()).unwrap_or_default();
                let status = if is_error { "denied" } else { "ok" };
                add_tool_call(conn, session_id, current_msg, &tool, status)?;
                emit("tool_call", json!({ "tool": tool, "status": status, "result": text }));
            }
            harness::CarrierEvent::Message { role, content } => {
                let mid = add_message(conn, session_id, &role, Some(&content), Some("completed"))?;
                current_msg = Some(mid);
                emit("message", json!({ "role": role, "content": content }));
            }
            harness::CarrierEvent::Citation { file_id, version_id, locator } => {
                // 引用必须指向已授权文件（单目录隔离 / 未读不引用）
                if let (Some(fid), Some(mid)) = (file_id, current_msg) {
                    if let Ok(path) = file::file_abs_path(conn, fid) {
                        if permission::is_authorized(conn, &path.to_string_lossy()) {
                            add_citation(conn, mid, Some(fid), version_id, &locator)?;
                            emit("citation", json!({ "fileId": fid, "versionId": version_id, "locator": locator }));
                        }
                    }
                }
            }
            harness::CarrierEvent::Error(m) => emit("error", json!({ "message": m })),
            harness::CarrierEvent::Done { final_response } => {
                if current_msg.is_none() && !final_response.is_empty() {
                    let mid = add_message(conn, session_id, "assistant", Some(&final_response), Some("completed"))?;
                    current_msg = Some(mid);
                    emit("message", json!({ "role": "assistant", "content": final_response }));
                }
                // 真实载体：把工具访问推导的引用附到最终消息
                if let Some(mid) = current_msg {
                    for (fid, loc) in &cited {
                        add_citation(conn, mid, Some(*fid), None, loc)?;
                        emit("citation", json!({ "fileId": fid, "locator": loc }));
                    }
                }
                emit("status", json!({ "status": "idle" }));
                break;
            }
        }
    }
    Ok(())
}

/// 从受控文件工具调用推导引用（仅授权文件）。工具名可能带 mcp__<server>__ 前缀。
fn derive_citation(conn: &Connection, tool: &str, args: &Value) -> Option<(i64, String)> {
    let raw = tool.rsplit("__").next().unwrap_or(tool);
    if !matches!(raw, "list_dir" | "search_files" | "read_file") {
        return None;
    }
    let path = args.get("path").and_then(|p| p.as_str())?;
    let canon = permission::check_path(conn, path).ok()?;
    let fid = file::file_id_by_abs_path(conn, &canon).ok()??;
    Some((fid, canon.to_string_lossy().into_owned()))
}