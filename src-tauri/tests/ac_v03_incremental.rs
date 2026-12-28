//! V1.1 审查 P1 #8 收尾：逐文件哈希增量补扫（`scan_paths_sync`）与 watch 分组策略。
//!
//! 覆盖：
//! ① 全量扫描 2 文件后仅改 1 个 → 只增量该路径：updated=1/snapshotted=1，另一文件无新版本；重复调用幂等；
//! ② 删除该路径 → 增量标 missing，另一文件仍 active；重复调用/未登记路径不计数；
//! ③ 未提及文件不重哈希：未提及文件 chmod 000 且内容已变，增量仍成功且其 hash/版本不变
//!    （全量扫描会因不可读失败，恢复可读后全量才识别其变化）；
//! ④ 约定：目录/root 自身/root 外/隐藏/忽略规则/快照目录/相对路径/未登记消失路径 → 跳过不计数；
//! ⑤ cancel 与 "未绑定工作目录" 的错误语义。

use std::path::{Path, PathBuf};
use tempfile::tempdir;
use xingji_lib::cas;
use xingji_lib::db;
use xingji_lib::error::Result as AppResult;
use xingji_lib::models::{CreateTaskInput, FileState, PhysicalFile, Progress, ScanResult};
use xingji_lib::services::{config, file, task, workspace};
use xingji_lib::Connection;

fn setup() -> (Connection, PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn mk(conn: &Connection, title: &str) -> i64 {
    task::create_task(
        conn,
        CreateTaskInput {
            title: title.into(),
            folder_strategy: Some("auto".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task
    .id
}

fn ws_path(conn: &Connection, tid: i64) -> PathBuf {
    PathBuf::from(
        workspace::primary_for_task(conn, tid)
            .unwrap()
            .unwrap()
            .root_path,
    )
}

fn full_scan(conn: &Connection, tid: i64) -> ScanResult {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false).unwrap()
}

fn try_full_scan(conn: &Connection, tid: i64) -> AppResult<ScanResult> {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false)
}

fn inc_scan(conn: &Connection, tid: i64, paths: &[&Path]) -> AppResult<ScanResult> {
    let abs: Vec<String> = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let mut p = |_: Progress| {};
    file::scan_paths_sync(conn, tid, &abs, &mut p, &|| false)
}

fn counts(r: &ScanResult) -> (i64, i64, i64, i64) {
    (r.added, r.updated, r.missing, r.snapshotted)
}

fn pf(conn: &Connection, tid: i64, rel: &str) -> Option<PhysicalFile> {
    file::list_files(conn, tid, None, None, true)
        .unwrap()
        .into_iter()
        .find(|f| f.relative_path == rel)
}

fn doc_version_count(conn: &Connection, doc: i64) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM version WHERE document_id=?1",
        [doc],
        |r| r.get(0),
    )
    .unwrap()
}

fn current_version(conn: &Connection, doc: i64) -> i64 {
    conn.query_row(
        "SELECT current_version_id FROM document WHERE id=?1",
        [doc],
        |r| r.get(0),
    )
    .unwrap()
}

fn fts_body(conn: &Connection, file_id: i64) -> Option<String> {
    conn.query_row(
        "SELECT body FROM search_index WHERE kind='file' AND ref_id=?1",
        [file_id.to_string()],
        |r| r.get(0),
    )
    .ok()
}

