use crate::error::{AppError, Result};
use crate::models::{Diagnostics, MissingFile, RecentError};
use rusqlite::Connection;
use std::path::Path;

/// 只读诊断聚合。
pub fn collect(
    conn: &Connection,
    watch_running: bool,
    db_path: Option<&Path>,
    recent_errors: Vec<RecentError>,
) -> Result<Diagnostics> {
    let last_scan_at: Option<String> = conn.query_row(
        "SELECT MAX(scanned_at) FROM workspace",
        [],
        |r| r.get(0),
    )?;
    let missing_files: Vec<MissingFile> = {
        let mut stmt = conn.prepare(
            "SELECT pf.id, (w.root_path || '/' || pf.relative_path) \
             FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE pf.state = 'missing' ORDER BY pf.id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(MissingFile {
                file_id: r.get(0)?,
                path: r.get(1)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let db_size_bytes = db_path
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len() as i64)
        .unwrap_or(0);
    let snapshot_count: i64 =
        conn.query_row("SELECT COUNT(*) FROM snapshot_blob", [], |r| r.get(0))?;
    let snapshot_bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(size), 0) FROM snapshot_blob",
        [],
        |r| r.get(0),
    )?;
    Ok(Diagnostics {
        watch_running,
        last_scan_at,
        missing_files,
        recent_errors,
        db_size_bytes,
        snapshot_count,
        snapshot_bytes,
    })
}

/// 脱敏日志导出：仅时间/角色/类型/动作/摘要，不含正文(content)与凭据。
pub fn export_logs(conn: &Connection, dest_path: &str) -> Result<()> {
    let ts = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let file = Path::new(dest_path).join(format!("xingji-logs-{ts}.log"));
    let mut out = String::from("# 行迹日志导出（已脱敏：不含办理记录正文/凭据）\n");
    let mut stmt = conn.prepare(
        "SELECT occurred_at, actor, kind, action, summary FROM activity ORDER BY occurred_at ASC, id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<String>>(4)?,
        ))
    })?;
    for row in rows {
        let (at, actor, kind, action, summary) = row?;
        out.push_str(&format!(
            "[{at}] {actor}/{kind} {action} | {}\n",
            summary.unwrap_or_default()
        ));
    }
    std::fs::write(&file, out).map_err(AppError::Io)?;
    Ok(())
}