use crate::error::{AppError, Result};
use rusqlite::Connection;
use std::path::Path;

/// 内嵌迁移脚本（版本号即数组下标 + 1）。
pub const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/0001_init.sql"),
    include_str!("../migrations/0002_version_biz_kind.sql"),
    include_str!("../migrations/0003_activity.sql"),
    include_str!("../migrations/0004_ai.sql"),
    include_str!("../migrations/0005_activity_summary.sql"),
    include_str!("../migrations/0006_chat_dto.sql"),
    include_str!("../migrations/0007_search_reminder.sql"),
    include_str!("../migrations/0008_perf_indexes.sql"),
    include_str!("../migrations/0009_perf_covering.sql"),
    include_str!("../migrations/0010_generated_copy.sql"),
    include_str!("../migrations/0011_physical_file_source.sql"),
    include_str!("../migrations/0012_snapshot_pending.sql"),
    include_str!("../migrations/0013_file_content_state.sql"),
];

/// 打开磁盘数据库并完成迁移配置（生产路径由 lib.rs 传入）。
pub fn open(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let conn = Connection::open(path)?;
    configure(&conn)?;
    migrate(&conn)?;
    // 启动收敛：上次异常退出/大索引重建遗留的 WAL 可能达 GB 级；无并发连接时安全截断。
    let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |_| Ok(()));
    Ok(conn)
}

/// 打开内存数据库（测试用）。
pub fn open_in_memory() -> Result<Connection> {
    let conn = Connection::open_in_memory()?;
    configure(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

fn configure(conn: &Connection) -> Result<()> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(AppError::Db)?;
    // 后台任务（独立连接）与命令并发写时需要忙等待（扫描/快照/删除可能较久）。
    conn.execute_batch("PRAGMA busy_timeout = 15000;")
        .map_err(AppError::Db)?;
    // WAL 持久化于库文件；内存库返回 "memory"，无害。
    let _mode: String = conn
        .query_row("PRAGMA journal_mode=WAL;", [], |row| row.get(0))
        .map_err(AppError::Db)?;
    // checkpoint 后把 WAL 文件收敛到 ≤64MiB，避免历史峰值长期占用磁盘。
    let _ = conn.execute_batch("PRAGMA journal_size_limit = 67108864;");
    Ok(())
}

/// 按 PRAGMA user_version 顺序执行未应用的迁移。
pub fn migrate(conn: &Connection) -> Result<()> {
    let current: i64 = conn
        .query_row("PRAGMA user_version;", [], |row| row.get(0))
        .map_err(AppError::Db)?;
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let target = (i + 1) as i64;
        if current < target {
            apply_migration(conn, sql, target)?;
        }
    }
    Ok(())
}

fn apply_migration(conn: &Connection, sql: &str, target: i64) -> Result<()> {
    conn.execute_batch("BEGIN;").map_err(AppError::Db)?;
    let r = conn
        .execute_batch(sql)
        .and_then(|_| conn.execute_batch(&format!("PRAGMA user_version = {target};")));
    match r {
        Ok(()) => {
            conn.execute_batch("COMMIT;").map_err(AppError::Db)?;
            Ok(())
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(AppError::Db(e))
        }
    }
}
