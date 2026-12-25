//! S2 集成测试：AC-02（增改移删/删除后历史可用）、AC-03（去重）、
//! AC-04（归组不误合并）、AC-05（安全恢复）、AC-07（清理保护关键版本）。

use std::path::PathBuf;
use tempfile::tempdir;
use xingji_lib::cas;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress, Task};
use xingji_lib::services::{config, file, task, topic, version};
use xingji_lib::Connection;

fn setup() -> (Connection, PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn prepare_task(conn: &Connection) -> (Task, String) {
    let topic = topic::create_topic(conn, "专题T", None, None, None).unwrap();
    let out = task::create_task(
        conn,
        CreateTaskInput {
            title: "任务".into(),
            topic_id: Some(topic.id),
            folder_strategy: Some("auto".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let ws = out.detail.workspace.as_ref().unwrap().root_path.clone();
    (out.detail.task, ws)
}

fn scan(conn: &Connection, task_id: i64) {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, task_id, &mut p, &|| false).unwrap();
}

fn first_file_id(conn: &Connection, task_id: i64) -> i64 {
    file::list_files(conn, task_id, None, None, false).unwrap()[0].id
}

#[test]
fn ac02_scan_tracks_add_modify_move_delete_and_keeps_history() {
    let (conn, _root) = setup();
    let (task, ws) = prepare_task(&conn);
    let dir = PathBuf::from(&ws).join("01-任务要求");
    let a = dir.join("a.txt");

    // 增
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(&a, "v1").unwrap();
    scan(&conn, task.id);
    let fid = first_file_id(&conn, task.id);
    let doc = file::group_files(&conn, &[fid], None, Some("逻辑文档")).unwrap();
    // 建立基线关键版本（v1）
    let v1 = version::mark_version(&conn, doc.id, Some(fid), None, "v1基线", None, Some("初稿")).unwrap();
    assert_eq!(v1.blob_hash, cas::hash_file(&a).unwrap());

    // 改（内容变化 → 快照版本）
    std::fs::write(&a, "v2").unwrap();
    scan(&conn, task.id);
    let versions = version::list_versions(&conn, doc.id, None).unwrap();
    assert_eq!(versions.len(), 2);
    assert!(versions.iter().any(|v| v.kind == xingji_lib::models::VersionKind::Business));

    // 移（rename 到另一子目录）
    let b = PathBuf::from(&ws).join("02-参考资料").join("b.txt");
    std::fs::rename(&a, &b).unwrap();
    scan(&conn, task.id);
    let all = file::list_files(&conn, task.id, None, None, true).unwrap();
    let a_rec = all.iter().find(|f| f.relative_path.ends_with("a.txt")).unwrap();
    let b_rec = all.iter().find(|f| f.relative_path.ends_with("b.txt")).unwrap();
    assert!(matches!(a_rec.state, xingji_lib::models::FileState::Missing));
    assert!(matches!(b_rec.state, xingji_lib::models::FileState::Active));

    // 删（外部删除 → missing；历史与快照仍可用）
    std::fs::remove_file(&b).unwrap();
    scan(&conn, task.id);
    let all = file::list_files(&conn, task.id, None, None, true).unwrap();
    let b_rec = all.iter().find(|f| f.relative_path.ends_with("b.txt")).unwrap();
    assert!(matches!(b_rec.state, xingji_lib::models::FileState::Missing));
    // 版本历史仍在（含 v1 的 blob）
    let versions = version::list_versions(&conn, doc.id, None).unwrap();
    assert!(versions.len() >= 2);
    assert!(cas::blob_exists(&conn, &v1.blob_hash).unwrap());
}

#[test]
fn ac03_identical_content_dedups_to_one_blob() {
    let (conn, _root) = setup();
    let (task, ws) = prepare_task(&conn);
    let a = PathBuf::from(&ws).join("01-任务要求").join("a.txt");
    let b = PathBuf::from(&ws).join("02-参考资料").join("b.txt");
    std::fs::write(&a, "same-content").unwrap();
    std::fs::write(&b, "same-content").unwrap();
    scan(&conn, task.id);
    let files = file::list_files(&conn, task.id, None, None, false).unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].hash, files[1].hash, "两次相同内容应有相同哈希");

    let doc = file::group_files(
        &conn,
        &files.iter().map(|f| f.id).collect::<Vec<_>>(),
        None,
        Some("文档"),
    )
    .unwrap();
    let v1 = version::mark_version(&conn, doc.id, Some(files[0].id), None, "副本一", None, None).unwrap();
    let v2 = version::mark_version(&conn, doc.id, Some(files[1].id), None, "副本二", None, None).unwrap();
    assert_eq!(v1.blob_hash, v2.blob_hash, "相同内容应落同一 blob（去重）");
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM snapshot_blob", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1, "CAS 中应只有一份 blob");
}

#[test]
fn ac04_grouping_does_not_merge_version_chains() {
    let (conn, _root) = setup();
    let (task, ws) = prepare_task(&conn);
    let a = PathBuf::from(&ws).join("01-任务要求").join("a.docx");
    let b = PathBuf::from(&ws).join("02-参考资料").join("b.docx");
    std::fs::write(&a, "内容A").unwrap();
    std::fs::write(&b, "内容B").unwrap();
    scan(&conn, task.id);
    let files = file::list_files(&conn, task.id, None, None, false).unwrap();

    let doc = file::group_files(
        &conn,
        &files.iter().map(|f| f.id).collect::<Vec<_>>(),
        None,
        Some("合并文档"),
    )
    .unwrap();
    let va = version::mark_version(&conn, doc.id, Some(files[0].id), None, "A版", None, None).unwrap();
    let vb = version::mark_version(&conn, doc.id, Some(files[1].id), None, "B版", None, None).unwrap();

    // 版本链各自独立：file_id 与 blob 均不同，未因归组而合并
    assert_ne!(va.file_id, vb.file_id);
    assert_ne!(va.blob_hash, vb.blob_hash);
    assert_eq!(va.blob_hash, cas::hash_file(&a).unwrap());
    assert_eq!(vb.blob_hash, cas::hash_file(&b).unwrap());
    let versions = version::list_versions(&conn, doc.id, None).unwrap();
    assert_eq!(versions.len(), 2);
}

#[test]
fn ac05_restore_hash_consistent_and_failure_keeps_original() {
    let (conn, _root) = setup();
    let (task, ws) = prepare_task(&conn);
    let a = PathBuf::from(&ws).join("01-任务要求").join("a.txt");
    std::fs::write(&a, "v1").unwrap();
    scan(&conn, task.id);
    let fid = first_file_id(&conn, task.id);
    let doc = file::group_files(&conn, &[fid], None, Some("文档")).unwrap();
    let v1 = version::mark_version(&conn, doc.id, Some(fid), None, "关键", None, None).unwrap();

    // 用户之后又改了内容
    std::fs::write(&a, "current").unwrap();
    let current_hash = cas::hash_file(&a).unwrap();

    // 成功恢复：overwrite → 哈希一致
    let r = version::restore_version(&conn, v1.id, "overwrite", None).unwrap();
    assert_eq!(r.hash, v1.blob_hash);
    assert_eq!(cas::hash_file(&a).unwrap(), v1.blob_hash);
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "v1");
    // overwrite 前先存了当前快照（失败/回退可依）
    let versions = version::list_versions(&conn, doc.id, None).unwrap();
    assert!(versions.iter().any(|v| v.blob_hash == current_hash));

    // 失败路径：破坏 blob 文件 → 恢复失败但原文件不动
    std::fs::write(&a, "latest").unwrap();
    let blob_path = cas::blob_storage_path(&conn, &v1.blob_hash).unwrap().unwrap();
    std::fs::write(&blob_path, "corrupted").unwrap();
    let bad = version::restore_version(&conn, v1.id, "overwrite", None);
    assert!(bad.is_err());
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "latest", "失敗时原文件应保持可用");
}

