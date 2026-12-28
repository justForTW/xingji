//! v0.5.4 C1 版本对比后端引擎回归：
//! `.doc`（Word 97-2003 OLE/FIB/Clx/PieceTable）、DOCX 递归表格（sdt/customXml/嵌套/页眉页脚）、
//! PPTX 备注/图示/图表缓存/内嵌媒体、PDF 文本层、图片像素 diff（kind=image + imageDiff）、跨文件 guard。
//! 全部用例跨平台（不依赖 unix-only API / 外部命令行工具），Windows 回归列表可运行。

use std::io::{Cursor, Write};
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress};
use xingji_lib::services::{config, diff, document, file, task, version, version_diff, workspace};
use xingji_lib::Connection;

// ===== 通用测试脚手架 =====

fn setup() -> (Connection, std::path::PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    // 关闭自动快照：下面显式 mark_version，版本链确定、用例更快。
    config::set(&conn, config::KEY_VERSION_AUTO_SAVE, "false").unwrap();
    (conn, root)
}

fn mk_task(conn: &Connection) -> i64 {
    task::create_task(conn, CreateTaskInput {
        title: "版本对比".into(),
        folder_strategy: Some("auto".into()),
        ..Default::default()
    })
    .unwrap()
    .detail
    .task
    .id
}

fn scan(conn: &Connection, task_id: i64) {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, task_id, &mut p, &|| false).unwrap();
}

fn workspace_root(conn: &Connection, task_id: i64) -> String {
    workspace::primary_for_task(conn, task_id).unwrap().unwrap().root_path
}

fn write_rel(ws: &str, rel: &str, bytes: &[u8]) -> std::path::PathBuf {
    let path = std::path::Path::new(ws).join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    path
}

/// 同一文件写两次并 diff（走 version_diff 完整路径）。
fn diff_same_file(name: &str, from: &[u8], to: &[u8]) -> xingji_lib::models::VersionDiff {
    let (conn, _root) = setup();
    let task_id = mk_task(&conn);
    let ws = workspace_root(&conn, task_id);
    let rel = format!("01-任务要求/{name}");
    write_rel(&ws, &rel, from);
    scan(&conn, task_id);
    let files = file::list_files(&conn, task_id, None, None, false).unwrap();
    let fid = files.iter().find(|f| f.relative_path.ends_with(name)).expect("file").id;
    let doc = file::group_files(&conn, &[fid], None, Some("文档")).unwrap();
    let v1 = version::mark_version(&conn, doc.id, Some(fid), None, "v1", None, None).unwrap();
    write_rel(&ws, &rel, to);
    scan(&conn, task_id);
    let v2 = version::mark_version(&conn, doc.id, Some(fid), None, "v2", None, None).unwrap();
    version_diff::diff_versions(&conn, v1.id, v2.id).unwrap()
}

/// 直接抽取 diff 时判断「old → new」是否被识别为改动（modified 优先，也接受 removed+added）。
fn changed(d: &diff::StructuredDiff, old: &str, new: &str, locator_has: &str) -> bool {
    d.modified
        .iter()
        .any(|m| m.before == old && m.after == new && m.locator.contains(locator_has))
        || (d.removed.iter().any(|c| c.text == old && c.locator.contains(locator_has))
            && d.added.iter().any(|c| c.text == new && c.locator.contains(locator_has)))
}

fn diff_block_changed(d: &xingji_lib::models::VersionDiff, old: &str, new: &str, locator: &str) -> bool {
    d.blocks.iter().any(|b| {
        b.kind == "modified"
            && b.old_text.as_deref() == Some(old)
            && b.new_text.as_deref() == Some(new)
            && b.locator.as_deref() == Some(locator)
    }) || (d.blocks.iter().any(|b| b.kind == "deleted" && b.text.as_deref() == Some(old) && b.locator.as_deref() == Some(locator))
        && d.blocks.iter().any(|b| b.kind == "added" && b.text.as_deref() == Some(new) && b.locator.as_deref() == Some(locator)))
}

// ===== ZIP / XML 构造辅助 =====

fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(Cursor::new(&mut buf));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    buf
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

// ----- DOCX -----

fn wp(text: &str) -> String {
    format!("<w:p><w:r><w:t>{}</w:t></w:r></w:p>", xml_escape(text))
}

