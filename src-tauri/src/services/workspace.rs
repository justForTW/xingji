use crate::error::{AppError, Result};
use crate::models::{FolderStrategy, Task, Workspace, WorkspaceMode, WorkspaceStatus};
use crate::services::{config, task};
use rusqlite::{params, Connection, Row};
use std::path::Path;

const WORKSPACE_SELECT: &str =
    "SELECT id, task_id, root_path, mode, status, scanned_at, created_at FROM workspace";

/// apply_folder_strategy 的结果：workspace 为 None 时由 warning 说明失败原因（仍保留草稿语义）。
#[derive(Default)]
pub struct WorkspaceOutcome {
    pub workspace: Option<Workspace>,
    pub warning: Option<String>,
}

fn workspace_from_row(row: &Row) -> rusqlite::Result<Workspace> {
    let mode = match row.get::<_, String>(3)?.as_str() {
        "primary" => WorkspaceMode::Primary,
        "reference" => WorkspaceMode::Reference,
        other => {
            return Err(super::to_sqlite_err(AppError::Internal(format!(
                "未知工作目录模式：{other}"
            ))))
        }
    };
    let status = match row.get::<_, String>(4)?.as_str() {
        "active" => WorkspaceStatus::Active,
        "offline" => WorkspaceStatus::Offline,
        "unbound" => WorkspaceStatus::Unbound,
        other => {
            return Err(super::to_sqlite_err(AppError::Internal(format!(
                "未知工作目录状态：{other}"
            ))))
        }
    };
    Ok(Workspace {
        id: row.get(0)?,
        task_id: row.get(1)?,
        root_path: row.get(2)?,
        mode,
        status,
        scanned_at: row.get(5)?,
        created_at: row.get(6)?,
    })
}

pub fn workspace_by_id(conn: &Connection, id: i64) -> Result<Workspace> {
    let sql = format!("{WORKSPACE_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], workspace_from_row)
        .map_err(|e| super::map_query_error(e, "工作目录"))
}

pub fn primary_for_task(conn: &Connection, task_id: i64) -> Result<Option<Workspace>> {
    let mut stmt = conn.prepare(&format!(
        "{WORKSPACE_SELECT} WHERE task_id = ?1 AND mode = 'primary' LIMIT 1"
    ))?;
    let mut rows = stmt.query([task_id])?;
    match rows.next()? {
        Some(row) => Ok(Some(workspace_from_row(row)?)),
        None => Ok(None),
    }
}

fn insert_workspace(conn: &Connection, task_id: i64, root_path: &str) -> Result<Workspace> {
    conn.execute(
        "INSERT INTO workspace(task_id, root_path, mode, status) VALUES (?1, ?2, 'primary', 'active')",
        params![task_id, root_path],
    )?;
    let id = conn.last_insert_rowid();
    workspace_by_id(conn, id)
}

/// 严格绑定（bind_workspace 命令）：路径须存在；他任务占用主目录 → CONFLICT。
pub fn bind_workspace(conn: &Connection, task_id: i64, path: &str) -> Result<Workspace> {
    task::task_by_id(conn, task_id)?;
    let canon = std::fs::canonicalize(super::normalize_path_input(path))
        .map_err(|_| AppError::NotFound(format!("路径不存在：{path}")))?;
    let canon_str = canon.to_string_lossy().to_string();
    if path_occupied(conn, &canon_str, task_id)? {
        return Err(AppError::Conflict("该目录已被其他任务设为主目录".into()));
    }
    match primary_for_task(conn, task_id)? {
        Some(existing) => {
            conn.execute(
                "UPDATE workspace SET root_path = ?1 WHERE id = ?2",
                params![canon_str, existing.id],
            )?;
            workspace_by_id(conn, existing.id)
        }
        None => insert_workspace(conn, task_id, &canon_str),
    }
}

fn path_occupied(conn: &Connection, root_path: &str, exclude_task_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace WHERE root_path = ?1 AND mode = 'primary' AND task_id != ?2)",
        (root_path, exclude_task_id),
        |r| r.get(0),
    )?)
}

/// create_task 内调用：auto/bind/none。目录相关失败不抛错，转为 warning（草稿语义）。
pub fn apply_folder_strategy(
    conn: &Connection,
    task: &Task,
    strategy: FolderStrategy,
    bind_path: Option<&str>,
) -> Result<WorkspaceOutcome> {
    match strategy {
        FolderStrategy::Auto => create_auto_workspace(conn, task),
        FolderStrategy::None_ => Ok(WorkspaceOutcome::default()),
        FolderStrategy::Bind => {
            let Some(path) = bind_path.filter(|p| !p.trim().is_empty()) else {
                return Ok(WorkspaceOutcome {
                    workspace: None,
                    warning: Some("bind 策略未提供绑定的目录路径".into()),
                });
            };
            let canon = match std::fs::canonicalize(super::normalize_path_input(path)) {
                Ok(c) => c,
                Err(e) => {
                    return Ok(WorkspaceOutcome {
                        workspace: None,
                        warning: Some(format!("绑定路径不可访问：{e}")),
                    })
                }
            };
            let canon_str = canon.to_string_lossy().to_string();
            match path_occupied(conn, &canon_str, task.id) {
                Ok(true) => Ok(WorkspaceOutcome {
                    workspace: None,
                    warning: Some("该目录已被其他任务设为主目录".into()),
                }),
                Ok(false) => match insert_workspace(conn, task.id, &canon_str) {
                    Ok(ws) => Ok(WorkspaceOutcome {
                        workspace: Some(ws),
                        warning: None,
                    }),
                    Err(e) => Ok(WorkspaceOutcome {
                        workspace: None,
                        warning: Some(format!("绑定工作目录失败：{e}")),
                    }),
                },
                Err(e) => Ok(WorkspaceOutcome {
                    workspace: None,
                    warning: Some(format!("绑定工作目录失败：{e}")),
                }),
            }
        }
    }
}

