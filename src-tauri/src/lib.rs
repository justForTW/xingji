mod commands;

pub mod contract;
pub mod db;
pub mod error;
pub mod models;
pub mod services;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let local = app
                .path()
                .app_local_data_dir()
                .map_err(|e| -> Box<dyn std::error::Error> { Box::new(e) })?;
            let xingji_dir = local.join("xingji");
            let db_path = xingji_dir.join("xingji.db");
            let conn = db::open(&db_path)
                .map_err(|e| -> Box<dyn std::error::Error> { Box::new(e) })?;
            let data_dir = xingji_dir.to_string_lossy().to_string();
            let snapshot_dir = xingji_dir.join("snapshots").to_string_lossy().to_string();
            services::config::ensure_defaults(&conn, &data_dir, &snapshot_dir)
                .map_err(|e| -> Box<dyn std::error::Error> { Box::new(e) })?;
            app.manage(commands::Db(std::sync::Mutex::new(conn)));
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
            commands::bind_workspace,
            commands::open_path,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}