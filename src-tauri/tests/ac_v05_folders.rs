//! v0.5.3（task-64）自定义文件夹验收：
//! - list_folders：真实目录（自定义 / 嵌套 / 空目录）、计数（含 missing，与 includeMissing=true 一致）、
//!   跳过隐藏目录 / 99-历史版本 / 快照目录、01~04 自然在前且排序稳定；
//! - create_folder：根下 / 父目录嵌套、名称与 parent 安全校验、冲突；
//! - move_file：可移到任意已存在目录（自定义 / 嵌套），保留归组、同名后缀、同目录幂等，拒绝穿越/越界/历史目录；
//! - create_file：可建到自定义 / 嵌套目录，建后可被扫描入库并生成初始版本；
//! - list_files：folder 过滤按「完整路径 + /」前缀，`2027` 不误匹配 `2027年/…`，支持嵌套。
//!
//! 仅使用跨平台 API（Windows regression 列表中运行）。

use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, FolderInfo, Progress};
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
        CreateTaskInput { title: title.into(), folder_strategy: Some("auto".into()), ..Default::default() },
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

fn paths(folders: &[FolderInfo]) -> Vec<String> {
    folders.iter().map(|f| f.path.clone()).collect()
}

fn find<'a>(folders: &'a [FolderInfo], path: &str) -> &'a FolderInfo {
    folders
        .iter()
        .find(|f| f.path == path)
        .unwrap_or_else(|| panic!("未找到目录 {path}；实际：{:?}", paths(folders)))
}

