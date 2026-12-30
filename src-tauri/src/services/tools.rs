use crate::error::{AppError, Result};
use crate::models::{ChatScope, Document, ListTasksInput, Task, Version};
use crate::services::permission::ScopeFilter;
use crate::services::{
    activity, document, file, permission, result, summary, task, version, version_diff,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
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
    dispatch_filtered(conn, tool, args, &ScopeFilter::from_scope(conn, scope)?)
}

pub fn dispatch_filtered(
    conn: &Connection,
    tool: &str,
    args: &Value,
    filter: &ScopeFilter,
) -> Result<Value> {
    match tool {
        "list_dir" => list_dir(conn, args, filter),
        "search_files" => search_files(conn, args, filter),
        "read_file" => read_file(conn, args, filter),
        "query_tasks" => query_tasks(conn, filter),
        "read_versions" => read_versions(conn, args, filter),
        "query_summaries" => query_summaries(conn, args, filter),
        "search_document_content" => search_document_content(conn, args, filter),
        "compare_versions" => compare_versions(conn, args, filter),
        "get_task_progress" => get_task_progress(conn, args, filter),
        "get_task_history" => get_task_history(conn, args, filter),
        "get_pending_tasks" => get_pending_tasks(conn, args, filter),
        "search_similar_documents" => search_similar_documents(conn, args, filter),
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
    if std::fs::metadata(&canon)?.len() > document::MAX_INDEX_BYTES {
        return Err(AppError::Validation("文件超过正文读取大小上限（20 MiB）".into()));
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

// ===== V0.4 只读工作管理工具 =====
// 所有工具在入口统一经 `ScopeFilter`（全局授权 ∩ 会话范围）：
// - 任务集合 = authorized_task_ids（全局授权）∩ filter.allows_task（会话范围）；
// - 文件正文读取前再校验 规范化路径仍在其任务工作目录内 且通过全局授权 check_path；
// - 所有返回都限制条数/字符数，并给出 truncated / limitations，防止上下文爆炸。

const DEFAULT_SEARCH_LIMIT: usize = 10;
const MAX_SEARCH_LIMIT: usize = 50;
const MAX_SEARCH_QUERY_CHARS: usize = 200;

const SNIPPET_RADIUS: usize = 60;
const MAX_COMPARE_SAMPLE: usize = 8;
const MAX_SAMPLE_TEXT_CHARS: usize = 200;
const MAX_TASK_LIST: usize = 100;
const MAX_HISTORY_ACTIVITY: usize = 10;
const MAX_HISTORY_VERSIONS: usize = 10;
const MAX_HISTORY_RESULTS: usize = 10;
const MAX_HISTORY_TEXT_CHARS: usize = 300;
const DEFAULT_SIMILAR_LIMIT: usize = 5;
const MAX_SIMILAR_LIMIT: usize = 20;
const MAX_SIMILAR_FILES: usize = 300;
const MAX_SIMILAR_TEXT_CHARS: usize = 8000;
const MAX_SIMILAR_QUERY_CHARS: usize = 500;

/// 按字符数截断并补省略号（不切断多字节字符）。
fn truncate_text(s: &str, max: usize) -> (String, bool) {
    if s.chars().count() <= max {
        return (s.to_string(), false);
    }
    let mut out: String = s.chars().take(max).collect();
    out.push('…');
    (out, true)
}

fn req_positive_i64(args: &Value, key: &str) -> Result<i64> {
    match args.get(key) {
        None | Some(Value::Null) => {
            Err(AppError::InvalidArg(format!("缺少参数 {key}（须为正整数）")))
        }
        Some(v) => match v.as_i64() {
            Some(n) if n > 0 => Ok(n),
            _ => Err(AppError::InvalidArg(format!("参数 {key} 须为正整数"))),
        },
    }
}

fn opt_positive_i64(args: &Value, key: &str) -> Result<Option<i64>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_i64() {
            Some(n) if n > 0 => Ok(Some(n)),
            _ => Err(AppError::InvalidArg(format!("参数 {key} 须为正整数"))),
        },
    }
}

fn opt_bounded_usize(
    args: &Value,
    key: &str,
    default: usize,
    min: usize,
    max: usize,
) -> Result<usize> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => match v.as_i64() {
            Some(n) if n >= min as i64 && n <= max as i64 => Ok(n as usize),
            Some(_) => Err(AppError::InvalidArg(format!(
                "参数 {key} 须在 {min}–{max} 之间"
            ))),
            None => Err(AppError::InvalidArg(format!("参数 {key} 须为整数"))),
        },
    }
}

