use crate::contract::{from_result, CmdResult};
use crate::error::{AppError, Result as AppResult};
use crate::jobs::{self, JobRegistry};
use crate::models::{
    Activity,
    AiChangeSummary,
    AppConfig,
    Archive,
    ArchiveValidation,
    CalendarTask,
    ChatJob,
    CreateTaskInput,
    DeleteFileResult,
    DeleteResult,
    DeleteTaskResult,
    Diagnostics,
    Document,
    EnqueueResult,
    ExportResult,
    FolderInfo,
    Grant,
    GroupChange,
    GroupSuggestion,
    JobId,
    JobInfo,
    ListTasksInput,
    Message,
    Metrics,
    Model,
    ModelRoute,
    GeneratedVersionFile,
    OpenPathResult,
    PeriodScope,
    PeriodSummary,
    PhysicalFile,
    Preview,
    Progress,
    ProgressEvent,
    Reminder,
    RestoreResult,
    RouteConfig,
    SaveModelInput,
    SearchHit,
    Session,
    Stats,
    Task,
    TaskDetail,
    TaskResult,
    TestResult,
    TimelineResult,
    TimelineTask,
    Topic,
    UpdateTaskInput,
    VerifyResult,
    Version,
    VersionDiff,
    WatchStatus,
    Workspace,
    EnsureHistoryResult,
};
use crate::services;
use crate::watch::WatchManager;
use rusqlite::Connection;
use std::sync::Mutex;
use tauri::{command, AppHandle, State};

pub struct Db(pub Mutex<Connection>);

/// 数据库路径（后台任务开独立连接用）。
pub struct DbPath(pub String);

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
    watch: State<WatchManager>,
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
        Ok(out) => {
            if let Some(ws) = out.detail.workspace.as_ref() {
                watch.inner().add_roots(vec![ws.root_path.clone()]);
            }
            match out.warning {
                Some(w) => CmdResult::ok_with_message(out.detail, w),
                None => CmdResult::ok(out.detail),
            }
        }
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
pub fn delete_task(state: State<Db>, id: i64, delete_files: Option<bool>) -> CmdResult<DeleteTaskResult> {
    handle(&state, |c| services::task::delete_task(c, id, delete_files.unwrap_or(false)))
}