// ① 只增量被修改的那一个文件：另一个文件无新版本/哈希不变；重复调用幂等。
#[test]
fn incremental_updates_only_mentioned_file_and_is_idempotent() {
    let (conn, _root) = setup();
    let tid = mk(&conn, "逐文件增量");
    let w = ws_path(&conn, tid);
    let dir = w.join("03-过程材料");
    let a = dir.join("甲.txt");
    let b = dir.join("乙.txt");
    std::fs::write(&a, "甲第一版").unwrap();
    std::fs::write(&b, "乙第一版").unwrap();
    let r = full_scan(&conn, tid);
    assert_eq!(counts(&r), (2, 0, 0, 2), "全量扫描应建立 2 个文件与 2 个初始版本");

    let fa0 = pf(&conn, tid, "03-过程材料/甲.txt").unwrap();
    let fb0 = pf(&conn, tid, "03-过程材料/乙.txt").unwrap();
    let a_doc = fa0.document_id.unwrap();
    let b_doc = fb0.document_id.unwrap();
    let a_hash0 = fa0.hash.clone().unwrap();
    let b_hash0 = fb0.hash.clone().unwrap();
    let b_current0 = current_version(&conn, b_doc);
    assert_eq!(doc_version_count(&conn, a_doc), 1);
    assert_eq!(doc_version_count(&conn, b_doc), 1);
    assert!(fts_body(&conn, fa0.id).unwrap().contains("甲第一版"));
    assert!(fts_body(&conn, fb0.id).unwrap().contains("乙第一版"));

    // 仅修改甲，只把甲的路径交给增量补扫。
    std::fs::write(&a, "甲第二版-内容更长").unwrap();
    let a_hash1 = cas::hash_file(&a).unwrap();
    assert_ne!(a_hash1, a_hash0);
    let r1 = inc_scan(&conn, tid, &[&a]).unwrap();
    assert_eq!(
        counts(&r1),
        (0, 1, 0, 1),
        "仅改甲：updated=1/snapshotted=1，不新增、不判缺失"
    );

    let fa1 = pf(&conn, tid, "03-过程材料/甲.txt").unwrap();
    let fb1 = pf(&conn, tid, "03-过程材料/乙.txt").unwrap();
    assert_eq!(fa1.hash.as_deref(), Some(a_hash1.as_str()));
    assert_eq!(doc_version_count(&conn, a_doc), 2, "甲应追加第二版");
    assert!(
        fts_body(&conn, fa1.id).unwrap().contains("甲第二版"),
        "受影响文件的 FTS 索引应更新为新内容"
    );
    assert_eq!(
        fts_body(&conn, fb1.id).as_deref(),
        Some("乙第一版"),
        "未提及文件的 FTS 索引不应被重建/改动"
    );
    // 未提及的乙：hash / 版本数 / 当前版本 / 状态全部不变。
    assert_eq!(fb1.id, fb0.id);
    assert_eq!(fb1.hash.as_deref(), Some(b_hash0.as_str()));
    assert_eq!(fb1.state, FileState::Active);
    assert_eq!(doc_version_count(&conn, b_doc), 1, "乙不应出现新版本");
    assert_eq!(current_version(&conn, b_doc), b_current0);
    // 乙的 CAS blob 仍是旧内容，未因本次增量被改写。
    assert!(cas::blob_exists(&conn, &b_hash0).unwrap());

    // 幂等：同一路径再次增量 → 全 0，不产生新版本。
    let r2 = inc_scan(&conn, tid, &[&a]).unwrap();
    assert_eq!(counts(&r2), (0, 0, 0, 0), "重复增量应无变化");
    assert_eq!(doc_version_count(&conn, a_doc), 2);
    assert_eq!(doc_version_count(&conn, b_doc), 1);
    assert_eq!(
        pf(&conn, tid, "03-过程材料/甲.txt").unwrap().hash.as_deref(),
        Some(a_hash1.as_str())
    );
}

