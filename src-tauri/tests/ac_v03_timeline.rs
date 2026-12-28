//! v0.4 工作时间轴后端验收（task-47）：
//! 聚合 version（排除 before-restore 噪声）、physical_file、activity、ai_session/ai_message、
//! result 与 task（无创建类 activity 时兜底），验证：
//! ① 固定契约 DTO（camelCase、可空字段为 null）与 { items, total, counts } 形状；
//! ② 按 at desc、id desc 排序；task 关联 code/title；创建类 activity 不重复生成 task 项；
//! ③ from/to（含当日）、taskId、kinds 过滤；counts 在 from/to/taskId 后、kinds 前统计；
//! ④ total 为过滤后全部命中数，items 最多 500 条；空结果与非法日期区间。

use xingji_lib::db;
use xingji_lib::error::AppError;
use xingji_lib::models::{TimelineItem, TimelineResult};
use xingji_lib::services::timeline::{self, ITEM_LIMIT, KINDS};
use xingji_lib::Connection;

/// 超过 100 字且带换行/多余空白的首条用户消息（验证摘要折叠 + 截断）。
const LONG_USER: &str = "请围绕课题申报书的立项依据、研究内容、技术路线和预期成果四个部分，\n\n  给出一份逐段修改建议，并指出每一段中最需要补充的证据与引用；同时保留原有的论证顺序和章节编号，不要改变申报书的整体结构与术语表述，最后用表格汇总每一条修改建议对应的章节、问题、修改方向与优先级，方便我逐项核对和落实。";

fn setup() -> Connection {
    db::open_in_memory().unwrap()
}

