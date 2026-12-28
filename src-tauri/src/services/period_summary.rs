use crate::error::{AppError, Result};
use crate::models::{
    Activity, AiChangeSummary, Archive, EnqueueResult, ListTasksInput, PeriodContent, PeriodItem,
    PeriodScope, PeriodSummary, Progress, Task, TaskResult,
};
use crate::services::{activity, ai_job, archive, file, model, result, summary, task, version};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const PROMPT_VERSION: &str = "v1";

const PS_SELECT: &str = "SELECT id, period_kind, \"start\", \"end\", scope_json, model_id, \
    prompt_version, status, content_json, original_json, error, created_at FROM period_summary";

struct PeriodRow {
    id: i64,
    period_kind: String,
    start: String,
    end: String,
    scope_json: Option<String>,
    model_id: Option<i64>,
    prompt_version: Option<String>,
    status: String,
    content_json: Option<String>,
    original_json: Option<String>,
    error: Option<String>,
    created_at: String,
}

fn row_from(r: &Row) -> rusqlite::Result<PeriodRow> {
    Ok(PeriodRow {
        id: r.get(0)?,
        period_kind: r.get(1)?,
        start: r.get(2)?,
        end: r.get(3)?,
        scope_json: r.get(4)?,
        model_id: r.get(5)?,
        prompt_version: r.get(6)?,
        status: r.get(7)?,
        content_json: r.get(8)?,
        original_json: r.get(9)?,
        error: r.get(10)?,
        created_at: r.get(11)?,
    })
}

