//! V1.1 P0 #1 / P1 #8 回归：常驻 AI 总结 Worker（自动消费 pending）、
//! 瞬时失败有界重试 + 退避、永久失败不重试不阻塞、全局 pump 串行去重。
//! 使用文件库 + 独立 DB 连接（模拟真实运行方式）与本地 mock 模型端点，不依赖外网。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress, SaveModelInput, Task};
use xingji_lib::services::{
    activity, ai_job, config, credential, file, model, period_summary, summary, task, topic, version,
};
use xingji_lib::Connection;

// ===== 文件库测试环境（Worker 需要独立连接，不能用内存库）=====

struct Env {
    _dir: tempfile::TempDir,
    db_path: PathBuf,
    conn: Connection,
}

fn setup_env() -> Env {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("xingji-worker.db");
    let root = dir.path().join("root");
    let snaps = dir.path().join("snapshots");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(&snaps).unwrap();
    let conn = db::open(&db_path).unwrap();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    Env { _dir: dir, db_path, conn }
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

fn setup_model(conn: &Connection, base: &str, scenarios: &[&str]) -> i64 {
    credential::enable_mock();
    credential::store("ref-v03-worker", "secret").unwrap();
    let m = model::save_model(
        conn,
        SaveModelInput {
            name: "M".into(),
            provider: "openai".into(),
            protocol: "openai".into(),
            base_url: base.into(),
            model_key: "m".into(),
            secret_ref: Some("ref-v03-worker".into()),
            ..Default::default()
        },
    )
    .unwrap();
    for s in scenarios {
        model::set_model_route(conn, s, m.id, None, None).unwrap();
    }
    m.id
}

fn scan(conn: &Connection, task_id: i64) {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, task_id, &mut p, &|| false).unwrap();
}

/// 新建文档并制造 v1→v2 两个版本；第二次 scan 创建快照时自动入队变更总结。
fn add_two_version_doc(
    conn: &Connection,
    task_id: i64,
    ws: &str,
    name: &str,
    from: &str,
    to: &str,
) -> (i64, i64, i64) {
    let dir = PathBuf::from(ws).join("01-任务要求");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join(format!("{name}.txt"));
    std::fs::write(&f, from).unwrap();
    scan(conn, task_id);
    let fid = file::list_files(conn, task_id, None, None, false)
        .unwrap()
        .into_iter()
        .find(|x| x.name == format!("{name}.txt"))
        .unwrap_or_else(|| panic!("未找到刚写入的文件 {name}.txt"))
        .id;
    let doc = file::group_files(conn, &[fid], None, Some(name)).unwrap();
    let v1 = version::mark_version(conn, doc.id, Some(fid), None, "v1", None, None).unwrap();
    std::fs::write(&f, to).unwrap();
    scan(conn, task_id);
    let versions = version::list_versions(conn, doc.id, None).unwrap();
    let v2 = versions.iter().find(|v| v.id != v1.id).unwrap().id;
    (doc.id, v1.id, v2)
}

