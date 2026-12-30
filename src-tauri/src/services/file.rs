use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{
    DeleteFileResult, Document, FileState, FolderInfo, GroupChange, GroupMembership, GroupSuggestion, PhysicalFile, Progress,
    ScanResult,
};
use crate::services::{config, version, workspace};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

const PF_SELECT: &str = "SELECT pf.id, pf.document_id, pf.workspace_id, pf.relative_path, \
    pf.size, pf.mtime, pf.hash, pf.state, pf.created_at, \
    (SELECT v.label FROM version v WHERE v.file_id = pf.id ORDER BY v.id DESC LIMIT 1) AS current_version_label \
    FROM physical_file pf";

const DOC_SELECT: &str = "SELECT d.id, d.task_id, d.title, d.current_version_id, d.created_at, \
    (SELECT COUNT(*) FROM physical_file pf WHERE pf.document_id = d.id AND pf.state = 'active') AS file_count, \
    (SELECT COUNT(*) FROM version v WHERE v.document_id = d.id) AS version_count \
    FROM document d";

fn mtime_str(meta: &std::fs::Metadata) -> Option<String> {
    let mtime: SystemTime = meta.modified().ok()?;
    let dt: chrono::DateTime<chrono::Utc> = mtime.into();
    Some(dt.format("%Y-%m-%d %H:%M:%S").to_string())
}

fn derive_parts(rel: &str) -> (String, String, String) {
    let p = Path::new(rel);
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let folder = p
        .parent()
        .and_then(|par| par.components().next())
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = p
        .extension()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    (folder, name, ext)
}

fn pf_from_row(row: &Row) -> rusqlite::Result<PhysicalFile> {
    let rel: String = row.get(3)?;
    let (folder, name, ext) = derive_parts(&rel);
    let state = FileState::parse(&row.get::<_, String>(7)?).map_err(super::to_sqlite_err)?;
    Ok(PhysicalFile {
        id: row.get(0)?,
        document_id: row.get(1)?,
        workspace_id: row.get(2)?,
        relative_path: rel,
        folder,
        name,
        ext,
        size: row.get(4)?,
        mtime: row.get(5)?,
        hash: row.get(6)?,
        state,
        current_version_label: row.get(9)?,
        created_at: row.get(8)?,
    })
}

fn doc_from_row(row: &Row) -> rusqlite::Result<Document> {
    Ok(Document {
        id: row.get(0)?,
        task_id: row.get(1)?,
        title: row.get(2)?,
        current_version_id: row.get(3)?,
        created_at: row.get(4)?,
        file_count: row.get(5)?,
        version_count: row.get(6)?,
    })
}

pub(crate) fn document_by_id(conn: &Connection, id: i64) -> Result<Document> {
    let sql = format!("{DOC_SELECT} WHERE d.id = ?1");
    conn.query_row(&sql, [id], doc_from_row)
        .map_err(|e| super::map_query_error(e, "逻辑文档"))
}

pub(crate) fn physical_file_by_id(conn: &Connection, id: i64) -> Result<PhysicalFile> {
    let sql = format!("{PF_SELECT} WHERE pf.id = ?1");
    conn.query_row(&sql, [id], pf_from_row)
        .map_err(|e| super::map_query_error(e, "文件"))
}

/// 工作目录根 + `/` 分隔相对路径 → 平台绝对路径。
/// 与 DB 的 `/` 相对路径拼好后按平台归一化（Windows 下 root 为 `\\?\D:\...`，
/// verbatim 前缀不认 `/`；否则后续 canonicalize/读取会误报路径不存在）。
fn abs_for_rel(root: &str, rel: &str) -> PathBuf {
    let joined = format!(
        "{}/{}",
        root.trim_end_matches(['/', '\\']),
        rel.trim_matches(['/', '\\'])
    );
    PathBuf::from(super::normalize_path_input(&joined))
}

