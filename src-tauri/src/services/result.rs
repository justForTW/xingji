use crate::error::{AppError, Result};
use crate::models::{TaskResult, VersionKind};
use crate::services::{file, task, version};
use rusqlite::{params, Connection, Row, ToSql};

const RESULT_SELECT: &str = "SELECT r.id, r.task_id, r.version_id, r.name, r.result_type, \
    r.formed_at, r.purpose, r.created_at, d.title AS document_title, v.label AS version_label, \
    v.blob_hash FROM result r \
    JOIN version v ON v.id = r.version_id \
    JOIN document d ON d.id = v.document_id";

fn result_from_row(row: &Row) -> rusqlite::Result<TaskResult> {
    Ok(TaskResult {
        id: row.get(0)?,
        task_id: row.get(1)?,
        version_id: row.get(2)?,
        name: row.get(3)?,
        result_type: row.get(4)?,
        formed_at: row.get(5)?,
        purpose: row.get(6)?,
        created_at: row.get(7)?,
        document_title: row.get(8)?,
        version_label: row.get(9)?,
        blob_hash: row.get(10)?,
    })
}

fn result_by_id(conn: &Connection, id: i64) -> Result<TaskResult> {
    let sql = format!("{RESULT_SELECT} WHERE r.id = ?1");
    conn.query_row(&sql, [id], result_from_row)
        .map_err(|e| super::map_query_error(e, "成果"))
}

/// 标记正式成果：versionId 须为该任务逻辑文档的业务版本；置 protected。
pub fn mark_result(
    conn: &Connection,
    task_id: i64,
    version_id: i64,
    name: &str,
    result_type: Option<&str>,
    formed_at: Option<&str>,
    purpose: Option<&str>,
) -> Result<TaskResult> {
    if name.trim().is_empty() {
        return Err(AppError::Validation("成果名称不能为空".into()));
    }
    task::task_by_id(conn, task_id)?;
    let v = version::version_by_id(conn, version_id)?;
    if v.kind != VersionKind::Business {
        return Err(AppError::Validation("成果须基于业务版本（标记关键版本）".into()));
    }
    let doc = file::document_by_id(conn, v.document_id)?;
    if doc.task_id != Some(task_id) {
        return Err(AppError::Validation("该版本不属于此任务的逻辑文档".into()));
    }
    conn.execute("UPDATE version SET protected = 1 WHERE id = ?1", [version_id])?;
    conn.execute(
        "INSERT INTO result(task_id, version_id, name, result_type, formed_at, purpose) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![task_id, version_id, name.trim(), result_type, formed_at, purpose],
    )?;
    let id = conn.last_insert_rowid();
    result_by_id(conn, id)
}

pub fn list_results(
    conn: &Connection,
    task_id: Option<i64>,
    topic_id: Option<i64>,
    result_type: Option<&str>,
) -> Result<Vec<TaskResult>> {
    let mut sql = format!("{RESULT_SELECT} WHERE 1=1");
    let mut vals: Vec<Box<dyn ToSql>> = Vec::new();
    if let Some(t) = task_id {
        sql.push_str(" AND r.task_id = ?");
        vals.push(Box::new(t));
    }
    if let Some(tp) = topic_id {
        sql.push_str(" AND r.task_id IN (SELECT id FROM task WHERE topic_id = ?)");
        vals.push(Box::new(tp));
    }
    if let Some(rt) = result_type {
        let rt = rt.trim();
        if !rt.is_empty() {
            sql.push_str(" AND r.result_type = ?");
            vals.push(Box::new(rt.to_string()));
        }
    }
    sql.push_str(" ORDER BY r.created_at DESC, r.id DESC");
    let refs: Vec<&dyn ToSql> = vals.iter().map(|v| v.as_ref() as &dyn ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), result_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}