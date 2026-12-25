//! S5 统计（实际完成日期口径；取消排除于完成率/逾期；未设时限不计完成率）。
//! byStatus 含全部 5 状态（含已取消）；completionRate = completedOnTime / (有 dueAt 且未取消任务数) × 100。

use crate::error::Result;
use crate::models::{Stats, TopicCount};
use rusqlite::Connection;
use std::collections::HashMap;

pub fn get_stats(conn: &Connection, from: Option<&str>, to: Option<&str>, topic_id: Option<i64>) -> Result<Stats> {
    let topic_filter = if topic_id.is_some() { " AND topic_id = ?1" } else { "" };

    // byStatus（5 状态含已取消）
    let mut by_status: HashMap<String, i64> = HashMap::new();
    for s in ["待办", "进行中", "已完成", "已取消"] {
        by_status.insert(s.to_string(), 0);
    }
    {
        let sql = format!("SELECT status, COUNT(*) FROM task WHERE 1=1{topic_filter} GROUP BY status");
        let mut stmt = conn.prepare(&sql)?;
        let rows = if let Some(tid) = topic_id {
            stmt.query_map([tid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (s, c) in rows { by_status.insert(s, c); }
    }

    // byTopic
    let by_topic: Vec<TopicCount> = {
        let sql = format!(
            "SELECT t.topic_id, COALESCE(tp.name, '未分类'), COUNT(*) FROM task t \
             LEFT JOIN topic tp ON tp.id = t.topic_id WHERE 1=1{} GROUP BY t.topic_id ORDER BY COUNT(*) DESC",
            if topic_id.is_some() { " AND t.topic_id = ?1" } else { "" }
        );
        let mut stmt = conn.prepare(&sql)?;
        let map = |r: &rusqlite::Row| Ok(TopicCount { topic_id: r.get(0)?, topic_name: r.get(1)?, count: r.get(2)? });
        let mut rows = Vec::new();
        if let Some(tid) = topic_id {
            let mapped = stmt.query_map([tid], map)?;
            for r in mapped { rows.push(r?); }
        } else {
            let mapped = stmt.query_map([], map)?;
            for r in mapped { rows.push(r?); }
        }
        rows
    };

    // completedOnTime：已完成 且 有 dueAt 且 completed_at(日期) <= due_at(日期)；from/to 作用于 completed_at
    let completed_on_time: i64 = {
        let mut sql = String::from(
            "SELECT COUNT(*) FROM task WHERE status='已完成' AND due_at IS NOT NULL AND completed_at IS NOT NULL \
             AND substr(completed_at,1,10) <= substr(due_at,1,10)",
        );
        let mut vals: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(tid) = topic_id { vals.push(Box::new(tid)); sql.push_str(&format!(" AND topic_id = ?{}", vals.len())); }
        if let Some(f) = from { vals.push(Box::new(f.to_string())); sql.push_str(&format!(" AND substr(completed_at,1,10) >= ?{}", vals.len())); }
        if let Some(t) = to { vals.push(Box::new(t.to_string())); sql.push_str(&format!(" AND substr(completed_at,1,10) <= ?{}", vals.len())); }
        let refs: Vec<&dyn rusqlite::ToSql> = vals.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
        conn.query_row(&sql, refs.as_slice(), |r| r.get(0))?
    };

    // overdue：未完成未取消 且 due_at < 今天
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let overdue: i64 = {
        let mut sql = String::from(
            "SELECT COUNT(*) FROM task WHERE status NOT IN ('已完成','已取消') AND due_at IS NOT NULL AND substr(due_at,1,10) < ?1",
        );
        if topic_id.is_some() { sql.push_str(" AND topic_id = ?2"); }
        let mut vals: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(today.clone())];
        if let Some(tid) = topic_id { vals.push(Box::new(tid)); }
        let refs: Vec<&dyn rusqlite::ToSql> = vals.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
        conn.query_row(&sql, refs.as_slice(), |r| r.get(0))?
    };

    // 完成率分母：有 dueAt 且未取消的任务数
    let denom: i64 = {
        let mut sql = String::from("SELECT COUNT(*) FROM task WHERE due_at IS NOT NULL AND status != '已取消'");
        if topic_id.is_some() { sql.push_str(" AND topic_id = ?1"); }
        if let Some(tid) = topic_id {
            conn.query_row(&sql, [tid], |r| r.get(0))?
        } else {
            conn.query_row(&sql, [], |r| r.get(0))?
        }
    };
    let completion_rate = if denom > 0 { (completed_on_time as f64 / denom as f64) * 100.0 } else { 0.0 };

    // resultCount（范围内任务的成果数）
    let result_count: i64 = {
        let mut sql = String::from("SELECT COUNT(*) FROM result r JOIN task t ON t.id = r.task_id WHERE 1=1");
        if topic_id.is_some() { sql.push_str(" AND t.topic_id = ?1"); }
        if let Some(tid) = topic_id {
            conn.query_row(&sql, [tid], |r| r.get(0))?
        } else {
            conn.query_row(&sql, [], |r| r.get(0))?
        }
    };

    Ok(Stats { by_status, by_topic, completed_on_time, overdue, completion_rate, result_count })
}