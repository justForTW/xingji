//! S4b 集成测试：AC-09（保存触发/固定版本对/不重复触发）、
//! AC-10（模型失败可重试、差异分类与定位和实际一致）。
//! 用生成的 DOCX/TXT fixture + 本地 mock 模型端点，不依赖外网。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress, SaveModelInput, Task};
use xingji_lib::services::{activity, ai_job, config, credential, file, model, summary, task, topic, version};
use xingji_lib::Connection;

fn setup() -> (Connection, PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn prepare_task(conn: &Connection) -> (Task, String) {
    let t = topic::create_topic(conn, "专题", None, None, None).unwrap();
    let out = task::create_task(
        conn,
        CreateTaskInput {
            title: "任务".into(),
            topic_id: Some(t.id),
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

fn setup_model(conn: &Connection, base: &str) -> i64 {
    credential::enable_mock();
    credential::store("ref-s4b", "secret").unwrap();
    let m = model::save_model(
        conn,
        SaveModelInput {
            name: "M".into(),
            provider: "openai".into(),
            protocol: "openai".into(),
            base_url: base.into(),
            model_key: "m".into(),
            secret_ref: Some("ref-s4b".into()),
            ..Default::default()
        },
    )
    .unwrap();
    model::set_model_route(conn, "version_summary", m.id, None, None).unwrap();
    m.id
}

/// 生成两个版本（v1 业务基线 + v2 快照），v2 扫描时自动入队总结。
fn make_two_versions(
    conn: &Connection,
    task_id: i64,
    ws: &str,
    ext: &str,
    from: &[u8],
    to: &[u8],
) -> (i64, i64, i64) {
    let dir = PathBuf::from(ws).join("01-任务要求");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join(format!("doc.{ext}"));
    std::fs::write(&f, from).unwrap();
    scan(conn, task_id);
    let fid = file::list_files(conn, task_id, None, None, false).unwrap()[0].id;
    let doc = file::group_files(conn, &[fid], None, Some("文档")).unwrap();
    let v1 = version::mark_version(conn, doc.id, Some(fid), None, "v1", None, None).unwrap();
    std::fs::write(&f, to).unwrap();
    scan(conn, task_id);
    let versions = version::list_versions(conn, doc.id, None).unwrap();
    let v2 = versions.iter().find(|v| v.id != v1.id).unwrap();
    (doc.id, v1.id, v2.id)
}

// ===== DOCX fixture（zip + word/document.xml）=====

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn make_docx(paragraphs: &[&str], table: Option<&[&[&str]]>) -> Vec<u8> {
    let mut body = String::new();
    for p in paragraphs {
        body.push_str(&format!("<w:p><w:r><w:t>{}</w:t></w:r></w:p>", escape_xml(p)));
    }
    if let Some(rows) = table {
        body.push_str("<w:tbl>");
        for row in rows {
            body.push_str("<w:tr>");
            for cell in *row {
                body.push_str(&format!(
                    "<w:tc><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:tc>",
                    escape_xml(cell)
                ));
            }
            body.push_str("</w:tr>");
        }
        body.push_str("</w:tbl>");
    }
    let document = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
         <w:body>{}</w:body></w:document>",
        body
    );
    let mut buf = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(document.as_bytes()).unwrap();
        zip.finish().unwrap();
    }
    buf
}

// ===== mock 模型端点（可配置前 N 次失败）=====

fn handle_summary(mut stream: TcpStream, count: &Arc<AtomicUsize>, fail_first: usize) {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
        return;
    }
    let mut content_length = 0usize;
    let mut has_auth = false;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).unwrap_or(0);
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        let lower = line.to_lowercase();
        if lower.starts_with("authorization:") {
            has_auth = true;
        }
        if lower.starts_with("content-length:") {
            content_length = line.split(':').nth(1).unwrap_or("0").trim().parse().unwrap_or(0);
        }
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        let _ = reader.read_exact(&mut body);
    }
    let n = count.fetch_add(1, Ordering::Relaxed) + 1;
    let resp = if !has_auth {
        "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
    } else if n <= fail_first {
        "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
    } else {
        let content = r#"{"overview":"版本更新","keyImpacts":["结论变化"]}"#;
        let obj = serde_json::json!({
            "choices":[{"message":{"content":content}}],
            "usage":{"prompt_tokens":10,"completion_tokens":5}
        });
        let json = obj.to_string();
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            json.len(), json
        )
    };
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn start_summary_mock(fail_first: usize) -> (String, Arc<AtomicBool>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let count = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        while !stop2.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => handle_summary(stream, &count, fail_first),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });
    (format!("http://127.0.0.1:{port}"), stop)
}

