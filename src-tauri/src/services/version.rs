use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{CleanupResult, GeneratedVersionFile, Progress, RestoreResult, Version, VersionKind};
use crate::services::{config, file};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::path::{Path, PathBuf};

const VERSION_SELECT: &str = "SELECT v.id, v.document_id, v.file_id, v.blob_hash, v.label, v.kind, \
    v.note, v.trigger, v.created_at, v.protected, v.restored_from, v.biz_kind, \
    COALESCE(s.size, 0) AS size, \
    (w.root_path || '/' || pf.relative_path) AS source_path, \
    CASE WHEN d.current_version_id = v.id THEN 1 ELSE 0 END AS is_current \
    FROM version v \
    LEFT JOIN snapshot_blob s ON s.hash = v.blob_hash \
    LEFT JOIN physical_file pf ON pf.id = v.file_id \
    LEFT JOIN workspace w ON w.id = pf.workspace_id \
    LEFT JOIN document d ON d.id = v.document_id";

fn version_from_row(row: &Row) -> rusqlite::Result<Version> {
    let kind = VersionKind::parse(&row.get::<_, String>(5)?).map_err(super::to_sqlite_err)?;
    Ok(Version {
        id: row.get(0)?,
        document_id: row.get(1)?,
        file_id: row.get(2)?,
        blob_hash: row.get(3)?,
        label: row.get(4)?,
        kind,
        note: row.get(6)?,
        trigger: row.get(7)?,
        biz_kind: row.get(11)?,
        created_at: row.get(8)?,
        protected: row.get::<_, i64>(9)? != 0,
        restored_from: row.get(10)?,
        size: row.get(12)?,
        source_path: row.get(13)?,
        is_current: row.get::<_, i64>(14)? != 0,
    })
}

pub(crate) fn version_by_id(conn: &Connection, id: i64) -> Result<Version> {
    let sql = format!("{VERSION_SELECT} WHERE v.id = ?1");
    conn.query_row(&sql, [id], version_from_row)
        .map_err(|e| super::map_query_error(e, "版本"))
}

/// 记录一个 kind=snapshot 的版本并置为文档当前版本。
pub fn record_snapshot(
    conn: &Connection,
    document_id: i64,
    file_id: Option<i64>,
    blob_hash: &str,
    trigger: &str,
    label: Option<&str>,
) -> Result<i64> {
    conn.execute(
        "INSERT INTO version(document_id, file_id, blob_hash, label, kind, trigger, protected) \
         VALUES (?1, ?2, ?3, ?4, 'snapshot', ?5, 0)",
        params![document_id, file_id, blob_hash, label, trigger],
    )?;
    let vid = conn.last_insert_rowid();
    conn.execute(
        "UPDATE document SET current_version_id = ?1 WHERE id = ?2",
        params![vid, document_id],
    )?;
    // S4b：快照成功且存在前一有效版本 → 自动入队总结（best-effort，不影响快照）
    crate::services::summary::maybe_auto_enqueue(conn, document_id, vid);
    let _ = crate::services::search::index_version(conn, vid);
    Ok(vid)
}

