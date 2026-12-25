use crate::error::{AppError, Result};
use crate::services::{file, permission, summary, task, version};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;

/// 受控只读业务工具分发（MCP 桥接的 Rust 端点）。每次文件访问经权限层；
/// 禁任意 Shell/联网/写入/外部插件；未知工具一律拒绝（fail-closed）。
pub fn dispatch(conn: &Connection, tool: &str, args: &Value) -> Result<Value> {
    match tool {
        "list_dir" => list_dir(conn, args),
        "search_files" => search_files(conn, args),
        "read_file" => read_file(conn, args),
        "query_tasks" => query_tasks(conn),
        "read_versions" => read_versions(conn, args),
        "query_summaries" => query_summaries(conn, args),
        _ => Err(AppError::Permission(format!(
            "禁止的工具：{tool}（仅受控只读工具，禁 Shell/联网/写入）"
        ))),
    }
}

fn arg_path(args: &Value) -> Result<String> {
    args.get("path")
        .and_then(|p| p.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| AppError::InvalidArg("缺少 path 参数".into()))
}

fn list_dir(conn: &Connection, args: &Value) -> Result<Value> {
    let path = arg_path(args)?;
    let canon = permission::check_path(conn, &path)?;
    if !canon.is_dir() {
        return Err(AppError::Validation("不是目录".into()));
    }
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&canon).map_err(AppError::Io)? {
        let entry = entry.map_err(AppError::Io)?;
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        entries.push(json!({
            "name": entry.file_name().to_string_lossy(),
            "isDir": is_dir,
        }));
        if entries.len() >= 500 {
            break;
        }
    }
    Ok(json!({ "path": canon.to_string_lossy(), "entries": entries }))
}

fn search_files(conn: &Connection, args: &Value) -> Result<Value> {
    let path = arg_path(args)?;
    let canon = permission::check_path(conn, &path)?;
    let query = args.get("query").and_then(|q| q.as_str()).unwrap_or("").to_lowercase();
    let mut files = Vec::new();
    let mut stack = vec![canon.clone()];
    while let Some(dir) = stack.pop() {
        let rd = match std::fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                stack.push(p);
            } else if query.is_empty() || name.to_lowercase().contains(&query) {
                files.push(json!({ "path": p.to_string_lossy(), "name": name }));
                if files.len() >= 200 {
                    return Ok(json!({ "files": files, "truncated": true }));
                }
            }
        }
    }
    Ok(json!({ "files": files, "truncated": false }))
}

fn read_file(conn: &Connection, args: &Value) -> Result<Value> {
    let path = arg_path(args)?;
    let canon = permission::check_path(conn, &path)?;
    if !canon.is_file() {
        return Err(AppError::Validation("不是文件".into()));
    }
    let bytes = std::fs::read(&canon).map_err(AppError::Io)?;
    let size = bytes.len();
    const CAP: usize = 100 * 1024;
    match String::from_utf8(bytes) {
        Ok(text) => {
            let truncated = text.len() > CAP;
            let content: String = text.chars().take(CAP).collect();
            Ok(json!({ "path": canon.to_string_lossy(), "size": size, "content": content, "truncated": truncated }))
        }
        Err(_) => Ok(json!({ "path": canon.to_string_lossy(), "size": size, "binary": true, "content": Value::Null })),
    }
}

/// 授权根覆盖的工作空间所属任务集合（用于 DB 工具的范围隔离）。
fn authorized_task_ids(conn: &Connection) -> Result<HashSet<i64>> {
    let grants = permission::active_grants(conn)?;
    let mut ids = HashSet::new();
    let mut stmt = conn.prepare("SELECT task_id, root_path FROM workspace WHERE mode = 'primary'")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (task_id, root) = row?;
        let wp = Path::new(&root);
        for g in &grants {
            if wp.starts_with(Path::new(&g.canonical_root)) {
                ids.insert(task_id);
                break;
            }
        }
    }
    Ok(ids)
}

fn query_tasks(conn: &Connection) -> Result<Value> {
    let ids = authorized_task_ids(conn)?;
    let tasks = task::list_tasks(conn, &crate::models::ListTasksInput { top_level: Some(true), ..Default::default() })?;
    let out: Vec<Value> = tasks
        .iter()
        .filter(|t| ids.contains(&t.id))
        .map(|t| json!({ "id": t.id, "code": t.code, "title": t.title, "status": t.status.as_str() }))
        .collect();
    Ok(json!({ "tasks": out }))
}

fn doc_authorized(conn: &Connection, document_id: i64) -> Result<()> {
    let doc = file::document_by_id(conn, document_id)?;
    let ids = authorized_task_ids(conn)?;
    match doc.task_id {
        Some(tid) if ids.contains(&tid) => Ok(()),
        _ => Err(AppError::Permission("文档不在授权范围内".into())),
    }
}

fn read_versions(conn: &Connection, args: &Value) -> Result<Value> {
    let document_id = args
        .get("documentId")
        .and_then(|d| d.as_i64())
        .ok_or_else(|| AppError::InvalidArg("缺少 documentId".into()))?;
    doc_authorized(conn, document_id)?;
    let versions = version::list_versions(conn, document_id, None)?;
    let out: Vec<Value> = versions
        .iter()
        .map(|v| json!({ "id": v.id, "label": v.label, "kind": v.kind.as_str(), "createdAt": v.created_at }))
        .collect();
    Ok(json!({ "versions": out }))
}

fn query_summaries(conn: &Connection, args: &Value) -> Result<Value> {
    let ids = authorized_task_ids(conn)?;
    let document_id = args.get("documentId").and_then(|d| d.as_i64());
    if let Some(d) = document_id {
        doc_authorized(conn, d)?;
    }
    let summaries = summary::list_summaries(conn, document_id, None)?;
    let out: Vec<Value> = summaries
        .iter()
        .filter(|s| {
            // 仅保留授权任务的文档摘要
            match file::document_by_id(conn, s.document_id).ok().and_then(|d| d.task_id) {
                Some(tid) => ids.contains(&tid),
                None => false,
            }
        })
        .map(|s| json!({ "id": s.id, "documentId": s.document_id, "status": s.status }))
        .collect();
    Ok(json!({ "summaries": out }))
}