use crate::error::{AppError, Result};
use crate::models::AppConfig;
use rusqlite::Connection;

pub const KEY_ROOT_PATH: &str = "rootPath";
pub const KEY_DATA_DIR: &str = "dataDir";
pub const KEY_SNAPSHOT_DIR: &str = "snapshotDir";
pub const KEY_VERSION_AUTO_SAVE: &str = "versionAutoSave";
pub const KEY_RETENTION_DAYS: &str = "retentionDays";
pub const KEY_CAPACITY_MB: &str = "capacityMb";
pub const KEY_IGNORE_RULES: &str = "ignoreRules";
pub const KEY_REMINDER_ENABLED: &str = "reminderEnabled";
pub const KEY_DUE_SOON_DAYS: &str = "dueSoonDays";
pub const KEY_SYSTEM_NOTIFICATIONS: &str = "systemNotifications";

pub fn get(conn: &Connection, key: &str) -> Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT value FROM config WHERE key = ?1")?;
    let mut rows = stmt.query([key])?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get(0)?)),
        None => Ok(None),
    }
}

pub fn set(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO config(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}

fn get_or_default(conn: &Connection, key: &str, default: &str) -> String {
    get(conn, key)
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default.to_string())
}

/// 启动时补齐缺省的配置项（dataDir/snapshotDir 由上层注入 app_local_data_dir）。
pub fn ensure_defaults(conn: &Connection, data_dir: &str, snapshot_dir: &str) -> Result<()> {
    let ignore_rules_json = serde_json::to_string(&default_ignore_rules()).unwrap_or_default();
    let seed: &[(&str, &str)] = &[
        (KEY_DATA_DIR, data_dir),
        (KEY_SNAPSHOT_DIR, snapshot_dir),
        (KEY_VERSION_AUTO_SAVE, "true"),
        (KEY_RETENTION_DAYS, "30"),
        (KEY_CAPACITY_MB, "1024"),
        (KEY_IGNORE_RULES, &ignore_rules_json),
    ];
    for (k, v) in seed {
        if get(conn, k)?.is_none() {
            set(conn, k, v)?;
        }
    }
    Ok(())
}

pub fn auto_snapshot_enabled(conn: &Connection) -> Result<bool> {
    let value = get(conn, KEY_VERSION_AUTO_SAVE)?;
    Ok(matches!(value.as_deref(), None | Some("" | "true" | "1")))
}

pub fn get_config(conn: &Connection) -> Result<AppConfig> {
    let root_path = get(conn, KEY_ROOT_PATH)?;
    let data_dir = get_or_default(conn, KEY_DATA_DIR, "");
    let snapshot_dir = get_or_default(conn, KEY_SNAPSHOT_DIR, "");
    let version_auto_save = auto_snapshot_enabled(conn)?;
    let retention_days = get_or_default(conn, KEY_RETENTION_DAYS, "30")
        .parse()
        .unwrap_or(30);
    let capacity_mb = get_or_default(conn, KEY_CAPACITY_MB, "1024")
        .parse()
        .unwrap_or(1024);
    let ignore_rules = get_ignore_rules(conn);
    let reminder_enabled = matches!(
        get_or_default(conn, KEY_REMINDER_ENABLED, "true").as_str(),
        "true" | "1"
    );
    let due_soon_days = get_or_default(conn, KEY_DUE_SOON_DAYS, "3").parse().unwrap_or(3);
    let system_notifications = matches!(
        get_or_default(conn, KEY_SYSTEM_NOTIFICATIONS, "false").as_str(),
        "true" | "1"
    );
    Ok(AppConfig {
        root_path,
        data_dir,
        snapshot_dir,
        version_auto_save,
        retention_days,
        capacity_mb,
        ignore_rules,
        reminder_enabled,
        due_soon_days,
        system_notifications,
    })
}