fn opt_bool(args: &Value, key: &str, default: bool) -> Result<bool> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(AppError::InvalidArg(format!(
            "参数 {key} 须为布尔值 true/false"
        ))),
    }
}

/// 全局授权 ∩ 会话范围 内的任务集合。
fn allowed_task_ids(conn: &Connection, filter: &ScopeFilter) -> Result<HashSet<i64>> {
    let authorized = authorized_task_ids(conn)?;
    Ok(authorized
        .into_iter()
        .filter(|id| filter.allows_task(conn, *id))
        .collect())
}

/// 任务须存在、在全局授权内且在会话范围内；错误区分「不存在 / 未授权 / 会话范围外」。
fn require_task_in_scope(
    conn: &Connection,
    filter: &ScopeFilter,
    task_id: i64,
) -> Result<Task> {
    let t = task::task_by_id(conn, task_id).map_err(|e| match e {
        AppError::NotFound(_) => AppError::NotFound(format!("任务 {task_id} 不存在")),
        other => other,
    })?;
    let authorized = authorized_task_ids(conn)?;
    if !authorized.contains(&task_id) {
        return Err(AppError::Permission(format!("任务 {task_id} 不在授权范围内")));
    }
    if !filter.allows_task(conn, task_id) {
        return Err(AppError::Permission(format!(
            "任务 {task_id} 不在当前会话范围内"
        )));
    }
    Ok(t)
}

/// 文档所属任务须在 全局授权 ∩ 会话范围 内（供版本对比用）。
fn require_doc_in_scope(
    conn: &Connection,
    filter: &ScopeFilter,
    doc: &Document,
    what: &str,
) -> Result<i64> {
    let ids = authorized_task_ids(conn)?;
    match doc.task_id {
        Some(tid) if ids.contains(&tid) => {
            if filter.allows_task(conn, tid) {
                Ok(tid)
            } else {
                Err(AppError::Permission(format!(
                    "{what}所属任务 {tid} 不在当前会话范围内"
                )))
            }
        }
        Some(tid) => Err(AppError::Permission(format!(
            "{what}所属任务 {tid} 不在授权范围内"
        ))),
        None => Err(AppError::Permission(format!(
            "{what}所属文档未关联任务，无法校验授权范围"
        ))),
    }
}

fn version_in_scope(
    conn: &Connection,
    filter: &ScopeFilter,
    version_id: i64,
    role: &str,
) -> Result<(Version, Document)> {
    let v = version::version_by_id(conn, version_id).map_err(|e| match e {
        AppError::NotFound(_) => AppError::NotFound(format!("{role}版本 {version_id} 不存在")),
        other => other,
    })?;
    let doc = file::document_by_id(conn, v.document_id)?;
    require_doc_in_scope(conn, filter, &doc, &format!("{role}版本 {version_id} "))?;
    if filter.restricts_paths() {
        let path = v.source_path.as_deref()
            .ok_or_else(|| AppError::Permission("无法确认版本文件位于本轮指定路径".into()))?;
        filter.authorize_path(conn, path)?;
    }
    Ok((v, doc))
}

/// 在已规范化内容中按字符查找 query（大小写不敏感；返回字符下标）。
fn find_char_match(hay: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || needle.len() > hay.len() {
        return None;
    }
    for i in 0..=(hay.len() - needle.len()) {
        if (0..needle.len()).all(|j| hay[i + j].to_lowercase().eq(needle[j].to_lowercase())) {
            return Some(i);
        }
    }
    None
}