/// 自动版本命名：`YYYY-MM-DD_vN`（该文档内 N 递增、与历史标签不冲突）。
/// 用于文件保存后的自动版本，便于用户按日期与序号识别每次保存。
pub fn next_auto_label(conn: &Connection, document_id: i64) -> Result<String> {
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut stmt = conn.prepare(
        "SELECT label FROM version WHERE document_id = ?1 AND label IS NOT NULL",
    )?;
    let labels: Vec<String> = stmt
        .query_map([document_id], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .collect();
    let mut max_n: i64 = 0;
    for l in &labels {
        if let Some((_, n)) = l.rsplit_once("_v") {
            if let Ok(v) = n.parse::<i64>() {
                if v > max_n {
                    max_n = v;
                }
            }
        }
    }
    Ok(format!("{date}_v{}", max_n + 1))
}

/// 从版本快照手动生成物理副本：在源文件所在目录写 `<stem>_<版本标签>.<ext>`，
/// 并把该文件的上一版本的生成副本移入 `<源目录>/<原文件名（去扩展名）>/` 文件夹
/// （如 03-过程材料/报告/报告_V0.2.docx）。原工作文件保持不变。
pub fn generate_version_file(conn: &Connection, version_id: i64) -> Result<GeneratedVersionFile> {
    let v = version_by_id(conn, version_id)?;
    // 无上一版本 → 不允许生成（与前端「生成文件」按钮置灰一致）
    let prev: Option<(i64, Option<String>)> = conn
        .query_row(
            "SELECT id, label FROM version WHERE document_id = ?1 \
             AND COALESCE(file_id,-1) = COALESCE(?2,-1) AND id < ?3 ORDER BY id DESC LIMIT 1",
            params![v.document_id, v.file_id, v.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if prev.is_none() {
        return Err(AppError::Validation("该版本没有上一版本，无需生成文件".into()));
    }
    let row: Option<(String, String, i64, i64)> = conn
        .query_row(
            "SELECT w.root_path, pf.relative_path, w.task_id, w.id FROM physical_file pf \
             JOIN workspace w ON w.id = pf.workspace_id WHERE pf.id = ?1",
            [v.file_id.unwrap_or(-1)],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let (root, rel, task_id, ws_id) = match row {
        Some(x) => x,
        None => conn
            .query_row(
                "SELECT w.root_path, pf.relative_path, w.task_id, w.id FROM physical_file pf \
                 JOIN workspace w ON w.id = pf.workspace_id \
                 WHERE pf.document_id = ?1 AND pf.state = 'active' ORDER BY pf.id LIMIT 1",
                [v.document_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("该版本没有关联的物理文件，无法生成文件".into()))?,
    };
    let src_abs = Path::new(&root).join(&rel);
    let dir = src_abs
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| AppError::InvalidArg("源文件路径非法".into()))?;
    let stem = src_abs
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let ext = src_abs
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .filter(|e| !e.is_empty());
    let label = match v.label.as_deref() {
        Some(l) if !l.trim().is_empty() => l.trim().to_string(),
        _ => format!("v{}", v.id),
    };
    let safe_label = file::sanitize_filename(&label).unwrap_or_else(|_| format!("v{}", v.id));
    let make_name = |lab: &str, n: Option<i64>| -> String {
        let mut s = format!("{stem}_{lab}");
        if let Some(n) = n {
            s.push('_');
            s.push_str(&n.to_string());
        }
        if let Some(e) = &ext {
            s.push('.');
            s.push_str(e);
        }
        s
    };
    let mut target = dir.join(make_name(&safe_label, None));
    if target.exists() {
        if let Ok(h) = cas::hash_file(&target) {
            if h != v.blob_hash {
                let mut n = 2;
                loop {
                    let cand = dir.join(make_name(&safe_label, Some(n)));
                    if !cand.exists() {
                        target = cand;
                        break;
                    }
                    n += 1;
                }
            }
        }
    }
    let need_write = match cas::hash_file(&target) {
        Ok(h) => h != v.blob_hash,
        Err(_) => true,
    };
    if need_write {
        cas::materialize_blob(conn, &v.blob_hash, &target, false)?;
    }
    // 预登记副本为生成副本（generated_copy=1, document_id=NULL），使结尾 scan 跳过自动版本化（任意手动标签均适用）
    let copy_rel = target
        .strip_prefix(Path::new(&root))
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| target.to_string_lossy().into_owned());
    let _ = file::register_generated_copy(conn, ws_id, &copy_rel, &target);

    // 上一版本（同文档 + 同文件、id 更小）的生成副本 → 移入「源目录/原文件名/」文件夹
    let mut previous_moved: Option<String> = None;
    if let Some((pid, plabel)) = prev {
        let plab = match plabel.as_deref() {
            Some(l) if !l.trim().is_empty() => l.trim().to_string(),
            _ => format!("v{pid}"),
        };
        let psafe = file::sanitize_filename(&plab).unwrap_or_else(|_| format!("v{pid}"));
        let pname = make_name(&psafe, None);
        let psrc = dir.join(&pname);
        if psrc.exists() && psrc != target {
            // 每个文件一个历史文件夹：源目录/原文件名（去扩展名）/，如 03-过程材料/报告/
            let hist_dir = dir.join(&stem);
            std::fs::create_dir_all(&hist_dir)?;
            let mut dest = hist_dir.join(&pname);
            if dest.exists() {
                let same = match (cas::hash_file(&psrc), cas::hash_file(&dest)) {
                    (Ok(a), Ok(b)) => a == b,
                    _ => false,
                };
                if same {
                    std::fs::remove_file(&psrc)?;
                } else {
                    let mut n = 2;
                    loop {
                        let mut base = format!("{stem}_{psafe}_{n}");
                        if let Some(e) = &ext {
                            base.push('.');
                            base.push_str(e);
                        }
                        let cand = hist_dir.join(base);
                        if !cand.exists() {
                            dest = cand;
                            break;
                        }
                        n += 1;
                    }
                    std::fs::rename(&psrc, &dest)?;
                }
            } else {
                std::fs::rename(&psrc, &dest)?;
            }
            let dest_name = dest
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| pname.clone());
            // 新位置登记为生成副本：scan 不自动版本化（兼容非 vN 手动标签），原路径随后由扫描标记缺失
            let hist_rel = Path::new(&rel)
                .parent()
                .map(|p| p.join(&stem).join(&dest_name))
                .unwrap_or_else(|| PathBuf::from(&stem).join(&dest_name));
            let _ = file::register_generated_copy(conn, ws_id, &hist_rel.to_string_lossy(), &dest);
            previous_moved = Some(dest.to_string_lossy().into_owned());
        }
    }

    // best-effort 同步扫描，使文件列表反映新文件/移动
    let mut noop = |_p: Progress| {};
    let _ = file::scan_workspace_sync(conn, task_id, &mut noop, &|| false);

    Ok(GeneratedVersionFile {
        version_id: v.id,
        path: target.to_string_lossy().into_owned(),
        file_name: target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        previous_moved,
    })
}

pub fn list_versions(conn: &Connection, document_id: i64, kind: Option<&str>) -> Result<Vec<Version>> {
    list_versions_paged(conn, document_id, kind, None, None)
}
pub fn list_versions_paged(conn: &Connection, document_id: i64, kind: Option<&str>, limit: Option<i64>, offset: Option<i64>) -> Result<Vec<Version>> {
    let mut sql = format!("{VERSION_SELECT} WHERE v.document_id = ?1");
    let mut vals: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(document_id)];
    if let Some(k) = kind {
        let k = k.trim();
        if !k.is_empty() {
            sql.push_str(" AND v.kind = ?");
            vals.push(Box::new(k.to_string()));
        }
    }
    sql.push_str(" ORDER BY v.created_at DESC, v.id DESC");
    if let Some(l) = limit {
        sql.push_str(&format!(" LIMIT {l}"));
        if let Some(o) = offset {
            sql.push_str(&format!(" OFFSET {o}"));
        }
    }
    let refs: Vec<&dyn rusqlite::ToSql> =
        vals.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), version_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 标记关键版本（kind=business，protected=true）。bizKind 存入 trigger 列。
#[allow(clippy::too_many_arguments)]
pub fn mark_version(
    conn: &Connection,
    document_id: i64,
    file_id: Option<i64>,
    version_id: Option<i64>,
    label: &str,
    note: Option<&str>,
    biz_kind: Option<&str>,
) -> Result<Version> {
    if label.trim().is_empty() {
        return Err(AppError::Validation("版本标签不能为空".into()));
    }
    let dup: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM version WHERE document_id = ?1 AND label = ?2)",
        (document_id, label.trim()),
        |r| r.get(0),
    )?;
    if dup {
        return Err(AppError::Conflict(format!("标签「{}」已存在", label.trim())));
    }
    // 解析快照来源：当前文件 或 已有版本
    let (resolved_file_id, blob_hash) = match (file_id, version_id) {
        (Some(fid), _) => {
            file::physical_file_by_id(conn, fid)?;
            let abs = file::file_abs_path(conn, fid)?;
            if !abs.exists() {
                return Err(AppError::NotFound("文件已不存在，无法建立关键版本".into()));
            }
            let cur_hash = cas::hash_file(&abs)?;
            let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
            let size = std::fs::metadata(&abs)?.len() as i64;
            cas::store_blob(conn, &snapshot_dir, &abs, &cur_hash, size)?;
            (Some(fid), cur_hash)
        }
        (None, Some(vid)) => {
            let v = version_by_id(conn, vid)?;
            (v.file_id, v.blob_hash)
        }
        (None, None) => return Err(AppError::InvalidArg("须提供 fileId 或 versionId".into())),
    };
    conn.execute(
        "INSERT INTO version(document_id, file_id, blob_hash, label, kind, note, trigger, protected, biz_kind) \
         VALUES (?1, ?2, ?3, ?4, 'business', ?5, 'mark', 1, ?6)",
        params![
            document_id,
            resolved_file_id,
            blob_hash,
            label.trim(),
            note,
            biz_kind
        ],
    )?;
    let vid = conn.last_insert_rowid();
    conn.execute(
        "UPDATE document SET current_version_id = ?1 WHERE id = ?2",
        params![vid, document_id],
    )?;
    let _ = crate::services::search::index_version(conn, vid);
    version_by_id(conn, vid)
}

