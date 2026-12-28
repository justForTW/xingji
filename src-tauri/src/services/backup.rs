use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{Progress, VerifyResult};
use crate::services::{config, search};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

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
                .replace(std::path::MAIN_SEPARATOR, "/");
            out.push((rel, path.to_string_lossy().into_owned()));
        }
    }
    Ok(())
}

/// manifest.originals 中的一条原文件记录（export 写入 workspaceId / relativePath / hash / size）。
#[derive(Debug, Clone)]
struct OriginalEntry {
    workspace_id: i64,
    relative_path: String,
    hash: String,
    /// 旧版备份可能没有 size 字段；存在时同时校验大小。
    size: Option<u64>,
}

fn parse_original_entry(value: &Value) -> std::result::Result<OriginalEntry, String> {
    let workspace_id = value
        .get("workspaceId")
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
        })
        .ok_or_else(|| "缺少有效的 workspaceId".to_string())?;
    if workspace_id <= 0 {
        return Err(format!("workspaceId 非法：{workspace_id}"));
    }
    let relative_path = value
        .get("relativePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少 relativePath".to_string())?
        .to_string();
    let hash = value
        .get("hash")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少 hash".to_string())?
        .to_string();
    let size = match value.get("size") {
        None | Some(Value::Null) => None,
        Some(v) => Some(
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
                .ok_or_else(|| "size 字段非法".to_string())?,
        ),
    };
    Ok(OriginalEntry {
        workspace_id,
        relative_path,
        hash,
        size,
    })
}

