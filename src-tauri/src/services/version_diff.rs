//! S5 版本对比（复用 S4b diff.rs）：文本段落增删改；二进制 kind=binary + 元数据差异。

use crate::error::{AppError, Result};
use crate::models::{DiffBlock, Version, VersionDiff, VersionDiffMeta, VersionMeta};
use crate::services::{diff, version};
use crate::cas;
use rusqlite::Connection;
use std::path::Path;

fn read_blob(conn: &Connection, v: &Version) -> Result<Vec<u8>> {
    let storage = cas::blob_storage_path(conn, &v.blob_hash)?
        .ok_or_else(|| AppError::NotFound(format!("快照缺失：{}", v.blob_hash)))?;
    std::fs::read(&storage).map_err(AppError::Io)
}

fn ext_of(v: &Version) -> String {
    v.source_path
        .as_deref()
        .and_then(|s| Path::new(s).extension())
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn meta(v: &Version) -> VersionMeta {
    VersionMeta {
        size: v.size,
        hash: v.blob_hash.clone(),
        source_path: v.source_path.clone(),
        ext: ext_of(v),
        created_at: v.created_at.clone(),
    }
}

pub fn diff_versions(conn: &Connection, from_version_id: i64, to_version_id: i64) -> Result<VersionDiff> {
    let from = version::version_by_id(conn, from_version_id)?;
    let to = version::version_by_id(conn, to_version_id)?;
    let from_bytes = read_blob(conn, &from)?;
    let to_bytes = read_blob(conn, &to)?;
    let metadata = VersionDiffMeta { from: meta(&from), to: meta(&to) };

    let ext = { let e = ext_of(&to); if e.is_empty() { ext_of(&from) } else { e } };
    if diff::is_text_ext(&ext) {
        let d = diff::extract_diff(&from_bytes, &to_bytes, &ext);
        if !d.degraded {
            let mut blocks = Vec::new();
            for c in d.removed {
                blocks.push(DiffBlock { kind: "deleted".into(), text: Some(c.text), old_text: None, new_text: None, locator: Some(c.locator) });
            }
            for c in d.added {
                blocks.push(DiffBlock { kind: "added".into(), text: Some(c.text), old_text: None, new_text: None, locator: Some(c.locator) });
            }
            for m in d.modified {
                blocks.push(DiffBlock { kind: "modified".into(), text: None, old_text: Some(m.before), new_text: Some(m.after), locator: Some(m.locator) });
            }
            return Ok(VersionDiff { from_version_id, to_version_id, kind: "text".into(), blocks, metadata: Some(metadata), note: None });
        }
    }
    // 二进制（或无法可靠解析）：仅元数据差异，不编造内容
    let note = format!(
        "二进制或不可解析内容，仅元数据差异；字节数 {} → {}。可用本地工具分别打开。",
        from_bytes.len(), to_bytes.len()
    );
    Ok(VersionDiff { from_version_id, to_version_id, kind: "binary".into(), blocks: Vec::new(), metadata: Some(metadata), note: Some(note) })
}