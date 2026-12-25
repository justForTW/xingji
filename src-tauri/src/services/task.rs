use crate::error::{AppError, Result};
use crate::models::{
    CreateTaskInput, CreateTaskOutput, DeleteResult, DeleteTaskResult, FolderStrategy, ListTasksInput,
    Priority, Task, TaskDetail, TaskStatus, UpdateTaskInput,
};
use crate::services::workspace;
use rusqlite::{params, Connection, OptionalExtension, Row, ToSql};
use std::collections::HashSet;

const TASK_SELECT: &str = "SELECT task.id, task.code, task.topic_id, task.parent_id, task.title, \
    task.source, task.requirement, task.acceptance, task.task_type, task.status, task.priority, \
    task.start_at, task.due_at, task.completed_at, task.progress, task.note, task.created_at, \
    task.updated_at, \
    (SELECT COUNT(*) FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
     WHERE w.task_id = task.id AND pf.state = 'active') AS file_count, \
    (SELECT COUNT(*) FROM version v JOIN document d ON d.id = v.document_id \
     WHERE d.task_id = task.id) AS version_count \
    FROM task";

fn task_from_row(row: &Row) -> rusqlite::Result<Task> {
    let status = TaskStatus::parse(&row.get::<_, String>(9)?).map_err(super::to_sqlite_err)?;
    let priority = Priority::parse(&row.get::<_, String>(10)?).map_err(super::to_sqlite_err)?;
    Ok(Task {
        id: row.get(0)?,
        code: row.get(1)?,
        topic_id: row.get(2)?,
        parent_id: row.get(3)?,
        title: row.get(4)?,
        source: row.get(5)?,
        requirement: row.get(6)?,
        acceptance: row.get(7)?,
        task_type: row.get(8)?,
        status,
        priority,
        start_at: row.get(11)?,
        due_at: row.get(12)?,
        completed_at: row.get(13)?,
        progress: row.get(14)?,
        note: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
        file_count: row.get(18)?,
        version_count: row.get(19)?,
    })
}

pub(crate) fn task_by_id(conn: &Connection, id: i64) -> Result<Task> {
    let sql = format!("{TASK_SELECT} WHERE task.id = ?1");
    conn.query_row(&sql, [id], task_from_row)
        .map_err(|e| super::map_query_error(e, "任务"))
}

fn write_activity(conn: &Connection, task_id: i64, action: &str, summary: &str) -> Result<()> {
    crate::services::activity::log_event(conn, task_id, action, summary)
}

/// 生成编号 W-###（三位起，递增不变）。
fn next_code(conn: &Connection) -> Result<String> {
    let max: Option<i64> = conn.query_row(
        "SELECT MAX(CAST(SUBSTR(code, 3) AS INTEGER)) FROM task WHERE code LIKE 'W-%'",
        [],
        |row| row.get(0),
    )?;
    let n = max.unwrap_or(0) + 1;
    Ok(format!("W-{n:03}"))
}

fn validate_date_range(start_at: Option<&str>, due_at: Option<&str>) -> Result<()> {
    if let (Some(s), Some(d)) = (start_at, due_at) {
        if s > d {
            return Err(AppError::Validation("开始日期不能晚于截止日期".into()));
        }
    }
    Ok(())
}

/// 状态机（契约 §2）。
fn can_transition(from: TaskStatus, to: TaskStatus) -> bool {
    use TaskStatus::*;
    matches!(
        (from, to),
        (Todo, InProgress)
            | (Todo, Canceled)
            | (InProgress, PendingAcceptance)
            | (InProgress, Canceled)
            | (PendingAcceptance, Done)
            | (PendingAcceptance, InProgress)
            | (PendingAcceptance, Canceled)
            | (Done, InProgress)
            | (Done, Canceled)
    )
}

