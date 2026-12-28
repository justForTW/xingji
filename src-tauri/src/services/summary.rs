use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{
    AiChangeSummary, ChangeSummaryJson, EnqueueResult, SummaryChangeItem, SummarySourceLocator,
};
use crate::services::{activity, ai_job, diff, file, model, version};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const PROMPT_VERSION: &str = "v1";

/// 常驻 AI Worker 轮询间隔（ms）：空闲时休眠，不空转；有 pending 时约 1.2s 内被消费。
pub const WORKER_INTERVAL_MS: u64 = 1200;
/// 瞬时失败（网络/限流/5xx）自动重试上限；超过后作业标记 failed，等待人工重试。
pub const AUTO_RETRY_MAX: i64 = 2;

/// 变更总结 / 周期总结共用的全局 pump 互斥。
/// 手动扫描线程、watch 补扫触发的 pump、常驻 Worker 以及直接调用 process 的线程
/// 都通过它串行，避免同一 job 被并发处理（直到某个泵完成并更新状态后，下一个才进入）。
static PUMP_LOCK: Mutex<()> = Mutex::new(());

/// 获取全局 pump 锁（std Mutex 中毒时恢复，避免一次 panic 让后续总结永久停摆）。
pub(crate) fn pump_guard() -> MutexGuard<'static, ()> {
    PUMP_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// 判断错误是否属于可自动重试的瞬时错误：
/// 传输失败/超时、响应读取失败、HTTP 429 限流、HTTP 5xx 服务端错误 → 可重试；
/// 4xx（鉴权/参数）、模型停用、未配置、快照缺失、数据/IO 错误 → 永久失败，不重试。
pub(crate) fn is_transient_error(err: &str) -> bool {
    let e = err.trim();
    if e.is_empty() {
        return false;
    }
    if e.contains("模型连接失败") || e.contains("读取模型响应失败") || e.contains("模型响应非 JSON") {
        return true;
    }
    if let Some(rest) = e.split("HTTP ").nth(1) {
        let code: u16 = rest.chars().take(3).collect::<String>().parse().unwrap_or(0);
        if code == 429 || (500..600).contains(&code) {
            return true;
        }
    }
    false
}

/// 自动重试退避（秒）：retry_count=1 → 1s，retry_count=2 → 3s。
/// 以 ai_job.completed_at（上次失败时刻，DB 持久化）为基准，重启后仍生效；
/// 手动 retry() 新建的 pending 作业 completed_at 为空 → 立即执行，不受退避影响。
pub(crate) fn auto_retry_backoff_secs(retry_count: i64) -> i64 {
    match retry_count {
        1 => 1,
        2 => 3,
        _ => 6,
    }
}

