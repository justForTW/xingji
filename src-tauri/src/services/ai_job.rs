use crate::error::Result;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// 进程内取消标志（ai_job.id → flag）。DB 状态为持久化真相，标志用于运行中即时中断。
static CANCEL: Mutex<Option<HashMap<i64, Arc<AtomicBool>>>> = Mutex::new(None);

fn with_cancel<T>(f: impl FnOnce(&mut HashMap<i64, Arc<AtomicBool>>) -> T) -> T {
    let mut g = CANCEL.lock().unwrap();
    let map = g.get_or_insert_with(HashMap::new);
    f(map)
}

pub fn create(conn: &Connection, kind: &str, reference_id: i64, input_hash: &str) -> Result<i64> {
    conn.execute(
        "INSERT INTO ai_job(kind, reference_id, status, retry_count, input_hash) VALUES (?1, ?2, 'pending', 0, ?3)",
        params![kind, reference_id, input_hash],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn set_status(conn: &Connection, job_id: i64, status: &str, error: Option<&str>) -> Result<()> {
    conn.execute(
        "UPDATE ai_job SET status = ?1, error = ?2 WHERE id = ?3",
        params![status, error, job_id],
    )?;
    if status == "running" {
        conn.execute("UPDATE ai_job SET started_at = datetime('now') WHERE id = ?1", [job_id])?;
    }
    if matches!(status, "completed" | "failed" | "cancelled" | "skipped") {
        conn.execute("UPDATE ai_job SET completed_at = datetime('now') WHERE id = ?1", [job_id])?;
    }
    Ok(())
}

pub fn bump_retry(conn: &Connection, job_id: i64) -> Result<()> {
    conn.execute("UPDATE ai_job SET retry_count = retry_count + 1 WHERE id = ?1", [job_id])?;
    Ok(())
}

/// (kind, reference_id, status)
pub fn job_by_id(conn: &Connection, job_id: i64) -> Result<(String, Option<i64>, String)> {
    conn.query_row(
        "SELECT kind, reference_id, status FROM ai_job WHERE id = ?1",
        [job_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .map_err(|e| super::map_query_error(e, "AI 作业"))
}

pub fn latest_job_for_summary(conn: &Connection, summary_id: i64) -> Result<Option<i64>> {
    latest_job_for(conn, "version_summary", summary_id)
}

/// 某类作业针对 reference_id 的最新作业 id。
pub fn latest_job_for(conn: &Connection, kind: &str, reference_id: i64) -> Result<Option<i64>> {
    conn.query_row(
        "SELECT id FROM ai_job WHERE kind = ?1 AND reference_id = ?2 ORDER BY id DESC LIMIT 1",
        params![kind, reference_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

/// 待处理作业 (job_id, reference_id)，供重启恢复/补处理。
pub fn pending(conn: &Connection, kind: &str) -> Result<Vec<(i64, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT id, reference_id FROM ai_job WHERE kind = ?1 AND status = 'pending' ORDER BY id ASC",
    )?;
    let rows = stmt.query_map([kind], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn request_cancel(job_id: i64) {
    with_cancel(|m| {
        m.entry(job_id)
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .store(true, Ordering::Relaxed);
    });
}

pub fn is_cancelled(job_id: i64) -> bool {
    with_cancel(|m| m.get(&job_id).map(|f| f.load(Ordering::Relaxed)).unwrap_or(false))
}

/// 以 DB 状态为准的取消判定（每个库独立，避免跨库 job_id 冲突）。
pub fn is_cancelled_in_db(conn: &Connection, job_id: i64) -> bool {
    conn.query_row("SELECT status FROM ai_job WHERE id=?1", [job_id], |r| r.get::<_, String>(0))
        .map(|s| s == "cancelled")
        .unwrap_or(false)
}

pub fn clear_cancel(job_id: i64) {
    with_cancel(|m| {
        m.remove(&job_id);
    });
}