fn wait_until<F: FnMut() -> bool>(timeout: Duration, mut f: F) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if f() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// (job_id, status, retry_count) —— 某总结的最新作业。
fn latest_job(conn: &Connection, summary_id: i64) -> (i64, String, i64) {
    let jid = ai_job::latest_job_for_summary(conn, summary_id)
        .unwrap()
        .expect("总结应有对应作业");
    conn.query_row(
        "SELECT id, status, retry_count FROM ai_job WHERE id=?1",
        [jid],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .unwrap()
}

fn summary_status(conn: &Connection, sid: i64) -> String {
    summary::get_summary(conn, sid).unwrap().status
}

// ===== 本地 mock 模型端点（可配置前 N 次失败、失败状态码、响应延迟）=====

fn handle(mut stream: TcpStream, count: &Arc<AtomicUsize>, fail_first: usize, fail_status: u16) {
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
        format!("HTTP/1.1 {fail_status} Mock Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    } else {
        // 同时含变更总结与周期总结所需字段，两种总结都能解析
        let content = r#"{"overview":"版本更新","keyImpacts":["结论变化"],"risks":["风险1"],"nextPlan":["计划1"]}"#;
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

struct Mock {
    base: String,
    stop: Arc<AtomicBool>,
    count: Arc<AtomicUsize>,
}

impl Mock {
    fn start(fail_first: usize, fail_status: u16, delay: Duration) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let count = Arc::new(AtomicUsize::new(0));
        let count2 = count.clone();
        std::thread::spawn(move || {
            while !stop2.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        if !delay.is_zero() {
                            std::thread::sleep(delay);
                        }
                        handle(stream, &count2, fail_first, fail_status);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        Mock { base: format!("http://127.0.0.1:{port}"), stop, count }
    }

    fn hits(&self) -> usize {
        self.count.load(Ordering::Relaxed)
    }
}

impl Drop for Mock {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

// ===== 1) 保存 → 自动入队 pending → 常驻 Worker 自动消费（无需重启/手动扫描）=====

#[test]
fn worker_auto_consumes_scan_enqueued_summary_without_restart() {
    let env = setup_env();
    let mock = Mock::start(0, 500, Duration::ZERO);
    setup_model(&env.conn, &mock.base, &["version_summary"]);
    let (t, ws) = prepare_task(&env.conn);
    let (doc, _v1, _v2) = add_two_version_doc(&env.conn, t.id, &ws, "docA", "alpha\nbeta", "alpha\nbeta\ngamma");

    // scan 已自动入队 pending 总结（旧实现此时会一直 pending 到重启/手动扫描）
    let sums = summary::list_summaries(&env.conn, Some(doc), None).unwrap();
    assert_eq!(sums.len(), 1);
    let sid = sums[0].id;
    assert_eq!(sums[0].status, "待处理");
    assert_eq!(ai_job::pending(&env.conn, "version_summary").unwrap().len(), 1);

    // 不重启、不手动扫描/pump：仅启动常驻 Worker
    let worker = summary::spawn_ai_worker(
        env.db_path.to_string_lossy().to_string(),
        Duration::from_millis(60),
    );
    let done = wait_until(Duration::from_secs(15), || summary_status(&env.conn, sid) == "已完成");
    worker.stop();

    assert!(done, "常驻 Worker 应自动消费 watch 保存产生的 pending 总结，无需重启/手动扫描");
    let s = summary::get_summary(&env.conn, sid).unwrap();
    assert_eq!(s.status, "已完成");
    assert!(s.summary_json.is_some());
    assert_eq!(s.summary_json.unwrap().overview, "版本更新");
    let (_, job_status, _) = latest_job(&env.conn, sid);
    assert_eq!(job_status, "completed");
    assert_eq!(mock.hits(), 1, "一次总结只应调用一次模型");
}

// ===== 2) 周期总结同样由常驻 Worker 消费 =====

#[test]
fn worker_auto_consumes_pending_period_summary() {
    let env = setup_env();
    let mock = Mock::start(0, 500, Duration::ZERO);
    setup_model(&env.conn, &mock.base, &["period_summary"]);
    let (t, _ws) = prepare_task(&env.conn);
    activity::add_activity(&env.conn, t.id, "work", "完成需求分析", None).unwrap();
    let res = period_summary::enqueue(&env.conn, "week", "2000-01-01", "2099-12-31", None).unwrap();
    assert!(res.triggered);
    let sid = res.summary_id;
    assert_eq!(period_summary::get_period_summary(&env.conn, sid).unwrap().status, "待处理");
    assert_eq!(ai_job::pending(&env.conn, "period_summary").unwrap().len(), 1);

    let worker = summary::spawn_ai_worker(
        env.db_path.to_string_lossy().to_string(),
        Duration::from_millis(60),
    );
    let done = wait_until(Duration::from_secs(15), || {
        period_summary::get_period_summary(&env.conn, sid)
            .map(|p| p.status == "已完成")
            .unwrap_or(false)
    });
    worker.stop();

    assert!(done, "常驻 Worker 应自动消费 pending 周期总结");
    let ps = period_summary::get_period_summary(&env.conn, sid).unwrap();
    assert_eq!(ps.status, "已完成");
    assert_eq!(ps.content_json.as_ref().unwrap()["overview"].as_str(), Some("版本更新"));
    let jid = ai_job::latest_job_for(&env.conn, "period_summary", sid).unwrap().unwrap();
    let job_status: String = env
        .conn
        .query_row("SELECT status FROM ai_job WHERE id=?1", [jid], |r| r.get(0))
        .unwrap();
    assert_eq!(job_status, "completed");
    assert_eq!(mock.hits(), 1);
}

// ===== 3) 瞬时失败（5xx）：有界重试 + 退避，耗尽后标失败，不阻塞后续作业 =====

#[test]
fn transient_failure_is_bounded_retried_and_does_not_block_next_job() {
    let env = setup_env();
    // 前 3 次（1 次首试 + AUTO_RETRY_MAX 次重试）返回 500，第 4 次成功
    let mock = Mock::start(3, 500, Duration::ZERO);
    setup_model(&env.conn, &mock.base, &["version_summary"]);
    let (t, ws) = prepare_task(&env.conn);
    let (doc_a, _, _) = add_two_version_doc(&env.conn, t.id, &ws, "docA", "a1", "a1\na2");
    let sid_a = summary::list_summaries(&env.conn, Some(doc_a), None).unwrap()[0].id;

    let worker = summary::spawn_ai_worker(
        env.db_path.to_string_lossy().to_string(),
        Duration::from_millis(60),
    );
    let failed = wait_until(Duration::from_secs(25), || summary_status(&env.conn, sid_a) == "失败");
    assert!(failed, "瞬时失败重试耗尽后应标记失败");
    let s = summary::get_summary(&env.conn, sid_a).unwrap();
    assert_eq!(s.status, "失败");
    assert!(s.error.as_deref().unwrap_or("").contains("500"), "error: {:?}", s.error);
    assert_eq!(
        mock.hits(),
        1 + summary::AUTO_RETRY_MAX as usize,
        "应为首试 + 有界自动重试（不能无限循环）"
    );
    let (_, job_status, retries) = latest_job(&env.conn, sid_a);
    assert_eq!(job_status, "failed");
    assert_eq!(retries, summary::AUTO_RETRY_MAX);
    assert_eq!(
        summary::list_summaries(&env.conn, Some(doc_a), None).unwrap().len(),
        1,
        "自动重试不应重复创建总结行"
    );

    // 失败作业不阻塞后续：再保存一个文档 → 新的 pending 总结应由同一 Worker 消费成功
    let (doc_b, _, _) = add_two_version_doc(&env.conn, t.id, &ws, "docB", "b1", "b1\nb2");
    let sid_b = summary::list_summaries(&env.conn, Some(doc_b), None).unwrap()[0].id;
    let done = wait_until(Duration::from_secs(15), || summary_status(&env.conn, sid_b) == "已完成");
    assert!(done, "瞬时失败/重试耗尽不应阻塞后续总结");
    assert_eq!(mock.hits(), 4, "后续总结只再调用一次模型");

    // 再等一段时间：确认失败作业不会复活/继续循环调用模型
    std::thread::sleep(Duration::from_millis(1300));
    assert_eq!(mock.hits(), 4, "自动重试耗尽后不得继续调用模型");
    assert_eq!(summary_status(&env.conn, sid_a), "失败");

    worker.stop();
}

// ===== 4) 永久失败（4xx）：不自动重试，标失败且不阻塞后续 =====

#[test]
fn permanent_failure_is_marked_failed_without_retry_and_does_not_block() {
    let env = setup_env();
    // 第 1 次返回 400 Bad Request（永久错误，不重试）；之后请求成功
    let mock = Mock::start(1, 400, Duration::ZERO);
    setup_model(&env.conn, &mock.base, &["version_summary"]);
    let (t, ws) = prepare_task(&env.conn);
    let (doc_a, _, _) = add_two_version_doc(&env.conn, t.id, &ws, "docA", "p1", "p1\np2");
    let sid_a = summary::list_summaries(&env.conn, Some(doc_a), None).unwrap()[0].id;

    let worker = summary::spawn_ai_worker(
        env.db_path.to_string_lossy().to_string(),
        Duration::from_millis(60),
    );
    let failed = wait_until(Duration::from_secs(15), || summary_status(&env.conn, sid_a) == "失败");
    assert!(failed, "永久失败应直接标记失败");
    let (_, job_status, retries) = latest_job(&env.conn, sid_a);
    assert_eq!(job_status, "failed");
    assert_eq!(retries, 0, "永久失败不应消耗自动重试额度");
    // 等过第一个退避窗口，确认 4xx 没有被自动重试
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(mock.hits(), 1, "4xx 永久失败不得自动重试");
    assert_eq!(summary_status(&env.conn, sid_a), "失败");

    // 后续作业不被阻塞
    let (doc_b, _, _) = add_two_version_doc(&env.conn, t.id, &ws, "docB", "q1", "q1\nq2");
    let sid_b = summary::list_summaries(&env.conn, Some(doc_b), None).unwrap()[0].id;
    let done = wait_until(Duration::from_secs(15), || summary_status(&env.conn, sid_b) == "已完成");
    assert!(done, "永久失败不应阻塞后续总结");
    assert_eq!(mock.hits(), 2);
    worker.stop();
}

// ===== 5) 全局 pump 锁：多个线程并发 pump 同一 pending job → 只处理一次 =====

#[test]
fn concurrent_pumps_process_each_job_once() {
    let env = setup_env();
    // 模型端点每次延迟 300ms，放大并发窗口
    let mock = Mock::start(0, 500, Duration::from_millis(300));
    setup_model(&env.conn, &mock.base, &["version_summary"]);
    let (t, ws) = prepare_task(&env.conn);
    let (doc, _, _) = add_two_version_doc(&env.conn, t.id, &ws, "docC", "c1", "c1\nc2");
    let sid = summary::list_summaries(&env.conn, Some(doc), None).unwrap()[0].id;

    // 4 个线程各自独立连接并发 pump（模拟 Worker / watch 触发 / 手动扫描线程同时到达）
    let mut handles = Vec::new();
    for _ in 0..4 {
        let dbp = env.db_path.clone();
        handles.push(std::thread::spawn(move || {
            let c = db::open(&dbp).unwrap();
            let _ = summary::pump_pending(&c);
        }));
    }
    for h in handles {
        h.join().unwrap();
    }

    assert_eq!(summary_status(&env.conn, sid), "已完成");
    assert_eq!(mock.hits(), 1, "全局 pump 锁应保证同一 job 只被处理一次");
    let (_, job_status, _) = latest_job(&env.conn, sid);
    assert_eq!(job_status, "completed");
}

// ===== 6) watch 补扫后 best-effort 触发 pump（无需 Worker 轮询也能完成）=====

#[test]
fn spawn_pump_once_consumes_pending_summary() {
    let env = setup_env();
    let mock = Mock::start(0, 500, Duration::ZERO);
    setup_model(&env.conn, &mock.base, &["version_summary"]);
    let (t, ws) = prepare_task(&env.conn);
    let (doc, _, _) = add_two_version_doc(&env.conn, t.id, &ws, "docD", "d1", "d1\nd2");
    let sid = summary::list_summaries(&env.conn, Some(doc), None).unwrap()[0].id;
    assert_eq!(summary_status(&env.conn, sid), "待处理");

    // 等价 watch rescan_once 末尾的触发：异步 pump 一次
    summary::spawn_pump_once(env.db_path.to_string_lossy().to_string());
    let done = wait_until(Duration::from_secs(10), || summary_status(&env.conn, sid) == "已完成");
    assert!(done, "watch 补扫后触发的 pump 应完成自动总结");
    assert_eq!(mock.hits(), 1);
}