/// 防御性循环检测：把 child 挂到 parent 下是否会成环（沿 parent 祖先链是否含 child）。
pub fn would_create_cycle(conn: &Connection, parent_id: i64, child_id: i64) -> Result<bool> {
    let mut cur = Some(parent_id);
    let mut seen = HashSet::new();
    while let Some(id) = cur {
        if id == child_id {
            return Ok(true);
        }
        if !seen.insert(id) {
            return Ok(true); // 已存在环（数据损坏）
        }
        cur = conn.query_row(
            "SELECT parent_id FROM task WHERE id = ?1",
            [id],
            |r| r.get::<_, Option<i64>>(0),
        )?;
    }
    Ok(false)
}

pub fn list_tasks(conn: &Connection, input: &ListTasksInput) -> Result<Vec<Task>> {
    let mut sql = format!("{TASK_SELECT} LEFT JOIN topic ON topic.id = task.topic_id WHERE 1=1");
    let mut vals: Vec<Box<dyn ToSql>> = Vec::new();

    if let Some(q) = &input.query {
        let q = q.trim();
        if !q.is_empty() {
            sql.push_str(" AND (task.title LIKE ? OR task.code LIKE ? OR topic.name LIKE ?)");
            let like = format!("%{q}%");
            vals.push(Box::new(like.clone()));
            vals.push(Box::new(like.clone()));
            vals.push(Box::new(like));
        }
    }
    if let Some(s) = input.status.as_ref().filter(|s| !s.trim().is_empty()) {
        sql.push_str(" AND task.status = ?");
        vals.push(Box::new(s.clone()));
    }
    if let Some(p) = input.priority.as_ref().filter(|p| !p.trim().is_empty()) {
        sql.push_str(" AND task.priority = ?");
        vals.push(Box::new(p.clone()));
    }
    if let Some(t) = input.topic_id {
        sql.push_str(" AND task.topic_id = ?");
        vals.push(Box::new(t));
    }
    if input.top_level.unwrap_or(false) {
        sql.push_str(" AND task.parent_id IS NULL");
    }
    match input.sort.as_deref() {
        Some("due") => sql.push_str(" ORDER BY (task.due_at IS NULL) ASC, task.due_at ASC, task.id DESC"),
        _ => sql.push_str(" ORDER BY task.updated_at DESC, task.id DESC"),
    }

    let refs: Vec<&dyn ToSql> = vals.iter().map(|v| v.as_ref() as &dyn ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), task_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn list_subtasks(conn: &Connection, parent_id: i64) -> Result<Vec<Task>> {
    let mut stmt = conn.prepare(&format!(
        "{TASK_SELECT} WHERE task.parent_id = ?1 ORDER BY task.id ASC"
    ))?;
    let rows = stmt.query_map([parent_id], task_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn get_task(conn: &Connection, id: i64) -> Result<TaskDetail> {
    let task = task_by_id(conn, id)?;
    let subtasks = list_subtasks(conn, id)?;
    let workspace = workspace::primary_for_task(conn, id)?;
    let archive = crate::services::archive::latest_for_task(conn, id)?;
    Ok(TaskDetail {
        file_count: task.file_count,
        version_count: task.version_count,
        task,
        subtasks,
        workspace,
        archive,
    })
}

fn resolve_topic_parent(
    conn: &Connection,
    topic_id: Option<i64>,
    parent_id: Option<i64>,
) -> Result<(Option<i64>, Option<i64>)> {
    match parent_id {
        Some(pid) => {
            let parent = task_by_id(conn, pid)?;
            if parent.parent_id.is_some() {
                return Err(AppError::Validation("不支持嵌套子任务".into()));
            }
            if let Some(t) = topic_id {
                if Some(t) != parent.topic_id {
                    return Err(AppError::Validation("子任务须与父任务同专题".into()));
                }
            }
            Ok((parent.topic_id, Some(pid)))
        }
        None => {
            if let Some(t) = topic_id {
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM topic WHERE id = ?1)",
                    [t],
                    |r| r.get(0),
                )?;
                if !exists {
                    return Err(AppError::NotFound(format!("专题 {t} 不存在")));
                }
            }
            Ok((topic_id, None))
        }
    }
}

pub fn create_task(conn: &Connection, input: CreateTaskInput) -> Result<CreateTaskOutput> {
    if input.title.trim().is_empty() {
        return Err(AppError::Validation("标题不能为空".into()));
    }
    validate_date_range(input.start_at.as_deref(), input.due_at.as_deref())?;
    let (topic_id, parent_id) = resolve_topic_parent(conn, input.topic_id, input.parent_id)?;
    let priority = match input.priority.as_deref() {
        None | Some("") => Priority::Normal,
        Some(s) => Priority::parse(s)?,
    };
    let strategy = match input.folder_strategy.as_deref() {
        None | Some("") => FolderStrategy::Auto,
        Some(s) => FolderStrategy::parse(s)?,
    };
    let status = match input.status.as_deref() {
        None | Some("") => TaskStatus::Todo,
        Some(s) => TaskStatus::parse(s)?,
    };
    if status == TaskStatus::Canceled {
        return Err(AppError::InvalidArg("初始状态不能为「已取消」".into()));
    }
    // 初始「已完成」：新建任务无子任务，天然满足结项门禁；置 progress=100 / completedAt。
    let is_done = status == TaskStatus::Done;
    let progress: i64 = if is_done { 100 } else { 0 };
    let completed_at: Option<String> = if is_done {
        Some(chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string())
    } else {
        None
    };
    let code = next_code(conn)?;
    conn.execute(
        "INSERT INTO task(code, topic_id, parent_id, title, source, requirement, acceptance, \
         task_type, status, priority, start_at, due_at, note, progress, completed_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            code.as_str(),
            topic_id,
            parent_id,
            input.title.trim(),
            input.source.as_deref(),
            input.requirement.as_deref(),
            input.acceptance.as_deref(),
            input.task_type.as_deref(),
            status.as_str(),
            priority.as_str(),
            input.start_at.as_deref(),
            input.due_at.as_deref(),
            input.note.as_deref(),
            progress,
            completed_at.as_deref(),
        ],
    )?;
    let id = conn.last_insert_rowid();
    let _ = crate::services::search::index_task(conn, id);
    let task = task_by_id(conn, id)?;
    let outcome = workspace::apply_folder_strategy(conn, &task, strategy, input.bind_path.as_deref())?;
    write_activity(conn, id, "创建", &task.title)?;
    let detail = TaskDetail {
        task,
        subtasks: Vec::new(),
        workspace: outcome.workspace,
        file_count: 0,
        version_count: 0,
        archive: None,
    };
    Ok(CreateTaskOutput {
        detail,
        warning: outcome.warning,
    })
}

