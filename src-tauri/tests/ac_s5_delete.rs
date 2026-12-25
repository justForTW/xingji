//! S5 delete_task 集成测试：事务硬删除任务+子任务+元数据；磁盘原文件保留；孤儿 blob 清理、被引用 blob 保留。

use tempfile::tempdir;
use xingji_lib::cas;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress};
use xingji_lib::services::{config, file, task, version, workspace};
use xingji_lib::Connection;

fn setup() -> (Connection, std::path::PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn mk(conn: &Connection, title: &str) -> xingji_lib::models::Task {
    task::create_task(conn, CreateTaskInput { title: title.into(), folder_strategy: Some("auto".into()), ..Default::default() })
        .unwrap().detail.task
}

fn ws_path(conn: &Connection, tid: i64) -> std::path::PathBuf {
    std::path::PathBuf::from(workspace::primary_for_task(conn, tid).unwrap().unwrap().root_path)
}

fn scan(conn: &Connection, tid: i64) {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false).unwrap();
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn delete_task_hard_removes_metadata_keeps_files_and_blobs() {
    let (conn, _root) = setup();
    // 任务 A：独有文件 + 与 B 共享内容的文件
    let a = mk(&conn, "任务A");
    let wa = ws_path(&conn, a.id);
    std::fs::write(wa.join("01-任务要求").join("unique_a.txt"), "AAA-独有").unwrap();
    std::fs::write(wa.join("01-任务要求").join("shared.txt"), "SHARED-共享").unwrap();
    scan(&conn, a.id);
    let a_files = file::list_files(&conn, a.id, None, None, false).unwrap();
    let unique_fid = a_files.iter().find(|f| f.relative_path.ends_with("unique_a.txt")).unwrap().id;
    let shared_fid_a = a_files.iter().find(|f| f.relative_path.ends_with("shared.txt")).unwrap().id;
    let doc_a = file::group_files(&conn, &[unique_fid], None, Some("独有文档")).unwrap();
    let doc_a2 = file::group_files(&conn, &[shared_fid_a], None, Some("共享文档A")).unwrap();
    let va = version::mark_version(&conn, doc_a.id, Some(unique_fid), None, "VA", None, None).unwrap();
    let va2 = version::mark_version(&conn, doc_a2.id, Some(shared_fid_a), None, "VA2", None, None).unwrap();
    let hash_a = cas::hash_file(&wa.join("01-任务要求").join("unique_a.txt")).unwrap();
    let hash_shared = cas::hash_file(&wa.join("01-任务要求").join("shared.txt")).unwrap();

    // 子任务 A1
    let a1 = task::add_subtask(&conn, a.id, "子任务A1", None).unwrap();

    // 任务 B：共享内容文件（引用同一 blob）
    let b = mk(&conn, "任务B");
    let wb = ws_path(&conn, b.id);
    std::fs::write(wb.join("01-任务要求").join("shared.txt"), "SHARED-共享").unwrap();
    scan(&conn, b.id);
    let shared_fid_b = file::list_files(&conn, b.id, None, None, false).unwrap()[0].id;
    let doc_b = file::group_files(&conn, &[shared_fid_b], None, Some("共享文档B")).unwrap();
    let vb = version::mark_version(&conn, doc_b.id, Some(shared_fid_b), None, "VB", None, None).unwrap();

    // A 的元数据：activity / result / archive
    conn.execute("INSERT INTO activity(task_id, actor, action, summary) VALUES (?1,'user','测试','摘要')", [a.id]).unwrap();
    xingji_lib::services::result::mark_result(&conn, a.id, va.id, "成果A", None, None, None).unwrap();
    xingji_lib::services::archive::archive_task(&conn, a.id, Some("无成果原因")).ok();

    assert!(cas::blob_exists(&conn, &hash_a).unwrap());
    assert!(cas::blob_exists(&conn, &hash_shared).unwrap());

    // 执行删除
    let res = task::delete_task(&conn, a.id, false).unwrap();
    assert!(res.deleted);
    assert!(res.freed_blobs >= 1, "独有 blob 应被清理：freed={}", res.freed_blobs);

    // 任务/子任务消失
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM task WHERE id IN ({},{})", a.id, a1.id)), 0);
    // 元数据消失
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM workspace WHERE task_id={}", a.id)), 0);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM document WHERE task_id={}", a.id)), 0);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM activity WHERE task_id={}", a.id)), 0);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM result WHERE task_id={}", a.id)), 0);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM archive WHERE task_id={}", a.id)), 0);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM version WHERE id IN ({},{})", va.id, va2.id)), 0);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM physical_file WHERE id IN ({},{})", unique_fid, shared_fid_a)), 0);

    // 磁盘原文件仍在（用户文件保留）
    assert!(wa.join("01-任务要求").join("unique_a.txt").exists(), "磁盘原文件绝不删除");
    assert!(wa.join("01-任务要求").join("shared.txt").exists());

    // 孤儿 blob（hash_a）清理；被 B 引用的共享 blob 保留
    assert!(!cas::blob_exists(&conn, &hash_a).unwrap(), "孤儿 blob 应清理");
    assert!(cas::blob_exists(&conn, &hash_shared).unwrap(), "被引用 blob 应保留");

    // B 完好
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM task WHERE id={}", b.id)), 1);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM version WHERE id={}", vb.id)), 1);
    assert!(wb.join("01-任务要求").join("shared.txt").exists());
}

