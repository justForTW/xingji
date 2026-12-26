//! S4a 集成测试：AC-13（模型配置与路由流向）、AC-14（用量实测与凭据不外泄）。
//! test_model 用本地 mock HTTP / 错误路径，不依赖外网；凭据走可切换 mock，不触碰真实钥匙串。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use xingji_lib::db;
use xingji_lib::models::{Model, RouteConfig, SaveModelInput};
use xingji_lib::services::{credential, model};
use xingji_lib::Connection;

fn save(conn: &Connection, name: &str, base_url: &str, secret_ref: Option<&str>) -> Model {
    model::save_model(
        conn,
        SaveModelInput {
            name: name.into(),
            provider: "openai".into(),
            protocol: "openai".into(),
            base_url: base_url.into(),
            model_key: "gpt-test".into(),
            secret_ref: secret_ref.map(|s| s.into()),
            ..Default::default()
        },
    )
    .unwrap()
}

// ===== 本地 mock HTTP =====

fn handle(mut stream: TcpStream) {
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
    let body_str = String::from_utf8_lossy(&body);
    let is_stream = body_str.contains("\"stream\":true");
    let resp = if !has_auth {
        "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
    } else if is_stream {
        let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"po\"}}]}\n\ndata: [DONE]\n\n";
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            sse.len(), sse
        )
    } else {
        let json = r#"{"choices":[{"message":{"content":"pong"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}"#;
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            json.len(), json
        )
    };
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn start_mock() -> (String, Arc<AtomicBool>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    std::thread::spawn(move || {
        while !stop2.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => handle(stream),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });
    (format!("http://127.0.0.1:{port}"), stop)
}

// ===== AC-13 =====

#[test]
fn ac13_route_flow_and_fallback() {
    let conn = db::open_in_memory().unwrap();
    let a = save(&conn, "A", "https://a.example.com", None);
    let b = save(&conn, "B", "https://b.example.com", None);
    let cfg = RouteConfig { fallback_authorized: Some(true), ..Default::default() };
    model::set_model_route(&conn, "chat", a.id, Some(b.id), Some(cfg)).unwrap();

    let routes = model::get_model_routes(&conn).unwrap();
    assert_eq!(routes.len(), 3, "固定返回三场景");
    let chat = routes.iter().find(|r| r.scenario == "chat").unwrap();
    assert_eq!(chat.model_id, Some(a.id));
    assert_eq!(chat.fallback_id, Some(b.id));

    assert_eq!(model::resolve_route(&conn, "chat").unwrap().id, a.id);
    model::set_model_enabled(&conn, a.id, false).unwrap();
    assert_eq!(model::resolve_route(&conn, "chat").unwrap().id, b.id, "主停用→备选");
    model::set_model_enabled(&conn, b.id, false).unwrap();
    assert!(model::resolve_route(&conn, "chat").is_err(), "均停用→拒绝");
}

#[test]
fn ac13_route_validation_and_delete_rules() {
    let conn = db::open_in_memory().unwrap();
    let a = save(&conn, "A", "https://a.example.com", None);
    let b = save(&conn, "B", "https://b.example.com", None);

    // 备选未显式授权 → VALIDATION
    assert!(model::set_model_route(&conn, "chat", a.id, Some(b.id), None).is_err());
    // 默认模型停用 → VALIDATION
    model::set_model_enabled(&conn, a.id, false).unwrap();
    assert!(model::set_model_route(&conn, "chat", a.id, None, None).is_err());
    model::set_model_enabled(&conn, a.id, true).unwrap();

    model::set_model_route(&conn, "chat", a.id, None, None).unwrap();
    // 被默认路由引用 → 拒绝删除
    assert!(model::delete_model(&conn, a.id).is_err());

    // A 仅作备选：version_summary→B fallback A；chat 改指向 B
    let cfg = RouteConfig { fallback_authorized: Some(true), ..Default::default() };
    model::set_model_route(&conn, "version_summary", b.id, Some(a.id), Some(cfg)).unwrap();
    model::set_model_route(&conn, "chat", b.id, None, None).unwrap();
    // 仅被 fallback 引用 → 先清空再删
    model::delete_model(&conn, a.id).unwrap();
    let routes = model::get_model_routes(&conn).unwrap();
    let vs = routes.iter().find(|r| r.scenario == "version_summary").unwrap();
    assert_eq!(vs.fallback_id, None);
}

// ===== AC-14 =====