/// 固定种子数据（全部使用固定时间字符串；不依赖真实时钟）。
///
/// 事件全集（按 at desc、id desc 的期望顺序见 `aggregates_all_sources_and_orders_by_at_then_id`）：
/// - task 1「毕业论文」有 activity「创建」→ 不生成 task:1；task 2「课题申报」无创建类 activity → task:2。
/// - version 3 的 trigger='before-restore' → 必须被排除；version 5 的文档无任务 → task 字段全空。
/// - chat 4 没有消息 → 不产生时间线事件。
fn seed_full() -> Connection {
    let conn = setup();
    conn.execute_batch(
        r#"
        INSERT INTO task(id, code, title, created_at, updated_at) VALUES
          (1, 'T-001', '毕业论文', '2026-01-01 09:00:00', '2026-01-12 10:00:00');
        INSERT INTO task(id, code, title, created_at, updated_at) VALUES
          (2, 'T-002', '课题申报', '2026-01-05 08:00:00', '2026-01-12 10:00:00');

        INSERT INTO workspace(id, task_id, root_path, mode, status, created_at) VALUES
          (1, 1, '/tmp/xj-t1', 'primary', 'active', '2026-01-01 09:00:00');
        INSERT INTO workspace(id, task_id, root_path, mode, status, created_at) VALUES
          (2, 2, '/tmp/xj-t2', 'primary', 'active', '2026-01-05 08:00:00');

        INSERT INTO document(id, task_id, title, created_at) VALUES (1, 1, '论文正文', '2026-01-02 10:00:00');
        INSERT INTO document(id, task_id, title, created_at) VALUES (2, 2, '申报书', '2026-01-06 10:00:00');
        INSERT INTO document(id, task_id, title, created_at) VALUES (3, NULL, '随手笔记', '2026-01-08 09:00:00');

        INSERT INTO physical_file(id, document_id, workspace_id, relative_path, state, created_at) VALUES
          (1, 1, 1, '02-参考资料/文献综述.docx', 'active', '2026-01-03 11:00:00');
        INSERT INTO physical_file(id, document_id, workspace_id, relative_path, state, created_at) VALUES
          (2, NULL, 2, '申报提纲.md', 'active', '2026-01-07 09:30:00');

        INSERT INTO snapshot_blob(hash, size, storage_path, created_at) VALUES
          ('h1', 10, 'snapshots/h1', '2026-01-04 10:00:00');
        INSERT INTO snapshot_blob(hash, size, storage_path, created_at) VALUES
          ('h2', 10, 'snapshots/h2', '2026-01-04 12:00:00');
        INSERT INTO snapshot_blob(hash, size, storage_path, created_at) VALUES
          ('h3', 10, 'snapshots/h3', '2026-01-04 12:30:00');
        INSERT INTO snapshot_blob(hash, size, storage_path, created_at) VALUES
          ('h4', 10, 'snapshots/h4', '2026-01-08 16:00:00');
        INSERT INTO snapshot_blob(hash, size, storage_path, created_at) VALUES
          ('h5', 10, 'snapshots/h5', '2026-01-09 08:00:00');

        -- 业务版本（note 即修改说明；trigger 列在业务版本存 bizKind）
        INSERT INTO version(id, document_id, file_id, blob_hash, label, kind, note, trigger, created_at, protected, biz_kind) VALUES
          (1, 1, 1, 'h1', 'V1.0', 'business', '完成初稿', '定稿', '2026-01-04 10:00:00', 1, '定稿');
        INSERT INTO version(id, document_id, file_id, blob_hash, label, kind, trigger, created_at) VALUES
          (2, 1, 1, 'h2', '2026-01-04_v1', 'snapshot', 'scan', '2026-01-04 12:00:00');
        -- 恢复前自动快照：时间线噪声，必须排除
        INSERT INTO version(id, document_id, file_id, blob_hash, label, kind, trigger, created_at) VALUES
          (3, 1, 1, 'h3', '2026-01-04_v2', 'snapshot', 'before-restore', '2026-01-04 12:30:00');
        INSERT INTO version(id, document_id, file_id, blob_hash, label, kind, note, trigger, created_at, protected, biz_kind) VALUES
          (4, 2, 2, 'h4', 'V2.0', 'business', '修订稿完成', '修订稿', '2026-01-08 16:00:00', 1, '修订稿');
        INSERT INTO version(id, document_id, file_id, blob_hash, label, kind, trigger, created_at) VALUES
          (5, 3, NULL, 'h5', NULL, 'snapshot', 'scan', '2026-01-09 08:00:00');

        INSERT INTO result(id, task_id, version_id, name, result_type, formed_at, purpose, created_at) VALUES
          (1, 1, 1, '毕业论文终稿', '论文', '2026-01-11 10:00:00', '提交学院', '2026-01-11 09:00:00');
        -- formed_at 为空 → at 回退 created_at
        INSERT INTO result(id, task_id, version_id, name, result_type, formed_at, purpose, created_at) VALUES
          (2, 2, 4, '申报书定稿', '申报材料', NULL, NULL, '2026-01-12 11:00:00');

        INSERT INTO activity(id, task_id, actor, kind, action, summary, content, occurred_at) VALUES
          (1, 1, 'system', 'event', '创建', '毕业论文', NULL, '2026-01-01 09:00:00');
        INSERT INTO activity(id, task_id, actor, kind, action, summary, content, occurred_at) VALUES
          (2, 1, 'user', 'work', '手动记录', '整理文献笔记', '阅读并归纳了 12 篇核心文献。', '2026-01-05 14:00:00');
        -- summary 为空 → detail 回退 content
        INSERT INTO activity(id, task_id, actor, kind, action, summary, content, occurred_at) VALUES
          (3, 2, 'user', 'note', '手动记录', NULL, '与导师讨论选题方向。', '2026-01-06 15:00:00');
        INSERT INTO activity(id, task_id, actor, kind, action, summary, content, occurred_at) VALUES
          (4, NULL, 'system', 'event', '系统维护', '清理索引缓存', NULL, '2026-01-10 07:00:00');
        -- 同 at 的两条，验证同 at 时 id desc（activity:6 在 activity:5 前）
        INSERT INTO activity(id, task_id, actor, kind, action, summary, content, occurred_at) VALUES
          (5, 2, 'system', 'event', '状态变更', '状态：进行中 → 已完成', NULL, '2026-01-12 10:00:00');
        INSERT INTO activity(id, task_id, actor, kind, action, summary, content, occurred_at) VALUES
          (6, 2, 'user', 'note', '备注', '补充材料已上传', NULL, '2026-01-12 10:00:00');

        INSERT INTO ai_session(id, title, scope_json, created_at, updated_at) VALUES
          (1, '文献综述讨论', NULL, '2026-01-05 09:00:00', '2026-01-05 09:10:00');
        INSERT INTO ai_session(id, title, scope_json, created_at, updated_at) VALUES
          (2, '新会话', '{"kind":"task","taskIds":[2]}', '2026-01-06 11:00:00', '2026-01-06 11:02:00');
        INSERT INTO ai_session(id, title, scope_json, created_at, updated_at) VALUES
          (3, NULL, '{"kind":"all"}', '2026-01-07 12:00:00', '2026-01-07 12:00:00');
        INSERT INTO ai_session(id, title, scope_json, created_at, updated_at) VALUES
          (4, '空会话', NULL, '2026-01-08 12:00:00', '2026-01-08 12:00:00');

        INSERT INTO ai_message(id, session_id, role, content, created_at) VALUES
          (1, 1, 'user', '帮我梳理文献综述的章节结构，并列出三篇核心文献。', '2026-01-05 09:00:00');
        INSERT INTO ai_message(id, session_id, role, content, created_at) VALUES
          (2, 1, 'assistant', '好的，建议按主题—方法—争议三部分展开。', '2026-01-05 09:05:00');
        INSERT INTO ai_message(id, session_id, role, content, created_at) VALUES
          (3, 1, 'user', '继续补充方法部分。', '2026-01-05 09:10:00');
        INSERT INTO ai_message(id, session_id, role, content, created_at) VALUES
          (5, 2, 'assistant', '已整理为大纲。', '2026-01-06 11:02:00');
        INSERT INTO ai_message(id, session_id, role, content, created_at) VALUES
          (6, 3, 'user', '关于开题报告的引用格式', '2026-01-07 12:00:00');

        INSERT INTO ai_citation(id, message_id, file_id, version_id, locator, task_id, label) VALUES
          (1, 6, 1, 1, 'p1', 1, '论文正文 V1.0');
        "#,
    )
    .unwrap();
    // chat 2 的首条用户消息（>100 字，含换行/多余空白）
    conn.execute(
        "INSERT INTO ai_message(id, session_id, role, content, created_at) VALUES (4, 2, 'user', ?1, '2026-01-06 11:00:00')",
        rusqlite::params![LONG_USER],
    )
    .unwrap();
    conn
}