/// 文件的磁盘绝对路径（workspace 根 + 相对路径）。
pub(crate) fn file_abs_path(conn: &Connection, file_id: i64) -> Result<PathBuf> {
    let (root, rel): (String, String) = conn.query_row(
        "SELECT w.root_path, pf.relative_path FROM physical_file pf \
         JOIN workspace w ON w.id = pf.workspace_id WHERE pf.id = ?1",
        [file_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(abs_for_rel(&root, &rel))
}

/// 绝对路径比较键：统一 `/` 分隔。
/// Windows 下 canonicalize 返回 `\\?\C:\...`（反斜杠），而 SQL 用 `root_path || '/' || relative_path`
/// 拼接；两边都转成 `/` 才能匹配（v0.5.2 Windows 回归）。
pub(crate) fn abs_compare_key(path: &Path) -> String {
    path.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/")
}

/// 由绝对路径反查 physical_file id（供引用推导）。
pub(crate) fn file_id_by_abs_path(conn: &Connection, abs: &Path) -> Result<Option<i64>> {
    let s = abs_compare_key(abs);
    let r = conn
        .query_row(
            "SELECT pf.id FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE (replace(w.root_path, '\\', '/') || '/' || pf.relative_path) = ?1",
            [s],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    Ok(r)
}

fn walk_dir(
    root: &Path,
    dir: &Path,
    out: &mut Vec<(String, String)>,
    skip_prefix: Option<&Path>,
    rules: &[String],
) -> Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy().into_owned();
        // 跳过隐藏项（.git/.DS_Store 等）与配置的忽略规则（如 ~$* 锁文件）
        if name_str.starts_with('.') || rules.iter().any(|r| matches_rule(&name_str, r)) {
            continue;
        }
        let path = entry.path();
        if let Some(sp) = skip_prefix {
            if path.starts_with(sp) {
                continue;
            }
        }
        let ft = entry.file_type()?;
        if ft.is_dir() {
            walk_dir(root, &path, out, skip_prefix, rules)?;
        } else if ft.is_file() {
            // v0.5.2：DB/SQL/前端统一用 `/` 分隔（与 create_file/move_file 的构造一致）。
            // Windows 下 strip_prefix 得到 `\`，不规范化会导致 create_file 查不到扫描记录。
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

/// 简单规则匹配：以 `*` 结尾按前缀匹配，否则精确匹配。
fn matches_rule(name: &str, rule: &str) -> bool {
    match rule.strip_suffix('*') {
        Some(prefix) => name.starts_with(prefix),
        None => name == rule,
    }
}

/// 扫描时稳定读取副本的临时文件序号。
static SCAN_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 稳定读取：把源文件复制到进程临时目录，后续哈希/写 CAS 都基于这份副本，
/// 避免编辑软件仍在写源文件时「边写边算」得到半成品快照。
fn stable_copy_to_temp(src: &Path) -> Result<PathBuf> {
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let seq = SCAN_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!(
        "xingji-scan-{}-{seq}-{name}.tmp",
        std::process::id()
    ));
    if let Err(e) = std::fs::copy(src, &tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Io(e));
    }
    Ok(tmp)
}

fn is_history_path(rel: &str) -> bool {
    rel.starts_with("99-历史版本/") || rel.starts_with("99-历史版本\\")
}

/// 规范化路径；若路径（或尾部若干级）已不存在，则从最近存在的祖先规范化后拼回缺失尾部。
/// 用于 macOS `/tmp`→`/private/tmp`、`/var`→`/private/var` 的符号链接差异，以及已删除路径的归属判断。
pub(crate) fn canonicalize_lenient(path: &Path) -> Option<PathBuf> {
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path;
    loop {
        if let Ok(c) = cur.canonicalize() {
            let mut out = c;
            for part in tail.iter().rev() {
                out.push(part);
            }
            return Some(out);
        }
        let name = cur.file_name()?.to_os_string();
        tail.push(name);
        cur = cur.parent()?;
    }
}

fn normalize_rel(rel: &Path) -> Option<String> {
    if rel.as_os_str().is_empty() {
        return None;
    }
    // 只接受 root 内、不含 `..`/根组件的相对路径（notify 不会给出越界路径，防御性校验）。
    if !rel.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return None;
    }
    // 统一 `/` 分隔（Windows 下为 `\`）；DB 查询、SQL 拼接与前端均按 `/` 约定。
    Some(rel.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"))
}

/// 把绝对路径解析为 workspace root 内的相对路径；不在 root 内（或就是 root 自身）返回 None。
/// 优先按路径组件直接 strip；符号链接差异或父目录已删除时，用 `canonicalize_lenient` 兜底。
pub(crate) fn rel_under_root(root: &str, abs: &Path) -> Option<String> {
    let root_path = Path::new(root);
    if let Ok(rel) = abs.strip_prefix(root_path) {
        if let Some(rel) = normalize_rel(rel) {
            return Some(rel);
        }
    }
    let root_canon = canonicalize_lenient(root_path)?;
    let abs_canon = canonicalize_lenient(abs)?;
    normalize_rel(abs_canon.strip_prefix(&root_canon).ok()?)
}

/// 相对路径是否命中全量扫描的排除规则（任一组件为隐藏项，或命中配置的忽略规则）。
fn is_excluded_rel(rel: &str, rules: &[String]) -> bool {
    Path::new(rel).components().any(|c| match c {
        std::path::Component::Normal(name) => {
            let name = name.to_string_lossy();
            name.starts_with('.') || rules.iter().any(|r| matches_rule(&name, r))
        }
        _ => false,
    })
}

/// 绝对路径是否落在快照目录内（与全量扫描 walk_dir 的 skip_prefix 语义一致）。
fn is_in_snapshot_dir(abs: &Path, skip_prefix: Option<&Path>) -> bool {
    let Some(sp) = skip_prefix else {
        return false;
    };
    if abs.starts_with(sp) {
        return true;
    }
    canonicalize_lenient(abs)
        .map(|p| p.starts_with(sp))
        .unwrap_or(false)
}

/// 单文件扫描结果（用于累计 ScanResult 计数）。
struct ScannedFile {
    file_id: i64,
    content_changed: bool,
    added: bool,
    updated: bool,
    snapshotted: bool,
    /// 本轮自动落盘的历史版本实体文件相对路径（需加入 seen，不能被本轮 mark_missing 误标）。
    history_paths: Vec<String>,
}

/// 单文件原子入库：稳定副本哈希 → 同一事务内写 CAS 文件并
/// upsert physical_file + 建/复用逻辑文档 + 登记 snapshot_blob + 建 version + 更新 current_version_id → 提交。
/// 任一步失败整体回滚：physical_file.hash 不推进，下次扫描仍会识别为内容变化并补快照。
/// 自动快照开启时，仍需按 `99-历史版本/` 路径与 physical_file.generated_copy 标记（或其等价来源
/// SYSTEM_GENERATED）排除副本；
/// 文件名中的 `_v1`/`_V1.0` 不再作为跳过依据（用户正常命名仍自动版本化）。
#[allow(clippy::too_many_arguments)]
fn scan_one_file(
    conn: &Connection,
    ws_id: i64,
    task_id: i64,
    snapshot_dir: &str,
    rel: &str,
    stable_path: &Path,
    hash: &str,
    size: i64,
    mtime: Option<&str>,
) -> Result<ScannedFile> {
    let history = is_history_path(rel);

    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let (file_id, doc_id, old_hash, is_copy_db) = upsert_pf(&tx, ws_id, rel, hash, size, mtime)?;
    let content_changed = old_hash.as_deref() != Some(hash);
    let mut snapshotted = false;
    if !history && !is_copy_db {
        let pending: bool = tx.query_row(
            "SELECT snapshot_pending FROM physical_file WHERE id = ?1",
            [file_id],
            |r| r.get(0),
        )?;
        let auto_enabled = config::auto_snapshot_enabled(&tx)?;
        let doc_id = match doc_id {
            None if old_hash.is_none() || (auto_enabled && (content_changed || pending)) => {
                let title = Path::new(rel).file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| rel.to_owned());
                tx.execute("INSERT INTO document(task_id, title) VALUES (?1, ?2)", params![task_id, title])?;
                let id = tx.last_insert_rowid();
                tx.execute("UPDATE physical_file SET document_id = ?1 WHERE id = ?2", params![id, file_id])?;
                Some(id)
            }
            existing => existing,
        };
        if !auto_enabled && content_changed {
            tx.execute("UPDATE physical_file SET snapshot_pending = 1 WHERE id = ?1", [file_id])?;
        }
        if auto_enabled && (content_changed || pending) {
            // 手动保存的当前版本可能已包含停用期间的改动。
            let already_saved = if pending {
                tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM document d JOIN version v ON v.id = d.current_version_id
                     WHERE d.id = ?1 AND v.file_id = ?2 AND v.blob_hash = ?3)",
                    params![doc_id, file_id, hash],
                    |r| r.get::<_, bool>(0),
                )?
            } else {
                false
            };
            tx.execute("UPDATE physical_file SET snapshot_pending = 0 WHERE id = ?1", [file_id])?;
            if !already_saved {
                if !cas::blob_exists(&tx, hash)? {
                    let storage = cas::stage_blob_file(snapshot_dir, stable_path, hash)?;
                    cas::register_snapshot_blob(&tx, hash, size, &storage)?;
                }
                let doc = doc_id.ok_or_else(|| AppError::Internal("缺少逻辑文档".into()))?;
                let label = version::next_auto_label(&tx, doc)?;
                version::record_snapshot(&tx, doc, Some(file_id), hash, "scan", Some(&label))?;
                snapshotted = true;
            }
        }
    }
    tx.commit()?;

    // v0.5.7：保存（自动新版本）后，自动把该文件的旧版本落为「源目录/原文件名」历史文件夹里的
    // 实体文件（含此前未落盘的历史版本）；失败不影响扫描结果（下次进入版本中心/手动补齐会再试）。
    let mut history_paths: Vec<String> = Vec::new();
    if snapshotted {
        if let Ok(res) = super::version::ensure_history_for_file(conn, file_id) {
            history_paths = res.paths;
        }
    }

    Ok(ScannedFile {
        file_id,
        content_changed,
        added: old_hash.is_none(),
        updated: old_hash.is_some() && content_changed,
        snapshotted,
        history_paths,
    })
}

