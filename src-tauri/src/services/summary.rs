use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{AiChangeSummary, EnqueueResult, SourceRef, SummaryContent};
use crate::services::{ai_job, diff, file, model, version};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};

pub const PROMPT_VERSION: &str = "v1";

const SUMMARY_SELECT: &str = "SELECT id, document_id, from_version_id, to_version_id, model_id, \
    prompt_version, status, summary_json, error, created_at FROM ai_change_summary";

struct SummaryRow {
    id: i64,
    document_id: i64,
    from_version_id: Option<i64>,
    to_version_id: i64,
    model_id: Option<i64>,
    prompt_version: Option<String>,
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

fn to_dto(r: SummaryRow) -> AiChangeSummary {
    let summary_json = r
        .summary_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<SummaryContent>(s).ok());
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

/// 入队：校验版本对，锁定哈希；同哈希/临时/无前置/无路由/重复 → 跳过或不重复触发。
pub fn enqueue(
    conn: &Connection,
    document_id: i64,
    from_version_id: Option<i64>,
    to_version_id: i64,
) -> Result<EnqueueResult> {
    file::document_by_id(conn, document_id)?;
    let to_v = version::version_by_id(conn, to_version_id)?;
    if to_v.document_id != document_id {
        return Err(AppError::Validation("to 版本不属于该文档".into()));
    }
    let from_v = match from_version_id {
        Some(fid) => {
            let fv = version::version_by_id(conn, fid)?;
            if fv.document_id != document_id {
                return Err(AppError::Validation("from 版本不属于该文档".into()));
            }
            Some(fv)
        }
        None => None,
    };
    let model_id = model::resolve_route(conn, "version_summary").ok().map(|m| m.id);

    let mut status = "待处理";
    let mut triggered = true;
    if from_v.is_none() || model_id.is_none() {
        status = "跳过";
        triggered = false;
    } else if let Some(fv) = &from_v {
        if fv.blob_hash == to_v.blob_hash || is_temp_version(conn, &to_v) {
            status = "跳过";
            triggered = false;
        }
    }

    // 幂等：同版本对+模型+提示词版本已存在 → 返回既有，不重复触发
    if triggered {
        if let (Some(fid), Some(mid)) = (from_version_id, model_id) {
            if let Some(existing_id) = find_existing(conn, document_id, fid, to_version_id, mid)? {
                let job_id = ai_job::latest_job_for_summary(conn, existing_id)?;
                let s = load_row(conn, existing_id)?;
                return Ok(EnqueueResult {
                    job_id,
                    summary_id: existing_id,
                    status: s.status,
                    triggered: false,
                });
            }
        }
    }

    let input_hash = format!(
        "{}:{}",
        from_v.as_ref().map(|v| v.blob_hash.clone()).unwrap_or_default(),
        to_v.blob_hash
    );
    conn.execute(
        "INSERT INTO ai_change_summary(document_id, from_version_id, to_version_id, model_id, prompt_version, status) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![document_id, from_version_id, to_version_id, model_id, PROMPT_VERSION, status],
    )?;
    let summary_id = conn.last_insert_rowid();
    let job_id = ai_job::create(conn, "version_summary", summary_id, &input_hash)?;
    if !triggered {
        ai_job::set_status(conn, job_id, "skipped", None)?;
    }
    Ok(EnqueueResult {
        job_id: Some(job_id),
        summary_id,
        status: status.to_string(),
        triggered,
    })
}

/// 快照成功后的自动入队（best-effort，绝不影响保存/快照/归档）。
pub fn maybe_auto_enqueue(conn: &Connection, document_id: i64, new_version_id: i64) {
    let _ = (|| -> Result<()> {
        let prior: Option<i64> = conn
            .query_row(
                "SELECT id FROM version WHERE document_id=?1 AND id<?2 ORDER BY id DESC LIMIT 1",
                params![document_id, new_version_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(from_id) = prior {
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

fn build_summary(d: &diff::StructuredDiff, narrative: Option<(String, Vec<String>)>) -> SummaryContent {
    let (overview, key_impacts, inferred) = match narrative {
        Some((o, k)) => (o, k, true),
        None => (
            format!(
                "新增 {} 项、删除 {} 项、修改 {} 项（依据结构化差异）",
                d.added.len(),
                d.removed.len(),
                d.modified.len()
            ),
            Vec::new(),
            false,
        ),
    };
    let mut sources = Vec::new();
    for c in &d.added {
        sources.push(SourceRef { locator: c.locator.clone(), label: Some("新增".into()) });
    }
    for c in &d.removed {
        sources.push(SourceRef { locator: c.locator.clone(), label: Some("删除".into()) });
    }
    for c in &d.modified {
        sources.push(SourceRef { locator: c.locator.clone(), label: Some("修改".into()) });
    }
    SummaryContent {
        overview,
        added: d.added.clone(),
        removed: d.removed.clone(),
        modified: d.modified.clone(),
        key_impacts,
        sources,
        inferred,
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

/// 处理一条总结：差异提取 → 调模型 → 结构化总结。状态机与取消在此收敛。
pub fn process(conn: &Connection, summary_id: i64, emit: &dyn Fn(i64, &str)) -> Result<()> {
    let s = load_row(conn, summary_id)?;
    if s.status == "已完成" || s.status == "跳过" {
        return Ok(());
    }
    let job_id = ai_job::latest_job_for_summary(conn, summary_id)?;
    if let Some(jid) = job_id {
        if ai_job::is_cancelled(jid) {
            let _ = conn.execute("UPDATE ai_change_summary SET status='跳过' WHERE id=?1", [summary_id]);
            let _ = ai_job::set_status(conn, jid, "cancelled", None);
            emit(summary_id, "跳过");
            return Ok(());
        }
    }
    conn.execute("UPDATE ai_change_summary SET status='分析中' WHERE id=?1", [summary_id])?;
    if let Some(jid) = job_id {
        ai_job::set_status(conn, jid, "running", None)?;
    }
    emit(summary_id, "分析中");

    let from_bytes = match s.from_version_id {
        Some(fid) => version_content(conn, fid)?,
        None => Vec::new(),
    };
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
                if ai_job::is_cancelled(jid) {
                    let _ = conn.execute("UPDATE ai_change_summary SET status='跳过' WHERE id=?1", [summary_id]);
                    let _ = ai_job::set_status(conn, jid, "cancelled", None);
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
            emit(summary_id, "已完成");
        }
        Err(e) => {
            mark_failed(conn, summary_id, job_id, &e.to_string());
            emit(summary_id, "失败");
        }
    }
    Ok(())
}

/// 重试失败的总结：新建作业并重新处理。
pub fn retry(conn: &Connection, summary_id: i64) -> Result<EnqueueResult> {
    let s = load_row(conn, summary_id)?;
    if s.status != "失败" {
        return Err(AppError::Validation("仅失败的总结可重试".into()));
    }
    conn.execute(
        "UPDATE ai_change_summary SET status='待处理', error=NULL WHERE id=?1",
        [summary_id],
    )?;
    let job_id = ai_job::create(conn, "version_summary", summary_id, &format!("retry:{summary_id}"))?;
    ai_job::bump_retry(conn, job_id)?;
    Ok(EnqueueResult {
        job_id: Some(job_id),
        summary_id,
        status: "待处理".into(),
        triggered: true,
    })
}

pub fn cancel(conn: &Connection, job_id: i64) -> Result<()> {
    let (kind, reference_id, _status) = ai_job::job_by_id(conn, job_id)?;
    ai_job::request_cancel(job_id);
    ai_job::set_status(conn, job_id, "cancelled", None)?;
    if kind == "version_summary" {
        if let Some(sid) = reference_id {
            let _ = conn.execute(
                "UPDATE ai_change_summary SET status='跳过' WHERE id=?1 AND status IN ('待处理','分析中')",
                [sid],
            );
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
        sql.push_str(" AND (from_version_id=? OR to_version_id=?)");
        vals.push(Box::new(v));
        vals.push(Box::new(v));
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

pub fn get_summary(conn: &Connection, id: i64) -> Result<AiChangeSummary> {
    Ok(to_dto(load_row(conn, id)?))
}

/// 补处理待处理作业（重启恢复 / 扫描后触发）。
pub fn pump_pending(conn: &Connection) -> Result<()> {
    let pending = ai_job::pending(conn, "version_summary")?;
    for (_job_id, summary_id) in pending {
        let emit = |_: i64, _: &str| {};
        let _ = process(conn, summary_id, &emit);
    }
    Ok(())
}