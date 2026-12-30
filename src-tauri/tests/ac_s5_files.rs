//! S5 纠正/新功能测试：自动版本修复（未归组/新文件）、move_file（保留归组+后缀+防穿越）、delete_file（记录/版本/blob/磁盘）。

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

fn scan(conn: &Connection, tid: i64) -> xingji_lib::models::ScanResult {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false).unwrap()
}

fn fid_by_name(conn: &Connection, tid: i64, name: &str) -> i64 {
    file::list_files(conn, tid, None, None, false).unwrap()
        .iter().find(|f| f.relative_path.ends_with(name)).unwrap().id
}

#[test]
fn auto_version_for_new_and_modified_ungrouped_file() {
    let (conn, _root) = setup();
    let t = mk(&conn, "自动版本");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("note.txt");

    // 新文件首扫 → 自动单文件文档 + 初始版本
    std::fs::write(&f, "第一版").unwrap();
    let r1 = scan(&conn, t.id);
    assert!(r1.snapshotted >= 1, "新文件应产生初始快照");
    let fid = fid_by_name(&conn, t.id, "note.txt");
    let pf = file::list_files(&conn, t.id, None, None, false).unwrap().into_iter().find(|x| x.id == fid).unwrap();
    let doc = pf.document_id.expect("未归组文件应自动获得单文件文档");
    let v1 = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(v1.len(), 1, "初始版本");
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    assert_eq!(v1[0].label, Some(format!("{today}_v1")), "自动版本应按 日期_v1 命名");
    // 文档标题=文件名
    let title: String = conn.query_row("SELECT title FROM document WHERE id=?1", [doc], |r| r.get(0)).unwrap();
    assert_eq!(title, "note.txt");

    // 修改未归组文件 → 自动产生新版本
    std::fs::write(&f, "第二版-更长").unwrap();
    let r2 = scan(&conn, t.id);
    assert!(r2.updated >= 1 && r2.snapshotted >= 1);
    let v2 = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(v2.len(), 2, "修改应追加版本链");
    assert_eq!(v2[0].label, Some(format!("{today}_v2")), "再次修改应为 日期_v2");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap()[0].file_id, Some(fid));

    // v0.5.7：保存（自动新版本）时自动把上一版落为历史实体文件 → 源目录/原文件名/ 文件夹
    let hist_dir = w.join("01-任务要求").join("note");
    let h1 = hist_dir.join(format!("note_{today}_v1.txt"));
    assert!(h1.exists(), "保存新版本后上一版应自动留存为历史实体文件：{}", h1.display());
    assert_eq!(std::fs::read_to_string(&h1).unwrap(), "第一版");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第二版-更长", "当前工作文件应更新为新版");
    let h1_row: (i64, Option<i64>) = conn
        .query_row(
            "SELECT generated_copy, document_id FROM physical_file WHERE workspace_id=?1 AND relative_path LIKE '%note/note_%_v1.txt'",
            [workspace::primary_for_task(&conn, t.id).unwrap().unwrap().id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(h1_row.0, 1, "历史实体文件应标记 generated_copy=1（不自动版本化）");
    assert!(h1_row.1.is_none(), "历史实体文件不应归入逻辑文档");
    // 99-历史版本 不再使用；历史文件夹出现在目录树里，用户能在文件中心找到
    assert!(!w.join("99-历史版本").exists(), "历史文件应放在源目录「原文件名」文件夹，而非 99-历史版本");
    let folders = file::list_folders(&conn, t.id).unwrap();
    assert!(
        folders.iter().any(|x| x.path == "01-任务要求/note"),
        "历史文件夹应出现在目录树：{folders:?}"
    );

    // 第三次修改：版本链递增到 v3，原文件更新为第三版；v2 也自动留存
    std::fs::write(&f, "第三版").unwrap();
    scan(&conn, t.id);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第三版");
    let v3 = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(v3.len(), 3, "第三次修改应再追加版本");
    assert_eq!(v3[0].label, Some(format!("{today}_v3")));
    let h2 = hist_dir.join(format!("note_{today}_v2.txt"));
    assert!(h2.exists(), "v2 应自动留存：{}", h2.display());
    assert_eq!(std::fs::read_to_string(&h2).unwrap(), "第二版-更长");
    assert_eq!(std::fs::read_to_string(&h1).unwrap(), "第一版", "v1 历史文件不应被覆盖");

    // 再扫描：历史实体文件不产生新版本、不改变版本链
    scan(&conn, t.id);
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 3, "历史实体文件不应被再次版本化");
}