fn fetch(
    conn: &Connection,
    from: Option<&str>,
    to: Option<&str>,
    task_id: Option<i64>,
    kinds: Option<&[&str]>,
) -> TimelineResult {
    let owned: Option<Vec<String>> = kinds.map(|ks| ks.iter().map(|k| k.to_string()).collect());
    timeline::get_work_timeline(conn, from, to, task_id, owned.as_deref()).unwrap()
}

fn ids(res: &TimelineResult) -> Vec<&str> {
    res.items.iter().map(|it| it.id.as_str()).collect()
}

fn counts(res: &TimelineResult) -> Vec<(&str, i64)> {
    res.counts.iter().map(|c| (c.kind.as_str(), c.count)).collect()
}

fn item<'a>(res: &'a TimelineResult, id: &str) -> &'a TimelineItem {
    res.items
        .iter()
        .find(|it| it.id == id)
        .unwrap_or_else(|| panic!("时间线缺少条目 {id}（实际：{:?}）", ids(res)))
}

fn zero_counts() -> Vec<(&'static str, i64)> {
    KINDS.iter().map(|k| (*k, 0)).collect()
}

fn expected_excerpt(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let mut out: String = collapsed.chars().take(max_chars - 1).collect();
        out.push('…');
        out
    }
}

// ===== 1. 聚合、排序、契约形状 =====

#[test]
fn aggregates_all_sources_and_orders_by_at_then_id() {
    let conn = seed_full();
    let res = fetch(&conn, None, None, None, None);

    assert_eq!(res.total, 18, "全部事件 18 条（before-restore / 空会话 / 重复创建任务已剔除）");
    assert_eq!(res.items.len(), 18);
    assert_eq!(
        ids(&res),
        vec![
            "result:2",
            "activity:6",
            "activity:5",
            "result:1",
            "activity:4",
            "version:5",
            "version:4",
            "chat:3",
            "file:2",
            "activity:3",
            "chat:2",
            "activity:2",
            "chat:1",
            "task:2",
            "version:2",
            "version:1",
            "file:1",
            "activity:1",
        ]
    );
    assert_eq!(
        counts(&res),
        vec![
            ("version", 4),
            ("file", 2),
            ("activity", 6),
            ("chat", 3),
            ("result", 2),
            ("task", 1),
        ]
    );

    // at 为 YYYY-MM-DD HH:MM:SS；按 at desc、同 at 按 id desc
    for it in &res.items {
        assert_eq!(it.at.len(), 19, "at 不是 YYYY-MM-DD HH:MM:SS：{}", it.at);
        assert_eq!(it.at.as_bytes()[10], b' ');
    }
    for w in res.items.windows(2) {
        assert!(w[0].at >= w[1].at, "未按 at desc：{} < {}", w[0].at, w[1].at);
        if w[0].at == w[1].at {
            assert!(w[0].id >= w[1].id, "同 at 未按 id desc：{} < {}", w[0].id, w[1].id);
        }
    }

    // 创建类 activity 已覆盖的任务不重复生成 task 项；before-restore 快照不出现
    assert!(res.items.iter().all(|it| it.id != "task:1"), "task 1 已有 activity「创建」");
    assert!(res.items.iter().all(|it| it.id != "version:3"), "before-restore 必须排除");
    assert!(res.items.iter().any(|it| it.id == "task:2"));
    // 空会话不产生 chat 项
    assert!(res.items.iter().all(|it| it.id != "chat:4"));

    // 序列化契约：camelCase 字段齐全、null 不省略
    let json = serde_json::to_value(&res).unwrap();
    assert_eq!(json["total"], 18);
    assert_eq!(json["counts"].as_array().unwrap().len(), 6);
    assert_eq!(json["counts"][0]["kind"], "version");
    assert_eq!(json["counts"][0]["count"], 4);
    assert_eq!(json["counts"][5]["kind"], "task");
    let rows = json["items"].as_array().unwrap();
    let row = rows.iter().find(|r| r["id"] == "version:1").unwrap();
    for key in [
        "id",
        "kind",
        "at",
        "title",
        "detail",
        "taskId",
        "taskCode",
        "taskTitle",
        "documentId",
        "fileId",
        "versionId",
        "versionLabel",
    ] {
        assert!(row.get(key).is_some(), "缺少契约字段 {key}");
    }
    assert!(row.get("task_id").is_none(), "字段必须为 camelCase");
    let chat1 = rows.iter().find(|r| r["id"] == "chat:1").unwrap();
    assert!(chat1["taskId"].is_null());
    assert!(chat1["taskCode"].is_null());
    assert!(chat1["documentId"].is_null());
    assert!(chat1["versionLabel"].is_null());
    assert!(chat1["detail"].is_string());
}

