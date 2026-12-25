//! S5 日历/时间线视图（按 due_at / start_at..due_at）。

use crate::error::Result;
use crate::models::{CalendarTask, TimelineTask};
use rusqlite::{Connection, Row};

fn cal_from_row(r: &Row) -> rusqlite::Result<CalendarTask> {
    Ok(CalendarTask {
        id: r.get(0)?,
        code: r.get(1)?,
        title: r.get(2)?,
        status: r.get(3)?,
        topic_id: r.get(4)?,
        start_at: r.get(5)?,
        due_at: r.get(6)?,
        completed_at: r.get(7)?,
        progress: r.get(8)?,
    })
}

const CAL_COLS: &str = "id, code, title, status, topic_id, start_at, due_at, completed_at, progress";

/// 按实际截止日期 due_at 落在 [from, to] 的任务（排除已取消）。
pub fn list_calendar(conn: &Connection, from: &str, to: &str) -> Result<Vec<CalendarTask>> {
    let sql = format!(
        "SELECT {CAL_COLS} FROM task WHERE due_at IS NOT NULL AND status != '已取消' \
         AND substr(due_at,1,10) >= ?1 AND substr(due_at,1,10) <= ?2 ORDER BY due_at ASC, id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([from, to], cal_from_row)?;
    let mut out = Vec::new();
    for r in rows { out.push(r?); }
    Ok(out)
}

/// 时间线：start_at..due_at 区间；缺日期标 unplanned（前端入未计划列表）。
pub fn list_timeline(conn: &Connection, topic_id: Option<i64>) -> Result<Vec<TimelineTask>> {
    let mut sql = format!(
        "SELECT {CAL_COLS} FROM task WHERE status != '已取消'"
    );
    if topic_id.is_some() { sql.push_str(" AND topic_id = ?1"); }
    sql.push_str(" ORDER BY COALESCE(start_at, due_at) ASC, id ASC");
    let mut stmt = conn.prepare(&sql)?;
    let map = |r: &Row| -> rusqlite::Result<TimelineTask> {
        let start_at: Option<String> = r.get(5)?;
        let due_at: Option<String> = r.get(6)?;
        let unplanned = start_at.is_none() && due_at.is_none();
        Ok(TimelineTask {
            id: r.get(0)?, code: r.get(1)?, title: r.get(2)?, status: r.get(3)?,
            topic_id: r.get(4)?, start_at, due_at, progress: r.get(8)?, unplanned,
        })
    };
    let mut out = Vec::new();
    if let Some(tid) = topic_id {
        for r in stmt.query_map([tid], map)? { out.push(r?); }
    } else {
        for r in stmt.query_map([], map)? { out.push(r?); }
    }
    Ok(out)
}