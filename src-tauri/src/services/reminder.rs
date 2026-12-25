//! S5 提醒（FR-09）：按日/临期(≤N天)/超期；snooze/dismiss 单次并记录。
//! list_reminders 仅返回活跃项（dismissed 不返回；snoozedUntil>now 不返回）。

use crate::error::Result;
use crate::models::Reminder;
use crate::services::config;
use chrono::{Local, NaiveDate};
use rusqlite::{params, Connection};

fn date_part(s: &str) -> Option<NaiveDate> {
    let d = s.get(..10)?;
    NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()
}

/// 生成活跃提醒（后端过滤 dismissed / snoozed）。
pub fn list_reminders(conn: &Connection) -> Result<Vec<Reminder>> {
    let cfg = config::get_config(conn)?;
    if !cfg.reminder_enabled {
        return Ok(Vec::new());
    }
    let today = Local::now().date_naive();
    let now_str = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let soon_days = cfg.due_soon_days.max(0);

    let mut stmt = conn.prepare(
        "SELECT t.id, t.due_at, r.snoozed_until, COALESCE(r.dismissed, 0) \
         FROM task t LEFT JOIN reminder r ON r.task_id = t.id \
         WHERE t.due_at IS NOT NULL AND t.status NOT IN ('已完成', '已取消')",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, i64>(3)? != 0))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (task_id, due_at, snoozed_until, dismissed) = row?;
        if dismissed { continue; }
        if let Some(s) = &snoozed_until {
            if s.as_str() > now_str.as_str() { continue; }
        }
        let Some(due) = date_part(&due_at) else { continue; };
        let kind = if due < today {
            "overdue"
        } else if due == today {
            "daily"
        } else if due <= today + chrono::Duration::days(soon_days) {
            "due_soon"
        } else {
            continue;
        };
        out.push(Reminder {
            task_id,
            kind: kind.to_string(),
            due_at: due_at.get(..10).map(|s| s.to_string()),
            snoozed_until,
            dismissed: false,
        });
    }
    Ok(out)
}

pub fn snooze_reminder(conn: &Connection, task_id: i64, until: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO reminder(task_id, snoozed_until, dismissed, updated_at) VALUES (?1, ?2, 0, datetime('now')) \
         ON CONFLICT(task_id) DO UPDATE SET snoozed_until=excluded.snoozed_until, dismissed=0, updated_at=datetime('now')",
        params![task_id, until],
    )?;
    Ok(())
}

pub fn dismiss_reminder(conn: &Connection, task_id: i64) -> Result<()> {
    conn.execute(
        "INSERT INTO reminder(task_id, dismissed, updated_at) VALUES (?1, 1, datetime('now')) \
         ON CONFLICT(task_id) DO UPDATE SET dismissed=1, updated_at=datetime('now')",
        params![task_id],
    )?;
    Ok(())
}