// ===== 2. 各来源字段与 task 关联 =====

#[test]
fn maps_source_fields_and_task_links() {
    let conn = seed_full();
    let res = fetch(&conn, None, None, None, None);

    // version：标题含版本号 + 修改说明；detail 为文档标题；带文档/文件/版本字段
    let v1 = item(&res, "version:1");
    assert_eq!(v1.kind, "version");
    assert_eq!(v1.at, "2026-01-04 10:00:00");
    assert_eq!(v1.title, "版本 V1.0：完成初稿");
    assert_eq!(v1.detail.as_deref(), Some("论文正文"));
    assert_eq!(
        (v1.task_id, v1.task_code.as_deref(), v1.task_title.as_deref()),
        (Some(1), Some("T-001"), Some("毕业论文"))
    );
    assert_eq!((v1.document_id, v1.file_id, v1.version_id), (Some(1), Some(1), Some(1)));
    assert_eq!(v1.version_label.as_deref(), Some("V1.0"));

    let v2 = item(&res, "version:2");
    assert_eq!(v2.title, "版本 2026-01-04_v1");
    assert_eq!(v2.detail.as_deref(), Some("论文正文"));
    assert_eq!(v2.version_label.as_deref(), Some("2026-01-04_v1"));

    let v4 = item(&res, "version:4");
    assert_eq!(v4.title, "版本 V2.0：修订稿完成");
    assert_eq!(v4.task_id, Some(2));
    assert_eq!(v4.task_code.as_deref(), Some("T-002"));
    assert_eq!(v4.detail.as_deref(), Some("申报书"));

    // document.task_id 为空 → 任务字段全 null；无 label → versionLabel null
    let v5 = item(&res, "version:5");
    assert_eq!(v5.title, "版本 v5");
    assert_eq!(v5.version_label, None);
    assert_eq!(v5.task_id, None);
    assert_eq!(v5.task_code, None);
    assert_eq!(v5.task_title, None);
    assert_eq!(v5.detail.as_deref(), Some("随手笔记"));

    // file：title=新增文件+文件名；detail=relative_path；任务经 workspace 关联
    let f1 = item(&res, "file:1");
    assert_eq!(f1.kind, "file");
    assert_eq!(f1.at, "2026-01-03 11:00:00");
    assert_eq!(f1.title, "新增文件：文献综述.docx");
    assert_eq!(f1.detail.as_deref(), Some("02-参考资料/文献综述.docx"));
    assert_eq!(
        (f1.task_id, f1.task_code.as_deref(), f1.task_title.as_deref()),
        (Some(1), Some("T-001"), Some("毕业论文"))
    );
    assert_eq!((f1.document_id, f1.file_id, f1.version_id), (Some(1), Some(1), None));
    assert_eq!(f1.version_label, None);

    let f2 = item(&res, "file:2");
    assert_eq!(f2.title, "新增文件：申报提纲.md");
    assert_eq!(f2.detail.as_deref(), Some("申报提纲.md"));
    assert_eq!(f2.task_id, Some(2));
    assert_eq!(f2.document_id, None);
    assert_eq!(f2.file_id, Some(2));

    // activity：title=action、detail=summary（缺失回退 content）；task 可空
    let a1 = item(&res, "activity:1");
    assert_eq!(a1.title, "创建");
    assert_eq!(a1.detail.as_deref(), Some("毕业论文"));
    assert_eq!(a1.task_id, Some(1));
    let a2 = item(&res, "activity:2");
    assert_eq!(a2.title, "手动记录");
    assert_eq!(a2.detail.as_deref(), Some("整理文献笔记"));
    let a3 = item(&res, "activity:3");
    assert_eq!(a3.title, "手动记录");
    assert_eq!(a3.detail.as_deref(), Some("与导师讨论选题方向。"));
    assert_eq!(a3.task_id, Some(2));
    let a4 = item(&res, "activity:4");
    assert_eq!(a4.title, "系统维护");
    assert_eq!(a4.detail.as_deref(), Some("清理索引缓存"));
    assert_eq!(a4.task_id, None);
    assert_eq!(a4.task_code, None);
    assert_eq!(a4.task_title, None);
    assert_eq!((a4.document_id, a4.file_id, a4.version_id), (None, None, None));
    assert_eq!(a4.version_label, None);

    // result：title=成果归档；detail=result_type(+用途)；at=formed_at 优先
    let r1 = item(&res, "result:1");
    assert_eq!(r1.kind, "result");
    assert_eq!(r1.at, "2026-01-11 10:00:00");
    assert_eq!(r1.title, "成果归档：毕业论文终稿");
    assert_eq!(r1.detail.as_deref(), Some("论文 · 用途：提交学院"));
    assert_eq!(r1.task_id, Some(1));
    assert_eq!((r1.document_id, r1.file_id, r1.version_id), (Some(1), Some(1), Some(1)));
    assert_eq!(r1.version_label.as_deref(), Some("V1.0"));

    let r2 = item(&res, "result:2");
    assert_eq!(r2.at, "2026-01-12 11:00:00", "formed_at 为空时回退 created_at");
    assert_eq!(r2.title, "成果归档：申报书定稿");
    assert_eq!(r2.detail.as_deref(), Some("申报材料"));
    assert_eq!(r2.task_id, Some(2));
    assert_eq!((r2.document_id, r2.file_id, r2.version_id), (Some(2), Some(2), Some(4)));
    assert_eq!(r2.version_label.as_deref(), Some("V2.0"));

    // task：无创建类 activity 的任务兜底「创建任务」；关联自身 code/title
    let t2 = item(&res, "task:2");
    assert_eq!(t2.kind, "task");
    assert_eq!(t2.at, "2026-01-05 08:00:00");
    assert_eq!(t2.title, "创建任务");
    assert_eq!(t2.detail.as_deref(), Some("课题申报"));
    assert_eq!(
        (t2.task_id, t2.task_code.as_deref(), t2.task_title.as_deref()),
        (Some(2), Some("T-002"), Some("课题申报"))
    );
    assert_eq!((t2.document_id, t2.file_id, t2.version_id), (None, None, None));
    assert_eq!(t2.version_label, None);
}