/// task-27：手动「生成文件」——在源文件目录生成版本副本；上一版本的副本移入 99-历史版本；原文件不变；副本不自动版本化。
#[test]
fn generate_version_file_copies_version_and_moves_previous() {
    let (conn, _root) = setup();
    let t = mk(&conn, "版本文件");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("note.txt");
    std::fs::write(&f, "第一版").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_name(&conn, t.id, "note.txt");
    let doc = file::list_files(&conn, t.id, None, None, false)
        .unwrap()
        .into_iter()
        .find(|x| x.id == fid)
        .unwrap()
        .document_id
        .unwrap();
    // 三次修改 → v1/v2/v3
    std::fs::write(&f, "第二版-更长").unwrap();
    scan(&conn, t.id);
    std::fs::write(&f, "第三版").unwrap();
    scan(&conn, t.id);
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let versions = version::list_versions(&conn, doc, None).unwrap();
    assert_eq!(versions.len(), 3);
    let v3_id = versions[0].id;
    let v2_id = versions[1].id;
    let v1_id = versions[2].id;

    // 无上一版本（v1）→ 不允许生成（与前端「生成文件」按钮置灰一致）
    let e = version::generate_version_file(&conn, v1_id).unwrap_err();
    assert!(e.to_string().contains("没有上一版本"), "err: {e}");
    let p1 = w.join("01-任务要求").join(format!("note_{today}_v1.txt"));
    assert!(!p1.exists(), "无上一版本不应生成副本");

    // 生成 v2 副本：源目录出现 note_<日期>_v2.txt；上一版本 v1 无副本可移；原文件仍为第三版
    let r2 = version::generate_version_file(&conn, v2_id).unwrap();
    let p2 = w.join("01-任务要求").join(format!("note_{today}_v2.txt"));
    assert_eq!(r2.path, p2.to_string_lossy());
    assert_eq!(std::fs::read_to_string(&p2).unwrap(), "第二版-更长");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第三版");
    assert!(r2.previous_moved.is_none());

    // 生成 v3 副本：v3 副本生成；上一版 v2 副本移入根级 99-历史版本/；原文件不变
    let r3 = version::generate_version_file(&conn, v3_id).unwrap();
    let p3 = w.join("01-任务要求").join(format!("note_{today}_v3.txt"));
    assert!(p3.exists(), "v3 副本应生成在源文件目录");
    assert_eq!(std::fs::read_to_string(&p3).unwrap(), "第三版");
    assert!(!p2.exists(), "上一版本副本应移出工作目录");
    // 历史文件夹：源目录/原文件名（去扩展名）/上一版副本
    let moved = w
        .join("01-任务要求")
        .join("note")
        .join(format!("note_{today}_v2.txt"));
    assert!(moved.exists(), "上一版本副本应移入 01-任务要求/note/: {}", moved.display());
    assert_eq!(std::fs::read_to_string(&moved).unwrap(), "第二版-更长");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第三版", "原工作文件不变");
    assert!(
        r3.previous_moved
            .as_deref()
            .map(|p| p.ends_with(&format!("note_{today}_v2.txt")))
            .unwrap_or(false),
        "previousMoved 应指向移入历史目录的上一版本副本"
    );

    // 生成的副本不被自动版本化（只登记文件，不建文档/版本）
    let files = file::list_files(&conn, t.id, None, None, false).unwrap();
    let gen_file = files
        .iter()
        .find(|x| x.relative_path.ends_with(&format!("note_{today}_v3.txt")))
        .expect("生成副本应出现在文件列表");
    assert!(gen_file.document_id.is_none(), "生成副本不应自动建文档");
    // 移入历史文件夹的上一版副本同样只登记、不自动版本化
    let moved_file = files
        .iter()
        .find(|x| x.relative_path.ends_with(&format!("note/note_{today}_v2.txt")))
        .expect("历史副本应出现在文件列表");
    assert!(moved_file.document_id.is_none(), "历史副本不应自动建文档");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 3, "版本链不应被副本影响");
}

