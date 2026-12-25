//! S5 全文检索：SQLite FTS5 trigram（CJK 子串召回，S0 结论）。
//! 索引文件内容（复用 diff.rs 解析 DOCX/TXT/PPTX/XLSX）+ 任务标题/要求 + 版本说明。
//! 扫描/快照后增量索引；返回匹配片段 + 访问状态（可访问/缺失/越权）。

use crate::error::Result;
use crate::models::SearchHit;
use crate::services::{diff, permission, version};
use crate::cas;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

fn upsert(conn: &Connection, kind: &str, ref_id: i64, title: &str, body: &str, path: Option<&str>, task_id: Option<i64>, locator: &str) -> Result<()> {
    conn.execute("DELETE FROM search_index WHERE kind=?1 AND ref_id=?2", params![kind, ref_id.to_string()])?;
    conn.execute(
        "INSERT INTO search_index(kind, ref_id, title, body, path, task_id, locator) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![kind, ref_id.to_string(), title, body, path, task_id.map(|t| t.to_string()), locator],
    )?;
    Ok(())
}

pub fn remove(conn: &Connection, kind: &str, ref_id: i64) -> Result<()> {
    conn.execute("DELETE FROM search_index WHERE kind=?1 AND ref_id=?2", params![kind, ref_id.to_string()])?;
    Ok(())
}

pub fn index_task(conn: &Connection, task_id: i64) -> Result<()> {
    let row = conn.query_row(
        "SELECT code, title, requirement, acceptance, note FROM task WHERE id=?1",
        [task_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, Option<String>>(4)?)),
    ).optional()?;
    let Some((code, title, req, acc, note)) = row else { return Ok(()); };
    let body = [req, acc, note].into_iter().flatten().collect::<Vec<_>>().join("\n");
    upsert(conn, "task", task_id, &title, &body, None, Some(task_id), &code)
}

pub fn index_topic(conn: &Connection, topic_id: i64) -> Result<()> {
    let row = conn.query_row("SELECT name, description FROM topic WHERE id=?1", [topic_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
    }).optional()?;
    let Some((name, desc)) = row else { return Ok(()); };
    upsert(conn, "topic", topic_id, &name, &desc.unwrap_or_default(), None, None, &name)
}

pub fn index_file(conn: &Connection, file_id: i64) -> Result<()> {
    let row = conn.query_row(
        "SELECT pf.relative_path, w.root_path, w.task_id FROM physical_file pf JOIN workspace w ON w.id=pf.workspace_id WHERE pf.id=?1",
        [file_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<i64>>(2)?)),
    ).optional()?;
    let Some((rel, root, task_id)) = row else { return Ok(()); };
    let abs = Path::new(&root).join(&rel);
    let title = abs.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| rel.clone());
    let body = if abs.exists() {
        let ext = abs.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
        if diff::is_text_ext(&ext) {
            std::fs::read(&abs).ok().and_then(|b| diff::extract_text(&b, &ext)).unwrap_or_default()
        } else { String::new() }
    } else {
        // 文件缺失：保留最后已知内容，使其仍可检索（access_state 标记「缺失」，FR-17 历史保留）
        conn.query_row(
            "SELECT body FROM search_index WHERE kind='file' AND ref_id=?1",
            params![file_id.to_string()],
            |r| r.get::<_, String>(0),
        ).optional()?.unwrap_or_default()
    };
    upsert(conn, "file", file_id, &title, &body, Some(&abs.to_string_lossy()), task_id, &rel)
}

pub fn index_version(conn: &Connection, version_id: i64) -> Result<()> {
    let v = match version::version_by_id(conn, version_id) { Ok(v) => v, Err(_) => return Ok(()) };
    let title = v.label.clone().unwrap_or_else(|| format!("版本 #{}", v.id));
    let mut body = v.note.clone().unwrap_or_default();
    if let Ok(storage) = cas::blob_storage_path(conn, &v.blob_hash) {
        if let Some(p) = storage {
            if let Ok(bytes) = std::fs::read(&p) {
                let ext = v.source_path.as_deref().and_then(|s| Path::new(s).extension()).map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
                if let Some(text) = diff::extract_text(&bytes, &ext) {
                    if !body.is_empty() { body.push('\n'); }
                    body.push_str(&text);
                }
            }
        }
    }
    let task_id = conn.query_row("SELECT task_id FROM document WHERE id=?1", [v.document_id], |r| r.get::<_, Option<i64>>(0)).optional()?.flatten();
    let locator = v.label.clone().unwrap_or_else(|| v.created_at.clone());
    upsert(conn, "version", version_id, &title, &body, v.source_path.as_deref(), task_id, &locator)
}

/// 全量重建（兜底/初始化）。
pub fn reindex_all(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM search_index", [])?;
    for id in select_ids(conn, "SELECT id FROM task")? { let _ = index_task(conn, id); }
    for id in select_ids(conn, "SELECT id FROM topic")? { let _ = index_topic(conn, id); }
    for id in select_ids(conn, "SELECT id FROM physical_file WHERE state='active'")? { let _ = index_file(conn, id); }
    for id in select_ids(conn, "SELECT id FROM version")? { let _ = index_version(conn, id); }
    Ok(())
}

