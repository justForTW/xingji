use crate::contract::{from_result, CmdResult};
use crate::error::{AppError, Result as AppResult};
use crate::models::{
    AppConfig, CreateTaskInput, DeleteResult, ListTasksInput, OpenPathResult, Task, TaskDetail, Topic,
    UpdateTaskInput, Workspace,
};
use crate::services;
use rusqlite::Connection;
use std::sync::Mutex;
use tauri::{command, State};

pub struct Db(pub Mutex<Connection>);

fn lock<'a>(state: &'a State<'_, Db>) -> std::sync::MutexGuard<'a, Connection> {
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn handle<T, F>(state: &State<Db>, f: F) -> CmdResult<T>
where
    F: FnOnce(&Connection) -> AppResult<T>,
{
    from_result(f(&lock(state)))
}

#[command(rename_all = "camelCase")]
pub fn get_config(state: State<Db>) -> CmdResult<AppConfig> {
    handle(&state, services::config::get_config)
}

#[command(rename_all = "camelCase")]
pub fn set_root(state: State<Db>, path: String) -> CmdResult<AppConfig> {
    handle(&state, |c| services::config::set_root(c, &path))
}

#[command(rename_all = "camelCase")]
pub fn list_topics(state: State<Db>, include_archived: Option<bool>) -> CmdResult<Vec<Topic>> {
    handle(&state, |c| {
        services::topic::list_topics(c, include_archived.unwrap_or(false))
    })
}

#[command(rename_all = "camelCase")]
pub fn create_topic(
    state: State<Db>,
    name: String,
    description: Option<String>,
    color: Option<String>,
    sort: Option<i64>,
) -> CmdResult<Topic> {
    handle(&state, |c| {
        services::topic::create_topic(c, &name, description.as_deref(), color.as_deref(), sort)
    })
}

#[command(rename_all = "camelCase")]
pub fn update_topic(
    state: State<Db>,
    id: i64,
    name: Option<String>,
    description: Option<String>,
    color: Option<String>,
    sort: Option<i64>,
) -> CmdResult<Topic> {
    handle(&state, |c| {
        services::topic::update_topic(c, id, name.as_deref(), description.as_deref(), color.as_deref(), sort)
    })
}

#[command(rename_all = "camelCase")]
pub fn set_topic_archived(state: State<Db>, id: i64, archived: bool) -> CmdResult<Topic> {
    handle(&state, |c| services::topic::set_topic_archived(c, id, archived))
}

#[command(rename_all = "camelCase")]
pub fn list_tasks(
    state: State<Db>,
    query: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    topic_id: Option<i64>,
    top_level: Option<bool>,
    sort: Option<String>,
) -> CmdResult<Vec<Task>> {
    let input = ListTasksInput { query, status, priority, topic_id, top_level, sort };
    handle(&state, |c| services::task::list_tasks(c, &input))
}

#[command(rename_all = "camelCase")]
pub fn get_task(state: State<Db>, id: i64) -> CmdResult<TaskDetail> {
    handle(&state, |c| services::task::get_task(c, id))
}

#[command(rename_all = "camelCase")]
pub fn create_task(
    state: State<Db>,
    title: String,
    topic_id: Option<i64>,
    parent_id: Option<i64>,
    source: Option<String>,
    requirement: Option<String>,
    acceptance: Option<String>,
    task_type: Option<String>,
    priority: Option<String>,
    start_at: Option<String>,
    due_at: Option<String>,
    note: Option<String>,
    folder_strategy: Option<String>,
    bind_path: Option<String>,
    status: Option<String>,
) -> CmdResult<TaskDetail> {
    let input = CreateTaskInput {
        title,
        topic_id,
        parent_id,
        source,
        requirement,
        acceptance,
        task_type,
        priority,
        start_at,
        due_at,
        note,
        folder_strategy,
        bind_path,
        status,
    };
    let guard = lock(&state);
    match services::task::create_task(&guard, input) {
        Ok(out) => match out.warning {
            Some(w) => CmdResult::ok_with_message(out.detail, w),
            None => CmdResult::ok(out.detail),
        },
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn update_task(
    state: State<Db>,
    id: i64,
    title: Option<String>,
    topic_id: Option<i64>,
    source: Option<String>,
    requirement: Option<String>,
    acceptance: Option<String>,
    task_type: Option<String>,
    priority: Option<String>,
    start_at: Option<String>,
    due_at: Option<String>,
    note: Option<String>,
    progress: Option<i64>,
) -> CmdResult<Task> {
    let input = UpdateTaskInput {
        id,
        title,
        topic_id,
        source,
        requirement,
        acceptance,
        task_type,
        priority,
        start_at,
        due_at,
        note,
        progress,
    };
    handle(&state, move |c| services::task::update_task(c, input))
}

#[command(rename_all = "camelCase")]
pub fn transition_task(
    state: State<Db>,
    id: i64,
    status: String,
    reason: Option<String>,
) -> CmdResult<Task> {
    handle(&state, |c| services::task::transition_task(c, id, &status, reason))
}

#[command(rename_all = "camelCase")]
pub fn add_subtask(
    state: State<Db>,
    parent_id: i64,
    title: String,
    due_at: Option<String>,
) -> CmdResult<Task> {
    handle(&state, |c| {
        services::task::add_subtask(c, parent_id, &title, due_at.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn set_subtask_done(state: State<Db>, id: i64, done: bool) -> CmdResult<Task> {
    handle(&state, |c| services::task::set_subtask_done(c, id, done))
}

#[command(rename_all = "camelCase")]
pub fn delete_subtask(state: State<Db>, id: i64) -> CmdResult<DeleteResult> {
    handle(&state, |c| services::task::delete_subtask(c, id))
}

#[command(rename_all = "camelCase")]
pub fn bind_workspace(state: State<Db>, task_id: i64, path: String) -> CmdResult<Workspace> {
    handle(&state, |c| services::workspace::bind_workspace(c, task_id, &path))
}

#[command(rename_all = "camelCase")]
pub fn open_path(state: State<Db>, path: String) -> CmdResult<OpenPathResult> {
    let guard = lock(&state);
    match services::workspace::is_path_allowed(&guard, &path) {
        Err(e) => CmdResult::err(&e),
        Ok(false) => CmdResult::err(&AppError::Permission("路径超出可访问范围".into())),
        Ok(true) => match tauri_plugin_opener::open_path(path, None::<String>) {
            Ok(()) => CmdResult::ok(OpenPathResult {}),
            Err(e) => CmdResult::err(&AppError::Internal(format!("打开失败：{e}"))),
        },
    }
}
