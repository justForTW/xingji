//! V0.3（V1.1 审查 P0 #2/#3/#4）文件/版本可靠性测试：
//! ① 快照/CAS 或版本写入失败 → physical_file.hash 不推进、不产生半成品版本；修复后重扫能补出快照；
//! ② 用户命名的 `报告_v1.docx` / `说明_V1.0.md` 仍自动版本化；只有 generated_copy=1 的系统生成副本才跳过；
//! ③ save_as 默认唯一名 `stem（恢复-<版本号>）.ext`，连续恢复不覆盖旧文件；显式已存在目标报 Validation；
//! ④ overwrite 仍原子替换、先保留当前快照，并同步 physical_file（hash / source=RESTORED）。

use std::path::PathBuf;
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
}

fn ws_path(conn: &Connection, tid: i64) -> std::path::PathBuf {
    std::path::PathBuf::from(workspace::primary_for_task(conn, tid).unwrap().unwrap().root_path)
}

fn try_scan(
    conn: &Connection,
    tid: i64,
) -> xingji_lib::error::Result<xingji_lib::models::ScanResult> {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false)
}

fn scan(conn: &Connection, tid: i64) -> xingji_lib::models::ScanResult {
    try_scan(conn, tid).unwrap()
}

fn fid_by_rel(conn: &Connection, tid: i64, rel: &str) -> i64 {
    file::list_files(conn, tid, None, None, true)
        .unwrap()
        .into_iter()
        .find(|f| f.relative_path == rel)
        .unwrap_or_else(|| panic!("文件未登记：{rel}"))
        .id
}

fn doc_of(conn: &Connection, fid: i64) -> Option<i64> {
    conn.query_row(
        "SELECT document_id FROM physical_file WHERE id=?1",
        [fid],
        |r| r.get(0),
    )
    .unwrap()
}

fn pf_meta(conn: &Connection, fid: i64) -> (Option<String>, i64, String) {
    conn.query_row(
        "SELECT hash, generated_copy, source FROM physical_file WHERE id=?1",
        [fid],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .unwrap()
}

fn version_count(conn: &Connection, doc: i64) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM version WHERE document_id=?1", [doc], |r| r.get(0))
        .unwrap()
}