// ② 删除的路径：有 DB 记录 → 标记 missing；另一文件仍 active；重复调用/未登记路径不计数。
#[test]
fn incremental_marks_deleted_file_missing_and_keeps_other_active() {
    let (conn, _root) = setup();
    let tid = mk(&conn, "删除标缺失");
    let w = ws_path(&conn, tid);
    let dir = w.join("03-过程材料");
    let a = dir.join("甲.txt");
    let b = dir.join("乙.txt");
    std::fs::write(&a, "甲").unwrap();
    std::fs::write(&b, "乙").unwrap();
    full_scan(&conn, tid);
    let fa0 = pf(&conn, tid, "03-过程材料/甲.txt").unwrap();
    let fb0 = pf(&conn, tid, "03-过程材料/乙.txt").unwrap();
    let a_doc = fa0.document_id.unwrap();
    let b_doc = fb0.document_id.unwrap();

    std::fs::remove_file(&a).unwrap();
    let r = inc_scan(&conn, tid, &[&a]).unwrap();
    assert_eq!(counts(&r), (0, 0, 1, 0), "仅删除的甲计 missing=1，不产生版本");

    let fa1 = pf(&conn, tid, "03-过程材料/甲.txt").unwrap();
    let fb1 = pf(&conn, tid, "03-过程材料/乙.txt").unwrap();
    assert_eq!(fa1.state, FileState::Missing, "甲应标记 missing");
    assert_eq!(fa1.hash, fa0.hash, "missing 保留最后已知 hash");
    assert_eq!(fb1.state, FileState::Active, "未提及的乙仍 active");
    assert_eq!(fb1.hash, fb0.hash);
    assert_eq!(doc_version_count(&conn, a_doc), 1, "缺失不应新增版本");
    assert_eq!(doc_version_count(&conn, b_doc), 1);
    assert_eq!(
        fts_body(&conn, fa1.id).as_deref(),
        Some("甲"),
        "missing 文件应保留最后已知 FTS 内容以便仍可检索"
    );
    assert!(fts_body(&conn, fb1.id).unwrap().contains("乙"));

    // 幂等：再删同一个路径 → missing=0，其余计数为 0。
    let r2 = inc_scan(&conn, tid, &[&a]).unwrap();
    assert_eq!(counts(&r2), (0, 0, 0, 0), "重复删除事件应幂等");

    // 从未登记的消失路径 / 未登记的普通路径 → 忽略，不建记录、不计数。
    let unknown = dir.join("从未登记.txt");
    let r3 = inc_scan(&conn, tid, &[&unknown]).unwrap();
    assert_eq!(counts(&r3), (0, 0, 0, 0), "无 DB 记录的消失路径应忽略");
    assert!(pf(&conn, tid, "03-过程材料/从未登记.txt").is_none());
}

// ③ 未提及文件不重哈希：未提及文件 chmod 000（且内容已变），增量仍成功且其 hash/版本不变；
//    全量扫描会因不可读失败，恢复可读后全量才识别该文件变化（反证增量没碰它）。
#[cfg(unix)]
#[test]
fn incremental_does_not_rehash_unmentioned_file() {
    use std::os::unix::fs::PermissionsExt;
    let (conn, _root) = setup();
    let tid = mk(&conn, "未提及不重哈希");
    let w = ws_path(&conn, tid);
    let dir = w.join("03-过程材料");
    let a = dir.join("改这个.txt");
    let b = dir.join("没提这个.txt");
    std::fs::write(&a, "A1").unwrap();
    std::fs::write(&b, "B1").unwrap();
    let r = full_scan(&conn, tid);
    assert_eq!(counts(&r), (2, 0, 0, 2));

    let fb0 = pf(&conn, tid, "03-过程材料/没提这个.txt").unwrap();
    let b_doc = fb0.document_id.unwrap();
    let b_hash0 = fb0.hash.clone().unwrap();

    // 未提及文件内容也改了（若被重哈希 → hash/版本会更新），再 chmod 000 使其不可读。
    std::fs::write(&b, "B2-未提及的新内容").unwrap();
    std::fs::write(&a, "A2-已修改").unwrap();
    let b_mode = std::fs::metadata(&b).unwrap().permissions().mode();
    std::fs::set_permissions(&b, std::fs::Permissions::from_mode(0o000)).unwrap();

    let r1 = inc_scan(&conn, tid, &[&a]).unwrap();
    assert_eq!(counts(&r1), (0, 1, 0, 1));

    // 关键断言：未提及的乙在增量后 DB 完全没变（未重哈希、未推进版本、仍 active）。
    let fb_after = pf(&conn, tid, "03-过程材料/没提这个.txt").unwrap();
    assert_eq!(
        fb_after.hash.as_deref(),
        Some(b_hash0.as_str()),
        "未提及文件的 hash 不应变化"
    );
    assert_eq!(fb_after.state, FileState::Active);
    assert_eq!(
        doc_version_count(&conn, b_doc),
        1,
        "未提及文件不应出现新版本"
    );

    // 全量扫描：因为乙不可读而失败（uid!=0 的常规环境）→ 证明增量确实没有读乙。
    let full_blocked = try_full_scan(&conn, tid).is_err();
    std::fs::set_permissions(&b, std::fs::Permissions::from_mode(b_mode)).unwrap();
    if full_blocked {
        let rf = full_scan(&conn, tid);
        assert_eq!(rf.updated, 1, "恢复可读后全量扫描应能识别乙的内容变化");
        assert_eq!(doc_version_count(&conn, b_doc), 2);
        assert_eq!(
            pf(&conn, tid, "03-过程材料/没提这个.txt")
                .unwrap()
                .hash
                .as_deref(),
            Some(cas::hash_file(&b).unwrap().as_str())
        );
    } else {
        // root/ACL 忽略权限位：全量成功会重哈希乙并追加版本，反证增量阶段没有做这件事。
        assert_eq!(
            doc_version_count(&conn, b_doc),
            2,
            "全量成功时应已重哈希乙并追加版本，反证增量未触碰它"
        );
    }
}

