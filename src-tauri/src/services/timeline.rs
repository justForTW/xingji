//! v0.4 工作时间轴：把版本、文件新增、办理记录、AI 对话、成果归档与任务创建
//! 聚合为统一时间线（按 at desc、id desc）。
//!
//! 过滤语义（固定契约，前端并行实现）：
//! - `from` / `to`：按 `at` 的日期部分做闭区间过滤（含当日，YYYY-MM-DD）；
//! - `taskId`：按条目的关联任务过滤（无关联任务的条目不命中）；
//! - `kinds`：空 / 全空白 = 全部；未知 kind 忽略（返回空 items，不报错）；
//! - `counts`：`from`/`to`/`taskId` 过滤后、`kinds` 过滤前统计；固定六项顺序、含 0；
//! - `total`：全部过滤条件生效后的命中总数；`items` 最多返回 [`ITEM_LIMIT`] 条。

use crate::error::{AppError, Result};
use crate::models::{ChatScope, TimelineCount, TimelineItem, TimelineResult};
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};

/// counts 与 kind 的固定顺序（前端类型页签按此顺序读取）。
pub const KINDS: [&str; 6] = ["version", "file", "activity", "chat", "result", "task"];
/// items 返回上限；total 仍为全部匹配数。
pub const ITEM_LIMIT: usize = 500;

struct TaskBrief {
    code: String,
    title: String,
}

/// 聚合前的中间条目（task 的 code/title 在最后统一补齐）。
struct RawItem {
    id: String,
    kind: &'static str,
    at: String,
    title: String,
    detail: Option<String>,
    task_id: Option<i64>,
    document_id: Option<i64>,
    file_id: Option<i64>,
    version_id: Option<i64>,
    version_label: Option<String>,
}

/// 去首尾空白；空串视为 None。
fn opt_trim(v: Option<&str>) -> Option<String> {
    v.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 规范化为 `YYYY-MM-DD HH:MM:SS`（兼容日期、`T` 分隔、带毫秒等常见写法）。
fn normalize_at(raw: &str) -> String {
    let s = raw.trim().replace('T', " ");
    let s = s.trim();
    if s.is_empty() {
        return String::new();
    }
    let date = s.get(0..10).unwrap_or("");
    let is_date = date.len() == 10
        && date.as_bytes()[4] == b'-'
        && date.as_bytes()[7] == b'-'
        && date
            .as_bytes()
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit());
    if !is_date {
        return s.chars().take(19).collect();
    }
    let rest = s.get(10..).unwrap_or("").trim_start();
    let time: String = rest.chars().take(8).collect();
    let time = match time.len() {
        0 => "00:00:00".to_string(),
        5 => format!("{time}:00"),
        _ => time,
    };
    format!("{date} {time}")
}

pub fn local_timestamp(raw: &str) -> String {
    if raw.trim().len() > 10 {
        let at = chrono::DateTime::parse_from_rfc3339(&raw.trim().replacen(' ', "T", 1))
            .map(|at| at.to_utc())
            .ok()
            .or_else(|| {
                chrono::NaiveDateTime::parse_from_str(&normalize_at(raw), "%Y-%m-%d %H:%M:%S")
                    .ok()
                    .map(|at| at.and_utc())
            });
        if let Some(at) = at {
            return at.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S").to_string();
        }
    }
    normalize_at(raw)
}

struct TimelineWindow<'a> {
    from: Option<&'a str>,
    to: Option<&'a str>,
    task_id: Option<i64>,
    local: bool,
}

impl<'range> TimelineWindow<'range> {
    fn display_time(&self, raw: &str, wall_time: bool) -> String {
        if self.local && !wall_time {
            local_timestamp(raw)
        } else {
            normalize_at(raw)
        }
    }

    fn day_sql(&self, time: &str) -> String {
        if self.local {
            format!("CASE WHEN length(trim({time})) = 10 THEN trim({time})
                         ELSE COALESCE(date({time}, 'localtime'), substr(trim({time}), 1, 10)) END")
        } else {
            format!("substr(trim({time}), 1, 10)")
        }
    }

    fn prepare<'a>(
        &self, conn: &'a Connection, sql: &str, day: &str, task: &str,
    ) -> Result<rusqlite::Statement<'a>> {
        Ok(conn.prepare(&format!(
            "{sql} AND (?1 IS NULL OR ({day}) >= ?1) AND (?2 IS NULL OR ({day}) <= ?2)
             AND (?3 IS NULL OR ({task}) = ?3)"
        ))?)
    }

    fn params(&self) -> (Option<&'range str>, Option<&'range str>, Option<i64>) {
        (self.from, self.to, self.task_id)
    }
}

