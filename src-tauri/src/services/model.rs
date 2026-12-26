use crate::error::{AppError, Result};
use crate::models::{
    DeleteResult, Metrics, Model, ModelRoute, RouteConfig, SaveModelInput, ScenarioMetrics,
    TestResult,
};
use crate::services::credential;
use rusqlite::{params, Connection, OptionalExtension, Row, ToSql};
use std::io::Read;
use std::time::{Duration, Instant};

pub const SCENARIOS: [&str; 3] = ["chat", "version_summary", "period_summary"];

const MODEL_SELECT: &str = "SELECT m.id, m.provider_id, p.name, p.provider, p.protocol, p.base_url, \
    p.secret_ref, m.model_key, m.context_limit, m.capabilities, m.timeout_ms, m.enabled, p.enabled, \
    m.last_test_json, m.created_at FROM model m JOIN model_provider p ON p.id = m.provider_id";

/// 内部行（含 provider_enabled / last_test_json），对外经 to_dto 输出前端 DTO。
pub(crate) struct ModelRow {
    pub id: i64,
    pub provider_id: i64,
    pub name: String,
    pub provider: String,
    pub protocol: String,
    pub base_url: String,
    pub secret_ref: Option<String>,
    pub model_key: String,
    pub context_limit: Option<i64>,
    pub capabilities: Option<String>,
    pub timeout_ms: Option<i64>,
    pub enabled: bool,
    pub provider_enabled: bool,
    pub last_test_json: Option<String>,
    pub created_at: String,
}

fn model_row_from_row(row: &Row) -> rusqlite::Result<ModelRow> {
    Ok(ModelRow {
        id: row.get(0)?,
        provider_id: row.get(1)?,
        name: row.get(2)?,
        provider: row.get(3)?,
        protocol: row.get(4)?,
        base_url: row.get(5)?,
        secret_ref: row.get(6)?,
        model_key: row.get(7)?,
        context_limit: row.get(8)?,
        capabilities: row.get(9)?,
        timeout_ms: row.get(10)?,
        enabled: row.get::<_, i64>(11)? != 0,
        provider_enabled: row.get::<_, i64>(12)? != 0,
        last_test_json: row.get(13)?,
        created_at: row.get(14)?,
    })
}

fn to_dto(r: ModelRow) -> Model {
    let test_result = r
        .last_test_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<TestResult>(s).ok());
    let tested = test_result.is_some();
    let has_credential = r.secret_ref.is_some();
    Model {
        id: r.id,
        name: r.name,
        provider: r.provider,
        protocol: r.protocol,
        base_url: r.base_url,
        model_key: r.model_key,
        context_limit: r.context_limit,
        capabilities: r.capabilities,
        timeout_ms: r.timeout_ms,
        enabled: r.enabled,
        tested,
        test_result,
        secret_ref: r.secret_ref,
        has_credential,
        created_at: r.created_at,
    }
}

fn load_model(conn: &Connection, id: i64) -> Result<ModelRow> {
    let sql = format!("{MODEL_SELECT} WHERE m.id = ?1");
    conn.query_row(&sql, [id], model_row_from_row)
        .map_err(|e| super::map_query_error(e, "模型"))
}

pub fn list_models(conn: &Connection) -> Result<Vec<Model>> {
    let mut stmt = conn.prepare(&format!("{MODEL_SELECT} ORDER BY m.id ASC"))?;
    let rows = stmt.query_map([], model_row_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(to_dto(r?));
    }
    Ok(out)
}

/// 校验模型启用（模型与供应商均启用），否则 VALIDATION。
pub fn ensure_enabled(conn: &Connection, model_id: i64) -> Result<()> {
    let m = load_model(conn, model_id)?;
    if !m.enabled || !m.provider_enabled {
        return Err(AppError::Validation("模型已停用，拒绝新请求".into()));
    }
    Ok(())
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
                params![input.model_key.trim(), input.context_limit, input.capabilities, input.timeout_ms, enabled, id],
            )?;
            Ok(to_dto(load_model(conn, id)?))
        }
        None => {
            conn.execute(
                "INSERT INTO model_provider(name, provider, protocol, base_url, secret_ref, enabled) VALUES (?1,?2,?3,?4,?5,?6)",
                params![input.name.trim(), input.provider.trim(), input.protocol.trim(), input.base_url.trim(), input.secret_ref, enabled],
            )?;
            let pid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO model(provider_id, model_key, context_limit, capabilities, timeout_ms, enabled) VALUES (?1,?2,?3,?4,?5,?6)",
                params![pid, input.model_key.trim(), input.context_limit, input.capabilities, input.timeout_ms, enabled],
            )?;
            let id = conn.last_insert_rowid();
            Ok(to_dto(load_model(conn, id)?))
        }
    }
}

