use crate::error::{AppError, Result};
use crate::models::{
    DeleteResult, Metrics, Model, ModelRoute, SaveModelInput, ScenarioMetrics, TestResult,
};
use crate::services::credential;
use rusqlite::{params, Connection, Row, ToSql};
use serde_json::Value;
use std::io::Read;
use std::time::{Duration, Instant};

const MODEL_SELECT: &str = "SELECT m.id, m.provider_id, p.name, p.provider, p.protocol, p.base_url, \
    p.secret_ref, m.model_key, m.context_limit, m.capabilities, m.timeout_ms, m.enabled, p.enabled, \
    (SELECT outcome FROM model_metric WHERE model_id = m.id ORDER BY id DESC LIMIT 1) AS test_status, \
    m.created_at FROM model m JOIN model_provider p ON p.id = m.provider_id";

fn model_from_row(row: &Row) -> rusqlite::Result<Model> {
    let caps_raw: Option<String> = row.get(9)?;
    let capabilities = caps_raw
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();
    Ok(Model {
        id: row.get(0)?,
        provider_id: row.get(1)?,
        name: row.get(2)?,
        provider: row.get(3)?,
        protocol: row.get(4)?,
        base_url: row.get(5)?,
        secret_ref: row.get(6)?,
        model_key: row.get(7)?,
        context_limit: row.get(8)?,
        capabilities,
        timeout_ms: row.get(10)?,
        enabled: row.get::<_, i64>(11)? != 0,
        provider_enabled: row.get::<_, i64>(12)? != 0,
        test_status: row.get(13)?,
        created_at: row.get(14)?,
    })
}

fn load_model(conn: &Connection, id: i64) -> Result<Model> {
    let sql = format!("{MODEL_SELECT} WHERE m.id = ?1");
    conn.query_row(&sql, [id], model_from_row)
        .map_err(|e| super::map_query_error(e, "模型"))
}

pub fn list_models(conn: &Connection) -> Result<Vec<Model>> {
    let mut stmt = conn.prepare(&format!("{MODEL_SELECT} ORDER BY m.id ASC"))?;
    let rows = stmt.query_map([], model_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 出站白名单：仅 http/https 且主机非空（端点须为已注册服务商地址）。
fn validate_base_url(url: &str) -> Result<()> {
    let u = url.trim();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err(AppError::Validation("仅允许 http/https 端点".into()));
    }
    let host = u.split("://").nth(1).unwrap_or("").split('/').next().unwrap_or("");
    if host.is_empty() {
        return Err(AppError::Validation("端点地址缺少主机".into()));
    }
    Ok(())
}

pub fn save_model(conn: &Connection, input: SaveModelInput) -> Result<Model> {
    if input.name.trim().is_empty()
        || input.provider.trim().is_empty()
        || input.protocol.trim().is_empty()
        || input.model_key.trim().is_empty()
    {
        return Err(AppError::Validation("名称/服务商/协议/模型标识不能为空".into()));
    }
    validate_base_url(&input.base_url)?;
    let caps_json = input
        .capabilities
        .as_ref()
        .map(|c| serde_json::to_string(c).unwrap_or_default());
    let timeout = input.timeout_ms.unwrap_or(30000);
    let enabled = input.enabled.unwrap_or(true);
    match input.id {
        Some(id) => {
            let m = load_model(conn, id)?;
            let secret_ref = input.secret_ref.clone().or(m.secret_ref.clone());
            conn.execute(
                "UPDATE model_provider SET name=?1, provider=?2, protocol=?3, base_url=?4, secret_ref=?5 WHERE id=?6",
                params![input.name.trim(), input.provider.trim(), input.protocol.trim(), input.base_url.trim(), secret_ref, m.provider_id],
            )?;
            conn.execute(
                "UPDATE model SET model_key=?1, context_limit=?2, capabilities=?3, timeout_ms=?4, enabled=?5 WHERE id=?6",
                params![input.model_key.trim(), input.context_limit, caps_json, timeout, enabled, id],
            )?;
            load_model(conn, id)
        }
        None => {
            conn.execute(
                "INSERT INTO model_provider(name, provider, protocol, base_url, secret_ref, enabled) VALUES (?1,?2,?3,?4,?5,?6)",
                params![input.name.trim(), input.provider.trim(), input.protocol.trim(), input.base_url.trim(), input.secret_ref, enabled],
            )?;
            let pid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO model(provider_id, model_key, context_limit, capabilities, timeout_ms, enabled) VALUES (?1,?2,?3,?4,?5,?6)",
                params![pid, input.model_key.trim(), input.context_limit, caps_json, timeout, enabled],
            )?;
            let id = conn.last_insert_rowid();
            load_model(conn, id)
        }
    }
}