/// 折叠空白并截断为至多 `max_chars` 个字符（超长时以 … 结尾，总长仍 ≤ max_chars）。
fn excerpt(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let mut out: String = collapsed
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    out.push('…');
    out
}

fn is_ymd(s: &str) -> bool {
    if s.len() != 10 {
        return false;
    }
    let b = s.as_bytes();
    b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

/// 校验并清洗 from/to：空白视为未传；非法格式报 InvalidArg；from > to 报 Validation。
fn validate_range(from: Option<&str>, to: Option<&str>) -> Result<(Option<String>, Option<String>)> {
    let clean = |v: Option<&str>| -> Option<String> {
        v.map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let from = clean(from);
    let to = clean(to);
    for (v, label) in [(&from, "起始日期"), (&to, "结束日期")] {
        if let Some(v) = v {
            let ok = is_ymd(v) && chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d").is_ok();
            if !ok {
                return Err(AppError::InvalidArg(format!("{label}须为 YYYY-MM-DD")));
            }
        }
    }
    if let (Some(f), Some(t)) = (&from, &to) {
        if f > t {
            return Err(AppError::Validation("起始日期不能晚于结束日期".into()));
        }
    }
    Ok((from, to))
}

fn load_tasks(conn: &Connection) -> Result<HashMap<i64, TaskBrief>> {
    let mut stmt = conn.prepare("SELECT id, code, title FROM task")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            TaskBrief {
                code: r.get(1)?,
                title: r.get(2)?,
            },
        ))
    })?;
    let mut map = HashMap::new();
    for row in rows {
        let (id, task) = row?;
        map.insert(id, task);
    }
    Ok(map)
}

/// version：排除 trigger='before-restore' 的自动快照噪声。
/// title = `版本 {label 或 v{id}}：{note 或 biz_kind}`；detail = 文档标题。
fn version_items(conn: &Connection, window: &TimelineWindow<'_>) -> Result<Vec<RawItem>> {
    let day = window.day_sql("v.created_at");
    let mut stmt = window.prepare(
        conn,
        "SELECT v.id, v.created_at, v.label, v.note, v.biz_kind, v.document_id, v.file_id, \
                d.title, d.task_id \
         FROM version v JOIN document d ON d.id = v.document_id \
         WHERE COALESCE(v.trigger, '') <> 'before-restore'",
        &day,
        "d.task_id",
    )?;
    let rows = stmt.query_map(window.params(), |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, i64>(5)?,
            r.get::<_, Option<i64>>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, Option<i64>>(8)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, created_at, label, note, biz_kind, document_id, file_id, doc_title, task_id) = row?;
        let label_clean = opt_trim(label.as_deref());
        let label_text = label_clean.clone().unwrap_or_else(|| format!("v{id}"));
        // 修改说明优先取 note；无 note 的业务版本用 biz_kind（初稿/修订稿/定稿…）兜底。
        let desc = opt_trim(note.as_deref()).or_else(|| opt_trim(biz_kind.as_deref()));
        let title = match desc {
            Some(d) => format!("版本 {label_text}：{d}"),
            None => format!("版本 {label_text}"),
        };
        out.push(RawItem {
            id: format!("version:{id}"),
            kind: "version",
            at: window.display_time(&created_at, false),
            title,
            detail: opt_trim(Some(&doc_title)),
            task_id,
            document_id: Some(document_id),
            file_id,
            version_id: Some(id),
            version_label: label_clean,
        });
    }
    Ok(out)
}