fn docx_bytes(body: &str, header: Option<&str>, footer: Option<&str>) -> Vec<u8> {
    let ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    let mut parts: Vec<(String, Vec<u8>)> = vec![(
        "word/document.xml".into(),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{ns}"><w:body>{body}</w:body></w:document>"#
        )
        .into_bytes(),
    )];
    if let Some(h) = header {
        parts.push((
            "word/header1.xml".into(),
            format!(r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="{ns}">{h}</w:hdr>"#).into_bytes(),
        ));
    }
    if let Some(f) = footer {
        parts.push((
            "word/footer1.xml".into(),
            format!(r#"<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="{ns}">{f}</w:ftr>"#).into_bytes(),
        ));
    }
    let refs: Vec<(&str, &[u8])> = parts.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    zip_bytes(&refs)
}

// ----- PPTX -----

fn slide_xml(paragraphs: &[&str]) -> String {
    let mut ps = String::new();
    for p in paragraphs {
        ps.push_str(&format!("<a:p><a:r><a:t>{}</a:t></a:r></a:p>", xml_escape(p)));
    }
    format!(
        r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>{ps}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
    )
}

fn notes_xml(paragraphs: &[&str]) -> String {
    let mut ps = String::new();
    for p in paragraphs {
        ps.push_str(&format!("<a:p><a:r><a:t>{}</a:t></a:r></a:p>", xml_escape(p)));
    }
    format!(
        r#"<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>{ps}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#
    )
}

fn diagram_xml(texts: &[&str]) -> String {
    let mut pts = String::new();
    for (i, t) in texts.iter().enumerate() {
        pts.push_str(&format!(
            r#"<dgm:pt modelId="{i}"><dgm:t><a:p><a:r><a:t>{}</a:t></a:r></a:p></dgm:t></dgm:pt>"#,
            xml_escape(t)
        ));
    }
    format!(
        r#"<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst>{pts}</dgm:ptLst></dgm:dataModel>"#
    )
}

fn chart_xml(title: &str, values: &[&str]) -> String {
    let mut pts = String::new();
    for (i, v) in values.iter().enumerate() {
        pts.push_str(&format!(r#"<c:pt idx="{i}"><c:v>{}</c:v></c:pt>"#, xml_escape(v)));
    }
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>{}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>收入</c:v></c:pt></c:strCache></c:strRef></c:tx><c:val><c:numRef><c:numCache>{}</c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>"#,
        xml_escape(title),
        pts
    )
}

fn build_pptx(
    slides: &[&str],
    notes: &[&str],
    diagram: &str,
    chart: &str,
    media: &[(&str, &[u8])],
) -> Vec<u8> {
    let mut owned: Vec<(String, Vec<u8>)> = Vec::new();
    for (i, s) in slides.iter().enumerate() {
        owned.push((format!("ppt/slides/slide{}.xml", i + 1), s.as_bytes().to_vec()));
    }
    for (i, n) in notes.iter().enumerate() {
        owned.push((format!("ppt/notesSlides/notesSlide{}.xml", i + 1), n.as_bytes().to_vec()));
    }
    owned.push(("ppt/diagrams/data1.xml".into(), diagram.as_bytes().to_vec()));
    owned.push(("ppt/charts/chart1.xml".into(), chart.as_bytes().to_vec()));
    for (name, data) in media {
        owned.push((format!("ppt/media/{name}"), data.to_vec()));
    }
    let refs: Vec<(&str, &[u8])> = owned.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    zip_bytes(&refs)
}

// ----- 图片 -----

fn png_of(img: &image::RgbaImage) -> Vec<u8> {
    let mut cur = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img.clone()).write_to(&mut cur, image::ImageFormat::Png).unwrap();
    cur.into_inner()
}

fn encode_img(img: &image::RgbaImage, fmt: image::ImageFormat) -> Vec<u8> {
    let mut cur = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img.clone()).write_to(&mut cur, fmt).unwrap();
    cur.into_inner()
}

fn solid(w: u32, h: u32, r: u8, g: u8, b: u8) -> image::RgbaImage {
    image::RgbaImage::from_pixel(w, h, image::Rgba([r, g, b, 255]))
}

// ----- 最小文本 PDF -----

fn build_pdf(lines: &[&str]) -> Vec<u8> {
    let mut content = String::from("BT /F1 12 Tf 72 720 Td 14 TL\n");
    for (i, line) in lines.iter().enumerate() {
        let esc = line.replace('\\', "\\\\").replace('(', "\\(").replace(')', "\\)");
        if i == 0 {
            content.push_str(&format!("({esc}) Tj\n"));
        } else {
            content.push_str(&format!("T* ({esc}) Tj\n"));
        }
    }
    content.push_str("ET\n");
    let objs: Vec<String> = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
        format!("<< /Length {} >>\nstream\n{}endstream", content.len(), content),
    ];
    let mut out: Vec<u8> = b"%PDF-1.4\n".to_vec();
    let mut offsets: Vec<usize> = Vec::new();
    for (i, obj) in objs.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, obj).as_bytes());
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
    for off in &offsets {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n", objs.len() + 1, xref).as_bytes(),
    );
    out
}

// ===== 1. .doc（Word 97-2003） =====

#[test]
fn ac054_doc_legacy_text_cn_en_diff() {
    // tests/fixtures/doc_v1.doc / doc_v2.doc 由 macOS `textutil -convert doc` 生成（真实 Word 97-2003 文件）。
    let v1 = include_bytes!("fixtures/doc_v1.doc");
    let v2 = include_bytes!("fixtures/doc_v2.doc");
    assert!(diff::is_text_ext("doc"), ".doc 应纳入文本对比");

    let text1 = diff::extract_text(v1, "doc").expect(".doc 正文应可提取");
    assert!(text1.contains("行迹项目季度报告"), "{text1}");
    assert!(text1.contains("100 万"), "{text1}");
    assert!(text1.contains("owner Alice"), "{text1}");
    assert!(text1.contains("原型设计"), "{text1}");

    let d = diff::extract_diff(v1, v2, "doc");
    assert!(!d.degraded, "limitations: {:?}", d.limitations);
    assert!(d.limitations.is_empty());
    assert!(
        changed(&d, "First paragraph: budget 100 万，owner Alice。", "First paragraph: budget 120 万，owner Bob。", "段落 2"),
        "{:?}",
        d
    );
    assert!(d.modified.iter().any(|m| m.locator == "段落 3" && m.after.contains("开发联调")), "{:?}", d.modified);
    assert!(d.modified.iter().any(|m| m.locator == "段落 4" && m.after.contains("follow-ups")), "{:?}", d.modified);
}

#[test]
fn ac054_doc_legacy_table_markers_and_row_split() {
    let a = include_bytes!("fixtures/doc_table.doc");
    let b = include_bytes!("fixtures/doc_table_v2.doc");
    let text = diff::extract_text(a, "doc").unwrap();
    // 单元格 \x07 → " | "，行结束（连续 \x07）分行，表格后段落独立。
    assert!(text.contains("指标 | 目标 | 实际"), "{text}");
    assert!(text.contains("收入 | 100 万 | 120 万"), "{text}");
    assert!(text.contains("结束语"), "{text}");
    assert!(!text.contains('\u{0007}'), "控制字符不应泄漏到正文：{text:?}");

    let d = diff::extract_diff(a, b, "doc");
    assert!(!d.degraded, "{:?}", d.limitations);
    assert!(
        changed(&d, "收入 | 100 万 | 120 万", "收入 | 100 万 | 150 万", "段落 3"),
        "{:?}",
        d
    );
}