/// 完整目录树扫描（长任务核心，可单测）。progress 推送进度，cancelled 用于中断。
pub fn scan_workspace_sync(
    conn: &Connection,
    task_id: i64,
    progress: &mut dyn FnMut(Progress),
    cancelled: &dyn Fn() -> bool,
) -> Result<ScanResult> {
    let ws = workspace::primary_for_task(conn, task_id)?
        .ok_or_else(|| AppError::NotFound("任务未绑定工作目录".into()))?;
    let root = PathBuf::from(&ws.root_path);
    if !root.exists() {
        return Err(AppError::NotFound(format!("工作目录不存在：{}", ws.root_path)));
    }
    let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
    let skip_prefix = std::fs::canonicalize(&snapshot_dir).ok();
    let ignore_rules = config::get_ignore_rules(conn);

    let mut entries: Vec<(String, String)> = Vec::new();
    progress(Progress::new("scanning", 0, 0, "遍历目录树"));
    walk_dir(&root, &root, &mut entries, skip_prefix.as_deref(), &ignore_rules)?;

    let mut added: i64 = 0;
    let mut updated: i64 = 0;
    let mut snapshotted: i64 = 0;
    let mut seen: HashSet<String> = HashSet::new();

    let total = entries.len();
    for (i, (rel, abs)) in entries.iter().enumerate() {
        if cancelled() {
            return Err(AppError::Internal("任务已取消".into()));
        }
        progress(Progress::new(
            "hashing",
            i + 1,
            total,
            &format!("散列：{rel}"),
        ));
        let abs_path = Path::new(abs);
        let mtime = std::fs::metadata(abs_path)
            .ok()
            .and_then(|m| mtime_str(&m));
        // 先稳定读取到临时文件，再对临时文件哈希/写 CAS（防边写边算）。
        let stable_path = stable_copy_to_temp(abs_path)?;
        let outcome = (|| -> Result<ScannedFile> {
            let hash = cas::hash_file(&stable_path)?;
            let size = std::fs::metadata(&stable_path)?.len() as i64;
            scan_one_file(
                conn,
                ws.id,
                ws.task_id,
                &snapshot_dir,
                rel,
                &stable_path,
                &hash,
                size,
                mtime.as_deref(),
            )
        })();
        let _ = std::fs::remove_file(&stable_path);
        let outcome = outcome?;
        seen.insert(rel.clone());
        // 本轮保存新版本时自动落盘的历史副本不在遍历 entries 中，必须加入 seen 才不会被 mark_missing 误标。
        for hp in &outcome.history_paths {
            seen.insert(hp.clone());
        }
        if outcome.added {
            added += 1;
        }
        if outcome.updated {
            updated += 1;
        }
        if outcome.snapshotted {
            snapshotted += 1;
        }
    }

    if cancelled() {
        return Err(AppError::Internal("任务已取消".into()));
    }
    progress(Progress::new("snapshotting", total, total, "标记缺失文件"));
    let missing = mark_missing(conn, ws.id, &seen)?;
    conn.execute(
        "UPDATE workspace SET scanned_at = datetime('now') WHERE id = ?1",
        [ws.id],
    )?;
    crate::services::search::index_pending_files(conn, Some(ws.id))?;
    Ok(ScanResult {
        added,
        updated,
        missing,
        snapshotted,
    })
}

/// 逐文件增量补扫（V1.1 P1 #8）：只处理 `paths` 中列出的绝对路径，
/// **不遍历目录、不重新哈希未提及文件、也不把未提及文件判为缺失**。
///
/// 约定（watch 等调用方依赖）：
/// - 仅接受绝对路径；相对路径、root 外路径、无法解析为 root 内相对路径的路径 → 跳过（不计数）。
/// - 现存普通文件 → 复用稳定副本 → 哈希 → `scan_one_file` 原子入库（added/updated/snapshotted）。
///   隐藏项（任一组件以 `.` 开头）、命中 ignore 规则、快照目录内、符号链接等非普通文件 → 跳过。
/// - 磁盘上已不存在的路径 → 仅当 DB 存在 (ws_id, rel) 的 physical_file 且当前为 active 时
///   标记 missing 并重建该文件索引；无记录或已 missing → 忽略（不计数）。
///   已删除目录的路径不属于「已删除文件」：本函数不递归，调用方（watch）对目录/无法判定事件
///   回退 `scan_workspace_sync` 全量，以标出目录内未单独上报的文件。
/// - 目录路径 / root 自身 → 跳过（不计数）；调用方需按约定回退全量扫描。
/// - 只更新受影响文件的 FTS 索引与 workspace.scanned_at；未提及文件不读盘、不写库。
/// - 元数据读取出现 NotFound 之外的错误 → 返回 Err（不误标 missing）；cancelled → Err("任务已取消")。
pub fn scan_paths_sync(
    conn: &Connection,
    task_id: i64,
    paths: &[String],
    progress: &mut dyn FnMut(Progress),
    cancelled: &dyn Fn() -> bool,
) -> Result<ScanResult> {
    let ws = workspace::primary_for_task(conn, task_id)?
        .ok_or_else(|| AppError::NotFound("任务未绑定工作目录".into()))?;
    let root = PathBuf::from(&ws.root_path);
    if !root.exists() {
        return Err(AppError::NotFound(format!("工作目录不存在：{}", ws.root_path)));
    }
    let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
    let skip_prefix = std::fs::canonicalize(&snapshot_dir).ok();
    let ignore_rules = config::get_ignore_rules(conn);

    let total = paths.len();
    let mut added: i64 = 0;
    let mut updated: i64 = 0;
    let mut missing: i64 = 0;
    let mut snapshotted: i64 = 0;
    // 仅索引本次新增/内容变化/缺失的受影响文件（未变化文件不重建 FTS）。
    let mut changed_ids: Vec<i64> = Vec::new();
    let mut handled: HashSet<String> = HashSet::new();

    progress(Progress::new("scanning", 0, total, "增量补扫受影响文件"));
    for (i, raw) in paths.iter().enumerate() {
        if cancelled() {
            return Err(AppError::Internal("任务已取消".into()));
        }
        let abs = Path::new(raw.as_str());
        if !abs.is_absolute() {
            continue;
        }
        let Some(rel) = rel_under_root(&ws.root_path, abs) else {
            continue;
        };
        // 同一次调用内同一相对路径只处理一次。
        if !handled.insert(rel.clone()) {
            continue;
        }
        progress(Progress::new("hashing", i + 1, total, &format!("检查：{rel}")));
        let meta = match std::fs::symlink_metadata(abs) {
            Ok(m) => Some(m),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            // 无权限等非 NotFound 错误：无法判定是否真实删除，返回 Err 而非误标 missing。
            Err(e) => return Err(AppError::Io(e)),
        };
        let Some(meta) = meta else {
            // 不存在于磁盘的路径：只处理 DB 曾登记的 active 文件；无记录/已 missing → 忽略。
            let existing: Option<(i64, String)> = conn
                .query_row(
                    "SELECT id, state FROM physical_file WHERE workspace_id = ?1 AND relative_path = ?2",
                    params![ws.id, rel],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            if let Some((fid, state)) = existing {
                if state == "active" {
                    conn.execute(
                        "UPDATE physical_file SET state = 'missing' WHERE id = ?1",
                        [fid],
                    )?;
                    missing += 1;
                    changed_ids.push(fid);
                }
            }
            continue;
        };
        if !meta.file_type().is_file() {
            // 目录 / 符号链接 / 设备等：不在此处理（调用方对目录/无法判定事件回退全量）。
            continue;
        }
        if is_excluded_rel(&rel, &ignore_rules) || is_in_snapshot_dir(abs, skip_prefix.as_deref()) {
            continue;
        }
        let mtime = mtime_str(&meta);
        // 先稳定读取到临时文件，再对临时文件哈希/写 CAS（与全量扫描一致，防边写边算）。
        let stable_path = stable_copy_to_temp(abs)?;
        let outcome = (|| -> Result<ScannedFile> {
            let hash = cas::hash_file(&stable_path)?;
            let size = std::fs::metadata(&stable_path)?.len() as i64;
            scan_one_file(
                conn,
                ws.id,
                ws.task_id,
                &snapshot_dir,
                &rel,
                &stable_path,
                &hash,
                size,
                mtime.as_deref(),
            )
        })();
        let _ = std::fs::remove_file(&stable_path);
        let outcome = outcome?;
        if outcome.content_changed || outcome.snapshotted {
            changed_ids.push(outcome.file_id);
        }
        if outcome.added {
            added += 1;
        }
        if outcome.updated {
            updated += 1;
        }
        if outcome.snapshotted {
            snapshotted += 1;
        }
    }

    if cancelled() {
        return Err(AppError::Internal("任务已取消".into()));
    }
    progress(Progress::new("snapshotting", total, total, "更新索引与扫描时间"));
    conn.execute(
        "UPDATE workspace SET scanned_at = datetime('now') WHERE id = ?1",
        [ws.id],
    )?;
    changed_ids.sort_unstable();
    changed_ids.dedup();
    for fid in changed_ids {
        let _ = crate::services::search::index_file(conn, fid);
    }
    Ok(ScanResult {
        added,
        updated,
        missing,
        snapshotted,
    })
}

/// 登记手动生成的版本副本：generated_copy=1、source=SYSTEM_GENERATED、document_id=NULL
/// （scan 据此跳过自动版本化；不再依赖文件名猜测）。
pub(crate) fn register_generated_copy(conn: &Connection, ws_id: i64, rel: &str, abs: &Path) -> Result<i64> {
    let hash = cas::hash_file(abs)?;
    let meta = std::fs::metadata(abs)?;
    let size = meta.len() as i64;
    let mtime = mtime_str(&meta);
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM physical_file WHERE workspace_id=?1 AND relative_path=?2",
            params![ws_id, rel],
            |r| r.get(0),
        )
        .optional()?;
    let file_id = match existing {
        Some(id) => {
            conn.execute(
                "UPDATE physical_file SET hash=?1, size=?2, mtime=?3, state='active', generated_copy=1, source='SYSTEM_GENERATED', document_id=NULL WHERE id=?4",
                params![hash, size, mtime, id],
            )?;
            id
        }
        None => {
            conn.execute(
                "INSERT INTO physical_file(workspace_id, relative_path, hash, size, mtime, state, generated_copy, source, document_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 'active', 1, 'SYSTEM_GENERATED', NULL)",
                params![ws_id, rel, hash, size, mtime],
            )?;
            conn.last_insert_rowid()
        }
    };
    Ok(file_id)
}