// ① 快照目录不可写（CAS 写盘失败）→ physical_file.hash 不推进；修复后重扫补快照。
#[test]
fn snapshot_failure_keeps_old_hash_and_rescan_catches_up() {
    let (conn, _root) = setup();
    let t = mk(&conn, "快照失败可补");
    let w = ws_path(&conn, t.id);
    let dir = w.join("03-过程材料");
    let f = dir.join("报告.txt");
    std::fs::write(&f, "第一版").unwrap();

    let r1 = scan(&conn, t.id);
    assert_eq!((r1.added, r1.snapshotted), (1, 1));
    let fid = fid_by_rel(&conn, t.id, "03-过程材料/报告.txt");
    let doc = doc_of(&conn, fid).expect("新文件应自动建文档");
    let hash1 = cas::hash_file(&f).unwrap();
    let v1_id: i64 = conn
        .query_row("SELECT current_version_id FROM document WHERE id=?1", [doc], |r| r.get(0))
        .unwrap();

    // 修改已有文件 + 新增文件；snapshotDir 指向「普通文件下面的子路径」→ 建目录/写盘必失败
    std::fs::write(&f, "第二版-更长内容").unwrap();
    let new_f = dir.join("新增.txt");
    std::fs::write(&new_f, "新增内容").unwrap();
    let hash2 = cas::hash_file(&f).unwrap();
    assert_ne!(hash1, hash2);
    let blocker = tempdir().unwrap().keep().join("blocker");
    std::fs::write(&blocker, "not a directory").unwrap();
    let bad_snap = blocker.join("snap");
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &bad_snap.to_string_lossy()).unwrap();

    let failed = try_scan(&conn, t.id);
    assert!(failed.is_err(), "快照目录不可写时扫描应报错（不 panic）: {failed:?}");

    // 关键：失败回滚，旧 hash 不推进、版本/当前版本不变、新文件不留下半成品记录
    assert_eq!(
        pf_meta(&conn, fid).0.as_deref(),
        Some(hash1.as_str()),
        "失败后 physical_file.hash 必须保持旧值，下次扫描才能检出内容变化"
    );
    assert_eq!(version_count(&conn, doc), 1, "失败不应新增版本");
    let cur: i64 = conn
        .query_row("SELECT current_version_id FROM document WHERE id=?1", [doc], |r| r.get(0))
        .unwrap();
    assert_eq!(cur, v1_id);
    assert!(
        file::list_files(&conn, t.id, None, None, true)
            .unwrap()
            .iter()
            .all(|x| !x.relative_path.ends_with("新增.txt")),
        "失败的新文件不应留下 physical_file 半成品记录"
    );

    // 修复 snapshotDir → 重扫：两个文件都补出快照，旧文件追加第二版并推进 hash
    let good_snap = tempdir().unwrap().keep();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &good_snap.to_string_lossy()).unwrap();
    let r2 = scan(&conn, t.id);
    assert_eq!(r2.updated, 1, "修复后旧文件应识别为 updated");
    assert_eq!(r2.added, 1, "修复后新文件应识别为 added");
    assert_eq!(r2.snapshotted, 2, "修复后两个文件都应补出快照");
    assert_eq!(pf_meta(&conn, fid).0.as_deref(), Some(hash2.as_str()));
    assert!(cas::blob_exists(&conn, &hash2).unwrap(), "补出的 blob 应已登记");
    let v2 = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(v2.len(), 2, "补扫应追加第二版快照");
    assert_eq!(v2.iter().filter(|v| v.blob_hash == hash2).count(), 1);

    let new_fid = fid_by_rel(&conn, t.id, "03-过程材料/新增.txt");
    let new_doc = doc_of(&conn, new_fid).expect("新增文件补扫后应建文档");
    assert_eq!(version_count(&conn, new_doc), 1, "新增文件应有初始版本");
    let new_hash: Option<String> = conn
        .query_row("SELECT hash FROM physical_file WHERE id=?1", [new_fid], |r| r.get(0))
        .unwrap();
    assert_eq!(new_hash.as_deref(), Some(cas::hash_file(&new_f).unwrap().as_str()));
}

// ① 补充：CAS 成功但「建版本」失败 → 同一事务回滚 physical_file.hash / snapshot_blob / 版本 / current_version_id。
#[test]
fn version_insert_failure_rolls_back_physical_file_and_blob() {
    let (conn, _root) = setup();
    let t = mk(&conn, "事务回滚");
    let w = ws_path(&conn, t.id);
    let f = w.join("03-过程材料").join("事务.txt");
    std::fs::write(&f, "事务-第一版").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_rel(&conn, t.id, "03-过程材料/事务.txt");
    let doc = doc_of(&conn, fid).unwrap();
    let hash1 = cas::hash_file(&f).unwrap();
    let v1_id: i64 = conn
        .query_row("SELECT current_version_id FROM document WHERE id=?1", [doc], |r| r.get(0))
        .unwrap();

    std::fs::write(&f, "事务-第二版内容").unwrap();
    let hash2 = cas::hash_file(&f).unwrap();
    // 让 record_snapshot 的 version INSERT 失败（trigger='scan'），验证 physical_file 更新一起回滚
    conn.execute(
        "CREATE TRIGGER simulate_version_fail BEFORE INSERT ON version \
         WHEN NEW.trigger = 'scan' BEGIN SELECT RAISE(ABORT, 'simulated version insert failure'); END;",
        [],
    )
    .unwrap();

    let failed = try_scan(&conn, t.id);
    assert!(failed.is_err(), "版本写入失败应使扫描报错: {failed:?}");
    assert_eq!(
        pf_meta(&conn, fid).0.as_deref(),
        Some(hash1.as_str()),
        "版本写入失败必须回滚 physical_file.hash"
    );
    assert_eq!(version_count(&conn, doc), 1, "失败不应留下半成品版本");
    assert!(!cas::blob_exists(&conn, &hash2).unwrap(), "失败事务登记的 snapshot_blob 行应回滚");
    let cur: i64 = conn
        .query_row("SELECT current_version_id FROM document WHERE id=?1", [doc], |r| r.get(0))
        .unwrap();
    assert_eq!(cur, v1_id, "current_version_id 不应指向不存在的版本");

    // 去掉故障后重扫：仍能识别内容变化并补出快照
    conn.execute("DROP TRIGGER simulate_version_fail;", []).unwrap();
    let r = scan(&conn, t.id);
    assert_eq!((r.updated, r.snapshotted), (1, 1));
    assert_eq!(pf_meta(&conn, fid).0.as_deref(), Some(hash2.as_str()));
    assert!(cas::blob_exists(&conn, &hash2).unwrap());
    let v = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(v.len(), 2);
    assert_eq!(v.iter().filter(|x| x.blob_hash == hash2).count(), 1);
}

