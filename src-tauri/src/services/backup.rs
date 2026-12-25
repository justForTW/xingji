use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{Progress, VerifyResult};
use crate::services::config;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;

fn now_ts() -> String {
    chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string()
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// 收集目录下文件（跳过隐藏项），返回 (相对路径, 绝对路径)。
fn collect_files(root: &Path, dir: &Path, out: &mut Vec<(String, String)>) -> Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            collect_files(root, &path, out)?;
        } else {
            let rel = path
                .strip_prefix(root)
                .map_err(|_| AppError::Internal("路径 strip 失败".into()))?
                .to_string_lossy()
                .into_owned();
            out.push((rel, path.to_string_lossy().into_owned()));
        }
    }
    Ok(())
}

/// 导出备份：metadata.db（VACUUM INTO）+ snapshots/ + manifest.json（+ 可选 originals/）。
pub fn export_backup_sync(
    conn: &Connection,
    dest_path: &str,
    include_originals: bool,
    progress: &mut dyn FnMut(Progress),
    _cancelled: &dyn Fn() -> bool,
) -> Result<String> {
    let backup_dir = Path::new(dest_path).join(format!("xingji-backup-{}", now_ts()));
    std::fs::create_dir_all(&backup_dir)?;

    progress(Progress::new("snapshotting", 0, 3, "导出元数据库"));
    let meta = backup_dir.join("metadata.db");
    let escaped = meta.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("VACUUM INTO '{escaped}';"))?;

    progress(Progress::new("snapshotting", 1, 3, "复制快照仓库"));
    let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
    let snap_dst = backup_dir.join("snapshots");
    if Path::new(&snapshot_dir).exists() {
        copy_dir(Path::new(&snapshot_dir), &snap_dst)?;
    } else {
        std::fs::create_dir_all(&snap_dst)?;
    }

    // 清单：快照 + 版本
    let snapshots: Vec<Value> = {
        let mut stmt = conn.prepare("SELECT hash, size FROM snapshot_blob")?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({ "hash": r.get::<_, String>(0)?, "size": r.get::<_, i64>(1)? }))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let versions: Vec<Value> = {
        let mut stmt =
            conn.prepare("SELECT id, document_id, blob_hash FROM version ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "documentId": r.get::<_, i64>(1)?,
                "blobHash": r.get::<_, String>(2)?,
            }))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let mut originals: Vec<Value> = Vec::new();
    if include_originals {
        progress(Progress::new("snapshotting", 2, 3, "复制工作原文件"));
        let workspaces: Vec<(i64, String)> = {
            let mut stmt =
                conn.prepare("SELECT id, root_path FROM workspace WHERE mode = 'primary'")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (ws_id, root) in workspaces {
            let root_path = Path::new(&root);
            if !root_path.exists() {
                continue;
            }
            let mut files = Vec::new();
            collect_files(root_path, root_path, &mut files)?;
            let orig_dst = backup_dir.join("originals").join(ws_id.to_string());
            for (rel, abs) in files {
                let to = orig_dst.join(&rel);
                if let Some(parent) = to.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::copy(&abs, &to)?;
                let hash = cas::hash_file(Path::new(&abs))?;
                originals.push(json!({
                    "workspaceId": ws_id,
                    "relativePath": rel,
                    "hash": hash,
                }));
            }
        }
    }

    let manifest = json!({
        "format": "xingji-backup",
        "version": 1,
        "createdAt": chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        "includeOriginals": include_originals,
        "snapshots": snapshots,
        "versions": versions,
        "originals": originals,
    });
    std::fs::write(
        backup_dir.join("manifest.json"),
        serde_json::to_string_pretty(&manifest)
            .map_err(|e| AppError::Internal(format!("manifest 序列化失败：{e}")))?,
    )?;
    progress(Progress::new("snapshotting", 3, 3, "备份完成"));
    Ok(backup_dir.to_string_lossy().into_owned())
}