pub fn delete_model(conn: &Connection, id: i64) -> Result<DeleteResult> {
    let m = load_model(conn, id)?;
    // 被场景默认路由引用 → 拒绝；仅被 fallback 引用 → 先清空再删
    let primary_refs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM model_route WHERE model_id=?1",
        [id],
        |r| r.get(0),
    )?;
    if primary_refs > 0 {
        return Err(AppError::Validation("该模型被场景默认路由引用，无法删除".into()));
    }
    conn.execute("UPDATE model_route SET fallback_id=NULL WHERE fallback_id=?1", [id])?;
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
    Ok(to_dto(load_model(conn, id)?))
}

fn chat_url(base: &str) -> String {
    let b = base.trim_end_matches('/');
    if b.ends_with("/chat/completions") {
        b.to_string()
    } else {
        format!("{b}/chat/completions")
    }
}

/// 从服务端错误响应提取可读信息（OpenAI 兼容常见结构：error.message / error / message / detail）。
fn extract_provider_error(body: &str) -> Option<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return None;
    }
    let msg = if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        let pick = |val: &serde_json::Value| -> Option<String> {
            if let Some(s) = val.as_str() {
                return Some(s.to_string());
            }
            val.get("message")
                .and_then(|m| m.as_str())
                .map(|s| s.to_string())
        };
        v.get("error")
            .and_then(pick)
            .or_else(|| v.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()))
            .or_else(|| v.get("detail").and_then(pick))
    } else {
        Some(trimmed.lines().next().unwrap_or("").to_string())
    };
    msg.map(|s| {
        let flat = s.trim().replace('\r', " ").replace('\n', " ");
        if flat.chars().count() > 180 {
            let mut cut: String = flat.chars().take(180).collect();
            cut.push('…');
            cut
        } else {
            flat
        }
    })
    .filter(|s| !s.is_empty())
}