#[test]
fn ac07_cleanup_protects_business_versions() {
    let (conn, _root) = setup();
    let (task, ws) = prepare_task(&conn);
    let a = PathBuf::from(&ws).join("01-任务要求").join("a.txt");
    std::fs::write(&a, "v1").unwrap();
    scan(&conn, task.id);
    let fid = first_file_id(&conn, task.id);
    let doc = file::group_files(&conn, &[fid], None, Some("文档")).unwrap();
    let business = version::mark_version(&conn, doc.id, Some(fid), None, "关键版", None, Some("定稿")).unwrap();
    let v1_hash = business.blob_hash.clone();

    // 产生一个普通快照（分类，非当前）
    std::fs::write(&a, "v2").unwrap();
    scan(&conn, task.id);
    let snapshot_hash = {
        let versions = version::list_versions(&conn, doc.id, None).unwrap();
        versions
            .iter()
            .find(|v| v.kind == xingji_lib::models::VersionKind::Snapshot)
            .unwrap()
            .blob_hash
            .clone()
    };
    assert_ne!(snapshot_hash, v1_hash);

    // 让当前版本指向受保护的 business（使普通快照非当前），并把普通快照做旧
    conn.execute(
        "UPDATE document SET current_version_id = ?1 WHERE id = ?2",
        (business.id, doc.id),
    )
    .unwrap();
    conn.execute(
        "UPDATE version SET created_at = '2000-01-01 00:00:00' WHERE kind = 'snapshot'",
        (),
    )
    .unwrap();

    let mut p = |_: Progress| {};
    version::cleanup_snapshots_sync(&conn, &mut p, &|| false).unwrap();

    // 受保护的关键版本保留，普通快照被清
    let versions = version::list_versions(&conn, doc.id, None).unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].id, business.id);
    assert!(cas::blob_exists(&conn, &v1_hash).unwrap(), "关键版本 blob 应保留");
    assert!(!cas::blob_exists(&conn, &snapshot_hash).unwrap(), "普通快照 blob 应已清理");
}