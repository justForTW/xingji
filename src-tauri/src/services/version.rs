use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{CleanupResult, EnsureHistoryResult, GeneratedVersionFile, HistoryFileOutcome, Progress, RestoreResult, Version, VersionKind};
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
    // 排他写入：同名同内容复用；同名不同内容/已被占用 → 依次尝试 `_2`/`_3`…，绝不覆盖已有副本。
    let target = {
        let mut n: i64 = 1;
        loop {
            let cand = dir.join(make_name(&safe_label, if n == 1 { None } else { Some(n) }));
            if matches!(cas::hash_file(&cand), Ok(h) if h == v.blob_hash) {
                break cand;
            }
            match cas::materialize_blob(conn, &v.blob_hash, &cand, false) {
                Ok(()) => break cand,
                Err(AppError::Conflict(_)) => {
                    n += 1;
                    if n > 10_000 {
                        return Err(AppError::Internal("无法为生成副本分配唯一文件名".into()));
                    }
                }
                Err(e) => return Err(e),
            }
        }
    };
    // 预登记副本为生成副本（generated_copy=1, document_id=NULL），使结尾 scan 跳过自动版本化（任意手动标签均适用）
    let copy_rel = target
        .strip_prefix(Path::new(&root))
        .map(|p| p.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"))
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

/// v0.5.7：历史版本实体文件自动留存 / 补齐。
///
/// 把版本 blob 物化到「源目录/原文件名(去扩展名)/原文件名_版本标签.ext」——即原有「生成文件」
/// 约定的历史文件夹（文件中心目录树可见）；登记 `generated_copy=1`（扫描不会把副本再自动版本化，
/// 不建新文档）。已存在同内容文件则复用（不重复写）；同名不同内容自动 `_2`/`_3`… 后缀，绝不覆盖。
/// 不移动/不改写当前工作文件，不改变版本链。
pub fn ensure_history_copy(conn: &Connection, version_id: i64) -> Result<HistoryFileOutcome> {
    let v = version_by_id(conn, version_id)?;
    let file_id = v
        .file_id
        .ok_or_else(|| AppError::Validation("该版本未关联物理文件，无法生成历史文件".into()))?;
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT w.root_path, pf.relative_path, w.id FROM physical_file pf \
             JOIN workspace w ON w.id = pf.workspace_id WHERE pf.id = ?1",
            [file_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let (root, rel, ws_id) =
        row.ok_or_else(|| AppError::NotFound("该版本关联的物理文件不存在".into()))?;
    let rel_path = Path::new(&rel);
    let parent = rel_path.parent().filter(|p| !p.as_os_str().is_empty());
    let stem = rel_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "file".to_string());
    let ext = rel_path
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .filter(|e| !e.is_empty());
    let raw_label = v
        .label
        .as_deref()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| l.to_string())
        .unwrap_or_else(|| format!("v{}", v.id));
    let label = file::sanitize_filename(&raw_label).unwrap_or_else(|_| format!("v{}", v.id));
    let hist_rel = match parent {
        Some(p) => p.join(&stem),
        None => PathBuf::from(&stem),
    };
    let hist_rel_db = hist_rel.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/");
    let root_trim = root.trim_end_matches(['/', '\\']);
    let hist_abs = PathBuf::from(super::normalize_path_input(&format!(
        "{root_trim}/{hist_rel_db}"
    )));
    std::fs::create_dir_all(&hist_abs)?;
    let make_name = |n: Option<i64>| -> String {
        let mut s = format!("{stem}_{label}");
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
    let (target, created) = {
        let mut n: i64 = 1;
        loop {
            let cand = hist_abs.join(make_name(if n == 1 { None } else { Some(n) }));
            if cand.exists() {
                if matches!(cas::hash_file(&cand), Ok(h) if h == v.blob_hash) {
                    break (cand, false);
                }
                n += 1;
                if n > 10_000 {
                    return Err(AppError::Internal("无法为历史版本文件分配唯一文件名".into()));
                }
                continue;
            }
            match cas::materialize_blob(conn, &v.blob_hash, &cand, false) {
                Ok(()) => break (cand, true),
                Err(AppError::Conflict(_)) => {
                    n += 1;
                    if n > 10_000 {
                        return Err(AppError::Internal("无法为历史版本文件分配唯一文件名".into()));
                    }
                }
                Err(e) => return Err(e),
            }
        }
    };
    let fname = target
        .file_name()
        .map(|x| x.to_string_lossy().into_owned())
        .unwrap_or_default();
    let hist_db_path = hist_rel.join(&fname);
    let hist_db_rel = hist_db_path.to_string_lossy().replace('\\', "/");
    file::register_generated_copy(conn, ws_id, &hist_db_rel, &target)?;
    Ok(HistoryFileOutcome {
        version_id,
        created,
        path: target.to_string_lossy().into_owned(),
        folder: hist_abs.to_string_lossy().into_owned(),
        rel_path: hist_db_rel,
    })
}

/// 确保某个物理文件的所有**历史版本**（除该文件最新一版＝当前工作文件外）都有实体文件。
/// 幂等：已存在的复用（existing），缺失的补齐（created）。
pub fn ensure_history_for_file(conn: &Connection, file_id: i64) -> Result<EnsureHistoryResult> {
    let mut stmt = conn.prepare("SELECT id FROM version WHERE file_id = ?1 ORDER BY id DESC")?;
    let ids: Vec<i64> = stmt
        .query_map([file_id], |r| r.get::<_, i64>(0))?
        .filter_map(|r| r.ok())
        .collect();
    let mut out = EnsureHistoryResult::default();
    // 第一项 = 该文件最新版本（内容就是当前工作文件）；其余均需确保历史实体文件。
    for id in ids.into_iter().skip(1) {
        match ensure_history_copy(conn, id) {
            Ok(o) => {
                if o.created {
                    out.created += 1;
                } else {
                    out.existing += 1;
                }
                if !out.folders.iter().any(|f| f == &o.folder) {
                    out.folders.push(o.folder);
                }
                if o.created && !out.paths.iter().any(|p| p == &o.rel_path) {
                    out.paths.push(o.rel_path);
                }
            }
            Err(_) => out.skipped += 1,
        }
    }
    Ok(out)
}

/// v0.5.7：补齐一个逻辑文档内全部文件的旧版本实体文件（打开版本中心时自动调用 / 手动触发）。
/// 返回 created/existing/skipped 与历史文件夹（便于前端「打开历史版本文件夹」）。
pub fn ensure_history_files(conn: &Connection, document_id: i64) -> Result<EnsureHistoryResult> {
    file::document_by_id(conn, document_id)?;
    let mut stmt = conn.prepare(
        "SELECT DISTINCT file_id FROM version WHERE document_id = ?1 AND file_id IS NOT NULL ORDER BY file_id",
    )?;
    let fids: Vec<i64> = stmt
        .query_map([document_id], |r| r.get::<_, i64>(0))?
        .filter_map(|r| r.ok())
        .collect();
    let mut out = EnsureHistoryResult::default();
    for fid in fids {
        match ensure_history_for_file(conn, fid) {
            Ok(r) => {
                out.created += r.created;
                out.existing += r.existing;
                out.skipped += r.skipped;
                for f in r.folders {
                    if !out.folders.iter().any(|x| x == &f) {
                        out.folders.push(f);
                    }
                }
                for p in r.paths {
                    if !out.paths.iter().any(|x| x == &p) {
                        out.paths.push(p);
                    }
                }
            }
            Err(_) => out.skipped += 1,
        }
    }
    Ok(out)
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

/// 安全恢复：
/// - `overwrite`：先把当前内容存为快照 → 临时文件校验后原子替换目标 → 校验哈希，再登记恢复版本；
/// - `save_as`：**绝不覆盖已有文件**。默认名 `stem（恢复-<版本号>）.ext`（如 `报告（恢复-V0.2）.docx`），
///   冲突依次追加 `-2`/`-3`…；显式 targetPath 已存在 → VALIDATION；重复恢复同版本也会得到新路径。
pub fn restore_version(
    conn: &Connection,
    version_id: i64,
    mode: &str,
    target_path: Option<&str>,
) -> Result<RestoreResult> {
    // 前端/调用方可能传 Windows 混合分隔符路径；入口统一后再 canonicalize/存在性检查。
    let normalized_target = target_path.map(super::normalize_path_input);
    let target_path = normalized_target.as_deref();
    match mode {
        "overwrite" => restore_overwrite(conn, version_id, target_path),
        "save_as" => restore_save_as(conn, version_id, target_path),
        _ => Err(AppError::InvalidArg("mode 应为 save_as 或 overwrite".into())),
    }
}

/// overwrite：先保留当前快照，再原子替换目标；成功后同步 physical_file.hash 与 source=RESTORED。
fn restore_overwrite(
    conn: &Connection,
    version_id: i64,
    target_path: Option<&str>,
) -> Result<RestoreResult> {
    let v = version_by_id(conn, version_id)?;
    let blob_hash = v.blob_hash.clone();
    let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
    let target = match target_path {
        Some(tp) => PathBuf::from(tp),
        None => match v.file_id {
            Some(fid) => file::file_abs_path(conn, fid)?,
            None => return Err(AppError::InvalidArg("overwrite 需提供 targetPath".into())),
        },
    };
    // overwrite：先把当前内容存为快照（失败不覆盖原文件）
    if target.exists() {
        let cur_hash = cas::hash_file(&target)?;
        let size = std::fs::metadata(&target)?.len() as i64;
        cas::store_blob(conn, &snapshot_dir, &target, &cur_hash, size)?;
        let fid = file_id_by_abs(conn, &target, v.file_id)?;
        record_snapshot(conn, v.document_id, fid, &cur_hash, "before-restore", None)?;
    }
    // 写 blob（temp + 哈希校验 + 原子 rename 替换；失败时原文件保持可用）
    cas::materialize_blob(conn, &blob_hash, &target, true)?;
    let actual_fid = file_id_by_abs(conn, &target, None)?;
    if let Some(fid) = actual_fid {
        let (size, mtime) = match std::fs::metadata(&target) {
            Ok(m) => (m.len() as i64, mtime_of(&m)),
            Err(_) => (0, None),
        };
        // 恢复成功后让 physical_file.hash 与磁盘内容一致：下次扫描不会把恢复误判为「新修改」再补自动快照。
        conn.execute(
            "UPDATE physical_file SET hash=?1, size=?2, mtime=?3, state='active', source='RESTORED' WHERE id=?4",
            params![blob_hash, size, mtime, fid],
        )?;
    }
    let restored_file_id = actual_fid.or(v.file_id);
    insert_restore_version(conn, &v, restored_file_id, &blob_hash, &target)
}

/// save_as：排他另存，不覆盖任何已有文件；默认名按版本号唯一，冲突追加 -2/-3…。
/// 目标在工作区内时登记为 USER_SAVE_AS 的 physical_file（同一逻辑文档），避免下次扫描误当新文件。
fn restore_save_as(
    conn: &Connection,
    version_id: i64,
    target_path: Option<&str>,
) -> Result<RestoreResult> {
    let v = version_by_id(conn, version_id)?;
    let blob_hash = v.blob_hash.clone();
    let source_abs = match v.file_id {
        Some(fid) => file::file_abs_path(conn, fid)?,
        None => return Err(AppError::InvalidArg("save_as 需提供 targetPath".into())),
    };
    let target = if let Some(tp) = target_path {
        // 显式 targetPath 已存在 → 清晰校验错误（绝不静默覆盖）
        let p = PathBuf::from(tp);
        if path_exists(&p) {
            return Err(AppError::Validation(format!(
                "目标文件已存在，另存不会覆盖已有文件：{}",
                p.display()
            )));
        }
        match cas::materialize_blob(conn, &blob_hash, &p, false) {
            Ok(()) => p,
            Err(AppError::Conflict(_)) => {
                return Err(AppError::Validation(format!(
                    "目标文件已存在，另存不会覆盖已有文件：{}",
                    p.display()
                )));
            }
            Err(e) => return Err(e),
        }
    } else {
        // 默认唯一名：`stem（恢复-<版本号>）.ext`；已占用（磁盘或已登记的工作区文件）→ -2/-3…
        let tag = restore_version_tag(&v);
        let mut n: u32 = 1;
        loop {
            let cand = restore_save_as_path(&source_abs, &tag, n);
            if path_exists(&cand) || physical_file_for_abs(conn, &cand)?.is_some() {
                n += 1;
                if n > 10_000 {
                    return Err(AppError::Internal("无法为恢复副本分配唯一文件名".into()));
                }
                continue;
            }
            match cas::materialize_blob(conn, &blob_hash, &cand, false) {
                Ok(()) => break cand,
                Err(AppError::Conflict(_)) => {
                    n += 1;
                    if n > 10_000 {
                        return Err(AppError::Internal("无法为恢复副本分配唯一文件名".into()));
                    }
                }
                Err(e) => return Err(e),
            }
        }
    };

    // 恢复副本登记为 USER_SAVE_AS（若目标在工作区内）：归属同一逻辑文档，后续编辑仍可自动版本化。
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let restored_file_id = register_restored_file(&tx, &v, &target, &blob_hash)?;
    let res = insert_restore_version(
        &tx,
        &v,
        restored_file_id.or(v.file_id),
        &blob_hash,
        &target,
    )?;
    tx.commit()?;
    Ok(res)
}

/// 生成恢复版本记录并设为文档当前版本。
fn insert_restore_version(
    conn: &Connection,
    v: &Version,
    restored_file_id: Option<i64>,
    blob_hash: &str,
    target: &Path,
) -> Result<RestoreResult> {
    conn.execute(
        "INSERT INTO version(document_id, file_id, blob_hash, kind, trigger, restored_from, protected) \
         VALUES (?1, ?2, ?3, 'snapshot', 'restore', ?4, 0)",
        params![v.document_id, restored_file_id, blob_hash, v.id],
    )?;
    let nv = conn.last_insert_rowid();
    conn.execute(
        "UPDATE document SET current_version_id = ?1 WHERE id = ?2",
        params![nv, v.document_id],
    )?;
    Ok(RestoreResult {
        new_version_id: nv,
        path: target.to_string_lossy().into_owned(),
        hash: blob_hash.to_string(),
    })
}

fn path_exists(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

fn mtime_of(meta: &std::fs::Metadata) -> Option<String> {
    let t: chrono::DateTime<chrono::Utc> = meta.modified().ok()?.into();
    Some(t.format("%Y-%m-%d %H:%M:%S").to_string())
}

/// 默认另存名中的「版本号」：优先版本标签（如 V0.2 / 2026-12-26_v2），无标签回退 v<id>。
fn restore_version_tag(v: &Version) -> String {
    match v.label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(label) => file::sanitize_filename(label).unwrap_or_else(|_| format!("v{}", v.id)),
        None => format!("v{}", v.id),
    }
}

/// 默认另存路径：`stem（恢复-<版本号>）.ext`；n>1 时追加 `-<n>`（如 `报告（恢复-V0.2-2）.docx`）。
fn restore_save_as_path(base: &Path, tag: &str, n: u32) -> PathBuf {
    let stem = base
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = base
        .extension()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut suffix = format!("恢复-{tag}");
    if n > 1 {
        suffix.push_str(&format!("-{n}"));
    }
    let name = if ext.is_empty() {
        format!("{stem}（{suffix}）")
    } else {
        format!("{stem}（{suffix}）.{ext}")
    };
    base.with_file_name(name)
}

/// 按工作区登记的路径查 physical_file id（不要求文件当前存在；用于默认另存名避让已登记文件）。
fn physical_file_for_abs(conn: &Connection, abs: &Path) -> Result<Option<i64>> {
    if let Ok(canon) = std::fs::canonicalize(abs) {
        if let Some(id) = file_id_by_abs(conn, &canon, None)? {
            return Ok(Some(id));
        }
    }
    let s = file::abs_compare_key(abs);
    Ok(conn
        .query_row(
            "SELECT pf.id FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE (replace(w.root_path, '\\', '/') || '/' || pf.relative_path) = ?1",
            [&s],
            |r| r.get::<_, i64>(0),
        )
        .optional()?)
}

/// 把另存恢复出的目标登记为 physical_file（仅当目标位于某个工作区根内）：
/// source=USER_SAVE_AS、generated_copy=0、document_id=恢复所属文档；返回其 id。
fn register_restored_file(
    conn: &Connection,
    v: &Version,
    target: &Path,
    blob_hash: &str,
) -> Result<Option<i64>> {
    let match_abs = std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    // 目标所在工作区：先看源文件工作区，再按根路径匹配其余工作区。
    let mut candidates: Vec<(i64, String)> = Vec::new();
    if let Some(fid) = v.file_id {
        if let Some(row) = conn
            .query_row(
                "SELECT w.id, w.root_path FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id WHERE pf.id = ?1",
                [fid],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        {
            candidates.push(row);
        }
    }
    {
        let mut stmt = conn.prepare("SELECT id, root_path FROM workspace")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let row = row?;
            if !candidates.iter().any(|(id, _)| *id == row.0) {
                candidates.push(row);
            }
        }
    }
    let Some((ws_id, rel)) = candidates.iter().find_map(|(ws_id, root)| {
        match_abs
            .strip_prefix(Path::new(root))
            .ok()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| (*ws_id, p.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/")))
    }) else {
        return Ok(None);
    };
    // 不把恢复副本跨任务挂到别的工作区（仅当目标工作区与版本所属文档同任务时登记）。
    let doc_task: Option<i64> = conn
        .query_row("SELECT task_id FROM document WHERE id=?1", [v.document_id], |r| {
            r.get(0)
        })
        .optional()?
        .flatten();
    let ws_task: Option<i64> = conn
        .query_row("SELECT task_id FROM workspace WHERE id=?1", [ws_id], |r| r.get(0))
        .optional()?;
    if doc_task.is_some() && doc_task != ws_task {
        return Ok(None);
    }
    let meta = std::fs::metadata(target)?;
    let size = meta.len() as i64;
    let mtime = mtime_of(&meta);
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM physical_file WHERE workspace_id = ?1 AND relative_path = ?2",
            params![ws_id, rel],
            |r| r.get(0),
        )
        .optional()?;
    let fid = match existing {
        Some(id) => {
            conn.execute(
                "UPDATE physical_file SET hash=?1, size=?2, mtime=?3, state='active', generated_copy=0, source='USER_SAVE_AS', document_id=?4 WHERE id=?5",
                params![blob_hash, size, mtime, v.document_id, id],
            )?;
            id
        }
        None => {
            conn.execute(
                "INSERT INTO physical_file(document_id, workspace_id, relative_path, hash, size, mtime, state, generated_copy, source) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', 0, 'USER_SAVE_AS')",
                params![v.document_id, ws_id, rel, blob_hash, size, mtime],
            )?;
            conn.last_insert_rowid()
        }
    };
    Ok(Some(fid))
}

fn file_id_by_abs(conn: &Connection, abs: &Path, fallback: Option<i64>) -> Result<Option<i64>> {
    let canon = match std::fs::canonicalize(abs) {
        Ok(c) => c,
        Err(_) => return Ok(fallback),
    };
    // Windows 下 canonicalize 的 `\\?\C:\...` 与 SQL 的 `/` 拼接不一致 → 两边统一 `/` 比较。
    let s = file::abs_compare_key(&canon);
    let r = conn
        .query_row(
            "SELECT pf.id FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE (replace(w.root_path, '\\', '/') || '/' || pf.relative_path) = ?1",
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
