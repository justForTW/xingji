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

// ===== v0.5.3：跨平台本地路径输入归一化 =====

/// 路径输入统一为当前平台的目录分隔符。
///
/// Windows 的 `\\?\`（verbatim）路径**不把 `/` 当分隔符**：前端用
/// `root + "/" + relativePath` 拼出 `\\?\D:\...\2027提案/03-过程材料/x.pptx` 后，
/// `std::fs::canonicalize` 会报「路径不存在」。仅在 Windows 上把 `/` 换成 `\`；
/// macOS/Linux 的合法文件名可含 `\`，不能替换。
pub fn normalize_path_input(path: &str) -> String {
    normalize_path_sep(path, cfg!(windows))
}

/// 纯函数版本（按传入平台语义），便于跨平台单测验证 Windows 规则。
pub fn normalize_path_sep(path: &str, windows: bool) -> String {
    if windows { path.replace('/', "\\") } else { path.to_string() }
}

/// 交给系统默认应用/Shell 之前：去掉 Windows verbatim 前缀（ShellExecute 支持不稳定）。
/// `\\?\UNC\server\share` → `\\server\share`；`\\?\D:\...` → `D:\...`。
pub fn strip_windows_verbatim(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{}", rest)
    } else if let Some(rest) = path.strip_prefix("\\\\?\\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// 打开本地文件/目录的最终路径：先归一化分隔符，再移除 verbatim 前缀。
pub fn path_for_shell_open(path: &str) -> String {
    strip_windows_verbatim(&normalize_path_input(path))
}

#[cfg(test)]
mod path_input_tests {
    use super::{normalize_path_sep, path_for_shell_open, strip_windows_verbatim};

    #[test]
    fn windows_mixed_verbatim_paths_are_normalized() {
        let mixed = r"\\?\D:\DeskBox\DeskBox (3)\2027年\2027提案/03-过程材料/汇报.pptx";
        let fixed = normalize_path_sep(mixed, true);
        assert_eq!(fixed, r"\\?\D:\DeskBox\DeskBox (3)\2027年\2027提案\03-过程材料\汇报.pptx");
        assert!(!fixed.contains('/'));
        // macOS/Linux 不改写（合法文件名可含反斜杠）
        assert_eq!(normalize_path_sep(r"a/b\c", false), r"a/b\c");
    }

    #[test]
    fn verbatim_prefix_stripped_for_shell_open() {
        assert_eq!(strip_windows_verbatim(r"\\?\D:\x\汇报.pptx"), r"D:\x\汇报.pptx");
        assert_eq!(strip_windows_verbatim(r"\\?\UNC\srv\share\x"), r"\\srv\share\x");
        assert_eq!(strip_windows_verbatim(r"D:\x"), r"D:\x");
        // 平台相关：Windows 把 `/` 归一为 `\`；macOS/Linux 原样保留。
        #[cfg(windows)]
        assert_eq!(path_for_shell_open(r"D:\x/y"), r"D:\x\y");
        #[cfg(not(windows))]
        assert_eq!(path_for_shell_open(r"D:\x/y"), r"D:\x/y");
    }
}