/// 统一 HTTP 错误文案：`HTTP 401：Invalid API-key provided...`（保留服务端原因，便于定位）。
fn http_error_label(status: u16, body: &str) -> String {
    match extract_provider_error(body) {
        Some(m) => format!("HTTP {status}：{m}"),
        None => format!("HTTP {status}"),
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

/// 连通/鉴权/请求/流式测试（仅非敏感样例）。停用拒新请求；凭据只用于 Authorization，不进结果/日志。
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
    // secret_ref 已配置但钥匙串中取不到 → 明确报「凭据缺失」，避免只显示 HTTP 401 误导排查方向
    if m.secret_ref.is_some() && secret.is_none() {
        let result = TestResult {
            connectivity: false,
            auth: false,
            request: false,
            stream: false,
            tool_call: None,
            latency_ms: 0,
            error: Some(
                "未在系统钥匙串中找到 API Key（凭据缺失）：请点「编辑」重新填写并保存密钥".into(),
            ),
        };
        let json = serde_json::to_string(&result)
            .map_err(|e| AppError::Internal(format!("测试结果序列化失败：{e}")))?;
        conn.execute("UPDATE model SET last_test_json=?1 WHERE id=?2", params![json, id])?;
        return Ok(result);
    }
    let url = chat_url(&m.base_url);
    let timeout = Duration::from_millis(m.timeout_ms.unwrap_or(30000).max(1) as u64);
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
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body_str) {
                input_tokens = v.get("usage").and_then(|u| u.get("prompt_tokens")).and_then(|x| x.as_i64());
                output_tokens = v.get("usage").and_then(|u| u.get("completion_tokens")).and_then(|x| x.as_i64());
            }
            if !result.request {
                result.error = Some(http_error_label(status, &body_str));
            }
        }
        Err(ureq::Error::Status(code, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            result.connectivity = true;
            result.auth = code != 401 && code != 403;
            result.error = Some(http_error_label(code, &body));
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
    // 持久化最近测试结果（供 list_models 回查 tested/testResult）
    let json = serde_json::to_string(&result)
        .map_err(|e| AppError::Internal(format!("测试结果序列化失败：{e}")))?;
    conn.execute("UPDATE model SET last_test_json=?1 WHERE id=?2", params![json, id])?;
    Ok(result)
}

/// 可复用的聊天补全调用（S4b/c/d）：POST 非流式，记 model_metric，返回内容与实测用量。
pub struct ChatOutcome {
    pub content: String,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub latency_ms: i64,
}

pub fn chat(
    conn: &Connection,
    model_id: i64,
    messages: Vec<serde_json::Value>,
    scenario: &str,
) -> Result<ChatOutcome> {
    let m = load_model(conn, model_id)?;
    if !m.enabled || !m.provider_enabled {
        return Err(AppError::Validation("模型已停用，拒绝新请求".into()));
    }
    validate_base_url(&m.base_url)?;
    let secret = match &m.secret_ref {
        Some(r) => credential::get(r)?,
        None => None,
    };
    if m.secret_ref.is_some() && secret.is_none() {
        return Err(AppError::Internal(
            "未读取到 API Key（系统钥匙串中无此凭据），请重新编辑模型并填写保存密钥".into(),
        ));
    }
    let url = chat_url(&m.base_url);
    let timeout = Duration::from_millis(m.timeout_ms.unwrap_or(30000).max(1) as u64);
    let body = serde_json::json!({ "model": m.model_key, "messages": messages, "stream": false });
    let start = Instant::now();
    let mut req = ureq::post(&url).timeout(timeout);
    if let Some(s) = &secret {
        req = req.set("Authorization", &format!("Bearer {s}"));
    }
    let resp = match req.send_json(body) {
        Ok(r) => r,
        Err(ureq::Error::Status(code, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            record_metric(conn, model_id, scenario, None, None, start.elapsed().as_millis() as i64, None, "error")?;
            return Err(AppError::Internal(format!("模型返回 {}", http_error_label(code, &body))));
        }
        Err(ureq::Error::Transport(t)) => {
            record_metric(conn, model_id, scenario, None, None, start.elapsed().as_millis() as i64, None, "error")?;
            return Err(AppError::Internal(format!("模型连接失败：{t}")));
        }
    };
    let status = resp.status();
    let body_str = resp
        .into_string()
        .map_err(|e| AppError::Internal(format!("读取模型响应失败：{e}")))?;
    let latency = start.elapsed().as_millis() as i64;
    if !(200..300).contains(&status) {
        record_metric(conn, model_id, scenario, None, None, latency, None, "error")?;
        return Err(AppError::Internal(format!("模型返回 {}", http_error_label(status, &body_str))));
    }
    let v: serde_json::Value = serde_json::from_str(&body_str)
        .map_err(|e| AppError::Internal(format!("模型响应非 JSON：{e}")))?;
    let content = v
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|msg| msg.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    let input_tokens = v.get("usage").and_then(|u| u.get("prompt_tokens")).and_then(|x| x.as_i64());
    let output_tokens = v.get("usage").and_then(|u| u.get("completion_tokens")).and_then(|x| x.as_i64());
    record_metric(conn, model_id, scenario, input_tokens, output_tokens, latency, None, "ok")?;
    Ok(ChatOutcome { content, input_tokens, output_tokens, latency_ms: latency })
}

// ===== 路由 =====

fn parse_config(raw: Option<String>) -> Option<RouteConfig> {
    raw.and_then(|s| serde_json::from_str::<RouteConfig>(&s).ok())
}

/// 单场景路由 DTO（未配置时 modelId/fallbackId/config 为 null）。
fn route_dto(conn: &Connection, scenario: &str) -> Result<ModelRoute> {
    let row = conn
        .query_row(
            "SELECT model_id, fallback_id, config_json FROM model_route WHERE scenario=?1",
            [scenario],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    Ok(match row {
        Some((model_id, fallback_id, config_json)) => ModelRoute {
            scenario: scenario.to_string(),
            model_id: Some(model_id),
            fallback_id,
            config: parse_config(config_json),
        },
        None => ModelRoute {
            scenario: scenario.to_string(),
            model_id: None,
            fallback_id: None,
            config: None,
        },
    })
}

pub fn set_model_route(
    conn: &Connection,
    scenario: &str,
    model_id: i64,
    fallback_id: Option<i64>,
    config: Option<RouteConfig>,
) -> Result<ModelRoute> {
    if !SCENARIOS.contains(&scenario) {
        return Err(AppError::InvalidArg(format!("未知场景：{scenario}")));
    }
    let primary = load_model(conn, model_id)?;
    if !primary.enabled {
        return Err(AppError::Validation("默认模型须处于启用状态".into()));
    }
    if let Some(fid) = fallback_id {
        load_model(conn, fid)?;
        let authorized = config.as_ref().and_then(|c| c.fallback_authorized).unwrap_or(false);
        if !authorized {
            return Err(AppError::Validation(
                "设置备选模型须显式授权同等数据范围（config.fallbackAuthorized=true）".into(),
            ));
        }
    }
    let config_json = config
        .as_ref()
        .map(|c| serde_json::to_string(c).unwrap_or_default());
    conn.execute(
        "INSERT INTO model_route(scenario, model_id, fallback_id, config_json) VALUES (?1,?2,?3,?4) \
         ON CONFLICT(scenario) DO UPDATE SET model_id=excluded.model_id, fallback_id=excluded.fallback_id, config_json=excluded.config_json",
        params![scenario, model_id, fallback_id, config_json],
    )?;
    route_dto(conn, scenario)
}

/// 固定返回三场景（未配置为 null）。
pub fn get_model_routes(conn: &Connection) -> Result<Vec<ModelRoute>> {
    let mut out = Vec::new();
    for s in SCENARIOS {
        out.push(route_dto(conn, s)?);
    }
    Ok(out)
}

/// 路由解析：主模型启用则用主，否则启用且已授权的备选；均不可用则拒绝（停用拒新请求）。
pub fn resolve_route(conn: &Connection, scenario: &str) -> Result<Model> {
    let (model_id, fallback_id) = conn
        .query_row(
            "SELECT model_id, fallback_id FROM model_route WHERE scenario=?1",
            [scenario],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?)),
        )
        .map_err(|e| super::map_query_error(e, "模型路由"))?;
    let primary = load_model(conn, model_id)?;
    if primary.enabled && primary.provider_enabled {
        return Ok(to_dto(primary));
    }
    if let Some(fid) = fallback_id {
        let fb = load_model(conn, fid)?;
        if fb.enabled && fb.provider_enabled {
            return Ok(to_dto(fb));
        }
    }
    Err(AppError::Validation(format!(
        "场景 {scenario} 无可用模型（主/备选均停用或未授权）"
    )))
}

// ===== 遥测（实测优先，缺失 NULL，不估算）=====

struct Agg {
    requests: i64,
    success: i64,
    failed: i64,
    input: Option<i64>,
    output: Option<i64>,
    lat: Option<f64>,
    ttft: Option<f64>,
}

fn aggregate(conn: &Connection, wh: &str, vals: &[Box<dyn ToSql>]) -> Result<Agg> {
    let sql = format!(
        "SELECT COUNT(*), COALESCE(SUM(CASE WHEN outcome='ok' THEN 1 ELSE 0 END),0), \
         COALESCE(SUM(CASE WHEN outcome<>'ok' THEN 1 ELSE 0 END),0), \
         SUM(input_tokens), SUM(output_tokens), AVG(latency_ms), AVG(ttft_ms) \
         FROM model_metric{wh}"
    );
    let refs: Vec<&dyn ToSql> = vals.iter().map(|v| v.as_ref() as &dyn ToSql).collect();
    conn.query_row(&sql, refs.as_slice(), |r| {
        Ok(Agg {
            requests: r.get(0)?,
            success: r.get(1)?,
            failed: r.get(2)?,
            input: r.get(3)?,
            output: r.get(4)?,
            lat: r.get(5)?,
            ttft: r.get(6)?,
        })
    })
    .map_err(Into::into)
}

/// from/to 为 YYYY-MM-DD 闭区间；byScenario 固定三场景；Token 缺失 NULL，时延无实测为 0。
pub fn query_model_metrics(
    conn: &Connection,
    model_id: Option<i64>,
    scenario: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<Metrics> {
    let build = |extra: Option<&str>| {
        let mut wh = String::from(" WHERE 1=1");
        let mut vals: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(m) = model_id {
            wh.push_str(" AND model_id=?");
            vals.push(Box::new(m));
        }
        if let Some(f) = from.filter(|f| !f.trim().is_empty()) {
            wh.push_str(" AND created_at>=?");
            vals.push(Box::new(format!("{} 00:00:00", f.trim())));
        }
        if let Some(t) = to.filter(|t| !t.trim().is_empty()) {
            wh.push_str(" AND created_at<=?");
            vals.push(Box::new(format!("{} 23:59:59", t.trim())));
        }
        if let Some(s) = extra {
            wh.push_str(" AND scenario=?");
            vals.push(Box::new(s.to_string()));
        }
        (wh, vals)
    };

    let (top_wh, top_vals) = build(scenario.filter(|s| !s.trim().is_empty()));
    let top = aggregate(conn, &top_wh, &top_vals)?;

    let mut by_scenario = Vec::new();
    for s in SCENARIOS {
        let (wh, vals) = build(Some(s));
        let a = aggregate(conn, &wh, &vals)?;
        by_scenario.push(ScenarioMetrics {
            scenario: s.to_string(),
            requests: a.requests,
            success: a.success,
            failed: a.failed,
            input_tokens: a.input,
            output_tokens: a.output,
            avg_latency_ms: a.lat.unwrap_or(0.0),
            avg_ttft_ms: a.ttft.unwrap_or(0.0),
        });
    }

    Ok(Metrics {
        requests: top.requests,
        success: top.success,
        failed: top.failed,
        input_tokens: top.input,
        output_tokens: top.output,
        avg_latency_ms: top.lat.unwrap_or(0.0),
        avg_ttft_ms: top.ttft.unwrap_or(0.0),
        by_scenario,
    })
}
