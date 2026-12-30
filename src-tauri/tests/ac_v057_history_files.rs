//! v0.5.7 历史版本实体文件：
//! 1) 保存/自动新版本后，旧版本自动落为「源目录/原文件名（去扩展名）/原文件名_版本标签.ext」；
//! 2) 既有逻辑版本可一键补齐（ensure_history_files），幂等、不覆盖用户同名文件、不影响版本链；
//! 3) 历史副本 generated_copy=1、document_id=NULL，扫描不再自动版本化，且进入文件中心目录树。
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

fn scan(conn: &Connection, tid: i64) -> xingji_lib::models::ScanResult {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, tid, &mut p, &|| false).unwrap()
}

fn fid_of(conn: &Connection, tid: i64, rel: &str) -> i64 {
    file::list_files(conn, tid, None, None, false)
        .unwrap()
        .into_iter()
        .find(|f| f.relative_path == rel)
        .unwrap()
        .id
}

fn doc_of(conn: &Connection, tid: i64, rel: &str) -> i64 {
    file::list_files(conn, tid, None, None, false)
        .unwrap()
        .into_iter()
        .find(|f| f.relative_path == rel)
        .unwrap()
        .document_id
        .expect("自动文档")
}

#[test]
fn auto_save_keeps_every_previous_version_findable_in_history_folder() {
    let (conn, _root) = setup();
    let t = mk(&conn, "历史文件自动留存");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("note.txt");
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let hist_dir = w.join("01-任务要求").join("note");

    std::fs::write(&f, "第一版").unwrap();
    scan(&conn, t.id);
    assert!(!hist_dir.exists(), "只有首版（当前=工作文件）时不需要历史副本");
    let rel = "01-任务要求/note.txt";
    let doc = doc_of(&conn, t.id, rel);

    std::fs::write(&f, "第二版-更长").unwrap();
    scan(&conn, t.id);
    let h1 = hist_dir.join(format!("note_{today}_v1.txt"));
    assert!(h1.exists(), "保存新版本后旧版应自动落为实体文件：{}", h1.display());
    assert_eq!(std::fs::read_to_string(&h1).unwrap(), "第一版");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第二版-更长", "当前工作文件为新版");

    std::fs::write(&f, "第三版").unwrap();
    scan(&conn, t.id);
    std::fs::write(&f, "第四版").unwrap();
    scan(&conn, t.id);
    // 所有旧版都在历史文件夹里，当前版=工作文件
    assert_eq!(std::fs::read_to_string(&hist_dir.join(format!("note_{today}_v1.txt"))).unwrap(), "第一版");
    assert_eq!(std::fs::read_to_string(&hist_dir.join(format!("note_{today}_v2.txt"))).unwrap(), "第二版-更长");
    assert_eq!(std::fs::read_to_string(&hist_dir.join(format!("note_{today}_v3.txt"))).unwrap(), "第三版");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "第四版");
    assert!(!hist_dir.join(format!("note_{today}_v4.txt")).exists(), "当前版不另存副本");

    // 文件中心：历史副本已登记、未归组；历史文件夹出现在目录树
    let all = file::list_files(&conn, t.id, None, None, false).unwrap();
    let hist_files: Vec<_> = all
        .iter()
        .filter(|x| x.relative_path.starts_with("01-任务要求/note/"))
        .collect();
    assert_eq!(hist_files.len(), 3, "3 个旧版历史实体文件应出现在文件列表：{hist_files:?}");
    assert!(hist_files.iter().all(|x| x.document_id.is_none()), "历史副本不归入逻辑文档");
    let folders = file::list_folders(&conn, t.id).unwrap();
    assert!(
        folders.iter().any(|x| x.path == "01-任务要求/note"),
        "历史文件夹应出现在目录树：{folders:?}"
    );

    // 全部标记 generated_copy=1；再次扫描不产生新版本、新文档
    let gen_cnt: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM physical_file WHERE generated_copy=1 AND relative_path LIKE '01-任务要求/note/%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(gen_cnt, 3);
    let before = version::list_versions(&conn, doc, None).unwrap().len();
    assert_eq!(before, 4);
    scan(&conn, t.id);
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 4, "历史副本不应被再次版本化");
    let docs: i64 = conn.query_row("SELECT COUNT(*) FROM document", [], |r| r.get(0)).unwrap();
    assert_eq!(docs, 1, "历史副本不应创建新逻辑文档");
}