#[command(rename_all = "camelCase")]
pub fn bind_workspace(
    state: State<Db>,
    watch: State<WatchManager>,
    task_id: i64,
    path: String,
) -> CmdResult<Workspace> {
    let g = lock(&state);
    match services::workspace::bind_workspace(&g, task_id, &path) {
        Ok(ws) => {
            drop(g);
            watch.inner().add_roots(vec![ws.root_path.clone()]);
            CmdResult::ok(ws)
        }
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn open_path(state: State<Db>, path: String) -> CmdResult<OpenPathResult> {
    let guard = lock(&state);
    match services::workspace::is_path_allowed(&guard, &path) {
        Err(e) => CmdResult::err(&e),
        Ok(false) => CmdResult::err(&AppError::Permission("路径超出可访问范围".into())),
        Ok(true) => match tauri_plugin_opener::open_path(services::path_for_shell_open(&path), None::<String>) {
            Ok(()) => CmdResult::ok(OpenPathResult {}),
            Err(e) => CmdResult::err(&AppError::Internal(format!("打开失败：{e}"))),
        },
    }
}

// ===== S2：文件与版本 =====

#[command(rename_all = "camelCase")]
pub fn scan_workspace(
    app: AppHandle,
    db_path: State<DbPath>,
    jobs: State<JobRegistry>,
    task_id: i64,
) -> CmdResult<JobId> {
    let registry = jobs.inner().clone();
    let job_id = registry.register("scan");
    let db = db_path.0.clone();
    let app = app.clone();
    let jid = job_id.clone();
    std::thread::spawn(move || {
        let conn = match crate::db::open(std::path::Path::new(&db)) {
            Ok(c) => c,
            Err(e) => {
                registry.fail(&jid, e.error_code(), e.to_string());
                return;
            }
        };
        let cancel_jid = jid.clone();
        let cancel_reg = registry.clone();
        let mut progress = |p: Progress| {
            jobs::emit_progress(
                &app,
                &ProgressEvent {
                    job_id: jid.clone(),
                    kind: "scan".into(),
                    phase: p.phase.clone(),
                    done: p.done,
                    total: p.total,
                    message: p.message,
                },
            );
        };
        let result = services::file::scan_workspace_sync(
            &conn,
            task_id,
            &mut progress,
            &move || cancel_reg.is_cancelled(&cancel_jid),
        );
        match result {
            Ok(r) => {
                if registry.is_cancelled(&jid) {
                    registry.mark_cancelled(&jid);
                } else {
                    registry.finish(&jid, serde_json::to_value(&r).ok());
                }
            }
            Err(e) => {
                if registry.is_cancelled(&jid) {
                    registry.mark_cancelled(&jid);
                } else {
                    registry.fail(&jid, e.error_code(), e.to_string());
                }
            }
        }
        // S4b：扫描产生快照后，补处理自动入队的变更总结（best-effort）
        let _ = services::summary::pump_pending(&conn);
    });
    CmdResult::ok(JobId { job_id })
}

#[command(rename_all = "camelCase")]
pub fn list_files(
    state: State<Db>,
    task_id: i64,
    folder: Option<String>,
    query: Option<String>,
    include_missing: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> CmdResult<Vec<PhysicalFile>> {
    handle(&state, |c| {
        services::file::list_files_paged(
            c,
            task_id,
            folder.as_deref(),
            query.as_deref(),
            include_missing.unwrap_or(false),
            limit,
            offset,
        )
    })
}

/// v0.5.3：工作目录真实文件夹（自定义 / 嵌套 / 空目录）+ 计数。
#[command(rename_all = "camelCase")]
pub fn list_folders(state: State<Db>, task_id: i64) -> CmdResult<Vec<FolderInfo>> {
    handle(&state, |c| services::file::list_folders(c, task_id))
}

/// v0.5.3：新建文件夹（parent=None → 根下；否则嵌套在已存在父目录下）。
#[command(rename_all = "camelCase")]
pub fn create_folder(
    state: State<Db>,
    task_id: i64,
    parent: Option<String>,
    name: String,
) -> CmdResult<FolderInfo> {
    handle(&state, |c| {
        services::file::create_folder(c, task_id, parent.as_deref(), &name)
    })
}

#[command(rename_all = "camelCase")]
pub fn get_watch_status(watch: State<WatchManager>) -> CmdResult<WatchStatus> {
    CmdResult::ok(watch.inner().status())
}

#[command(rename_all = "camelCase")]
pub fn move_file(state: State<Db>, file_id: i64, target_folder: String) -> CmdResult<PhysicalFile> {
    handle(&state, |c| services::file::move_file(c, file_id, &target_folder))
}

#[command(rename_all = "camelCase")]
pub fn delete_file(state: State<Db>, file_id: i64, delete_local: Option<bool>) -> CmdResult<DeleteFileResult> {
    handle(&state, |c| services::file::delete_file(c, file_id, delete_local.unwrap_or(false)))
}

#[command(rename_all = "camelCase")]
pub fn generate_version_file(state: State<Db>, version_id: i64) -> CmdResult<GeneratedVersionFile> {
    handle(&state, |c| services::version::generate_version_file(c, version_id))
}

#[command(rename_all = "camelCase")]
pub fn ensure_history_files(state: State<Db>, document_id: i64) -> CmdResult<EnsureHistoryResult> {
    handle(&state, |c| services::version::ensure_history_files(c, document_id))
}

#[command(rename_all = "camelCase")]
pub fn create_file(
    state: State<Db>,
    task_id: i64,
    folder: Option<String>,
    name: String,
    content: Option<String>,
) -> CmdResult<PhysicalFile> {
    handle(&state, |c| services::file::create_file(c, task_id, folder.as_deref(), &name, content.as_deref()))
}

#[command(rename_all = "camelCase")]
pub fn suggest_groups(state: State<Db>, task_id: i64) -> CmdResult<Vec<GroupSuggestion>> {
    handle(&state, |c| services::file::suggest_groups(c, task_id))
}

#[command(rename_all = "camelCase")]
pub fn group_files(
    state: State<Db>,
    file_ids: Vec<i64>,
    document_id: Option<i64>,
    title: Option<String>,
) -> CmdResult<Document> {
    handle(&state, |c| {
        services::file::group_files(c, &file_ids, document_id, title.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn apply_group_suggestion(state: State<Db>, file_ids: Vec<i64>, title: String) -> CmdResult<GroupChange> {
    handle(&state, |c| services::file::apply_group_suggestion(c, &file_ids, &title))
}

#[command(rename_all = "camelCase")]
pub fn undo_group_suggestion(state: State<Db>, change: GroupChange) -> CmdResult<OpenPathResult> {
    handle(&state, |c| {
        services::file::undo_group_suggestion(c, &change)?;
        Ok(OpenPathResult {})
    })
}

#[command(rename_all = "camelCase")]
pub fn ungroup_file(state: State<Db>, file_id: i64) -> CmdResult<PhysicalFile> {
    handle(&state, |c| services::file::ungroup_file(c, file_id))
}

#[command(rename_all = "camelCase")]
pub fn list_documents(state: State<Db>, task_id: i64) -> CmdResult<Vec<Document>> {
    handle(&state, |c| services::file::list_documents(c, task_id))
}

#[command(rename_all = "camelCase")]
pub fn merge_documents(state: State<Db>, source_id: i64, target_id: i64) -> CmdResult<Document> {
    handle(&state, |c| services::file::merge_documents(c, source_id, target_id))
}

#[command(rename_all = "camelCase")]
pub fn split_document(
    state: State<Db>,
    document_id: i64,
    file_ids: Vec<i64>,
    title: String,
) -> CmdResult<Document> {
    handle(&state, |c| {
        services::file::split_document(c, document_id, &file_ids, &title)
    })
}

#[command(rename_all = "camelCase")]
pub fn list_versions(
    state: State<Db>,
    document_id: i64,
    kind: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> CmdResult<Vec<Version>> {
    handle(&state, |c| {
        services::version::list_versions_paged(c, document_id, kind.as_deref(), limit, offset)
    })
}

#[command(rename_all = "camelCase")]
pub fn mark_version(
    state: State<Db>,
    document_id: i64,
    file_id: Option<i64>,
    version_id: Option<i64>,
    label: String,
    note: Option<String>,
    biz_kind: Option<String>,
) -> CmdResult<Version> {
    handle(&state, |c| {
        services::version::mark_version(
            c,
            document_id,
            file_id,
            version_id,
            &label,
            note.as_deref(),
            biz_kind.as_deref(),
        )
    })
}

#[command(rename_all = "camelCase")]
pub fn set_version_key(state: State<Db>, version_id: i64, key: bool) -> CmdResult<Version> {
    handle(&state, |c| services::version::set_version_key(c, version_id, key))
}

#[command(rename_all = "camelCase")]
pub fn restore_version(
    state: State<Db>,
    version_id: i64,
    mode: String,
    target_path: Option<String>,
) -> CmdResult<RestoreResult> {
    handle(&state, |c| {
        services::version::restore_version(c, version_id, &mode, target_path.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn set_version_config(
    state: State<Db>,
    version_auto_save: Option<bool>,
    retention_days: Option<i64>,
    capacity_mb: Option<i64>,
    ignore_rules: Option<Vec<String>>,
) -> CmdResult<AppConfig> {
    handle(&state, |c| {
        services::config::set_version_config(
            c,
            version_auto_save,
            retention_days,
            capacity_mb,
            ignore_rules,
        )
    })
}

#[command(rename_all = "camelCase")]
pub fn cleanup_snapshots(
    app: AppHandle,
    db_path: State<DbPath>,
    jobs: State<JobRegistry>,
) -> CmdResult<JobId> {
    let registry = jobs.inner().clone();
    let job_id = registry.register("cleanup");
    let db = db_path.0.clone();
    let app = app.clone();
    let jid = job_id.clone();
    std::thread::spawn(move || {
        let conn = match crate::db::open(std::path::Path::new(&db)) {
            Ok(c) => c,
            Err(e) => {
                registry.fail(&jid, e.error_code(), e.to_string());
                return;
            }
        };
        let cancel_jid = jid.clone();
        let cancel_reg = registry.clone();
        let mut progress = |p: Progress| {
            jobs::emit_progress(
                &app,
                &ProgressEvent {
                    job_id: jid.clone(),
                    kind: "cleanup".into(),
                    phase: p.phase.clone(),
                    done: p.done,
                    total: p.total,
                    message: p.message,
                },
            );
        };
        let result = services::version::cleanup_snapshots_sync(
            &conn,
            &mut progress,
            &move || cancel_reg.is_cancelled(&cancel_jid),
        );
        match result {
            Ok(r) => registry.finish(&jid, serde_json::to_value(&r).ok()),
            Err(e) => registry.fail(&jid, e.error_code(), e.to_string()),
        }
    });
    CmdResult::ok(JobId { job_id })
}

#[command(rename_all = "camelCase")]
pub fn get_job(jobs: State<JobRegistry>, job_id: String) -> CmdResult<JobInfo> {
    match jobs.inner().get(&job_id) {
        Some(info) => CmdResult::ok(info),
        None => CmdResult::err(&AppError::NotFound(format!("作业 {job_id} 不存在"))),
    }
}

#[command(rename_all = "camelCase")]
pub fn cancel_job(jobs: State<JobRegistry>, job_id: String) -> CmdResult<OpenPathResult> {
    jobs.inner().cancel(&job_id);
    CmdResult::ok(OpenPathResult {})
}

// ===== S3：办理记录 / 成果 / 归档 / 备份 / 诊断 =====

#[command(rename_all = "camelCase")]
pub fn add_activity(
    state: State<Db>,
    task_id: i64,
    kind: String,
    content: String,
    summary: Option<String>,
) -> CmdResult<Activity> {
    handle(&state, |c| {
        services::activity::add_activity(c, task_id, &kind, &content, summary.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn list_activity(state: State<Db>, task_id: i64) -> CmdResult<Vec<Activity>> {
    handle(&state, |c| services::activity::list_activity(c, task_id))
}

#[command(rename_all = "camelCase")]
pub fn correct_activity(state: State<Db>, id: i64, content: String) -> CmdResult<Activity> {
    handle(&state, |c| services::activity::correct_activity(c, id, &content))
}

#[command(rename_all = "camelCase")]
pub fn mark_result(
    state: State<Db>,
    task_id: i64,
    version_id: i64,
    name: String,
    result_type: Option<String>,
    formed_at: Option<String>,
    purpose: Option<String>,
) -> CmdResult<TaskResult> {
    handle(&state, |c| {
        services::result::mark_result(
            c,
            task_id,
            version_id,
            &name,
            result_type.as_deref(),
            formed_at.as_deref(),
            purpose.as_deref(),
        )
    })
}

#[command(rename_all = "camelCase")]
pub fn list_results(
    state: State<Db>,
    task_id: Option<i64>,
    topic_id: Option<i64>,
    result_type: Option<String>,
) -> CmdResult<Vec<TaskResult>> {
    handle(&state, |c| {
        services::result::list_results(c, task_id, topic_id, result_type.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn validate_archive(state: State<Db>, task_id: i64) -> CmdResult<ArchiveValidation> {
    handle(&state, |c| services::archive::validate_archive(c, task_id))
}

#[command(rename_all = "camelCase")]
pub fn archive_task(
    state: State<Db>,
    task_id: i64,
    no_result_reason: Option<String>,
) -> CmdResult<Archive> {
    handle(&state, |c| {
        services::archive::archive_task(c, task_id, no_result_reason.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn list_archives(
    state: State<Db>,
    task_id: Option<i64>,
    topic_id: Option<i64>,
) -> CmdResult<Vec<Archive>> {
    handle(&state, |c| services::archive::list_archives(c, task_id, topic_id))
}

#[command(rename_all = "camelCase")]
pub fn export_backup(
    app: AppHandle,
    db_path: State<DbPath>,
    jobs: State<JobRegistry>,
    dest_path: String,
    include_originals: bool,
) -> CmdResult<JobId> {
    let registry = jobs.inner().clone();
    let job_id = registry.register("backup");
    let db = db_path.0.clone();
    let app = app.clone();
    let jid = job_id.clone();
    std::thread::spawn(move || {
        let conn = match crate::db::open(std::path::Path::new(&db)) {
            Ok(c) => c,
            Err(e) => {
                registry.fail(&jid, e.error_code(), e.to_string());
                return;
            }
        };
        let cancel_jid = jid.clone();
        let cancel_reg = registry.clone();
        let mut progress = |p: Progress| {
            jobs::emit_progress(
                &app,
                &ProgressEvent {
                    job_id: jid.clone(),
                    kind: "backup".into(),
                    phase: p.phase.clone(),
                    done: p.done,
                    total: p.total,
                    message: p.message,
                },
            );
        };
        let result = services::backup::export_backup_sync(
            &conn,
            &dest_path,
            include_originals,
            &mut progress,
            &move || cancel_reg.is_cancelled(&cancel_jid),
        );
        match result {
            Ok(path) => registry.finish(&jid, Some(serde_json::json!({ "backupPath": path }))),
            Err(e) => registry.fail(&jid, e.error_code(), e.to_string()),
        }
    });
    CmdResult::ok(JobId { job_id })
}

#[command(rename_all = "camelCase")]
pub fn verify_backup(backup_path: String) -> CmdResult<VerifyResult> {
    match services::backup::verify_backup(&backup_path) {
        Ok(v) => CmdResult::ok(v),
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn restore_backup(
    app: AppHandle,
    jobs: State<JobRegistry>,
    backup_path: String,
    dest_dir: String,
) -> CmdResult<JobId> {
    let registry = jobs.inner().clone();
    let job_id = registry.register("restore");
    let app = app.clone();
    let jid = job_id.clone();
    std::thread::spawn(move || {
        let cancel_jid = jid.clone();
        let cancel_reg = registry.clone();
        let mut progress = |p: Progress| {
            jobs::emit_progress(
                &app,
                &ProgressEvent {
                    job_id: jid.clone(),
                    kind: "restore".into(),
                    phase: p.phase.clone(),
                    done: p.done,
                    total: p.total,
                    message: p.message,
                },
            );
        };
        let result = services::backup::restore_backup_sync(
            &backup_path,
            &dest_dir,
            &mut progress,
            &move || cancel_reg.is_cancelled(&cancel_jid),
        );
        match result {
            Ok(path) => registry.finish(&jid, Some(serde_json::json!({ "restorePath": path }))),
            Err(e) => registry.fail(&jid, e.error_code(), e.to_string()),
        }
    });
    CmdResult::ok(JobId { job_id })
}

pub const WORKSPACE_SELECTION: &str = "startup-workspace";

#[command(rename_all = "camelCase")]
pub fn select_startup_workspace(
    app: AppHandle,
    state: State<Db>,
    restore_path: Option<String>,
) -> CmdResult<OpenPathResult> {
    use tauri::Manager;
    handle(&state, |_| {
        let app_dir = app.path().app_local_data_dir()
            .map_err(|e| AppError::Internal(e.to_string()))?
            .join("xingji");
        let selection = match restore_path {
            Some(path) => {
                let db = services::backup::restored_database(std::path::Path::new(&path))?;
                db.parent().ok_or_else(|| AppError::Validation("恢复目录无效".into()))?
                    .to_string_lossy().into_owned()
            }
            None => String::new(),
        };
        let temp = app_dir.join("startup-workspace.tmp");
        std::fs::write(&temp, selection)?;
        std::fs::rename(temp, app_dir.join(WORKSPACE_SELECTION))?;
        Ok(OpenPathResult {})
    })
}

#[command(rename_all = "camelCase")]
pub fn get_diagnostics(
    state: State<Db>,
    db_path: State<DbPath>,
    watch: State<WatchManager>,
    jobs: State<JobRegistry>,
) -> CmdResult<Diagnostics> {
    let ws = watch.inner().status();
    let errors = jobs.inner().recent_errors();
    let dbp = db_path.0.clone();
    handle(&state, |c| {
        services::diagnostics::collect(c, ws.running, Some(std::path::Path::new(&dbp)), errors)
    })
}

#[command(rename_all = "camelCase")]
pub fn export_logs(state: State<Db>, dest_path: String) -> CmdResult<OpenPathResult> {
    handle(&state, |c| {
        services::diagnostics::export_logs(c, &dest_path)?;
        Ok(OpenPathResult {})
    })
}

// ===== S4a：模型管理 =====

#[command(rename_all = "camelCase")]
pub fn list_models(state: State<Db>) -> CmdResult<Vec<Model>> {
    handle(&state, services::model::list_models)
}

#[command(rename_all = "camelCase")]
pub fn save_model(
    state: State<Db>,
    id: Option<i64>,
    name: String,
    provider: String,
    protocol: String,
    base_url: String,
    model_key: String,
    context_limit: Option<i64>,
    capabilities: Option<String>,
    timeout_ms: Option<i64>,
    enabled: Option<bool>,
    secret_ref: Option<String>,
) -> CmdResult<Model> {
    let input = SaveModelInput {
        id,
        name,
        provider,
        protocol,
        base_url,
        model_key,
        context_limit,
        capabilities,
        timeout_ms,
        enabled,
        secret_ref,
    };
    handle(&state, move |c| services::model::save_model(c, input))
}

#[command(rename_all = "camelCase")]
pub fn delete_model(state: State<Db>, id: i64) -> CmdResult<DeleteResult> {
    handle(&state, |c| services::model::delete_model(c, id))
}

#[command(rename_all = "camelCase")]
pub fn set_model_enabled(state: State<Db>, id: i64, enabled: bool) -> CmdResult<Model> {
    handle(&state, |c| services::model::set_model_enabled(c, id, enabled))
}

#[command(rename_all = "camelCase")]
pub fn store_credential(r#ref: String, secret: String) -> CmdResult<OpenPathResult> {
    match services::credential::store(&r#ref, &secret) {
        Ok(()) => CmdResult::ok(OpenPathResult {}),
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn test_model(state: State<Db>, id: i64) -> CmdResult<TestResult> {
    handle(&state, |c| services::model::test_model(c, id))
}

#[command(rename_all = "camelCase")]
pub fn set_model_route(
    state: State<Db>,
    scenario: String,
    model_id: i64,
    fallback_id: Option<i64>,
    config: Option<RouteConfig>,
) -> CmdResult<ModelRoute> {
    handle(&state, |c| {
        services::model::set_model_route(c, &scenario, model_id, fallback_id, config)
    })
}

#[command(rename_all = "camelCase")]
pub fn get_model_routes(state: State<Db>) -> CmdResult<Vec<ModelRoute>> {
    handle(&state, services::model::get_model_routes)
}

#[command(rename_all = "camelCase")]
pub fn query_model_metrics(
    state: State<Db>,
    model_id: Option<i64>,
    scenario: Option<String>,
    from: Option<String>,
    to: Option<String>,
) -> CmdResult<Metrics> {
    handle(&state, |c| {
        services::model::query_model_metrics(c, model_id, scenario.as_deref(), from.as_deref(), to.as_deref())
    })
}

// ===== S4b：版本变更总结 =====

fn spawn_summary_worker(app: AppHandle, db_path: String, summary_id: i64) {
    std::thread::spawn(move || {
        let conn = match crate::db::open(std::path::Path::new(&db_path)) {
            Ok(c) => c,
            Err(_) => return,
        };
        let app2 = app.clone();
        let emit = move |sid: i64, status: &str| {
            use tauri::Emitter;
            let _ = app2.emit(
                "summary://status",
                serde_json::json!({ "summaryId": sid, "status": status }),
            );
        };
        let _ = services::summary::process(&conn, summary_id, &emit);
    });
}

#[command(rename_all = "camelCase")]
pub fn enqueue_version_summary(
    app: AppHandle,
    state: State<Db>,
    db_path: State<DbPath>,
    document_id: i64,
    from_version_id: Option<i64>,
    to_version_id: i64,
) -> CmdResult<EnqueueResult> {
    let guard = lock(&state);
    match services::summary::enqueue(&guard, document_id, from_version_id, to_version_id) {
        Ok(res) => {
            if res.triggered {
                spawn_summary_worker(app.clone(), db_path.0.clone(), res.summary_id);
            }
            CmdResult::ok(res)
        }
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn retry_summary(
    app: AppHandle,
    state: State<Db>,
    db_path: State<DbPath>,
    summary_id: i64,
) -> CmdResult<EnqueueResult> {
    let guard = lock(&state);
    match services::summary::retry(&guard, summary_id) {
        Ok(res) => {
            spawn_summary_worker(app.clone(), db_path.0.clone(), res.summary_id);
            CmdResult::ok(res)
        }
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn cancel_summary(state: State<Db>, job_id: i64) -> CmdResult<OpenPathResult> {
    handle(&state, |c| {
        services::summary::cancel(c, job_id)?;
        Ok(OpenPathResult {})
    })
}

#[command(rename_all = "camelCase")]
pub fn list_summaries(
    state: State<Db>,
    document_id: Option<i64>,
    version_id: Option<i64>,
) -> CmdResult<Vec<AiChangeSummary>> {
    handle(&state, |c| services::summary::list_summaries(c, document_id, version_id))
}

#[command(rename_all = "camelCase")]
pub fn get_summary(state: State<Db>, id: i64) -> CmdResult<AiChangeSummary> {
    handle(&state, |c| services::summary::get_summary(c, id))
}

// ===== S4d：周期工作总结 =====

fn spawn_period_worker(app: AppHandle, db_path: String, id: i64, job_id: Option<i64>) {
    std::thread::spawn(move || {
        let conn = match crate::db::open(std::path::Path::new(&db_path)) {
            Ok(c) => c,
            Err(_) => return,
        };
        let app2 = app.clone();
        let emit = move |p: Progress| {
            use tauri::Emitter;
            let _ = app2.emit(
                "job://progress",
                serde_json::json!({
                    "jobId": job_id,
                    "kind": "period_summary",
                    "phase": p.phase,
                    "done": p.done,
                    "total": p.total,
                    "message": p.message,
                }),
            );
        };
        let _ = services::period_summary::process(&conn, id, &emit);
    });
}

#[command(rename_all = "camelCase")]
pub fn enqueue_period_summary(
    app: AppHandle,
    state: State<Db>,
    db_path: State<DbPath>,
    period_kind: String,
    start: String,
    end: String,
    scope: Option<PeriodScope>,
) -> CmdResult<EnqueueResult> {
    let guard = lock(&state);
    match services::period_summary::enqueue(&guard, &period_kind, &start, &end, scope) {
        Ok(res) => {
            if res.triggered {
                spawn_period_worker(app.clone(), db_path.0.clone(), res.summary_id, res.job_id);
            }
            CmdResult::ok(res)
        }
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn list_period_summaries(
    state: State<Db>,
    period_kind: Option<String>,
) -> CmdResult<Vec<PeriodSummary>> {
    handle(&state, |c| services::period_summary::list_period_summaries(c, period_kind.as_deref()))
}

#[command(rename_all = "camelCase")]
pub fn get_period_summary(state: State<Db>, id: i64) -> CmdResult<PeriodSummary> {
    handle(&state, |c| services::period_summary::get_period_summary(c, id))
}

#[command(rename_all = "camelCase")]
pub fn update_period_summary(
    state: State<Db>,
    id: i64,
    content: serde_json::Value,
    notes: Option<String>,
) -> CmdResult<PeriodSummary> {
    handle(&state, |c| services::period_summary::update(c, id, content, notes))
}

#[command(rename_all = "camelCase")]
pub fn retry_period_summary(
    app: AppHandle,
    state: State<Db>,
    db_path: State<DbPath>,
    id: i64,
) -> CmdResult<EnqueueResult> {
    let guard = lock(&state);
    match services::period_summary::retry(&guard, id) {
        Ok(res) => {
            spawn_period_worker(app.clone(), db_path.0.clone(), res.summary_id, res.job_id);
            CmdResult::ok(res)
        }
        Err(e) => CmdResult::err(&e),
    }
}

// ===== S4c：Harness 对话与权限 =====

#[command(rename_all = "camelCase")]
pub fn list_sessions(state: State<Db>) -> CmdResult<Vec<Session>> {
    handle(&state, services::chat::list_sessions)
}

#[command(rename_all = "camelCase")]
pub fn create_session(
    state: State<Db>,
    title: Option<String>,
    model_id: Option<i64>,
    scope: Option<crate::models::ChatScope>,
) -> CmdResult<Session> {
    handle(&state, |c| services::chat::create_session(c, title.as_deref(), model_id, scope))
}

#[command(rename_all = "camelCase")]
pub fn rename_session(state: State<Db>, id: i64, title: String) -> CmdResult<Session> {
    handle(&state, |c| services::chat::rename_session(c, id, &title))
}

#[command(rename_all = "camelCase")]
pub fn delete_session(state: State<Db>, id: i64) -> CmdResult<DeleteResult> {
    handle(&state, |c| services::chat::delete_session(c, id))
}

#[command(rename_all = "camelCase")]
pub fn list_messages(state: State<Db>, session_id: i64) -> CmdResult<Vec<Message>> {
    handle(&state, |c| services::chat::list_messages(c, session_id))
}

#[command(rename_all = "camelCase")]
pub fn send_message(
    app: AppHandle,
    state: State<Db>,
    db_path: State<DbPath>,
    session_id: i64,
    content: String,
    scope: Option<crate::models::ChatScope>,
    model_id: Option<i64>,
    regenerate: Option<bool>,
) -> CmdResult<ChatJob> {
    let regenerate = regenerate.unwrap_or(false);
    let guard = lock(&state);
    if services::chat::turn_is_running(session_id) {
        return CmdResult::err(&AppError::Conflict("此会话已有正在执行的对话".into()));
    }
    let session = match services::chat::session_by_id(&guard, session_id) {
        Ok(session) => session,
        Err(e) => return CmdResult::err(&e),
    };
    let session_scope_env = services::chat::scope_env(session.scope.as_ref());
    let input = if regenerate {
        match services::chat::regenerate_input(&guard, session_id) {
            Ok(s) => s,
            Err(e) => return CmdResult::err(&e),
        }
    } else {
        content
    };
    let prepared = services::chat::prepare_turn(&guard, session_id, model_id, scope);
    use tauri::Manager;
    let carrier_dir = app.path().resource_dir().ok().map(|dir| dir.join("carrier"));
    let bundled_path = |key, macos_name, windows_name| {
        let configured = services::config::get(&guard, key).ok().flatten().filter(|path| !path.is_empty());
        if let Some(path) = configured.as_ref().filter(|path| std::path::Path::new(path).is_file()) {
            return path.clone();
        }
        let name = if cfg!(windows) { windows_name } else { macos_name };
        carrier_dir.as_ref().map(|dir| dir.join(name)).filter(|path| path.is_file())
            .map(|path| path.to_string_lossy().into_owned())
            .or(configured)
            .unwrap_or_default()
    };
    let wrapper = bundled_path("dshWrapperPath", "dsh-node-wrapper", "dsh-node-wrapper.cmd");
    let mcp_bin = bundled_path("xingjiMcpBin", "xingji-mcp", "xingji-mcp.exe");
    let data_dir = services::config::get(&guard, services::config::KEY_DATA_DIR).ok().flatten().unwrap_or_default();
    let dbp = db_path.0.clone();
    drop(guard);
    match prepared {
        Ok((job, flag, creds)) => {
            // 单一事实来源：载体 provider/baseUrl/modelKey 全部来自 prepare_turn 已解析的同一模型
            // （不再二次解析默认路由，也不回落 mock）；凭据同样由该模型 secretRef 读取。
            let job_id = job.job_id;
            let effective_scope = job.scope.clone();
            let scope_env = services::chat::scope_env(effective_scope.as_ref());
            let home = std::path::Path::new(&data_dir)
                .join("dsh-home")
                .to_string_lossy()
                .into_owned();
            let app2 = app.clone();
            std::thread::spawn(move || {
                use services::chat::{self, TurnOutcome};
                use tauri::{Emitter, Manager};
                let emit = |ty: &str, payload: serde_json::Value| {
                    let _ = app2.emit(
                        "chat://event",
                        serde_json::json!({ "sessionId": session_id, "type": ty, "payload": payload }),
                    );
                };
                let conn = match crate::db::open(std::path::Path::new(&dbp)) {
                    Ok(c) => c,
                    Err(e) => {
                        let outcome = TurnOutcome::Failed(e.to_string());
                        let state = app2.state::<Db>();
                        let _ = chat::finish_turn(&lock(&state), job_id, session_id, &outcome);
                        outcome.emit(&emit);
                        return;
                    }
                };
                let patch_dir = std::path::Path::new(&home)
                    .join("turn-patches")
                    .join(job_id.to_string());
                let result = (|| -> AppResult<TurnOutcome> {
                    services::ai_job::set_status(&conn, job_id, "running", None)?;
                    let patches = services::harness::build_controlled_patches(
                        &patch_dir.to_string_lossy(), &mcp_bin, &dbp, &creds.provider, &creds.base_url, &creds.model_key,
                        "XINGJI_LLM_API_KEY",
                    )?;
                    let env = vec![
                        ("XINGJI_LLM_API_KEY".to_string(), creds.api_key.clone()),
                        (chat::CHAT_SCOPE_ENV.to_string(), scope_env.unwrap_or_default()),
                        (chat::SESSION_SCOPE_ENV.to_string(), session_scope_env.unwrap_or_default()),
                    ];
                    let config = services::harness::CarrierConfig {
                        wrapper_path: wrapper,
                        profile: "sdk-minimal".into(),
                        home,
                        cwd: data_dir,
                        provider: creds.provider,
                        model: creds.model_key,
                        max_tokens: 2048,
                        patches,
                        env,
                    };
                    let mut carrier = services::harness::ProcessCarrier::new(config, flag.clone());
                    chat::execute_turn(
                        &conn, session_id, &input, &mut carrier, &emit, &flag, regenerate,
                        effective_scope.as_ref(),
                    )
                })();
                let _ = std::fs::remove_dir_all(&patch_dir);
                let mut outcome = result.unwrap_or_else(|e| TurnOutcome::Failed(e.to_string()));
                if let Err(e) = chat::finish_turn(&conn, job_id, session_id, &outcome) {
                    outcome = TurnOutcome::Failed(e.to_string());
                }
                outcome.emit(&emit);
            });
            CmdResult::ok(job)
        }
        Err(e) => CmdResult::err(&e),
    }
}

#[command(rename_all = "camelCase")]
pub fn cancel_turn(session_id: i64) -> CmdResult<OpenPathResult> {
    services::chat::cancel_turn(session_id);
    CmdResult::ok(OpenPathResult {})
}

#[command(rename_all = "camelCase")]
pub fn list_authorized_roots(state: State<Db>) -> CmdResult<Vec<Grant>> {
    handle(&state, services::permission::list_authorized_roots)
}

#[command(rename_all = "camelCase")]
pub fn grant_root(
    state: State<Db>,
    path: String,
    scope: Option<String>,
    mode: Option<String>,
    expires_at: Option<String>,
) -> CmdResult<Grant> {
    handle(&state, |c| {
        services::permission::grant_root(c, &path, scope.as_deref(), mode.as_deref(), expires_at.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn revoke_root(state: State<Db>, id: i64) -> CmdResult<OpenPathResult> {
    let guard = lock(&state);
    match services::permission::revoke_root(&guard, id) {
        Ok(root) => {
            // 即时中止 scope=paths 含失效目录的进行中轮次（失败关闭）
            services::chat::abort_turns_for_path(&root);
            CmdResult::ok(OpenPathResult {})
        }
        Err(e) => CmdResult::err(&e),
    }
}

// ===== S5 =====

#[command(rename_all = "camelCase")]
pub fn search(
    state: State<Db>,
    query: String,
    kinds: Option<Vec<String>>,
    topic_id: Option<i64>,
    from: Option<String>,
    to: Option<String>,
) -> CmdResult<Vec<SearchHit>> {
    handle(&state, |c| {
        services::search::ensure_indexed(c)?;
        services::search::search(c, &query, kinds.as_deref(), topic_id, from.as_deref(), to.as_deref())
    })
}

#[command(rename_all = "camelCase")]
pub fn list_calendar(state: State<Db>, from: String, to: String) -> CmdResult<Vec<CalendarTask>> {
    handle(&state, |c| services::calendar::list_calendar(c, &from, &to))
}

#[command(rename_all = "camelCase")]
pub fn list_timeline(state: State<Db>, topic_id: Option<i64>) -> CmdResult<Vec<TimelineTask>> {
    handle(&state, |c| services::calendar::list_timeline(c, topic_id))
}

/// v0.4 工作时间轴：聚合版本/文件/办理记录/对话/成果/任务创建。
/// 参数与前端固定契约一致：`from`、`to`（YYYY-MM-DD，含当日）、`taskId`、`kinds`（空=全部）。
#[command(rename_all = "camelCase")]
pub fn get_work_timeline(
    state: State<Db>,
    from: Option<String>,
    to: Option<String>,
    task_id: Option<i64>,
    kinds: Option<Vec<String>>,
) -> CmdResult<TimelineResult> {
    handle(&state, |c| {
        services::timeline::get_local_work_timeline(
            c,
            from.as_deref(),
            to.as_deref(),
            task_id,
            kinds.as_deref(),
        )
    })
}

#[command(rename_all = "camelCase")]
pub fn list_reminders(state: State<Db>) -> CmdResult<Vec<Reminder>> {
    handle(&state, services::reminder::list_reminders)
}

#[command(rename_all = "camelCase")]
pub fn snooze_reminder(state: State<Db>, task_id: i64, until: String) -> CmdResult<OpenPathResult> {
    handle(&state, |c| {
        services::reminder::snooze_reminder(c, task_id, &until)?;
        Ok(OpenPathResult {})
    })
}

#[command(rename_all = "camelCase")]
pub fn dismiss_reminder(state: State<Db>, task_id: i64) -> CmdResult<OpenPathResult> {
    handle(&state, |c| {
        services::reminder::dismiss_reminder(c, task_id)?;
        Ok(OpenPathResult {})
    })
}

#[command(rename_all = "camelCase")]
pub fn set_reminder_config(
    state: State<Db>,
    enabled: Option<bool>,
    due_soon_days: Option<i64>,
    system_notifications: Option<bool>,
) -> CmdResult<AppConfig> {
    handle(&state, |c| services::config::set_reminder_config(c, enabled, due_soon_days, system_notifications))
}

#[command(rename_all = "camelCase")]
pub fn export_tasks(
    state: State<Db>,
    topic_id: Option<i64>,
    from: Option<String>,
    to: Option<String>,
    status: Option<String>,
    format: String,
    dest_path: String,
) -> CmdResult<ExportResult> {
    handle(&state, |c| {
        services::export::export_tasks(c, topic_id, from.as_deref(), to.as_deref(), status.as_deref(), &format, &dest_path)
    })
}

#[command(rename_all = "camelCase")]
pub fn preview_file(state: State<Db>, file_id: i64) -> CmdResult<Preview> {
    handle(&state, |c| services::preview::preview_file(c, file_id))
}

#[command(rename_all = "camelCase")]
pub fn diff_versions(state: State<Db>, from_version_id: i64, to_version_id: i64) -> CmdResult<VersionDiff> {
    handle(&state, |c| services::version_diff::diff_versions(c, from_version_id, to_version_id))
}

#[command(rename_all = "camelCase")]
pub fn get_stats(
    state: State<Db>,
    from: Option<String>,
    to: Option<String>,
    topic_id: Option<i64>,
) -> CmdResult<Stats> {
    handle(&state, |c| services::stats::get_stats(c, from.as_deref(), to.as_deref(), topic_id))
}

/// S5 FR-09：systemNotifications 开启时，对超期/临期提醒发桌面通知（每日去重）。
pub fn send_reminder_notifications(app: &AppHandle, conn: &Connection) -> AppResult<i64> {
    let cfg = services::config::get_config(conn)?;
    if !cfg.reminder_enabled || !cfg.system_notifications {
        return Ok(0);
    }
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let last = services::config::get(conn, "lastReminderNotifyDate")?.unwrap_or_default();
    if last == today {
        return Ok(0);
    }
    let rs = services::reminder::list_reminders(conn)?;
    let overdue = rs.iter().filter(|r| r.kind == "overdue").count();
    let soon = rs.iter().filter(|r| r.kind == "due_soon").count();
    if overdue + soon == 0 {
        return Ok(0);
    }
    use tauri_plugin_notification::NotificationExt;
    let body = format!("超期 {overdue} 项 · 临期 {soon} 项，请及时处理");
    let _ = app.notification().builder().title("行迹 · 任务提醒").body(body).show();
    services::config::set(conn, "lastReminderNotifyDate", &today)?;
    Ok((overdue + soon) as i64)
}

#[command(rename_all = "camelCase")]
pub fn notify_reminders(app: AppHandle, state: State<Db>) -> CmdResult<i64> {
    let guard = lock(&state);
    from_result(send_reminder_notifications(&app, &guard))
}