#[test]
fn ac054_doc_versions_through_db_and_read_document() {
    let v1 = include_bytes!("fixtures/doc_v1.doc");
    let v2 = include_bytes!("fixtures/doc_v2.doc");
    // read_file / 索引路径同样支持 .doc（之前会回落为二进制）。
    let parsed = document::read_document(v1, "doc", document::MAX_CONTENT_CHARS);
    assert_eq!(parsed.format, "doc");
    assert!(!parsed.binary);
    assert!(parsed.content.as_deref().unwrap_or("").contains("行迹项目季度报告"));
    assert!(parsed.note.is_none());

    let d = diff_same_file("report.doc", v1, v2);
    assert_eq!(d.kind, "text");
    assert!(d.note.is_none());
    assert!(d.image_diff.is_none());
    assert!(
        diff_block_changed(&d, "First paragraph: budget 100 万，owner Alice。", "First paragraph: budget 120 万，owner Bob。", "段落 2"),
        "{:?}",
        d.blocks
    );
    // text/binary 不输出 imageDiff 字段（serde skip_serializing_if）。
    let json = serde_json::to_value(&d).unwrap();
    assert!(json.get("imageDiff").is_none());
}

#[test]
fn ac054_doc_broken_or_old_input_degrades_with_clear_note() {
    // 非 OLE / 损坏字节：解析失败 → Err → 降级为 binary，note 明确指出 .doc 无法解析（旧文案不能只写「二进制如 PPTX」）。
    let a = b"this is not a Word 97-2003 document";
    let b = b"still not a doc";
    assert!(diff::extract_diff(a, b, "doc").degraded);
    let d = diff_same_file("broken.doc", a, b);
    assert_eq!(d.kind, "binary");
    assert!(d.blocks.is_empty());
    assert!(d.image_diff.is_none());
    let note = d.note.clone().unwrap_or_default();
    assert!(note.contains(".doc"), "note 应说明 .doc：{note}");
    assert!(note.contains("Word 97-2003"), "note 应提示 .doc 原因：{note}");
    assert!(!note.contains("PPTX"), "不应误导为 PPTX：{note}");
    assert!(note.contains("仅元数据") || note.contains("元数据"), "{note}");

    // 损坏的 OOXML / PDF 也走各自明确的降级 note，不编造 blocks。
    let pd = diff_same_file("broken.pdf", b"%PDF-1.4\nnot really a pdf", b"%PDF-1.4\nstill broken");
    assert_eq!(pd.kind, "binary");
    assert!(pd.blocks.is_empty());
    let pn = pd.note.clone().unwrap_or_default();
    assert!(pn.contains("PDF"), "{pn}");
    assert!(!pn.contains("PPTX"), "{pn}");
}

// ===== 2. DOCX 递归表格 / sdt / customXml / 嵌套表 / 页眉页脚 =====

fn docx_recursive_pair() -> (Vec<u8>, Vec<u8>) {
    // 表编号按深度优先：sdt 内表=表1；外层表=表2；外层单元格内嵌套表=表3。
    let sdt_table = |value: &str, c3a: &str, c3b: &str| {
        format!(
            r#"<w:sdt><w:sdtPr/><w:sdtContent><w:tbl>
                <w:tr>
                    <w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>{c3a}</w:t></w:r></w:p></w:tc>
                </w:tr>
                <w:tr>
                    <w:tc><w:p><w:r><w:t>收入</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>{value}</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>{c3b}</w:t></w:r></w:p></w:tc>
                </w:tr>
            </w:tbl></w:sdtContent></w:sdt>"#
        )
    };
    let outer = |second: &str, nested: &str| {
        format!(
            r#"<w:tbl><w:tr><w:tc>
                <w:p><w:r><w:t>外层</w:t></w:r></w:p>
                <w:p><w:r><w:t>{second}</w:t></w:r></w:p>
                <w:tbl><w:tr><w:tc><w:p><w:r><w:t>{nested}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            </w:tc></w:tr></w:tbl>"#
        )
    };
    let header = |second: &str| wp("页眉：行迹项目") + &wp(second);
    let footer = |second: &str| wp(&format!("页脚：{second}"));

    let body1 = format!(
        "{}{}{}{}{}",
        wp("前言"),
        r#"<w:customXml><w:p><w:r><w:t>自定义容器旧</w:t></w:r></w:p></w:customXml>"#,
        r#"<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:t>控件段落旧</w:t></w:r></w:p></w:sdtContent></w:sdt>"#,
        sdt_table("100 万", "", ""),
        outer("第二段", "嵌套旧值"),
    );
    let body2 = format!(
        "{}{}{}{}{}",
        wp("前言"),
        r#"<w:customXml><w:p><w:r><w:t>自定义容器新</w:t></w:r></w:p></w:customXml>"#,
        r#"<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:t>控件段落新</w:t></w:r></w:p></w:sdtContent></w:sdt>"#,
        sdt_table("120 万", "备注", "已核对"),
        outer("改后的第二段", "嵌套新值"),
    );
    let v1 = docx_bytes(&body1, Some(&header("机密")), Some(&footer("内部资料")));
    let v2 = docx_bytes(&body2, Some(&header("机密（更新）")), Some(&footer("公开资料")));
    (v1, v2)
}