/// 返回 (file_id, document_id, old_hash, generated_copy)。
fn upsert_pf(
    conn: &Connection,
    ws_id: i64,
    rel: &str,
    hash: &str,
    size: i64,
    mtime: Option<&str>,
) -> Result<(i64, Option<i64>, Option<String>, bool)> {
    let existing = conn
        .query_row(
            "SELECT id, document_id, hash, (generated_copy != 0 OR source = 'SYSTEM_GENERATED') \
             FROM physical_file WHERE workspace_id = ?1 AND relative_path = ?2",
            (ws_id, rel),
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?;
    match existing {
        Some((id, doc_id, old_hash, generated)) => {
            conn.execute(
                "UPDATE physical_file SET hash = ?1, size = ?2, mtime = ?3, state = 'active' WHERE id = ?4",
                params![hash, size, mtime, id],
            )?;
            Ok((id, doc_id, old_hash, generated != 0))
        }
        None => {
            conn.execute(
                "INSERT INTO physical_file(document_id, workspace_id, relative_path, hash, size, mtime, state, generated_copy, source) \
                 VALUES (NULL, ?1, ?2, ?3, ?4, ?5, 'active', 0, 'USER_CREATED')",
                params![ws_id, rel, hash, size, mtime],
            )?;
            let id = conn.last_insert_rowid();
            Ok((id, None, None, false))
        }
    }
}

fn mark_missing(conn: &Connection, ws_id: i64, seen: &HashSet<String>) -> Result<i64> {
    let mut stmt =
        conn.prepare("SELECT relative_path FROM physical_file WHERE workspace_id = ?1 AND state = 'active'")?;
    let rows = stmt.query_map([ws_id], |r| r.get::<_, String>(0))?;
    let mut n = 0;
    for row in rows {
        let rel = row?;
        if !seen.contains(&rel) {
            conn.execute(
                "UPDATE physical_file SET state = 'missing' WHERE workspace_id = ?1 AND relative_path = ?2",
                (ws_id, rel),
            )?;
            n += 1;
        }
    }
    Ok(n)
}

pub fn list_files(
    conn: &Connection,
    task_id: i64,
    folder: Option<&str>,
    query: Option<&str>,
    include_missing: bool,
) -> Result<Vec<PhysicalFile>> {
    list_files_paged(conn, task_id, folder, query, include_missing, None, None)
}

/// 分页变体（limit/offset 可选；None 不限）。大结果集分页降低延迟。
pub fn list_files_paged(
    conn: &Connection,
    task_id: i64,
    folder: Option<&str>,
    query: Option<&str>,
    include_missing: bool,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<PhysicalFile>> {
    let ws = workspace::primary_for_task(conn, task_id)?
        .ok_or_else(|| AppError::NotFound("任务未绑定工作目录".into()))?;
    let mut sql = format!("{PF_SELECT} WHERE pf.workspace_id = ?1");
    let mut refs: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(ws.id)];
    if !include_missing {
        sql.push_str(" AND pf.state = 'active'");
    }
    if let Some(f) = folder {
        let f = f.trim();
        let f = f.trim_end_matches('/');
        if !f.is_empty() {
            // v0.5.3：按「完整目录路径 + /」前缀过滤，支持嵌套目录；
            // 用 substr 而非 LIKE，避免 `2027` 误匹配 `2027年/…` 以及 `%`/`_` 通配符问题。
            // folder 视图包含该目录子孙文件（如 `custom` 包含 `custom/sub/x`）。
            sql.push_str(" AND substr(pf.relative_path, 1, length(?) + 1) = ? || '/'");
            refs.push(Box::new(f.to_string()));
            refs.push(Box::new(f.to_string()));
        }
    }
    if let Some(q) = query {
        let q = q.trim();
        if !q.is_empty() {
            sql.push_str(" AND pf.relative_path LIKE ?");
            refs.push(Box::new(format!("%{q}%")));
        }
    }
    sql.push_str(" ORDER BY pf.relative_path ASC");
    if let Some(l) = limit {
        sql.push_str(&format!(" LIMIT {l}"));
        if let Some(o) = offset {
            sql.push_str(&format!(" OFFSET {o}"));
        }
    }
    let refs: Vec<&dyn rusqlite::ToSql> =
        refs.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), pf_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

// ===== 逻辑文档分组 =====

pub fn list_documents(conn: &Connection, task_id: i64) -> Result<Vec<Document>> {
    let mut stmt = conn.prepare(&format!("{DOC_SELECT} WHERE d.task_id = ?1 ORDER BY d.id ASC"))?;
    let rows = stmt.query_map([task_id], doc_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn group_files(
    conn: &Connection,
    file_ids: &[i64],
    document_id: Option<i64>,
    title: Option<&str>,
) -> Result<Document> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let document = group_files_inner(&tx, file_ids, document_id, title)?;
    tx.commit()?;
    Ok(document)
}

fn group_files_inner(
    conn: &Connection,
    file_ids: &[i64],
    document_id: Option<i64>,
    title: Option<&str>,
) -> Result<Document> {
    if file_ids.is_empty() {
        return Err(AppError::InvalidArg("fileIds 不能为空".into()));
    }
    let first = physical_file_by_id(conn, file_ids[0])?;
    let ws_id = first.workspace_id;
    let task_id: i64 = conn.query_row(
        "SELECT task_id FROM workspace WHERE id = ?1",
        [ws_id],
        |r| r.get(0),
    )?;
    // 校验所有文件同属一个 workspace
    for &fid in &file_ids[1..] {
        let f = physical_file_by_id(conn, fid)?;
        if f.workspace_id != ws_id {
            return Err(AppError::Validation("跨工作目录的文件不可归入同一文档".into()));
        }
    }
    let doc_id = match document_id {
        Some(did) => {
            let doc = document_by_id(conn, did)?;
            if doc.task_id.is_some() && doc.task_id != Some(task_id) {
                return Err(AppError::Validation("文档与文件不属于同一任务".into()));
            }
            did
        }
        None => {
            let t = title
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| stem_of(&first.relative_path));
            conn.execute(
                "INSERT INTO document(task_id, title) VALUES (?1, ?2)",
                params![task_id, t],
            )?;
            conn.last_insert_rowid()
        }
    };
    for &fid in file_ids {
        conn.execute(
            "UPDATE physical_file SET document_id = ?1 WHERE id = ?2",
            params![doc_id, fid],
        )?;
    }
    write_activity(conn, task_id, "归组", &format!("{} 个文件归入文档 {}", file_ids.len(), doc_id))?;
    document_by_id(conn, doc_id)
}

pub fn apply_group_suggestion(conn: &Connection, file_ids: &[i64], title: &str) -> Result<GroupChange> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let mut files = Vec::new();
    for &file_id in file_ids {
        let file = physical_file_by_id(&tx, file_id)?;
        if file.state != FileState::Active {
            return Err(AppError::Conflict("候选文件已不可用，请刷新归组建议".into()));
        }
        files.push(GroupMembership { file_id, previous_document_id: file.document_id });
    }
    let document = group_files_inner(&tx, file_ids, None, Some(title))?;
    tx.commit()?;
    Ok(GroupChange { document_id: document.id, files })
}

