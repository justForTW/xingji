use crate::error::{AppError, Result};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// 临时文件序号：与 pid 组合，避免同一进程内并发恢复/扫描互相踩临时文件。
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 在目标同目录生成隐藏的唯一临时文件名（同文件系统，供原子 rename / 排他 hard_link 使用）。
fn tmp_sibling(target: &Path, tag: &str) -> PathBuf {
    let name = target
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    target.with_file_name(format!(".{name}.xingji-{tag}-{}-{seq}.tmp", std::process::id()))
}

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

/// 把 src 内容写入 CAS 目录（临时文件 + rename，不写 DB 记录），返回 blob 存储绝对路径。
/// 已存在同哈希文件且内容校验一致时直接复用；不一致（上次失败遗留/损坏）则原子重写。
/// 供 scan 在「DB 事务之前」落盘 blob：写盘失败时 physical_file.hash 不会被推进。
pub fn stage_blob_file(snapshot_dir: &str, src_path: &Path, hash: &str) -> Result<String> {
    let abs = Path::new(snapshot_dir).join(blob_rel_path(hash));
    let abs_str = abs.to_string_lossy().into_owned();
    if abs.is_file() && hash_file(&abs).ok().as_deref() == Some(hash) {
        return Ok(abs_str);
    }
    let parent = abs
        .parent()
        .ok_or_else(|| AppError::InvalidArg("快照目录非法".into()))?;
    std::fs::create_dir_all(parent)?;
    let tmp = tmp_sibling(&abs, "cas");
    let res = (|| -> Result<()> {
        let mut src = std::fs::File::open(src_path)?;
        let mut dst = std::fs::File::create(&tmp)?;
        std::io::copy(&mut src, &mut dst)?;
        dst.flush()?;
        drop(dst);
        drop(src);
        let written = hash_file(&tmp)?;
        if written != hash {
            return Err(AppError::Internal(format!(
                "快照写入校验失败：期望 {hash}，实得 {written}"
            )));
        }
        std::fs::rename(&tmp, &abs)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res.map(|_| abs_str)
}

/// 在调用方事务内登记 snapshot_blob（已存在则跳过）。scan 用它在同一事务里登记 blob 行 + 版本。
pub fn register_snapshot_blob(
    conn: &Connection,
    hash: &str,
    size: i64,
    storage_path: &str,
) -> Result<()> {
    conn.execute(
        "INSERT INTO snapshot_blob(hash, size, storage_path) VALUES (?1, ?2, ?3) \
         ON CONFLICT(hash) DO NOTHING",
        rusqlite::params![hash, size, storage_path],
    )?;
    Ok(())
}

/// 把文件内容写入 CAS（去重）：若 blob 已存在则跳过写盘；否则写临时文件校验后 rename。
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
    let abs = stage_blob_file(snapshot_dir, src_path, hash)?;
    register_snapshot_blob(conn, hash, size, &abs)?;
    Ok(())
}

/// 复制源文件到临时文件并校验哈希（blob 内容不会被篡改/写到一半）。
fn write_verified_temp(src: &Path, hash: &str, tmp: &Path, context: &str) -> Result<()> {
    let res = (|| -> Result<()> {
        let mut s = std::fs::File::open(src)?;
        let mut d = std::fs::File::create(tmp)?;
        std::io::copy(&mut s, &mut d)?;
        d.flush()?;
        drop(d);
        drop(s);
        let written = hash_file(tmp)?;
        if written != hash {
            return Err(AppError::Internal(format!(
                "{context}校验失败：期望 {hash}，实得 {written}"
            )));
        }
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    res
}

/// 把 blob 内容写到目标路径，并校验哈希一致。
/// - `atomic_replace = true`（overwrite）：临时文件校验后原子 rename，可替换已有目标；
/// - `atomic_replace = false`（save_as / 生成副本）：**绝不覆盖已有文件**。临时文件校验后以
///   排他方式提交（hard_link 在目标已存在时失败），已存在返回 Conflict；不支持硬链接的
///   文件系统退化为 `create_new` 排他创建 + 回读校验，失败清理半成品目标。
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
    if !src.is_file() {
        return Err(AppError::NotFound(format!("快照文件缺失：{storage}")));
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    if !atomic_replace && target.symlink_metadata().is_ok() {
        return Err(AppError::Conflict(format!(
            "目标文件已存在，已取消另存（不覆盖已有文件）：{}",
            target.display()
        )));
    }
    let tmp = tmp_sibling(target, "restore");
    write_verified_temp(src, hash, &tmp, "恢复")?;
    if atomic_replace {
        if let Err(e) = std::fs::rename(&tmp, target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(AppError::Io(e));
        }
        return Ok(());
    }
    // 排他提交：目标已存在（含并发写入）→ Conflict，不覆盖。
    match std::fs::hard_link(&tmp, target) {
        Ok(()) => {
            let _ = std::fs::remove_file(&tmp);
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = std::fs::remove_file(&tmp);
            Err(AppError::Conflict(format!(
                "目标文件已存在，已取消另存（不覆盖已有文件）：{}",
                target.display()
            )))
        }
        Err(e)
            if e.kind() == std::io::ErrorKind::Unsupported
                || e.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            // 兜底：create_new 本身是排他的；再写入已校验的临时文件内容并回读校验。
            let mut out = match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
            {
                Ok(f) => f,
                Err(ce) if ce.kind() == std::io::ErrorKind::AlreadyExists => {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(AppError::Conflict(format!(
                        "目标文件已存在，已取消另存（不覆盖已有文件）：{}",
                        target.display()
                    )));
                }
                Err(ce) => {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(AppError::Io(ce));
                }
            };
            let written = (|| -> std::io::Result<()> {
                let bytes = std::fs::read(&tmp)?;
                out.write_all(&bytes)?;
                out.flush()?;
                Ok(())
            })();
            drop(out);
            let _ = std::fs::remove_file(&tmp);
            if let Err(e) = written {
                let _ = std::fs::remove_file(target);
                return Err(AppError::Io(e));
            }
            if hash_file(target).ok().as_deref() != Some(hash) {
                let _ = std::fs::remove_file(target);
                return Err(AppError::Internal(format!(
                    "恢复校验失败：目标写入内容与快照不一致（{hash}）"
                )));
            }
            Ok(())
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(AppError::Io(e))
        }
    }
}