#[test]
fn ac14_measured_usage_and_credential_not_leaked() {
    credential::enable_mock();
    let (base, stop) = start_mock();
    let conn = db::open_in_memory().unwrap();
    let secret = "SUPER-SECRET-KEY-12345";
    credential::store("ref-ac14", secret).unwrap();
    let m = save(&conn, "MockModel", &base, Some("ref-ac14"));
    assert!(m.has_credential);
    assert_eq!(m.secret_ref.as_deref(), Some("ref-ac14"));

    let tr = model::test_model(&conn, m.id).unwrap();
    assert!(tr.connectivity && tr.auth && tr.request && tr.stream, "tr: {tr:?}");

    // 实测用量（来自 mock usage），非估算
    let metrics = model::query_model_metrics(&conn, Some(m.id), None, None, None).unwrap();
    assert!(metrics.requests >= 1);
    assert_eq!(metrics.input_tokens, Some(1));
    assert_eq!(metrics.output_tokens, Some(1));
    assert_eq!(metrics.by_scenario.len(), 3);

    // 凭据明文绝不进 Model/响应/日志
    let models_json = serde_json::to_string(&model::list_models(&conn).unwrap()).unwrap();
    assert!(!models_json.contains(secret), "list_models 泄露凭据");
    assert!(!serde_json::to_string(&tr).unwrap().contains(secret), "test_result 泄露凭据");
    assert!(!serde_json::to_string(&metrics).unwrap().contains(secret), "metrics 泄露凭据");
    // DB 仅存 ref
    let cnt: i64 = conn
        .query_row("SELECT COUNT(*) FROM model_provider WHERE secret_ref='ref-ac14'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(cnt, 1);
    let leak: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM model_provider WHERE base_url LIKE ?1 OR name LIKE ?1 OR secret_ref LIKE ?1",
            [format!("%{secret}%")],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(leak, 0, "DB 不得含凭据明文");

    // tested / testResult 回查
    let listed = model::list_models(&conn).unwrap();
    let got = listed.iter().find(|x| x.id == m.id).unwrap();
    assert!(got.tested);
    assert!(got.test_result.is_some());

    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac14_auth_failure_without_credential() {
    credential::enable_mock();
    let (base, stop) = start_mock();
    let conn = db::open_in_memory().unwrap();
    let m = save(&conn, "NoCred", &base, None);
    let tr = model::test_model(&conn, m.id).unwrap();
    assert!(tr.connectivity);
    assert!(!tr.auth, "无凭据→mock 401");
    assert!(!tr.request);
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac14_test_model_error_path_and_disabled_refusal() {
    let conn = db::open_in_memory().unwrap();
    // 不可达本地端口（连接拒绝），不依赖外网
    let m = save(&conn, "Dead", "http://127.0.0.1:1", None);
    let tr = model::test_model(&conn, m.id).unwrap();
    assert!(!tr.connectivity);
    assert!(tr.error.is_some());
    // 停用拒新请求
    model::set_model_enabled(&conn, m.id, false).unwrap();
    let tr2 = model::test_model(&conn, m.id).unwrap();
    assert!(tr2.error.as_deref().unwrap_or("").contains("停用"));
}

// ===== 模型配置报错可诊断性（401 显式原因 / 凭据缺失 / 密钥空白规范化）=====

/// mock：始终返回 401 + OpenAI 兼容错误体（验证服务端原因被透出）。
fn handle_401(mut stream: TcpStream) {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
        return;
    }
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).unwrap_or(0);
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        let lower = line.to_lowercase();
        if lower.starts_with("content-length:") {
            content_length = line.split(':').nth(1).unwrap_or("0").trim().parse().unwrap_or(0);
        }
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        let _ = reader.read_exact(&mut body);
    }
    let json = r#"{"error":{"message":"Invalid API-key provided.","type":"invalid_request_error","code":"invalid_api_key"}}"#;
    let resp = format!(
        "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        json.len(),
        json
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn start_mock_401() -> (String, Arc<AtomicBool>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    std::thread::spawn(move || {
        while !stop2.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => handle_401(stream),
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
fn ac14_auth_failure_surfaces_provider_message() {
    credential::enable_mock();
    let (base, stop) = start_mock_401();
    let conn = db::open_in_memory().unwrap();
    let m = save(&conn, "BadKey", &base, Some("ref-ac14-badkey"));
    credential::store("ref-ac14-badkey", "sk-invalid").unwrap();
    let tr = model::test_model(&conn, m.id).unwrap();
    assert!(!tr.auth, "401 → auth=false");
    assert!(!tr.request);
    let err = tr.error.unwrap_or_default();
    assert!(
        err.contains("Invalid API-key"),
        "应把服务端 401 原因透出，实际: {err}"
    );
    stop.store(true, Ordering::Relaxed);
}

#[test]
fn ac14_missing_credential_reports_clearly() {
    credential::enable_mock();
    let conn = db::open_in_memory().unwrap();
    // secret_ref 已配置但钥匙串里无此条目（模拟换机/钥匙串被清/旧构建签名变化）
    let m = save(&conn, "MissingCred", "http://127.0.0.1:1", Some("ref-ac14-missing"));
    let tr = model::test_model(&conn, m.id).unwrap();
    assert!(!tr.connectivity);
    assert!(!tr.auth);
    let err = tr.error.unwrap_or_default();
    assert!(
        err.contains("API Key") && err.contains("凭据"),
        "应明确提示凭据缺失，实际: {err}"
    );
}

#[test]
fn credential_store_trims_and_rejects_inner_whitespace() {
    credential::enable_mock();
    // 首尾空白/换行：保存时规范化，读取亦 trim（历史脏数据可恢复）
    credential::store("ref-ac14-trim", "  sk-abc-123  \n").unwrap();
    assert_eq!(credential::get("ref-ac14-trim").unwrap().as_deref(), Some("sk-abc-123"));
    // 内部空白：拒绝并给出可操作提示
    let e = credential::store("ref-ac14-bad", "sk abc").unwrap_err();
    assert!(e.to_string().contains("API Key"), "err: {e}");
}
