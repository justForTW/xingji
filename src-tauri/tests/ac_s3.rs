//! S3 集成测试：AC-06（缺项阻止结项、归档与成果关联可查）、
//! AC-08（备份恢复到新目录，元数据/版本链/归档引用可验证）。

use std::path::PathBuf;
use tempfile::tempdir;
use xingji_lib::cas;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress, Task, TaskResult};
use xingji_lib::services::{archive, backup, config, file, result, task, topic, version};
use xingji_lib::Connection;

fn setup_mem() -> (Connection, PathBuf) {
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

fn make_result(conn: &Connection, task_id: i64, ws: &str) -> (i64, i64, TaskResult) {
    let dir = PathBuf::from(ws).join("01-任务要求");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("r.txt");
    std::fs::write(&f, "成果内容").unwrap();
    scan(conn, task_id);
    let fid = file::list_files(conn, task_id, None, None, false).unwrap()[0].id;
    let doc = file::group_files(conn, &[fid], None, Some("成果文档")).unwrap();
    let v = version::mark_version(conn, doc.id, Some(fid), None, "定稿", None, Some("定稿")).unwrap();
    let res = result::mark_result(conn, task_id, v.id, "正式成果", Some("报告"), None, None).unwrap();
    (doc.id, v.id, res)
}

#[test]
fn ac06_archive_gate_blocks_and_result_association_queryable() {
    let (conn, _root) = setup_mem();
    let (t, ws) = prepare_task(&conn);

    // 初始：状态待办 + 无成果 → 校验不通过、归档被阻止
    let v = archive::validate_archive(&conn, t.id).unwrap();
    assert!(!v.pass);
    assert!(v.missing.iter().any(|m| m.contains("状态")));
    assert!(archive::archive_task(&conn, t.id, None).is_err());

    // 未完成子任务阻止
    let sub = task::add_subtask(&conn, t.id, "子任务", None).unwrap();
    task::transition_task(&conn, t.id, "进行中", None).unwrap();
    task::transition_task(&conn, t.id, "待验收", None).unwrap();
    let v = archive::validate_archive(&conn, t.id).unwrap();
    assert!(v.missing.iter().any(|m| m.contains("子任务")));
    assert!(archive::archive_task(&conn, t.id, None).is_err());
    task::set_subtask_done(&conn, sub.id, true).unwrap();

    // 仍无成果 → 阻止
    let v = archive::validate_archive(&conn, t.id).unwrap();
    assert!(v.missing.iter().any(|m| m.contains("成果")));
    assert!(archive::archive_task(&conn, t.id, None).is_err());

    // 建立成果后通过
    let (_doc, _vid, res) = make_result(&conn, t.id, &ws);
    let v = archive::validate_archive(&conn, t.id).unwrap();
    assert!(v.pass, "missing: {:?}", v.missing);

    let arch = archive::archive_task(&conn, t.id, None).unwrap();
    assert_eq!(arch.status, "已归档");
    assert!(arch.manifest.contains(&res.blob_hash));

    // 成果关联可查
    let results = result::list_results(&conn, Some(t.id), None, None).unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].version_id, res.version_id);
    let cnt: i64 = conn
        .query_row("SELECT COUNT(*) FROM archive WHERE task_id = ?1", [t.id], |r| r.get(0))
        .unwrap();
    assert_eq!(cnt, 1);

    // 归档持久回查：get_task.archive + list_archives
    let detail = task::get_task(&conn, t.id).unwrap();
    let a = detail.archive.expect("get_task 应带最新归档记录");
    assert_eq!(a.id, arch.id);
    let archives = archive::list_archives(&conn, Some(t.id), None).unwrap();
    assert_eq!(archives.len(), 1);
    assert_eq!(archives[0].id, arch.id);
}

#[test]
fn ac06_no_result_reason_allows_archive() {
    let (conn, _root) = setup_mem();
    let (t, _ws) = prepare_task(&conn);
    task::transition_task(&conn, t.id, "进行中", None).unwrap();
    task::transition_task(&conn, t.id, "待验收", None).unwrap();
    assert!(archive::archive_task(&conn, t.id, None).is_err());
    let arch = archive::archive_task(&conn, t.id, Some("本任务无实体成果")).unwrap();
    assert_eq!(arch.status, "已归档");
    assert!(arch.manifest.contains("本任务无实体成果"));
}