pub fn undo_group_suggestion(conn: &Connection, change: &GroupChange) -> Result<()> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let document = document_by_id(&tx, change.document_id)?;
    for item in &change.files {
        let file = physical_file_by_id(&tx, item.file_id)?;
        if file.document_id != Some(change.document_id) {
            return Err(AppError::Conflict("文件归属已变化，无法撤销此次归组".into()));
        }
        if let Some(previous_id) = item.previous_document_id {
            let previous = document_by_id(&tx, previous_id)?;
            if previous.task_id != document.task_id || previous_id == change.document_id {
                return Err(AppError::Conflict("原逻辑文档已变化，无法撤销此次归组".into()));
            }
        }
        tx.execute(
            "UPDATE physical_file SET document_id = ?1 WHERE id = ?2",
            params![item.previous_document_id, item.file_id],
        )?;
    }
    tx.execute(
        "DELETE FROM document WHERE id = ?1
         AND NOT EXISTS (SELECT 1 FROM physical_file WHERE document_id = ?1)
         AND NOT EXISTS (SELECT 1 FROM version WHERE document_id = ?1)",
        [change.document_id],
    )?;
    if let Some(task_id) = document.task_id {
        write_activity(&tx, task_id, "撤销归组", &format!("恢复 {} 个文件的原归属", change.files.len()))?;
    }
    tx.commit()?;
    Ok(())
}

pub fn ungroup_file(conn: &Connection, file_id: i64) -> Result<PhysicalFile> {
    physical_file_by_id(conn, file_id)?;
    conn.execute(
        "UPDATE physical_file SET document_id = NULL, snapshot_pending = 0 WHERE id = ?1",
        [file_id],
    )?;
    physical_file_by_id(conn, file_id)
}

pub fn merge_documents(conn: &Connection, source_id: i64, target_id: i64) -> Result<Document> {
    if source_id == target_id {
        return Err(AppError::InvalidArg("源文档与目标文档相同".into()));
    }
    let source = document_by_id(conn, source_id)?;
    let target = document_by_id(conn, target_id)?;
    if source.task_id != target.task_id {
        return Err(AppError::Validation("只能合并同一任务下的文档".into()));
    }
    conn.execute(
        "UPDATE physical_file SET document_id = ?1 WHERE document_id = ?2",
        params![target_id, source_id],
    )?;
    conn.execute(
        "UPDATE version SET document_id = ?1 WHERE document_id = ?2",
        params![target_id, source_id],
    )?;
    if let Some(tid) = target.task_id {
        write_activity(conn, tid, "合并文档", &format!("{source_id} → {target_id}"))?;
    }
    conn.execute("DELETE FROM document WHERE id = ?1", [source_id])?;
    document_by_id(conn, target_id)
}

pub fn split_document(
    conn: &Connection,
    document_id: i64,
    file_ids: &[i64],
    title: &str,
) -> Result<Document> {
    if file_ids.is_empty() {
        return Err(AppError::InvalidArg("fileIds 不能为空".into()));
    }
    if title.trim().is_empty() {
        return Err(AppError::Validation("新文档标题不能为空".into()));
    }
    let source = document_by_id(conn, document_id)?;
    conn.execute(
        "INSERT INTO document(task_id, title) VALUES (?1, ?2)",
        params![source.task_id, title.trim()],
    )?;
    let new_id = conn.last_insert_rowid();
    for &fid in file_ids {
        conn.execute(
            "UPDATE physical_file SET document_id = ?1 WHERE id = ?2 AND document_id = ?3",
            params![new_id, fid, document_id],
        )?;
        conn.execute(
            "UPDATE version SET document_id = ?1 WHERE document_id = ?2 AND file_id = ?3",
            params![new_id, document_id, fid],
        )?;
    }
    if let Some(tid) = source.task_id {
        write_activity(conn, tid, "拆分文档", &format!("从 {document_id} 拆出 {new_id}"))?;
    }
    document_by_id(conn, new_id)
}