/// S5 task-31：关键/收藏星标。复用 protected 字段（key=true→1，false→0），不改变 kind。
/// 取消守卫：key=false 且被 result 引用 → VALIDATION；不存在 → NOT_FOUND。key=true 始终允许（幂等）。
pub fn set_version_key(conn: &Connection, version_id: i64, key: bool) -> Result<Version> {
    version_by_id(conn, version_id)?;
    if !key {
        let referenced: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM result WHERE version_id = ?1)",
            [version_id],
            |r| r.get(0),
        )?;
        if referenced {
            return Err(AppError::Validation("该版本已被成果引用，不能取消关键版本".into()));
        }
    }
    conn.execute(
        "UPDATE version SET protected = ?1 WHERE id = ?2",
        params![if key { 1 } else { 0 }, version_id],
    )?;
    version_by_id(conn, version_id)
}

/// 安全恢复：overwrite 先存当前快照→临时文件原子替换→哈希校验；save_as 直接另存。
pub fn restore_version(
    conn: &Connection,
    version_id: i64,
    mode: &str,
    target_path: Option<&str>,
) -> Result<RestoreResult> {
    let v = version_by_id(conn, version_id)?;
    let doc_id = v.document_id;
    let blob_hash = v.blob_hash.clone();
    let atomic = mode == "overwrite";

    let target = match mode {
        "overwrite" => match target_path {
            Some(tp) => PathBuf::from(tp),
            None => match v.file_id {
                Some(fid) => file::file_abs_path(conn, fid)?,
                None => return Err(AppError::InvalidArg("overwrite 需提供 targetPath".into())),
            },
        },
        "save_as" => match target_path {
            Some(tp) => PathBuf::from(tp),
            None => match v.file_id {
                Some(fid) => with_suffix(&file::file_abs_path(conn, fid)?, "恢复"),
                None => return Err(AppError::InvalidArg("save_as 需提供 targetPath".into())),
            },
        },
        _ => return Err(AppError::InvalidArg("mode 应为 save_as 或 overwrite".into())),
    };

    let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
    // overwrite：先把当前内容存为快照（失败不覆盖原文件）
    if atomic && target.exists() {
        let cur_hash = cas::hash_file(&target)?;
        let size = std::fs::metadata(&target)?.len() as i64;
        cas::store_blob(conn, &snapshot_dir, &target, &cur_hash, size)?;
        let fid = file_id_by_abs(conn, &target, v.file_id)?;
        record_snapshot(conn, doc_id, fid, &cur_hash, "before-restore", None)?;
    }

    // 写 blob（temp + 可选原子替换 + 哈希校验）
    cas::materialize_blob(conn, &blob_hash, &target, atomic)?;

    // 生成恢复记录（历史不覆盖）
    let restored_file_id = file_id_by_abs(conn, &target, v.file_id)?;
    conn.execute(
        "INSERT INTO version(document_id, file_id, blob_hash, kind, trigger, restored_from, protected) \
         VALUES (?1, ?2, ?3, 'snapshot', 'restore', ?4, 0)",
        params![doc_id, restored_file_id, blob_hash, version_id],
    )?;
    let nv = conn.last_insert_rowid();
    conn.execute(
        "UPDATE document SET current_version_id = ?1 WHERE id = ?2",
        params![nv, doc_id],
    )?;

    Ok(RestoreResult {
        new_version_id: nv,
        path: target.to_string_lossy().into_owned(),
        hash: blob_hash,
    })
}