#[test]
fn ac054_docx_recursive_tables_sdt_customxml_nested_header_footer() {
    let (v1, v2) = docx_recursive_pair();
    let d = diff::extract_diff(&v1, &v2, "docx");
    assert!(!d.degraded, "limitations: {:?}", d.limitations);

    // 被 w:sdt 包裹的表格（表1）：单元格数值改动可定位、且空单元格跳过（v1 无 列3 空块）。
    assert!(changed(&d, "100 万", "120 万", "表1 行2 列2"), "{:?}", d);
    assert!(d.added.iter().any(|c| c.locator == "表1 行1 列3" && c.text == "备注"), "{:?}", d.added);
    assert!(d.added.iter().any(|c| c.locator == "表1 行2 列3" && c.text == "已核对"), "{:?}", d.added);
    assert!(
        d.removed.iter().all(|c| !c.text.is_empty() && !c.locator.contains("列3")),
        "空单元格不应产生空块/空删除块：{:?}",
        d.removed
    );

    // 外层单元格多段落以空格连接；嵌套表独立编号（表3）递归输出。
    assert!(changed(&d, "外层 第二段", "外层 改后的第二段", "表2 行1 列1"), "{:?}", d);
    assert!(changed(&d, "嵌套旧值", "嵌套新值", "表3 行1 列1"), "{:?}", d);

    // w:sdt 包裹的段落与 w:customXml 容器内段落都按文档级段落编号。
    assert!(changed(&d, "控件段落旧", "控件段落新", "段落 3"), "{:?}", d);
    assert!(changed(&d, "自定义容器旧", "自定义容器新", "段落 2"), "{:?}", d);

    // 页眉 / 页脚改动。
    assert!(changed(&d, "机密", "机密（更新）", "页眉1 段落2"), "{:?}", d);
    assert!(changed(&d, "页脚：内部资料", "页脚：公开资料", "页脚1 段落1"), "{:?}", d);
    assert!(!d.modified.iter().any(|m| m.locator == "页眉1 段落1"), "页眉未改段落不应报 modified：{:?}", d.modified);

    // extract_text 同样能取到页眉/嵌套表正文（索引/预览路径）。
    let text = diff::extract_text(&v2, "docx").unwrap();
    assert!(text.contains("页眉：行迹项目"), "{text}");
    assert!(text.contains("外层 改后的第二段"), "{text}");
    assert!(text.contains("嵌套新值"), "{text}");
}

// ===== 3. PPTX 备注 / 图示 / 图表 / 内嵌媒体 =====

fn pptx_pair() -> (Vec<u8>, Vec<u8>) {
    let img1_v1 = png_of(&solid(20, 10, 255, 255, 255));
    let img1_v2 = png_of(&solid(20, 10, 30, 180, 60));
    let old = png_of(&solid(8, 8, 200, 40, 40));
    let img2 = png_of(&solid(8, 8, 40, 60, 200));
    let media1: Vec<(&str, &[u8])> = vec![("image1.png", img1_v1.as_slice()), ("old.png", old.as_slice())];
    let audio = b"ID3fake-audio-bytes-v2".to_vec();
    let media2: Vec<(&str, &[u8])> = vec![
        ("image1.png", img1_v2.as_slice()),
        ("image2.png", img2.as_slice()),
        ("audio1.mp3", audio.as_slice()),
    ];

    let slides1 = vec![slide_xml(&["季度汇报", "收入 100 万"]), slide_xml(&["第二页：计划"])];
    let slides2 = vec![slide_xml(&["季度汇报", "收入 120 万"]), slide_xml(&["第二页：计划"])];
    let notes1 = vec![notes_xml(&["演讲备注：强调风险"]), notes_xml(&["第二页备注：不变"])];
    let notes2 = vec![notes_xml(&["演讲备注：强调风险与对策"]), notes_xml(&["第二页备注：不变"])];
    let diagram1 = diagram_xml(&["流程：需求", "流程：交付"]);
    let diagram2 = diagram_xml(&["流程：需求", "流程：上线"]);
    let chart1 = chart_xml("收入趋势", &["100", "130"]);
    let chart2 = chart_xml("收入趋势（修订）", &["100", "160"]);
    let s1: Vec<&str> = slides1.iter().map(String::as_str).collect();
    let s2: Vec<&str> = slides2.iter().map(String::as_str).collect();
    let n1: Vec<&str> = notes1.iter().map(String::as_str).collect();
    let n2: Vec<&str> = notes2.iter().map(String::as_str).collect();
    (
        build_pptx(&s1, &n1, &diagram1, &chart1, &media1),
        build_pptx(&s2, &n2, &diagram2, &chart2, &media2),
    )
}

#[test]
fn ac054_pptx_notes_diagram_chart_slide_and_embedded_media() {
    let (v1, v2) = pptx_pair();
    let d = diff::extract_diff(&v1, &v2, "pptx");
    assert!(!d.degraded, "limitations: {:?}", d.limitations);

    // 原有 slides 文本仍可 diff。
    assert!(changed(&d, "收入 100 万", "收入 120 万", "页1 段落2"), "{:?}", d);
    // 备注。
    assert!(changed(&d, "演讲备注：强调风险", "演讲备注：强调风险与对策", "备注 页1 段落1"), "{:?}", d);
    // SmartArt / 图示。
    assert!(changed(&d, "流程：交付", "流程：上线", "图示 1 段落2"), "{:?}", d);
    // 图表缓存：标题（a:t）与数值（c:v，数字 130→160 可能按 modified 或 removed+added 归类）。
    assert!(changed(&d, "收入趋势", "收入趋势（修订）", "图表 1 文字1"), "{:?}", d);
    assert!(changed(&d, "130", "160", "图表 1 值3"), "{:?}", d);
    // 内嵌媒体字节变化：同一媒体 → modified；新增/删除 → added/deleted，locator 为 图片 <name>。
    let media_mod = d
        .modified
        .iter()
        .find(|m| m.locator == "图片 image1.png")
        .unwrap_or_else(|| panic!("应检测到 image1.png 变化：{:?}", d));
    assert!(media_mod.before.contains("内嵌媒体 image1.png"), "{}", media_mod.before);
    assert!(media_mod.after.contains("20×10"), "{}", media_mod.after);
    assert!(media_mod.before.contains("sha256 "), "{}", media_mod.before);
    assert_ne!(media_mod.before, media_mod.after);
    assert!(d.added.iter().any(|c| c.locator == "图片 image2.png" && c.text.contains("内嵌媒体 image2.png")), "{:?}", d.added);
    assert!(d.removed.iter().any(|c| c.locator == "图片 old.png"), "{:?}", d.removed);
    // 非图片媒体用 `媒体 <name>` locator（且不尝试像素/尺寸解析）。
    let audio_added = d.added.iter().find(|c| c.locator == "媒体 audio1.mp3").unwrap_or_else(|| panic!("{:?}", d.added));
    assert!(audio_added.text.contains("内嵌媒体 audio1.mp3"), "{}", audio_added.text);
    assert!(audio_added.text.contains("字节"), "{}", audio_added.text);

    // 媒体块只进 diff，不进 extract_text（避免污染索引/正文预览）。
    let text = diff::extract_text(&v2, "pptx").unwrap();
    assert!(text.contains("演讲备注：强调风险与对策"), "{text}");
    assert!(text.contains("流程：上线"), "{text}");
    assert!(text.contains("收入趋势（修订）"), "{text}");
    assert!(text.contains("160"), "{text}");
    assert!(!text.contains("内嵌媒体"), "媒体描述不应进入正文提取：{text}");

    // 通过 DB / version_diff 的完整路径：仍是 text 差异，且含媒体变化块。
    let d2 = diff_same_file("deck.pptx", &v1, &v2);
    assert_eq!(d2.kind, "text");
    assert!(d2.image_diff.is_none());
    assert!(d2.note.is_none());
    assert!(d2.blocks.iter().any(|b| b.locator.as_deref() == Some("图片 image1.png") && b.kind == "modified"), "{:?}", d2.blocks);
    assert!(d2.blocks.iter().any(|b| b.locator.as_deref() == Some("备注 页1 段落1")), "{:?}", d2.blocks);
}