pub fn update_task(conn: &Connection, input: UpdateTaskInput) -> Result<Task> {
    let existing = task_by_id(conn, input.id)?;
    if let Some(t) = &input.title {
        if t.trim().is_empty() {
            return Err(AppError::Validation("标题不能为空".into()));
        }
    }
    if let Some(t) = input.topic_id {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM topic WHERE id = ?1)",
            [t],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound(format!("专题 {t} 不存在")));
        }
    }
    if let Some(p) = &input.priority {
        Priority::parse(p)?;
    }
    if let Some(p) = input.progress {
        if !(0..=100).contains(&p) {
            return Err(AppError::InvalidArg("进度须在 0 到 100 之间".into()));
        }
    }
    let start_at = input
        .start_at
        .as_ref()
        .cloned()
        .or_else(|| existing.start_at.clone());
    let due_at = input
        .due_at
        .as_ref()
        .cloned()
        .or_else(|| existing.due_at.clone());
    validate_date_range(start_at.as_deref(), due_at.as_deref())?;

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<Box<dyn ToSql>> = Vec::new();
    if let Some(t) = &input.title {
        sets.push("title = ?".into());
        vals.push(Box::new(t.trim().to_string()));
    }
    if let Some(t) = input.topic_id {
        sets.push("topic_id = ?".into());
        vals.push(Box::new(t));
    }
    if let Some(p) = &input.priority {
        sets.push("priority = ?".into());
        vals.push(Box::new(p.clone()));
    }
    if let Some(p) = input.progress {
        sets.push("progress = ?".into());
        vals.push(Box::new(p));
    }
    push_opt_text(&mut sets, &mut vals, "source", input.source.as_deref());
    push_opt_text(&mut sets, &mut vals, "requirement", input.requirement.as_deref());
    push_opt_text(&mut sets, &mut vals, "acceptance", input.acceptance.as_deref());
    push_opt_text(&mut sets, &mut vals, "task_type", input.task_type.as_deref());
    push_opt_text(&mut sets, &mut vals, "start_at", input.start_at.as_deref());
    push_opt_text(&mut sets, &mut vals, "due_at", input.due_at.as_deref());
    push_opt_text(&mut sets, &mut vals, "note", input.note.as_deref());

    if sets.is_empty() {
        return Ok(existing);
    }
    sets.push("updated_at = datetime('now')".into());
    vals.push(Box::new(input.id));
    let sql = format!("UPDATE task SET {} WHERE id = ?", sets.join(", "));
    let refs: Vec<&dyn ToSql> = vals.iter().map(|v| v.as_ref() as &dyn ToSql).collect();
    conn.execute(&sql, refs.as_slice())?;
    write_activity(conn, input.id, "更新", &existing.title)?;
    let _ = crate::services::search::index_task(conn, input.id);
    task_by_id(conn, input.id)
}