/// 按名称相似度给出候选归组（不自动合并）。
pub fn suggest_groups(conn: &Connection, task_id: i64) -> Result<Vec<GroupSuggestion>> {
    let ws = match workspace::primary_for_task(conn, task_id)? {
        Some(w) => w,
        None => return Ok(Vec::new()),
    };
    let mut stmt = conn.prepare(
        "SELECT pf.id, pf.relative_path FROM physical_file pf
         WHERE pf.workspace_id = ?1 AND pf.state = 'active' AND pf.generated_copy = 0
           AND pf.source <> 'SYSTEM_GENERATED'
           AND (pf.document_id IS NULL OR NOT EXISTS (
               SELECT 1 FROM physical_file other
               WHERE other.document_id = pf.document_id AND other.state = 'active' AND other.id <> pf.id
           ))
         ORDER BY pf.relative_path, pf.id",
    )?;
    let rows = stmt.query_map([ws.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut by_key: HashMap<String, Vec<i64>> = HashMap::new();
    let mut names: HashMap<String, String> = HashMap::new();
    for row in rows {
        let (id, rel) = row?;
        if is_history_path(&rel) {
            continue;
        }
        let key = group_key(&rel);
        if key.is_empty() {
            continue;
        }
        by_key.entry(key.clone()).or_default().push(id);
        names.entry(key).or_insert(stem_of(&rel));
    }
    let mut out = Vec::new();
    for (key, ids) in by_key {
        if ids.len() >= 2 {
            out.push(GroupSuggestion {
                file_ids: ids,
                reason: "名称相似".to_string(),
                title: names.get(&key).cloned().unwrap_or_default(),
            });
        }
    }
    out.sort_by(|a, b| a.title.cmp(&b.title));
    Ok(out)
}

/// 归一化名称作分组键（去扩展名、去尾部数字/分隔符、小写）。
fn group_key(rel: &str) -> String {
    let ext = Path::new(rel).extension().unwrap_or_default().to_string_lossy().to_lowercase();
    let mut stem = stem_of(rel).to_lowercase();
    loop {
        let trimmed = stem.trim_end_matches(|c: char| c.is_whitespace() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.' | '）' | ')'));
        let stage_names = ["领导意见", "征求意见稿", "修改版", "最终版", "修订稿", "定稿", "初稿", "汇报稿"];
        let stage_base = stage_names.iter().find_map(|suffix| trimmed.strip_suffix(suffix));
        let numbered_base = trimmed.strip_suffix('v').filter(|base| {
            trimmed.len() < stem.len() && base.ends_with(['_', '-', ' '])
        });
        let Some(stem_base) = stage_base.or(numbered_base) else { break };
        let stem_base = stem_base.trim_end_matches(['_', '-', ' ', '(', '（']);
        if stem_base == stem {
            break;
        }
        stem = stem_base.to_string();
    }
    if stem.is_empty() { String::new() } else { format!("{stem}.{ext}") }
}

fn stem_of(rel: &str) -> String {
    let name = Path::new(rel)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel.to_string());
    match name.rfind('.') {
        Some(i) if i > 0 => name[..i].to_string(),
        _ => name,
    }
}

fn write_activity(conn: &Connection, task_id: i64, action: &str, summary: &str) -> Result<()> {
    crate::services::activity::log_event(conn, task_id, action, summary)
}

// ===== v0.5.3：自定义文件夹（目录树列举 / 新建 / 移动 / 新建文件到任意已存在目录） =====

const TEMPLATE_FOLDERS: [&str; 4] = ["01-任务要求", "02-参考资料", "03-过程材料", "04-正式成果"];
const HISTORY_DIR: &str = "99-历史版本";

fn template_rank(name: &str) -> Option<usize> {
    TEMPLATE_FOLDERS.iter().position(|t| *t == name)
}

/// 目录排序：逐级比较；01~04 模板目录自然在前，其余按名称字典序；父目录在子目录前。
fn cmp_folder_path(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let ac: Vec<&str> = a.split('/').collect();
    let bc: Vec<&str> = b.split('/').collect();
    for (x, y) in ac.iter().zip(bc.iter()) {
        let ord = match (template_rank(x), template_rank(y)) {
            (Some(rx), Some(ry)) => rx.cmp(&ry),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => x.cmp(y),
        };
        if ord != Ordering::Equal {
            return ord;
        }
    }
    ac.len().cmp(&bc.len())
}

/// 单个文件夹名/路径段的字面校验（不含穿越判断，由调用方先拆分）。
fn check_folder_segment(seg: &str) -> Result<()> {
    if seg.trim() != seg {
        return Err(AppError::InvalidArg("文件夹名称不能以空格开头或结尾".into()));
    }
    if seg.ends_with('.') {
        return Err(AppError::InvalidArg("文件夹名称不能以点结尾".into()));
    }
    if seg
        .chars()
        .any(|c| c.is_control() || matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err(AppError::InvalidArg(format!("文件夹名称含非法字符：{seg}")));
    }
    Ok(())
}

/// 校验用户输入的相对文件夹路径（`/` 分隔，相对 workspace root）。
/// 空串 → Ok(None)。拒绝绝对路径、反斜杠、`.`/`..`、隐藏目录、`99-历史版本`、空段与非法字符。
fn validate_rel_folder(input: &str) -> Result<Option<String>> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') || trimmed.starts_with('~') {
        return Err(AppError::InvalidArg("文件夹路径不得为绝对路径".into()));
    }
    if trimmed.contains('\\') {
        return Err(AppError::InvalidArg("文件夹路径须使用 / 分隔，不得含反斜杠".into()));
    }
    let trimmed = trimmed.trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::InvalidArg("文件夹路径非法".into()));
    }
    let mut parts: Vec<String> = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() {
            return Err(AppError::InvalidArg("文件夹路径含空目录名".into()));
        }
        if seg == "." || seg == ".." {
            return Err(AppError::InvalidArg("文件夹路径不得含 . 或 ..".into()));
        }
        if seg.starts_with('.') {
            return Err(AppError::InvalidArg("不能使用隐藏文件夹（以 . 开头）".into()));
        }
        if seg == HISTORY_DIR {
            return Err(AppError::InvalidArg("不能在 99-历史版本 中操作文件夹".into()));
        }
        check_folder_segment(seg)?;
        parts.push(seg.to_string());
    }
    Ok(Some(parts.join("/")))
}

/// 新建文件夹时的名称校验：trim、非空、不得 `.`/`..`/尾随点或空格、不得含路径分隔符与 OS 非法字符，
/// 不得为隐藏目录或 `99-历史版本`。
fn validate_folder_name(name: &str) -> Result<String> {
    if name.trim_end() != name {
        return Err(AppError::InvalidArg("文件夹名称不能以空格结尾".into()));
    }
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArg("文件夹名称不能为空".into()));
    }
    if trimmed == "." || trimmed == ".." {
        return Err(AppError::InvalidArg("文件夹名称不能为 . 或 ..".into()));
    }
    if trimmed.starts_with('.') {
        return Err(AppError::InvalidArg("文件夹名称不能以 . 开头（隐藏目录）".into()));
    }
    if trimmed == HISTORY_DIR {
        return Err(AppError::InvalidArg("不能在 99-历史版本 中创建文件夹".into()));
    }
    check_folder_segment(trimmed)?;
    Ok(trimmed.to_string())
}

/// 把 `rel` 解析为 root 内已存在的目录（canonical 路径）。
/// `allow_template_create` 仅对 01~04 模板目录保留 S5 的自动创建兼容行为；
/// 自定义目录必须已存在。拒绝穿越 / 越界（含符号链接逃逸）/ 99-历史版本。
fn resolve_existing_folder(
    root: &str,
    root_canon: &Path,
    rel: &str,
    allow_template_create: bool,
) -> Result<PathBuf> {
    let abs = abs_for_rel(root, rel);
    if !abs.exists() {
        if allow_template_create && TEMPLATE_FOLDERS.contains(&rel) {
            std::fs::create_dir_all(&abs)?;
        } else {
            return Err(AppError::InvalidArg(format!("目标文件夹不存在：{rel}")));
        }
    }
    if !abs.is_dir() {
        return Err(AppError::InvalidArg(format!("目标路径不是文件夹：{rel}")));
    }
    let canon = std::fs::canonicalize(&abs)
        .map_err(|_| AppError::InvalidArg(format!("目标文件夹无法访问：{rel}")))?;
    if !canon.starts_with(root_canon) {
        return Err(AppError::InvalidArg("目标文件夹越出工作目录范围".into()));
    }
    Ok(canon)
}

fn collect_folders(
    root: &Path,
    dir: &Path,
    out: &mut Vec<(String, i64)>,
    skip_prefix: Option<&Path>,
    depth: i64,
) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // 跳过隐藏目录与 99-历史版本；快照目录同样不进入目录树
        if name.starts_with('.') || name == HISTORY_DIR {
            continue;
        }
        let path = entry.path();
        if is_in_snapshot_dir(&path, skip_prefix) {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // file_type 不跟随符号链接：仅真实目录入树（与扫描 walk_dir 一致）
        if ft.is_dir() {
            entries.push((name, path));
        }
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, path) in entries {
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/");
        out.push((rel, depth));
        collect_folders(root, &path, out, skip_prefix, depth + 1);
    }
}

