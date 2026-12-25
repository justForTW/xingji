//! S5 任务导出（csv/xlsx）。destPath 为目标目录，返回完整文件 path。
//! xlsx 用既有 zip crate 生成最小可用 OOXML（inline strings），无需新增依赖。

use crate::error::{AppError, Result};
use crate::models::ExportResult;
use rusqlite::Connection;
use std::io::Write;
use std::path::Path;

struct ExportRow {
    code: String,
    title: String,
    due_at: String,
    progress: i64,
    completed_at: String,
}

fn collect(conn: &Connection, topic_id: Option<i64>, from: Option<&str>, to: Option<&str>, status: Option<&str>) -> Result<Vec<ExportRow>> {
    let mut sql = String::from("SELECT code, title, due_at, progress, completed_at FROM task WHERE 1=1");
    let mut vals: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(tid) = topic_id { vals.push(Box::new(tid)); sql.push_str(&format!(" AND topic_id = ?{}", vals.len())); }
    if let Some(s) = status.filter(|s| !s.trim().is_empty()) { vals.push(Box::new(s.to_string())); sql.push_str(&format!(" AND status = ?{}", vals.len())); }
    if let Some(f) = from { vals.push(Box::new(f.to_string())); sql.push_str(&format!(" AND substr(due_at,1,10) >= ?{}", vals.len())); }
    if let Some(t) = to { vals.push(Box::new(t.to_string())); sql.push_str(&format!(" AND substr(due_at,1,10) <= ?{}", vals.len())); }
    sql.push_str(" ORDER BY code ASC");
    let refs: Vec<&dyn rusqlite::ToSql> = vals.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), |r| {
        Ok(ExportRow {
            code: r.get(0)?,
            title: r.get(1)?,
            due_at: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
            progress: r.get(3)?,
            completed_at: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
        })
    })?;
    let mut out = Vec::new();
    for r in rows { out.push(r?); }
    Ok(out)
}

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn col_letter(idx: usize) -> String {
    let mut n = idx;
    let mut s = String::new();
    loop {
        s.insert(0, (b'A' + (n % 26) as u8) as char);
        if n < 26 { break; }
        n = n / 26 - 1;
    }
    s
}

fn write_csv(path: &Path, rows: &[ExportRow]) -> Result<()> {
    let mut buf = String::from("\u{FEFF}编号,名称,时限,进度,实际完成时间\n");
    for r in rows {
        buf.push_str(&format!(
            "{},{},{},{},{}\n",
            csv_escape(&r.code), csv_escape(&r.title), csv_escape(&r.due_at), r.progress, csv_escape(&r.completed_at)
        ));
    }
    std::fs::write(path, buf).map_err(AppError::Io)?;
    Ok(())
}

fn write_xlsx(path: &Path, rows: &[ExportRow]) -> Result<()> {
    let headers = ["编号", "名称", "时限", "进度", "实际完成时间"];
    let mut sheet = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>");
    // header row
    sheet.push_str("<row r=\"1\">");
    for (c, h) in headers.iter().enumerate() {
        sheet.push_str(&format!("<c r=\"{}1\" t=\"inlineStr\"><is><t>{}</t></is></c>", col_letter(c), xml_escape(h)));
    }
    sheet.push_str("</row>");
    for (i, r) in rows.iter().enumerate() {
        let rn = i + 2;
        sheet.push_str(&format!("<row r=\"{rn}\">"));
        let cells = [r.code.clone(), r.title.clone(), r.due_at.clone(), r.progress.to_string(), r.completed_at.clone()];
        for (c, val) in cells.iter().enumerate() {
            let refc = format!("{}{}", col_letter(c), rn);
            if c == 3 {
                sheet.push_str(&format!("<c r=\"{refc}\"><v>{}</v></c>", xml_escape(val)));
            } else {
                sheet.push_str(&format!("<c r=\"{refc}\" t=\"inlineStr\"><is><t>{}</t></is></c>", xml_escape(val)));
            }
        }
        sheet.push_str("</row>");
    }
    sheet.push_str("</sheetData></worksheet>");

    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>";
    let workbook = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"任务\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>";
    let wb_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>";

    let file = std::fs::File::create(path).map_err(AppError::Io)?;
    let mut zip = zip::ZipWriter::new(file);
    let opts: zip::write::FileOptions<()> = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, content) in [
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", rels),
        ("xl/workbook.xml", workbook),
        ("xl/_rels/workbook.xml.rels", wb_rels),
        ("xl/worksheets/sheet1.xml", sheet.as_str()),
    ] {
        zip.start_file(name, opts).map_err(|e| AppError::Internal(format!("xlsx 写入失败：{e}")))?;
        zip.write_all(content.as_bytes()).map_err(AppError::Io)?;
    }
    zip.finish().map_err(|e| AppError::Internal(format!("xlsx 收尾失败：{e}")))?;
    Ok(())
}

pub fn export_tasks(conn: &Connection, topic_id: Option<i64>, from: Option<&str>, to: Option<&str>, status: Option<&str>, format: &str, dest_path: &str) -> Result<ExportResult> {
    let fmt = format.trim().to_lowercase();
    if fmt != "csv" && fmt != "xlsx" {
        return Err(AppError::InvalidArg("format 应为 csv 或 xlsx".into()));
    }
    let dest = Path::new(dest_path);
    if !dest.is_dir() {
        return Err(AppError::InvalidArg("destPath 须为目标目录".into()));
    }
    let rows = collect(conn, topic_id, from, to, status)?;
    let stamp = chrono::Local::now().format("%Y%m%d");
    let filename = format!("任务导出-{stamp}.{fmt}");
    let path = dest.join(filename);
    if fmt == "csv" { write_csv(&path, &rows)?; } else { write_xlsx(&path, &rows)?; }
    Ok(ExportResult { path: path.to_string_lossy().into_owned() })
}