/// None 不修改；Some("") 清空为 NULL；Some(s) 覆盖。
fn push_opt_text(
    sets: &mut Vec<String>,
    vals: &mut Vec<Box<dyn ToSql>>,
    col: &str,
    val: Option<&str>,
) {
    if let Some(v) = val {
        sets.push(format!("{col} = ?"));
        if v.is_empty() {
            vals.push(Box::new(Option::<String>::None));
        } else {
            vals.push(Box::new(v.to_string()));
        }
    }
}

pub fn transition_task(
    conn: &Connection,
    id: i64,
    status: &str,
    reason: Option<String>,
) -> Result<Task> {
    let to = TaskStatus::parse(status)?;
    let task = task_by_id(conn, id)?;
    let from = task.status;
    if from == to {
        return Err(AppError::Validation("状态未发生变化".into()));
    }
    if !can_transition(from, to) {
        return Err(AppError::Validation(format!(
            "非法的状态流转：{} → {}",
            from.as_str(),
            to.as_str()
        )));
    }
    let reason_str = reason.as_deref().unwrap_or("");
    let reason_required =
        to == TaskStatus::Canceled || (from == TaskStatus::PendingAcceptance && to == TaskStatus::InProgress);
    if reason_required && reason_str.trim().is_empty() {
        let what = if to == TaskStatus::Canceled {
            "取消任务"
        } else {
            "退回任务"
        };
        return Err(AppError::Validation(format!("{what}须填写原因")));
    }

    match to {
        TaskStatus::Done => {
            let incomplete: i64 = conn.query_row(
                "SELECT COUNT(*) FROM task WHERE parent_id = ?1 AND status NOT IN ('已完成', '已取消')",
                [id],
                |r| r.get(0),
            )?;
            if incomplete > 0 {
                return Err(AppError::Validation("存在未完成的子任务，无法完成任务".into()));
            }
            conn.execute(
                "UPDATE task SET status = ?1, progress = 100, completed_at = datetime('now'), \
                 updated_at = datetime('now') WHERE id = ?2",
                params![to.as_str(), id],
            )?;
        }
        TaskStatus::Canceled => {
            conn.execute(
                "UPDATE task SET status = ?1, completed_at = NULL, \
                 updated_at = datetime('now') WHERE id = ?2",
                params![to.as_str(), id],
            )?;
        }
        TaskStatus::InProgress if from == TaskStatus::Done => {
            conn.execute(
                "UPDATE task SET status = ?1, completed_at = NULL, \
                 updated_at = datetime('now') WHERE id = ?2",
                params![to.as_str(), id],
            )?;
        }
        _ => {
            conn.execute(
                "UPDATE task SET status = ?1, updated_at = datetime('now') WHERE id = ?2",
                params![to.as_str(), id],
            )?;
        }
    }

    let summary = if !reason_str.trim().is_empty() {
        format!("{}；原因：{}", to.as_str(), reason_str.trim())
    } else {
        to.as_str().to_string()
    };
    write_activity(conn, id, "状态变更", &summary)?;
    task_by_id(conn, id)
}