// ===== 4. PDF 文本层 =====

#[test]
fn ac054_pdf_text_diff_via_extract_and_db() {
    assert!(diff::is_text_ext("pdf"), "PDF 文本对比应走 text 路径");
    assert!(!diff::is_text_ext("png"));

    let pdf1 = build_pdf(&["Quarterly report", "Budget 100 million", "Summary approved"]);
    let pdf2 = build_pdf(&["Quarterly report", "Budget 120 million", "Summary approved", "Follow-up required"]);

    let text = diff::extract_text(&pdf1, "pdf").expect("PDF 文本层应可提取");
    assert!(text.contains("Quarterly report"), "{text}");
    assert!(text.contains("Budget 100 million"), "{text}");

    let d = diff::extract_diff(&pdf1, &pdf2, "pdf");
    assert!(!d.degraded, "limitations: {:?}", d.limitations);
    assert!(changed(&d, "Budget 100 million", "Budget 120 million", "PDF 第2段"), "{:?}", d);
    assert!(d.added.iter().any(|c| c.locator == "PDF 第4段" && c.text == "Follow-up required"), "{:?}", d.added);

    // DB 全路径：kind=text、locator 正确；损坏 PDF → binary 且 note 明确说明原因。
    let full = diff_same_file("paper.pdf", &pdf1, &pdf2);
    assert_eq!(full.kind, "text");
    assert!(full.note.is_none());
    assert!(full.image_diff.is_none());
    assert!(diff_block_changed(&full, "Budget 100 million", "Budget 120 million", "PDF 第2段"), "{:?}", full.blocks);
    assert!(full.blocks.iter().any(|b| b.kind == "added" && b.text.as_deref() == Some("Follow-up required")), "{:?}", full.blocks);

    let broken = diff_same_file("broken_text.pdf", b"%PDF-1.4\nnot a real pdf at all", b"%PDF-1.4\nstill broken");
    assert_eq!(broken.kind, "binary");
    assert!(broken.blocks.is_empty(), "PDF 提取失败不得编造内容块：{:?}", broken.blocks);
    assert!(broken.image_diff.is_none());
    let note = broken.note.clone().unwrap_or_default();
    assert!(note.contains("PDF"), "{note}");
    assert!(note.contains("文本层") || note.contains("已加密") || note.contains("损坏"), "{note}");
}

// ===== 5. 图片像素级 diff =====

#[test]
fn ac054_image_pixel_diff_bbox_ratio_mean_and_data_urls() {
    let w = 20u32;
    let h = 10u32;
    let base = solid(w, h, 255, 255, 255);
    let mut to = base.clone();
    for y in 2..4 {
        for x in 5..8 {
            to.put_pixel(x, y, image::Rgba([0, 0, 0, 255]));
        }
    }
    let from_bytes = png_of(&base);
    let to_bytes = png_of(&to);
    let d = diff_same_file("chart.png", &from_bytes, &to_bytes);

    assert_eq!(d.kind, "image");
    assert!(d.blocks.is_empty());
    assert!(d.note.is_none());
    let id = d.image_diff.as_ref().expect("kind=image 必须带 imageDiff");
    assert_eq!(id.from_media_type, "image/png");
    assert_eq!(id.to_media_type, "image/png");
    assert_eq!((id.from_width, id.from_height), (w, h));
    assert_eq!((id.to_width, id.to_height), (w, h));
    assert_eq!(id.from_pixels, (w * h) as u64);
    assert_eq!(id.to_pixels, (w * h) as u64);
    assert_eq!(id.changed_pixels, 6, "3×2 区域应恰好 6 个变化像素");
    assert!((id.changed_ratio - 6.0 / 200.0).abs() < 1e-12, "{}", id.changed_ratio);
    let expected_mean = 6.0 * (255.0 * 3.0) / (200.0 * 4.0); // 每个变化像素 RGB 各差 255；A 差 0
    assert!((id.mean_abs_diff - expected_mean).abs() < 1e-9, "{} vs {}", id.mean_abs_diff, expected_mean);
    assert_eq!(id.bbox, Some([5, 2, 3, 2]));
    assert!(!id.degraded);
    assert!(id.limitation.is_none());

    let from_url = id.from_data_url.as_deref().expect("fromDataUrl");
    let to_url = id.to_data_url.as_deref().expect("toDataUrl");
    let diff_url = id.diff_data_url.as_deref().expect("diffDataUrl");
    for url in [from_url, to_url, diff_url] {
        assert!(url.starts_with("data:image/png;base64,"), "data URL 必须是 PNG：{}", &url[..32.min(url.len())]);
    }
    // diffDataUrl：旧图灰化 + 变化像素标红（缩略图 20x10，未缩放）。
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    let raw = B64.decode(diff_url.trim_start_matches("data:image/png;base64,")).unwrap();
    let mask = image::load_from_memory(&raw).unwrap().to_rgba8();
    assert_eq!(mask.dimensions(), (w, h));
    assert_eq!(mask.get_pixel(6, 2).0, [239, 51, 64, 255], "变化区域应标红");
    assert_eq!(mask.get_pixel(0, 0).0, [255, 255, 255, 255], "未变化区域应为灰阶旧图");
    let to_decoded = image::load_from_memory(&B64.decode(to_url.trim_start_matches("data:image/png;base64,")).unwrap())
        .unwrap()
        .to_rgba8();
    assert_eq!(to_decoded.get_pixel(6, 2).0, [0, 0, 0, 255]);

    // 共享契约：camelCase JSON 字段名与类型。
    let json = serde_json::to_value(&d).unwrap();
    assert_eq!(json["kind"], "image");
    assert!(json["blocks"].as_array().unwrap().is_empty());
    let ij = json["imageDiff"].as_object().expect("imageDiff");
    let expected_keys: std::collections::BTreeSet<&str> = [
        "fromMediaType", "toMediaType", "fromWidth", "fromHeight", "toWidth", "toHeight", "fromPixels", "toPixels",
        "changedPixels", "changedRatio", "meanAbsDiff", "bbox", "fromDataUrl", "toDataUrl", "diffDataUrl", "degraded", "limitation",
    ]
    .into_iter()
    .collect();
    let actual_keys: std::collections::BTreeSet<&str> = ij.keys().map(String::as_str).collect();
    assert_eq!(actual_keys, expected_keys, "imageDiff 字段必须与共享契约完全一致");
    assert_eq!(ij["bbox"], serde_json::json!([5, 2, 3, 2]));
    assert_eq!(ij["changedPixels"], 6);
    assert_eq!(ij["fromPixels"], 200);
    assert_eq!(ij["degraded"], false);
    assert!(ij["limitation"].is_null());
    assert!(ij["fromDataUrl"].is_string() && ij["toDataUrl"].is_string() && ij["diffDataUrl"].is_string());
}