#[test]
fn list_folders_lists_real_custom_nested_empty_and_skips_hidden_history_snapshot() {
    let (conn, _root) = setup();
    let t = mk(&conn, "自定义目录树");
    let w = ws_path(&conn, t.id);

    // 真实目录：空自定义 / 嵌套 / 空子目录 / 前缀碰撞目录 / 通配符字符目录 / 隐藏 / 历史
    std::fs::create_dir_all(w.join("自定义目录").join("子目录")).unwrap();
    std::fs::create_dir_all(w.join("自定义目录").join("空子目录")).unwrap();
    std::fs::create_dir_all(w.join("空目录")).unwrap();
    std::fs::create_dir_all(w.join("2027")).unwrap();
    std::fs::create_dir_all(w.join("2027年")).unwrap();
    std::fs::create_dir_all(w.join("100%_资料")).unwrap();
    std::fs::create_dir_all(w.join(".hidden")).unwrap();
    std::fs::create_dir_all(w.join("99-历史版本")).unwrap();

    std::fs::write(w.join("01-任务要求").join("a.txt"), "甲").unwrap();
    std::fs::write(w.join("自定义目录").join("root-note.md"), "顶层").unwrap();
    std::fs::write(w.join("自定义目录").join("子目录").join("deep.md"), "嵌套").unwrap();
    std::fs::write(w.join("2027").join("root.txt"), "2027").unwrap();
    std::fs::write(w.join("2027年").join("same.txt"), "2027年").unwrap();
    std::fs::write(w.join("100%_资料").join("pct.txt"), "%").unwrap();
    std::fs::write(w.join(".hidden").join("secret.txt"), "hidden").unwrap();
    std::fs::write(w.join("99-历史版本").join("old.txt"), "history").unwrap();
    scan(&conn, t.id);

    // 快照目录位于工作目录内时，同样不入目录树
    let snap = w.join("snapshots");
    std::fs::create_dir_all(&snap).unwrap();
    std::fs::write(snap.join("blob.bin"), b"blob").unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snap.to_string_lossy()).unwrap();

    let folders = file::list_folders(&conn, t.id).unwrap();
    let ps = paths(&folders);

    // 01~04 自然在前；其余按名；父目录在子目录前
    assert_eq!(
        ps[..4].to_vec(),
        vec!["01-任务要求", "02-参考资料", "03-过程材料", "04-正式成果"],
        "模板目录应自然排在最前"
    );
    let pos = |p: &str| ps.iter().position(|x| x == p).unwrap_or_else(|| panic!("缺目录 {p}：{ps:?}"));
    assert!(pos("01-任务要求") < pos("02-参考资料"));
    assert!(pos("02-参考资料") < pos("03-过程材料"));
    assert!(pos("03-过程材料") < pos("04-正式成果"));
    assert!(pos("04-正式成果") < pos("100%_资料"));
    assert!(pos("100%_资料") < pos("2027"));
    assert!(pos("2027") < pos("2027年"));
    assert!(pos("自定义目录") < pos("自定义目录/子目录"));

    // 含空目录与嵌套空目录
    for p in [
        "自定义目录",
        "自定义目录/子目录",
        "自定义目录/空子目录",
        "空目录",
        "2027",
        "2027年",
        "100%_资料",
    ] {
        assert!(ps.contains(&p.to_string()), "应列出真实目录 {p}：{ps:?}");
    }
    // 隐藏 / 历史 / 快照目录不列出；也不列出目录内嵌套的隐藏目录
    assert!(!ps.iter().any(|p| p.starts_with(".hidden")), "隐藏目录不应入树：{ps:?}");
    assert!(!ps.iter().any(|p| p.starts_with("99-历史版本")), "99-历史版本不应入树：{ps:?}");
    assert!(!ps.iter().any(|p| p.starts_with("snapshots")), "快照目录不应入树：{ps:?}");
    std::fs::create_dir_all(w.join("自定义目录").join(".cache")).unwrap();
    let folders2 = file::list_folders(&conn, t.id).unwrap();
    assert!(!paths(&folders2).iter().any(|p| p.contains(".cache")));

    // 字段：name/depth/count
    let custom = find(&folders, "自定义目录");
    assert_eq!(custom.name, "自定义目录");
    assert_eq!(custom.depth, 0);
    assert_eq!(custom.count, 2, "含子孙文件数（root-note.md + 子目录/deep.md）");
    let deep = find(&folders, "自定义目录/子目录");
    assert_eq!(deep.name, "子目录");
    assert_eq!(deep.depth, 1);
    assert_eq!(deep.count, 1);
    let empty = find(&folders, "自定义目录/空子目录");
    assert_eq!(empty.count, 0);
    assert_eq!(empty.depth, 1);
    assert_eq!(find(&folders, "空目录").count, 0);
    assert_eq!(find(&folders, "01-任务要求").count, 1);
    assert_eq!(find(&folders, "02-参考资料").count, 0);
    assert_eq!(find(&folders, "2027").count, 1);
    assert_eq!(find(&folders, "2027年").count, 1);
    assert_eq!(find(&folders, "100%_资料").count, 1);

    // 计数与文件表 includeMissing=true 一致：磁盘删除 + 扫描标 missing 后仍计数
    std::fs::remove_file(w.join("2027").join("root.txt")).unwrap();
    scan(&conn, t.id);
    let missing = file::list_files(&conn, t.id, Some("2027"), None, true).unwrap();
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0].state, xingji_lib::models::FileState::Missing);
    let folders3 = file::list_folders(&conn, t.id).unwrap();
    assert_eq!(find(&folders3, "2027").count, 1, "missing 记录仍计入目录计数");
    // 再次调用顺序稳定
    assert_eq!(paths(&file::list_folders(&conn, t.id).unwrap()), paths(&folders3));
}