pub fn add_subtask(
    conn: &Connection,
    parent_id: i64,
    title: &str,
    due_at: Option<&str>,
) -> Result<Task> {
    if title.trim().is_empty() {
        return Err(AppError::Validation("标题不能为空".into()));
    }
    let parent = task_by_id(conn, parent_id)?;
    if parent.parent_id.is_some() {
        return Err(AppError::Validation("只能在顶层任务下添加子任务".into()));
    }
    let code = next_code(conn)?;
    conn.execute(
        "INSERT INTO task(code, topic_id, parent_id, title, status, priority, due_at) \
         VALUES (?1, ?2, ?3, ?4, '待办', '普通', ?5)",
        params![code.as_str(), parent.topic_id, parent_id, title.trim(), due_at],
    )?;
    let id = conn.last_insert_rowid();
    write_activity(conn, id, "创建", title.trim())?;
    task_by_id(conn, id)
}

pub fn set_subtask_done(conn: &Connection, id: i64, done: bool) -> Result<Task> {
    let task = task_by_id(conn, id)?;
    if task.parent_id.is_none() {
        return Err(AppError::Validation("不是子任务，无法勾选".into()));
    }
    if done {
        conn.execute(
            "UPDATE task SET progress = 100, status = '已完成', completed_at = datetime('now'), \
             updated_at = datetime('now') WHERE id = ?1",
            [id],
        )?;
    } else {
        conn.execute(
            "UPDATE task SET progress = 0, status = '待办', completed_at = NULL, \
             updated_at = datetime('now') WHERE id = ?1",
            [id],
        )?;
    }
    write_activity(conn, id, "状态变更", if done { "子任务已完成" } else { "子任务重开" })?;
    task_by_id(conn, id)
}

pub fn delete_subtask(conn: &Connection, id: i64) -> Result<DeleteResult> {
    let task = task_by_id(conn, id)?;
    if task.parent_id.is_none() {
        return Err(AppError::Validation("只能删除子任务".into()));
    }
    conn.execute("DELETE FROM activity WHERE task_id = ?1", [id])?;
    conn.execute("DELETE FROM workspace WHERE task_id = ?1", [id])?;
    conn.execute("DELETE FROM task WHERE id = ?1", [id])?;
    Ok(DeleteResult { deleted: true })
}

/// S5：事务硬删除任务+子任务及其元数据（FK 子先父后）。
/// delete_files=false（默认）保留磁盘原文件；true 时将该任务自有主工作目录移入回收站（trash，canonicalize 防越界）。
/// 仅清理无 version 引用的孤儿快照 blob（CAS 存储）。
pub fn delete_task(conn: &Connection, id: i64, delete_files: bool) -> Result<DeleteTaskResult> {
    task_by_id(conn, id)?;
    let task_ids = descendant_ids(conn, id)?;
    // 先收集自有主工作目录（删除后用于可选磁盘清理）
    let roots = primary_roots_for_tasks(conn, &task_ids)?;

    // 后台监听补扫/其他命令可能短暂占用写锁：忙时重试整段事务（失败自动回滚）
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        match delete_task_tx(conn, &task_ids) {
            Ok(freed) => {
                // 可选磁盘清理：仅该任务自有主工作目录，移入回收站（canonicalize 防越界，绝不删他人文件）
                let mut files_deleted = false;
                if delete_files {
                    for root in &roots {
                        if trash_own_dir(root) {
                            files_deleted = true;
                        }
                    }
                }
                return Ok(DeleteTaskResult { deleted: true, freed_blobs: freed, files_deleted });
            }
            Err(e) if attempt < 5 && is_sqlite_busy(&e) => {
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
            Err(e) => return Err(e),
        }
    }
}

fn is_sqlite_busy(e: &AppError) -> bool {
    match e {
        AppError::Db(rusqlite::Error::SqliteFailure(err, _)) => matches!(
            err.code,
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
        ),
        _ => false,
    }
}