#[test]
fn ac054_image_identical_is_zero_change() {
    let img = solid(16, 12, 120, 130, 140);
    let bytes = png_of(&img);
    let d = diff_same_file("same.png", &bytes, &bytes);
    assert_eq!(d.kind, "image");
    let id = d.image_diff.as_ref().unwrap();
    assert_eq!(id.changed_pixels, 0);
    assert_eq!(id.changed_ratio, 0.0);
    assert_eq!(id.mean_abs_diff, 0.0);
    assert!(id.bbox.is_none(), "无变化时 bbox 必须为 null");
    assert!(!id.degraded);
    assert!(id.limitation.is_none());
    assert!(id.from_data_url.is_some() && id.to_data_url.is_some() && id.diff_data_url.is_some());
    assert_eq!(id.from_pixels, 16 * 12);
}

#[test]
fn ac054_image_dimension_change_and_oversize_limitations() {
    // 尺寸变化：不做逐像素对比，changed* 置 0，仍给 from/to 缩略图。
    let a = png_of(&solid(20, 10, 255, 255, 255));
    let b = png_of(&solid(30, 10, 255, 255, 255));
    let d = diff_same_file("resized.png", &a, &b);
    assert_eq!(d.kind, "image");
    let id = d.image_diff.as_ref().unwrap();
    assert_eq!((id.from_width, id.from_height, id.to_width, id.to_height), (20, 10, 30, 10));
    assert_eq!((id.from_pixels, id.to_pixels), (200, 300));
    assert_eq!(id.changed_pixels, 0);
    assert_eq!(id.changed_ratio, 0.0);
    assert_eq!(id.mean_abs_diff, 0.0);
    assert!(id.bbox.is_none());
    assert!(id.degraded, "尺寸变化应标记 degraded");
    let lim = id.limitation.clone().unwrap_or_default();
    assert!(lim.contains("尺寸变化") && lim.contains("不做逐像素对比"), "{lim}");
    assert!(id.from_data_url.is_some() && id.to_data_url.is_some(), "尺寸变化仍应给 from/to 缩略图");
    assert!(id.diff_data_url.is_none(), "尺寸变化不做差异图");

    // 大图（单边 > 12000）：跳过像素对比/解码，degraded + limitation，不 OOM；小的一侧仍给缩略图。
    let huge = png_of(&solid(13000, 1, 10, 20, 30)); // 13000×1：单边超限，但像素总数很小，构造/编码开销低
    let small = png_of(&solid(10, 10, 10, 20, 30));
    let big = diff_same_file("huge.png", &huge, &small);
    assert_eq!(big.kind, "image");
    let bid = big.image_diff.as_ref().expect("过大图片仍返回 image 摘要（非 binary）");
    assert_eq!((bid.from_width, bid.from_height), (13000, 1));
    assert_eq!((bid.to_width, bid.to_height), (10, 10));
    assert_eq!(bid.changed_pixels, 0);
    assert!(bid.bbox.is_none());
    assert!(bid.degraded);
    let blim = bid.limitation.clone().unwrap_or_default();
    assert!(blim.contains("过大") && blim.contains("跳过逐像素对比"), "{blim}");
    assert!(bid.from_data_url.is_none(), "超限的大图不应解码生成缩略图");
    assert!(bid.to_data_url.is_some(), "未超限的一侧仍可给缩略图");
    assert!(bid.diff_data_url.is_none());
}

#[test]
fn ac054_image_corrupt_and_unsupported_bytes_are_binary_with_note() {
    let good = png_of(&solid(8, 8, 1, 2, 3));
    let bad = b"this is definitely not an image file".to_vec();
    let d = diff_same_file("broken.png", &good, &bad);
    assert_eq!(d.kind, "binary");
    assert!(d.blocks.is_empty(), "损坏图片不得编造内容块");
    assert!(d.image_diff.is_none(), "binary 不应带 imageDiff");
    let json = serde_json::to_value(&d).unwrap();
    assert!(json.get("imageDiff").is_none(), "imageDiff 为 None 时序列化应省略");
    let note = d.note.clone().unwrap_or_default();
    assert!(note.contains("图片"), "note 应说明图片无法解码：{note}");
    assert!(note.contains("无法解码") || note.contains("解码失败"), "{note}");
    assert!(note.contains("仅比较元数据") || note.contains("仅比较元数据") || note.contains("元数据"), "{note}");
    assert!(!note.contains("PPTX"), "{note}");

    let both_bad = diff_same_file("bad.png", &bad, &bad);
    assert_eq!(both_bad.kind, "binary");
    assert!(both_bad.image_diff.is_none());
    assert!(both_bad.note.as_deref().unwrap_or("").contains("图片"));
}