/// file：physical_file.created_at 记「新增文件」；title = `新增文件：{name}`；detail = relative_path。
fn file_items(conn: &Connection, window: &TimelineWindow<'_>) -> Result<Vec<RawItem>> {
    let day = window.day_sql("pf.created_at");
    let mut stmt = window.prepare(
        conn,
        "SELECT pf.id, pf.created_at, pf.relative_path, pf.document_id, w.task_id \
         FROM physical_file pf LEFT JOIN workspace w ON w.id = pf.workspace_id WHERE 1=1",
        &day,
        "w.task_id",
    )?;
    let rows = stmt.query_map(window.params(), |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<i64>>(3)?,
            r.get::<_, Option<i64>>(4)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, created_at, relative_path, document_id, task_id) = row?;
        let rel = relative_path.trim();
        let name = rel
            .rsplit(['/', '\\'])
            .find(|s| !s.is_empty())
            .unwrap_or(rel);
        out.push(RawItem {
            id: format!("file:{id}"),
            kind: "file",
            at: window.display_time(&created_at, false),
            title: format!("新增文件：{name}"),
            detail: opt_trim(Some(rel)),
            task_id,
            document_id,
            file_id: Some(id),
            version_id: None,
            version_label: None,
        });
    }
    Ok(out)
}

/// activity：title = action；detail = summary（summary 缺失时回退 content，避免手动记录丢失正文）。
fn activity_items(conn: &Connection, window: &TimelineWindow<'_>) -> Result<Vec<RawItem>> {
    let day = window.day_sql("occurred_at");
    let mut stmt = window.prepare(
        conn,
        "SELECT id, task_id, action, summary, content, occurred_at FROM activity WHERE 1=1",
        &day,
        "task_id",
    )?;
    let rows = stmt.query_map(window.params(), |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, Option<i64>>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, String>(5)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, task_id, action, summary, content, occurred_at) = row?;
        let title = opt_trim(Some(&action)).unwrap_or_else(|| "办理记录".to_string());
        let detail = opt_trim(summary.as_deref()).or_else(|| opt_trim(content.as_deref()));
        out.push(RawItem {
            id: format!("activity:{id}"),
            kind: "activity",
            at: window.display_time(&occurred_at, false),
            title,
            detail,
            task_id,
            document_id: None,
            file_id: None,
            version_id: None,
            version_label: None,
        });
    }
    Ok(out)
}

/// chat：每个有消息的 ai_session 一条（空会话不产生事件）。
/// title = `AI 对话：{会话标题 或 首条用户消息摘要}`；detail = 首条 user 消息摘要（≤100 字）；
/// at = 最后一条消息时间（无则 session.created_at）。
/// 任务关联：单任务 scope 优先；否则取引用中最常见的 task_id；再否则 scope 的首个有效任务。
fn chat_items(conn: &Connection, tasks: &HashMap<i64, TaskBrief>, window: &TimelineWindow<'_>) -> Result<Vec<RawItem>> {
    let day = window.day_sql(
        "COALESCE((SELECT MAX(m.created_at) FROM ai_message m WHERE m.session_id = s.id), s.created_at)"
    );
    let mut stmt = conn.prepare(&format!(
        "SELECT s.id, s.title, s.scope_json, s.created_at, \
                (SELECT m.content FROM ai_message m WHERE m.session_id = s.id AND m.role = 'user' \
                  ORDER BY m.created_at ASC, m.id ASC LIMIT 1), \
                (SELECT MAX(m.created_at) FROM ai_message m WHERE m.session_id = s.id), \
                (SELECT a.task_id FROM ai_citation a JOIN ai_message m ON m.id = a.message_id \
                  WHERE m.session_id = s.id AND a.task_id IS NOT NULL \
                  GROUP BY a.task_id ORDER BY COUNT(*) DESC, a.task_id ASC LIMIT 1) \
         FROM ai_session s \
         WHERE EXISTS (SELECT 1 FROM ai_message m WHERE m.session_id = s.id)
           AND (?1 IS NULL OR ({day}) >= ?1) AND (?2 IS NULL OR ({day}) <= ?2)"
    ))?;
    let rows = stmt.query_map((window.from, window.to), |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<i64>>(6)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, title, scope_json, created_at, first_user, last_at, cited_task) = row?;
        let scope = scope_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<ChatScope>(s).ok());
        let scope_tasks: Vec<i64> = scope
            .as_ref()
            .and_then(|s| s.task_ids.clone())
            .unwrap_or_default();
        let scope_single = if scope_tasks.len() == 1 {
            Some(scope_tasks[0])
        } else {
            None
        };
        let task_id = scope_single
            .filter(|id| tasks.contains_key(id))
            .or_else(|| cited_task.filter(|id| tasks.contains_key(id)))
            .or_else(|| {
                scope_tasks
                    .iter()
                    .copied()
                    .find(|id| tasks.contains_key(id))
            });

        let user_excerpt = first_user
            .as_deref()
            .map(|s| excerpt(s, 100))
            .filter(|s| !s.is_empty());
        let session_title = title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "新会话");
        let name = session_title
            .map(str::to_string)
            .or_else(|| user_excerpt.clone())
            .unwrap_or_else(|| "未命名会话".to_string());
        let at = last_at
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| created_at.clone());

        out.push(RawItem {
            id: format!("chat:{id}"),
            kind: "chat",
            at: window.display_time(&at, false),
            title: format!("AI 对话：{name}"),
            detail: user_excerpt,
            task_id,
            document_id: None,
            file_id: None,
            version_id: None,
            version_label: None,
        });
    }
    Ok(out)
}