// ===== AC-09 =====

#[test]
fn ac09_save_triggers_fixed_pair_and_no_duplicate() {
    let (conn, _root) = setup();
    let (base, stop) = start_summary_mock(0);
    setup_model(&conn, &base);
    let (t, ws) = prepare_task(&conn);
    let (doc, v1, v2) = make_two_versions(&conn, t.id, &ws, "txt", b"alpha\nbeta", b"alpha\nbeta\ngamma");

    // 保存（扫描快照）自动触发，版本对固定
    let sums = summary::list_summaries(&conn, Some(doc), None).unwrap();
    assert_eq!(sums.len(), 1);
    assert_eq!(sums[0].from_version_id, v1);
    assert_eq!(sums[0].to_version_id, v2);
    assert_eq!(sums[0].status, "待处理");

    summary::pump_pending(&conn).unwrap();
    let s = summary::get_summary(&conn, sums[0].id).unwrap();
    assert_eq!(s.status, "已完成");
    assert!(s.summary_json.is_some());

    // 重复入队 → 不重复触发，返回既有
    let again = summary::enqueue(&conn, doc, Some(v1), v2).unwrap();
    assert!(!again.triggered);
    assert_eq!(again.summary_id, sums[0].id);
    assert_eq!(summary::list_summaries(&conn, Some(doc), None).unwrap().len(), 1);

    // from==to / 同哈希 → VALIDATION
    assert!(summary::enqueue(&conn, doc, Some(v2), v2).is_err());

    stop.store(true, Ordering::Relaxed);
}

// ===== AC-10 =====