#[test]
fn ac054_image_formats_supported_png_jpg_gif_webp_bmp_and_mixed_content() {
    // 五种图片格式的编码→解码→像素 diff 全链路（同一文件名、同一扩展名）。
    let mut base = solid(16, 12, 240, 240, 240);
    for y in 3..6 {
        for x in 4..8 {
            base.put_pixel(x, y, image::Rgba([10, 20, 30, 255]));
        }
    }
    let cases: [(&str, image::ImageFormat, &str); 5] = [
        ("png", image::ImageFormat::Png, "image/png"),
        ("jpg", image::ImageFormat::Jpeg, "image/jpeg"),
        ("gif", image::ImageFormat::Gif, "image/gif"),
        ("webp", image::ImageFormat::WebP, "image/webp"),
        ("bmp", image::ImageFormat::Bmp, "image/bmp"),
    ];
    for (ext, fmt, media) in cases {
        let clean = solid(16, 12, 240, 240, 240);
        let clean_bytes = encode_img(&clean, fmt);
        let changed_bytes = encode_img(&base, fmt);
        let d = diff_same_file(&format!("pic.{ext}"), &clean_bytes, &changed_bytes);
        assert_eq!(d.kind, "image", "{ext} 应走 image kind，note={:?}", d.note);
        let id = d.image_diff.as_ref().unwrap_or_else(|| panic!("{ext} 缺 imageDiff"));
        assert_eq!(id.from_media_type, media, "{ext}");
        assert_eq!(id.to_media_type, media, "{ext}");
        assert_eq!((id.from_width, id.from_height), (16, 12), "{ext}");
        assert!(id.changed_pixels > 0, "{ext} 改动区域应被检出");
        if ext == "jpg" {
            // JPEG 有损压缩会把块边界的像素也轻微改变，bbox 允许扩大；只要求落在图内且覆盖改动块。
            let bbox = id.bbox.unwrap_or_else(|| panic!("jpg 应有变化包围盒"));
            assert!(bbox[0] <= 4 && bbox[1] <= 3, "jpg bbox={bbox:?}");
            assert!(bbox[0] + bbox[2] >= 8 && bbox[1] + bbox[3] >= 6, "jpg bbox={bbox:?}");
        } else {
            assert_eq!(id.bbox, Some([4, 3, 4, 3]), "{ext} 编解码后 bbox 仍应精确");
        }
        assert!(id.from_data_url.as_deref().unwrap_or("").starts_with("data:image/png;base64,"), "{ext} 缩略图统一 PNG");
        assert!(!id.degraded, "{ext}");
    }

    // 「png vs jpg」：同一 .png 文件名下内容从 PNG 变为 JPEG（扩展名一致，不触发跨文件 guard）：
    // 解码器按实际内容识别格式，from/to mediaType 各取实际格式，仍做像素 diff。
    let png_bytes = png_of(&solid(16, 12, 255, 255, 255));
    let jpg_bytes = encode_img(&solid(16, 12, 255, 255, 255), image::ImageFormat::Jpeg);
    let d = diff_same_file("mixed.png", &png_bytes, &jpg_bytes);
    assert_eq!(d.kind, "image", "note={:?}", d.note);
    let id = d.image_diff.as_ref().unwrap();
    assert_eq!(id.from_media_type, "image/png");
    assert_eq!(id.to_media_type, "image/jpeg");
    assert_eq!((id.from_width, id.from_height), (16, 12));
    // JPEG 有损编码：绝大多数白像素仍接近白色，允许少量压缩误差；不要求 changedPixels 为 0。
    assert!(id.from_data_url.is_some() && id.to_data_url.is_some() && id.diff_data_url.is_some());
    assert!(!id.degraded);
}

// ===== 6. 跨文件 guard =====

#[test]
fn ac054_cross_file_guard_refuses_content_diff_with_clear_note() {
    let (conn, _root) = setup();
    let task_id = mk_task(&conn);
    let ws = workspace_root(&conn, task_id);
    // 两个不同文件（不同目录、不同文件名）被归到同一逻辑文档 → 不能拿 A 的内容当 B 的旧版对比。
    let a = write_rel(&ws, "01-任务要求/旧稿.txt", "旧文件内容：预算 100 万".as_bytes());
    let b = write_rel(&ws, "02-参考资料/新稿.txt", "新文件内容：预算 200 万，另附说明".as_bytes());
    let _ = (a, b);
    scan(&conn, task_id);
    let files = file::list_files(&conn, task_id, None, None, false).unwrap();
    let fa = files.iter().find(|f| f.relative_path.ends_with("旧稿.txt")).unwrap().id;
    let fb = files.iter().find(|f| f.relative_path.ends_with("新稿.txt")).unwrap().id;
    let doc = file::group_files(&conn, &[fa, fb], None, Some("合并文档")).unwrap();
    let v1 = version::mark_version(&conn, doc.id, Some(fa), None, "旧稿版", None, None).unwrap();
    let v2 = version::mark_version(&conn, doc.id, Some(fb), None, "新稿版", None, None).unwrap();
    assert_ne!(v1.file_id, v2.file_id);

    let d = version_diff::diff_versions(&conn, v1.id, v2.id).unwrap();
    assert_eq!(d.kind, "binary", "跨文件必须 binary");
    assert!(d.blocks.is_empty(), "跨文件不得输出内容级 blocks：{:?}", d.blocks);
    assert!(d.image_diff.is_none());
    assert_eq!(
        d.note.as_deref(),
        Some("两个版本来自不同文件（旧：旧稿.txt / 新：新稿.txt），无法做内容级对比；请在版本历史中选择同一文件的版本。")
    );
    let m = d.metadata.as_ref().expect("metadata 仍应保留");
    assert_eq!(m.from.size, "旧文件内容：预算 100 万".len() as i64);
    assert_eq!(m.to.size, "新文件内容：预算 200 万，另附说明".len() as i64);
    assert!(m.from.source_path.as_deref().unwrap_or("").ends_with("旧稿.txt"));
    // 序列化也不带 imageDiff。
    assert!(serde_json::to_value(&d).unwrap().get("imageDiff").is_none());
}