/// 校验并归一化 manifest 中的相对路径；拒绝绝对路径、`..` 穿越与 Windows 盘符。
fn safe_original_rel(rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.starts_with('/') || rel.starts_with('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for (idx, part) in rel.split(|c| c == '/' || c == '\\').enumerate() {
        if part.is_empty() || part == "." || part == ".." || part.contains('\0') {
            return None;
        }
        // 仅拒绝首段的 Windows 盘符（如 C:），不误伤 Unix 文件名里的冒号。
        if idx == 0 && part.len() >= 2 && part.as_bytes()[1] == b':' {
            return None;
        }
        out.push(part);
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn valid_blob_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn original_backup_path(dir: &Path, entry: &OriginalEntry, rel: &Path) -> PathBuf {
    dir.join("originals")
        .join(entry.workspace_id.to_string())
        .join(rel)
}

/// 将 `dest_dir` 可能为相对路径的恢复目录转成绝对路径（不解析符号链接，保持与返回的 restoreDir 一致）。
fn absolute_path(path: &Path) -> PathBuf {
    std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf())
}

#[derive(Debug, Default)]
struct OriginalsStats {
    declared_workspaces: usize,
    restored_workspaces: usize,
    expected_files: usize,
    restored_files: usize,
    missing_files: usize,
    hash_mismatches: usize,
    size_mismatches: usize,
    unsafe_paths: usize,
    unreadable_files: usize,
    copy_failures: usize,
    skipped_files: usize,
}

fn originals_stats_json(stats: &OriginalsStats, included: bool) -> Value {
    let failed_files = stats
        .expected_files
        .saturating_sub(stats.restored_files + stats.skipped_files);
    json!({
        "included": included,
        "declaredWorkspaces": stats.declared_workspaces,
        "restoredWorkspaces": stats.restored_workspaces,
        "expectedFiles": stats.expected_files,
        "restoredFiles": stats.restored_files,
        "failedFiles": failed_files,
        "missingFiles": stats.missing_files,
        "hashMismatches": stats.hash_mismatches,
        "sizeMismatches": stats.size_mismatches,
        "unsafePaths": stats.unsafe_paths,
        "unreadableFiles": stats.unreadable_files,
        "copyFailures": stats.copy_failures,
        "skippedFiles": stats.skipped_files,
    })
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
                // 以备份副本为准计算 hash/size，保证 manifest 描述的是备份自身内容
                let hash = cas::hash_file(&to)?;
                let size = std::fs::metadata(&to)?.len();
                originals.push(json!({
                    "workspaceId": ws_id,
                    "relativePath": rel,
                    "hash": hash,
                    "size": size,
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

/// 校验备份：manifest 可读、metadata.db 可读、快照哈希一致、originals 哈希/大小一致。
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
    verify_originals(dir, &manifest, &mut issues);
    Ok(VerifyResult {
        ok: issues.is_empty(),
        issues,
    })
}

/// 校验 manifest.originals 中记录的原文件是否都在备份中、hash/size 是否一致。
fn verify_originals(dir: &Path, manifest: &Value, issues: &mut Vec<String>) {
    let included = manifest
        .get("includeOriginals")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match manifest.get("originals") {
        None | Some(Value::Null) => {
            if included {
                issues.push("manifest 缺少 originals 记录".into());
            }
        }
        Some(Value::Array(items)) => {
            for (idx, item) in items.iter().enumerate() {
                let entry = match parse_original_entry(item) {
                    Ok(e) => e,
                    Err(msg) => {
                        issues.push(format!("manifest originals 第 {} 条无效：{msg}", idx + 1));
                        continue;
                    }
                };
                let Some(rel) = safe_original_rel(&entry.relative_path) else {
                    issues.push(format!(
                        "原文件相对路径不安全：workspace {} {}",
                        entry.workspace_id, entry.relative_path
                    ));
                    continue;
                };
                let p = original_backup_path(dir, &entry, &rel);
                if !p.is_file() {
                    issues.push(format!(
                        "原文件缺失：workspace {} {}",
                        entry.workspace_id, entry.relative_path
                    ));
                    continue;
                }
                match std::fs::metadata(&p) {
                    Ok(meta) => {
                        if let Some(expected) = entry.size {
                            if meta.len() != expected {
                                issues.push(format!(
                                    "原文件大小不符：workspace {} {}（期望 {expected}，实际 {}）",
                                    entry.workspace_id,
                                    entry.relative_path,
                                    meta.len()
                                ));
                            }
                        }
                    }
                    Err(e) => {
                        issues.push(format!(
                            "原文件不可读：workspace {} {}：{e}",
                            entry.workspace_id, entry.relative_path
                        ));
                        continue;
                    }
                }
                match cas::hash_file(&p) {
                    Ok(h) if h == entry.hash => {}
                    Ok(_) => issues.push(format!(
                        "原文件哈希不符：workspace {} {}",
                        entry.workspace_id, entry.relative_path
                    )),
                    Err(e) => issues.push(format!(
                        "原文件哈希计算失败：workspace {} {}：{e}",
                        entry.workspace_id, entry.relative_path
                    )),
                }
            }
        }
        Some(_) => issues.push("manifest.originals 格式不合法".into()),
    }
}

struct RestoreDirectory {
    path: PathBuf,
    completed: bool,
}

impl Drop for RestoreDirectory {
    fn drop(&mut self) {
        if !self.completed {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

/// 读取并校验待启用工作区。以只读方式验证数据库与该恢复目录相匹配。
pub fn restored_database(path: &Path) -> Result<PathBuf> {
    let path = std::fs::canonicalize(path)?;
    let report: Value = serde_json::from_str(&std::fs::read_to_string(path.join("restore-report.json"))?)
        .map_err(|e| AppError::Validation(format!("恢复报告无法读取：{e}")))?;
    if report["format"] != "xingji-restore-report" {
        return Err(AppError::Validation("请选择行迹恢复生成的工作区目录".into()));
    }
    let database = path.join("metadata.db");
    let conn = Connection::open_with_flags(&database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    for (key, expected) in [(config::KEY_DATA_DIR, path.clone()), (config::KEY_SNAPSHOT_DIR, path.join("snapshots"))] {
        let configured = config::get(&conn, key)?
            .and_then(|value| std::fs::canonicalize(value).ok());
        if configured.as_ref() != std::fs::canonicalize(&expected).ok().as_ref() || configured.is_none() {
            return Err(AppError::Validation("恢复数据库的数据目录或快照目录不匹配，请重新恢复备份".into()));
        }
    }
    Ok(database)
}

/// 恢复备份至新位置：重建 db + 快照 + originals，重映射工作根、重建 FTS，并写 restore-report.json。
/// 快照缺失/损坏整体失败并清理半成品；originals 的缺失/不符不阻断元数据恢复，但会写入 issues，
/// 保持该 workspace 的原 root_path，并在报告中标注（不假装迁移成功）。
pub fn restore_backup_sync(
    backup_path: &str,
    dest_dir: &str,
    progress: &mut dyn FnMut(Progress),
    cancelled: &dyn Fn() -> bool,
) -> Result<String> {
    let src = Path::new(backup_path);
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(src.join("manifest.json"))
            ?,
    )
    .map_err(|e| AppError::Internal(format!("manifest 解析失败：{e}")))?;

    let dest = std::path::absolute(dest_dir)?;
    std::fs::create_dir_all(&dest)?;
    let base = format!("xingji-restored-{}", now_ts());
    let mut suffix = 0;
    let restore_dir = loop {
        let path = dest.join(if suffix == 0 { base.clone() } else { format!("{base}-{suffix}") });
        match std::fs::create_dir(&path) {
            Ok(()) => break path,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => suffix += 1,
            Err(e) => return Err(e.into()),
        }
    };

    let mut staging = RestoreDirectory { path: restore_dir, completed: false };
    let restore_dir = &staging.path;

    let check_cancelled = || {
        if cancelled() {
            Err(AppError::Internal("恢复已取消".into()))
        } else {
            Ok(())
        }
    };
    check_cancelled()?;
    progress(Progress::new("snapshotting", 0, 5, "恢复元数据库与快照"));
    let meta_src = src.join("metadata.db");
    if !meta_src.exists() {
        return Err(AppError::NotFound("备份缺少 metadata.db".into()));
    }
    std::fs::copy(&meta_src, restore_dir.join("metadata.db"))?;
    let snap_src = src.join("snapshots");
    if snap_src.exists() {
        copy_dir(&snap_src, &restore_dir.join("snapshots"))?;
    }

    progress(Progress::new("hashing", 1, 5, "校验快照哈希"));
    let mut verified_hashes = HashSet::new();
    if let Some(snaps) = manifest["snapshots"].as_array() {
        for s in snaps {
            check_cancelled()?;
            let hash = s["hash"].as_str().unwrap_or("");
            if !valid_blob_hash(hash) {
                return Err(AppError::Validation("备份清单包含无效的快照标识".into()));
            }
            let p = restore_dir.join("snapshots").join(cas::blob_rel_path(hash));
            if !p.exists() {
                return Err(AppError::Internal(format!("恢复快照缺失：{hash}")));
            }
            let h = cas::hash_file(&p)?;
            if h != hash {
                return Err(AppError::Internal(format!("恢复快照哈希不符：{hash}")));
            }
            verified_hashes.insert(hash);
        }
    }

    // 校验恢复后的元数据库可读
    let c = crate::db::open(&restore_dir.join("metadata.db"))?;
    c.query_row("SELECT COUNT(*) FROM task", [], |r| r.get::<_, i64>(0))
        ?;
    // 将快照存储路径重指向恢复后的 snapshots/，使归档/成果引用在新位置可解析
    let snap_dir = restore_dir.join("snapshots");
    std::fs::create_dir_all(&snap_dir)?;
    let snap_root = snap_dir.to_string_lossy();
    let hashes = {
        let mut stmt = c.prepare("SELECT hash FROM snapshot_blob")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for hash in hashes {
        if !valid_blob_hash(&hash) {
            return Err(AppError::Validation("备份数据库包含无效的快照标识".into()));
        }
        let storage = snap_dir.join(cas::blob_rel_path(&hash));
        check_cancelled()?;
        if !storage.is_file() {
            return Err(AppError::Internal(format!("恢复快照缺失：{hash}")));
        }
        if !verified_hashes.contains(hash.as_str()) && cas::hash_file(&storage)? != hash {
            return Err(AppError::Internal(format!("恢复快照哈希不符：{hash}")));
        }
        c.execute(
            "UPDATE snapshot_blob SET storage_path = ?1 WHERE hash = ?2",
            params![storage.to_string_lossy(), hash],
        )?;
    }
    config::set(&c, config::KEY_SNAPSHOT_DIR, &snap_root)?;
    config::set(&c, config::KEY_DATA_DIR, &restore_dir.to_string_lossy())?;
    if config::get(&c, config::KEY_ROOT_PATH)?.is_some() {
        let work_root = restore_dir.join("originals");
        std::fs::create_dir_all(&work_root)?;
        config::set(&c, config::KEY_ROOT_PATH, &work_root.to_string_lossy())?;
    }

    // ===== 恢复 originals、重映射 workspace.root_path =====
    progress(Progress::new("restoring", 2, 5, "恢复工作原文件并重映射工作根"));
    let mut issues: Vec<String> = Vec::new();
    let mut stats = OriginalsStats::default();
    let include_originals = manifest
        .get("includeOriginals")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    // 按 workspace 分组；manifest 中不合法的条目记 issue，不参与恢复。
    let mut groups: BTreeMap<i64, Vec<OriginalEntry>> = BTreeMap::new();
    match manifest.get("originals") {
        Some(Value::Array(items)) => {
            for (idx, item) in items.iter().enumerate() {
                match parse_original_entry(item) {
                    Ok(entry) => {
                        stats.expected_files += 1;
                        groups.entry(entry.workspace_id).or_default().push(entry);
                    }
                    Err(msg) => {
                        issues.push(format!("manifest originals 第 {} 条无效：{msg}", idx + 1));
                    }
                }
            }
        }
        Some(Value::Null) | None => {}
        Some(_) => issues.push("manifest.originals 格式不合法，无法恢复原文件".into()),
    }
    stats.declared_workspaces = groups.len();
    let backup_has_originals = include_originals || !groups.is_empty();

    let workspaces: Vec<(i64, String, String)> = {
        let mut stmt = c
            .prepare("SELECT id, root_path, mode FROM workspace ORDER BY id")
            ?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            ?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            ?
    };
    let ws_by_id: HashMap<i64, (String, String)> = workspaces
        .iter()
        .map(|(id, root, mode)| (*id, (root.clone(), mode.clone())))
        .collect();

    let originals_src = src.join("originals");
    let originals_dst = restore_dir.join("originals");
    let originals_dst_abs = absolute_path(&originals_dst);

    let mut restored_ids: HashSet<i64> = HashSet::new();
    let mut kept_ids: HashSet<i64> = HashSet::new();
    let mut restored_workspaces: Vec<Value> = Vec::new();
    let mut kept_workspaces: Vec<Value> = Vec::new();

    for (ws_id, entries) in &groups {
        check_cancelled()?;
        let ws_id = *ws_id;
        let Some((old_root, mode)) = ws_by_id.get(&ws_id).cloned() else {
            issues.push(format!(
                "manifest 记录了 workspace {ws_id} 的 originals，但恢复后的数据库中不存在该 workspace，未重映射工作根"
            ));
            stats.skipped_files += entries.len();
            continue;
        };
        if mode != "primary" {
            issues.push(format!(
                "workspace {ws_id} 不是主工作区（mode={mode}），未恢复 originals、未重映射工作根"
            ));
            stats.skipped_files += entries.len();
            kept_ids.insert(ws_id);
            kept_workspaces.push(json!({
                "workspaceId": ws_id,
                "rootPath": old_root,
                "mode": mode,
                "reason": "not-primary-workspace",
            }));
            continue;
        }

        // 先全量校验该 workspace 的 originals：任一文件缺失/不符则整个 workspace 不迁移。
        let mut ws_ok = true;
        let mut validated: Vec<(&OriginalEntry, PathBuf)> = Vec::new();
        for entry in entries {
            let Some(rel) = safe_original_rel(&entry.relative_path) else {
                issues.push(format!(
                    "原文件相对路径不安全，拒绝恢复：workspace {ws_id} {}",
                    entry.relative_path
                ));
                stats.unsafe_paths += 1;
                ws_ok = false;
                continue;
            };
            let from = originals_src.join(ws_id.to_string()).join(&rel);
            let meta = match std::fs::metadata(&from) {
                Ok(m) if m.is_file() => m,
                _ => {
                    issues.push(format!(
                        "原文件缺失：workspace {ws_id} {}（该 workspace originals 未恢复，root_path 保持不变）",
                        entry.relative_path
                    ));
                    stats.missing_files += 1;
                    ws_ok = false;
                    continue;
                }
            };
            let mut entry_ok = true;
            if let Some(expected) = entry.size {
                if meta.len() != expected {
                    issues.push(format!(
                        "原文件大小不符：workspace {ws_id} {}（期望 {expected}，实际 {}）",
                        entry.relative_path,
                        meta.len()
                    ));
                    stats.size_mismatches += 1;
                    entry_ok = false;
                }
            }
            match cas::hash_file(&from) {
                Ok(h) if h == entry.hash => {}
                Ok(_) => {
                    issues.push(format!(
                        "原文件哈希不符：workspace {ws_id} {}",
                        entry.relative_path
                    ));
                    stats.hash_mismatches += 1;
                    entry_ok = false;
                }
                Err(e) => {
                    issues.push(format!(
                        "原文件不可读：workspace {ws_id} {}：{e}",
                        entry.relative_path
                    ));
                    stats.unreadable_files += 1;
                    entry_ok = false;
                }
            }
            if entry_ok {
                validated.push((entry, rel));
            } else {
                ws_ok = false;
            }
        }
        if !ws_ok {
            kept_ids.insert(ws_id);
            kept_workspaces.push(json!({
                "workspaceId": ws_id,
                "rootPath": old_root,
                "mode": mode,
                "reason": "originals-missing-or-corrupt",
            }));
            continue;
        }

        // 复制并再次校验恢复副本，任何失败都清理该 workspace 的半成品，不重映射 root_path。
        let ws_dst = originals_dst.join(ws_id.to_string());
        let mut copy_ok = true;
        for (entry, rel) in &validated {
            let from = originals_src.join(ws_id.to_string()).join(rel);
            let to = ws_dst.join(rel);
            let mut failed: Option<String> = None;
            if let Some(parent) = to.parent() {
                if let Err(e) = std::fs::create_dir_all(parent) {
                    failed = Some(format!("创建恢复目录失败：{e}"));
                }
            }
            if failed.is_none() {
                if let Err(e) = std::fs::copy(&from, &to) {
                    failed = Some(format!("复制失败：{e}"));
                }
            }
            if failed.is_none() {
                match std::fs::metadata(&to) {
                    Ok(m) => {
                        if let Some(expected) = entry.size {
                            if m.len() != expected {
                                failed = Some(format!(
                                    "复制后大小不符（期望 {expected}，实际 {}）",
                                    m.len()
                                ));
                            }
                        }
                    }
                    Err(e) => failed = Some(format!("复制后不可读：{e}")),
                }
            }
            if failed.is_none() {
                match cas::hash_file(&to) {
                    Ok(h) if h == entry.hash => {}
                    Ok(_) => failed = Some("复制后哈希不符".to_string()),
                    Err(e) => failed = Some(format!("复制后哈希计算失败：{e}")),
                }
            }
            if let Some(reason) = failed {
                issues.push(format!(
                    "原文件恢复失败：workspace {ws_id} {}：{reason}",
                    entry.relative_path
                ));
                stats.copy_failures += 1;
                copy_ok = false;
                break;
            }
        }
        if !copy_ok {
            let _ = std::fs::remove_dir_all(&ws_dst);
            kept_ids.insert(ws_id);
            kept_workspaces.push(json!({
                "workspaceId": ws_id,
                "rootPath": old_root,
                "mode": mode,
                "reason": "originals-copy-failed",
            }));
            continue;
        }

        let new_root = originals_dst_abs
            .join(ws_id.to_string())
            .to_string_lossy()
            .into_owned();
        match c.execute(
            "UPDATE workspace SET root_path = ?1 WHERE id = ?2 AND mode = 'primary'",
            params![new_root.as_str(), ws_id],
        ) {
            Ok(1) => {
                restored_ids.insert(ws_id);
                stats.restored_workspaces += 1;
                stats.restored_files += validated.len();
                restored_workspaces.push(json!({
                    "workspaceId": ws_id,
                    "oldRoot": old_root,
                    "newRoot": new_root,
                }));
            }
            Ok(n) => {
                let _ = std::fs::remove_dir_all(&ws_dst);
                issues.push(format!(
                    "重映射 workspace {ws_id} 的 root_path 失败：更新了 {n} 行，root_path 保持不变"
                ));
                kept_ids.insert(ws_id);
                kept_workspaces.push(json!({
                    "workspaceId": ws_id,
                    "rootPath": old_root,
                    "mode": mode,
                    "reason": "root-remap-failed",
                }));
            }
            Err(e) => {
                let _ = std::fs::remove_dir_all(&ws_dst);
                issues.push(format!(
                    "重映射 workspace {ws_id} 的 root_path 失败：{e}，root_path 保持不变"
                ));
                kept_ids.insert(ws_id);
                kept_workspaces.push(json!({
                    "workspaceId": ws_id,
                    "rootPath": old_root,
                    "mode": mode,
                    "reason": "root-remap-failed",
                }));
            }
        }
    }

    // 未包含在 manifest.originals 的 workspace：保持原 root_path，并在报告中标注原因。
    for (ws_id, root, mode) in &workspaces {
        if restored_ids.contains(ws_id) || kept_ids.contains(ws_id) {
            continue;
        }
        let reason = if mode != "primary" {
            "not-primary-workspace"
        } else if backup_has_originals {
            "originals-missing-in-backup"
        } else {
            "originals-not-included"
        };
        kept_ids.insert(*ws_id);
        kept_workspaces.push(json!({
            "workspaceId": ws_id,
            "rootPath": root,
            "mode": mode,
            "reason": reason,
        }));
    }

    // ===== 在恢复后的 DB 上重建全文索引（工作根已重映射，索引读取恢复出的原文件） =====
    progress(Progress::new("indexing", 3, 5, "重建全文索引"));
    let mut fts_rebuilt = true;
    let fts_expected = match c.query_row(
        "SELECT (SELECT COUNT(*) FROM task) + (SELECT COUNT(*) FROM topic) \
         + (SELECT COUNT(*) FROM physical_file WHERE state='active') \
         + (SELECT COUNT(*) FROM version)",
        [],
        |r| r.get::<_, i64>(0),
    ) {
        Ok(n) => Some(n),
        Err(e) => {
            issues.push(format!("FTS 待索引数量统计失败：{e}"));
            None
        }
    };
    if let Err(e) = search::reindex_all(&c) {
        fts_rebuilt = false;
        issues.push(format!("FTS 重建失败：{e}"));
    }
    let fts_indexed = match c.query_row("SELECT COUNT(*) FROM search_index", [], |r| {
        r.get::<_, i64>(0)
    }) {
        Ok(n) => Some(n),
        Err(e) => {
            issues.push(format!("FTS 索引统计失败：{e}"));
            None
        }
    };
    // reindex_all 对单条实体索引失败是静默忽略的；用「应有条数 vs 实际条数」兜底核验，
    // 不完整时明确标记 ftsRebuilt=false，而不是伪造成功。
    if let (Some(indexed), Some(expected)) = (fts_indexed, fts_expected) {
        if indexed < expected {
            fts_rebuilt = false;
            issues.push(format!(
                "FTS 重建不完整：应有 {expected} 条索引，实际 {indexed} 条"
            ));
        }
    }

    check_cancelled()?;
    let report = json!({
        "format": "xingji-restore-report",
        "version": 1,
        "createdAt": chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        "backupPath": backup_path,
        "restoreDir": restore_dir.to_string_lossy(),
        "originals": originals_stats_json(&stats, backup_has_originals),
        "restoredWorkspaces": restored_workspaces,
        "keptWorkspaces": kept_workspaces,
        "issues": issues,
        "ftsRebuilt": fts_rebuilt,
        "ftsIndexed": fts_indexed,
        "ftsExpected": fts_expected,
    });
    let report_text = serde_json::to_string_pretty(&report)
        .map_err(|e| AppError::Internal(format!("restore-report 序列化失败：{e}")))?;
    std::fs::write(restore_dir.join("restore-report.json"), report_text)
        ?;

    progress(Progress::new("snapshotting", 4, 5, "恢复完成"));
    staging.completed = true;
    Ok(staging.path.to_string_lossy().into_owned())
}