fn primary_roots_for_tasks(conn: &Connection, task_ids: &[i64]) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for chunk in task_ids.chunks(IN_BATCH) {
        let sql = format!(
            "SELECT root_path FROM workspace WHERE mode='primary' AND task_id IN ({})",
            placeholders(chunk.len())
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk.iter()), |r| r.get(0))?;
        for r in rows {
            out.push(r?);
        }
    }
    Ok(out)
}

/// 一个事务内完成全部元数据删除（BEGIN IMMEDIATE 避免读后升级写锁失败；失败自动回滚）。
fn delete_task_tx(conn: &Connection, task_ids: &[i64]) -> Result<i64> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let ws_ids = select_ids_in(conn, "SELECT id FROM workspace WHERE task_id IN", task_ids)?;
    let doc_ids = select_ids_in(conn, "SELECT id FROM document WHERE task_id IN", task_ids)?;
    let file_ids = select_ids_in(conn, "SELECT id FROM physical_file WHERE workspace_id IN", &ws_ids)?;
    let ver_ids = select_ids_in(conn, "SELECT id FROM version WHERE document_id IN", &doc_ids)?;

    // AI 孤儿记录清理（这些表无强制 FK，避免悬空引用）
    exec_in(conn, "DELETE FROM ai_citation WHERE file_id IN", &file_ids)?;
    exec_in(conn, "DELETE FROM ai_citation WHERE version_id IN", &ver_ids)?;
    exec_in(conn, "DELETE FROM ai_change_summary WHERE document_id IN", &doc_ids)?;
    exec_in(conn, "DELETE FROM ai_job WHERE reference_id IN", &doc_ids)?;

    // 核心元数据（子先父后）
    exec_in(conn, "DELETE FROM result WHERE task_id IN", task_ids)?;
    exec_in(conn, "DELETE FROM activity WHERE task_id IN", task_ids)?;
    exec_in(conn, "DELETE FROM archive WHERE task_id IN", task_ids)?;
    exec_in(conn, "DELETE FROM reminder WHERE task_id IN", task_ids)?;
    exec_in(conn, "UPDATE version SET restored_from=NULL WHERE document_id IN", &doc_ids)?;
    exec_in(conn, "DELETE FROM version WHERE document_id IN", &doc_ids)?;
    exec_in(conn, "DELETE FROM physical_file WHERE workspace_id IN", &ws_ids)?;
    exec_in(conn, "DELETE FROM document WHERE task_id IN", task_ids)?;
    exec_in(conn, "DELETE FROM workspace WHERE task_id IN", task_ids)?;

    // 检索索引（ref_id 以文本存储，CAST 比较）
    exec_in(conn, "DELETE FROM search_index WHERE kind='task' AND CAST(ref_id AS INTEGER) IN", task_ids)?;
    exec_in(conn, "DELETE FROM search_index WHERE kind='file' AND CAST(ref_id AS INTEGER) IN", &file_ids)?;
    exec_in(conn, "DELETE FROM search_index WHERE kind='version' AND CAST(ref_id AS INTEGER) IN", &ver_ids)?;

    // 任务：先解除父子自引用再删（子先父后由解除引用保证）
    exec_in(conn, "UPDATE task SET parent_id=NULL WHERE id IN", task_ids)?;
    exec_in(conn, "DELETE FROM task WHERE id IN", task_ids)?;

    // 孤儿快照 blob 清理（全局无 version 引用）；只删 CAS 存储文件
    let freed = cleanup_orphan_blobs(conn)?;
    tx.commit()?;
    Ok(freed)
}

/// 将任务自有工作目录移入回收站（优先 trash）；canonicalize 校验为真实目录，失败回退永久删除。
pub(crate) fn trash_own_dir(root: &str) -> bool {
    let canon = match std::fs::canonicalize(root) {
        Ok(c) => c,
        Err(_) => return false,
    };
    if !canon.is_dir() {
        return false;
    }
    if trash::delete(&canon).is_ok() {
        return true;
    }
    // 回收站不可用时回退永久删除（best-effort）
    std::fs::remove_dir_all(&canon).is_ok()
}

