//! S4d 周期总结服务测试：mock 模型 / 范围过滤 / 人工编辑保留原文 / 重试 / 幂等。
//! 本地 mock 模型端点，不依赖外网。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, PeriodScope, Progress, SaveModelInput, Task};
use xingji_lib::services::{
    activity, config, credential, file, model, period_summary, summary, task, topic, version, workspace,
};
use xingji_lib::Connection;

fn setup() -> (Connection, PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn setup_model(conn: &Connection, base: &str) -> i64 {
    credential::enable_mock();
    credential::store("ref-s4d", "secret").unwrap();
    let m = model::save_model(
        conn,
        SaveModelInput {
            name: "M".into(),
            provider: "openai".into(),
            protocol: "openai".into(),
            base_url: base.into(),
            model_key: "m".into(),
            secret_ref: Some("ref-s4d".into()),
            ..Default::default()
        },
    )
    .unwrap();
    model::set_model_route(conn, "period_summary", m.id, None, None).unwrap();
    m.id
}

fn create_task_in(conn: &Connection, topic_id: i64, title: &str) -> Task {
    task::create_task(
        conn,
        CreateTaskInput {
            title: title.into(),
            topic_id: Some(topic_id),
            folder_strategy: Some("auto".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task
}

// ===== mock 模型（返回 overview/risks/nextPlan，可配置前 N 次失败）=====

fn handle(mut stream: TcpStream, count: &Arc<AtomicUsize>, fail_first: usize) {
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
        let content = r#"{"overview":"本期概览","risks":["风险1"],"nextPlan":["计划1"]}"#;
        let obj = serde_json::json!({
            "choices":[{"message":{"content":content}}],
            "usage":{"prompt_tokens":20,"completion_tokens":8}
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

fn start_period_mock(fail_first: usize) -> (String, Arc<AtomicBool>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let count = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        while !stop2.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => handle(stream, &count, fail_first),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });
    (format!("http://127.0.0.1:{port}"), stop)
}

#[test]
fn period_summary_scope_filter_and_structured_content() {
    let (conn, _root) = setup();
    let (base, stop) = start_period_mock(0);
    setup_model(&conn, &base);
    let ta = topic::create_topic(&conn, "专题A", None, None, None).unwrap();
    let tb = topic::create_topic(&conn, "专题B", None, None, None).unwrap();
    let t1 = create_task_in(&conn, ta.id, "任务1");
    let _t2 = create_task_in(&conn, tb.id, "任务2");
    activity::add_activity(&conn, t1.id, "work", "完成需求分析", None).unwrap();

    let scope = PeriodScope { topic_ids: vec![ta.id], task_ids: vec![] };
    let res = period_summary::enqueue(&conn, "week", "2000-01-01", "2099-12-31", Some(scope)).unwrap();
    assert!(res.triggered);
    period_summary::process(&conn, res.summary_id, &|_: Progress| {}).unwrap();
    let ps = period_summary::get_period_summary(&conn, res.summary_id).unwrap();
    assert_eq!(ps.status, "已完成");
    assert_eq!(ps.period_kind, "week");
    let content = ps.content_json.unwrap();
    // 范围过滤：仅专题A 的任务1，不含专题B 的任务2
    let kp = content["keyProgress"].as_array().unwrap();
    assert!(kp.iter().any(|x| x["text"].as_str().unwrap().contains("任务1")));
    assert!(!kp.iter().any(|x| x["text"].as_str().unwrap().contains("任务2")));
    // 事实项 inferred=false，定位引用任务编号
    assert!(kp.iter().all(|x| x["inferred"] == false));
    assert!(kp.iter().any(|x| x["locator"].as_str().unwrap().contains(&t1.code)));
    // 概述/风险/计划来自模型
    assert_eq!(content["overview"].as_str().unwrap(), "本期概览");
    assert!(content["risks"].as_array().unwrap().iter().all(|x| x["inferred"] == true));
    assert!(content["nextPlan"].as_array().unwrap().iter().all(|x| x["inferred"] == true));
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn period_summary_idempotent_retry_and_edit_preserves_original() {
    let (conn, _root) = setup();
    let (base, stop) = start_period_mock(1); // 首次失败，供重试
    setup_model(&conn, &base);
    let ta = topic::create_topic(&conn, "A", None, None, None).unwrap();
    let _t1 = create_task_in(&conn, ta.id, "任务1");
    let scope = PeriodScope { topic_ids: vec![ta.id], task_ids: vec![] };

    let res = period_summary::enqueue(&conn, "week", "2000-01-01", "2099-12-31", Some(scope.clone())).unwrap();
    let sid = res.summary_id;
    // 幂等：同周期+范围+模型+提示词版本 → 返回既有
    let again = period_summary::enqueue(&conn, "week", "2000-01-01", "2099-12-31", Some(scope)).unwrap();
    assert!(!again.triggered);
    assert_eq!(again.summary_id, sid);

    // 首次处理失败（mock 第一次 500）
    period_summary::process(&conn, sid, &|_: Progress| {}).unwrap();
    assert_eq!(period_summary::get_period_summary(&conn, sid).unwrap().status, "失败");
    // 重试成功
    let r = period_summary::retry(&conn, sid).unwrap();
    assert!(r.triggered);
    period_summary::process(&conn, sid, &|_: Progress| {}).unwrap();
    let ps = period_summary::get_period_summary(&conn, sid).unwrap();
    assert_eq!(ps.status, "已完成");
    let ai_content = ps.content_json.clone().unwrap();

    // 人工编辑保留原文 + 持久化 notes
    let edited = serde_json::json!({"overview":"人工修改后的概览"});
    let ps2 = period_summary::update(&conn, sid, edited, Some("人工备注".into())).unwrap();
    let cj2 = ps2.content_json.unwrap();
    assert_eq!(cj2["overview"], "人工修改后的概览");
    assert_eq!(cj2["notes"], "人工备注");
    let oj2 = ps2.original_json.unwrap();
    assert_eq!(oj2, ai_content);
    assert!(oj2.get("notes").is_none(), "originalJson 不含人工 notes");
    // 再次编辑仍保留最初 AI 原稿
    let edited2 = serde_json::json!({"overview":"第二次修改"});
    let ps3 = period_summary::update(&conn, sid, edited2, Some("备注2".into())).unwrap();
    assert_eq!(ps3.content_json.unwrap()["overview"], "第二次修改");
    assert_eq!(ps3.original_json.unwrap(), ai_content);
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn period_modification_locator_includes_task_version_file() {
    let (conn, _root) = setup();
    let (base, stop) = start_period_mock(0);
    let mid = setup_model(&conn, &base);
    model::set_model_route(&conn, "version_summary", mid, None, None).unwrap();
    let ta = topic::create_topic(&conn, "A", None, None, None).unwrap();
    let t1 = create_task_in(&conn, ta.id, "任务1");
    let ws = workspace::primary_for_task(&conn, t1.id).unwrap().unwrap().root_path;
    let f = std::path::Path::new(&ws).join("01-任务要求").join("doc.txt");
    std::fs::write(&f, "v1").unwrap();
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(&conn, t1.id, &mut p, &|| false).unwrap();
    let fid = file::list_files(&conn, t1.id, None, None, false).unwrap()[0].id;
    let doc = file::group_files(&conn, &[fid], None, Some("文档")).unwrap();
    version::mark_version(&conn, doc.id, Some(fid), None, "V0.3", None, None).unwrap();
    std::fs::write(&f, "v2").unwrap();
    file::scan_workspace_sync(&conn, t1.id, &mut p, &|| false).unwrap();
    summary::pump_pending(&conn).unwrap();

    let scope = PeriodScope { topic_ids: vec![ta.id], task_ids: vec![] };
    let res = period_summary::enqueue(&conn, "week", "2000-01-01", "2099-12-31", Some(scope)).unwrap();
    period_summary::process(&conn, res.summary_id, &|_: Progress| {}).unwrap();
    let ps = period_summary::get_period_summary(&conn, res.summary_id).unwrap();
    let content = ps.content_json.unwrap();
    let mods = content["modifications"].as_array().unwrap();
    assert!(!mods.is_empty(), "应有变更摘要修改要点");
    let loc = mods[0]["locator"].as_str().unwrap();
    assert!(loc.contains(&format!("任务 {}", t1.code)), "locator: {loc}");
    assert!(loc.contains("版本"), "locator: {loc}");
    assert!(loc.contains("文件"), "locator: {loc}");
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn period_summary_invalid_kind_and_route_validation() {
    let (conn, _root) = setup();
    // 无路由 → VALIDATION
    assert!(period_summary::enqueue(&conn, "week", "2000-01-01", "2099-12-31", None).is_err());
    let (base, stop) = start_period_mock(0);
    setup_model(&conn, &base);
    // 非法周期类型
    assert!(period_summary::enqueue(&conn, "day", "2000-01-01", "2099-12-31", None).is_err());
    // start > end
    assert!(period_summary::enqueue(&conn, "week", "2099-12-31", "2000-01-01", None).is_err());
    stop.store(true, Ordering::Relaxed);
}