/// v0.5.3：列出任务工作目录的真实文件夹（递归；含空目录；跳过隐藏项 / 99-历史版本 / 快照目录）。
/// - `path` 统一 `/`；`depth` 根下第一层为 0；
/// - `count` 为该目录（含子孙）在文件表中的文件数（含 missing 记录，与 includeMissing=true 一致）；
/// - 排序稳定：01~04 模板目录自然在前，其余按名；父目录先于子目录。
pub fn list_folders(conn: &Connection, task_id: i64) -> Result<Vec<FolderInfo>> {
    let Some(ws) = workspace::primary_for_task(conn, task_id)? else {
        return Ok(Vec::new());
    };
    let root = PathBuf::from(&ws.root_path);
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let snapshot_dir = config::get(conn, config::KEY_SNAPSHOT_DIR)?.unwrap_or_default();
    let skip_prefix = std::fs::canonicalize(&snapshot_dir).ok();
    let mut found: Vec<(String, i64)> = Vec::new();
    collect_folders(&root, &root, &mut found, skip_prefix.as_deref(), 0);

    // 文件计数直接取 physical_file（includeMissing=true 语义）：含缺失记录，与文件表一致。
    let mut rels: Vec<String> = Vec::new();
    let mut stmt = conn.prepare("SELECT relative_path FROM physical_file WHERE workspace_id = ?1")?;
    let rows = stmt.query_map([ws.id], |r| r.get::<_, String>(0))?;
    for row in rows {
        rels.push(row?.replace('\\', "/"));
    }
    let mut out: Vec<FolderInfo> = found
        .into_iter()
        .map(|(path, depth)| {
            let prefix = format!("{path}/");
            let count = rels.iter().filter(|r| r.starts_with(&prefix)).count() as i64;
            let name = path.rsplit('/').next().unwrap_or(path.as_str()).to_string();
            FolderInfo { path, name, depth, count }
        })
        .collect();
    out.sort_by(|a, b| cmp_folder_path(&a.path, &b.path));
    Ok(out)
}

/// v0.5.3：在工作目录内新建文件夹（parent=None → 根下；否则必须为 root 内已存在文件夹）。
/// 校验 parent 安全（防穿越/绝对路径/99-历史版本/隐藏目录）；name 校验；已存在 → CONFLICT。
pub fn create_folder(
    conn: &Connection,
    task_id: i64,
    parent: Option<&str>,
    name: &str,
) -> Result<FolderInfo> {
    let ws = workspace::primary_for_task(conn, task_id)?
        .ok_or_else(|| AppError::NotFound("任务未绑定工作目录".into()))?;
    let root = PathBuf::from(&ws.root_path);
    if !root.is_dir() {
        return Err(AppError::NotFound(format!("工作目录不存在：{}", ws.root_path)));
    }
    let clean_name = validate_folder_name(name)?;
    let parent_rel = match parent {
        Some(p) => validate_rel_folder(p)?,
        None => None,
    };
    let root_canon = std::fs::canonicalize(&root)
        .map_err(|_| AppError::NotFound(format!("工作目录不存在：{}", ws.root_path)))?;
    let parent_canon = match &parent_rel {
        None => root_canon.clone(),
        Some(p) => resolve_existing_folder(&ws.root_path, &root_canon, p, false)
            .map_err(|e| AppError::InvalidArg(format!("父文件夹不可用：{e}")))?,
    };
    let rel = match &parent_rel {
        Some(p) => format!("{p}/{clean_name}"),
        None => clean_name.clone(),
    };
    let dst = parent_canon.join(&clean_name);
    if dst.exists() {
        return Err(AppError::Conflict(format!("文件夹已存在：{rel}")));
    }
    match std::fs::create_dir(&dst) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(AppError::Conflict(format!("文件夹已存在：{rel}")));
        }
        Err(e) => return Err(AppError::Io(e)),
    }
    let depth = parent_rel.as_ref().map(|p| p.split('/').count() as i64).unwrap_or(0);
    Ok(FolderInfo { path: rel, name: clean_name, depth, count: 0 })
}

/// S5：工作目录内物理移动文件到任意已存在目录（含自定义 / 嵌套；01~04 模板目录缺省自动创建兼容）。
/// 校验 targetFolder 安全（防穿越/绝对路径/99-历史版本/越界）；目标同名 → 编号后缀；同目录幂等。
pub fn move_file(conn: &Connection, file_id: i64, target_folder: &str) -> Result<PhysicalFile> {
    let pf = physical_file_by_id(conn, file_id)?;
    let (root, task_id): (String, i64) = conn.query_row(
        "SELECT root_path, task_id FROM workspace WHERE id=?1",
        [pf.workspace_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let tf = validate_rel_folder(target_folder)?
        .ok_or_else(|| AppError::InvalidArg("targetFolder 不能为空".into()))?;
    let cur_parent = pf.relative_path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
    if cur_parent == tf {
        // 已在该目录：幂等返回（不校验磁盘，避免无意义失败）
        return Ok(pf);
    }
    let filename = Path::new(&pf.relative_path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| pf.name.clone());
    let root_canon = std::fs::canonicalize(&root)
        .map_err(|_| AppError::NotFound(format!("工作目录不存在：{root}")))?;
    resolve_existing_folder(&root, &root_canon, &tf, true)?;
    let src = file_abs_path(conn, file_id)?;
    if !src.exists() {
        return Err(AppError::NotFound("源文件已不存在，无法移动".into()));
    }
    let mut dst_rel = format!("{tf}/{filename}");
    let mut dst = abs_for_rel(&root, &dst_rel);
    if dst.exists() || rel_taken(conn, pf.workspace_id, &dst_rel, file_id)? {
        let stem = Path::new(&filename)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| filename.clone());
        let ext = Path::new(&filename)
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_default();
        let mut k = 2;
        loop {
            dst_rel = format!("{tf}/{stem}-{k}{ext}");
            dst = abs_for_rel(&root, &dst_rel);
            if !dst.exists() && !rel_taken(conn, pf.workspace_id, &dst_rel, file_id)? {
                break;
            }
            k += 1;
        }
    }
    std::fs::rename(&src, &dst)?;
    let mtime = std::fs::metadata(&dst).ok().and_then(|m| mtime_str(&m));
    conn.execute(
        "UPDATE physical_file SET relative_path=?1, mtime=?2 WHERE id=?3",
        params![dst_rel, mtime, file_id],
    )?;
    let _ = crate::services::search::index_file(conn, file_id);
    let _ = write_activity(conn, task_id, "移动文件", &dst_rel);
    physical_file_by_id(conn, file_id)
}

/// 目标相对路径是否已被其他文件记录占用（含 missing 记录，避免 rename 覆盖后 DB 冲突）。
fn rel_taken(conn: &Connection, workspace_id: i64, rel: &str, exclude_file_id: i64) -> Result<bool> {
    let taken: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM physical_file WHERE workspace_id=?1 AND relative_path=?2 AND id<>?3)",
        params![workspace_id, rel, exclude_file_id],
        |r| r.get(0),
    )?;
    Ok(taken)
}

/// S5：删除文件记录 + 其版本(file_id 匹配) + 孤儿 blob 清理；文档因此无 active 文件则移除文档。
/// delete_local=true 时磁盘文件移入回收站。返回 {deleted, freedBlobs, fileDeleted}。
pub fn delete_file(conn: &Connection, file_id: i64, delete_local: bool) -> Result<DeleteFileResult> {
    let pf = physical_file_by_id(conn, file_id)?;
    let abs = file_abs_path(conn, file_id)?;
    let doc_id = pf.document_id;
    let ver_ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM version WHERE file_id=?1")?;
        let rows = stmt.query_map([file_id], |r| r.get(0))?;
        let mut v = Vec::new();
        for r in rows { v.push(r?); }
        v
    };
    let tx = conn.unchecked_transaction()?;
    crate::services::task::exec_in(conn, "DELETE FROM result WHERE version_id IN", &ver_ids)?;
    conn.execute("DELETE FROM ai_citation WHERE file_id=?1", [file_id])?;
    crate::services::task::exec_in(conn, "DELETE FROM ai_citation WHERE version_id IN", &ver_ids)?;
    crate::services::task::exec_in(conn, "UPDATE version SET restored_from=NULL WHERE id IN", &ver_ids)?;
    conn.execute("DELETE FROM version WHERE file_id=?1", [file_id])?;
    conn.execute("DELETE FROM physical_file WHERE id=?1", [file_id])?;
    // 文档无 active 文件 → 清理文档及其残余版本
    if let Some(d) = doc_id {
        let remaining: i64 = conn.query_row("SELECT COUNT(*) FROM physical_file WHERE document_id=?1 AND state='active'", [d], |r| r.get(0))?;
        if remaining == 0 {
            conn.execute("UPDATE version SET restored_from=NULL WHERE document_id=?1", [d])?;
            conn.execute("DELETE FROM version WHERE document_id=?1", [d])?;
            conn.execute("DELETE FROM document WHERE id=?1", [d])?;
        }
    }
    let _ = crate::services::search::remove(conn, "file", file_id);
    let freed = crate::services::task::cleanup_orphan_blobs(conn)?;
    tx.commit()?;
    let file_deleted = if delete_local { trash_file(&abs) } else { false };
    Ok(DeleteFileResult { deleted: true, freed_blobs: freed, file_deleted })
}