fn descendant_ids(conn: &Connection, id: i64) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "WITH RECURSIVE sub(id) AS (SELECT ?1 UNION ALL SELECT t.id FROM task t JOIN sub ON t.parent_id = sub.id) SELECT id FROM sub",
    )?;
    let rows = stmt.query_map([id], |r| r.get(0))?;
    let mut out = Vec::new();
    for r in rows { out.push(r?); }
    Ok(out)
}

const IN_BATCH: usize = 400;

fn placeholders(n: usize) -> String {
    std::iter::repeat("?").take(n).collect::<Vec<_>>().join(",")
}

pub(crate) fn exec_in(conn: &Connection, prefix: &str, ids: &[i64]) -> Result<usize> {
    if ids.is_empty() { return Ok(0); }
    let mut total = 0;
    for chunk in ids.chunks(IN_BATCH) {
        let sql = format!("{prefix} ({})", placeholders(chunk.len()));
        total += conn.execute(&sql, rusqlite::params_from_iter(chunk.iter()))?;
    }
    Ok(total)
}

fn select_ids_in(conn: &Connection, prefix: &str, ids: &[i64]) -> Result<Vec<i64>> {
    if ids.is_empty() { return Ok(Vec::new()); }
    let mut out = Vec::new();
    for chunk in ids.chunks(IN_BATCH) {
        let sql = format!("{prefix} ({})", placeholders(chunk.len()));
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk.iter()), |r| r.get(0))?;
        for r in rows { out.push(r?); }
    }
    Ok(out)
}