#[test]
fn list_folders_without_workspace_or_root_is_empty() {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    // 未绑定工作目录的任务：返回空列表（不报错）
    let none_task = task::create_task(
        &conn,
        CreateTaskInput {
            title: "未绑定".into(),
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task;
    assert!(file::list_folders(&conn, none_task.id).unwrap().is_empty());

    // 工作目录被删除后同样返回空列表
    let t = mk(&conn, "无目录");
    let w = ws_path(&conn, t.id);
    std::fs::remove_dir_all(&w).unwrap();
    assert!(file::list_folders(&conn, t.id).unwrap().is_empty());
}

#[test]
fn create_folder_root_and_nested_with_validation_and_conflict() {
    let (conn, _root) = setup();
    let t = mk(&conn, "新建文件夹");
    let w = ws_path(&conn, t.id);

    // 根下新建：名称 trim；返回 FolderInfo 且磁盘存在
    let top = file::create_folder(&conn, t.id, None, "  自定义目录").unwrap();
    assert_eq!(top.path, "自定义目录");
    assert_eq!(top.name, "自定义目录");
    assert_eq!(top.depth, 0);
    assert_eq!(top.count, 0);
    assert!(w.join("自定义目录").is_dir());

    // 嵌套：parent=已有文件夹 → depth 递增
    let child = file::create_folder(&conn, t.id, Some("自定义目录"), "子目录").unwrap();
    assert_eq!(child.path, "自定义目录/子目录");
    assert_eq!(child.name, "子目录");
    assert_eq!(child.depth, 1);
    assert!(w.join("自定义目录").join("子目录").is_dir());
    let grand = file::create_folder(&conn, t.id, Some("自定义目录/子目录"), "第三层").unwrap();
    assert_eq!(grand.path, "自定义目录/子目录/第三层");
    assert_eq!(grand.depth, 2);

    // 也可在模板目录下嵌套
    let nested_in_template = file::create_folder(&conn, t.id, Some("03-过程材料"), "附件").unwrap();
    assert_eq!(nested_in_template.path, "03-过程材料/附件");
    assert_eq!(nested_in_template.depth, 1);

    // 已存在 → CONFLICT（含模板目录同名）
    let dup = file::create_folder(&conn, t.id, None, "自定义目录").unwrap_err();
    assert_eq!(dup.error_code(), "CONFLICT");
    let dup_tpl = file::create_folder(&conn, t.id, None, "01-任务要求").unwrap_err();
    assert_eq!(dup_tpl.error_code(), "CONFLICT");

    // 名称校验
    for bad in [
        "", "   ", ".", "..", "a/b", "a\\b", "bad:name", "bad?name", "bad*name", "bad<name>",
        "bad|name", "bad\"name", "结尾点.", "结尾空格 ", "99-历史版本", ".hidden", "a\u{0007}b",
        "a\tb",
    ] {
        let e = file::create_folder(&conn, t.id, None, bad).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "非法名称应拒绝：{bad:?}");
    }
    assert!(!w.join("bad:name").exists());

    // parent 校验：不存在 / 穿越 / 绝对路径 / 隐藏 / 历史 / 指向文件
    for bad_parent in [
        "不存在的父目录",
        "../逃逸",
        "自定义目录/../../逃逸",
        "/etc",
        "\\windows",
        ".hidden",
        "99-历史版本",
        "自定义目录/.",
        "自定义目录//子目录",
    ] {
        let e = file::create_folder(&conn, t.id, Some(bad_parent), "x").unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "非法 parent 应拒绝：{bad_parent:?}");
    }
    assert!(!w.parent().unwrap().join("逃逸").exists(), "穿越不应在 root 外创建目录");
    // parent 不能是文件
    std::fs::write(w.join("03-过程材料").join("是一个文件.txt"), "x").unwrap();
    let e = file::create_folder(&conn, t.id, Some("03-过程材料/是一个文件.txt"), "x").unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");

    // 文件夹列表随之更新（新建后可被列出）
    let folders = file::list_folders(&conn, t.id).unwrap();
    let ps = paths(&folders);
    for expected in [
        "自定义目录",
        "自定义目录/子目录",
        "自定义目录/子目录/第三层",
        "03-过程材料/附件",
    ] {
        assert!(ps.contains(&expected.to_string()), "新目录应可列出：{expected} / {ps:?}");
    }
}