// ④ 约定：目录 / root 自身 / root 外 / 隐藏 / 忽略规则 / 快照目录 / 相对路径 / 未登记消失路径
//    → 跳过不计数；scan_paths_sync 不递归目录，调用方对目录事件回退全量。
#[test]
fn incremental_skips_directories_root_outside_hidden_ignored_and_snapshot_paths() {
    let (conn, _root) = setup();
    let tid = mk(&conn, "增量约定");
    let w = ws_path(&conn, tid);
    let dir = w.join("03-过程材料");
    let normal = dir.join("正常.txt");
    std::fs::write(&normal, "正常").unwrap();
    let nested = dir.join("子目录");
    std::fs::create_dir_all(&nested).unwrap();
    let nested_file = nested.join("里面.txt");
    std::fs::write(&nested_file, "里面").unwrap();
    let hidden = dir.join(".隐藏.txt");
    std::fs::write(&hidden, "隐藏").unwrap();
    let hidden_dir_file = dir.join(".git").join("config");
    std::fs::create_dir_all(hidden_dir_file.parent().unwrap()).unwrap();
    std::fs::write(&hidden_dir_file, "git").unwrap();
    let ignored = dir.join("~$锁文件.docx");
    std::fs::write(&ignored, "锁").unwrap();
    let outside_dir = tempdir().unwrap();
    let outside = outside_dir.path().join("外面.txt");
    std::fs::write(&outside, "外面").unwrap();
    let unknown = dir.join("从未登记.txt");

    // 快照目录放到 root 内部：快照目录内的文件必须跳过。
    let snap = w.join("快照区");
    std::fs::create_dir_all(&snap).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snap.to_string_lossy()).unwrap();
    let snap_file = snap.join("快照.bin");
    std::fs::write(&snap_file, "snap").unwrap();

    let relative = "03-过程材料/正常.txt";
    let paths: Vec<String> = [
        nested.as_path(),
        w.as_path(),
        outside.as_path(),
        hidden.as_path(),
        hidden_dir_file.as_path(),
        ignored.as_path(),
        snap_file.as_path(),
        unknown.as_path(),
        Path::new(relative),
    ]
    .iter()
    .map(|p| p.to_string_lossy().into_owned())
    .collect();
    let mut p = |_: Progress| {};
    let r = file::scan_paths_sync(&conn, tid, &paths, &mut p, &|| false).unwrap();
    assert_eq!(
        counts(&r),
        (0, 0, 0, 0),
        "目录/root/root 外/隐藏/忽略/快照/相对/未登记路径均不计数"
    );
    assert!(
        file::list_files(&conn, tid, None, None, true)
            .unwrap()
            .is_empty(),
        "上述路径都不应登记 physical_file（目录也不应递归进入）"
    );
    assert!(normal.exists() && nested_file.exists() && hidden.exists());
    assert!(snap_file.exists());

    // 正常文件仍可增量；目录不会被递归登记。
    let r2 = inc_scan(&conn, tid, &[&normal]).unwrap();
    assert_eq!(counts(&r2), (1, 0, 0, 1));
    let all = file::list_files(&conn, tid, None, None, true).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].relative_path, "03-过程材料/正常.txt");
}