// ② 用户命名的 `_v1` / `_V1.0` 文件仍自动版本化；generated_copy=1 的系统副本才跳过（与文件名无关）。
#[test]
fn user_v1_filenames_are_auto_versioned_but_generated_copy_is_skipped() {
    let (conn, _root) = setup();
    let t = mk(&conn, "v1 不误判");
    let w = ws_path(&conn, t.id);
    let dir = w.join("03-过程材料");
    // 迁移后 physical_file 具备 source 列
    let has_source = {
        let mut stmt = conn.prepare("PRAGMA table_info(physical_file)").unwrap();
        let names: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        names.iter().any(|n| n == "source")
    };
    assert!(has_source, "migration 0011 应为 physical_file 增加 source 列");

    // 用户正常命名 `报告_v1.docx`：首扫必须自动建文档 + 初始版本
    let f = dir.join("报告_v1.docx");
    std::fs::write(&f, "用户正文-初稿").unwrap();
    let r1 = scan(&conn, t.id);
    assert_eq!((r1.added, r1.snapshotted), (1, 1), "用户 _v1 文件必须自动版本化");
    let fid = fid_by_rel(&conn, t.id, "03-过程材料/报告_v1.docx");
    let doc = doc_of(&conn, fid).expect("_v1 用户文件应自动获得单文件文档");
    let (hash1, gc1, src1) = pf_meta(&conn, fid);
    assert_eq!(gc1, 0);
    assert_eq!(src1, "USER_CREATED", "scan 新文件来源应为 USER_CREATED");
    assert_eq!(version_count(&conn, doc), 1);
    let v1_label = version::list_versions(&conn, doc, None).unwrap()[0].label.clone();
    assert_eq!(v1_label, Some(format!("{}_v1", chrono::Local::now().format("%Y-%m-%d"))));

    // 修改后继续自动版本化（旧启发式会因 `_v1` 文件名跳过）
    std::fs::write(&f, "用户正文-二稿").unwrap();
    let r2 = scan(&conn, t.id);
    assert_eq!((r2.updated, r2.snapshotted), (1, 1), "用户 _v1 文件修改后仍应自动版本化");
    assert_eq!(version_count(&conn, doc), 2);
    assert_ne!(hash1.as_deref(), Some(cas::hash_file(&f).unwrap().as_str()));

    // 用户命名 `_V1.0` 同样不被误跳过
    let f2 = dir.join("说明_V1.0.md");
    std::fs::write(&f2, "带版本号名字的说明").unwrap();
    let r3 = scan(&conn, t.id);
    assert_eq!(r3.snapshotted, 1, "_V1.0 用户文件也必须自动版本化");
    let fid2 = fid_by_rel(&conn, t.id, "03-过程材料/说明_V1.0.md");
    let doc2 = doc_of(&conn, fid2).expect("_V1.0 用户文件应自动建文档");
    assert_eq!(version_count(&conn, doc2), 1);

    // 另测 99-历史版本/ 仍跳过自动版本化
    let hist = w.join("99-历史版本").join("旧稿_v1.txt");
    std::fs::create_dir_all(hist.parent().unwrap()).unwrap();
    std::fs::write(&hist, "历史目录内容").unwrap();
    let r_hist = scan(&conn, t.id);
    assert_eq!(r_hist.snapshotted, 0, "99-历史版本/ 仍应跳过自动版本化");
    let hist_fid = fid_by_rel(&conn, t.id, "99-历史版本/旧稿_v1.txt");
    assert!(doc_of(&conn, hist_fid).is_none());

    // 手动标签「定稿」生成的副本：文件名不含旧启发式的 `_v<N>`，唯一跳过依据是 generated_copy=1
    let mv = version::mark_version(&conn, doc, Some(fid), None, "定稿", None, None).unwrap();
    let gen = version::generate_version_file(&conn, mv.id).unwrap();
    assert_eq!(gen.file_name, "报告_v1_定稿.docx", "副本应生成在源文件目录");
    let gen_rel = format!("03-过程材料/{}", gen.file_name);
    let gen_fid = fid_by_rel(&conn, t.id, &gen_rel);
    let (_, ggc, gsrc) = pf_meta(&conn, gen_fid);
    assert_eq!(ggc, 1, "系统生成副本应有 generated_copy=1 标记");
    assert_eq!(gsrc, "SYSTEM_GENERATED", "系统生成副本来源应为 SYSTEM_GENERATED");
    assert!(doc_of(&conn, gen_fid).is_none(), "生成副本不应自动建文档");
    let docs_before: i64 = conn
        .query_row("SELECT COUNT(*) FROM document WHERE task_id=?1", [t.id], |r| r.get(0))
        .unwrap();
    let versions_before = version_count(&conn, doc);

    // 改动生成副本内容后重扫：仍跳过自动版本化（不建文档、不追加版本），仅登记新 hash
    std::fs::write(&gen.path, "生成副本被改动").unwrap();
    let r4 = scan(&conn, t.id);
    assert_eq!(r4.snapshotted, 0, "generated_copy=1 副本不得自动版本化");
    let docs_after: i64 = conn
        .query_row("SELECT COUNT(*) FROM document WHERE task_id=?1", [t.id], |r| r.get(0))
        .unwrap();
    assert_eq!(docs_after, docs_before, "生成副本不得新建文档");
    assert_eq!(version_count(&conn, doc), versions_before, "原文档版本链不应被副本影响");
    let (gh, ggc2, gsrc2) = pf_meta(&conn, gen_fid);
    assert_eq!(ggc2, 1, "重扫后 generated_copy 标记应保持");
    assert_eq!(gsrc2, "SYSTEM_GENERATED");
    assert!(doc_of(&conn, gen_fid).is_none(), "重扫后生成副本仍不归属文档");
    assert_eq!(
        gh,
        Some(cas::hash_file(std::path::Path::new(&gen.path)).unwrap()),
        "只登记不版本化：hash 应更新为副本新内容"
    );
}

