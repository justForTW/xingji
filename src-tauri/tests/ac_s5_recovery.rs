//! S5 异常恢复测试（NFR-03/10.3）：文件锁定 / 空间不足 / 权限失败 / 路径冲突 / 监听中断补扫。
//! 用 tempfile + Unix 权限位 + /dev/full 模拟故障，验证优雅失败与恢复（不 panic、不损坏状态）。

use std::os::unix::fs::PermissionsExt;
use tempfile::tempdir;
use xingji_lib::cas;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress};
use xingji_lib::services::{config, file, task, workspace};
use xingji_lib::Connection;

fn setup() -> (Connection, std::path::PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn mk(conn: &Connection, title: &str, strategy: &str) -> xingji_lib::models::Task {
    task::create_task(conn, CreateTaskInput { title: title.into(), folder_strategy: Some(strategy.into()), ..Default::default() })
        .unwrap().detail.task
}

fn scan(conn: &Connection, tid: i64) -> xingji_lib::error::Result<xingji_lib::models::ScanResult> {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false)
}

#[test]
fn file_lock_graceful_failure_then_recovery() {
    let (conn, _root) = setup();
    let t = mk(&conn, "锁定", "auto");
    let ws = workspace::primary_for_task(&conn, t.id).unwrap().unwrap().root_path;
    let f = std::path::Path::new(&ws).join("01-任务要求").join("locked.txt");
    std::fs::write(&f, "内容").unwrap();
    assert!(scan(&conn, t.id).is_ok());

    // 模拟锁定：移除读权限 → 扫描优雅失败（不 panic）
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o000)).unwrap();
    let failed = scan(&conn, t.id);
    assert!(failed.is_err(), "锁定文件应使扫描返回错误而非崩溃");

    // 解锁 → 补扫恢复
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(scan(&conn, t.id).is_ok(), "解锁后补扫应恢复");
}

#[test]
fn disk_full_store_blob_fails_without_corruption_then_recovers() {
    let (conn, _root) = setup();
    let src_dir = tempdir().unwrap();
    let src = src_dir.path().join("src.txt");
    std::fs::write(&src, "需要快照的内容").unwrap();
    let hash = cas::hash_file(&src).unwrap();
    let size = std::fs::metadata(&src).unwrap().len() as i64;

    // /dev/full：写入返回 ENOSPC / 建目录 ENOTDIR → 优雅失败
    let bad = cas::store_blob(&conn, "/dev/full", &src, &hash, size);
    assert!(bad.is_err(), "空间不足/不可写应返回错误");
    assert!(!cas::blob_exists(&conn, &hash).unwrap(), "失败不应留下半成品 blob 记录");

    // 恢复到正常快照目录
    let good_dir = tempdir().unwrap();
    cas::store_blob(&conn, &good_dir.path().to_string_lossy(), &src, &hash, size).unwrap();
    assert!(cas::blob_exists(&conn, &hash).unwrap());
}

#[test]
fn permission_failure_then_recovery() {
    let (conn, _root) = setup();
    // 不可写路径 → 权限/IO 错误（不 panic）
    let bad = config::set_root(&conn, "/System/xingji-should-not-be-writable");
    assert!(bad.is_err(), "不可写根目录应失败");
    // 恢复：合法目录
    let ok_dir = tempdir().unwrap();
    let cfg = config::set_root(&conn, &ok_dir.path().to_string_lossy()).unwrap();
    assert_eq!(cfg.root_path.as_deref(), Some(ok_dir.path().to_str().unwrap()));
}

#[test]
fn path_conflict_suffix_and_bind_recovery() {
    let (conn, _root) = setup();
    let a = mk(&conn, "甲", "none");
    let b = mk(&conn, "乙", "none");
    let p = tempdir().unwrap();
    let q = tempdir().unwrap();
    workspace::bind_workspace(&conn, a.id, &p.path().to_string_lossy()).unwrap();
    // 他任务占用主目录 → CONFLICT
    let conflict = workspace::bind_workspace(&conn, b.id, &p.path().to_string_lossy());
    assert!(conflict.is_err(), "主目录被占用应冲突");
    // 恢复：绑定到另一目录
    workspace::bind_workspace(&conn, b.id, &q.path().to_string_lossy()).unwrap();
    let stored = workspace::primary_for_task(&conn, b.id).unwrap().unwrap().root_path;
    assert_eq!(stored, std::fs::canonicalize(q.path()).unwrap().to_string_lossy());

    // 自动目录编号后缀：同标题两任务目录互不覆盖
    let t1 = mk(&conn, "同名", "auto");
    let t2 = mk(&conn, "同名", "auto");
    let w1 = workspace::primary_for_task(&conn, t1.id).unwrap().unwrap().root_path;
    let w2 = workspace::primary_for_task(&conn, t2.id).unwrap().unwrap().root_path;
    assert_ne!(w1, w2, "同名任务工作目录须按编号区分");
}

#[test]
fn watch_interruption_catchup_rescan() {
    let (conn, _root) = setup();
    let t = mk(&conn, "补扫", "auto");
    let ws = workspace::primary_for_task(&conn, t.id).unwrap().unwrap().root_path;
    let dir = std::path::Path::new(&ws).join("01-任务要求");
    let a = dir.join("a.txt");
    std::fs::write(&a, "v1").unwrap();
    let r1 = scan(&conn, t.id).unwrap();
    assert_eq!(r1.added, 1);

    // 监听中断期间外部变更：改 a、增 b
    std::fs::write(&a, "v2-更长").unwrap();
    std::fs::write(dir.join("b.txt"), "新文件").unwrap();
    let r2 = scan(&conn, t.id).unwrap();
    assert_eq!(r2.updated, 1, "补扫应检出修改");
    assert_eq!(r2.added, 1, "补扫应检出新增");

    // 删除 a → 补扫标记缺失
    std::fs::remove_file(&a).unwrap();
    let r3 = scan(&conn, t.id).unwrap();
    assert_eq!(r3.missing, 1, "补扫应检出缺失");
}