#[test]
fn move_file_to_custom_and_nested_keeps_grouping_suffix_and_idempotence() {
    let (conn, _root) = setup();
    let t = mk(&conn, "移动到自定义");
    let w = ws_path(&conn, t.id);
    file::create_folder(&conn, t.id, None, "自定义目录").unwrap();
    file::create_folder(&conn, t.id, Some("自定义目录"), "子目录").unwrap();

    // 建两个文件：一个在模板目录（自动归组 + 初始版本），一个在根
    let a = file::create_file(&conn, t.id, Some("01-任务要求"), "a.txt", Some("甲")).unwrap();
    let doc_before = a.document_id.expect("新文件应有单文件文档");
    let versions_before = version::list_versions(&conn, doc_before, None).unwrap().len();

    // 移到自定义目录：保留 document_id / 版本链；磁盘移动；relative_path 用 `/`
    let moved = file::move_file(&conn, a.id, "自定义目录").unwrap();
    assert_eq!(moved.relative_path, "自定义目录/a.txt");
    assert_eq!(moved.folder, "自定义目录");
    assert_eq!(moved.document_id, Some(doc_before), "移动保留文档归组");
    assert_eq!(version::list_versions(&conn, doc_before, None).unwrap().len(), versions_before);
    assert!(w.join("自定义目录").join("a.txt").exists());
    assert!(!w.join("01-任务要求").join("a.txt").exists());
    let listed = file::list_files(&conn, t.id, Some("自定义目录"), None, true).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, a.id);
    assert_eq!(file::list_files(&conn, t.id, Some("01-任务要求"), None, true).unwrap().len(), 0);

    // 同目录再次移动：幂等返回，不产生 -2 后缀
    let again = file::move_file(&conn, a.id, "自定义目录").unwrap();
    assert_eq!(again.relative_path, "自定义目录/a.txt");
    assert!(w.join("自定义目录").join("a.txt").exists());

    // 移到嵌套目录：folder 为顶层目录，relative_path 完整嵌套；归组仍保留
    let moved2 = file::move_file(&conn, a.id, "自定义目录/子目录").unwrap();
    assert_eq!(moved2.relative_path, "自定义目录/子目录/a.txt");
    assert_eq!(moved2.folder, "自定义目录");
    assert_eq!(moved2.document_id, Some(doc_before));
    assert!(w.join("自定义目录").join("子目录").join("a.txt").exists());
    // 嵌套过滤：父目录视图包含子孙文件
    assert_eq!(file::list_files(&conn, t.id, Some("自定义目录"), None, true).unwrap().len(), 1);
    assert_eq!(file::list_files(&conn, t.id, Some("自定义目录/子目录"), None, true).unwrap().len(), 1);

    // 同名自动后缀：目标目录已有同名文件 → -2；再移一个同名 → -3
    let b = file::create_file(&conn, t.id, Some("01-任务要求"), "a.txt", Some("乙")).unwrap();
    let moved_b = file::move_file(&conn, b.id, "自定义目录/子目录").unwrap();
    assert_eq!(moved_b.relative_path, "自定义目录/子目录/a-2.txt");
    assert!(w.join("自定义目录").join("子目录").join("a-2.txt").exists());
    let c = file::create_file(&conn, t.id, Some("02-参考资料"), "a.txt", Some("丙")).unwrap();
    let moved_c = file::move_file(&conn, c.id, "自定义目录/子目录").unwrap();
    assert_eq!(moved_c.relative_path, "自定义目录/子目录/a-3.txt");
}

#[test]
fn move_file_rejects_unknown_traversal_history_and_file_targets() {
    let (conn, _root) = setup();
    let t = mk(&conn, "移动校验");
    let w = ws_path(&conn, t.id);
    let f = file::create_file(&conn, t.id, Some("01-任务要求"), "keep.txt", Some("x")).unwrap();

    for bad in [
        "",
        "   ",
        "不存在的目录",
        "99-历史版本",
        "99-历史版本/子目录",
        "../逃逸",
        "01-任务要求/../../逃逸",
        "/etc",
        "\\windows",
        "自定义目录\\子目录",
        ".hidden",
        ".",
        "..",
    ] {
        let e = file::move_file(&conn, f.id, bad).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "非法目标应拒绝：{bad:?}");
    }
    // 未知目录不得被自动创建
    assert!(!w.join("不存在的目录").exists());
    assert!(!w.join("99-历史版本").exists());
    assert!(!w.parent().unwrap().join("逃逸").exists());
    // 文件未被移动
    assert!(w.join("01-任务要求").join("keep.txt").exists());

    // 目标是普通文件而非目录 → 拒绝
    std::fs::write(w.join("01-任务要求").join("not-a-dir.txt"), "x").unwrap();
    let e = file::move_file(&conn, f.id, "01-任务要求/not-a-dir.txt").unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");

    // 隐藏目录（磁盘上真实存在）也拒绝（不暴露/不写入）
    std::fs::create_dir_all(w.join(".secret")).unwrap();
    let e = file::move_file(&conn, f.id, ".secret").unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");

    // 历史目录不可作为目标（即使已存在）
    std::fs::create_dir_all(w.join("99-历史版本")).unwrap();
    let e = file::move_file(&conn, f.id, "99-历史版本").unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");

    // 源文件已被手动删除（但记录存在）→ NOT_FOUND
    std::fs::remove_file(w.join("01-任务要求").join("keep.txt")).unwrap();
    file::create_folder(&conn, t.id, None, "自定义目录").unwrap();
    let e = file::move_file(&conn, f.id, "自定义目录").unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND");
}