/// result：title = `成果归档：{name}`；detail = result_type（+ 用途）；at = formed_at 或 created_at。
fn result_items(conn: &Connection, window: &TimelineWindow<'_>) -> Result<Vec<RawItem>> {
    let day = format!("COALESCE(substr(NULLIF(trim(r.formed_at), ''), 1, 10), {})", window.day_sql("r.created_at"));
    let mut stmt = window.prepare(
        conn,
        "SELECT r.id, r.task_id, r.version_id, r.name, r.result_type, r.purpose, r.formed_at, \
                r.created_at, v.document_id, v.file_id, v.label \
         FROM result r LEFT JOIN version v ON v.id = r.version_id WHERE 1=1",
        &day,
        "r.task_id",
    )?;
    let rows = stmt.query_map(window.params(), |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, Option<i64>>(8)?,
            r.get::<_, Option<i64>>(9)?,
            r.get::<_, Option<String>>(10)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (
            id,
            task_id,
            version_id,
            name,
            result_type,
            purpose,
            formed_at,
            created_at,
            document_id,
            file_id,
            label,
        ) = row?;
        let name = opt_trim(Some(&name)).unwrap_or_else(|| "未命名成果".to_string());
        let formed_at = opt_trim(formed_at.as_deref());
        let at = formed_at.as_deref().unwrap_or(&created_at);
        let mut parts: Vec<String> = Vec::new();
        if let Some(rt) = opt_trim(result_type.as_deref()) {
            parts.push(rt);
        }
        if let Some(p) = opt_trim(purpose.as_deref()) {
            parts.push(format!("用途：{p}"));
        }
        let detail = if parts.is_empty() {
            None
        } else {
            Some(parts.join(" · "))
        };
        out.push(RawItem {
            id: format!("result:{id}"),
            kind: "result",
            at: window.display_time(at, formed_at.is_some()),
            title: format!("成果归档：{name}"),
            detail,
            task_id: Some(task_id),
            document_id,
            file_id,
            version_id: Some(version_id),
            version_label: opt_trim(label.as_deref()),
        });
    }
    Ok(out)
}

/// task：task.created_at 记「创建任务」；已有创建类 activity 的任务不重复生成。
fn task_items(conn: &Connection, window: &TimelineWindow<'_>) -> Result<Vec<RawItem>> {
    let day = window.day_sql("t.created_at");
    let mut stmt = window.prepare(
        conn,
        "SELECT t.id, t.created_at, t.title FROM task t \
         WHERE NOT EXISTS (SELECT 1 FROM activity a WHERE a.task_id = t.id \
             AND (a.action = '创建' OR a.action LIKE '%创建任务%'))",
        &day,
        "t.id",
    )?;
    let rows = stmt.query_map(window.params(), |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, created_at, title) = row?;
        out.push(RawItem {
            id: format!("task:{id}"),
            kind: "task",
            at: window.display_time(&created_at, false),
            title: "创建任务".to_string(),
            detail: opt_trim(Some(&title)),
            task_id: Some(id),
            document_id: None,
            file_id: None,
            version_id: None,
            version_label: None,
        });
    }
    Ok(out)
}

