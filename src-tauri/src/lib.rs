mod commands;
mod jobs;
mod watch;

pub mod cas;
pub mod contract;
pub mod db;
pub mod error;
pub mod models;
pub mod services;

pub use rusqlite::Connection;

use jobs::JobRegistry;
use tauri::Manager;
use watch::WatchManager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let local = app
                .path()
                .app_local_data_dir()
                .map_err(|e| -> Box<dyn std::error::Error> { Box::new(e) })?;
            let xingji_dir = local.join("xingji");
            let selected_workspace = std::fs::read_to_string(xingji_dir.join(commands::WORKSPACE_SELECTION))
                .ok()
                .filter(|value| !value.is_empty());
            let db_path = selected_workspace
                .as_deref()
                .and_then(|value| services::backup::restored_database(std::path::Path::new(value)).ok())
                .unwrap_or_else(|| xingji_dir.join("xingji.db"));
            let conn = db::open(&db_path)
                .map_err(|e| -> Box<dyn std::error::Error> { Box::new(e) })?;
            let data_dir = xingji_dir.to_string_lossy().to_string();
            let snapshot_dir = xingji_dir.join("snapshots").to_string_lossy().to_string();
            services::config::ensure_defaults(&conn, &data_dir, &snapshot_dir)?;

            conn.execute(
                "UPDATE ai_job SET status = 'failed', error = '应用退出导致对话中断',
                    completed_at = datetime('now')
                 WHERE kind = 'chat_turn' AND status IN ('pending', 'running')",
                [],
            )?;

            // 已绑定主目录（重启补扫/监听的范围）
            let roots: Vec<String> = {
                let mut stmt = conn
                    .prepare("SELECT DISTINCT root_path FROM workspace WHERE mode = 'primary'")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            let db_path_str = db_path.to_string_lossy().into_owned();

            app.manage(commands::Db(std::sync::Mutex::new(conn)));
            app.manage(commands::DbPath(db_path_str.clone()));
            app.manage(JobRegistry::default());
            app.manage(WatchManager::default());

            let watch = app.state::<WatchManager>().inner().clone();
            watch.start(roots, db_path_str.clone(), app.handle().clone());

            // V1.1 P0 #1：常驻 AI Worker（独立 DB 连接、空闲休眠、单轮异常不 panic）。
            // 启动立即先跑一轮（等价原启动恢复），之后约 1.2s 轮询消费 pending 的
            // 变更总结 / 周期总结：watch 保存自动入队的总结无需重启或手动扫描即可完成。
            // 与手动扫描线程 / 直接 process 通过全局 pump 锁串行，避免同一 job 并发处理；
            // 句柄交由 Tauri 状态托管，退出时 Drop 仅置 stop 标志（不阻塞进程退出）。
            let ai_worker = services::summary::spawn_ai_worker(
                db_path_str.clone(),
                std::time::Duration::from_millis(services::summary::WORKER_INTERVAL_MS),
            );
            app.manage(ai_worker);

            // S5 FR-09：启动时按配置发送桌面提醒通知（每日去重，best-effort）
            let notify_app = app.handle().clone();
            let notify_db = db_path_str.clone();
            std::thread::spawn(move || {
                if let Ok(conn) = db::open(std::path::Path::new(&notify_db)) {
                    let _ = commands::send_reminder_notifications(&notify_app, &conn);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_config,
            commands::set_root,
            commands::list_topics,
            commands::create_topic,
            commands::update_topic,
            commands::set_topic_archived,
            commands::list_tasks,
            commands::get_task,
            commands::create_task,
            commands::update_task,
            commands::transition_task,
            commands::add_subtask,
            commands::set_subtask_done,
            commands::delete_subtask,
            commands::delete_task,
            commands::bind_workspace,
            commands::open_path,
            commands::scan_workspace,
            commands::list_files,
            commands::list_folders,
            commands::create_folder,
            commands::move_file,
            commands::delete_file,
            commands::create_file,
            commands::generate_version_file,
            commands::ensure_history_files,
            commands::get_watch_status,
            commands::suggest_groups,
            commands::group_files,
            commands::apply_group_suggestion,
            commands::undo_group_suggestion,
            commands::ungroup_file,
            commands::list_documents,
            commands::merge_documents,
            commands::split_document,
            commands::list_versions,
            commands::mark_version,
            commands::set_version_key,
            commands::restore_version,
            commands::set_version_config,
            commands::cleanup_snapshots,
            commands::get_job,
            commands::cancel_job,
            commands::add_activity,
            commands::list_activity,
            commands::correct_activity,
            commands::mark_result,
            commands::list_results,
            commands::validate_archive,
            commands::archive_task,
            commands::list_archives,
            commands::export_backup,
            commands::verify_backup,
            commands::restore_backup,
            commands::select_startup_workspace,
            commands::get_diagnostics,
            commands::export_logs,
            commands::list_models,
            commands::save_model,
            commands::delete_model,
            commands::set_model_enabled,
            commands::store_credential,
            commands::test_model,
            commands::set_model_route,
            commands::get_model_routes,
            commands::query_model_metrics,
            commands::enqueue_version_summary,
            commands::retry_summary,
            commands::cancel_summary,
            commands::list_summaries,
            commands::get_summary,
            commands::enqueue_period_summary,
            commands::list_period_summaries,
            commands::get_period_summary,
            commands::update_period_summary,
            commands::retry_period_summary,
            commands::list_sessions,
            commands::create_session,
            commands::rename_session,
            commands::delete_session,
            commands::list_messages,
            commands::send_message,
            commands::cancel_turn,
            commands::list_authorized_roots,
            commands::grant_root,
            commands::revoke_root,
            commands::search,
            commands::list_calendar,
            commands::list_timeline,
            commands::get_work_timeline,
            commands::list_reminders,
            commands::snooze_reminder,
            commands::dismiss_reminder,
            commands::set_reminder_config,
            commands::export_tasks,
            commands::preview_file,
            commands::diff_versions,
            commands::get_stats,
            commands::notify_reminders,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