#[test]
fn ac054_cross_file_guard_also_covers_different_extensions() {
    let (conn, _root) = setup();
    let task_id = mk_task(&conn);
    let ws = workspace_root(&conn, task_id);
    write_rel(&ws, "01-任务要求/说明.txt", "同一段文字".as_bytes());
    write_rel(&ws, "01-任务要求/说明.md", "同一段文字".as_bytes());
    scan(&conn, task_id);
    let files = file::list_files(&conn, task_id, None, None, false).unwrap();
    let ft = files.iter().find(|f| f.relative_path.ends_with("说明.txt")).unwrap().id;
    let fm = files.iter().find(|f| f.relative_path.ends_with("说明.md")).unwrap().id;
    let doc = file::group_files(&conn, &[ft, fm], None, Some("合并文档")).unwrap();
    let v1 = version::mark_version(&conn, doc.id, Some(ft), None, "txt 版", None, None).unwrap();
    let v2 = version::mark_version(&conn, doc.id, Some(fm), None, "md 版", None, None).unwrap();

    let d = version_diff::diff_versions(&conn, v1.id, v2.id).unwrap();
    assert_eq!(d.kind, "binary");
    assert!(d.blocks.is_empty());
    let note = d.note.clone().unwrap_or_default();
    assert!(note.contains("两个版本来自不同文件"), "{note}");
    assert!(note.contains("旧：说明.txt") && note.contains("新：说明.md"), "{note}");
    assert!(note.contains("请在版本历史中选择同一文件的版本"), "{note}");
}

#[test]
fn ac054_doc_word6_and_encrypted_degrade_with_specific_reason() {
    // 直接用 textutil 生成的 .doc：其 WordDocument 流位于 sector 0（offset 512）。
    // 仅改 FIB 的 nFib / flags，CFB 容器与其余结构保持有效，模拟旧格式与加密文档。
    let base = include_bytes!("fixtures/doc_v1.doc").to_vec();
    assert_eq!(u16::from_le_bytes([base[0x1E], base[0x1F]]), 9, "fixture 应为 512 字节扇区");
    let wd = 512usize;

    let mut old = base.clone();
    old[wd + 2..wd + 4].copy_from_slice(&0x0065u16.to_le_bytes()); // Word 6/95 nFib
    let d = diff_same_file("old95.doc", &base, &old);
    assert_eq!(d.kind, "binary");
    assert!(d.blocks.is_empty(), "旧格式不得编造内容块");
    assert!(d.image_diff.is_none());
    let note = d.note.clone().unwrap_or_default();
    assert!(note.contains("Word 6/95") || note.contains("旧版 Word"), "note 应说明 Word6/95：{note}");
    assert!(note.contains(".doc"), "{note}");
    assert!(note.contains("旧元数据") || note.contains("仅元数据") || note.contains("元数据差异"), "{note}");

    let mut encrypted = base.clone();
    let flags = u16::from_le_bytes([encrypted[wd + 0x0A], encrypted[wd + 0x0B]]) | 0x0100;
    encrypted[wd + 0x0A..wd + 0x0C].copy_from_slice(&flags.to_le_bytes());
    let d = diff_same_file("encrypted.doc", &base, &encrypted);
    assert_eq!(d.kind, "binary");
    assert!(d.blocks.is_empty());
    let note = d.note.clone().unwrap_or_default();
    assert!(note.contains("fEncrypted") || note.contains("已加密"), "note 应明示加密导致无法解析：{note}");
    assert!(note.contains("仅元数据") || note.contains("元数据差异"), "{note}");
}


#[test]
fn ac054_office_media_in_docx_and_xlsx_reports_media_blocks() {
    let a = png_of(&solid(6, 6, 255, 0, 0));
    let b = png_of(&solid(6, 6, 0, 0, 255));
    let ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    let doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="{ns}"><w:body><w:p><w:r><w:t>带图片的文档</w:t></w:r></w:p></w:body></w:document>"#
    );
    let refs1: Vec<(&str, &[u8])> = vec![("word/document.xml", doc.as_bytes()), ("word/media/image1.png", a.as_slice())];
    let refs2: Vec<(&str, &[u8])> = vec![("word/document.xml", doc.as_bytes()), ("word/media/image1.png", b.as_slice())];
    let v1 = zip_bytes(&refs1);
    let v2 = zip_bytes(&refs2);
    let d = diff::extract_diff(&v1, &v2, "docx");
    assert!(!d.degraded, "{:?}", d.limitations);
    assert!(d.modified.iter().any(|m| m.locator == "图片 image1.png" && m.before.contains("6×6") && m.after.contains("sha256")), "{:?}", d.modified);
    assert!(!diff::extract_text(&v2, "docx").unwrap().contains("内嵌媒体"));

    let sheet = r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>销售额</t></is></c></row></sheetData></worksheet>"#;
    let x1: Vec<(&str, &[u8])> = vec![("xl/worksheets/sheet1.xml", sheet.as_bytes()), ("xl/media/chart1.png", a.as_slice())];
    let x2: Vec<(&str, &[u8])> = vec![("xl/worksheets/sheet1.xml", sheet.as_bytes()), ("xl/media/chart1.png", b.as_slice())];
    let d = diff::extract_diff(&zip_bytes(&x1), &zip_bytes(&x2), "xlsx");
    assert!(!d.degraded, "{:?}", d.limitations);
    assert!(d.modified.iter().any(|m| m.locator == "图片 chart1.png"), "{:?}", d.modified);
}