#[test]
fn ac10_diff_classification_matches_reality_txt() {
    let (conn, _root) = setup();
    let (base, stop) = start_summary_mock(0);
    setup_model(&conn, &base);
    let (t, ws) = prepare_task(&conn);
    let from = "第一段\n第二段\n结论：通过";
    let to = "第一段\n新增段落\n结论：驳回";
    let (doc, _v1, _v2) = make_two_versions(&conn, t.id, &ws, "txt", from.as_bytes(), to.as_bytes());
    let sums = summary::list_summaries(&conn, Some(doc), None).unwrap();
    summary::process(&conn, sums[0].id, &|_, _| {}).unwrap();
    let s = summary::get_summary(&conn, sums[0].id).unwrap();
    assert_eq!(s.status, "已完成");
    let c = s.summary_json.unwrap();
    assert!(c.additions.iter().any(|x| x.text == "新增段落"), "additions: {:?}", c.additions);
    assert!(c.deletions.iter().any(|x| x.text == "第二段"), "deletions: {:?}", c.deletions);
    assert!(
        c.modifications.iter().any(|m| m.text.contains("结论：通过") && m.text.contains("结论：驳回")),
        "modifications: {:?}", c.modifications
    );
    assert!(!c.sources.is_empty());
    // 差异项 inferred=false，模型影响项 inferred=true
    assert!(c.additions.iter().all(|x| !x.inferred));
    assert!(!c.impacts.is_empty() && c.impacts.iter().all(|i| i.inferred));
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac10_diff_docx_paragraph_and_table_locator() {
    let (conn, _root) = setup();
    let (base, stop) = start_summary_mock(0);
    setup_model(&conn, &base);
    let (t, ws) = prepare_task(&conn);
    let from = make_docx(&["引言", "旧结论"], Some(&[&["指标", "100"]]));
    let to = make_docx(&["引言", "新结论", "补充说明"], Some(&[&["指标", "200"]]));
    let (doc, _v1, _v2) = make_two_versions(&conn, t.id, &ws, "docx", &from, &to);
    let sums = summary::list_summaries(&conn, Some(doc), None).unwrap();
    summary::process(&conn, sums[0].id, &|_, _| {}).unwrap();
    let s = summary::get_summary(&conn, sums[0].id).unwrap();
    assert_eq!(s.status, "已完成");
    let c = s.summary_json.unwrap();
    assert!(c.additions.iter().any(|x| x.text == "补充说明"), "additions: {:?}", c.additions);
    assert!(
        c.modifications.iter().any(|m| m.text.contains("旧结论") && m.text.contains("新结论")),
        "modifications: {:?}", c.modifications
    );
    assert!(
        c.modifications.iter().any(|m| m.text == "100 → 200" && m.locator.as_deref().unwrap_or("").contains("表1")),
        "table modifications: {:?}", c.modifications
    );
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac10_model_failure_retryable() {
    let (conn, _root) = setup();
    let (base, stop) = start_summary_mock(1); // 首次请求失败
    setup_model(&conn, &base);
    let (t, ws) = prepare_task(&conn);
    let (doc, _v1, _v2) = make_two_versions(&conn, t.id, &ws, "txt", b"one", b"one\ntwo");
    let sums = summary::list_summaries(&conn, Some(doc), None).unwrap();
    let sid = sums[0].id;
    summary::process(&conn, sid, &|_, _| {}).unwrap();
    let s = summary::get_summary(&conn, sid).unwrap();
    assert_eq!(s.status, "失败");
    assert!(s.error.is_some());

    // 重试 → 成功（mock 第二次返回 200）
    let r = summary::retry(&conn, sid).unwrap();
    assert!(r.triggered);
    summary::process(&conn, sid, &|_, _| {}).unwrap();
    let s2 = summary::get_summary(&conn, sid).unwrap();
    assert_eq!(s2.status, "已完成");
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac10_cancel_skips_with_reason_and_can_regenerate() {
    let (conn, _root) = setup();
    let (base, stop) = start_summary_mock(0);
    setup_model(&conn, &base);
    let (t, ws) = prepare_task(&conn);
    let (doc, v1, v2) = make_two_versions(&conn, t.id, &ws, "txt", b"a", b"a\nb");
    let sums = summary::list_summaries(&conn, Some(doc), None).unwrap();
    let sid = sums[0].id;
    let job_id = ai_job::latest_job_for_summary(&conn, sid).unwrap().unwrap();
    summary::cancel(&conn, job_id).unwrap();
    let s = summary::get_summary(&conn, sid).unwrap();
    assert_eq!(s.status, "跳过");
    assert_eq!(s.error.as_deref(), Some("用户取消分析"));
    // 取消后可重新生成
    let re = summary::enqueue(&conn, doc, Some(v1), v2).unwrap();
    assert!(re.triggered);
    assert_eq!(re.summary_id, sid);
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac10_activity_event_carries_summary_id() {
    let (conn, _root) = setup();
    let (base, stop) = start_summary_mock(0);
    setup_model(&conn, &base);
    let (t, ws) = prepare_task(&conn);
    let (doc, _v1, _v2) = make_two_versions(&conn, t.id, &ws, "txt", b"a", b"a\nb");
    let sums = summary::list_summaries(&conn, Some(doc), None).unwrap();
    let sid = sums[0].id;
    summary::process(&conn, sid, &|_, _| {}).unwrap();
    let acts = activity::list_activity(&conn, t.id).unwrap();
    let ai = acts.iter().find(|a| a.action == "AI 变更总结").expect("应有 AI 变更总结事件");
    assert_eq!(ai.summary_id, Some(sid));
    assert_eq!(ai.actor, "system");
    stop.store(true, Ordering::Relaxed);
}