// ===== 3. chat：首条用户消息摘要 ≤100 字、最后消息时间、任务关联、空会话 =====

#[test]
fn chat_titles_excerpts_and_task_links() {
    let conn = seed_full();
    let res = fetch(&conn, None, None, None, Some(&["chat"]));
    assert_eq!(res.total, 3);
    assert_eq!(ids(&res), vec!["chat:3", "chat:2", "chat:1"]);

    // 有会话标题：title 用标题；detail 用首条 user 消息；at 用最后消息时间
    let c1 = item(&res, "chat:1");
    assert_eq!(c1.at, "2026-01-05 09:10:00");
    assert_eq!(c1.title, "AI 对话：文献综述讨论");
    assert_eq!(
        c1.detail.as_deref(),
        Some("帮我梳理文献综述的章节结构，并列出三篇核心文献。")
    );
    assert_eq!(c1.task_id, None);
    assert_eq!(c1.task_code, None);
    assert_eq!(c1.task_title, None);
    assert_eq!((c1.document_id, c1.file_id, c1.version_id), (None, None, None));
    assert_eq!(c1.version_label, None);

    // 默认标题「新会话」→ 用首条用户消息摘要（折叠空白、截断至 100 字）
    let c2 = item(&res, "chat:2");
    assert!(LONG_USER.chars().count() > 100, "测试数据须超过 100 字");
    let expected = expected_excerpt(LONG_USER, 100);
    assert_eq!(c2.detail.as_deref(), Some(expected.as_str()));
    assert_eq!(c2.detail.as_deref().unwrap().chars().count(), 100);
    assert!(c2.detail.as_deref().unwrap().ends_with('…'));
    assert_eq!(c2.title, format!("AI 对话：{expected}"));
    assert!(!c2.title.contains("新会话"));
    assert_eq!(c2.at, "2026-01-06 11:02:00", "at 取最后一条消息时间");
    assert_eq!(c2.task_id, Some(2), "单任务 scope 关联 task 2");
    assert_eq!(c2.task_code.as_deref(), Some("T-002"));
    assert_eq!(c2.task_title.as_deref(), Some("课题申报"));

    // 无会话标题 + 无 scope → 标题用首条用户消息；任务由引用（citation）推断
    let c3 = item(&res, "chat:3");
    assert_eq!(c3.title, "AI 对话：关于开题报告的引用格式");
    assert_eq!(c3.detail.as_deref(), Some("关于开题报告的引用格式"));
    assert_eq!(c3.at, "2026-01-07 12:00:00");
    assert_eq!(c3.task_id, Some(1));
    assert_eq!(c3.task_code.as_deref(), Some("T-001"));

    // 空会话（session 4）不生成事件
    assert!(res.items.iter().all(|it| it.id != "chat:4"));
}

// ===== 4. before-restore 排除 =====

