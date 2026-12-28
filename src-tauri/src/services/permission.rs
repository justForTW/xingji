use crate::error::{AppError, Result};
use crate::models::{ChatScope, Grant};
use rusqlite::{params, Connection, Row};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const GRANT_SELECT: &str = "SELECT id, canonical_root, scope, mode, expires_at, revoked_at, created_at \
    FROM access_grant";

fn grant_from_row(row: &Row) -> rusqlite::Result<Grant> {
    Ok(Grant {
        id: row.get(0)?,
        canonical_root: row.get(1)?,
        scope: row.get(2)?,
        mode: row.get(3)?,
        expires_at: row.get(4)?,
        revoked_at: row.get(5)?,
        created_at: row.get(6)?,
    })
}

fn grant_by_id(conn: &Connection, id: i64) -> Result<Grant> {
    let sql = format!("{GRANT_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], grant_from_row)
        .map_err(|e| super::map_query_error(e, "授权"))
}

/// 当前生效的授权（未撤销且未过期）。撤销即时生效（每次校验都重新读取）。
pub fn active_grants(conn: &Connection) -> Result<Vec<Grant>> {
    let mut stmt = conn.prepare(&format!(
        "{GRANT_SELECT} WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > datetime('now')) \
         ORDER BY id ASC"
    ))?;
    let rows = stmt.query_map([], grant_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn list_authorized_roots(conn: &Connection) -> Result<Vec<Grant>> {
    active_grants(conn)
}

/// 授权一个目录根（默认 read）。规范化路径；必须存在且为目录。
pub fn grant_root(
    conn: &Connection,
    path: &str,
    scope: Option<&str>,
    mode: Option<&str>,
    expires_at: Option<&str>,
) -> Result<Grant> {
    if path.trim().is_empty() {
        return Err(AppError::InvalidArg("授权路径不能为空".into()));
    }
    let normalized = super::normalize_path_input(path);
    let canon = std::fs::canonicalize(&normalized)
        .map_err(|_| AppError::NotFound(format!("路径不存在：{path}")))?;
    if !canon.is_dir() {
        return Err(AppError::Validation("授权根必须是目录".into()));
    }
    let mode = mode.filter(|m| !m.trim().is_empty()).unwrap_or("read");
    let root_str = canon.to_string_lossy().into_owned();
    conn.execute(
        "INSERT INTO access_grant(canonical_root, scope, mode, expires_at) VALUES (?1, ?2, ?3, ?4)",
        params![root_str, scope, mode, expires_at],
    )?;
    let id = conn.last_insert_rowid();
    grant_by_id(conn, id)
}

/// 撤销授权（即时生效：置 revoked_at，后续校验立即拒绝）。返回被撤销的规范化根。
pub fn revoke_root(conn: &Connection, id: i64) -> Result<String> {
    let g = grant_by_id(conn, id)?;
    conn.execute(
        "UPDATE access_grant SET revoked_at = datetime('now') WHERE id = ?1",
        [id],
    )?;
    Ok(g.canonical_root)
}

/// 每次工具调用/引用前的路径校验：规范化（解析符号链接与 ..），必须落在某个生效授权根内。
/// 符号链接指向授权根之外、路径穿越、未授权路径一律拒绝（fail-closed）。
pub fn check_path(conn: &Connection, path: &str) -> Result<PathBuf> {
    // Windows verbatim 前缀 + `/` 混合路径先统一为 `\`，否则 canonicalize 会误报不存在。
    let normalized = super::normalize_path_input(path);
    let canon = std::fs::canonicalize(&normalized)
        .map_err(|_| AppError::Permission(format!("路径不存在或不可访问：{path}")))?;
    for g in active_grants(conn)? {
        let root = Path::new(&g.canonical_root);
        if canon.starts_with(root) {
            return Ok(canon);
        }
    }
    Err(AppError::Permission(format!("路径未授权：{path}")))
}

/// 路径是否被授权（供引用校验）。
pub fn is_authorized(conn: &Connection, path: &str) -> bool {
    check_path(conn, path).is_ok()
}

// ===== 会话范围（ChatScope）：全局授权 ∩ 会话范围 =====

fn canonical_or_raw(raw: &str) -> PathBuf {
    std::fs::canonicalize(raw).unwrap_or_else(|_| PathBuf::from(raw))
}

/// 找到包含该规范化路径的任务（工作目录前缀匹配；嵌套时取最长根）。
fn task_for_path(conn: &Connection, canon: &Path) -> Option<i64> {
    let mut stmt = conn.prepare("SELECT task_id, root_path FROM workspace").ok()?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
        .ok()?;
    let mut best: Option<(usize, i64)> = None;
    for row in rows.flatten() {
        let root = canonical_or_raw(&row.1);
        if canon.starts_with(&root) {
            let len = root.as_os_str().len();
            if best.map_or(true, |(bl, _)| len > bl) {
                best = Some((len, row.0));
            }
        }
    }
    best.map(|(_, id)| id)
}

/// 任务工作目录与范围路径是否有交集（工作目录在路径下，或路径在工作目录下）。
fn task_touches_paths(conn: &Connection, task_id: i64, paths: &[PathBuf]) -> bool {
    let mut stmt = match conn.prepare("SELECT root_path FROM workspace WHERE task_id = ?1") {
        Ok(s) => s,
        Err(_) => return false,
    };
    let roots: Vec<String> = match stmt.query_map([task_id], |r| r.get::<_, String>(0)) {
        Ok(rows) => rows.flatten().collect(),
        Err(_) => return false,
    };
    roots.iter().any(|raw| {
        let root = canonical_or_raw(raw);
        paths.iter().any(|p| root.starts_with(p) || p.starts_with(&root))
    })
}

/// 会话范围判定器：在全局授权（`check_path` / `active_grants`）之上叠加 ChatScope，取交集。
/// - kind 缺省/all：不额外限制（沿用全局授权）
/// - task/tasks：仅这些任务（其工作目录下的文件、任务/文档/版本/总结查询）
/// - topic/topics：仅这些专题下的任务
/// - path/paths：仅这些路径（文件或目录）之下；DB 查询按与任务工作目录是否有交集过滤
/// 空列表、未知 kind、全部路径不可解析均 fail-closed（拒绝，不放大范围）。
#[derive(Debug, Clone, Default)]
pub struct ScopeFilter {
    /// Some(set) = 仅这些任务；None = 不按任务限制。
    allowed_tasks: Option<HashSet<i64>>,
    /// Some(paths) = 仅这些 canonical 路径前缀；None = 不按路径限制。
    allowed_paths: Option<Vec<PathBuf>>,
}

impl ScopeFilter {
    pub fn unrestricted() -> Self {
        Self::default()
    }

    pub fn from_scope(conn: &Connection, scope: Option<&ChatScope>) -> Result<Self> {
        let Some(s) = scope else {
            return Ok(Self::unrestricted());
        };
        let kind = s.kind.trim().to_ascii_lowercase();
        match kind.as_str() {
            "" | "all" => Ok(Self::unrestricted()),
            "task" | "tasks" => {
                let ids: HashSet<i64> = s.task_ids.clone().unwrap_or_default().into_iter().collect();
                Ok(Self { allowed_tasks: Some(ids), allowed_paths: None })
            }
            "topic" | "topics" => {
                let topic_ids: Vec<i64> = s.topic_ids.clone().unwrap_or_default();
                let mut ids = HashSet::new();
                if !topic_ids.is_empty() {
                    let marks = vec!["?"; topic_ids.len()].join(",");
                    let sql = format!("SELECT id FROM task WHERE topic_id IN ({marks})");
                    let mut stmt = conn.prepare(&sql)?;
                    let rows = stmt.query_map(rusqlite::params_from_iter(topic_ids.iter()), |r| {
                        r.get::<_, i64>(0)
                    })?;
                    for row in rows {
                        ids.insert(row?);
                    }
                }
                Ok(Self { allowed_tasks: Some(ids), allowed_paths: None })
            }
            "path" | "paths" => {
                let paths: Vec<PathBuf> = s
                    .paths
                    .clone()
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|p| std::fs::canonicalize(super::normalize_path_input(p)).ok())
                    .collect();
                Ok(Self { allowed_tasks: None, allowed_paths: Some(paths) })
            }
            other => Err(AppError::Permission(format!(
                "未知的会话范围类型：{other}（仅支持 all/tasks/topics/paths）"
            ))),
        }
    }

    pub fn intersect(self, other: Self) -> Self {
        let allowed_tasks = match (self.allowed_tasks, other.allowed_tasks) {
            (Some(a), Some(b)) => Some(a.intersection(&b).copied().collect()),
            (a, b) => a.or(b),
        };
        let allowed_paths = match (self.allowed_paths, other.allowed_paths) {
            (Some(a), Some(b)) => {
                let mut shared = Vec::new();
                for left in &a {
                    for right in &b {
                        if left.starts_with(right) {
                            shared.push(left.clone());
                        } else if right.starts_with(left) {
                            shared.push(right.clone());
                        }
                    }
                }
                Some(shared)
            }
            (a, b) => a.or(b),
        };
        Self { allowed_tasks, allowed_paths }
    }

    pub fn restricts_paths(&self) -> bool {
        self.allowed_paths.is_some()
    }

    pub fn is_unrestricted(&self) -> bool {
        self.allowed_tasks.is_none() && self.allowed_paths.is_none()
    }

    /// 任务是否落在会话范围内（不检查全局授权；调用方须再与授权任务集合取交集）。
    pub fn allows_task(&self, conn: &Connection, task_id: i64) -> bool {
        if let Some(ids) = &self.allowed_tasks {
            if !ids.contains(&task_id) {
                return false;
            }
        }
        if let Some(paths) = &self.allowed_paths {
            return task_touches_paths(conn, task_id, paths);
        }
        true
    }

    /// 已规范化路径是否落在会话范围内（调用方须先通过 `check_path` 全局授权）。
    pub fn allows_path(&self, conn: &Connection, canon: &Path) -> bool {
        if let Some(paths) = &self.allowed_paths {
            if !paths.iter().any(|p| canon.starts_with(p)) {
                return false;
            }
        }
        if let Some(ids) = &self.allowed_tasks {
            return task_for_path(conn, canon).map_or(false, |tid| ids.contains(&tid));
        }
        true
    }

    /// 路径校验：全局授权 ∩ 会话范围；范围外返回明确 PERMISSION。
    pub fn authorize_path(&self, conn: &Connection, path: &str) -> Result<PathBuf> {
        let canon = check_path(conn, path)?;
        if !self.allows_path(conn, &canon) {
            return Err(AppError::Permission(format!(
                "路径不在当前会话范围内：{path}"
            )));
        }
        Ok(canon)
    }
}