#[test]
fn delete_task_missing_is_not_found_and_transactional() {
    let (conn, _root) = setup();
    assert!(task::delete_task(&conn, 99999, false).is_err());
    // 删除无子任务/无文件的简单任务也正常
    let t = mk(&conn, "空任务");
    let r = task::delete_task(&conn, t.id, false).unwrap();
    assert!(r.deleted);
    assert!(!r.files_deleted);
    assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM task WHERE id={}", t.id)), 0);
}

#[test]
fn delete_task_delete_files_trashes_own_workspace_only() {
    let (conn, _root) = setup();
    let a = mk(&conn, "待删任务");
    let wa = ws_path(&conn, a.id);
    std::fs::write(wa.join("01-任务要求").join("f.txt"), "内容").unwrap();
    scan(&conn, a.id);
    // 他人目录（同根下另一任务）不受影响
    let b = mk(&conn, "保留任务");
    let wb = ws_path(&conn, b.id);
    std::fs::write(wb.join("01-任务要求").join("keep.txt"), "保留").unwrap();

    let res = task::delete_task(&conn, a.id, true).unwrap();
    assert!(res.deleted);
    assert!(res.files_deleted, "deleteFiles=true 应删除自有工作目录");
    assert!(!wa.exists(), "任务 A 自有工作目录应被移除");
    assert!(wb.exists() && wb.join("01-任务要求").join("keep.txt").exists(), "他人文件绝不删除");
}
/// 回归：任务含大量文件（> IN_BATCH=400）时删除任务应分块执行成功，不触发 SQLite 变量上限。
#[test]
fn delete_task_batches_many_files() {
    let (conn, _root) = setup();
    let t = mk(&conn, "大任务");
    let ws = ws_path(&conn, t.id);
    let folder = ws.join("03-过程材料");
    for i in 0..460 {
        std::fs::write(folder.join(format!("file_{i:03}.txt")), format!("内容 {i}")).unwrap();
    }
    scan(&conn, t.id);
    let files = file::list_files(&conn, t.id, None, None, false).unwrap();
    assert!(files.len() >= 460, "应扫描到 >=460 个文件, got {}", files.len());
    // 自动版本应已为文件建文档/版本；删除后全部清除
    assert!(count(&conn, "SELECT COUNT(*) FROM document") >= 460);
    let res = task::delete_task(&conn, t.id, false).unwrap();
    assert!(res.deleted);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM physical_file"), 0);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM document"), 0);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM version"), 0);
    assert!(ws.exists(), "保留本地文件时磁盘目录应保留");
}
