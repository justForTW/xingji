use crate::error::{AppError, Result};
use crate::models::Topic;
use rusqlite::{params, Connection, Row};

const TOPIC_SELECT: &str = "SELECT t.id, t.name, t.description, t.color, t.sort, t.archived, t.created_at, \
    (SELECT COUNT(*) FROM task WHERE task.topic_id = t.id) AS task_count, \
    (SELECT COUNT(*) FROM task WHERE task.topic_id = t.id AND task.status = '进行中') AS in_progress_count, \
    (SELECT COUNT(*) FROM task WHERE task.topic_id = t.id AND task.status = '已完成') AS done_count \
    FROM topic t";

fn topic_from_row(row: &Row) -> rusqlite::Result<Topic> {
    Ok(Topic {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        color: row.get(3)?,
        sort: row.get(4)?,
        archived: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        task_count: row.get(7)?,
        in_progress_count: row.get(8)?,
        done_count: row.get(9)?,
    })
}

fn topic_by_id(conn: &Connection, id: i64) -> Result<Topic> {
    let sql = format!("{TOPIC_SELECT} WHERE t.id = ?1");
    conn.query_row(&sql, [id], topic_from_row)
        .map_err(|e| super::map_query_error(e, "专题"))
}

fn active_name_exists(conn: &Connection, name: &str, exclude_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM topic WHERE name = ?1 AND archived = 0 AND id != ?2)",
        (name, exclude_id),
        |r| r.get(0),
    )?)
}

pub fn list_topics(conn: &Connection, include_archived: bool) -> Result<Vec<Topic>> {
    let sql = if include_archived {
        format!("{TOPIC_SELECT} ORDER BY t.sort ASC, t.name ASC")
    } else {
        format!("{TOPIC_SELECT} WHERE t.archived = 0 ORDER BY t.sort ASC, t.name ASC")
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], topic_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn create_topic(
    conn: &Connection,
    name: &str,
    description: Option<&str>,
    color: Option<&str>,
    sort: Option<i64>,
) -> Result<Topic> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("专题名不能为空".into()));
    }
    if active_name_exists(conn, name, -1)? {
        return Err(AppError::Conflict(format!("专题「{name}」已存在")));
    }
    conn.execute(
        "INSERT INTO topic(name, description, color, sort) VALUES (?1, ?2, ?3, ?4)",
        params![name, description, color, sort.unwrap_or(0)],
    )?;
    let id = conn.last_insert_rowid();
    topic_by_id(conn, id)
}

pub fn update_topic(
    conn: &Connection,
    id: i64,
    name: Option<&str>,
    description: Option<&str>,
    color: Option<&str>,
    sort: Option<i64>,
) -> Result<Topic> {
    let existing = topic_by_id(conn, id)?;
    let new_name = match name {
        Some(n) if !n.trim().is_empty() => n.trim().to_string(),
        Some(_) => return Err(AppError::Validation("专题名不能为空".into())),
        None => existing.name.clone(),
    };
    if new_name != existing.name && active_name_exists(conn, &new_name, id)? {
        return Err(AppError::Conflict(format!("专题「{new_name}」已存在")));
    }
    let desc = opt_text(description, &existing.description);
    let color_val = opt_text(color, &existing.color);
    conn.execute(
        "UPDATE topic SET name = ?1, description = ?2, color = ?3, sort = ?4 WHERE id = ?5",
        params![
            new_name,
            desc,
            color_val,
            sort.unwrap_or(existing.sort),
            id
        ],
    )?;
    topic_by_id(conn, id)
}

pub fn set_topic_archived(conn: &Connection, id: i64, archived: bool) -> Result<Topic> {
    let existing = topic_by_id(conn, id)?;
    if archived && !existing.archived {
        conn.execute("UPDATE topic SET archived = 1 WHERE id = ?1", [id])?;
    } else if !archived && existing.archived {
        if active_name_exists(conn, &existing.name, id)? {
            return Err(AppError::Conflict(format!("专题「{}」已存在，无法恢复", existing.name)));
        }
        conn.execute("UPDATE topic SET archived = 0 WHERE id = ?1", [id])?;
    }
    topic_by_id(conn, id)
}

/// None 表示不修改；Some("") 表示清空；Some(s) 表示覆盖。
fn opt_text(val: Option<&str>, existing: &Option<String>) -> Option<String> {
    match val {
        None => existing.clone(),
        Some("") => None,
        Some(s) => Some(s.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn create_duplicate_name_conflicts() {
        let conn = db::open_in_memory().unwrap();
        create_topic(&conn, "工作", None, None, None).unwrap();
        let r = create_topic(&conn, "工作", None, None, None);
        assert!(matches!(r, Err(AppError::Conflict(_))));
    }

    #[test]
    fn archived_topic_hidden_and_name_reusable() {
        let conn = db::open_in_memory().unwrap();
        let t = create_topic(&conn, "旧专题", None, None, None).unwrap();
        set_topic_archived(&conn, t.id, true).unwrap();
        assert_eq!(list_topics(&conn, false).unwrap().len(), 0);
        // 停用后可复用同名
        let t2 = create_topic(&conn, "旧专题", None, None, None).unwrap();
        assert!(t2.id != t.id);
        // 恢复时与活动专题重名 → CONFLICT
        assert!(matches!(
            set_topic_archived(&conn, t.id, false),
            Err(AppError::Conflict(_))
        ));
    }
}