fn with_suffix(p: &Path, suffix: &str) -> PathBuf {
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = p
        .extension()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name = if ext.is_empty() {
        format!("{stem}（{suffix}）")
    } else {
        format!("{stem}（{suffix}）.{ext}")
    };
    p.with_file_name(name)
}

fn file_id_by_abs(conn: &Connection, abs: &Path, fallback: Option<i64>) -> Result<Option<i64>> {
    let canon = match std::fs::canonicalize(abs) {
        Ok(c) => c,
        Err(_) => return Ok(fallback),
    };
    let s = canon.to_string_lossy().into_owned();
    let r = conn
        .query_row(
            "SELECT pf.id FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE (w.root_path || '/' || pf.relative_path) = ?1",
            [s],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    Ok(r.or(fallback))
}

fn delete_orphan_blob(conn: &Connection, hash: &str) -> Result<bool> {
    let referenced: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM version WHERE blob_hash = ?1)",
        [hash],
        |r| r.get(0),
    )?;
    if referenced {
        return Ok(false);
    }
    let storage: Option<String> = cas::blob_storage_path(conn, hash)?;
    if let Some(p) = storage {
        let _ = std::fs::remove_file(&p);
    }
    conn.execute("DELETE FROM snapshot_blob WHERE hash = ?1", [hash])?;
    Ok(true)
}

