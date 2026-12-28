//! V1.1 P1 #10：备份恢复闭环。
//! 覆盖：originals 还原与 hash/size 校验、workspace.root_path 重映射、
//! restore-report.json、FTS 重建、未含 originals 时保持原 root 并标注、
//! verify_backup 发现 originals 篡改/缺失。

use std::path::{Path, PathBuf};
use tempfile::tempdir;
use xingji_lib::cas;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress};
use xingji_lib::services::{backup, config, file, permission, search, task, topic};
use xingji_lib::Connection;

const KEYWORD: &str = "星河探测计划";
const TXT_REL: &str = "01-任务要求/研究记录.txt";
const MD_REL: &str = "02-过程记录/子目录/过程笔记.md";
const TXT_BODY: &str = "星河探测计划：第一阶段的实测数据与结论。";
const MD_BODY: &str = "# 过程记录\n\n星河探测计划的补充说明。\n";

fn setup_app() -> (Connection, PathBuf) {
    let app_dir = tempdir().unwrap().keep();
    let conn = db::open(&app_dir.join("xingji.db")).unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = app_dir.join("snapshots");
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn prepare_task(conn: &Connection) -> (i64, i64, String) {
    let seq: i64 = conn
        .query_row("SELECT COUNT(*) FROM task", [], |r| r.get(0))
        .unwrap();
    let topic = topic::create_topic(conn, &format!("专题T-{}", seq + 1), None, None, None).unwrap();
    let out = task::create_task(
        conn,
        CreateTaskInput {
            title: "备份恢复任务".into(),
            topic_id: Some(topic.id),
            folder_strategy: Some("auto".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let ws = out
        .detail
        .workspace
        .as_ref()
        .expect("应自动创建工作目录");
    (out.detail.task.id, ws.id, ws.root_path.clone())
}

fn scan(conn: &Connection, task_id: i64) {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, task_id, &mut p, &|| false).unwrap();
}

fn seed_files(ws: &str) {
    let root = Path::new(ws);
    let txt = root.join(TXT_REL);
    std::fs::create_dir_all(txt.parent().unwrap()).unwrap();
    std::fs::write(&txt, TXT_BODY).unwrap();
    let md = root.join(MD_REL);
    std::fs::create_dir_all(md.parent().unwrap()).unwrap();
    std::fs::write(&md, MD_BODY).unwrap();
}

fn export(conn: &Connection, include_originals: bool) -> String {
    let dest = tempdir().unwrap().keep();
    let mut p = |_: Progress| {};
    backup::export_backup_sync(
        conn,
        &dest.to_string_lossy(),
        include_originals,
        &mut p,
        &|| false,
    )
    .unwrap()
}

fn restore(backup_dir: &str) -> String {
    let dest = tempdir().unwrap().keep();
    let mut p = |_: Progress| {};
    backup::restore_backup_sync(backup_dir, &dest.to_string_lossy(), &mut p, &|| false).unwrap()
}

fn read_manifest(backup_dir: &str) -> serde_json::Value {
    serde_json::from_str(
        &std::fs::read_to_string(Path::new(backup_dir).join("manifest.json")).unwrap(),
    )
    .unwrap()
}

fn read_report(restore_dir: &str) -> serde_json::Value {
    let p = Path::new(restore_dir).join("restore-report.json");
    assert!(p.is_file(), "缺少 restore-report.json：{}", p.display());
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap()
}

/// 按 manifest 的 relativePath（兼容 `/` 与 `\`）拼出备份 originals 下的文件路径。
fn rel_path(backup_dir: &Path, ws_id: i64, relative: &str) -> PathBuf {
    let mut p = backup_dir.join("originals").join(ws_id.to_string());
    for part in relative.split(|c| c == '/' || c == '\\') {
        p.push(part);
    }
    p
}

fn db_root(conn: &Connection, ws_id: i64) -> String {
    conn.query_row(
        "SELECT root_path FROM workspace WHERE id = ?1",
        [ws_id],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn ac_v03_restore_with_originals_remaps_root_reports_and_rebuilds_fts() {
    let (conn, _root) = setup_app();
    let (task_id, ws_id, old_root) = prepare_task(&conn);
    seed_files(&old_root);
    scan(&conn, task_id);

    // includeOriginals 导出 → manifest.originals 带 hash/size，verify 通过
    let backup_dir = export(&conn, true);
    let manifest = read_manifest(&backup_dir);
    let originals = manifest["originals"].as_array().unwrap();
    assert_eq!(originals.len(), 2, "两个工作原文件都应写入 manifest");
    assert!(
        originals.iter().all(|o| o["size"].as_u64().is_some()),
        "manifest originals 应记录 size：{originals:?}"
    );
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(v.ok, "issues: {:?}", v.issues);

    let restore_dir = restore(&backup_dir);
    let report = read_report(&restore_dir);

    // ③ restore-report.json：originals 校验统计 / issues / fts
    assert_eq!(report["originals"]["included"], true);
    assert_eq!(report["originals"]["declaredWorkspaces"], 1);
    assert_eq!(report["originals"]["restoredWorkspaces"], 1);
    assert_eq!(report["originals"]["expectedFiles"], 2);
    assert_eq!(report["originals"]["restoredFiles"], 2);
    assert_eq!(report["originals"]["failedFiles"], 0);
    assert_eq!(report["originals"]["hashMismatches"], 0);
    assert_eq!(report["originals"]["sizeMismatches"], 0);
    assert_eq!(
        report["issues"].as_array().unwrap().len(),
        0,
        "issues: {}",
        report["issues"]
    );
    assert_eq!(report["ftsRebuilt"], true);
    assert!(
        report["ftsIndexed"].as_i64().unwrap() >= 2,
        "FTS 应索引恢复出的文件：{}",
        report["ftsIndexed"]
    );

    // ③ restoredWorkspaces（旧→新 root）：新目录为 <restoreDir>/originals/<wsId> 的绝对路径
    let restored = report["restoredWorkspaces"].as_array().unwrap();
    assert_eq!(restored.len(), 1);
    assert_eq!(restored[0]["workspaceId"], ws_id);
    assert_eq!(restored[0]["oldRoot"], old_root.as_str());
    let new_root = restored[0]["newRoot"].as_str().unwrap().to_string();
    let expected_root = Path::new(&restore_dir)
        .join("originals")
        .join(ws_id.to_string());
    assert_eq!(Path::new(&new_root), expected_root.as_path());
    assert!(Path::new(&new_root).is_absolute(), "重映射后的 root_path 必须是绝对路径");
    assert!(report["keptWorkspaces"].as_array().unwrap().is_empty());

    // ① originals 文件在 restoredDir/originals/<wsId>/ 下，内容正确，hash 与 manifest 一致
    assert_eq!(
        std::fs::read_to_string(expected_root.join(TXT_REL)).unwrap(),
        TXT_BODY
    );
    assert_eq!(
        std::fs::read_to_string(expected_root.join(MD_REL)).unwrap(),
        MD_BODY
    );
    for o in originals {
        let rel = o["relativePath"].as_str().unwrap();
        let p = rel_path(Path::new(&restore_dir), ws_id, rel);
        assert!(p.is_file(), "缺少恢复出的原文件：{}", p.display());
        assert_eq!(
            cas::hash_file(&p).unwrap(),
            o["hash"].as_str().unwrap(),
            "恢复出的原文件 hash 应与 manifest 一致"
        );
    }

    // ② 恢复后的 DB 中 workspace.root_path 已重映射为恢复出的原文件目录（绝对路径）
    let rc = Connection::open(Path::new(&restore_dir).join("metadata.db")).unwrap();
    assert_eq!(db_root(&rc, ws_id), new_root);

    // ④ FTS 已重建，可按原文件内容命中，且路径指向重映射后的工作根
    let kinds = vec!["file".to_string()];
    let hits = search::search(&rc, KEYWORD, Some(&kinds), None, None, None).unwrap();
    assert!(!hits.is_empty(), "恢复后 FTS 应能命中原文件内容");
    let hit = hits
        .iter()
        .find(|h| h.kind == "file")
        .expect("应命中 file 索引");
    let hit_path = hit.path.as_deref().expect("file 命中应带路径");
    assert!(
        hit_path.starts_with(&new_root),
        "命中路径应指向重映射后的工作根：{hit_path} vs {new_root}"
    );
    assert!(Path::new(hit_path).is_file(), "命中路径应真实存在：{hit_path}");

    // 授权恢复出的工作根后，命中应判为「可访问」（而非缺失/越权）
    permission::grant_root(&rc, &new_root, None, None, None).unwrap();
    let hits = search::search(&rc, KEYWORD, Some(&kinds), None, None, None).unwrap();
    assert!(
        hits.iter().any(|h| h.access_state == "可访问"),
        "恢复出的文件应可访问：{:?}",
        hits.iter().map(|h| &h.access_state).collect::<Vec<_>>()
    );
}

#[test]
fn ac_v03_restore_without_originals_keeps_root_and_marks_report() {
    let (conn, _root) = setup_app();
    let (task_id, ws_id, old_root) = prepare_task(&conn);
    seed_files(&old_root);
    scan(&conn, task_id);

    // includeOriginals=false 导出：manifest.originals 为空，verify 仍通过
    let backup_dir = export(&conn, false);
    let manifest = read_manifest(&backup_dir);
    assert_eq!(manifest["includeOriginals"], false);
    assert!(manifest["originals"].as_array().unwrap().is_empty());
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(v.ok, "issues: {:?}", v.issues);

    let restore_dir = restore(&backup_dir);
    let report = read_report(&restore_dir);
    assert_eq!(report["originals"]["included"], false);
    assert_eq!(report["originals"]["expectedFiles"], 0);
    assert_eq!(report["originals"]["restoredFiles"], 0);
    assert!(report["restoredWorkspaces"].as_array().unwrap().is_empty());
    assert_eq!(
        report["issues"].as_array().unwrap().len(),
        0,
        "issues: {}",
        report["issues"]
    );
    assert_eq!(report["ftsRebuilt"], true);

    // 未包含 originals：保持原 root_path，并在报告 keptWorkspaces 中标注原因
    let kept = report["keptWorkspaces"].as_array().unwrap();
    let k = kept
        .iter()
        .find(|k| k["workspaceId"] == ws_id)
        .expect("报告应标注未迁移的 workspace");
    assert_eq!(k["rootPath"], old_root.as_str());
    assert_eq!(k["reason"], "originals-not-included");

    let rc = Connection::open(Path::new(&restore_dir).join("metadata.db")).unwrap();
    assert_eq!(db_root(&rc, ws_id), old_root, "未包含 originals 时不得改写 root_path");
    assert!(
        !Path::new(&restore_dir)
            .join("originals")
            .join(ws_id.to_string())
            .exists(),
        "未包含 originals 时不应伪造恢复目录"
    );
}

#[test]
fn ac_v03_restore_missing_original_keeps_root_and_reports_issue() {
    let (conn, _root) = setup_app();
    let (task_id, ws_id, old_root) = prepare_task(&conn);
    seed_files(&old_root);
    scan(&conn, task_id);

    let backup_dir = export(&conn, true);
    let manifest = read_manifest(&backup_dir);
    let first = &manifest["originals"].as_array().unwrap()[0];
    let missing = rel_path(
        Path::new(&backup_dir),
        ws_id,
        first["relativePath"].as_str().unwrap(),
    );
    std::fs::remove_file(&missing).unwrap();

    // verify 能发现 originals 缺失
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(!v.ok);
    assert!(
        v.issues.iter().any(|i| i.contains("原文件缺失")),
        "issues: {:?}",
        v.issues
    );

    // 仍恢复元数据，但不重映射 root、不留下半成品、不宣称成功
    let restore_dir = restore(&backup_dir);
    let report = read_report(&restore_dir);
    let issues = report["issues"].as_array().unwrap();
    assert!(!issues.is_empty());
    assert!(
        issues.iter().any(|i| i.as_str().unwrap().contains("原文件缺失")),
        "issues: {issues:?}"
    );
    assert_eq!(report["originals"]["expectedFiles"], 2);
    assert_eq!(report["originals"]["restoredFiles"], 0);
    assert_eq!(report["originals"]["missingFiles"], 1);
    assert!(
        report["restoredWorkspaces"].as_array().unwrap().is_empty(),
        "缺失原文件不应宣称已迁移"
    );

    let kept = report["keptWorkspaces"].as_array().unwrap();
    let k = kept
        .iter()
        .find(|k| k["workspaceId"] == ws_id)
        .expect("报告应标注未迁移的 workspace");
    assert_eq!(k["rootPath"], old_root.as_str());
    assert_eq!(k["reason"], "originals-missing-or-corrupt");

    let rc = Connection::open(Path::new(&restore_dir).join("metadata.db")).unwrap();
    assert_eq!(db_root(&rc, ws_id), old_root);
    assert!(
        !Path::new(&restore_dir)
            .join("originals")
            .join(ws_id.to_string())
            .exists(),
        "失败的 workspace 不应留下半成品 originals"
    );
}

#[test]
fn ac_v03_verify_detects_originals_tampering_and_restore_refuses_remap() {
    let (conn, _root) = setup_app();
    let (task_id, ws_id, old_root) = prepare_task(&conn);
    seed_files(&old_root);
    scan(&conn, task_id);

    let backup_dir = export(&conn, true);
    let manifest = read_manifest(&backup_dir);
    let originals = manifest["originals"].as_array().unwrap();
    assert_eq!(originals.len(), 2);
    // 选一个嵌套子目录中的原文件，验证相对路径还原
    let entry = originals
        .iter()
        .find(|o| o["relativePath"].as_str().unwrap().contains("子目录"))
        .expect("应包含嵌套文件");
    let file_path = rel_path(
        Path::new(&backup_dir),
        ws_id,
        entry["relativePath"].as_str().unwrap(),
    );
    let original_bytes = std::fs::read(&file_path).unwrap();
    assert!(!original_bytes.is_empty());

    // 初始 verify 通过；旧版 manifest 无 size 字段时仍按 hash 校验通过
    assert!(backup::verify_backup(&backup_dir).unwrap().ok);
    let manifest_path = Path::new(&backup_dir).join("manifest.json");
    let mut legacy = manifest.clone();
    for o in legacy["originals"].as_array_mut().unwrap() {
        o.as_object_mut().unwrap().remove("size");
    }
    std::fs::write(&manifest_path, serde_json::to_string_pretty(&legacy).unwrap()).unwrap();
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(v.ok, "旧版无 size 的 manifest 仍应通过 hash 校验：{:?}", v.issues);
    std::fs::write(&manifest_path, serde_json::to_string_pretty(&manifest).unwrap()).unwrap();

    // ① 同长度篡改：只能靠 hash 发现
    std::fs::write(&file_path, vec![b'x'; original_bytes.len()]).unwrap();
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(!v.ok);
    assert!(
        v.issues.iter().any(|i| i.contains("原文件哈希不符")),
        "应报哈希不符：{:?}",
        v.issues
    );
    assert!(
        !v.issues.iter().any(|i| i.contains("原文件大小不符")),
        "同长度篡改不应报大小不符：{:?}",
        v.issues
    );

    // ② 截断：hash 与 size 都应发现
    std::fs::write(&file_path, &original_bytes[..original_bytes.len() - 1]).unwrap();
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(!v.ok);
    assert!(v.issues.iter().any(|i| i.contains("原文件哈希不符")));
    assert!(
        v.issues.iter().any(|i| i.contains("原文件大小不符")),
        "issues: {:?}",
        v.issues
    );

    // ③ 篡改的备份可以恢复元数据，但不得重映射 workspace，问题写入报告
    let restore_dir = restore(&backup_dir);
    let report = read_report(&restore_dir);
    assert!(
        report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i.as_str().unwrap().contains("原文件哈希不符")),
        "issues: {}",
        report["issues"]
    );
    assert_eq!(report["originals"]["expectedFiles"], 2);
    assert_eq!(report["originals"]["restoredFiles"], 0);
    assert!(report["originals"]["hashMismatches"].as_u64().unwrap() >= 1);
    assert!(report["originals"]["sizeMismatches"].as_u64().unwrap() >= 1);
    assert!(report["restoredWorkspaces"].as_array().unwrap().is_empty());
    let kept = report["keptWorkspaces"].as_array().unwrap();
    assert!(kept
        .iter()
        .any(|k| k["workspaceId"] == ws_id && k["reason"] == "originals-missing-or-corrupt"));

    let rc = Connection::open(Path::new(&restore_dir).join("metadata.db")).unwrap();
    assert_eq!(db_root(&rc, ws_id), old_root);
    assert!(
        !Path::new(&restore_dir)
            .join("originals")
            .join(ws_id.to_string())
            .exists(),
        "校验失败的 workspace 不应留下 originals"
    );

    // ④ 删除文件：verify 报缺失
    std::fs::remove_file(&file_path).unwrap();
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(!v.ok);
    assert!(
        v.issues.iter().any(|i| i.contains("原文件缺失")),
        "issues: {:?}",
        v.issues
    );
}

#[test]
fn ac_v03_restore_mixed_workspaces_remaps_only_backed_up_originals() {
    let (conn, _root) = setup_app();
    let (task1, ws1, old1) = prepare_task(&conn);
    seed_files(&old1);
    scan(&conn, task1);
    let (task2, ws2, old2) = prepare_task(&conn);
    seed_files(&old2);
    scan(&conn, task2);

    // 模拟导出时 ws2 原目录已不可用：export 跳过它，manifest 中没有 ws2 的 originals 记录。
    std::fs::remove_dir_all(&old2).unwrap();
    let backup_dir = export(&conn, true);
    let manifest = read_manifest(&backup_dir);
    let originals = manifest["originals"].as_array().unwrap();
    assert!(!originals.is_empty());
    assert!(
        originals.iter().all(|o| o["workspaceId"] == ws1),
        "只应记录可读取的 ws1 originals：{originals:?}"
    );
    let v = backup::verify_backup(&backup_dir).unwrap();
    assert!(v.ok, "issues: {:?}", v.issues);

    let restore_dir = restore(&backup_dir);
    let report = read_report(&restore_dir);
    assert_eq!(report["originals"]["included"], true);
    assert_eq!(report["originals"]["declaredWorkspaces"], 1);
    assert_eq!(report["originals"]["restoredWorkspaces"], 1);

    let restored = report["restoredWorkspaces"].as_array().unwrap();
    assert_eq!(restored.len(), 1);
    assert_eq!(restored[0]["workspaceId"], ws1);
    let new1 = restored[0]["newRoot"].as_str().unwrap();
    assert!(Path::new(new1).is_absolute());
    assert!(Path::new(new1).join(TXT_REL).is_file());

    // ws2 的 originals 未包含在备份中：保持原 root_path 并在报告中标注
    let kept = report["keptWorkspaces"].as_array().unwrap();
    let k2 = kept
        .iter()
        .find(|k| k["workspaceId"] == ws2)
        .expect("ws2 应在 keptWorkspaces 中标注");
    assert_eq!(k2["rootPath"], old2.as_str());
    assert_eq!(k2["reason"], "originals-missing-in-backup");

    let rc = Connection::open(Path::new(&restore_dir).join("metadata.db")).unwrap();
    assert_eq!(db_root(&rc, ws1), new1);
    assert_eq!(db_root(&rc, ws2), old2);
    assert!(
        !Path::new(&restore_dir)
            .join("originals")
            .join(ws2.to_string())
            .exists(),
        "未包含 originals 的 workspace 不应伪造恢复目录"
    );
    assert_eq!(
        report["issues"].as_array().unwrap().len(),
        0,
        "issues: {}",
        report["issues"]
    );
    assert_eq!(report["ftsRebuilt"], true);
    assert_eq!(report["ftsIndexed"], report["ftsExpected"]);
}

#[test]
fn restored_workspace_keeps_old_and_new_versions_after_reopening() {
    let (conn, _) = setup_app();
    let (task_id, ws_id, old_root) = prepare_task(&conn);
    seed_files(&old_root);
    scan(&conn, task_id);
    let source = export(&conn, true);
    let dest = tempdir().unwrap();
    let mut progress = |_: Progress| {};
    let restored = backup::restore_backup_sync(&source, &dest.path().to_string_lossy(), &mut progress, &|| false).unwrap();
    let second = backup::restore_backup_sync(&source, &dest.path().to_string_lossy(), &mut progress, &|| false).unwrap();
    assert_ne!(restored, second);

    let restored = Path::new(&restored);
    let metadata = backup::restored_database(restored).unwrap();
    let reopened = db::open(&metadata).unwrap();
    let workspace = db_root(&reopened, ws_id);
    let edited = Path::new(&workspace).join(TXT_REL);
    std::fs::write(&edited, "换机后的新版本").unwrap();
    scan(&reopened, task_id);
    drop(reopened);

    let reopened = db::open(&metadata).unwrap();
    let paths = reopened.prepare("SELECT storage_path FROM snapshot_blob").unwrap()
        .query_map([], |row| row.get::<_, String>(0)).unwrap()
        .collect::<rusqlite::Result<Vec<_>>>().unwrap();
    assert_eq!(paths.len(), 3);
    let expected = std::fs::canonicalize(restored.join("snapshots")).unwrap();
    for stored in paths {
        let path = std::fs::canonicalize(stored).unwrap();
        assert!(path.starts_with(&expected));
    }
    assert_eq!(std::fs::read_to_string(Path::new(&old_root).join(TXT_REL)).unwrap(), TXT_BODY);
}
