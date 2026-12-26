use crate::error::{AppError, Result};
use crate::models::ChatScope;
use crate::services::document;
use crate::services::permission::ScopeFilter;
use crate::services::{file, permission, summary, task, version};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// 受控只读业务工具分发（MCP 桥接的 Rust 端点）。每次文件访问经权限层；
/// 禁任意 Shell/联网/写入/外部插件；未知工具一律拒绝（fail-closed）。
/// 兼容旧调用：不附加会话范围（沿用全局授权）。
pub fn dispatch(conn: &Connection, tool: &str, args: &Value) -> Result<Value> {
    dispatch_scoped(conn, tool, args, None)
}

/// 带会话范围的工具分发：**全局授权 ∩ 会话范围**。
/// 会话范围来自 `XINGJI_CHAT_SCOPE`（MCP）或本轮 effective scope（本地工具循环）；
/// 范围外一律返回明确 PERMISSION，不因传参而放大全局授权。
pub fn dispatch_scoped(
    conn: &Connection,
    tool: &str,
    args: &Value,
    scope: Option<&ChatScope>,
) -> Result<Value> {
    let filter = ScopeFilter::from_scope(conn, scope)?;
    match tool {
        "list_dir" => list_dir(conn, args, &filter),
        "search_files" => search_files(conn, args, &filter),
        "read_file" => read_file(conn, args, &filter),
        "query_tasks" => query_tasks(conn, &filter),
        "read_versions" => read_versions(conn, args, &filter),
        "query_summaries" => query_summaries(conn, args, &filter),
        _ => Err(AppError::Permission(format!(
            "禁止的工具：{tool}（仅受控只读工具，禁 Shell/联网/写入）"
        ))),
    }
}

/// 解析 MCP 进程环境变量 `XINGJI_CHAT_SCOPE` 的 JSON 值。
/// 未设置/空 → 不使用会话范围（沿用全局授权）；非法 JSON → 明确错误，调用方应失败关闭。
pub fn parse_scope_env(raw: Option<&str>) -> Result<Option<ChatScope>> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) => serde_json::from_str::<ChatScope>(s)
            .map(Some)
            .map_err(|e| AppError::InvalidArg(format!("XINGJI_CHAT_SCOPE 解析失败：{e}"))),
    }
}

fn arg_path(args: &Value) -> Result<String> {
    args.get("path")
        .and_then(|p| p.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| AppError::InvalidArg("缺少 path 参数".into()))
}

/// 范围受限时按“global 授权 ∩ 会话范围”过滤单个条目（列表/递归搜索用）。
fn entry_allowed(conn: &Connection, filter: &ScopeFilter, path: &Path) -> bool {
    if filter.is_unrestricted() {
        return true;
    }
    std::fs::canonicalize(path)
        .map(|c| filter.allows_path(conn, &c))
        .unwrap_or(false)
}