/// 保留清理：删除过期/超容量的普通快照，保护 business/protected/当前/归档结果引用。
pub fn cleanup_snapshots_sync(
    conn: &Connection,
    progress: &mut dyn FnMut(Progress),
    _cancelled: &dyn Fn() -> bool,
) -> Result<CleanupResult> {
    let retention = config::get(conn, config::KEY_RETENTION_DAYS)?
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(30);
    let capacity_mb = config::get(conn, config::KEY_CAPACITY_MB)?
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(1024);
    let before: i64 = conn.query_row(
        "SELECT COALESCE(SUM(size), 0) FROM snapshot_blob",
        [],
        |r| r.get(0),
    )?;

    let cutoff = (chrono::Utc::now() - chrono::Duration::days(retention))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();

    progress(Progress::new("cleaning", 0, 0, "清理过期快照"));
    let removed_versions = conn.execute(
        "DELETE FROM version WHERE kind = 'snapshot' AND protected = 0 \
         AND id NOT IN (SELECT current_version_id FROM document WHERE current_version_id IS NOT NULL) \
         AND id NOT IN (SELECT version_id FROM result) \
         AND created_at < ?1",
        [&cutoff],
    )? as i64;

    // 清理无引用的孤儿 blob
    let orphans: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT hash FROM snapshot_blob WHERE hash NOT IN (SELECT blob_hash FROM version)",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut removed_blobs = 0i64;
    for hash in orphans {
        if delete_orphan_blob(conn, &hash)? {
            removed_blobs += 1;
        }
    }

    // 容量清理：仍超容量则按最旧普通快照清理（protected/current/归档结果不动）
    let limit = capacity_mb * 1024 * 1024;
    let mut total: i64 = conn.query_row(
        "SELECT COALESCE(SUM(size), 0) FROM snapshot_blob",
        [],
        |r| r.get(0),
    )?;
    let mut guard = 0;
    while total > limit && guard < 1_000_000 {
        guard += 1;
        let vid: Option<i64> = conn
            .query_row(
                "SELECT v.id FROM version v WHERE v.kind = 'snapshot' AND v.protected = 0 \
                 AND v.id NOT IN (SELECT current_version_id FROM document WHERE current_version_id IS NOT NULL) \
                 AND v.id NOT IN (SELECT version_id FROM result) \
                 ORDER BY v.created_at ASC, v.id ASC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let Some(id) = vid else { break };
        let hash: String =
            conn.query_row("SELECT blob_hash FROM version WHERE id = ?1", [id], |r| r.get(0))?;
        conn.execute("DELETE FROM version WHERE id = ?1", [id])?;
        if delete_orphan_blob(conn, &hash)? {
            removed_blobs += 1;
        }
        total = conn.query_row(
            "SELECT COALESCE(SUM(size), 0) FROM snapshot_blob",
            [],
            |r| r.get(0),
        )?;
    }

    let after: i64 = conn.query_row(
        "SELECT COALESCE(SUM(size), 0) FROM snapshot_blob",
        [],
        |r| r.get(0),
    )?;
    Ok(CleanupResult {
        removed_versions,
        removed_blobs,
        freed_bytes: before.saturating_sub(after),
    })
}