/// 工作时间轴固定契约入口。
///
/// - `from` / `to`：YYYY-MM-DD，含当日；空白视为未传。
/// - `task_id`：仅保留关联该任务的条目。
/// - `kinds`：None / 空 / 全空白 = 全部；未知 kind 忽略。
///
/// 返回 `{ items, total, counts }`：counts 在 from/to/taskId 过滤后、kinds 过滤前统计
/// （固定六项、含 0）；total 为 kinds 过滤后的全部命中数；items 按 at desc、id desc，
/// 最多 500 条。
pub fn get_work_timeline(
    conn: &Connection,
    from: Option<&str>,
    to: Option<&str>,
    task_id: Option<i64>,
    kinds: Option<&[String]>,
) -> Result<TimelineResult> {
    timeline(conn, from, to, task_id, kinds, false)
}

pub fn get_local_work_timeline(
    conn: &Connection,
    from: Option<&str>,
    to: Option<&str>,
    task_id: Option<i64>,
    kinds: Option<&[String]>,
) -> Result<TimelineResult> {
    timeline(conn, from, to, task_id, kinds, true)
}

fn timeline(
    conn: &Connection,
    from: Option<&str>,
    to: Option<&str>,
    task_id: Option<i64>,
    kinds: Option<&[String]>,
    local: bool,
) -> Result<TimelineResult> {
    let (from, to) = validate_range(from, to)?;
    let tasks = load_tasks(conn)?;
    let window = TimelineWindow { from: from.as_deref(), to: to.as_deref(), task_id, local };

    let mut raw: Vec<RawItem> = Vec::new();
    raw.extend(version_items(conn, &window)?);
    raw.extend(file_items(conn, &window)?);
    raw.extend(activity_items(conn, &window)?);
    raw.extend(chat_items(conn, &tasks, &window)?);
    raw.extend(result_items(conn, &window)?);
    raw.extend(task_items(conn, &window)?);

    // from/to/taskId 过滤：counts 的统计口径（kinds 过滤前）。
    let scoped: Vec<RawItem> = raw
        .into_iter()
        .filter(|it| {
            let day = it.at.get(0..10).unwrap_or("");
            if let Some(f) = from.as_deref() {
                if day < f {
                    return false;
                }
            }
            if let Some(t) = to.as_deref() {
                if day > t {
                    return false;
                }
            }
            if let Some(tid) = task_id {
                if it.task_id != Some(tid) {
                    return false;
                }
            }
            true
        })
        .collect();

    // counts：固定六项顺序、含 0，不受本次 kinds 筛选影响。
    let counts: Vec<TimelineCount> = KINDS
        .iter()
        .map(|k| TimelineCount {
            kind: (*k).to_string(),
            count: scoped.iter().filter(|it| it.kind == *k).count() as i64,
        })
        .collect();

    // kinds：空 / 全空白 = 全部；其他按小写精确匹配。
    let wanted: HashSet<String> = kinds
        .unwrap_or(&[])
        .iter()
        .map(|k| k.trim().to_ascii_lowercase())
        .filter(|k| !k.is_empty())
        .collect();

    let mut filtered: Vec<RawItem> = scoped
        .into_iter()
        .filter(|it| wanted.is_empty() || wanted.contains(it.kind))
        .collect();

    let total = filtered.len() as i64;
    filtered.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.id.cmp(&a.id)));

    let items: Vec<TimelineItem> = filtered
        .into_iter()
        .take(ITEM_LIMIT)
        .map(|it| {
            let task_id = it.task_id.filter(|id| tasks.contains_key(id));
            let task = task_id.and_then(|id| tasks.get(&id));
            TimelineItem {
                id: it.id,
                kind: it.kind.to_string(),
                at: it.at,
                title: it.title,
                detail: it.detail,
                task_id,
                task_code: task.map(|t| t.code.clone()),
                task_title: task.map(|t| t.title.clone()),
                document_id: it.document_id,
                file_id: it.file_id,
                version_id: it.version_id,
                version_label: it.version_label,
            }
        })
        .collect();

    Ok(TimelineResult {
        items,
        total,
        counts,
    })
}