/// 校验备份：manifest 可读、metadata.db 可读、快照哈希一致。
pub fn verify_backup(backup_path: &str) -> Result<VerifyResult> {
    let dir = Path::new(backup_path);
    let mut issues: Vec<String> = Vec::new();
    let manifest_path = dir.join("manifest.json");
    if !manifest_path.exists() {
        return Ok(VerifyResult {
            ok: false,
            issues: vec!["缺少 manifest.json".into()],
        });
    }
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(&manifest_path)
            .map_err(|e| AppError::Io(e))?,
    )
    .map_err(|e| AppError::Internal(format!("manifest 解析失败：{e}")))?;

    let meta = dir.join("metadata.db");
    if !meta.exists() {
        issues.push("缺少 metadata.db".into());
    } else {
        match Connection::open(&meta) {
            Ok(c) => {
                if c.query_row("SELECT COUNT(*) FROM task", [], |r| r.get::<_, i64>(0)).is_err() {
                    issues.push("metadata.db 不可读".into());
                }
            }
            Err(_) => issues.push("metadata.db 无法打开".into()),
        }
    }

    if let Some(snaps) = manifest["snapshots"].as_array() {
        for s in snaps {
            let hash = s["hash"].as_str().unwrap_or("");
            if hash.is_empty() {
                continue;
            }
            let p = dir.join("snapshots").join(cas::blob_rel_path(hash));
            if !p.exists() {
                issues.push(format!("快照缺失：{hash}"));
                continue;
            }
            match cas::hash_file(&p) {
                Ok(h) if h == hash => {}
                _ => issues.push(format!("快照哈希不符：{hash}")),
            }
        }
    }
    Ok(VerifyResult {
        ok: issues.is_empty(),
        issues,
    })
}

/// 恢复备份至新位置：重建 db + 快照，校验哈希；失败清理半成品，不留指向缺失内容的成功记录。
pub fn restore_backup_sync(
    backup_path: &str,
    dest_dir: &str,
    progress: &mut dyn FnMut(Progress),
    _cancelled: &dyn Fn() -> bool,
) -> Result<String> {
    let src = Path::new(backup_path);
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(src.join("manifest.json"))
            .map_err(|e| AppError::Io(e))?,
    )
    .map_err(|e| AppError::Internal(format!("manifest 解析失败：{e}")))?;

    let restore_dir = Path::new(dest_dir).join(format!("xingji-restored-{}", now_ts()));
    std::fs::create_dir_all(&restore_dir)?;

    let cleanup = |e: AppError| -> AppError {
        let _ = std::fs::remove_dir_all(&restore_dir);
        e
    };

    progress(Progress::new("snapshotting", 0, 2, "恢复元数据库与快照"));
    let meta_src = src.join("metadata.db");
    if !meta_src.exists() {
        return Err(cleanup(AppError::NotFound("备份缺少 metadata.db".into())));
    }
    std::fs::copy(&meta_src, restore_dir.join("metadata.db")).map_err(|e| cleanup(AppError::Io(e)))?;
    let snap_src = src.join("snapshots");
    if snap_src.exists() {
        copy_dir(&snap_src, &restore_dir.join("snapshots")).map_err(|e| cleanup(AppError::Io(e)))?;
    }

    progress(Progress::new("hashing", 1, 2, "校验快照哈希"));
    if let Some(snaps) = manifest["snapshots"].as_array() {
        for s in snaps {
            let hash = s["hash"].as_str().unwrap_or("");
            if hash.is_empty() {
                continue;
            }
            let p = restore_dir.join("snapshots").join(cas::blob_rel_path(hash));
            if !p.exists() {
                return Err(cleanup(AppError::Internal(format!("恢复快照缺失：{hash}"))));
            }
            let h = cas::hash_file(&p).map_err(cleanup)?;
            if h != hash {
                return Err(cleanup(AppError::Internal(format!("恢复快照哈希不符：{hash}"))));
            }
        }
    }

    // 校验恢复后的元数据库可读
    let c = Connection::open(restore_dir.join("metadata.db"))
        .map_err(|e| cleanup(AppError::Db(e)))?;
    c.query_row("SELECT COUNT(*) FROM task", [], |r| r.get::<_, i64>(0))
        .map_err(|e| cleanup(AppError::Db(e)))?;
    // 将快照存储路径重指向恢复后的 snapshots/，使归档/成果引用在新位置可解析
    let snap_root = restore_dir.join("snapshots").to_string_lossy().into_owned();
    c.execute(
        "UPDATE snapshot_blob SET storage_path = ?1 || '/' || substr(hash, 1, 2) || '/' || substr(hash, 3, 2) || '/' || hash",
        [snap_root.as_str()],
    )
    .map_err(|e| cleanup(AppError::Db(e)))?;

    progress(Progress::new("snapshotting", 2, 2, "恢复完成"));
    Ok(restore_dir.to_string_lossy().into_owned())
}