pub fn delete_model(conn: &Connection, id: i64) -> Result<DeleteResult> {
    let m = load_model(conn, id)?;
    conn.execute("DELETE FROM model_route WHERE model_id=?1 OR fallback_id=?1", [id])?;
    conn.execute("DELETE FROM model_metric WHERE model_id=?1", [id])?;
    conn.execute("DELETE FROM model WHERE id=?1", [id])?;
    let remaining: i64 = conn.query_row(
        "SELECT COUNT(*) FROM model WHERE provider_id=?1",
        [m.provider_id],
        |r| r.get(0),
    )?;
    if remaining == 0 {
        if let Some(r) = &m.secret_ref {
            let _ = credential::delete(r);
        }
        conn.execute("DELETE FROM model_provider WHERE id=?1", [m.provider_id])?;
    }
    Ok(DeleteResult { deleted: true })
}

pub fn set_model_enabled(conn: &Connection, id: i64, enabled: bool) -> Result<Model> {
    load_model(conn, id)?;
    conn.execute("UPDATE model SET enabled=?1 WHERE id=?2", params![enabled, id])?;
    load_model(conn, id)
}

fn chat_url(base: &str) -> String {
    let b = base.trim_end_matches('/');
    if b.ends_with("/chat/completions") {
        b.to_string()
    } else {
        format!("{b}/chat/completions")
    }
}