pub(crate) fn cleanup_orphan_blobs(conn: &Connection) -> Result<i64> {
    let hashes: Vec<String> = {
        let mut stmt = conn.prepare("SELECT hash FROM snapshot_blob WHERE hash NOT IN (SELECT blob_hash FROM version)")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        let mut v = Vec::new();
        for r in rows { v.push(r?); }
        v
    };
    let mut freed = 0i64;
    for h in hashes {
        let storage: Option<String> = conn
            .query_row("SELECT storage_path FROM snapshot_blob WHERE hash=?1", [&h], |r| r.get(0))
            .optional()?;
        if let Some(p) = storage {
            let _ = std::fs::remove_file(p);
        }
        conn.execute("DELETE FROM snapshot_blob WHERE hash=?1", [&h])?;
        freed += 1;
    }
    Ok(freed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::services::config;
    use tempfile::tempdir;

    fn conn() -> Connection {
        db::open_in_memory().unwrap()
    }

    fn new_task(conn: &Connection, title: &str) -> Task {
        create_task(
            conn,
            CreateTaskInput {
                title: title.into(),
                folder_strategy: Some("none".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .detail
        .task
    }

    #[test]
    fn codes_increment_and_unique() {
        let conn = conn();
        let a = new_task(&conn, "A");
        let b = new_task(&conn, "B");
        assert_eq!(a.code, "W-001");
        assert_eq!(b.code, "W-002");
        assert_ne!(a.code, b.code);
    }

    #[test]
    fn create_task_initial_status() {
        let conn = conn();
        let t = new_task(&conn, "默认待办");
        assert_eq!(t.status, TaskStatus::Todo);
        assert_eq!(t.progress, 0);
        assert!(t.completed_at.is_none());

        let done = create_task(
            &conn,
            CreateTaskInput {
                title: "已完成".into(),
                status: Some("已完成".into()),
                folder_strategy: Some("none".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .detail
        .task;
        assert_eq!(done.status, TaskStatus::Done);
        assert_eq!(done.progress, 100);
        assert!(done.completed_at.is_some());

        let r = create_task(
            &conn,
            CreateTaskInput {
                title: "取消".into(),
                status: Some("已取消".into()),
                folder_strategy: Some("none".into()),
                ..Default::default()
            },
        );
        assert!(matches!(r, Err(AppError::InvalidArg(_))));
    }

    #[test]
    fn illegal_transitions_rejected() {
        let conn = conn();
        let t = new_task(&conn, "任务");
        assert!(matches!(
            transition_task(&conn, t.id, "已完成", None),
            Err(AppError::Validation(_))
        ));
        transition_task(&conn, t.id, "进行中", None).unwrap();
        assert!(matches!(
            transition_task(&conn, t.id, "待办", None),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn cancel_requires_reason() {
        let conn = conn();
        let t = new_task(&conn, "任务");
        assert!(matches!(
            transition_task(&conn, t.id, "已取消", None),
            Err(AppError::Validation(_))
        ));
        transition_task(&conn, t.id, "已取消", Some("不需要了".into())).unwrap();
    }

    #[test]
    fn subtask_cycle_detected() {
        let conn = conn();
        let a = new_task(&conn, "父任务");
        let b = add_subtask(&conn, a.id, "子任务", None).unwrap();
        assert!(would_create_cycle(&conn, b.id, a.id).unwrap());
        assert!(!would_create_cycle(&conn, a.id, b.id).unwrap());
    }

    #[test]
    fn completion_gate_blocks_incomplete_subtask() {
        let conn = conn();
        let parent = new_task(&conn, "父任务");
        let sub = add_subtask(&conn, parent.id, "未完成子任务", None).unwrap();
        transition_task(&conn, parent.id, "进行中", None).unwrap();
        transition_task(&conn, parent.id, "待验收", None).unwrap();
        assert!(matches!(
            transition_task(&conn, parent.id, "已完成", None),
            Err(AppError::Validation(_))
        ));
        set_subtask_done(&conn, sub.id, true).unwrap();
        let done = transition_task(&conn, parent.id, "已完成", None).unwrap();
        assert_eq!(done.status, TaskStatus::Done);
        assert_eq!(done.progress, 100);
        assert!(done.completed_at.is_some());
    }

    #[test]
    fn reopen_clears_completed_at() {
        let conn = conn();
        let t = new_task(&conn, "任务");
        transition_task(&conn, t.id, "进行中", None).unwrap();
        transition_task(&conn, t.id, "待验收", None).unwrap();
        transition_task(&conn, t.id, "已完成", None).unwrap();
        let r = transition_task(&conn, t.id, "进行中", None).unwrap();
        assert_eq!(r.status, TaskStatus::InProgress);
        assert!(r.completed_at.is_none());
    }

    #[test]
    fn set_subtask_done_toggles_status_and_progress() {
        let conn = conn();
        let parent = new_task(&conn, "父任务");
        let sub = add_subtask(&conn, parent.id, "子", None).unwrap();
        let done = set_subtask_done(&conn, sub.id, true).unwrap();
        assert_eq!(done.status, TaskStatus::Done);
        assert_eq!(done.progress, 100);
        let undone = set_subtask_done(&conn, sub.id, false).unwrap();
        assert_eq!(undone.status, TaskStatus::Todo);
        assert_eq!(undone.progress, 0);
    }

    #[test]
    fn date_range_validated() {
        let conn = conn();
        let r = create_task(
            &conn,
            CreateTaskInput {
                title: "x".into(),
                start_at: Some("2026-01-02".into()),
                due_at: Some("2026-01-01".into()),
                folder_strategy: Some("none".into()),
                ..Default::default()
            },
        );
        assert!(matches!(r, Err(AppError::Validation(_))));
    }

    #[test]
    fn auto_workspace_creates_standard_dirs() {
        let conn = conn();
        let dir = tempdir().unwrap();
        let root = dir.path().join("root");
        config::set_root(&conn, &root.to_string_lossy()).unwrap();
        let topic = crate::services::topic::create_topic(&conn, "专题A", None, None, None).unwrap();
        let out = create_task(
            &conn,
            CreateTaskInput {
                title: "周报/总结".into(),
                topic_id: Some(topic.id),
                folder_strategy: Some("auto".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let ws = out.detail.workspace.expect("应创建 workspace");
        let p = std::path::Path::new(&ws.root_path);
        assert!(p.exists());
        for sub in ["01-任务要求", "02-参考资料", "03-过程材料", "04-正式成果"] {
            assert!(p.join(sub).exists(), "缺少子目录 {sub}");
        }
        // 标题清洗后目录名不含 "/"（原标题 "周报/总结"）
        assert_eq!(
            p.file_name().unwrap().to_string_lossy(),
            "W-001_周报总结"
        );
    }
}