// ⑤ 取消 → Err("任务已取消")，且不触碰任何文件；未绑定工作目录 → NotFound。
#[test]
fn incremental_honors_cancel_and_requires_workspace() {
    let (conn, _root) = setup();
    let tid = mk(&conn, "取消语义");
    let w = ws_path(&conn, tid);
    let f = w.join("03-过程材料").join("待扫描.txt");
    std::fs::write(&f, "内容").unwrap();
    let abs = vec![f.to_string_lossy().into_owned()];
    let mut p = |_: Progress| {};
    let cancelled = file::scan_paths_sync(&conn, tid, &abs, &mut p, &|| true);
    assert!(cancelled.is_err(), "cancelled=true 应返回 Err");
    assert!(
        file::list_files(&conn, tid, None, None, true)
            .unwrap()
            .is_empty(),
        "取消后不应登记任何文件"
    );

    // 未绑定工作目录（folder_strategy=none）→ NotFound。
    let no_ws = task::create_task(
        &conn,
        CreateTaskInput {
            title: "无工作目录".into(),
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task
    .id;
    let mut p = |_: Progress| {};
    let res = file::scan_paths_sync(&conn, no_ws, &abs, &mut p, &|| false);
    assert!(res.is_err(), "未绑定工作目录的增量扫描应返回 Err");
}

#[test]
fn autosave_off_tracks_changes_and_resume_captures_one_baseline() {
    let (conn, _) = setup();
    let tid = mk(&conn, "快照策略");
    let abs = ws_path(&conn, tid).join("方案_V1.1.txt");
    std::fs::write(&abs, "初稿").unwrap();
    assert_eq!(full_scan(&conn, tid).snapshotted, 1);
    let doc = pf(&conn, tid, "方案_V1.1.txt").unwrap().document_id.unwrap();

    config::set_version_config(&conn, Some(false), None, None, None).unwrap();
    std::fs::write(&abs, "修订一").unwrap();
    assert_eq!(inc_scan(&conn, tid, &[&abs]).unwrap().snapshotted, 0);
    std::fs::write(&abs, "修订二").unwrap();
    assert_eq!(full_scan(&conn, tid).snapshotted, 0);
    assert_eq!(doc_version_count(&conn, doc), 1);

    config::set_version_config(&conn, Some(true), None, None, None).unwrap();
    assert_eq!(full_scan(&conn, tid).snapshotted, 1);
    assert_eq!(full_scan(&conn, tid).snapshotted, 0);
    assert_eq!(doc_version_count(&conn, doc), 2);
}

#[test]
fn suggested_group_can_be_undone_without_changing_original_files() {
    let (conn, _) = setup();
    let tid = mk(&conn, "方案");
    let root = ws_path(&conn, tid);
    std::fs::write(root.join("推广方案.txt"), "初稿").unwrap();
    std::fs::write(root.join("推广方案_最终版2.txt"), "正式稿").unwrap();
    full_scan(&conn, tid);
    let suggestions = file::suggest_groups(&conn, tid).unwrap();
    assert_eq!(suggestions.len(), 1);
    let proposal = &suggestions[0];
    let change = file::apply_group_suggestion(&conn, &proposal.file_ids, &proposal.title).unwrap();
    for membership in &change.files {
        assert!(membership.previous_document_id.is_some());
        assert_eq!(file::list_files(&conn, tid, None, None, true).unwrap().into_iter()
            .find(|f| f.id == membership.file_id).unwrap().document_id, Some(change.document_id));
    }
    file::undo_group_suggestion(&conn, &change).unwrap();
    for membership in &change.files {
        assert_eq!(file::list_files(&conn, tid, None, None, true).unwrap().into_iter()
            .find(|f| f.id == membership.file_id).unwrap().document_id, membership.previous_document_id);
    }
    assert_eq!(std::fs::read_to_string(root.join("推广方案_最终版2.txt")).unwrap(), "正式稿");
}
