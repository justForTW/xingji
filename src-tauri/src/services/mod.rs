pub mod activity;
pub mod ai_job;
pub mod archive;
pub mod backup;
pub mod calendar;
pub mod chat;
pub mod config;
pub mod credential;
pub mod diagnostics;
pub mod diff;
pub mod document;
pub mod export;
pub mod file;
pub mod harness;
pub mod model;
pub mod period_summary;
pub mod permission;
pub mod preview;
pub mod reminder;
pub mod result;
pub mod search;
pub mod stats;
pub mod summary;
pub mod task;
pub mod timeline;
pub mod tools;
pub mod topic;
pub mod version;
pub mod version_diff;
pub mod workspace;

use crate::error::AppError;

/// 将 query_row 的 NoRows 错误映射为业务 NotFound；其余走 Db。
pub(crate) fn map_query_error(e: rusqlite::Error, what: &str) -> AppError {
    match e {
        rusqlite::Error::QueryReturnedNoRows => AppError::NotFound(format!("{what} 不存在")),
        other => AppError::Db(other),
    }
}

/// 把业务错误包进 rusqlite::Error，供行映射函数（须返回 rusqlite::Result）使用。
pub(crate) fn to_sqlite_err(e: AppError) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
}