/// 单文件移入回收站（优先 trash），失败回退永久删除。返回是否已删除。
fn trash_file(abs: &Path) -> bool {
    if trash::delete(abs).is_ok() {
        return true;
    }
    std::fs::remove_file(abs).is_ok()
}

/// S5：新建文件。可建在任务主工作目录的任意已存在目录（自定义/嵌套）或根（folder 缺省/空）。
/// 模板目录（01~04）缺省不存在时保留自动创建兼容；自定义目录必须已存在且不得越界/穿越/落在 99-历史版本。
/// 文件名清洗，同名 CONFLICT；按扩展名生成内容；创建后复用扫描自动版本逻辑入库 + 生成初始版本。
pub fn create_file(
    conn: &Connection,
    task_id: i64,
    folder: Option<&str>,
    name: &str,
    content: Option<&str>,
) -> Result<PhysicalFile> {
    let ws = workspace::primary_for_task(conn, task_id)?
        .ok_or_else(|| AppError::NotFound("任务未绑定工作目录".into()))?;
    let root = PathBuf::from(&ws.root_path);
    if !root.exists() {
        return Err(AppError::NotFound(format!("工作目录不存在：{}", ws.root_path)));
    }
    let folder_clean = validate_rel_folder(folder.unwrap_or(""))?.unwrap_or_default();
    let root_canon = std::fs::canonicalize(&root)
        .map_err(|_| AppError::NotFound(format!("工作目录不存在：{}", ws.root_path)))?;
    if !folder_clean.is_empty() {
        resolve_existing_folder(&ws.root_path, &root_canon, &folder_clean, true)?;
    }
    let clean_name = sanitize_filename(name)?;
    let rel = if folder_clean.is_empty() { clean_name.clone() } else { format!("{folder_clean}/{clean_name}") };
    let abs = abs_for_rel(&ws.root_path, &rel);
    if abs.exists() {
        return Err(AppError::Conflict(format!("同名文件已存在：{rel}")));
    }
    let dup: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM physical_file WHERE workspace_id=?1 AND relative_path=?2)",
        params![ws.id, rel],
        |r| r.get(0),
    )?;
    if dup {
        return Err(AppError::Conflict(format!("同名文件已存在：{rel}")));
    }
    write_new_file_content(&abs, content)?;

    // 复用扫描自动版本逻辑：入库 + 单文件文档 + 初始快照
    let mut progress = |_: Progress| {};
    scan_workspace_sync(conn, task_id, &mut progress, &|| false)?;
    let sql = format!("{PF_SELECT} WHERE pf.workspace_id = ?1 AND pf.relative_path = ?2");
    conn.query_row(&sql, params![ws.id, rel], pf_from_row)
        .map_err(|e| super::map_query_error(e, "新建文件"))
}

/// 文件名清洗：拒绝路径分隔符/穿越；去除 OS 非法字符与控制字符；空名拒绝。
pub(crate) fn sanitize_filename(name: &str) -> Result<String> {
    let trimmed = name.trim();
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err(AppError::InvalidArg("文件名不得含路径分隔符或穿越（..）".into()));
    }
    let cleaned: String = trimmed
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        return Err(AppError::InvalidArg("文件名非法或为空".into()));
    }
    Ok(cleaned)
}

fn write_new_file_content(abs: &Path, content: Option<&str>) -> Result<()> {
    let ext = abs.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "docx" => write_docx_template(abs, content.unwrap_or("")),
        "xlsx" => write_xlsx_template(abs, content.unwrap_or("")),
        "md" | "txt" | "text" | "log" | "csv" | "json" => {
            std::fs::write(abs, content.unwrap_or("")).map_err(AppError::Io)
        }
        _ => std::fs::write(abs, "").map_err(AppError::Io),
    }
}

fn zip_write(abs: &Path, entries: &[(&str, String)]) -> Result<()> {
    use std::io::Write;
    let file = std::fs::File::create(abs).map_err(AppError::Io)?;
    let mut zip = zip::ZipWriter::new(file);
    let opts: zip::write::FileOptions<()> =
        zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, body) in entries {
        zip.start_file(*name, opts).map_err(|e| AppError::Internal(format!("OOXML 写入失败：{e}")))?;
        zip.write_all(body.as_bytes()).map_err(AppError::Io)?;
    }
    zip.finish().map_err(|e| AppError::Internal(format!("OOXML 收尾失败：{e}")))?;
    Ok(())
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

/// 最小合法 .docx（Word 可打开）：[Content_Types].xml + _rels/.rels + word/document.xml。
fn write_docx_template(abs: &Path, text: &str) -> Result<()> {
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let body = if text.is_empty() {
        "<w:p/>".to_string()
    } else {
        format!("<w:p><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>", xml_escape(text))
    };
    let document = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:body></w:document>"
    );
    zip_write(abs, &[
        ("[Content_Types].xml", content_types.to_string()),
        ("_rels/.rels", rels.to_string()),
        ("word/document.xml", document),
    ])
}

/// 最小合法 .xlsx（Excel 可打开）：复用 OOXML  Spreadsheet 最小包。
fn write_xlsx_template(abs: &Path, text: &str) -> Result<()> {
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>";
    let workbook = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"Sheet1\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>";
    let wb_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>";
    let cell = if text.is_empty() { String::new() } else { format!("<c r=\"A1\" t=\"inlineStr\"><is><t>{}</t></is></c>", xml_escape(text)) };
    let sheet = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\">{cell}</row></sheetData></worksheet>"
    );
    zip_write(abs, &[
        ("[Content_Types].xml", content_types.to_string()),
        ("_rels/.rels", rels.to_string()),
        ("xl/workbook.xml", workbook.to_string()),
        ("xl/_rels/workbook.xml.rels", wb_rels.to_string()),
        ("xl/worksheets/sheet1.xml", sheet),
    ])
}

#[cfg(test)]
mod rel_separator_tests {
    use super::{normalize_rel, rel_under_root};

    /// v0.5.2 Windows 回归：相对路径写入 DB 前必须统一为 `/`（与 create_file/move_file 一致）。
    #[test]
    fn relative_paths_use_forward_slash_on_all_platforms() {
        let rel = normalize_rel(&std::path::Path::new("01-任务要求").join("a.txt")).unwrap();
        assert_eq!(rel, "01-任务要求/a.txt");
        assert!(!rel.contains('\\'));

        let root = std::env::temp_dir().join(format!("xingji-rel-sep-{}", std::process::id()));
        let _ = std::fs::create_dir_all(root.join("02-参考资料"));
        let f = root.join("02-参考资料").join("b.txt");
        std::fs::write(&f, b"x").unwrap();
        let r = rel_under_root(&root.to_string_lossy(), &f).unwrap();
        assert_eq!(r, "02-参考资料/b.txt");
        let _ = std::fs::remove_dir_all(&root);
    }
}
