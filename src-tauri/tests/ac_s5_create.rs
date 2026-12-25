//! S5 create_file 测试：新建 docx/xlsx/txt（OOXML 合法）、同名冲突、穿越拦截、建后自动初始版本。

use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::CreateTaskInput;
use xingji_lib::services::{config, diff, file, task, version, workspace};
use xingji_lib::Connection;

fn setup() -> (Connection, std::path::PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn mk(conn: &Connection) -> xingji_lib::models::Task {
    task::create_task(conn, CreateTaskInput { title: "新建".into(), folder_strategy: Some("auto".into()), ..Default::default() })
        .unwrap().detail.task
}

fn ws_path(conn: &Connection, tid: i64) -> std::path::PathBuf {
    std::path::PathBuf::from(workspace::primary_for_task(conn, tid).unwrap().unwrap().root_path)
}

fn zip_names(abs: &std::path::Path) -> Vec<String> {
    let f = std::fs::File::open(abs).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect()
}

#[test]
fn create_txt_docx_xlsx_with_initial_version() {
    let (conn, _root) = setup();
    let t = mk(&conn);
    let w = ws_path(&conn, t.id);

    // txt：写 content，入库 + 初始版本
    let txt = file::create_file(&conn, t.id, Some("01-任务要求"), "笔记.txt", Some("你好内容")).unwrap();
    assert_eq!(txt.relative_path, "01-任务要求/笔记.txt");
    assert_eq!(txt.folder, "01-任务要求");
    assert!(w.join("01-任务要求").join("笔记.txt").exists());
    assert_eq!(std::fs::read_to_string(w.join("01-任务要求").join("笔记.txt")).unwrap(), "你好内容");
    assert!(txt.size > 0);
    assert!(txt.mtime.is_some());
    let doc = txt.document_id.expect("新建文件应自动获得单文件文档");
    assert_eq!(version::list_versions(&conn, doc, None).unwrap().len(), 1, "建后自动初始版本");
    assert!(file::list_files(&conn, t.id, None, None, false).unwrap().iter().any(|f| f.id == txt.id));

    // docx：最小合法 OOXML（Word 可打开），内容可被 diff 解析回读
    let docx = file::create_file(&conn, t.id, Some("03-过程材料"), "报告.docx", Some("文档正文")).unwrap();
    let dpath = w.join("03-过程材料").join("报告.docx");
    let names = zip_names(&dpath);
    assert!(names.iter().any(|n| n == "word/document.xml"));
    assert!(names.iter().any(|n| n == "[Content_Types].xml"));
    let bytes = std::fs::read(&dpath).unwrap();
    assert_eq!(diff::extract_text(&bytes, "docx").as_deref(), Some("文档正文"), "docx 模板应可解析");
    assert!(docx.document_id.is_some());
    assert_eq!(version::list_versions(&conn, docx.document_id.unwrap(), None).unwrap().len(), 1);

    // xlsx：最小合法 OOXML（Excel 可打开）
    let xlsx = file::create_file(&conn, t.id, None, "数据.xlsx", Some("单元格")).unwrap();
    let xpath = w.join("数据.xlsx"); // 缺省根
    assert_eq!(xlsx.relative_path, "数据.xlsx");
    let xnames = zip_names(&xpath);
    assert!(xnames.iter().any(|n| n == "xl/worksheets/sheet1.xml"));
    assert!(xnames.iter().any(|n| n == "xl/workbook.xml"));
    let xbytes = std::fs::read(&xpath).unwrap();
    assert_eq!(diff::extract_text(&xbytes, "xlsx").as_deref(), Some("单元格"));
    assert_eq!(version::list_versions(&conn, xlsx.document_id.unwrap(), None).unwrap().len(), 1);
}

#[test]
fn create_file_name_conflict_and_traversal_blocked() {
    let (conn, _root) = setup();
    let t = mk(&conn);

    file::create_file(&conn, t.id, Some("01-任务要求"), "same.txt", None).unwrap();
    // 同名 → CONFLICT（不覆盖）
    let dup = file::create_file(&conn, t.id, Some("01-任务要求"), "same.txt", Some("覆盖?"));
    assert!(dup.is_err());
    let w = ws_path(&conn, t.id);
    assert_eq!(std::fs::read_to_string(w.join("01-任务要求").join("same.txt")).unwrap(), "", "原文件不被覆盖");

    // 文件名穿越/分隔符 → 拒绝
    assert!(file::create_file(&conn, t.id, None, "../逃逸.txt", None).is_err());
    assert!(file::create_file(&conn, t.id, None, "a/b.txt", None).is_err());
    assert!(file::create_file(&conn, t.id, None, "a\\b.txt", None).is_err());
    // OS 非法字符清洗后为空 → 拒绝
    assert!(file::create_file(&conn, t.id, None, "***", None).is_err());
    // 非法 folder / 穿越 → 拒绝
    assert!(file::create_file(&conn, t.id, Some("05-非法"), "x.txt", None).is_err());
    assert!(file::create_file(&conn, t.id, Some("../逃逸"), "x.txt", None).is_err());

    // 非法字符被清洗（保留合法部分）
    let cleaned = file::create_file(&conn, t.id, None, "报<告>?.txt", None).unwrap();
    assert_eq!(cleaned.name, "报告.txt");
}

#[test]
fn create_file_empty_content_and_other_ext() {
    let (conn, _root) = setup();
    let t = mk(&conn);
    // 其它扩展名 → 空文件，但仍入库 + 初始版本
    let bin = file::create_file(&conn, t.id, None, "blob.bin", None).unwrap();
    assert_eq!(bin.size, 0);
    assert!(bin.document_id.is_some());
    assert_eq!(version::list_versions(&conn, bin.document_id.unwrap(), None).unwrap().len(), 1);
    // 空 md
    let md = file::create_file(&conn, t.id, Some("02-参考资料"), "空.md", None).unwrap();
    assert_eq!(md.size, 0);
    assert_eq!(md.folder, "02-参考资料");
}