/// 命中位置附近的单行片段（首尾加省略号，长度约 2*radius+query）。
fn make_snippet(content: &str, needle: &[char], pos: usize) -> String {
    let chars: Vec<char> = content.chars().collect();
    let start = pos.saturating_sub(SNIPPET_RADIUS);
    let end = (pos + needle.len() + SNIPPET_RADIUS).min(chars.len());
    let window: String = chars[start..end].iter().collect();
    let compact = window.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(&compact);
    if end < chars.len() {
        out.push('…');
    }
    out
}

struct SearchableFile {
    file_id: i64,
    document_id: Option<i64>,
    task_id: Option<i64>,
    root_path: String,
    relative_path: String,
    doc_title: Option<String>,
}

/// 取指定任务集合内所有活跃物理文件（调用方已按 授权 ∩ 范围 求出任务集合）。
fn searchable_files(conn: &Connection, ids: &HashSet<i64>) -> Result<Vec<SearchableFile>> {
    let mut stmt = conn.prepare(
        "SELECT pf.id, pf.document_id, w.task_id, w.root_path, pf.relative_path, d.title \
         FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
         LEFT JOIN document d ON d.id = pf.document_id \
         WHERE pf.state = 'active' AND pf.generated_copy = 0 \
         ORDER BY w.task_id ASC, pf.relative_path ASC, pf.id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(SearchableFile {
            file_id: r.get(0)?,
            document_id: r.get(1)?,
            task_id: r.get(2)?,
            root_path: r.get(3)?,
            relative_path: r.get(4)?,
            doc_title: r.get(5)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let row = row?;
        if row.task_id.map_or(false, |t| ids.contains(&t)) {
            out.push(row);
        }
    }
    Ok(out)
}

fn authorized_candidate(conn: &Connection, row: &SearchableFile, filter: &ScopeFilter) -> Option<PathBuf> {
    let abs = Path::new(&row.root_path).join(&row.relative_path);
    let canon = filter.authorize_path(conn, &abs.to_string_lossy()).ok()?;
    let canon_root = std::fs::canonicalize(&row.root_path).ok()?;
    (canon.starts_with(&canon_root) && canon.is_file()).then_some(canon)
}

fn read_scoped_file_text(
    conn: &Connection,
    row: &SearchableFile,
    filter: &ScopeFilter,
    max_chars: usize,
) -> Option<(PathBuf, document::DocumentRead)> {
    let canon = authorized_candidate(conn, row, filter)?;
    let meta = std::fs::metadata(&canon).ok()?;
    if meta.len() > document::MAX_INDEX_BYTES {
        return None;
    }
    let bytes = std::fs::read(&canon).ok()?;
    let ext = document::extension_of(&canon);
    Some((canon, document::read_document(&bytes, &ext, max_chars)))
}

fn search_document_content(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let query = match args.get("query") {
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
        Some(Value::String(_)) => {
            return Err(AppError::InvalidArg(
                "参数 query 不能为空（须为非空字符串）".into(),
            ))
        }
        Some(Value::Null) | None => {
            return Err(AppError::InvalidArg(
                "缺少参数 query（须为非空字符串）".into(),
            ))
        }
        Some(_) => {
            return Err(AppError::InvalidArg(
                "参数 query 须为非空字符串".into(),
            ))
        }
    };
    if query.chars().count() > MAX_SEARCH_QUERY_CHARS {
        return Err(AppError::InvalidArg(format!(
            "参数 query 过长（最多 {MAX_SEARCH_QUERY_CHARS} 字符）"
        )));
    }
    let limit = opt_bounded_usize(args, "limit", DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)?;
    let mut ids = allowed_task_ids(conn, filter)?;
    if let Some(tid) = opt_positive_i64(args, "taskId")? {
        require_task_in_scope(conn, filter, tid)?;
        ids.retain(|x| *x == tid);
    }
    if ids.is_empty() {
        return Ok(json!({ "hits": [], "truncated": false }));
    }
    let mut candidates = HashMap::new();
    let mut truncated = false;
    let mut state = conn.prepare(
        "SELECT cs.incomplete FROM physical_file pf JOIN file_content_state cs ON cs.file_id = pf.id
         WHERE pf.id = ?1 AND cs.indexed_hash IS pf.hash",
    )?;
    for row in searchable_files(conn, &ids)? {
        let Some(canon) = authorized_candidate(conn, &row, filter) else { continue };
        let mut coverage = state.query_row([row.file_id], |r| r.get::<_, bool>(0)).optional()?;
        if coverage.is_none() {
            // 旧数据库首次检索时，只补索引本轮可访问的文件。
            super::search::index_file(conn, row.file_id)?;
            coverage = state.query_row([row.file_id], |r| r.get::<_, bool>(0)).optional()?;
        }
        truncated |= coverage.unwrap_or(true);
        if coverage.is_some() {
            candidates.insert(row.file_id, (row, canon));
        }
    }
    if candidates.is_empty() {
        return Ok(json!({ "hits": [], "truncated": truncated }));
    }

    let needle: Vec<char> = query.chars().collect();
    let mut hits = Vec::new();
    let candidate_ids = serde_json::to_string(&candidates.keys().copied().collect::<Vec<_>>())
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // Trigram 可匹配三个字符以上的子串（包括中文）。短词只遍历 SQLite 正文，不重新读取原文件。
    let predicate = if needle.len() >= 3 { "AND i.body MATCH ?2" } else { "" };
    let sql = format!(
        "SELECT pf.id, i.body,
                (SELECT v.id FROM version v WHERE v.file_id = pf.id AND v.blob_hash = pf.hash
                   ORDER BY v.id DESC LIMIT 1)
         FROM search_index i JOIN physical_file pf ON CAST(i.ref_id AS INTEGER) = pf.id
         JOIN workspace w ON w.id = pf.workspace_id
         JOIN file_content_state cs ON cs.file_id = pf.id AND cs.indexed_hash IS pf.hash
         WHERE i.kind = 'file' AND pf.state = 'active'
           AND pf.id IN (SELECT value FROM json_each(?1)) {predicate}
         ORDER BY w.task_id, pf.relative_path, pf.id",
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut bind: Vec<&dyn rusqlite::ToSql> = vec![&candidate_ids];
    let phrase = format!("\"{}\"", query.replace('"', "\"\""));
    if needle.len() >= 3 {
        bind.push(&phrase);
    }
    let mut rows = stmt.query(bind.as_slice())?;
    while let Some(hit) = rows.next()? {
        let id = hit.get::<_, i64>(0)?;
        let (row, canon) = &candidates[&id];
        let content = hit.get::<_, String>(1)?;
        let chars: Vec<char> = content.chars().collect();
        let Some(pos) = find_char_match(&chars, &needle) else { continue };
        if hits.len() == limit {
            truncated = true;
            break;
        }
        let name = Path::new(&row.relative_path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| row.relative_path.clone());
        let title = row.doc_title.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or(&name);
        let line = 1 + chars[..pos].iter().filter(|&&c| c == '\n').count();
        hits.push(json!({
            "fileId": id,
            "documentId": row.document_id,
            "versionId": hit.get::<_, Option<i64>>(2)?,
            "taskId": row.task_id,
            "title": title,
            "name": name,
            "path": canon.to_string_lossy(),
            "locator": format!("{} · 正文第 {} 行", row.relative_path, line),
            "snippet": make_snippet(&content, &needle, pos),
        }));
    }
    Ok(json!({ "hits": hits, "truncated": truncated }))
}

fn compare_versions(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let from_id = req_positive_i64(args, "fromVersionId")?;
    let to_id = req_positive_i64(args, "toVersionId")?;
    let (from, from_doc) = version_in_scope(conn, filter, from_id, "起始")?;
    let (to, to_doc) = version_in_scope(conn, filter, to_id, "目标")?;
    let diff = version_diff::diff_versions(conn, from_id, to_id)?;

    let mut added = 0usize;
    let mut removed = 0usize;
    let mut modified = 0usize;
    let mut sample: Vec<Value> = Vec::new();
    let mut text_truncated = false;
    let mut sample_truncated = false;
    for b in &diff.blocks {
        match b.kind.as_str() {
            "added" => added += 1,
            "deleted" => removed += 1,
            "modified" => modified += 1,
            _ => {}
        }
        if sample.len() >= MAX_COMPARE_SAMPLE {
            sample_truncated = true;
            continue;
        }
        let mut item = json!({ "type": b.kind, "locator": b.locator });
        if let Some(t) = &b.text {
            let (s, cut) = truncate_text(t, MAX_SAMPLE_TEXT_CHARS);
            text_truncated |= cut;
            item["text"] = json!(s);
        }
        if let Some(t) = &b.old_text {
            let (s, cut) = truncate_text(t, MAX_SAMPLE_TEXT_CHARS);
            text_truncated |= cut;
            item["oldText"] = json!(s);
        }
        if let Some(t) = &b.new_text {
            let (s, cut) = truncate_text(t, MAX_SAMPLE_TEXT_CHARS);
            text_truncated |= cut;
            item["newText"] = json!(s);
        }
        sample.push(item);
    }

    let from_label = from.label.clone().unwrap_or_else(|| format!("版本 #{}", from.id));
    let to_label = to.label.clone().unwrap_or_else(|| format!("版本 #{}", to.id));
    let mut limitations: Vec<String> = Vec::new();
    if let Some(note) = &diff.note {
        limitations.push(note.clone());
    }
    if sample_truncated {
        limitations.push(format!(
            "差异共 {} 项，sample 仅返回前 {MAX_COMPARE_SAMPLE} 项",
            diff.blocks.len()
        ));
    }
    if text_truncated {
        limitations.push(format!(
            "sample 中单段文本最多 {MAX_SAMPLE_TEXT_CHARS} 字符（超出部分已截断）"
        ));
    }
    let truncated = sample_truncated || text_truncated;
    let meta = |v: &Version, doc: &Document| {
        json!({
            "versionId": v.id,
            "label": v.label,
            "documentId": v.document_id,
            "taskId": doc.task_id,
            "createdAt": v.created_at,
            "kind": v.kind.as_str(),
        })
    };
    Ok(json!({
        "fromLabel": from_label,
        "toLabel": to_label,
        "counts": { "added": added, "removed": removed, "modified": modified },
        "limitations": limitations,
        "sample": sample,
        "truncated": truncated,
        "diffKind": diff.kind,
        "totalBlocks": diff.blocks.len(),
        "from": meta(&from, &from_doc),
        "to": meta(&to, &to_doc),
    }))
}

fn date10(s: &str) -> String {
    s.chars().take(10).collect()
}

/// 与 stats/reminder 一致：非「已完成/已取消」且 dueAt 日期早于今天（本地时区）即超期。
fn task_is_overdue(t: &Task, today: &str) -> bool {
    if matches!(t.status.as_str(), "已完成" | "已取消") {
        return false;
    }
    t.due_at
        .as_ref()
        .map(|d| date10(d).as_str() < today)
        .unwrap_or(false)
}

fn task_progress_json(t: &Task, today: &str) -> Value {
    json!({
        "id": t.id,
        "code": t.code,
        "title": t.title,
        "status": t.status.as_str(),
        "progress": t.progress,
        "priority": t.priority.as_str(),
        "startAt": t.start_at,
        "dueAt": t.due_at,
        "completedAt": t.completed_at,
        "overdue": task_is_overdue(t, today),
        "topicId": t.topic_id,
        "parentId": t.parent_id,
        "updatedAt": t.updated_at,
    })
}

fn get_task_progress(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    if let Some(task_id) = opt_positive_i64(args, "taskId")? {
        require_task_in_scope(conn, filter, task_id)?;
        let detail = task::get_task(conn, task_id)?;
        let subtask_total = detail.subtasks.len();
        let subtasks: Vec<Value> = detail
            .subtasks
            .iter()
            .take(MAX_TASK_LIST)
            .map(|t| task_progress_json(t, &today))
            .collect();
        return Ok(json!({
            "task": task_progress_json(&detail.task, &today),
            "subtasks": subtasks,
            "subtaskTotal": subtask_total,
            "subtasksTruncated": subtask_total > MAX_TASK_LIST,
            "today": today,
        }));
    }
    let ids = allowed_task_ids(conn, filter)?;
    let all = task::list_tasks(
        conn,
        &ListTasksInput { sort: Some("due".into()), ..Default::default() },
    )?;
    let filtered: Vec<&Task> = all.iter().filter(|t| ids.contains(&t.id)).collect();
    let total = filtered.len();
    let truncated = total > MAX_TASK_LIST;
    let tasks: Vec<Value> = filtered
        .iter()
        .take(MAX_TASK_LIST)
        .map(|t| task_progress_json(t, &today))
        .collect();
    Ok(json!({ "tasks": tasks, "total": total, "truncated": truncated, "today": today }))
}

fn get_task_history(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let task_id = req_positive_i64(args, "taskId")?;
    let t = require_task_in_scope(conn, filter, task_id)?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();

    let activity_all = activity::list_activity(conn, task_id)?;
    let activity_total = activity_all.len();
    let mut text_truncated = false;
    let activity_out: Vec<Value> = activity_all
        .iter()
        .take(MAX_HISTORY_ACTIVITY)
        .map(|a| {
            let (summary, cut_summary) = match &a.summary {
                Some(s) => {
                    let (x, c) = truncate_text(s, 200);
                    (Some(x), c)
                }
                None => (None, false),
            };
            let (content, cut_content) = match &a.content {
                Some(s) => {
                    let (x, c) = truncate_text(s, MAX_HISTORY_TEXT_CHARS);
                    (Some(x), c)
                }
                None => (None, false),
            };
            text_truncated |= cut_summary || cut_content;
            json!({
                "id": a.id,
                "actor": a.actor,
                "kind": a.kind,
                "action": a.action,
                "summary": summary,
                "content": content,
                "occurredAt": a.occurred_at,
                "correctedAt": a.corrected_at,
                "summaryId": a.summary_id,
            })
        })
        .collect();

    // 版本摘要：该任务所有文档的版本，按创建时间倒序，最多 10 条
    let docs = file::list_documents(conn, task_id)?;
    let mut versions_all: Vec<(String, Version)> = Vec::new();
    for d in &docs {
        for v in version::list_versions(conn, d.id, None)? {
            versions_all.push((d.title.clone(), v));
        }
    }
    versions_all.sort_by(|a, b| {
        b.1.created_at
            .cmp(&a.1.created_at)
            .then(b.1.id.cmp(&a.1.id))
    });
    let versions_total = versions_all.len();
    let versions_out: Vec<Value> = versions_all
        .iter()
        .take(MAX_HISTORY_VERSIONS)
        .map(|(doc_title, v)| {
            json!({
                "id": v.id,
                "documentId": v.document_id,
                "documentTitle": doc_title,
                "label": v.label,
                "kind": v.kind.as_str(),
                "createdAt": v.created_at,
                "isCurrent": v.is_current,
                "note": v.note.as_ref().map(|s| truncate_text(s, 120).0),
            })
        })
        .collect();

    let results_all = result::list_results(conn, Some(task_id), None, None)?;
    let results_total = results_all.len();
    let results_out: Vec<Value> = results_all
        .iter()
        .take(MAX_HISTORY_RESULTS)
        .map(|r| {
            json!({
                "id": r.id,
                "name": r.name,
                "resultType": r.result_type,
                "versionId": r.version_id,
                "versionLabel": r.version_label,
                "documentTitle": r.document_title,
                "formedAt": r.formed_at,
                "purpose": r.purpose.as_ref().map(|s| truncate_text(s, 200).0),
                "createdAt": r.created_at,
            })
        })
        .collect();

    let activity_truncated = activity_total > activity_out.len();
    let versions_truncated = versions_total > versions_out.len();
    let results_truncated = results_total > results_out.len();
    Ok(json!({
        "task": {
            "id": t.id, "code": t.code, "title": t.title,
            "status": t.status.as_str(), "progress": t.progress,
        },
        "activity": activity_out,
        "activityTotal": activity_total,
        "activityTruncated": activity_truncated,
        "versions": versions_out,
        "versionsTotal": versions_total,
        "versionsTruncated": versions_truncated,
        "results": results_out,
        "resultsTotal": results_total,
        "resultsTruncated": results_truncated,
        "truncated": activity_truncated || versions_truncated || results_truncated || text_truncated,
        "today": today,
    }))
}

fn get_pending_tasks(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let overdue_only = opt_bool(args, "overdueOnly", false)?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let ids = allowed_task_ids(conn, filter)?;
    let all = task::list_tasks(
        conn,
        &ListTasksInput { sort: Some("due".into()), ..Default::default() },
    )?;
    let pending: Vec<&Task> = all
        .iter()
        .filter(|t| {
            ids.contains(&t.id)
                && !matches!(t.status.as_str(), "已完成" | "已取消")
                && (!overdue_only || task_is_overdue(t, &today))
        })
        .collect();
    let total = pending.len();
    let truncated = total > MAX_TASK_LIST;
    let tasks: Vec<Value> = pending
        .iter()
        .take(MAX_TASK_LIST)
        .map(|t| task_progress_json(t, &today))
        .collect();
    Ok(json!({
        "tasks": tasks,
        "total": total,
        "truncated": truncated,
        "overdueOnly": overdue_only,
        "today": today,
    }))
}

/// 文档相似候选：字符 bigram 集合相似度（简单、无新增依赖、纯只读）。
/// - 传 fileId：以该文件（名称 + 正文前缀）为基准，score = Jaccard 相似度；
/// - 仅传 query：以 query 文本为基准，score = query bigram 覆盖率（0–1）。
/// 不返回候选正文，只返回元数据与分数。
fn bigram_set(s: &str) -> HashSet<String> {
    let chars: Vec<char> = s
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
        .flat_map(|c| c.to_lowercase())
        .collect();
    let mut set = HashSet::new();
    if chars.is_empty() {
        return set;
    }
    if chars.len() == 1 {
        set.insert(chars[0].to_string());
        return set;
    }
    for w in chars.windows(2) {
        set.insert(w.iter().collect::<String>());
    }
    set
}

fn search_similar_documents(conn: &Connection, args: &Value, filter: &ScopeFilter) -> Result<Value> {
    let file_id = opt_positive_i64(args, "fileId")?;
    let query = match args.get("query") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if !s.trim().is_empty() => {
            let q = s.trim().to_string();
            if q.chars().count() > MAX_SIMILAR_QUERY_CHARS {
                return Err(AppError::InvalidArg(format!(
                    "参数 query 过长（最多 {MAX_SIMILAR_QUERY_CHARS} 字符）"
                )));
            }
            Some(q)
        }
        Some(Value::String(_)) => {
            return Err(AppError::InvalidArg(
                "参数 query 不能为空（须为非空字符串）".into(),
            ))
        }
        Some(_) => {
            return Err(AppError::InvalidArg(
                "参数 query 须为非空字符串".into(),
            ))
        }
    };
    if file_id.is_none() && query.is_none() {
        return Err(AppError::InvalidArg(
            "须提供 fileId 或 query 至少一个参数".into(),
        ));
    }
    let limit = opt_bounded_usize(args, "limit", DEFAULT_SIMILAR_LIMIT, 1, MAX_SIMILAR_LIMIT)?;
    let ids = allowed_task_ids(conn, filter)?;

    let mut base_text = String::new();
    if let Some(fid) = file_id {
        let pf = file::physical_file_by_id(conn, fid).map_err(|e| match e {
            AppError::NotFound(_) => AppError::NotFound(format!("文件 {fid} 不存在")),
            other => other,
        })?;
        let Some(pf_doc_id) = pf.document_id else {
            return Err(AppError::NotFound(format!(
                "文件 {fid} 未关联逻辑文档，无法作为相似检索基准"
            )));
        };
        let doc = file::document_by_id(conn, pf_doc_id)?;
        require_doc_in_scope(conn, filter, &doc, &format!("文件 {fid} "))?;
        // 基准文件须在范围内（doc 已校验；再确认 file 所属任务在授权 ∩ 范围集合中）
        let doc_task = doc.task_id.unwrap_or_default();
        if !ids.contains(&doc_task) {
            return Err(AppError::Permission(format!(
                "文件 {fid} 不在授权范围内"
            )));
        }
        let abs = file::file_abs_path(conn, fid).map_err(|_| {
            AppError::NotFound(format!(
                "文件 {fid} 的当前文件不存在或不可读，无法作为相似检索基准"
            ))
        })?;
        let canon = std::fs::canonicalize(&abs).map_err(|_| {
            AppError::NotFound(format!(
                "文件 {fid} 的当前文件不存在或不可读，无法作为相似检索基准"
            ))
        })?;
        let root_raw: String = conn.query_row(
            "SELECT w.root_path FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id WHERE pf.id = ?1",
            [fid],
            |r| r.get(0),
        )?;
        let canon_root = std::fs::canonicalize(&root_raw).unwrap_or_else(|_| PathBuf::from(&root_raw));
        let bytes = if canon.starts_with(&canon_root)
            && permission::check_path(conn, &canon.to_string_lossy()).is_ok()
        {
            std::fs::read(&canon).ok()
        } else {
            None
        };
        let Some(bytes) = bytes else {
            return Err(AppError::NotFound(format!(
                "文件 {fid} 的当前文件不存在或不可读，无法作为相似检索基准"
            )));
        };
        let ext = document::extension_of(&canon);
        let parsed = document::read_document(&bytes, &ext, MAX_SIMILAR_TEXT_CHARS);
        base_text.push_str(&pf.name);
        base_text.push('\n');
        if let Some(c) = parsed.content.as_deref() {
            base_text.push_str(c);
        }
    }
    if let Some(q) = &query {
        if !base_text.is_empty() {
            base_text.push('\n');
        }
        base_text.push_str(q);
    }
    let base = bigram_set(&base_text);
    if base.is_empty() {
        return Ok(json!({ "candidates": [], "truncated": false }));
    }

    let rows = searchable_files(conn, &ids)?;
    let mut scored: Vec<(f64, Value)> = Vec::new();
    let mut truncated = false;
    let mut scanned = 0usize;
    for row in &rows {
        if Some(row.file_id) == file_id {
            continue;
        }
        if scanned >= MAX_SIMILAR_FILES {
            truncated = true;
            break;
        }
        let Some((canon, parsed)) = read_scoped_file_text(conn, row, filter, MAX_SIMILAR_TEXT_CHARS)
        else {
            continue;
        };
        scanned += 1;
        let name = Path::new(&row.relative_path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| row.relative_path.clone());
        let mut cand_text = String::new();
        cand_text.push_str(&name);
        cand_text.push('\n');
        if let Some(c) = parsed.content.as_deref() {
            cand_text.push_str(c);
        }
        let cand = bigram_set(&cand_text);
        if cand.is_empty() {
            continue;
        }
        let inter = base.intersection(&cand).count();
        if inter == 0 {
            continue;
        }
        let score = if file_id.is_some() {
            inter as f64 / base.union(&cand).count() as f64
        } else {
            inter as f64 / base.len() as f64
        };
        let score = (score * 10000.0).round() / 10000.0;
        let task_id = row.task_id.unwrap_or_default();
        let title = row
            .doc_title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| name.clone());
        scored.push((
            score,
            json!({
                "fileId": row.file_id,
                "documentId": row.document_id,
                "taskId": task_id,
                "title": title,
                "name": name,
                "path": canon.to_string_lossy(),
                "score": score,
            }),
        ));
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    if scored.len() > limit {
        truncated = true;
        scored.truncate(limit);
    }
    let candidates: Vec<Value> = scored.into_iter().map(|(_, v)| v).collect();
    Ok(json!({ "candidates": candidates, "truncated": truncated }))
}