#[test]
fn excludes_before_restore_snapshots() {
    let conn = seed_full();
    let total_versions: i64 = conn
        .query_row("SELECT COUNT(*) FROM version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(total_versions, 5, "库中确有 5 条版本（含 1 条 before-restore）");

    let versions = fetch(&conn, None, None, None, Some(&["version"]));
    assert_eq!(versions.total, 4);
    assert_eq!(
        ids(&versions),
        vec!["version:5", "version:4", "version:2", "version:1"]
    );
    assert!(!ids(&versions).contains(&"version:3"));
    assert_eq!(versions.counts[0].kind, "version");
    assert_eq!(versions.counts[0].count, 4);

    // 非 version 过滤下同样不出现
    let all = fetch(&conn, None, None, None, None);
    assert!(all.items.iter().all(|it| it.version_id != Some(3)));
    assert!(all.items.iter().all(|it| it.id != "version:3"));
}

// ===== 5. from / to（含当日）过滤 =====

#[test]
fn filters_by_from_to_inclusive_day() {
    let conn = seed_full();

    // 闭区间：01-06 00:00:00 ~ 01-08 23:59:59
    let range = fetch(&conn, Some("2026-01-06"), Some("2026-01-08"), None, None);
    assert_eq!(range.total, 5);
    assert_eq!(
        ids(&range),
        vec!["version:4", "chat:3", "file:2", "activity:3", "chat:2"]
    );
    assert_eq!(
        counts(&range),
        vec![
            ("version", 1),
            ("file", 1),
            ("activity", 1),
            ("chat", 2),
            ("result", 0),
            ("task", 0),
        ]
    );

    // to 含当日：01-12 23:59:59 的条目命中（含两条同 at 的 activity）
    let day = fetch(&conn, Some("2026-01-12"), Some("2026-01-12"), None, None);
    assert_eq!(day.total, 3);
    assert_eq!(ids(&day), vec!["result:2", "activity:6", "activity:5"]);
    assert_eq!(
        counts(&day),
        vec![
            ("version", 0),
            ("file", 0),
            ("activity", 2),
            ("chat", 0),
            ("result", 1),
            ("task", 0),
        ]
    );

    // from 含当日：只传 from 等价于 [from, +∞)
    assert_eq!(fetch(&conn, Some("2026-01-12"), None, None, None).total, 3);
    // to 含当日：只传 to 等价于 (-∞, to]
    let early = fetch(&conn, None, Some("2026-01-03"), None, None);
    assert_eq!(early.total, 2);
    assert_eq!(ids(&early), vec!["file:1", "activity:1"]);
    assert_eq!(
        counts(&early),
        vec![
            ("version", 0),
            ("file", 1),
            ("activity", 1),
            ("chat", 0),
            ("result", 0),
            ("task", 0),
        ]
    );

    // 空白 from/to 视为未传
    assert_eq!(fetch(&conn, Some("  "), Some(""), None, None).total, 18);

    // from/to 与 taskId 组合：chat:1 在日期内但无任务关联，须被 taskId=1 排除
    let combo = fetch(&conn, Some("2026-01-04"), Some("2026-01-06"), Some(1), None);
    assert_eq!(combo.total, 3);
    assert_eq!(ids(&combo), vec!["activity:2", "version:2", "version:1"]);
    assert_eq!(
        counts(&combo),
        vec![
            ("version", 2),
            ("file", 0),
            ("activity", 1),
            ("chat", 0),
            ("result", 0),
            ("task", 0),
        ]
    );
}

// ===== 6. taskId 过滤 =====

#[test]
fn filters_by_task_id_and_scopes_counts() {
    let conn = seed_full();

    // task 2：version 1 + file 1 + activity 3 + chat 1 + result 1 + task 1
    let t2 = fetch(&conn, None, None, Some(2), None);
    assert_eq!(t2.total, 8);
    assert_eq!(
        ids(&t2),
        vec![
            "result:2",
            "activity:6",
            "activity:5",
            "version:4",
            "file:2",
            "activity:3",
            "chat:2",
            "task:2",
        ]
    );
    assert_eq!(
        counts(&t2),
        vec![
            ("version", 1),
            ("file", 1),
            ("activity", 3),
            ("chat", 1),
            ("result", 1),
            ("task", 1),
        ]
    );

    // task 1：task 项被「创建」activity 取代 → task count = 0
    let t1 = fetch(&conn, None, None, Some(1), None);
    assert_eq!(t1.total, 7);
    assert_eq!(
        ids(&t1),
        vec![
            "result:1",
            "chat:3",
            "activity:2",
            "version:2",
            "version:1",
            "file:1",
            "activity:1",
        ]
    );
    assert_eq!(
        counts(&t1),
        vec![
            ("version", 2),
            ("file", 1),
            ("activity", 2),
            ("chat", 1),
            ("result", 1),
            ("task", 0),
        ]
    );

    // 无任务关联的条目（chat:1、activity:4、version:5 等）不会命中任何 taskId
    assert!(t1.items.iter().all(|it| it.task_id == Some(1)));
    assert!(t2.items.iter().all(|it| it.task_id == Some(2)));
}

// ===== 7. kinds：只过滤 items；counts 为 kinds 过滤前 =====

#[test]
fn kinds_filter_items_only_and_counts_stay_pre_kind() {
    let conn = seed_full();
    let full = fetch(&conn, None, None, None, None);
    let full_counts = counts(&full);

    let version_only = fetch(&conn, None, None, None, Some(&["version"]));
    assert_eq!(version_only.total, 4);
    assert_eq!(
        ids(&version_only),
        vec!["version:5", "version:4", "version:2", "version:1"]
    );
    assert_eq!(counts(&version_only), full_counts, "counts 不受 kinds 影响");

    let version_chat = fetch(&conn, None, None, None, Some(&["version", "chat"]));
    assert_eq!(version_chat.total, 7);
    assert_eq!(
        ids(&version_chat),
        vec![
            "version:5",
            "version:4",
            "chat:3",
            "chat:2",
            "chat:1",
            "version:2",
            "version:1",
        ]
    );
    assert_eq!(counts(&version_chat), full_counts);

    // None / [] / 全空白 = 全部；大小写与首尾空白宽松匹配
    assert_eq!(fetch(&conn, None, None, None, Some(&[])).total, 18);
    let spaced = fetch(&conn, None, None, None, Some(&[" Version ", "", "  "]));
    assert_eq!(ids(&spaced), ids(&version_only));

    // 未知 kind：items 为空、total 0，但 counts 仍为全部统计
    let unknown = fetch(&conn, None, None, None, Some(&["unknown"]));
    assert_eq!(unknown.total, 0);
    assert!(unknown.items.is_empty());
    assert_eq!(counts(&unknown), full_counts);

    // taskId + 日期先作用于 counts，kinds 只作用于 items
    let scoped_all = fetch(
        &conn,
        Some("2026-01-06"),
        Some("2026-01-08"),
        Some(2),
        None,
    );
    assert_eq!(scoped_all.total, 4);
    assert_eq!(
        counts(&scoped_all),
        vec![
            ("version", 1),
            ("file", 1),
            ("activity", 1),
            ("chat", 1),
            ("result", 0),
            ("task", 0),
        ]
    );
    let scoped_kinds = fetch(
        &conn,
        Some("2026-01-06"),
        Some("2026-01-08"),
        Some(2),
        Some(&["activity", "task"]),
    );
    assert_eq!(scoped_kinds.total, 1);
    assert_eq!(ids(&scoped_kinds), vec!["activity:3"]);
    assert_eq!(
        counts(&scoped_kinds),
        counts(&scoped_all),
        "counts 须在 kinds 过滤前统计"
    );
    assert_eq!(counts(&scoped_kinds)[5], ("task", 0), "task 项被 kinds 排除");
}

// ===== 8. 空结果 =====

#[test]
fn returns_empty_result_and_zero_counts_when_nothing_matches() {
    let conn = seed_full();

    // 日期区间外
    let far = fetch(&conn, Some("2030-01-01"), Some("2030-12-31"), None, None);
    assert_eq!(far.total, 0);
    assert!(far.items.is_empty());
    assert_eq!(far.counts.len(), 6);
    assert_eq!(counts(&far), zero_counts());

    // 不存在的任务
    let no_task = fetch(&conn, None, None, Some(999), None);
    assert_eq!(no_task.total, 0);
    assert!(no_task.items.is_empty());
    assert_eq!(counts(&no_task), zero_counts());

    // 无种子数据的空库
    let empty = setup();
    let res = fetch(&empty, None, None, None, None);
    assert_eq!(res.total, 0);
    assert!(res.items.is_empty());
    assert_eq!(counts(&res), zero_counts());
}

// ===== 9. 500 条上限：total 仍为全部匹配数 =====

#[test]
fn caps_items_at_500_while_total_reports_all_matches() {
    let conn = setup();
    conn.execute_batch("BEGIN").unwrap();
    for i in 0..505 {
        conn.execute(
            "INSERT INTO activity(task_id, action, summary, occurred_at) \
             VALUES (NULL, '批量记录', ?1, datetime('2026-03-01 00:00:00', ?2))",
            rusqlite::params![format!("记录 {i}"), format!("+{i} seconds")],
        )
        .unwrap();
    }
    conn.execute_batch("COMMIT").unwrap();

    let res = fetch(&conn, None, None, None, None);
    assert_eq!(res.total, 505, "total 为过滤后全部命中数，不受 items 上限影响");
    assert_eq!(res.items.len(), ITEM_LIMIT);
    assert_eq!(res.items.len(), 500);
    assert_eq!(
        counts(&res),
        vec![
            ("version", 0),
            ("file", 0),
            ("activity", 505),
            ("chat", 0),
            ("result", 0),
            ("task", 0),
        ]
    );
    // 每个 id 唯一；at desc 截断最新 500 条（activity:505 最新，activity:6 为第 500 条）
    let mut seen = std::collections::HashSet::new();
    assert!(res.items.iter().all(|it| seen.insert(it.id.as_str())));
    assert_eq!(res.items.first().unwrap().id, "activity:505");
    assert_eq!(res.items.last().unwrap().id, "activity:6");
    assert!(res.items.windows(2).all(|w| w[0].at >= w[1].at));
}

// ===== 10. 日期校验与日期归一 =====

#[test]
fn rejects_invalid_date_range() {
    let conn = seed_full();

    let bad_from =
        timeline::get_work_timeline(&conn, Some("2026/01/01"), None, None, None);
    assert!(
        matches!(bad_from, Err(AppError::InvalidArg(_))),
        "非法 from 应为 InvalidArg，实际：{bad_from:?}"
    );

    let bad_to = timeline::get_work_timeline(&conn, None, Some("2026-1-1"), None, None);
    assert!(
        matches!(bad_to, Err(AppError::InvalidArg(_))),
        "非法 to 应为 InvalidArg，实际：{bad_to:?}"
    );

    let bad_day = timeline::get_work_timeline(&conn, Some("2026-02-30"), None, None, None);
    assert!(
        matches!(bad_day, Err(AppError::InvalidArg(_))),
        "不存在的日历日期应为 InvalidArg，实际：{bad_day:?}"
    );

    let reversed =
        timeline::get_work_timeline(&conn, Some("2026-02-01"), Some("2026-01-01"), None, None);
    assert!(
        matches!(reversed, Err(AppError::Validation(_))),
        "from > to 应为 Validation，实际：{reversed:?}"
    );
}

#[test]
fn normalizes_date_only_timestamps_to_full_seconds() {
    let conn = setup();
    conn.execute_batch(
        "INSERT INTO task(id, code, title, created_at) VALUES (1, 'T-001', '日期归一', '2026-01-01');\
         INSERT INTO document(id, task_id, title, created_at) VALUES (1, 1, '文档', '2026-01-01');\
         INSERT INTO snapshot_blob(hash, size, storage_path) VALUES ('h1', 1, 's/h1');\
         INSERT INTO version(id, document_id, blob_hash, kind, trigger, created_at) \
           VALUES (1, 1, 'h1', 'snapshot', 'scan', '2026-01-02');\
         INSERT INTO result(id, task_id, version_id, name, result_type, formed_at, created_at) \
           VALUES (1, 1, 1, '成果', NULL, '2026-01-03', '2026-01-03 09:00:00');",
    )
    .unwrap();

    let res = fetch(&conn, None, None, None, None);
    assert_eq!(ids(&res), vec!["result:1", "version:1", "task:1"]);
    assert_eq!(item(&res, "result:1").at, "2026-01-03 00:00:00");
    assert_eq!(item(&res, "version:1").at, "2026-01-02 00:00:00");
    assert_eq!(item(&res, "task:1").at, "2026-01-01 00:00:00");
    // 仅日期的 formed_at 仍能按日期过滤
    let day = fetch(&conn, Some("2026-01-02"), Some("2026-01-02"), None, None);
    assert_eq!(ids(&day), vec!["version:1"]);
    // result_type / purpose 均空 → detail 为 null；无 label → versionLabel null
    let r1 = item(&res, "result:1");
    assert_eq!(r1.detail, None);
    assert_eq!(r1.title, "成果归档：成果");
    assert_eq!(r1.version_label, None);
    assert_eq!((r1.document_id, r1.file_id, r1.version_id), (Some(1), None, Some(1)));
    assert_eq!(item(&res, "version:1").title, "版本 v1");
}

#[test]
fn desktop_timeline_filters_by_local_display_date() {
    let conn = db::open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO task(id, code, title, created_at) VALUES (1, 'TZ-1', '跨日活动', '2026-01-01 00:00:00')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO activity(task_id, actor, kind, action, occurred_at)
         VALUES (1, 'human', 'work', '跨日', '2026-06-30 23:45:00')",
        [],
    ).unwrap();
    let expected = chrono::NaiveDate::from_ymd_opt(2026, 6, 30).unwrap()
        .and_hms_opt(23, 45, 0).unwrap().and_utc().with_timezone(&chrono::Local);
    let date = expected.format("%Y-%m-%d").to_string();
    let timeline = xingji_lib::services::timeline::get_local_work_timeline(
        &conn, Some(&date), Some(&date), Some(1), Some(&["activity".into()]),
    ).unwrap();
    assert_eq!(timeline.items.len(), 1);
    assert_eq!(timeline.items[0].at, expected.format("%Y-%m-%d %H:%M:%S").to_string());
}