fn list_dir(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let path = arg_path(args)?;
    let canon = filter.authorize_path(conn, &path)?;
    if !canon.is_dir() {
        return Err(AppError::Validation("不是目录".into()));
    }
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&canon).map_err(AppError::Io)? {
        let entry = entry.map_err(AppError::Io)?;
        if !entry_allowed(conn, filter, &entry.path()) {
            continue;
        }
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

fn search_files(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let path = arg_path(args)?;
    let canon = filter.authorize_path(conn, &path)?;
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
            // 会话范围受限时逐条过滤：禁止经父目录/嵌套工作目录/符号链接带出范围外条目。
            if !entry_allowed(conn, filter, &p) {
                continue;
            }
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

fn read_file(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let path = arg_path(args)?;
    let canon = filter.authorize_path(conn, &path)?;
    if !canon.is_file() {
        return Err(AppError::Validation("不是文件".into()));
    }
    let bytes = std::fs::read(&canon).map_err(AppError::Io)?;
    let size = bytes.len();
    let ext = document::extension_of(&canon);
    let parsed = document::read_document(&bytes, &ext, document::MAX_CONTENT_CHARS);
    let mut out = json!({
        "path": canon.to_string_lossy(),
        "size": size,
        "format": parsed.format,
        "content": parsed.content,
        "truncated": parsed.truncated,
        "binary": parsed.binary,
    });
    if let Some(note) = parsed.note {
        out["note"] = json!(note);
    }
    Ok(out)
}

/// 授权根覆盖的工作空间所属任务集合（用于 DB 工具的范围隔离）。
fn authorized_task_ids(conn: &Connection) -> Result<HashSet<i64>> {
    let grants = permission::active_grants(conn)?;
    let mut ids = HashSet::new();
    let mut stmt = conn.prepare("SELECT task_id, root_path FROM workspace WHERE mode = 'primary'")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (task_id, root) = row?;
        // workspace.root_path 可能未经规范化（如 macOS /var → /private/var）；与授权根比较前统一规范化。
        let wp = std::fs::canonicalize(&root).unwrap_or_else(|_| PathBuf::from(&root));
        for g in &grants {
            if wp.starts_with(Path::new(&g.canonical_root)) {
                ids.insert(task_id);
                break;
            }
        }
    }
    Ok(ids)
}

/// 任务在全局授权内且落在会话范围内。
fn task_allowed(conn: &Connection, filter: &ScopeFilter, authorized: &HashSet<i64>, task_id: i64) -> bool {
    authorized.contains(&task_id) && filter.allows_task(conn, task_id)
}

fn query_tasks(conn: &Connection, filter: &ScopeFilter) -> Result<Value> {
    let ids = authorized_task_ids(conn)?;
    let tasks = task::list_tasks(conn, &crate::models::ListTasksInput { top_level: Some(true), ..Default::default() })?;
    let out: Vec<Value> = tasks
        .iter()
        .filter(|t| task_allowed(conn, filter, &ids, t.id))
        .map(|t| json!({ "id": t.id, "code": t.code, "title": t.title, "status": t.status.as_str() }))
        .collect();
    Ok(json!({ "tasks": out }))
}

fn doc_authorized(conn: &Connection, document_id: i64, filter: &ScopeFilter) -> Result<()> {
    let doc = file::document_by_id(conn, document_id)?;
    let ids = authorized_task_ids(conn)?;
    match doc.task_id {
        Some(tid) if ids.contains(&tid) => {
            if filter.allows_task(conn, tid) {
                Ok(())
            } else {
                Err(AppError::Permission("文档不在当前会话范围内".into()))
            }
        }
        _ => Err(AppError::Permission("文档不在授权范围内".into())),
    }
}

fn read_versions(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let document_id = args
        .get("documentId")
        .and_then(|d| d.as_i64())
        .ok_or_else(|| AppError::InvalidArg("缺少 documentId".into()))?;
    doc_authorized(conn, document_id, filter)?;
    let versions = version::list_versions(conn, document_id, None)?;
    let out: Vec<Value> = versions
        .iter()
        .map(|v| json!({ "id": v.id, "label": v.label, "kind": v.kind.as_str(), "createdAt": v.created_at }))
        .collect();
    Ok(json!({ "versions": out }))
}

fn query_summaries(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let ids = authorized_task_ids(conn)?;
    let document_id = args.get("documentId").and_then(|d| d.as_i64());
    if let Some(d) = document_id {
        doc_authorized(conn, d, filter)?;
    }
    let summaries = summary::list_summaries(conn, document_id, None)?;
    let out: Vec<Value> = summaries
        .iter()
        .filter(|s| {
            // 仅保留 全局授权 ∩ 会话范围 内的文档摘要
            match file::document_by_id(conn, s.document_id).ok().and_then(|d| d.task_id) {
                Some(tid) => task_allowed(conn, filter, &ids, tid),
                None => false,
            }
        })
        .map(|s| json!({ "id": s.id, "documentId": s.document_id, "status": s.status }))
        .collect();
    Ok(json!({ "summaries": out }))
}
