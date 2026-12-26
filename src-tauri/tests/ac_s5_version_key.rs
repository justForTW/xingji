//! S5 task-31：set_version_key 关键/收藏星标（复用 protected）；取消守卫（result 引用）；幂等；NOT_FOUND。

use tempfile::tempdir;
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

fn first_version(conn: &Connection) -> (i64, i64, i64) {
    let t = task::create_task(conn, CreateTaskInput { title: "星标".into(), folder_strategy: Some("auto".into()), ..Default::default() })
        .unwrap().detail.task;
    let w = workspace::primary_for_task(conn, t.id).unwrap().unwrap().root_path;
    std::fs::write(std::path::Path::new(&w).join("01-任务要求").join("a.txt"), "内容").unwrap();
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, t.id, &mut p, &|| false).unwrap();
    let pf = file::list_files(conn, t.id, None, None, false).unwrap().into_iter().next().unwrap();
    let doc = pf.document_id.unwrap();
    let vid = version::list_versions(conn, doc, None).unwrap()[0].id;
    (t.id, doc, vid)
}

#[test]
fn set_version_key_toggle_idempotent_and_list_reflects() {
    let (conn, _root) = setup();
    let (_tid, doc, vid) = first_version(&conn);

    // 标关键
    let v = version::set_version_key(&conn, vid, true).unwrap();
    assert!(v.protected);
    assert_eq!(v.id, vid);
    // list_versions 反映 protected
    assert!(version::list_versions(&conn, doc, None).unwrap().iter().find(|x| x.id == vid).unwrap().protected);
    // key=true 幂等
    let v2 = version::set_version_key(&conn, vid, true).unwrap();
    assert!(v2.protected);
    // 取消关键
    let v3 = version::set_version_key(&conn, vid, false).unwrap();
    assert!(!v3.protected);
    assert!(!version::list_versions(&conn, doc, None).unwrap().iter().find(|x| x.id == vid).unwrap().protected);
    // kind 不变（仍 snapshot）
    assert_eq!(v3.kind.as_str(), "snapshot");
}

#[test]
fn cancel_key_blocked_when_referenced_by_result() {
    let (conn, _root) = setup();
    let (tid, doc, vid) = first_version(&conn);
    version::set_version_key(&conn, vid, true).unwrap();
    // 成果引用该版本
    conn.execute(
        "INSERT INTO result(task_id, version_id, name) VALUES (?1, ?2, '成果')",
        rusqlite::params![tid, vid],
    ).unwrap();
    // 取消被拒（VALIDATION），protected 保持
    let err = version::set_version_key(&conn, vid, false).unwrap_err();
    assert!(matches!(err, xingji_lib::error::AppError::Validation(_)));
    assert!(version::list_versions(&conn, doc, None).unwrap().iter().find(|x| x.id == vid).unwrap().protected);
    // key=true 始终允许（即便被引用）
    assert!(version::set_version_key(&conn, vid, true).unwrap().protected);
}

#[test]
fn set_version_key_not_found() {
    let (conn, _root) = setup();
    let err = version::set_version_key(&conn, 999999, true).unwrap_err();
    assert!(matches!(err, xingji_lib::error::AppError::NotFound(_)));
}