// 迁移 0011：既有库升级只新增 source 列，既有行/哈希不变；生成副本回填 SYSTEM_GENERATED，其余 USER_CREATED。
#[test]
fn migration_0011_backfills_source_and_preserves_existing_rows() {
    let conn = Connection::open_in_memory().unwrap();
    // 模拟升级前的既有库：手工应用 0001..0010，再写入旧版 physical_file 行。
    for sql in db::MIGRATIONS.iter().take(10) {
        conn.execute_batch(sql).unwrap();
    }
    conn.execute_batch("PRAGMA user_version = 10;").unwrap();
    conn.execute("INSERT INTO task(code, title) VALUES ('T-OLD', '旧任务')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO workspace(task_id, root_path, mode) VALUES (1, '/tmp/legacy-root', 'primary')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO physical_file(workspace_id, relative_path, hash, size, state, generated_copy) \
         VALUES (1, '用户稿_v1.txt', 'h-user', 7, 'active', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO physical_file(workspace_id, relative_path, hash, size, state, generated_copy) \
         VALUES (1, '用户稿_V0.2.txt', 'h-gen', 6, 'active', 1)",
        [],
    )
    .unwrap();

    db::migrate(&conn).unwrap();
    let uv: i64 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
    assert!(uv >= 11, "迁移后 user_version 应至少为 11，实得 {uv}");

    let rows: Vec<(String, String, i64, String, String)> = {
        let mut stmt = conn
            .prepare("SELECT relative_path, hash, generated_copy, source, state FROM physical_file ORDER BY id")
            .unwrap();
        let r = stmt
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .unwrap();
        r.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    assert_eq!(rows.len(), 2, "既有行不应丢失");
    assert_eq!(rows[0].0, "用户稿_v1.txt");
    assert_eq!(rows[0].1, "h-user", "既有 hash 不应被迁移改动");
    assert_eq!(rows[0].2, 0);
    assert_eq!(rows[0].3, "USER_CREATED", "既有用户文件默认来源 USER_CREATED");
    assert_eq!(rows[0].4, "active");
    assert_eq!(rows[1].0, "用户稿_V0.2.txt");
    assert_eq!(rows[1].1, "h-gen", "既有 hash 不应被迁移改动");
    assert_eq!(rows[1].2, 1, "既有 generated_copy 标记不应被迁移改动");
    assert_eq!(rows[1].3, "SYSTEM_GENERATED", "既有生成副本应回填 SYSTEM_GENERATED");

    // 已是最新版本 → migrate 幂等，不重复 ALTER
    db::migrate(&conn).unwrap();
}

// ③ save_as：默认唯一名、连续恢复不覆盖、显式已存在目标报校验错误、显式新路径可另存。
#[test]
fn save_as_unique_names_never_overwrite_existing_files() {
    let (conn, _root) = setup();
    let t = mk(&conn, "恢复不覆盖");
    let w = ws_path(&conn, t.id);
    let dir = w.join("03-过程材料");
    let f = dir.join("报告.txt");
    std::fs::write(&f, "初稿").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_rel(&conn, t.id, "03-过程材料/报告.txt");
    let doc = doc_of(&conn, fid).unwrap();
    std::fs::write(&f, "二稿正文").unwrap();
    scan(&conn, t.id);
    // 关键版本 V0.2（当前内容）— 默认另存名示例：报告（恢复-V0.2）.txt
    let mv = version::mark_version(&conn, doc, Some(fid), None, "V0.2", None, None).unwrap();

    // 第一次默认 save_as
    let r1 = version::restore_version(&conn, mv.id, "save_as", None).unwrap();
    let p1 = dir.join("报告（恢复-V0.2）.txt");
    assert_eq!(PathBuf::from(&r1.path), p1);
    assert_eq!(r1.hash, mv.blob_hash);
    assert_eq!(std::fs::read_to_string(&p1).unwrap(), "二稿正文");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "二稿正文", "原工作文件不应被改动");
    // 登记为 USER_SAVE_AS、归属同一逻辑文档（不新建文档）
    let (p1_doc, p1_gc, p1_src): (Option<i64>, i64, String) = conn
        .query_row(
            "SELECT document_id, generated_copy, source FROM physical_file WHERE workspace_id=?1 AND relative_path=?2",
            (workspace::primary_for_task(&conn, t.id).unwrap().unwrap().id, "03-过程材料/报告（恢复-V0.2）.txt"),
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(p1_doc, Some(doc));
    assert_eq!(p1_gc, 0);
    assert_eq!(p1_src, "USER_SAVE_AS");

    // 恢复后重扫：已登记的恢复副本 hash 一致，不应被当成新文件再自动建文档/版本
    let s_after_first = scan(&conn, t.id);
    assert_eq!(s_after_first.added, 0, "恢复副本已登记，重扫不应视为新增");
    assert_eq!(s_after_first.snapshotted, 0, "恢复副本重扫不应再自动版本化");

    // 用户改动第一次恢复出的副本，再连续恢复同一版本：旧恢复文件不得被覆盖
    std::fs::write(&p1, "我编辑过第一次恢复副本").unwrap();
    let r2 = version::restore_version(&conn, mv.id, "save_as", None).unwrap();
    let p2 = dir.join("报告（恢复-V0.2-2）.txt");
    assert_eq!(PathBuf::from(&r2.path), p2);
    assert_ne!(r1.path, r2.path, "重复恢复必须得到不同路径");
    assert_eq!(std::fs::read_to_string(&p1).unwrap(), "我编辑过第一次恢复副本", "旧恢复文件不得被覆盖");
    assert_eq!(std::fs::read_to_string(&p2).unwrap(), "二稿正文");

    let r3 = version::restore_version(&conn, mv.id, "save_as", None).unwrap();
    let p3 = dir.join("报告（恢复-V0.2-3）.txt");
    assert_eq!(PathBuf::from(&r3.path), p3);
    assert_eq!(std::fs::read_to_string(&p1).unwrap(), "我编辑过第一次恢复副本");
    assert_eq!(std::fs::read_to_string(&p2).unwrap(), "二稿正文");
    assert_eq!(std::fs::read_to_string(&p3).unwrap(), "二稿正文");

    // 显式 targetPath 已存在 → 清晰 Validation 错误，且不覆盖
    let err = version::restore_version(&conn, mv.id, "save_as", Some(p1.to_str().unwrap())).unwrap_err();
    assert!(
        matches!(err, xingji_lib::error::AppError::Validation(_)),
        "显式已存在目标应返回校验错误，实得: {err:?}"
    );
    assert!(err.to_string().contains("已存在"), "错误信息应清晰说明目标已存在: {err}");
    assert_eq!(std::fs::read_to_string(&p1).unwrap(), "我编辑过第一次恢复副本");

    // 显式新路径 → 可以另存；之后同一路径再另存 → 报错且不覆盖
    let explicit = w.join("04-正式成果").join("归档副本.txt");
    let r4 = version::restore_version(&conn, mv.id, "save_as", Some(explicit.to_str().unwrap())).unwrap();
    assert_eq!(PathBuf::from(&r4.path), explicit);
    assert_eq!(std::fs::read_to_string(&explicit).unwrap(), "二稿正文");
    std::fs::write(&explicit, "显式路径已被用户改动").unwrap();
    let err2 = version::restore_version(&conn, mv.id, "save_as", Some(explicit.to_str().unwrap())).unwrap_err();
    assert!(matches!(err2, xingji_lib::error::AppError::Validation(_)), "err: {err2:?}");
    assert!(err2.to_string().contains("已存在"));
    assert_eq!(std::fs::read_to_string(&explicit).unwrap(), "显式路径已被用户改动");

    // 未留下临时文件
    let leftovers: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains("xingji-"))
        .collect();
    assert!(leftovers.is_empty(), "不应残留临时文件: {leftovers:?}");
}