fn load_row(conn: &Connection, id: i64) -> Result<PeriodRow> {
    let sql = format!("{PS_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], row_from)
        .map_err(|e| super::map_query_error(e, "周期总结"))
}

fn parse_val(s: Option<String>) -> Option<Value> {
    s.and_then(|x| serde_json::from_str::<Value>(&x).ok())
}

fn to_dto(r: PeriodRow) -> PeriodSummary {
    PeriodSummary {
        id: r.id,
        period_kind: r.period_kind,
        start: r.start,
        end: r.end,
        scope_json: parse_val(r.scope_json),
        model_id: r.model_id,
        prompt_version: r.prompt_version.unwrap_or_else(|| PROMPT_VERSION.to_string()),
        status: r.status,
        content_json: parse_val(r.content_json),
        original_json: parse_val(r.original_json),
        error: r.error,
        created_at: r.created_at,
    }
}

fn canonical_scope(scope: &PeriodScope) -> String {
    let mut s = scope.clone();
    s.topic_ids.sort();
    s.topic_ids.dedup();
    s.task_ids.sort();
    s.task_ids.dedup();
    serde_json::to_string(&s).unwrap_or_default()
}

fn find_existing(
    conn: &Connection,
    period_kind: &str,
    start: &str,
    end: &str,
    scope_json: &str,
    model_id: i64,
) -> Result<Option<i64>> {
    conn.query_row(
        "SELECT id FROM period_summary WHERE period_kind=?1 AND \"start\"=?2 AND \"end\"=?3 \
         AND scope_json=?4 AND model_id=?5 AND prompt_version=?6",
        params![period_kind, start, end, scope_json, model_id, PROMPT_VERSION],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

/// 入队：校验周期/范围，幂等（周期+范围+模型+提示词版本）返回既有。
pub fn enqueue(
    conn: &Connection,
    period_kind: &str,
    start: &str,
    end: &str,
    scope: Option<PeriodScope>,
) -> Result<EnqueueResult> {
    if !matches!(period_kind, "week" | "month" | "quarter" | "halfyear" | "year") {
        return Err(AppError::InvalidArg(format!("未知周期类型：{period_kind}")));
    }
    if start.trim().is_empty() || end.trim().is_empty() {
        return Err(AppError::Validation("start/end 不能为空".into()));
    }
    if start > end {
        return Err(AppError::Validation("start 不能晚于 end".into()));
    }
    let model_id = model::resolve_route(conn, "period_summary")
        .ok()
        .map(|m| m.id)
        .ok_or_else(|| AppError::Validation("未配置 period_summary 模型路由".into()))?;
    let scope_json = canonical_scope(&scope.unwrap_or_default());

    if let Some(eid) = find_existing(conn, period_kind, start, end, &scope_json, model_id)? {
        let row = load_row(conn, eid)?;
        let job_id = ai_job::latest_job_for(conn, "period_summary", eid)?;
        return Ok(EnqueueResult { job_id, summary_id: eid, status: row.status, triggered: false });
    }

    conn.execute(
        "INSERT INTO period_summary(period_kind, \"start\", \"end\", scope_json, model_id, prompt_version, status) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, '待处理')",
        params![period_kind, start, end, scope_json, model_id, PROMPT_VERSION],
    )?;
    let id = conn.last_insert_rowid();
    let input_hash = format!("{period_kind}:{start}:{end}:{scope_json}");
    let job_id = ai_job::create(conn, "period_summary", id, &input_hash)?;
    Ok(EnqueueResult { job_id: Some(job_id), summary_id: id, status: "待处理".into(), triggered: true })
}

struct Aggregation {
    tasks: Vec<Task>,
    activities: Vec<Activity>,
    summaries: Vec<AiChangeSummary>,
    results: Vec<TaskResult>,
    archives: Vec<Archive>,
}

/// 聚合授权范围内该周期的任务/办理记录/变更摘要/成果归档。
fn aggregate(conn: &Connection, scope: &PeriodScope, start: &str, end: &str) -> Result<Aggregation> {
    let day = |timestamp: &str| super::timeline::local_timestamp(timestamp).chars().take(10).collect::<String>();
    let in_period = |timestamp: &str| {
        let day = day(timestamp);
        day.as_str() >= start && day.as_str() <= end
    };
    let all = task::list_tasks(conn, &ListTasksInput { top_level: Some(true), ..Default::default() })?;
    let in_scope = |t: &Task| {
        if scope.topic_ids.is_empty() && scope.task_ids.is_empty() {
            return true;
        }
        scope.task_ids.contains(&t.id)
            || t.topic_id.map(|tp| scope.topic_ids.contains(&tp)).unwrap_or(false)
    };
    let tasks: Vec<Task> = all
        .into_iter()
        .filter(|t| in_scope(t) && day(&t.created_at).as_str() <= end && day(&t.updated_at).as_str() >= start)
        .collect();
    let task_ids: HashSet<i64> = tasks.iter().map(|t| t.id).collect();

    let mut activities = Vec::new();
    for t in &tasks {
        for a in activity::list_activity(conn, t.id)? {
            if in_period(&a.occurred_at) {
                activities.push(a);
            }
        }
    }

    let mut doc_ids: HashSet<i64> = HashSet::new();
    for t in &tasks {
        for d in file::list_documents(conn, t.id)? {
            doc_ids.insert(d.id);
        }
    }
    let summaries: Vec<AiChangeSummary> = summary::list_summaries(conn, None, None)?
        .into_iter()
        .filter(|s| {
            s.status == "已完成"
                && doc_ids.contains(&s.document_id)
                && in_period(&s.created_at)
        })
        .collect();
    let results: Vec<TaskResult> = result::list_results(conn, None, None, None)?
        .into_iter()
        .filter(|r| task_ids.contains(&r.task_id) && in_period(&r.created_at))
        .collect();
    let archives: Vec<Archive> = archive::list_archives(conn, None, None)?
        .into_iter()
        .filter(|a| task_ids.contains(&a.task_id) && in_period(&a.archived_at))
        .collect();

    Ok(Aggregation { tasks, activities, summaries, results, archives })
}

fn aggregation_json(agg: &Aggregation) -> Value {
    json!({
        "tasks": agg.tasks.iter().map(|t| json!({"code": t.code, "title": t.title, "status": t.status.as_str()})).collect::<Vec<_>>(),
        "activities": agg.activities.iter().take(100).map(|a| json!({"action": a.action, "summary": a.summary, "occurredAt": a.occurred_at})).collect::<Vec<_>>(),
        "changeSummaries": agg.summaries.iter().map(|s| json!({"id": s.id, "overview": s.summary_json.as_ref().map(|c| c.overview.clone()).unwrap_or_default()})).collect::<Vec<_>>(),
        "results": agg.results.iter().map(|r| json!({"name": r.name, "resultType": r.result_type})).collect::<Vec<_>>(),
        "archives": agg.archives.iter().map(|a| json!({"taskId": a.task_id, "archivedAt": a.archived_at})).collect::<Vec<_>>(),
    })
}

struct Narrative {
    overview: String,
    risks: Vec<String>,
    next_plan: Vec<String>,
}

fn parse_narrative(content: &str) -> Option<Narrative> {
    let start = content.find('{')?;
    let end = content.rfind('}')?;
    if end <= start {
        return None;
    }
    let v: Value = serde_json::from_str(&content[start..=end]).ok()?;
    let overview = v.get("overview")?.as_str()?.to_string();
    let arr = |k: &str| {
        v.get(k)
            .and_then(|x| x.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default()
    };
    Some(Narrative { overview, risks: arr("risks"), next_plan: arr("nextPlan") })
}

fn inferred_items(items: Vec<String>) -> Vec<PeriodItem> {
    items.into_iter().map(|t| PeriodItem { text: t, locator: None, inferred: true }).collect()
}

/// 结构化内容：事实清单来自聚合数据（附来源定位），概述/风险/计划来自模型（inferred）。
/// locator 约定格式：`任务 W-026 · 版本 V0.4 · 文件 03-过程材料/xxx.docx`（前端据此解析跳转）。
fn build_content(conn: &Connection, agg: &Aggregation, narrative: Option<Narrative>) -> PeriodContent {
    let code_of: HashMap<i64, String> = agg.tasks.iter().map(|t| (t.id, t.code.clone())).collect();
    let mut key_progress: Vec<PeriodItem> = agg
        .tasks
        .iter()
        .map(|t| PeriodItem {
            text: format!("{} {}（{}）", t.code, t.title, t.status.as_str()),
            locator: Some(format!("任务 {}", t.code)),
            inferred: false,
        })
        .collect();
    key_progress.extend(agg.activities.iter().filter_map(|activity| {
        let code = code_of.get(&activity.task_id)?;
        let detail = activity.summary.as_deref().filter(|text| !text.trim().is_empty())
            .or(activity.content.as_deref()).unwrap_or_default();
        let text = if detail.trim().is_empty() {
            activity.action.clone()
        } else {
            format!("{} · {}", activity.action, detail)
        };
        Some(PeriodItem {
            text,
            locator: Some(format!("任务 {code} · 办理记录 #{}", activity.id)),
            inferred: false,
        })
    }));
    let results = agg
        .results
        .iter()
        .map(|r| PeriodItem {
            text: r.name.clone(),
            locator: Some(format!(
                "任务 {} · 成果 #{} · 版本 #{}",
                code_of.get(&r.task_id).cloned().unwrap_or_default(),
                r.id, r.version_id
            )),
            inferred: false,
        })
        .collect();
    let modifications = agg
        .summaries
        .iter()
        .map(|s| {
            let code = file::document_by_id(conn, s.document_id)
                .ok()
                .and_then(|d| d.task_id)
                .and_then(|tid| code_of.get(&tid).cloned())
                .unwrap_or_default();
            let (vlabel, relpath) = version::version_by_id(conn, s.to_version_id)
                .ok()
                .map(|v| {
                    let label = v.label.clone().unwrap_or_else(|| format!("V{}", v.id));
                    let rel = v
                        .file_id
                        .and_then(|fid| {
                            conn.query_row(
                                "SELECT relative_path FROM physical_file WHERE id=?1",
                                [fid],
                                |r| r.get::<_, String>(0),
                            )
                            .ok()
                        })
                        .unwrap_or_default();
                    (label, rel)
                })
                .unwrap_or_default();
            PeriodItem {
                text: s.summary_json.as_ref().map(|c| c.overview.clone()).unwrap_or_default(),
                locator: Some(format!("任务 {code} · 版本 #{} {vlabel} · 文件 {relpath}", s.to_version_id)),
                inferred: false,
            }
        })
        .collect();
    let (overview, risks, next_plan) = match narrative {
        Some(n) => (n.overview, inferred_items(n.risks), inferred_items(n.next_plan)),
        None => (
            format!(
                "本期 {} 项任务、{} 条办理记录、{} 项成果、{} 条变更摘要（依据聚合数据）",
                agg.tasks.len(),
                agg.activities.len(),
                agg.results.len(),
                agg.summaries.len()
            ),
            Vec::new(),
            Vec::new(),
        ),
    };
    PeriodContent { overview, key_progress, results, modifications, risks, next_plan, notes: None }
}

fn mark_failed(conn: &Connection, id: i64, job_id: Option<i64>, err: &str) {
    let _ = conn.execute(
        "UPDATE period_summary SET status='失败', error=?1 WHERE id=?2",
        params![err, id],
    );
    if let Some(j) = job_id {
        let _ = ai_job::set_status(conn, j, "failed", Some(err));
    }
}

/// 处理：聚合 → resolve_route(period_summary)+chat → 结构化 content_json。
/// 与变更总结共用全局 pump 锁，避免 Worker 与手动触发线程并发处理同一作业。
pub fn process(conn: &Connection, id: i64, emit: &dyn Fn(Progress)) -> Result<()> {
    let _guard = summary::pump_guard();
    process_locked(conn, id, emit)
}

/// 已持有全局 pump 锁时的处理入口（pump_pending 内部调用，避免重复加锁死锁）。
fn process_locked(conn: &Connection, id: i64, emit: &dyn Fn(Progress)) -> Result<()> {
    let res = process_inner(conn, id, emit);
    if let Err(e) = &res {
        // 聚合/DB 等提前失败也必须落为「失败 + 作业 failed」，不能停在「分析中 / running」。
        let needs_mark = load_row(conn, id)
            .map(|r| r.status != "已完成" && r.status != "失败")
            .unwrap_or(false);
        if needs_mark {
            let job_id = ai_job::latest_job_for(conn, "period_summary", id).ok().flatten();
            mark_failed(conn, id, job_id, &e.to_string());
        }
    }
    res
}

fn process_inner(conn: &Connection, id: i64, emit: &dyn Fn(Progress)) -> Result<()> {
    let row = load_row(conn, id)?;
    if row.status == "已完成" {
        return Ok(());
    }
    let job_id = ai_job::latest_job_for(conn, "period_summary", id)?;
    conn.execute("UPDATE period_summary SET status='分析中' WHERE id=?1", [id])?;
    if let Some(j) = job_id {
        ai_job::set_status(conn, j, "running", None)?;
    }
    emit(Progress::new("scanning", 0, 2, "聚合周期数据"));

    let scope: PeriodScope = row
        .scope_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    let agg = aggregate(conn, &scope, &row.start, &row.end)?;
    emit(Progress::new("snapshotting", 1, 2, "生成总结"));

    let model_id = match row.model_id {
        Some(m) => m,
        None => {
            mark_failed(conn, id, job_id, "未配置模型");
            return Ok(());
        }
    };
    let messages = vec![
        json!({"role":"system","content":"你是工作总结助手。根据用户给出的周期内任务/办理记录/变更摘要/成果数据，仅输出 JSON：{\"overview\":\"本期概览\",\"risks\":[\"问题风险\"],\"nextPlan\":[\"下期计划建议\"]}。无证据不编造。"}),
        json!({"role":"user","content":aggregation_json(&agg).to_string()}),
    ];
    match model::chat(conn, model_id, messages, "period_summary") {
        Ok(outcome) => {
            let narrative = parse_narrative(&outcome.content);
            let content = build_content(conn, &agg, narrative);
            let json_str = serde_json::to_string(&content)
                .map_err(|e| AppError::Internal(format!("周期总结序列化失败：{e}")))?;
            conn.execute(
                "UPDATE period_summary SET status='已完成', content_json=?1, error=NULL WHERE id=?2",
                params![json_str, id],
            )?;
            if let Some(j) = job_id {
                ai_job::set_status(conn, j, "completed", None)?;
            }
            emit(Progress::new("snapshotting", 2, 2, "完成"));
        }
        Err(e) => {
            mark_failed(conn, id, job_id, &e.to_string());
        }
    }
    Ok(())
}

/// 重试：失败/已完成的周期总结可重新生成。
pub fn retry(conn: &Connection, id: i64) -> Result<EnqueueResult> {
    let row = load_row(conn, id)?;
    if !matches!(row.status.as_str(), "失败" | "已完成") {
        return Err(AppError::Validation("仅失败/已完成的周期总结可重试".into()));
    }
    conn.execute("UPDATE period_summary SET status='待处理', error=NULL WHERE id=?1", [id])?;
    let job_id = ai_job::create(conn, "period_summary", id, &format!("retry:{id}"))?;
    ai_job::bump_retry(conn, job_id)?;
    Ok(EnqueueResult { job_id: Some(job_id), summary_id: id, status: "待处理".into(), triggered: true })
}

/// 人工编辑：存 content_json（含人工 notes），首次编辑保留 original_json（AI 原稿），不自动发布/归档。
pub fn update(conn: &Connection, id: i64, mut content: Value, notes: Option<String>) -> Result<PeriodSummary> {
    let row = load_row(conn, id)?;
    let original = row.original_json.clone().or(row.content_json.clone());
    // 人工 notes 与 contentJson 一并存；originalJson 不变
    if let Some(obj) = content.as_object_mut() {
        match notes {
            Some(n) => {
                obj.insert("notes".to_string(), Value::String(n));
            }
            None => {
                obj.remove("notes");
            }
        }
    }
    let content_str = serde_json::to_string(&content)
        .map_err(|e| AppError::Internal(format!("内容序列化失败：{e}")))?;
    conn.execute(
        "UPDATE period_summary SET content_json=?1, original_json=?2 WHERE id=?3",
        params![content_str, original, id],
    )?;
    Ok(to_dto(load_row(conn, id)?))
}

pub fn list_period_summaries(conn: &Connection, period_kind: Option<&str>) -> Result<Vec<PeriodSummary>> {
    let mut sql = format!("{PS_SELECT} WHERE 1=1");
    let mut vals: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(k) = period_kind.filter(|k| !k.trim().is_empty()) {
        sql.push_str(" AND period_kind=?");
        vals.push(Box::new(k.to_string()));
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC");
    let refs: Vec<&dyn rusqlite::ToSql> = vals.iter().map(|v| v.as_ref() as &dyn rusqlite::ToSql).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), row_from)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(to_dto(r?));
    }
    Ok(out)
}

pub fn get_period_summary(conn: &Connection, id: i64) -> Result<PeriodSummary> {
    Ok(to_dto(load_row(conn, id)?))
}

/// 补处理待处理周期总结作业（重启恢复）。
pub fn pump_pending(conn: &Connection) -> Result<()> {
    let _guard = summary::pump_guard();
    // 崩溃恢复：全局锁内不存在正在执行的周期总结，遗留 running 作业回退 pending 重新消费。
    let _ = conn.execute(
        "UPDATE ai_job SET status='pending' WHERE kind='period_summary' AND status='running'",
        [],
    );
    let pending = ai_job::pending(conn, "period_summary")?;
    for (job_id, id) in pending {
        if !summary::auto_retry_due(conn, job_id) {
            continue; // 自动重试退避中：等下一轮 Worker 轮询
        }
        let emit = |_: Progress| {};
        let _ = process_locked(conn, id, &emit);
        reconcile_period_job(conn, job_id, id);
    }
    Ok(())
}

/// pump 后收敛周期总结作业：瞬时失败按退避有界重排；已人工完成/取消的陈旧 pending 作业收尾。
fn reconcile_period_job(conn: &Connection, job_id: i64, id: i64) {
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
            let err = load_row(conn, id)
                .ok()
                .and_then(|r| r.error)
                .or(job_error)
                .unwrap_or_default();
            if summary::maybe_requeue_job(conn, job_id, id, "period_summary", &err) {
                let _ = conn.execute(
                    "UPDATE period_summary SET status='待处理', error=NULL WHERE id=?1",
                    [id],
                );
            }
        }
        "pending" | "running" => {
            match load_row(conn, id) {
                Ok(r) => {
                    if r.status == "已完成" {
                        let _ = ai_job::set_status(conn, job_id, "completed", None);
                    }
                }
                // 周期总结记录已不存在（孤儿作业）→ 标失败终止，避免每轮空转。
                Err(_) => {
                    let _ = ai_job::set_status(conn, job_id, "failed", Some("周期总结记录不存在"));
                }
            }
        }
        _ => {}
    }
}