/// S5：持久化提醒配置（仅覆盖非 None 项）。
pub fn set_reminder_config(
    conn: &Connection,
    enabled: Option<bool>,
    due_soon_days: Option<i64>,
    system_notifications: Option<bool>,
) -> Result<AppConfig> {
    if let Some(v) = enabled {
        set(conn, KEY_REMINDER_ENABLED, if v { "true" } else { "false" })?;
    }
    if let Some(d) = due_soon_days {
        if d < 0 {
            return Err(AppError::InvalidArg("临期天数不能为负".into()));
        }
        set(conn, KEY_DUE_SOON_DAYS, &d.to_string())?;
    }
    if let Some(v) = system_notifications {
        set(conn, KEY_SYSTEM_NOTIFICATIONS, if v { "true" } else { "false" })?;
    }
    get_config(conn)
}

pub fn set_root(conn: &Connection, path: &str) -> Result<AppConfig> {
    if path.trim().is_empty() {
        return Err(AppError::InvalidArg("路径不能为空".into()));
    }
    if let Err(e) = std::fs::create_dir_all(path) {
        return Err(match e.kind() {
            std::io::ErrorKind::PermissionDenied => {
                AppError::Permission(format!("无权限创建目录：{e}"))
            }
            _ => AppError::Io(e),
        });
    }
    set(conn, KEY_ROOT_PATH, path)?;
    get_config(conn)
}

/// S2：更新版本相关配置（仅在入参非 None 时覆盖对应项）。
pub fn set_version_config(
    conn: &Connection,
    version_auto_save: Option<bool>,
    retention_days: Option<i64>,
    capacity_mb: Option<i64>,
    ignore_rules: Option<Vec<String>>,
) -> Result<AppConfig> {
    if let Some(v) = version_auto_save {
        set(conn, KEY_VERSION_AUTO_SAVE, if v { "true" } else { "false" })?;
    }
    if let Some(d) = retention_days {
        if d < 0 {
            return Err(AppError::InvalidArg("保留天数不能为负".into()));
        }
        set(conn, KEY_RETENTION_DAYS, &d.to_string())?;
    }
    if let Some(m) = capacity_mb {
        if m <= 0 {
            return Err(AppError::InvalidArg("容量上限须为正".into()));
        }
        set(conn, KEY_CAPACITY_MB, &m.to_string())?;
    }
    if let Some(r) = ignore_rules {
        set(conn, KEY_IGNORE_RULES, &serde_json::to_string(&r).unwrap_or_default())?;
    }
    get_config(conn)
}

pub fn default_ignore_rules() -> Vec<String> {
    vec!["~$*".to_string(), ".git".to_string(), ".DS_Store".to_string()]
}

/// 读取忽略规则（JSON 数组字符串，[ "~$*", ".git", ".DS_Store" ]）。
pub fn get_ignore_rules(conn: &Connection) -> Vec<String> {
    match get(conn, KEY_IGNORE_RULES).ok().flatten() {
        Some(s) => serde_json::from_str::<Vec<String>>(&s).unwrap_or_else(|_| default_ignore_rules()),
        None => default_ignore_rules(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use tempfile::tempdir;

    #[test]
    fn set_root_creates_dir_and_persists() {
        let conn = db::open_in_memory().unwrap();
        let dir = tempdir().unwrap();
        let target = dir.path().join("nested").join("root");
        let s = target.to_string_lossy().to_string();
        let cfg = set_root(&conn, &s).unwrap();
        assert_eq!(cfg.root_path.as_deref(), Some(s.as_str()));
        assert!(target.exists());
    }

    #[test]
    fn defaults_applied_when_seeded() {
        let conn = db::open_in_memory().unwrap();
        ensure_defaults(&conn, "/data", "/data/snap").unwrap();
        let cfg = get_config(&conn).unwrap();
        assert_eq!(cfg.data_dir, "/data");
        assert_eq!(cfg.snapshot_dir, "/data/snap");
        assert!(cfg.version_auto_save);
        assert_eq!(cfg.retention_days, 30);
        assert_eq!(cfg.capacity_mb, 1024);
    }
}