#[test]
fn generate_version_file_manual_label_not_auto_versioned() {
    let (conn, _root) = setup();
    let t = mk(&conn, "手动标签");
    let w = ws_path(&conn, t.id);
    let f = w.join("03-过程材料").join("报告.txt");
    std::fs::write(&f, "初稿").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_name(&conn, t.id, "报告.txt");
    let doc = file::list_files(&conn, t.id, None, None, false).unwrap().into_iter().find(|x| x.id == fid).unwrap().document_id.unwrap();
    // 手动标记关键版本 V0.4（文件名形似版本副本；跳过快照的依据是 generated_copy 标记，而非文件名）
    let mv = version::mark_version(&conn, doc, Some(fid), None, "V0.4", None, None).unwrap();
    let docs_before: i64 = conn.query_row("SELECT COUNT(*) FROM document WHERE task_id=?1", [t.id], |r| r.get(0)).unwrap();

    let r = version::generate_version_file(&conn, mv.id).unwrap();
    let copy = w.join("03-过程材料").join("报告_V0.4.txt");
    assert!(copy.exists(), "手动标签副本应生成在源文件目录");
    assert_eq!(r.file_name, "报告_V0.4.txt");
    assert_eq!(std::fs::read_to_string(&copy).unwrap(), "初稿");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "初稿", "原文件不变");

    // 副本不自动版本化：document_id=null，不新建文档
    let files = file::list_files(&conn, t.id, None, None, false).unwrap();
    let gen = files.iter().find(|x| x.relative_path == "03-过程材料/报告_V0.4.txt").expect("副本应登记");
    assert!(gen.document_id.is_none(), "手动标签副本不应自动建文档");
    let docs_after: i64 = conn.query_row("SELECT COUNT(*) FROM document WHERE task_id=?1", [t.id], |r| r.get(0)).unwrap();
    assert_eq!(docs_after, docs_before, "手动标签副本不应新建文档");

    // 内容不同再生成 → _2 后缀，仍不自动版本化
    std::fs::write(&copy, "不同内容").unwrap();
    let r2 = version::generate_version_file(&conn, mv.id).unwrap();
    assert_eq!(r2.file_name, "报告_V0.4_2.txt");
    assert!(w.join("03-过程材料").join("报告_V0.4_2.txt").exists());
    let files2 = file::list_files(&conn, t.id, None, None, false).unwrap();
    let gen2 = files2.iter().find(|x| x.relative_path == "03-过程材料/报告_V0.4_2.txt").expect("后缀副本应登记");
    assert!(gen2.document_id.is_none(), "冲突后缀副本不应自动建文档");
}

#[test]
fn move_file_preserves_grouping_suffix_and_validation() {
    let (conn, _root) = setup();
    let t = mk(&conn, "移动");
    let w = ws_path(&conn, t.id);
    std::fs::write(w.join("01-任务要求").join("a.txt"), "甲").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_name(&conn, t.id, "a.txt");
    let doc_before = file::list_files(&conn, t.id, None, None, false).unwrap().iter().find(|f| f.id == fid).unwrap().document_id;

    // 移动到 03-过程材料：保留归组（document_id 不变），磁盘移动，relativePath 更新
    let moved = file::move_file(&conn, fid, "03-过程材料").unwrap();
    assert_eq!(moved.relative_path, "03-过程材料/a.txt");
    assert_eq!(moved.folder, "03-过程材料");
    assert_eq!(moved.document_id, doc_before, "移动保留归组");
    assert!(w.join("03-过程材料").join("a.txt").exists());
    assert!(!w.join("01-任务要求").join("a.txt").exists());

    // 同名目标 → 编号后缀
    std::fs::write(w.join("02-参考资料").join("a.txt"), "乙").unwrap();
    scan(&conn, t.id);
    let fid2 = file::list_files(&conn, t.id, None, None, false).unwrap()
        .iter().find(|f| f.relative_path == "02-参考资料/a.txt").unwrap().id;
    let moved2 = file::move_file(&conn, fid2, "03-过程材料").unwrap();
    assert_eq!(moved2.relative_path, "03-过程材料/a-2.txt");
    assert!(w.join("03-过程材料").join("a-2.txt").exists());

    // 非法文件夹 / 穿越 → 拒绝
    assert!(file::move_file(&conn, fid, "05-非法").is_err());
    assert!(file::move_file(&conn, fid, "../逃逸").is_err());
    assert!(file::move_file(&conn, fid, "/etc").is_err());
}