#[test]
fn create_file_in_custom_and_nested_folder_is_scanned_and_versioned() {
    let (conn, _root) = setup();
    let t = mk(&conn, "新建到自定义");
    let w = ws_path(&conn, t.id);
    file::create_folder(&conn, t.id, None, "自定义目录").unwrap();
    file::create_folder(&conn, t.id, Some("自定义目录"), "子目录").unwrap();

    // 自定义目录
    let md = file::create_file(&conn, t.id, Some("自定义目录"), "笔记.md", Some("# 自定义")).unwrap();
    assert_eq!(md.relative_path, "自定义目录/笔记.md");
    assert_eq!(md.folder, "自定义目录");
    assert_eq!(md.name, "笔记.md");
    assert_eq!(md.ext, "md");
    assert!(w.join("自定义目录").join("笔记.md").exists());
    let doc = md.document_id.expect("新建文件应自动建单文件文档");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 1, "应生成初始版本");
    assert_eq!(file::list_files(&conn, t.id, Some("自定义目录"), None, true).unwrap().len(), 1);

    // 嵌套目录
    let deep = file::create_file(
        &conn,
        t.id,
        Some("自定义目录/子目录"),
        "嵌套.txt",
        Some("嵌套内容"),
    )
    .unwrap();
    assert_eq!(deep.relative_path, "自定义目录/子目录/嵌套.txt");
    assert_eq!(deep.folder, "自定义目录");
    assert!(w.join("自定义目录").join("子目录").join("嵌套.txt").exists());
    assert!(deep.document_id.is_some());
    assert_eq!(file::list_files(&conn, t.id, Some("自定义目录/子目录"), None, true).unwrap().len(), 1);
    assert_eq!(file::list_files(&conn, t.id, Some("自定义目录"), None, true).unwrap().len(), 2);

    // 扫描后仍正确入库（不重复，不丢）：再次 scan 不新增；文件仍在列表中
    let r = scan(&conn, t.id);
    assert_eq!(r.added, 0, "create_file 已入库，再次扫描不应重复新增");
    assert_eq!(r.missing, 0);
    let all = file::list_files(&conn, t.id, None, None, true).unwrap();
    assert_eq!(all.iter().filter(|f| f.relative_path.starts_with("自定义目录/")).count(), 2);

    // 目录计数同步
    let folders = file::list_folders(&conn, t.id).unwrap();
    assert_eq!(find(&folders, "自定义目录").count, 2);
    assert_eq!(find(&folders, "自定义目录/子目录").count, 1);

    // 根目录缺省仍可用
    let root_file = file::create_file(&conn, t.id, None, "根文件.txt", Some("根")).unwrap();
    assert_eq!(root_file.relative_path, "根文件.txt");
    assert_eq!(root_file.folder, "");
    // 01-任务要求缺省仍可用
    let tpl = file::create_file(&conn, t.id, Some("01-任务要求"), "模板.txt", None).unwrap();
    assert_eq!(tpl.relative_path, "01-任务要求/模板.txt");
    // 空字符串 folder 视为根
    let root_file2 = file::create_file(&conn, t.id, Some("  "), "根文件2.txt", None).unwrap();
    assert_eq!(root_file2.relative_path, "根文件2.txt");
}

#[test]
fn create_file_rejects_nonexistent_unknown_history_traversal_and_conflicts() {
    let (conn, _root) = setup();
    let t = mk(&conn, "新建校验");
    let w = ws_path(&conn, t.id);

    // 自定义目录必须先存在（不自动创建）
    for bad in [
        "不存在的目录",
        "99-历史版本",
        "99-历史版本/子目录",
        "../逃逸",
        "01-任务要求/../../逃逸",
        "/etc",
        "\\windows",
        ".hidden",
    ] {
        let e = file::create_file(&conn, t.id, Some(bad), "x.txt", None).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "非法 folder 应拒绝：{bad:?}");
    }
    assert!(!w.join("不存在的目录").exists());
    assert!(!w.join("99-历史版本").exists());
    assert!(!w.parent().unwrap().join("逃逸").exists());

    // folder 指向普通文件 → 拒绝
    std::fs::write(w.join("03-过程材料").join("普通文件.txt"), "x").unwrap();
    let e = file::create_file(&conn, t.id, Some("03-过程材料/普通文件.txt"), "x.txt", None).unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");

    // 同名冲突（自定义目录内）
    file::create_folder(&conn, t.id, None, "自定义目录").unwrap();
    file::create_file(&conn, t.id, Some("自定义目录"), "same.txt", Some("第一版")).unwrap();
    let dup = file::create_file(&conn, t.id, Some("自定义目录"), "same.txt", Some("覆盖")).unwrap_err();
    assert_eq!(dup.error_code(), "CONFLICT");
    assert_eq!(
        std::fs::read_to_string(w.join("自定义目录").join("same.txt")).unwrap(),
        "第一版",
        "冲突不得覆盖原文件"
    );
}