// ④ overwrite 仍正常：原子替换、先存当前快照、同步 physical_file；损坏 blob 时失败且原文件可用。
#[test]
fn overwrite_restore_still_atomically_replaces_and_keeps_current_snapshot() {
    let (conn, _root) = setup();
    let t = mk(&conn, "覆盖恢复仍正常");
    let w = ws_path(&conn, t.id);
    let dir = w.join("03-过程材料");
    let f = dir.join("报告.txt");
    std::fs::write(&f, "第一版内容").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_rel(&conn, t.id, "03-过程材料/报告.txt");
    let doc = doc_of(&conn, fid).unwrap();
    let v1 = version::list_versions(&conn, doc, None).unwrap().remove(0);

    std::fs::write(&f, "第二版当前内容").unwrap();
    scan(&conn, t.id);
    let v2_hash = cas::hash_file(&f).unwrap();
    let before_count = version_count(&conn, doc);

    let r = version::restore_version(&conn, v1.id, "overwrite", None).unwrap();
    assert_eq!(r.hash, v1.blob_hash);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第一版内容");
    assert_eq!(cas::hash_file(&f).unwrap(), v1.blob_hash, "overwrite 应原子替换为旧版本内容");

    // 覆盖前先存当前快照（before-restore），且恢复版本成为当前版本
    // 新增两条：before-restore 快照（保留覆盖前内容）+ restore 恢复版本。
    let after = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(after.len() as i64, before_count + 2);
    assert!(
        after
            .iter()
            .any(|v| v.trigger.as_deref() == Some("before-restore") && v.blob_hash == v2_hash),
        "overwrite 前应保留当前内容快照"
    );
    assert!(
        after
            .iter()
            .any(|v| v.trigger.as_deref() == Some("restore") && v.restored_from == Some(v1.id)),
        "应生成指向被恢复版本的 restore 记录"
    );
    let cur: i64 = conn
        .query_row("SELECT current_version_id FROM document WHERE id=?1", [doc], |r| r.get(0))
        .unwrap();
    assert_eq!(cur, r.new_version_id);

    // physical_file 同步：hash 与磁盘一致、source=RESTORED；重扫不应把恢复误判为新修改
    let (h, src) = {
        let (h, _, src) = pf_meta(&conn, fid);
        (h, src)
    };
    assert_eq!(h.as_deref(), Some(v1.blob_hash.as_str()));
    assert_eq!(src, "RESTORED");
    let s = scan(&conn, t.id);
    assert_eq!(s.added + s.updated, 0, "恢复后重扫不应再报 updated");
    assert_eq!(s.snapshotted, 0, "恢复后重扫不应重复补快照");

    // 失败路径：损坏 blob → overwrite 失败，原文件保持可用，且无临时文件残留
    std::fs::write(&f, "最新手工修改-必须保住").unwrap();
    let blob_path = cas::blob_storage_path(&conn, &v1.blob_hash).unwrap().unwrap();
    std::fs::write(&blob_path, "corrupted-blob").unwrap();
    let bad = version::restore_version(&conn, v1.id, "overwrite", None);
    assert!(bad.is_err(), "blob 校验失败时 overwrite 应报错: {bad:?}");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "最新手工修改-必须保住", "失败时原文件必须保持可用");

    let leftovers: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains("xingji-"))
        .collect();
    assert!(leftovers.is_empty(), "失败后不应残留临时文件: {leftovers:?}");
}