fn select_ids(conn: &Connection, sql: &str) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    let mut out = Vec::new();
    for r in rows { out.push(r?); }
    Ok(out)
}

/// 扫描后增量索引某工作空间的文件（供 file.rs 调用）。
pub fn index_workspace_files(conn: &Connection, ws_id: i64) -> Result<()> {
    let mut stmt = conn.prepare("SELECT id FROM physical_file WHERE workspace_id = ?1")?;
    let rows = stmt.query_map([ws_id], |r| r.get(0))?;
    let mut ids = Vec::new();
    for r in rows { ids.push(r?); }
    for fid in ids { let _ = index_file(conn, fid); }
    Ok(())
}

fn access_state(conn: &Connection, kind: &str, path: Option<&str>) -> String {
    if kind != "file" && kind != "version" {
        return "可访问".to_string();
    }
    let Some(p) = path else { return "可访问".to_string(); };
    if !Path::new(p).exists() {
        return "缺失".to_string();
    }
    if !permission::is_authorized(conn, p) {
        return "越权".to_string();
    }
    "可访问".to_string()
}

/// 检索。kinds 可多选（task/topic/file/version/fulltext）；topicId/from/to 过滤。
pub fn search(conn: &Connection, query: &str, kinds: Option<&[String]>, topic_id: Option<i64>, from: Option<&str>, to: Option<&str>) -> Result<Vec<SearchHit>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    // trigram 需 ≥3 字符做子串匹配；更短或 FTS 失败时回退 LIKE。
    let use_fts = q.chars().count() >= 3;
    let mut rows: Vec<(String, i64, String, String, Option<String>, Option<i64>, String)> = Vec::new();
    if use_fts {
        let match_expr = format!("\"{}\"", q.replace('"', "\"\""));
        let sql = "SELECT kind, ref_id, title, snippet(search_index, -1, '', '', '…', 12), path, task_id, locator FROM search_index WHERE search_index MATCH ?1 LIMIT 500";
        if let Ok(mut stmt) = conn.prepare(sql) {
            if let Ok(mapped) = stmt.query_map([&match_expr], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?.parse::<i64>().unwrap_or(0), r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?.and_then(|s| s.parse::<i64>().ok()), r.get::<_, String>(6)?))
            }) {
                for row in mapped.flatten() { rows.push(row); }
            }
        }
    }
    if rows.is_empty() {
        // LIKE 回退（短查询 / FTS 无结果）
        let like = format!("%{q}%");
        let mut stmt = conn.prepare("SELECT kind, ref_id, title, body, path, task_id, locator FROM search_index WHERE title LIKE ?1 OR body LIKE ?1 LIMIT 500")?;
        let mapped = stmt.query_map([&like], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?.parse::<i64>().unwrap_or(0), r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?.and_then(|s| s.parse::<i64>().ok()), r.get::<_, String>(6)?))
        })?;
        for row in mapped { rows.push(row?); }
    }

    let want = |k: &str| -> bool {
        match kinds {
            None => true,
            Some(ks) => ks.iter().any(|x| x == k || (x == "fulltext" && (k == "file" || k == "version"))),
        }
    };
    let mut out = Vec::new();
    for (kind, id, title, snippet, path, task_id, locator) in rows {
        if !want(&kind) { continue; }
        // topicId 过滤
        if let Some(tid) = topic_id {
            let hit_topic = if kind == "topic" { Some(id) } else { task_id.and_then(|t| conn.query_row("SELECT topic_id FROM task WHERE id=?1", [t], |r| r.get::<_, Option<i64>>(0)).ok().flatten()) };
            if hit_topic != Some(tid) { continue; }
        }
        // from/to 过滤（按实体 created_at）
        if from.is_some() || to.is_some() {
            let created = entity_created_at(conn, &kind, id);
            if let Some(c) = created {
                if let Some(f) = from { if c.as_str() < f { continue; } }
                if let Some(t) = to { if c.as_str() > t { continue; } }
            }
        }
        let snippet = if snippet.trim().is_empty() { title.clone() } else { snippet };
        let access = access_state(conn, &kind, path.as_deref());
        out.push(SearchHit { kind, id, title, snippet, path, task_id, locator, access_state: access });
    }
    Ok(out)
}

fn entity_created_at(conn: &Connection, kind: &str, id: i64) -> Option<String> {
    let sql = match kind {
        "task" => "SELECT created_at FROM task WHERE id=?1",
        "topic" => "SELECT created_at FROM topic WHERE id=?1",
        "file" => "SELECT created_at FROM physical_file WHERE id=?1",
        "version" => "SELECT created_at FROM version WHERE id=?1",
        _ => return None,
    };
    conn.query_row(sql, [id], |r| r.get::<_, String>(0)).ok()
}

/// 供命令调用：确保索引存在（首次检索时若为空则全量重建）。
pub fn ensure_indexed(conn: &Connection) -> Result<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM search_index", [], |r| r.get(0))?;
    if count == 0 {
        let any: i64 = conn.query_row("SELECT (SELECT COUNT(*) FROM task) + (SELECT COUNT(*) FROM physical_file)", [], |r| r.get(0))?;
        if any > 0 { reindex_all(conn)?; }
    }
    Ok(())
}