#[test]
fn ensure_history_files_backfills_missing_history_and_is_idempotent() {
    let (conn, _root) = setup();
    let t = mk(&conn, "历史文件补齐");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("note.txt");
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let rel = "01-任务要求/note.txt";
    let hist_dir = w.join("01-任务要求").join("note");

    std::fs::write(&f, "第一版").unwrap();
    scan(&conn, t.id);
    let doc = doc_of(&conn, t.id, rel);
    // 仅首版 → 补齐为空操作
    let r0 = version::ensure_history_files(&conn, doc).unwrap();
    assert_eq!((r0.created, r0.existing, r0.skipped), (0, 0, 0));
    assert!(r0.folders.is_empty());
    assert!(!hist_dir.exists());

    std::fs::write(&f, "第二版").unwrap();
    scan(&conn, t.id);
    std::fs::write(&f, "第三版").unwrap();
    scan(&conn, t.id);
    // 模拟升级前已存在的逻辑版本：把自动落盘的历史目录删掉（版本 blob 仍在 CAS）
    std::fs::remove_dir_all(&hist_dir).unwrap();
    let r1 = version::ensure_history_files(&conn, doc).unwrap();
    assert_eq!((r1.created, r1.existing), (2, 0), "v1/v2 两个旧版应被补齐：{r1:?}");
    assert_eq!(r1.skipped, 0);
    assert_eq!(r1.folders.len(), 1);
    assert!(r1.folders[0].replace('\\', "/").ends_with("01-任务要求/note"), "folder: {:?}", r1.folders);
    assert_eq!(std::fs::read_to_string(hist_dir.join(format!("note_{today}_v1.txt"))).unwrap(), "第一版");
    assert_eq!(std::fs::read_to_string(hist_dir.join(format!("note_{today}_v2.txt"))).unwrap(), "第二版");
    assert!(!hist_dir.join(format!("note_{today}_v3.txt")).exists(), "当前版不生成历史副本");

    // 再补齐：幂等（existing=2，不重复写、不新增文件）
    let r2 = version::ensure_history_files(&conn, doc).unwrap();
    assert_eq!((r2.created, r2.existing), (0, 2));
    assert_eq!(std::fs::read_dir(&hist_dir).unwrap().count(), 2);

    // 版本链/文档数不变；补齐副本不自动版本化
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 3);
    scan(&conn, t.id);
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 3);
    let docs: i64 = conn.query_row("SELECT COUNT(*) FROM document", [], |r| r.get(0)).unwrap();
    assert_eq!(docs, 1);
    let gen: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM physical_file WHERE generated_copy=1 AND document_id IS NULL AND relative_path LIKE '01-任务要求/note/%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(gen, 2);

    // 不存在的文档 → 错误
    assert!(version::ensure_history_files(&conn, 999_999).is_err());
}

#[test]
fn ensure_history_copy_never_overwrites_user_file_with_same_name() {
    let (conn, _root) = setup();
    let t = mk(&conn, "历史文件同名冲突");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("note.txt");
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let rel = "01-任务要求/note.txt";
    let hist_dir = w.join("01-任务要求").join("note");

    std::fs::write(&f, "第一版").unwrap();
    scan(&conn, t.id);
    let doc = doc_of(&conn, t.id, rel);
    std::fs::write(&f, "第二版").unwrap();
    scan(&conn, t.id);
    // 清掉自动历史，放一个用户同名文件占位
    std::fs::remove_dir_all(&hist_dir).unwrap();
    std::fs::create_dir_all(&hist_dir).unwrap();
    let occupied = hist_dir.join(format!("note_{today}_v1.txt"));
    std::fs::write(&occupied, "用户自己放的文件").unwrap();

    let r = version::ensure_history_files(&conn, doc).unwrap();
    assert_eq!((r.created, r.existing), (1, 0), "同名不同内容 → 应写入 _2 后缀：{r:?}");
    assert_eq!(std::fs::read_to_string(&occupied).unwrap(), "用户自己放的文件", "绝不能覆盖用户同名文件");
    let alt = hist_dir.join(format!("note_{today}_v1_2.txt"));
    assert!(alt.exists(), "冲突时应生成 _2 后缀副本：{}", alt.display());
    assert_eq!(std::fs::read_to_string(&alt).unwrap(), "第一版");

    // 幂等：再次补齐复用 _2 副本
    let r2 = version::ensure_history_files(&conn, doc).unwrap();
    assert_eq!((r2.created, r2.existing), (0, 1));
    assert_eq!(std::fs::read_to_string(&occupied).unwrap(), "用户自己放的文件");
}

#[test]
fn ensure_history_copy_handles_manual_label_and_key_version() {
    let (conn, _root) = setup();
    let t = mk(&conn, "历史文件标签版");
    let w = ws_path(&conn, t.id);
    let f = w.join("01-任务要求").join("note.txt");
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let rel = "01-任务要求/note.txt";
    let hist_dir = w.join("01-任务要求").join("note");

    std::fs::write(&f, "第一版").unwrap();
    scan(&conn, t.id);
    let doc = doc_of(&conn, t.id, rel);
    let fid = fid_of(&conn, t.id, rel);
    std::fs::write(&f, "第二版").unwrap();
    scan(&conn, t.id);

    // 标记关键版本「定稿」：新增当前版本（内容=第二版，不带旧版副本来）
    let mv = version::mark_version(&conn, doc, Some(fid), None, "定稿", None, None).unwrap();
    assert!(mv.is_current);
    // 补齐：旧版 v1/v2 实体文件补齐（v1 已自动存在；v2 因新版本是手动标记的尚未落盘）
    let r = version::ensure_history_files(&conn, doc).unwrap();
    assert_eq!(r.created, 1, "手动标记新版本后，补齐应落盘 v2：{r:?}");
    assert!(hist_dir.join(format!("note_{today}_v2.txt")).exists());

    // 将「定稿」版本导出为具名历史文件 note_定稿.txt（幂等）
    let o = version::ensure_history_copy(&conn, mv.id).unwrap();
    assert!(o.path.ends_with("note_定稿.txt"), "path: {}", o.path);
    assert_eq!(std::fs::read_to_string(&o.path).unwrap(), "第二版");
    assert!(o.created);
    let o2 = version::ensure_history_copy(&conn, mv.id).unwrap();
    assert!(!o2.created, "同内容已存在应复用");
    assert_eq!(o2.path, o.path);

    // 版本链不变；导出副本不自动版本化
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 3);
    scan(&conn, t.id);
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 3);
}