/// 该 pending 作业是否已过自动重试退避期。
pub(crate) fn auto_retry_due(conn: &Connection, job_id: i64) -> bool {
    let row: Option<(i64, Option<String>)> = conn
        .query_row(
            "SELECT retry_count, completed_at FROM ai_job WHERE id=?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();
    let Some((retry_count, Some(completed_at))) = row else {
        return true;
    };
    if retry_count <= 0 {
        return true;
    }
    let elapsed: Option<i64> = conn
        .query_row(
            "SELECT CAST(strftime('%s','now') AS INTEGER) - CAST(strftime('%s', ?1) AS INTEGER)",
            [completed_at],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    elapsed
        .map(|s| s >= auto_retry_backoff_secs(retry_count))
        .unwrap_or(true)
}

/// 瞬时失败且仍有重试额度、仍是该 reference 的最新作业 → 重新排队（retry_count+1）。
/// 保留 completed_at 作为下一次退避基准；不新建 job 行，避免状态散落。
pub(crate) fn maybe_requeue_job(
    conn: &Connection,
    job_id: i64,
    reference_id: i64,
    kind: &str,
    err: &str,
) -> bool {
    if !is_transient_error(err) {
        return false;
    }
    let row: Option<(String, i64)> = conn
        .query_row(
            "SELECT status, retry_count FROM ai_job WHERE id=?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();
    let Some((status, retry_count)) = row else {
        return false;
    };
    if status != "failed" || retry_count >= AUTO_RETRY_MAX {
        return false;
    }
    // 仅最新作业可自动重试：用户已手动 retry（产生新 job）时不再复活旧作业。
    if ai_job::latest_job_for(conn, kind, reference_id).ok().flatten() != Some(job_id) {
        return false;
    }
    if ai_job::bump_retry(conn, job_id).is_err() {
        return false;
    }
    ai_job::set_status(conn, job_id, "pending", None).is_ok()
}

const SUMMARY_SELECT: &str = "SELECT id, document_id, from_version_id, to_version_id, model_id, \
    prompt_version, status, summary_json, error, created_at FROM ai_change_summary";

struct SummaryRow {
    id: i64,
    document_id: i64,
    from_version_id: i64,
    to_version_id: i64,
    model_id: Option<i64>,
    prompt_version: String,
    status: String,
    summary_json: Option<String>,
    error: Option<String>,
    created_at: String,
}

fn row_from(r: &Row) -> rusqlite::Result<SummaryRow> {
    Ok(SummaryRow {
        id: r.get(0)?,
        document_id: r.get(1)?,
        from_version_id: r.get(2)?,
        to_version_id: r.get(3)?,
        model_id: r.get(4)?,
        prompt_version: r.get(5)?,
        status: r.get(6)?,
        summary_json: r.get(7)?,
        error: r.get(8)?,
        created_at: r.get(9)?,
    })
}

fn load_row(conn: &Connection, id: i64) -> Result<SummaryRow> {
    let sql = format!("{SUMMARY_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], row_from)
        .map_err(|e| super::map_query_error(e, "变更总结"))
}

fn to_dto(conn: &Connection, r: SummaryRow) -> AiChangeSummary {
    let summary_json = r
        .summary_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<ChangeSummaryJson>(s).ok());
    let document_title = conn
        .query_row("SELECT title FROM document WHERE id=?1", [r.document_id], |x| x.get::<_, String>(0))
        .ok();
    let from_version_label = conn
        .query_row("SELECT label FROM version WHERE id=?1", [r.from_version_id], |x| x.get::<_, Option<String>>(0))
        .ok()
        .flatten();
    let to_version_label = conn
        .query_row("SELECT label FROM version WHERE id=?1", [r.to_version_id], |x| x.get::<_, Option<String>>(0))
        .ok()
        .flatten();
    let model_name = r.model_id.and_then(|mid| {
        conn.query_row("SELECT model_key FROM model WHERE id=?1", [mid], |x| x.get::<_, String>(0)).ok()
    });
    AiChangeSummary {
        id: r.id,
        document_id: r.document_id,
        from_version_id: r.from_version_id,
        to_version_id: r.to_version_id,
        model_id: r.model_id,
        prompt_version: r.prompt_version,
        status: r.status,
        summary_json,
        error: r.error,
        created_at: r.created_at,
        document_title,
        from_version_label,
        to_version_label,
        model_name,
    }
}

fn find_existing(
    conn: &Connection,
    document_id: i64,
    from_id: i64,
    to_id: i64,
    model_id: i64,
) -> Result<Option<i64>> {
    conn.query_row(
        "SELECT id FROM ai_change_summary WHERE document_id=?1 AND from_version_id=?2 \
         AND to_version_id=?3 AND model_id=?4 AND prompt_version=?5",
        params![document_id, from_id, to_id, model_id, PROMPT_VERSION],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

fn is_temp_version(conn: &Connection, v: &crate::models::Version) -> bool {
    if let Some(fid) = v.file_id {
        if let Ok(rel) = conn.query_row(
            "SELECT relative_path FROM physical_file WHERE id=?1",
            [fid],
            |r| r.get::<_, String>(0),
        ) {
            let name = rel.rsplit('/').next().unwrap_or(&rel);
            return name.starts_with("~$") || name.ends_with(".tmp");
        }
    }
    false
}

/// 入队：校验版本对（from==to/同哈希/跨文档/无路由 → VALIDATION）；幂等返回既有；临时文件跳过。
pub fn enqueue(
    conn: &Connection,
    document_id: i64,
    from_version_id: Option<i64>,
    to_version_id: i64,
) -> Result<EnqueueResult> {
    file::document_by_id(conn, document_id)?;
    let from_id = from_version_id
        .ok_or_else(|| AppError::Validation("需要前置版本 fromVersionId".into()))?;
    if from_id == to_version_id {
        return Err(AppError::Validation("from 与 to 版本不能相同".into()));
    }
    let to_v = version::version_by_id(conn, to_version_id)?;
    let from_v = version::version_by_id(conn, from_id)?;
    if to_v.document_id != document_id || from_v.document_id != document_id {
        return Err(AppError::Validation("版本对不属于同一文档".into()));
    }
    if from_v.blob_hash == to_v.blob_hash {
        return Err(AppError::Validation("版本内容相同（同哈希），无需总结".into()));
    }
    let model_id = model::resolve_route(conn, "version_summary")
        .ok()
        .map(|m| m.id)
        .ok_or_else(|| AppError::Validation("未配置 version_summary 模型路由".into()))?;

    let input_hash = format!("{}:{}", from_v.blob_hash, to_v.blob_hash);

    // 幂等：既有非跳过记录 → 返回既有（重跑用 retry）；跳过（已取消）→ 允许重新生成
    let mut existing_id: Option<i64> = None;
    if let Some(eid) = find_existing(conn, document_id, from_id, to_version_id, model_id)? {
        let s = load_row(conn, eid)?;
        if s.status != "跳过" {
            let job_id = ai_job::latest_job_for_summary(conn, eid)?;
            return Ok(EnqueueResult { job_id, summary_id: eid, status: s.status, triggered: false });
        }
        existing_id = Some(eid);
    }

    // 临时文件 → 跳过（不触发分析）
    if is_temp_version(conn, &to_v) {
        let summary_id = match existing_id {
            Some(eid) => eid,
            None => {
                conn.execute(
                    "INSERT INTO ai_change_summary(document_id, from_version_id, to_version_id, model_id, prompt_version, status) \
                     VALUES (?1, ?2, ?3, ?4, ?5, '跳过')",
                    params![document_id, from_id, to_version_id, model_id, PROMPT_VERSION],
                )?;
                conn.last_insert_rowid()
            }
        };
        let job_id = ai_job::latest_job_for_summary(conn, summary_id)?;
        return Ok(EnqueueResult { job_id, summary_id, status: "跳过".into(), triggered: false });
    }

    // 创建或重新生成（取消后）
    let summary_id = match existing_id {
        Some(eid) => {
            conn.execute(
                "UPDATE ai_change_summary SET status='待处理', error=NULL WHERE id=?1",
                [eid],
            )?;
            eid
        }
        None => {
            conn.execute(
                "INSERT INTO ai_change_summary(document_id, from_version_id, to_version_id, model_id, prompt_version, status) \
                 VALUES (?1, ?2, ?3, ?4, ?5, '待处理')",
                params![document_id, from_id, to_version_id, model_id, PROMPT_VERSION],
            )?;
            conn.last_insert_rowid()
        }
    };
    let job_id = ai_job::create(conn, "version_summary", summary_id, &input_hash)?;
    Ok(EnqueueResult { job_id: Some(job_id), summary_id, status: "待处理".into(), triggered: true })
}

/// 自动入队的「前置版本」：同一逻辑文档内、与新版本**同一 file_id**（含同为 NULL 的旧数据）
/// 的最近更早版本。多文件逻辑文档中绝不能拿其他文件的相邻版本当基准（否则总结是跨文件差异）。
fn auto_prior_version_id(
    conn: &Connection,
    document_id: i64,
    new_version_id: i64,
) -> Result<Option<i64>> {
    // 新版本不存在 → 无前置（避免 file_id 未知时误匹配旧数据）。
    let file_id = match conn
        .query_row(
            "SELECT file_id FROM version WHERE id=?1 AND document_id=?2",
            params![new_version_id, document_id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()?
    {
        Some(fid) => fid,
        None => return Ok(None),
    };
    // `IS ?3` 同时覆盖 file_id 有值 / NULL（旧数据 file_id 为 NULL）两种同文件判定。
    let prior: Option<i64> = conn
        .query_row(
            "SELECT id FROM version WHERE document_id=?1 AND id<?2 AND file_id IS ?3 \
             ORDER BY id DESC LIMIT 1",
            params![document_id, new_version_id, file_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(prior)
}

/// 快照成功后的自动入队（best-effort，绝不影响保存/快照/归档）。
pub fn maybe_auto_enqueue(conn: &Connection, document_id: i64, new_version_id: i64) {
    let _ = (|| -> Result<()> {
        if model::resolve_route(conn, "version_summary").is_err() {
            return Ok(());
        }
        if let Some(from_id) = auto_prior_version_id(conn, document_id, new_version_id)? {
            enqueue(conn, document_id, Some(from_id), new_version_id)?;
        }
        Ok(())
    })();
}

fn version_content(conn: &Connection, version_id: i64) -> Result<Vec<u8>> {
    let v = version::version_by_id(conn, version_id)?;
    let storage = cas::blob_storage_path(conn, &v.blob_hash)?
        .ok_or_else(|| AppError::NotFound(format!("快照缺失：{}", v.blob_hash)))?;
    std::fs::read(&storage).map_err(AppError::Io)
}

fn file_ext_for_version(conn: &Connection, version_id: i64) -> Result<String> {
    let v = version::version_by_id(conn, version_id)?;
    if let Some(fid) = v.file_id {
        if let Ok(rel) = conn.query_row(
            "SELECT relative_path FROM physical_file WHERE id=?1",
            [fid],
            |r| r.get::<_, String>(0),
        ) {
            return Ok(std::path::Path::new(&rel)
                .extension()
                .map(|e| e.to_string_lossy().into_owned())
                .unwrap_or_default());
        }
    }
    Ok(String::new())
}

fn parse_narrative(content: &str) -> Option<(String, Vec<String>)> {
    let start = content.find('{')?;
    let end = content.rfind('}')?;
    if end <= start {
        return None;
    }
    let v: Value = serde_json::from_str(&content[start..=end]).ok()?;
    let overview = v.get("overview")?.as_str()?.to_string();
    let key_impacts = v
        .get("keyImpacts")
        .and_then(|k| k.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    Some((overview, key_impacts))
}

fn build_summary(d: &diff::StructuredDiff, narrative: Option<(String, Vec<String>)>) -> ChangeSummaryJson {
    let (overview, impacts) = match narrative {
        Some((o, k)) => (
            o,
            k.into_iter()
                .map(|t| SummaryChangeItem { text: t, locator: None, inferred: true })
                .collect::<Vec<_>>(),
        ),
        None => (
            format!(
                "新增 {} 项、删除 {} 项、修改 {} 项（依据结构化差异）",
                d.added.len(),
                d.removed.len(),
                d.modified.len()
            ),
            Vec::new(),
        ),
    };
    let additions = d
        .added
        .iter()
        .map(|c| SummaryChangeItem { text: c.text.clone(), locator: Some(c.locator.clone()), inferred: false })
        .collect();
    let deletions = d
        .removed
        .iter()
        .map(|c| SummaryChangeItem { text: c.text.clone(), locator: Some(c.locator.clone()), inferred: false })
        .collect();
    let modifications = d
        .modified
        .iter()
        .map(|m| SummaryChangeItem {
            text: format!("{} → {}", m.before, m.after),
            locator: Some(m.locator.clone()),
            inferred: false,
        })
        .collect();
    let mut sources = Vec::new();
    for c in &d.added {
        sources.push(SummarySourceLocator { label: "新增".into(), locator: c.locator.clone() });
    }
    for c in &d.removed {
        sources.push(SummarySourceLocator { label: "删除".into(), locator: c.locator.clone() });
    }
    for c in &d.modified {
        sources.push(SummarySourceLocator { label: "修改".into(), locator: c.locator.clone() });
    }
    ChangeSummaryJson {
        overview,
        additions,
        deletions,
        modifications,
        impacts,
        sources,
        limitations: d.limitations.clone(),
    }
}

fn mark_failed(conn: &Connection, summary_id: i64, job_id: Option<i64>, err: &str) {
    let _ = conn.execute(
        "UPDATE ai_change_summary SET status='失败', error=?1 WHERE id=?2",
        params![err, summary_id],
    );
    if let Some(jid) = job_id {
        let _ = ai_job::set_status(conn, jid, "failed", Some(err));
    }
}

fn mark_cancelled(conn: &Connection, summary_id: i64, job_id: Option<i64>) {
    let _ = conn.execute(
        "UPDATE ai_change_summary SET status='跳过', error='用户取消分析' WHERE id=?1",
        [summary_id],
    );
    if let Some(jid) = job_id {
        let _ = ai_job::set_status(conn, jid, "cancelled", None);
    }
}

/// 处理一条总结：差异提取 → 调模型 → 结构化总结。状态机与取消在此收敛。
/// 与 pump/Worker/手动重试线程共用全局锁，避免同一 job 被并发处理。
pub fn process(conn: &Connection, summary_id: i64, emit: &dyn Fn(i64, &str)) -> Result<()> {
    let _guard = pump_guard();
    process_locked(conn, summary_id, emit)
}

/// 已持有 pump 锁时的处理入口（pump_pending 内部调用，避免重复加锁死锁）。
fn process_locked(conn: &Connection, summary_id: i64, emit: &dyn Fn(i64, &str)) -> Result<()> {
    let res = process_inner(conn, summary_id, emit);
    if let Err(e) = &res {
        // 任何提前失败（快照缺失/IO/DB 等）都要落为「失败 + 作业 failed」，
        // 不能长期停在「分析中 / running」导致永远不被后续 pump 消费。
        let needs_mark = load_row(conn, summary_id)
            .map(|s| s.status != "已完成" && s.status != "失败" && s.status != "跳过")
            .unwrap_or(false);
        if needs_mark {
            let job_id = ai_job::latest_job_for_summary(conn, summary_id).ok().flatten();
            mark_failed(conn, summary_id, job_id, &e.to_string());
            emit(summary_id, "失败");
        }
    }
    res
}

fn process_inner(conn: &Connection, summary_id: i64, emit: &dyn Fn(i64, &str)) -> Result<()> {
    let s = load_row(conn, summary_id)?;
    if s.status == "已完成" || s.status == "跳过" {
        return Ok(());
    }
    let job_id = ai_job::latest_job_for_summary(conn, summary_id)?;
    if let Some(jid) = job_id {
        if ai_job::is_cancelled_in_db(conn, jid) {
            mark_cancelled(conn, summary_id, job_id);
            emit(summary_id, "跳过");
            return Ok(());
        }
    }
    conn.execute("UPDATE ai_change_summary SET status='分析中' WHERE id=?1", [summary_id])?;
    if let Some(jid) = job_id {
        ai_job::set_status(conn, jid, "running", None)?;
        // 取消与启动竞争：取消可能刚在两步之间落库，此处补一次判定，避免覆盖取消状态。
        if ai_job::is_cancelled_in_db(conn, jid) {
            mark_cancelled(conn, summary_id, job_id);
            emit(summary_id, "跳过");
            return Ok(());
        }
    }
    emit(summary_id, "分析中");

    let from_bytes = version_content(conn, s.from_version_id)?;
    let to_bytes = version_content(conn, s.to_version_id)?;
    let ext = file_ext_for_version(conn, s.to_version_id)?;
    let d = diff::extract_diff(&from_bytes, &to_bytes, &ext);

    let model_id = match s.model_id {
        Some(m) => m,
        None => {
            mark_failed(conn, summary_id, job_id, "未配置模型");
            emit(summary_id, "失败");
            return Ok(());
        }
    };
    let diff_json = json!({
        "added": d.added, "removed": d.removed, "modified": d.modified, "limitations": d.limitations,
    });
    let messages = vec![
        json!({"role":"system","content":"你是版本变更总结助手。根据用户给出的结构化差异，仅输出 JSON：{\"overview\":\"一句概述\",\"keyImpacts\":[\"重点影响\"]}。不要编造差异之外的内容。"}),
        json!({"role":"user","content":diff_json.to_string()}),
    ];
    match model::chat(conn, model_id, messages, "version_summary") {
        Ok(outcome) => {
            if let Some(jid) = job_id {
                if ai_job::is_cancelled_in_db(conn, jid) {
                    mark_cancelled(conn, summary_id, job_id);
                    emit(summary_id, "跳过");
                    return Ok(());
                }
            }
            let narrative = parse_narrative(&outcome.content);
            let content = build_summary(&d, narrative);
            let json_str = serde_json::to_string(&content)
                .map_err(|e| AppError::Internal(format!("总结序列化失败：{e}")))?;
            conn.execute(
                "UPDATE ai_change_summary SET status='已完成', summary_json=?1, error=NULL WHERE id=?2",
                params![json_str, summary_id],
            )?;
            if let Some(jid) = job_id {
                ai_job::set_status(conn, jid, "completed", None)?;
                ai_job::clear_cancel(jid);
            }
            // 「AI 变更总结」系统事件（带 summary_id，供前端「查看变更」）
            if let Ok(tid) = conn.query_row(
                "SELECT task_id FROM document WHERE id=?1",
                [s.document_id],
                |r| r.get::<_, Option<i64>>(0),
            ) {
                if let Some(task_id) = tid {
                    let _ = activity::log_event_with_summary(
                        conn, task_id, "AI 变更总结", &content.overview, Some(summary_id),
                    );
                }
            }
            emit(summary_id, "已完成");
        }
        Err(e) => {
            mark_failed(conn, summary_id, job_id, &e.to_string());
            emit(summary_id, "失败");
        }
    }
    Ok(())
}

/// 重试：已完成/失败/跳过的总结可重新分析。
pub fn retry(conn: &Connection, summary_id: i64) -> Result<EnqueueResult> {
    let s = load_row(conn, summary_id)?;
    if !matches!(s.status.as_str(), "失败" | "跳过" | "已完成") {
        return Err(AppError::Validation("仅已完成/失败/跳过的总结可重试".into()));
    }
    conn.execute(
        "UPDATE ai_change_summary SET status='待处理', error=NULL WHERE id=?1",
        [summary_id],
    )?;
    let job_id = ai_job::create(conn, "version_summary", summary_id, &format!("retry:{summary_id}"))?;
    ai_job::bump_retry(conn, job_id)?;
    Ok(EnqueueResult { job_id: Some(job_id), summary_id, status: "待处理".into(), triggered: true })
}

pub fn cancel(conn: &Connection, job_id: i64) -> Result<()> {
    let (kind, reference_id, _status) = ai_job::job_by_id(conn, job_id)?;
    ai_job::request_cancel(job_id);
    ai_job::set_status(conn, job_id, "cancelled", None)?;
    if kind == "version_summary" {
        if let Some(sid) = reference_id {
            mark_cancelled(conn, sid, Some(job_id));
        }
    }
    Ok(())
}

pub fn list_summaries(
    conn: &Connection,
    document_id: Option<i64>,
    version_id: Option<i64>,
) -> Result<Vec<AiChangeSummary>> {
    let mut sql = format!("{SUMMARY_SELECT} WHERE 1=1");
    let mut vals: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(d) = document_id {
        sql.push_str(" AND document_id=?");
        vals.push(Box::new(d));
    }
    if let Some(v) = version_id {
        sql.push_str(" AND to_version_id=?");
        vals.push(Box::new(v));
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC");
    let refs: Vec<&dyn rusqlite::ToSql> = vals.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), row_from)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(to_dto(conn, r?));
    }
    Ok(out)
}

pub fn get_summary(conn: &Connection, id: i64) -> Result<AiChangeSummary> {
    Ok(to_dto(conn, load_row(conn, id)?))
}

/// 补处理待处理作业（重启恢复 / 扫描后触发 / 常驻 Worker 轮询）。
/// - 全局锁内执行：与手动扫描线程、直接 process 线程、watch 触发 pump 串行；
/// - 瞬时失败按退避重排（有界 AUTO_RETRY_MAX 次），永久失败保持 failed 不阻塞后续；
/// - 单条作业失败不影响同一批其它作业。
pub fn pump_pending(conn: &Connection) -> Result<()> {
    let _guard = pump_guard();
    // 崩溃恢复：持有全局锁期间不应有正在执行的总结，遗留的 running 作业视为上次异常退出，
    // 回退 pending 重新消费，避免永久停在 running 后不再被 pump 选中。
    let _ = conn.execute(
        "UPDATE ai_job SET status='pending' WHERE kind='version_summary' AND status='running'",
        [],
    );
    let pending = ai_job::pending(conn, "version_summary")?;
    for (job_id, summary_id) in pending {
        if !auto_retry_due(conn, job_id) {
            continue; // 自动重试退避中：等下一轮（Worker 约 1.2s 轮询），不空转
        }
        let emit = |_: i64, _: &str| {};
        let _ = process_locked(conn, summary_id, &emit);
        reconcile_summary_job(conn, job_id, summary_id);
    }
    Ok(())
}

/// pump 后收敛作业状态：瞬时失败自动重排；已人工完成/取消的陈旧 pending 作业收尾。
fn reconcile_summary_job(conn: &Connection, job_id: i64, summary_id: i64) {
    let job: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT status, error FROM ai_job WHERE id=?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();
    let Some((status, job_error)) = job else { return };
    match status.as_str() {
        "failed" => {
            let err = load_row(conn, summary_id)
                .ok()
                .and_then(|s| s.error)
                .or(job_error)
                .unwrap_or_default();
            if maybe_requeue_job(conn, job_id, summary_id, "version_summary", &err) {
                // 回到待处理，等退避到期后由 Worker 再消费（error 清空，避免 UI 在重试中闪失败）
                let _ = conn.execute(
                    "UPDATE ai_change_summary SET status='待处理', error=NULL WHERE id=?1",
                    [summary_id],
                );
            }
        }
        "pending" | "running" => {
            // process 提前返回（总结已人工完成/跳过）→ 收敛作业，避免陈旧 pending 每轮被反复扫描。
            match load_row(conn, summary_id) {
                Ok(s) => match s.status.as_str() {
                    "已完成" => {
                        let _ = ai_job::set_status(conn, job_id, "completed", None);
                    }
                    "跳过" => {
                        let _ = ai_job::set_status(conn, job_id, "cancelled", None);
                    }
                    _ => {}
                },
                // 总结记录已不存在（孤儿作业）→ 标失败终止，避免每轮空转。
                Err(_) => {
                    let _ = ai_job::set_status(conn, job_id, "failed", Some("总结记录不存在"));
                }
            }
        }
        _ => {}
    }
}

/// 触发一次异步 pump（best-effort，不阻塞调用线程）：watch 补扫产生快照后调用，
/// 让保存后的自动总结尽快被消费；与常驻 Worker 通过全局锁串行，不会重复处理同一作业。
pub fn spawn_pump_once(db_path: impl Into<String>) {
    let db_path = db_path.into();
    std::thread::spawn(move || {
        if let Ok(conn) = crate::db::open(std::path::Path::new(&db_path)) {
            let _ = pump_pending(&conn);
            let _ = crate::services::period_summary::pump_pending(&conn);
        }
    });
}

/// 常驻 AI Worker 句柄：`Drop` 仅置停止标志（不 join，避免退出时被模型超时拖住）；
/// `stop()` 置标志并等待线程退出（测试 / 优雅退出用）。
pub struct AiWorkerHandle {
    stop_flag: Arc<AtomicBool>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl AiWorkerHandle {
    pub fn request_stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }

    pub fn is_stop_requested(&self) -> bool {
        self.stop_flag.load(Ordering::Relaxed)
    }

    /// 置停止标志并等待后台线程退出（最长约一个 `interval` + 当前一轮处理耗时）。
    pub fn stop(mut self) {
        self.request_stop();
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

impl Drop for AiWorkerHandle {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }
}

/// 启动常驻 AI Worker（V1.1 P0 #1）：独立 DB 连接，立即先跑一轮（等价启动恢复），
/// 之后每 `interval`（默认 1.2s）调用 `summary::pump_pending` + `period_summary::pump_pending`；
/// 空闲休眠不空转、单轮异常/panic 不杀线程、进程退出由 stop 标志优雅收敛。
pub fn spawn_ai_worker(db_path: impl Into<String>, interval: Duration) -> AiWorkerHandle {
    let db_path = db_path.into();
    let interval = if interval.is_zero() {
        Duration::from_millis(WORKER_INTERVAL_MS)
    } else {
        interval
    };
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop = stop_flag.clone();
    let join = std::thread::spawn(move || worker_loop(&db_path, interval, &stop));
    AiWorkerHandle { stop_flag, join: Some(join) }
}

fn worker_loop(db_path: &str, interval: Duration, stop: &AtomicBool) {
    let mut conn: Option<Connection> = None;
    while !stop.load(Ordering::Relaxed) {
        if conn.is_none() {
            match crate::db::open(std::path::Path::new(db_path)) {
                Ok(c) => conn = Some(c),
                Err(_) => {
                    sleep_interruptible(interval, stop);
                    continue;
                }
            }
        }
        // 单轮 panic 不终止常驻线程；panic 后丢弃连接，下一轮重开。
        let ok = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let c = conn.as_ref().expect("worker connection");
            let s = pump_pending(c).is_ok();
            let p = crate::services::period_summary::pump_pending(c).is_ok();
            s && p
        }))
        .unwrap_or(false);
        if !ok {
            conn = None;
        }
        sleep_interruptible(interval, stop);
    }
}

/// 可被 stop 标志打断的休眠（最长 100ms 粒度，保证退出及时且空闲不空转）。
fn sleep_interruptible(interval: Duration, stop: &AtomicBool) {
    let deadline = Instant::now() + interval;
    loop {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        let now = Instant::now();
        if now >= deadline {
            return;
        }
        std::thread::sleep((deadline - now).min(Duration::from_millis(100)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn transient_error_classification_is_bounded_to_retryable_causes() {
        // 可自动重试：传输/超时、响应读取、限流、5xx
        assert!(is_transient_error("模型连接失败：timeout"));
        assert!(is_transient_error("读取模型响应失败：connection reset"));
        assert!(is_transient_error("模型响应非 JSON：<html>502</html>"));
        assert!(is_transient_error("模型返回 HTTP 429：rate limited"));
        assert!(is_transient_error("模型返回 HTTP 500"));
        assert!(is_transient_error("模型返回 HTTP 503：upstream unavailable"));
        // 永久失败：4xx、配置、快照/数据错误 —— 不自动重试
        assert!(!is_transient_error("模型返回 HTTP 400：bad request"));
        assert!(!is_transient_error("模型返回 HTTP 401：unauthorized"));
        assert!(!is_transient_error("未配置模型"));
        assert!(!is_transient_error("模型已停用，拒绝新请求"));
        assert!(!is_transient_error("快照缺失：abc123"));
        assert!(!is_transient_error("IO 错误：No such file or directory"));
        assert!(!is_transient_error(""));
    }

    /// 多文件逻辑文档 seed：文档 1 的版本链（id 升序 = 时间升序）为
    /// 文件 11(v1,id1) → 文件 12(v1,id2) → 文件 11(v2,id3) → 文件 12(v2,id4) → 文件 11(v3,id5)。
    /// 全局相邻前置版是 id4（不同文件）；同文件前置版应是 id3。
    fn seed_multifile_doc(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO task(id, code, title) VALUES (1, 'T-1', '测试任务');
             INSERT INTO workspace(id, task_id, root_path) VALUES (1, 1, '/tmp/xingji-root');
             INSERT INTO document(id, task_id, title) VALUES (1, 1, '多文件文档');
             INSERT INTO physical_file(id, document_id, workspace_id, relative_path) VALUES
                (11, 1, 1, '报告.docx'), (12, 1, 1, '演示.pptx');
             INSERT INTO snapshot_blob(hash, size, storage_path) VALUES
                ('h1', 1, 's1'), ('h2', 1, 's2'), ('h3', 1, 's3'), ('h4', 1, 's4'),
                ('h5', 1, 's5'), ('h6', 1, 's6'), ('h7', 1, 's7'), ('h8', 1, 's8'), ('h9', 1, 's9');
             INSERT INTO version(id, document_id, file_id, blob_hash, created_at) VALUES
                (1, 1, 11, 'h1', '2026-01-01 00:00:00'),
                (2, 1, 12, 'h2', '2026-01-02 00:00:00'),
                (3, 1, 11, 'h3', '2026-01-03 00:00:00'),
                (4, 1, 12, 'h4', '2026-01-04 00:00:00'),
                (5, 1, 11, 'h5', '2026-01-05 00:00:00');",
        )
        .unwrap();
    }

    #[test]
    fn auto_prior_version_is_same_file_not_global_adjacent() {
        let conn = db::open_in_memory().unwrap();
        seed_multifile_doc(&conn);

        assert_eq!(
            auto_prior_version_id(&conn, 1, 5).unwrap(),
            Some(3),
            "文件 11 的 v3 前置版应为同文件 v2(id=3)，不能是相邻的 v0.4/演示 pptx(id=4)"
        );
        assert_eq!(auto_prior_version_id(&conn, 1, 4).unwrap(), Some(2));
        assert_eq!(auto_prior_version_id(&conn, 1, 3).unwrap(), Some(1));
        assert_eq!(auto_prior_version_id(&conn, 1, 2).unwrap(), None);
        assert_eq!(auto_prior_version_id(&conn, 1, 1).unwrap(), None);
        assert_eq!(
            auto_prior_version_id(&conn, 1, 999).unwrap(),
            None,
            "不存在的版本不应匹配出任何前置版本"
        );
    }

    #[test]
    fn auto_prior_version_matches_null_file_id_only_with_null() {
        let conn = db::open_in_memory().unwrap();
        conn.execute_batch(
            "INSERT INTO task(id, code, title) VALUES (1, 'T-1', '测试任务');
             INSERT INTO workspace(id, task_id, root_path) VALUES (1, 1, '/tmp/xingji-root');
             INSERT INTO document(id, task_id, title) VALUES
                (1, 1, '旧数据文档'), (2, 1, '混合文档');
             INSERT INTO physical_file(id, document_id, workspace_id, relative_path) VALUES
                (11, 1, 1, '旧文件.docx');
             INSERT INTO snapshot_blob(hash, size, storage_path) VALUES
                ('h1', 1, 's1'), ('h2', 1, 's2'), ('h3', 1, 's3'), ('h4', 1, 's4');
             INSERT INTO version(id, document_id, file_id, blob_hash, created_at) VALUES
                (1, 2, NULL, 'h1', '2026-01-01 00:00:00'),
                (2, 2, 11, 'h2', '2026-01-02 00:00:00'),
                (3, 2, NULL, 'h3', '2026-01-03 00:00:00'),
                (4, 1, NULL, 'h4', '2026-01-04 00:00:00');",
        )
        .unwrap();
        assert_eq!(
            auto_prior_version_id(&conn, 2, 3).unwrap(),
            Some(1),
            "file_id 同为 NULL 的旧数据应互相配对"
        );
        assert_eq!(
            auto_prior_version_id(&conn, 2, 2).unwrap(),
            None,
            "NULL 与非 NULL 不视为同文件"
        );
        assert_eq!(auto_prior_version_id(&conn, 2, 1).unwrap(), None);
        assert_eq!(auto_prior_version_id(&conn, 1, 4).unwrap(), None);
    }

    #[test]
    fn maybe_auto_enqueue_uses_same_file_prior_for_summary() {
        let conn = db::open_in_memory().unwrap();
        seed_multifile_doc(&conn);
        // 配置 version_summary 路由（仅入队校验用，不真正调用模型）。
        conn.execute_batch(
            "INSERT INTO model_provider(id, name, provider, protocol, base_url)
                VALUES (1, 'mock', 'openai', 'openai', 'http://127.0.0.1:9');
             INSERT INTO model(id, provider_id, model_key) VALUES (1, 1, 'mock-model');
             INSERT INTO model_route(scenario, model_id) VALUES ('version_summary', 1);",
        )
        .unwrap();

        maybe_auto_enqueue(&conn, 1, 5);
        let row: (i64, i64) = conn
            .query_row(
                "SELECT from_version_id, to_version_id FROM ai_change_summary WHERE document_id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (3, 5),
            "自动摘要前置版本应取同文件 id=3，不能跨文件取全局相邻 id=4"
        );
        let jobs: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM ai_job WHERE kind='version_summary'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(jobs, 1);

        // 幂等：同一版本再次触发不重复建 summary / job。
        maybe_auto_enqueue(&conn, 1, 5);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM ai_change_summary", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1, "重复触发应幂等");
    }
}