fn create_auto_workspace(conn: &Connection, task: &Task) -> Result<WorkspaceOutcome> {
    let root = match config::get(conn, config::KEY_ROOT_PATH)? {
        Some(r) if !r.trim().is_empty() => r,
        _ => {
            return Ok(WorkspaceOutcome {
                workspace: None,
                warning: Some("未设置根目录，未创建工作目录".into()),
            })
        }
    };
    let topic_name = match task.topic_id {
        Some(tid) => {
            let name: String = conn.query_row(
                "SELECT name FROM topic WHERE id = ?1",
                [tid],
                |r| r.get(0),
            )?;
            sanitize_name(&name)
        }
        None => "未分类".to_string(),
    };
    let title = sanitize_name(&task.title);
    let base = format!("{}_{}", task.code, title);
    let topic_dir = Path::new(&root).join(&topic_name);
    if let Err(e) = std::fs::create_dir_all(&topic_dir) {
        return Ok(WorkspaceOutcome {
            workspace: None,
            warning: Some(format!("创建专题目录失败：{e}")),
        });
    }
    let dir_name = unique_child_dir(&topic_dir, &base);
    let ws_dir = topic_dir.join(&dir_name);
    if let Err(e) = create_workspace_dirs(&ws_dir) {
        return Ok(WorkspaceOutcome {
            workspace: None,
            warning: Some(format!("创建工作目录失败：{e}")),
        });
    }
    let canonical = std::fs::canonicalize(&ws_dir)?;
    let root_path = canonical.to_string_lossy().to_string();
    match insert_workspace(conn, task.id, &root_path) {
        Ok(ws) => Ok(WorkspaceOutcome {
            workspace: Some(ws),
            warning: None,
        }),
        Err(e) => Ok(WorkspaceOutcome {
            workspace: None,
            warning: Some(format!("记录工作目录失败：{e}")),
        }),
    }
}

fn create_workspace_dirs(ws_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(ws_dir)?;
    for sub in ["01-任务要求", "02-参考资料", "03-过程材料", "04-正式成果"] {
        std::fs::create_dir_all(ws_dir.join(sub))?;
    }
    Ok(())
}

/// 清洗文件名/目录名：去除 `/\:*?"<>|` 与控制字符。
pub fn sanitize_name(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        let c = ch as u32;
        let is_forbidden = matches!(
            ch,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
        );
        let is_control = c < 0x20 || c == 0x7f;
        if !is_forbidden && !is_control {
            out.push(ch);
        }
    }
    let trimmed = out.trim().to_string();
    if trimmed.is_empty() {
        "未命名".to_string()
    } else {
        trimmed
    }
}

/// 冲突时返回 `base`、`base-2`、`base-3` … 中第一个不存在者。
pub fn unique_child_dir(parent: &Path, base: &str) -> String {
    if !parent.join(base).exists() {
        return base.to_string();
    }
    let mut k = 2;
    loop {
        let candidate = format!("{base}-{k}");
        if !parent.join(&candidate).exists() {
            return candidate;
        }
        k += 1;
    }
}

/// open_path 前置校验：路径必须在 root 或任一已绑定 workspace 内（canonicalize 防穿越）。
pub fn is_path_allowed(conn: &Connection, path: &str) -> Result<bool> {
    // Windows：`\\?\D:\...\dir/file` 这类混合分隔符路径先归一化，避免误报「路径不存在」。
    let normalized = super::normalize_path_input(path);
    let canon = std::fs::canonicalize(&normalized)
        .map_err(|_| AppError::NotFound(format!("路径不存在：{path}")))?;
    if let Some(root) = config::get(conn, config::KEY_ROOT_PATH)? {
        if let Ok(rc) = std::fs::canonicalize(&root) {
            if canon.starts_with(&rc) {
                return Ok(true);
            }
        }
    }
    let mut stmt = conn.prepare("SELECT root_path FROM workspace")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    for row in rows {
        let p = row?;
        if let Ok(wc) = std::fs::canonicalize(&p) {
            if canon.starts_with(&wc) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::models::CreateTaskInput;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn sanitize_strips_forbidden_and_control() {
        assert_eq!(sanitize_name("报/告:2024?\u{1}"), "报告2024");
        assert_eq!(sanitize_name("a*b\"c<d>e|f\\g"), "abcdefg");
        assert_eq!(sanitize_name("///"), "未命名");
        assert_eq!(sanitize_name("  正常  "), "正常");
    }

    #[test]
    fn unique_child_dir_appends_suffix() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("W-001_报告")).unwrap();
        fs::create_dir(dir.path().join("W-001_报告-2")).unwrap();
        assert_eq!(unique_child_dir(dir.path(), "W-001_报告"), "W-001_报告-3");
    }

    #[test]
    fn primary_dir_conflicts_with_other_task() {
        let conn = db::open_in_memory().unwrap();
        let dir = tempdir().unwrap();
        let a = task::create_task(
            &conn,
            CreateTaskInput {
                title: "A".into(),
                folder_strategy: Some("none".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .detail
        .task;
        let b = task::create_task(
            &conn,
            CreateTaskInput {
                title: "B".into(),
                folder_strategy: Some("none".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .detail
        .task;
        let path = dir.path().to_string_lossy().to_string();
        bind_workspace(&conn, a.id, &path).unwrap();
        let r = bind_workspace(&conn, b.id, &path);
        assert!(matches!(r, Err(AppError::Conflict(_))));
    }
}