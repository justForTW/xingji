use crate::error::{AppError, Result};
use crate::models::Grant;
use rusqlite::{params, Connection, Row};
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
    let canon = std::fs::canonicalize(path)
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
    let canon = std::fs::canonicalize(path)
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