#[test]
fn legacy_hash_without_a_version_is_backfilled_once() {
    let conn = Connection::open_in_memory().unwrap();
    for sql in db::MIGRATIONS.iter().take(11) {
        conn.execute_batch(sql).unwrap();
    }
    conn.execute_batch("PRAGMA user_version = 11").unwrap();
    let root = tempdir().unwrap();
    let snapshots = tempdir().unwrap();
    let source = root.path().join("用户稿_V1.1.txt");
    std::fs::write(&source, "遗留文件").unwrap();
    config::ensure_defaults(&conn, &root.path().to_string_lossy(), &snapshots.path().to_string_lossy()).unwrap();
    conn.execute("INSERT INTO task(code, title) VALUES ('LEGACY-1', '升级回填')", []).unwrap();
    conn.execute(
        "INSERT INTO workspace(task_id, root_path, mode, status) VALUES (1, ?1, 'primary', 'active')",
        [root.path().to_string_lossy()],
    ).unwrap();
    conn.execute(
        "INSERT INTO physical_file(workspace_id, relative_path, hash, state) VALUES (1, ?1, ?2, 'active')",
        ("用户稿_V1.1.txt", cas::hash_file(&source).unwrap()),
    ).unwrap();

    db::migrate(&conn).unwrap();
    let first = file::scan_workspace_sync(&conn, 1, &mut |_| {}, &|| false).unwrap();
    assert_eq!((first.updated, first.snapshotted), (0, 1));
    let second = file::scan_workspace_sync(&conn, 1, &mut |_| {}, &|| false).unwrap();
    assert_eq!(second.snapshotted, 0);
}