#[test]
fn delete_file_removes_record_versions_blob_and_optional_local() {
    let (conn, _root) = setup();
    let t = mk(&conn, "删文件");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("del.txt");
    std::fs::write(&f, "待删内容").unwrap();
    scan(&conn, t.id);
    let fid = fid_by_name(&conn, t.id, "del.txt");
    let pf = file::list_files(&conn, t.id, None, None, false).unwrap().into_iter().find(|x| x.id == fid).unwrap();
    let doc = pf.document_id.unwrap();
    let hash = cas::hash_file(&f).unwrap();
    assert!(cas::blob_exists(&conn, &hash).unwrap());

    // deleteLocal=false：记录/版本/文档（空）/孤儿 blob 清理；磁盘文件保留
    let res = file::delete_file(&conn, fid, false).unwrap();
    assert!(res.deleted);
    assert!(!res.file_deleted);
    assert!(res.freed_blobs >= 1);
    assert!(file::list_files(&conn, t.id, None, None, false).unwrap().iter().all(|x| x.id != fid));
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 0);
    let doc_count: i64 = conn.query_row("SELECT COUNT(*) FROM document WHERE id=?1", [doc], |r| r.get(0)).unwrap();
    assert_eq!(doc_count, 0, "文档变空应移除");
    assert!(!cas::blob_exists(&conn, &hash).unwrap(), "孤儿 blob 清理");
    assert!(f.exists(), "deleteLocal=false 磁盘文件保留");

    // deleteLocal=true：磁盘文件移回收站
    let f2 = w.join("01-任务要求").join("del2.txt");
    std::fs::write(&f2, "另一个").unwrap();
    scan(&conn, t.id);
    let fid2 = fid_by_name(&conn, t.id, "del2.txt");
    let res2 = file::delete_file(&conn, fid2, true).unwrap();
    assert!(res2.deleted && res2.file_deleted);
    assert!(!f2.exists(), "deleteLocal=true 磁盘文件应删除");
}

/// V0.3 语义更新：文件名带 `_v1` / `_V1.0` 的用户文件不再被误判为生成副本，仍应自动版本化；
/// 只有带 generated_copy=1 标记的系统生成副本才跳过。
#[test]
fn user_file_with_version_like_name_still_auto_versions() {
    let (conn, _root) = setup();
    let t = mk(&conn, "v1 用户文件");
    let w = ws_path(&conn, t.id);
    let f = w.join("03-过程材料").join("报告_v1.docx");
    std::fs::write(&f, "用户初稿").unwrap();

    let r1 = scan(&conn, t.id);
    assert_eq!((r1.added, r1.snapshotted), (1, 1), "用户 _v1 文件应自动版本化");
    let fid = fid_by_name(&conn, t.id, "报告_v1.docx");
    let pf = file::list_files(&conn, t.id, None, None, false)
        .unwrap()
        .into_iter()
        .find(|x| x.id == fid)
        .unwrap();
    let doc = pf.document_id.expect("应自动建立单文件文档");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 1);

    // 修改后再扫：继续追加版本
    std::fs::write(&f, "用户二稿-更长").unwrap();
    let r2 = scan(&conn, t.id);
    assert_eq!((r2.updated, r2.snapshotted), (1, 1), "用户 _v1 文件修改后仍应自动版本化");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 2);

    // 手动生成副本（generated_copy=1）才跳过：即使文件名不含 _vN 也不自动版本化
    let mv = version::mark_version(&conn, doc, Some(fid), None, "定稿", None, None).unwrap();
    let gen = version::generate_version_file(&conn, mv.id).unwrap();
    let gen_fid = fid_by_name(&conn, t.id, &gen.file_name);
    let gen_row: (i64, Option<i64>) = conn
        .query_row(
            "SELECT generated_copy, document_id FROM physical_file WHERE id=?1",
            [gen_fid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(gen_row.0, 1, "生成副本应带 generated_copy=1");
    assert!(gen_row.1.is_none(), "生成副本不应自动建文档");
    let versions_before = version::list_versions(&conn, doc, None).unwrap().len();
    std::fs::write(&gen.path, "副本内容被改").unwrap();
    assert_eq!(scan(&conn, t.id).snapshotted, 0, "generated_copy 副本应跳过自动版本化");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), versions_before);
}
