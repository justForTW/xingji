use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{
    Document, FileState, GroupSuggestion, PhysicalFile, Progress, ScanResult,
};
use crate::services::{config, version, workspace};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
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

/// 文件的磁盘绝对路径（workspace 根 + 相对路径）。
pub(crate) fn file_abs_path(conn: &Connection, file_id: i64) -> Result<PathBuf> {
    let (root, rel): (String, String) = conn.query_row(
        "SELECT w.root_path, pf.relative_path FROM physical_file pf \
         JOIN workspace w ON w.id = pf.workspace_id WHERE pf.id = ?1",
        [file_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Path::new(&root).join(rel))
}

/// 由绝对路径反查 physical_file id（供引用推导）。
pub(crate) fn file_id_by_abs_path(conn: &Connection, abs: &Path) -> Result<Option<i64>> {
    let s = abs.to_string_lossy().into_owned();
    let r = conn
        .query_row(
            "SELECT pf.id FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE (w.root_path || '/' || pf.relative_path) = ?1",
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

/// 简单规则匹配：以 `*` 结尾按前缀匹配，否则精确匹配。
fn matches_rule(name: &str, rule: &str) -> bool {
    match rule.strip_suffix('*') {
        Some(prefix) => name.starts_with(prefix),
        None => name == rule,
    }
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
        let hash = cas::hash_file(abs_path)?;
        let meta = std::fs::metadata(abs_path)?;
        let size = meta.len() as i64;
        let mtime = mtime_str(&meta);
        let (file_id, doc_id, old_hash) = upsert_pf(conn, ws.id, rel, &hash, size, mtime.as_deref())?;
        seen.insert(rel.clone());
        match old_hash.as_deref() {
            None => added += 1,
            Some(oh) if oh != hash.as_str() => updated += 1,
            _ => {}
        }
        // 已归组且内容变化的文件 → 写 CAS + 快照版本
        if let Some(doc) = doc_id {
            if old_hash.as_deref() != Some(hash.as_str()) {
                cas::store_blob(conn, &snapshot_dir, abs_path, &hash, size)?;
                version::record_snapshot(conn, doc, Some(file_id), &hash, "scan")?;
                snapshotted += 1;
            }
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
    // S5：扫描后增量索引本工作空间文件（best-effort）
    let _ = crate::services::search::index_workspace_files(conn, ws.id);
    Ok(ScanResult {
        added,
        updated,
        missing,
        snapshotted,
    })
}

/// 返回 (file_id, document_id, old_hash)。
fn upsert_pf(
    conn: &Connection,
    ws_id: i64,
    rel: &str,
    hash: &str,
    size: i64,
    mtime: Option<&str>,
) -> Result<(i64, Option<i64>, Option<String>)> {
    let existing = conn
        .query_row(
            "SELECT id, document_id, hash FROM physical_file WHERE workspace_id = ?1 AND relative_path = ?2",
            (ws_id, rel),
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    match existing {
        Some((id, doc_id, old_hash)) => {
            conn.execute(
                "UPDATE physical_file SET hash = ?1, size = ?2, mtime = ?3, state = 'active' WHERE id = ?4",
                params![hash, size, mtime, id],
            )?;
            Ok((id, doc_id, old_hash))
        }
        None => {
            conn.execute(
                "INSERT INTO physical_file(document_id, workspace_id, relative_path, hash, size, mtime, state) \
                 VALUES (NULL, ?1, ?2, ?3, ?4, ?5, 'active')",
                params![ws_id, rel, hash, size, mtime],
            )?;
            let id = conn.last_insert_rowid();
            Ok((id, None, None))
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
        if !f.is_empty() {
            sql.push_str(" AND pf.relative_path LIKE ?");
            refs.push(Box::new(format!("{f}%")));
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

pub fn ungroup_file(conn: &Connection, file_id: i64) -> Result<PhysicalFile> {
    physical_file_by_id(conn, file_id)?;
    conn.execute(
        "UPDATE physical_file SET document_id = NULL WHERE id = ?1",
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
        "SELECT id, relative_path FROM physical_file \
         WHERE workspace_id = ?1 AND state = 'active' AND document_id IS NULL",
    )?;
    let rows = stmt.query_map([ws.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut by_key: HashMap<String, Vec<i64>> = HashMap::new();
    let mut names: HashMap<String, String> = HashMap::new();
    for row in rows {
        let (id, rel) = row?;
        let key = group_key(&rel);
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
    let stem = stem_of(rel);
    let lower = stem.to_lowercase();
    let trimmed = lower.trim_end_matches(|c: char| c.is_ascii_digit() || c == '-' || c == '_' || c == ' ' || c == '（' || c == '(');
    trimmed.to_string()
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