/// 兼容性：绑定既有目录（无 01~04 子目录）时，create_file 仍允许建立到模板目录（旧 S5 行为）。
#[test]
fn create_file_keeps_template_folder_compat_on_bound_workspace() {
    let (conn, _root) = setup();
    let base = tempdir().unwrap().keep();
    let bound = base.join("existing-ws");
    std::fs::create_dir_all(&bound).unwrap();
    let tid = task::create_task(
        &conn,
        CreateTaskInput {
            title: "绑定既有目录".into(),
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task
    .id;
    workspace::bind_workspace(&conn, tid, &bound.to_string_lossy()).unwrap();
    // 旧目录下没有 01-任务要求：模板目录保留自动创建兼容
    let created = file::create_file(&conn, tid, Some("01-任务要求"), "兼容.txt", Some("内容")).unwrap();
    assert_eq!(created.relative_path, "01-任务要求/兼容.txt");
    assert!(bound.join("01-任务要求").join("兼容.txt").exists());
    // 但任意自定义目录仍必须已存在
    let e = file::create_file(&conn, tid, Some("自定义目录"), "x.txt", None).unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");
}

#[test]
fn list_files_folder_filter_has_no_prefix_collision_and_supports_nested() {
    let (conn, _root) = setup();
    let t = mk(&conn, "前缀过滤");
    let w = ws_path(&conn, t.id);
    for dir in ["2027", "2027年", "2027/嵌套", "100%_资料", "2027x"] {
        std::fs::create_dir_all(w.join(dir)).unwrap();
    }
    std::fs::write(w.join("2027").join("a.txt"), "a").unwrap();
    std::fs::write(w.join("2027").join("嵌套").join("deep.txt"), "d").unwrap();
    std::fs::write(w.join("2027年").join("b.txt"), "b").unwrap();
    std::fs::write(w.join("2027x").join("c.txt"), "c").unwrap();
    std::fs::write(w.join("100%_资料").join("pct.txt"), "%").unwrap();
    std::fs::write(w.join("01-任务要求").join("normal.txt"), "n").unwrap();
    scan(&conn, t.id);

    let rels = |folder: &str| -> Vec<String> {
        file::list_files(&conn, t.id, Some(folder), None, true)
            .unwrap()
            .into_iter()
            .map(|f| f.relative_path)
            .collect()
    };

    // `2027` 不应匹配 `2027年/…` 或 `2027x/…`；但包含自身子孙 `2027/嵌套/…`
    let mut got = rels("2027");
    got.sort();
    assert_eq!(got, vec!["2027/a.txt", "2027/嵌套/deep.txt"]);
    // `2027年` 精确匹配自身
    assert_eq!(rels("2027年"), vec!["2027年/b.txt"]);
    assert_eq!(rels("2027x"), vec!["2027x/c.txt"]);
    // 嵌套完整路径过滤
    assert_eq!(rels("2027/嵌套"), vec!["2027/嵌套/deep.txt"]);
    // 仅前缀但不完整（无 `/` 边界）不匹配
    assert!(rels("202").is_empty());
    assert!(rels("2027/嵌").is_empty());
    // LIKE 通配符字符不得当通配符：`100%` 不应匹配 `100%_资料/…`（无 `/` 边界），完整目录名精确匹配
    assert!(rels("100%").is_empty());
    assert_eq!(rels("100%_资料"), vec!["100%_资料/pct.txt"]);
    assert!(rels("100%_").is_empty());
    // 模板目录仍正常；末尾带 `/` 也被容忍
    assert_eq!(rels("01-任务要求"), vec!["01-任务要求/normal.txt"]);
    assert_eq!(rels("01-任务要求/"), vec!["01-任务要求/normal.txt"]);
    // 不存在的目录 → 空
    assert!(rels("不存在").is_empty());
}
