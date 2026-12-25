use crate::error::{AppError, Result};
use crate::models::Activity;
use crate::services::task;
use rusqlite::{params, Connection, Row};

const ACTIVITY_SELECT: &str = "SELECT id, task_id, actor, kind, action, summary, content, \
    occurred_at, corrected_at, original_content, summary_id FROM activity";

fn activity_from_row(row: &Row) -> rusqlite::Result<Activity> {
    Ok(Activity {
        id: row.get(0)?,
        task_id: row.get(1)?,
        actor: row.get(2)?,
        kind: row.get(3)?,
        action: row.get(4)?,
        summary: row.get(5)?,
        content: row.get(6)?,
        occurred_at: row.get(7)?,
        corrected_at: row.get(8)?,
        original_content: row.get(9)?,
        summary_id: row.get(10)?,
    })
}

fn activity_by_id(conn: &Connection, id: i64) -> Result<Activity> {
    let sql = format!("{ACTIVITY_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], activity_from_row)
        .map_err(|e| super::map_query_error(e, "办理记录"))
}

/// 系统自动事件（状态变化/文件操作等），actor=system、kind=event。
pub fn log_event(conn: &Connection, task_id: i64, action: &str, summary: &str) -> Result<()> {
    log_event_with_summary(conn, task_id, action, summary, None)
}

/// 系统事件（可关联 AI 总结 summary_id，供前端「查看变更」）。
pub fn log_event_with_summary(
    conn: &Connection,
    task_id: i64,
    action: &str,
    summary: &str,
    summary_id: Option<i64>,
) -> Result<()> {
    conn.execute(
        "INSERT INTO activity(task_id, actor, kind, action, summary, summary_id) \
         VALUES (?1, 'system', 'event', ?2, ?3, ?4)",
        params![task_id, action, summary, summary_id],
    )?;
    Ok(())
}

fn valid_manual_kind(kind: &str) -> bool {
    matches!(kind, "work" | "opinion" | "plan" | "note")
}

/// 手动办理记录（actor=user）。
pub fn add_activity(
    conn: &Connection,
    task_id: i64,
    kind: &str,
    content: &str,
    summary: Option<&str>,
) -> Result<Activity> {
    task::task_by_id(conn, task_id)?;
    let kind = if kind.trim().is_empty() { "note" } else { kind.trim() };
    if !valid_manual_kind(kind) {
        return Err(AppError::InvalidArg(format!("未知办理记录类型：{kind}")));
    }
    if content.trim().is_empty() {
        return Err(AppError::Validation("办理记录内容不能为空".into()));
    }
    conn.execute(
        "INSERT INTO activity(task_id, actor, kind, action, summary, content) \
         VALUES (?1, 'user', ?2, '手动记录', ?3, ?4)",
        params![task_id, kind, summary, content],
    )?;
    let id = conn.last_insert_rowid();
    activity_by_id(conn, id)
}

pub fn list_activity(conn: &Connection, task_id: i64) -> Result<Vec<Activity>> {
    let mut stmt = conn.prepare(&format!(
        "{ACTIVITY_SELECT} WHERE task_id = ?1 ORDER BY occurred_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map([task_id], activity_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 更正留痕：首次更正保留 originalContent，之后更正仅更新 content/correctedAt。
pub fn correct_activity(conn: &Connection, id: i64, content: &str) -> Result<Activity> {
    let existing = activity_by_id(conn, id)?;
    if content.trim().is_empty() {
        return Err(AppError::Validation("更正内容不能为空".into()));
    }
    let original = existing
        .original_content
        .clone()
        .or_else(|| existing.content.clone());
    conn.execute(
        "UPDATE activity SET content = ?1, corrected_at = datetime('now'), original_content = ?2 WHERE id = ?3",
        params![content, original, id],
    )?;
    activity_by_id(conn, id)
}