#[test]
fn ac08_backup_restore_to_new_location_verifiable() {
    let app_dir = tempdir().unwrap().keep();
    let db_path = app_dir.join("xingji.db");
    let conn = db::open(&db_path).unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = app_dir.join("snapshots");
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();

    let (t, ws) = prepare_task(&conn);
    let (_doc, _vid, res) = make_result(&conn, t.id, &ws);
    task::transition_task(&conn, t.id, "进行中", None).unwrap();
    task::transition_task(&conn, t.id, "待验收", None).unwrap();
    let _arch = archive::archive_task(&conn, t.id, None).unwrap();

    // 导出（含工作原文件）
    let backup_dest = tempdir().unwrap().keep();
    let mut p = |_: Progress| {};
    let backup_dir = backup::export_backup_sync(
        &conn,
        &backup_dest.to_string_lossy(),
        true,
        &mut p,
        &|| false,
    )
    .unwrap();
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(v.ok, "issues: {:?}", v.issues);

    // 恢复至新位置
    let restore_dest = tempdir().unwrap().keep();
    let restore_dir = backup::restore_backup_sync(
        &backup_dir,
        &restore_dest.to_string_lossy(),
        &mut p,
        &|| false,
    )
    .unwrap();

    // 打开恢复后的元数据库，验证元数据/版本链/归档引用
    let rc = Connection::open(PathBuf::from(&restore_dir).join("metadata.db")).unwrap();
    let task_cnt: i64 = rc
        .query_row("SELECT COUNT(*) FROM task WHERE id = ?1", [t.id], |r| r.get(0))
        .unwrap();
    assert_eq!(task_cnt, 1);
    let ver_cnt: i64 = rc.query_row("SELECT COUNT(*) FROM version", [], |r| r.get(0)).unwrap();
    assert!(ver_cnt >= 1, "版本链应保留");
    let arch_cnt: i64 = rc
        .query_row("SELECT COUNT(*) FROM archive WHERE task_id = ?1", [t.id], |r| r.get(0))
        .unwrap();
    assert_eq!(arch_cnt, 1);
    let res_cnt: i64 = rc
        .query_row("SELECT COUNT(*) FROM result WHERE task_id = ?1", [t.id], |r| r.get(0))
        .unwrap();
    assert_eq!(res_cnt, 1);

    // 归档/成果引用的 blob 在恢复后的快照中存在、哈希一致、路径已重指向新位置
    let storage: String = rc
        .query_row(
            "SELECT storage_path FROM snapshot_blob WHERE hash = ?1",
            [res.blob_hash.as_str()],
            |r| r.get(0),
        )
        .unwrap();
    assert!(storage.starts_with(&restore_dir), "storage_path 应指向恢复目录");
    let sp = std::path::Path::new(&storage);
    assert!(sp.exists());
    assert_eq!(cas::hash_file(sp).unwrap(), res.blob_hash);

    // manifest 含成果 blob；originals 已复制
    let manifest =
        std::fs::read_to_string(PathBuf::from(&backup_dir).join("manifest.json")).unwrap();
    assert!(manifest.contains(&res.blob_hash));
    assert!(PathBuf::from(&backup_dir).join("originals").exists());

    // 恢复闭环（V1.1 P1 #10）：originals 到位并重映射 workspace.root_path，
    // restore-report.json 记录旧→新根、originals 统计、issues 与 FTS 重建结果。
    let report_path = PathBuf::from(&restore_dir).join("restore-report.json");
    assert!(report_path.is_file(), "恢复应生成 restore-report.json");
    let report: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&report_path).unwrap()).unwrap();
    assert_eq!(report["ftsRebuilt"], true, "issues: {}", report["issues"]);
    assert_eq!(report["issues"].as_array().unwrap().len(), 0);
    assert_eq!(report["originals"]["included"], true);
    assert!(report["originals"]["restoredFiles"].as_u64().unwrap() >= 1);
    let restored = report["restoredWorkspaces"].as_array().unwrap();
    assert_eq!(restored.len(), 1);
    assert_eq!(restored[0]["oldRoot"], ws.as_str());
    let new_root = restored[0]["newRoot"].as_str().unwrap();
    assert!(std::path::Path::new(new_root).is_absolute(), "重映射后的 root_path 应为绝对路径");
    assert_ne!(new_root, ws.as_str());
    let db_root: String = rc
        .query_row("SELECT root_path FROM workspace LIMIT 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(db_root, new_root, "恢复后的 workspace.root_path 应重映射");
    assert!(std::path::Path::new(new_root)
        .join("01-任务要求")
        .join("r.txt")
        .is_file(),
        "originals 应复制到恢复出的工作根下");
}
