use crate::error::{AppError, Result};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// 计算文件 SHA-256（十六进制小写）。
pub fn hash_file(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// CAS 相对路径：ab/cd/<hash>
pub fn blob_rel_path(hash: &str) -> PathBuf {
    let a = hash.get(0..2).unwrap_or("");
    let b = hash.get(2..4).unwrap_or("");
    Path::new(a).join(b).join(hash)
}

pub fn blob_exists(conn: &Connection, hash: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM snapshot_blob WHERE hash = ?1)",
        [hash],
        |r| r.get(0),
    )?)
}

pub fn blob_storage_path(conn: &Connection, hash: &str) -> Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT storage_path FROM snapshot_blob WHERE hash = ?1")?;
    let mut rows = stmt.query([hash])?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get(0)?)),
        None => Ok(None),
    }
}

/// 把文件内容写入 CAS（去重）：若 blob 已存在则跳过写盘；否则写临时文件再 rename。
pub fn store_blob(
    conn: &Connection,
    snapshot_dir: &str,
    src_path: &Path,
    hash: &str,
    size: i64,
) -> Result<()> {
    if blob_exists(conn, hash)? {
        return Ok(());
    }
    let abs = Path::new(snapshot_dir).join(blob_rel_path(hash));
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = abs.with_extension("tmp");
    let mut src = std::fs::File::open(src_path)?;
    let mut dst = std::fs::File::create(&tmp)?;
    std::io::copy(&mut src, &mut dst)?;
    dst.flush()?;
    drop(dst);
    drop(src);
    if let Err(e) = std::fs::rename(&tmp, &abs) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Io(e));
    }
    conn.execute(
        "INSERT INTO snapshot_blob(hash, size, storage_path) VALUES (?1, ?2, ?3) \
         ON CONFLICT(hash) DO NOTHING",
        rusqlite::params![hash, size, abs.to_string_lossy().into_owned()],
    )?;
    Ok(())
}

/// 把 blob 内容写到目标路径（temp + 原子 rename），并校验哈希一致。
pub fn materialize_blob(
    conn: &Connection,
    hash: &str,
    target: &Path,
    atomic_replace: bool,
) -> Result<()> {
    let Some(storage) = blob_storage_path(conn, hash)? else {
        return Err(AppError::NotFound(format!("快照 blob 缺失：{hash}")));
    };
    let src = Path::new(&storage);
    if !src.exists() {
        return Err(AppError::NotFound(format!("快照文件缺失：{storage}")));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let (tmp, final_target) = if atomic_replace {
        let mut t = target.to_path_buf();
        let name = format!(
            "{}.xingji-tmp",
            target.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
        );
        t.set_file_name(name);
        (t, target.to_path_buf())
    } else {
        (target.to_path_buf(), target.to_path_buf())
    };
    let mut s = std::fs::File::open(src)?;
    let mut d = std::fs::File::create(&tmp)?;
    std::io::copy(&mut s, &mut d)?;
    d.flush()?;
    drop(d);
    drop(s);
    // 校验写入内容哈希与 blob 一致
    let written = hash_file(&tmp)?;
    if written != hash {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Internal(format!("恢复校验失败：期望 {hash}，实得 {written}")));
    }
    if atomic_replace {
        if let Err(e) = std::fs::rename(&tmp, &final_target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(AppError::Io(e));
        }
    }
    Ok(())
}