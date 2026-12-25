use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{Archive, ArchiveValidation, TaskStatus};
use crate::services::{activity, result, task};
use rusqlite::{params, Connection, Row, ToSql};

const ARCHIVE_SELECT: &str =
    "SELECT a.id, a.task_id, a.manifest, a.status, a.archived_at FROM archive a";

fn archive_from_row(row: &Row) -> rusqlite::Result<Archive> {
    Ok(Archive {
        id: row.get(0)?,
        task_id: row.get(1)?,
        manifest: row.get(2)?,
        status: row.get(3)?,
        archived_at: row.get(4)?,
    })
}

fn archive_by_id(conn: &Connection, id: i64) -> Result<Archive> {
    let sql = format!("{ARCHIVE_SELECT} WHERE a.id = ?1");
    conn.query_row(&sql, [id], archive_from_row)
        .map_err(|e| super::map_query_error(e, "归档记录"))
}

/// 任务最新归档记录（无则 None），供 get_task 回查。
pub fn latest_for_task(conn: &Connection, task_id: i64) -> Result<Option<Archive>> {
    let sql = format!(
        "{ARCHIVE_SELECT} WHERE a.task_id = ?1 ORDER BY a.archived_at DESC, a.id DESC LIMIT 1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([task_id])?;
    match rows.next()? {
        Some(row) => Ok(Some(archive_from_row(row)?)),
        None => Ok(None),
    }
}

/// 归档记录列表（archived_at 倒序；topic_id 经 task 关联过滤）。
pub fn list_archives(
    conn: &Connection,
    task_id: Option<i64>,
    topic_id: Option<i64>,
) -> Result<Vec<Archive>> {
    let mut sql = format!("{ARCHIVE_SELECT} WHERE 1=1");
    let mut vals: Vec<Box<dyn ToSql>> = Vec::new();
    if let Some(t) = task_id {
        sql.push_str(" AND a.task_id = ?");
        vals.push(Box::new(t));
    }
    if let Some(tp) = topic_id {
        sql.push_str(" AND a.task_id IN (SELECT id FROM task WHERE topic_id = ?)");
        vals.push(Box::new(tp));
    }
    sql.push_str(" ORDER BY a.archived_at DESC, a.id DESC");
    let refs: Vec<&dyn ToSql> = vals.iter().map(|v| v.as_ref() as &dyn ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), archive_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 结项门禁校验。allow_no_result=true 时「无成果」不视为缺项（由 noResultReason 说明）。
fn validate_inner(conn: &Connection, task_id: i64, allow_no_result: bool) -> Result<Vec<String>> {
    let t = task::task_by_id(conn, task_id)?;
    let mut missing: Vec<String> = Vec::new();
    if !matches!(t.status, TaskStatus::PendingAcceptance | TaskStatus::Done) {
        missing.push("任务状态须为待验收或已完成".into());
    }
    let incomplete: i64 = conn.query_row(
        "SELECT COUNT(*) FROM task WHERE parent_id = ?1 AND status NOT IN ('已完成', '已取消')",
        [task_id],
        |r| r.get(0),
    )?;
    if incomplete > 0 {
        missing.push("存在未完成的子任务".into());
    }
    let results = result::list_results(conn, Some(task_id), None, None)?;
    if results.is_empty() && !allow_no_result {
        missing.push("无正式成果".into());
    }
    for r in &results {
        if !cas::blob_exists(conn, &r.blob_hash)? {
            missing.push(format!("成果快照缺失：{}", r.name));
            continue;
        }
        if let Some(p) = cas::blob_storage_path(conn, &r.blob_hash)? {
            if !std::path::Path::new(&p).exists() {
                missing.push(format!("成果快照文件缺失：{}", r.name));
            }
        }
    }
    Ok(missing)
}

pub fn validate_archive(conn: &Connection, task_id: i64) -> Result<ArchiveValidation> {
    let missing = validate_inner(conn, task_id, false)?;
    Ok(ArchiveValidation {
        pass: missing.is_empty(),
        missing,
    })
}

/// 归档：先校验门禁，通过后生成 manifest + 归档记录，锁定成果版本（不移动原目录）。
pub fn archive_task(conn: &Connection, task_id: i64, no_result_reason: Option<&str>) -> Result<Archive> {
    let allow = no_result_reason.map(|s| !s.trim().is_empty()).unwrap_or(false);
    let missing = validate_inner(conn, task_id, allow)?;
    if !missing.is_empty() {
        return Err(AppError::Validation(format!("归档缺项：{}", missing.join("；"))));
    }
    let t = task::task_by_id(conn, task_id)?;
    let results = result::list_results(conn, Some(task_id), None, None)?;
    let results_json: Vec<serde_json::Value> = results
        .iter()
        .map(|r| {
            serde_json::json!({
                "name": r.name,
                "versionId": r.version_id,
                "blobHash": r.blob_hash,
                "resultType": r.result_type,
            })
        })
        .collect();
    let manifest = serde_json::json!({
        "task": { "id": t.id, "code": t.code, "title": t.title, "status": t.status.as_str() },
        "results": results_json,
        "noResultReason": no_result_reason,
        "archivedAt": chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    });
    let manifest_str = serde_json::to_string(&manifest)
        .map_err(|e| AppError::Internal(format!("manifest 序列化失败：{e}")))?;
    conn.execute(
        "INSERT INTO archive(task_id, manifest, status) VALUES (?1, ?2, '已归档')",
        params![task_id, manifest_str],
    )?;
    let id = conn.last_insert_rowid();
    // 锁定成果版本，清理不可动
    conn.execute(
        "UPDATE version SET protected = 1 WHERE id IN (SELECT version_id FROM result WHERE task_id = ?1)",
        [task_id],
    )?;
    activity::log_event(conn, task_id, "归档", &format!("任务 {} 已归档", t.code))?;
    archive_by_id(conn, id)
}