fn record_metric(
    conn: &Connection,
    model_id: i64,
    scenario: &str,
    input_tokens: Option<i64>,
    output_tokens: Option<i64>,
    latency_ms: i64,
    ttft_ms: Option<i64>,
    outcome: &str,
) -> Result<()> {
    let request_id = format!(
        "req-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    );
    conn.execute(
        "INSERT INTO model_metric(request_id, model_id, scenario, input_tokens, output_tokens, latency_ms, ttft_ms, outcome) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![request_id, model_id, scenario, input_tokens, output_tokens, latency_ms, ttft_ms, outcome],
    )?;
    Ok(())
}

fn probe_stream(url: &str, secret: Option<&str>, model_key: &str, timeout: Duration) -> (bool, Option<i64>) {
    let body = serde_json::json!({
        "model": model_key,
        "messages": [{"role":"user","content":"ping"}],
        "max_tokens": 1,
        "stream": true,
    });
    let start = Instant::now();
    let mut req = ureq::post(url).timeout(timeout);
    if let Some(s) = secret {
        req = req.set("Authorization", &format!("Bearer {s}"));
    }
    match req.send_json(body) {
        Ok(resp) => {
            let mut reader = resp.into_reader();
            let mut buf = [0u8; 512];
            match reader.read(&mut buf) {
                Ok(n) if n > 0 => (true, Some(start.elapsed().as_millis() as i64)),
                _ => (false, None),
            }
        }
        _ => (false, None),
    }
}

/// 连通/鉴权/请求/流式测试（仅非敏感样例）。停用拒新请求；凭据只用于 Authorization，不出现在结果/日志。
pub fn test_model(conn: &Connection, id: i64) -> Result<TestResult> {
    let m = load_model(conn, id)?;
    if !m.enabled || !m.provider_enabled {
        return Ok(TestResult {
            connectivity: false,
            auth: false,
            request: false,
            stream: false,
            tool_call: None,
            latency_ms: 0,
            error: Some("模型已停用，拒绝新请求".into()),
        });
    }
    validate_base_url(&m.base_url)?;
    let secret = match &m.secret_ref {
        Some(r) => credential::get(r)?,
        None => None,
    };
    let url = chat_url(&m.base_url);
    let timeout = Duration::from_millis(m.timeout_ms.max(1) as u64);
    let start = Instant::now();
    let body = serde_json::json!({
        "model": m.model_key,
        "messages": [{"role":"user","content":"ping"}],
        "max_tokens": 1,
        "stream": false,
    });
    let mut req = ureq::post(&url).timeout(timeout);
    if let Some(s) = &secret {
        req = req.set("Authorization", &format!("Bearer {s}"));
    }
    let mut result = TestResult {
        connectivity: false,
        auth: false,
        request: false,
        stream: false,
        tool_call: None,
        latency_ms: 0,
        error: None,
    };
    let mut input_tokens = None;
    let mut output_tokens = None;
    match req.send_json(body) {
        Ok(resp) => {
            let status = resp.status();
            let body_str = resp.into_string().unwrap_or_default();
            result.connectivity = true;
            result.auth = status != 401 && status != 403;
            result.request = (200..300).contains(&status);
            if let Ok(v) = serde_json::from_str::<Value>(&body_str) {
                input_tokens = v.get("usage").and_then(|u| u.get("prompt_tokens")).and_then(|x| x.as_i64());
                output_tokens = v.get("usage").and_then(|u| u.get("completion_tokens")).and_then(|x| x.as_i64());
            }
            if !result.request {
                result.error = Some(format!("HTTP {status}"));
            }
        }
        Err(ureq::Error::Status(code, _)) => {
            result.connectivity = true;
            result.auth = code != 401 && code != 403;
            result.error = Some(format!("HTTP {code}"));
        }
        Err(ureq::Error::Transport(t)) => {
            result.error = Some(format!("连接失败：{t}"));
        }
    }
    result.latency_ms = start.elapsed().as_millis() as i64;
    let mut ttft = None;
    if result.connectivity {
        let (ok, t) = probe_stream(&url, secret.as_deref(), &m.model_key, timeout);
        result.stream = ok;
        ttft = t;
    }
    let outcome = if result.request { "ok" } else { "error" };
    record_metric(conn, id, "test", input_tokens, output_tokens, result.latency_ms, ttft, outcome)?;
    Ok(result)
}

// ===== 路由 =====

fn route_from_row(row: &Row) -> rusqlite::Result<ModelRoute> {
    let config_raw: Option<String> = row.get(3)?;
    let config = config_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    Ok(ModelRoute {
        scenario: row.get(0)?,
        model_id: row.get(1)?,
        fallback_id: row.get(2)?,
        config,
    })
}

fn get_route(conn: &Connection, scenario: &str) -> Result<ModelRoute> {
    conn.query_row(
        "SELECT scenario, model_id, fallback_id, config_json FROM model_route WHERE scenario=?1",
        [scenario],
        route_from_row,
    )
    .map_err(|e| super::map_query_error(e, "模型路由"))
}

pub fn set_model_route(
    conn: &Connection,
    scenario: &str,
    model_id: i64,
    fallback_id: Option<i64>,
    config: Option<Value>,
) -> Result<ModelRoute> {
    if !matches!(scenario, "chat" | "version_summary" | "period_summary") {
        return Err(AppError::InvalidArg(format!("未知场景：{scenario}")));
    }
    load_model(conn, model_id)?;
    if let Some(fid) = fallback_id {
        load_model(conn, fid)?;
    }
    let config_json = config.as_ref().map(|c| serde_json::to_string(c).unwrap_or_default());
    conn.execute(
        "INSERT INTO model_route(scenario, model_id, fallback_id, config_json) VALUES (?1,?2,?3,?4) \
         ON CONFLICT(scenario) DO UPDATE SET model_id=excluded.model_id, fallback_id=excluded.fallback_id, config_json=excluded.config_json",
        params![scenario, model_id, fallback_id, config_json],
    )?;
    get_route(conn, scenario)
}

pub fn get_model_routes(conn: &Connection) -> Result<Vec<ModelRoute>> {
    let mut stmt =
        conn.prepare("SELECT scenario, model_id, fallback_id, config_json FROM model_route ORDER BY scenario")?;
    let rows = stmt.query_map([], route_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 路由解析：主模型启用则用主，否则启用且已授权的备选；均不可用则拒绝（停用拒新请求）。
pub fn resolve_route(conn: &Connection, scenario: &str) -> Result<Model> {
    let route = get_route(conn, scenario)?;
    let primary = load_model(conn, route.model_id)?;
    if primary.enabled && primary.provider_enabled {
        return Ok(primary);
    }
    if let Some(fid) = route.fallback_id {
        let fb = load_model(conn, fid)?;
        if fb.enabled && fb.provider_enabled {
            return Ok(fb);
        }
    }
    Err(AppError::Validation(format!(
        "场景 {scenario} 无可用模型（主/备选均停用或未授权）"
    )))
}

// ===== 遥测（实测优先，缺失 NULL，不估算）=====

pub fn query_model_metrics(
    conn: &Connection,
    model_id: Option<i64>,
    scenario: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<Metrics> {
    let mut wh = String::from(" WHERE 1=1");
    let mut vals: Vec<Box<dyn ToSql>> = Vec::new();
    if let Some(m) = model_id {
        wh.push_str(" AND model_id=?");
        vals.push(Box::new(m));
    }
    if let Some(s) = scenario.filter(|s| !s.trim().is_empty()) {
        wh.push_str(" AND scenario=?");
        vals.push(Box::new(s.to_string()));
    }
    if let Some(f) = from.filter(|f| !f.trim().is_empty()) {
        wh.push_str(" AND created_at>=?");
        vals.push(Box::new(f.to_string()));
    }
    if let Some(t) = to.filter(|t| !t.trim().is_empty()) {
        wh.push_str(" AND created_at<=?");
        vals.push(Box::new(t.to_string()));
    }
    let refs: Vec<&dyn ToSql> = vals.iter().map(|v| v.as_ref() as &dyn ToSql).collect();

    let agg_sql = format!(
        "SELECT COUNT(*), COALESCE(SUM(CASE WHEN outcome='ok' THEN 1 ELSE 0 END),0), \
         COALESCE(SUM(CASE WHEN outcome<>'ok' THEN 1 ELSE 0 END),0), \
         SUM(input_tokens), SUM(output_tokens), AVG(latency_ms), AVG(ttft_ms) \
         FROM model_metric{wh}"
    );
    let (requests, success, failed, input_tokens, output_tokens, avg_latency_ms, avg_ttft_ms) =
        conn.query_row(&agg_sql, refs.as_slice(), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, Option<f64>>(5)?,
                r.get::<_, Option<f64>>(6)?,
            ))
        })?;

    let by_sql = format!(
        "SELECT COALESCE(scenario,''), COUNT(*), COALESCE(SUM(CASE WHEN outcome='ok' THEN 1 ELSE 0 END),0), \
         COALESCE(SUM(CASE WHEN outcome<>'ok' THEN 1 ELSE 0 END),0), \
         SUM(input_tokens), SUM(output_tokens), AVG(latency_ms) \
         FROM model_metric{wh} GROUP BY scenario ORDER BY scenario"
    );
    let mut stmt = conn.prepare(&by_sql)?;
    let rows = stmt.query_map(refs.as_slice(), |r| {
        Ok(ScenarioMetrics {
            scenario: r.get(0)?,
            requests: r.get(1)?,
            success: r.get(2)?,
            failed: r.get(3)?,
            input_tokens: r.get(4)?,
            output_tokens: r.get(5)?,
            avg_latency_ms: r.get(6)?,
        })
    })?;
    let mut by_scenario = Vec::new();
    for r in rows {
        by_scenario.push(r?);
    }

    Ok(Metrics {
        requests,
        success,
        failed,
        input_tokens,
        output_tokens,
        avg_latency_ms,
        avg_ttft_ms,
        by_scenario,
    })
}