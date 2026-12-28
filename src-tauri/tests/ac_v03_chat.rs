//! V1.1 P0 回归（task-42）：
//! 1) 对话模型单一事实来源：默认路由 A / 本轮传 B → ChatJob 与载体凭据都用 B，无 mock 回落；
//! 2) 会话范围下传工具层：全局授权 ∩ 会话范围（tasks / topics / paths / all / 交集）；
//! 3) Office 正文读取：DOCX/XLSX/PPTX 经 read_file 返回正文；PDF 明确 note；图片二进制。
//! 不联网、不启真实载体：prepare_turn 产出模型+凭据，build_controlled_patches 校验载体配置同源。

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::Write;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{ChatScope, CreateTaskInput, Model, SaveModelInput};
use xingji_lib::services::{
    chat, config, credential, document, file, harness, model, permission, task, topic, tools,
    version, workspace,
};
use xingji_lib::Connection;

// ===== 公共装配 =====

fn setup() -> Connection {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    conn
}

fn save_model(
    conn: &Connection,
    name: &str,
    base_url: &str,
    model_key: &str,
    secret_ref: Option<&str>,
) -> Model {
    model::save_model(
        conn,
        SaveModelInput {
            name: name.into(),
            provider: "mock".into(),
            protocol: "openai".into(),
            base_url: base_url.into(),
            model_key: model_key.into(),
            secret_ref: secret_ref.map(|s| s.to_string()),
            ..Default::default()
        },
    )
    .unwrap()
}

fn bind_task(conn: &Connection, title: &str, topic_id: Option<i64>, dir: &std::path::Path) -> i64 {
    std::fs::create_dir_all(dir).unwrap();
    let t = task::create_task(
        conn,
        CreateTaskInput {
            title: title.into(),
            topic_id,
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task;
    workspace::bind_workspace(conn, t.id, &dir.to_string_lossy()).unwrap();
    t.id
}

// ===== 1. 模型选择：单一事实来源 =====

#[test]
fn v03_model_default_route_and_turn_override_are_single_source_of_truth() {
    let conn = setup();
    credential::enable_mock();
    credential::store("ref-a", "sk-a").unwrap();
    credential::store("ref-b", "sk-b").unwrap();
    let a = save_model(&conn, "A", "https://a.example.com/v1", "model-a", Some("ref-a"));
    let b = save_model(&conn, "B", "https://b.example.com/v1", "model-b", Some("ref-b"));
    model::set_model_route(&conn, "chat", a.id, None, None).unwrap();

    // 会话默认绑定 chat 场景路由 A
    let s = chat::create_session(&conn, Some("会话"), None, None).unwrap();
    assert_eq!(s.model_id, Some(a.id));

    // 本轮不传 modelId → 会话绑定/默认路由 A；凭据与载体 patch 全部来自 A
    let (job_a, flag_a, creds_a) = chat::prepare_turn(&conn, s.id, None, None).unwrap();
    assert_eq!(job_a.model.id, a.id);
    assert_eq!(job_a.model.provider, "mock");
    assert_eq!(job_a.model.base_url, "https://a.example.com/v1");
    assert_eq!(job_a.model.model_key, "model-a");
    assert_eq!(job_a.model.secret_ref.as_deref(), Some("ref-a"));
    assert_eq!(creds_a.model_id, a.id);
    assert_eq!(creds_a.provider, job_a.model.provider);
    assert_eq!(creds_a.base_url, job_a.model.base_url);
    assert_eq!(creds_a.model_key, job_a.model.model_key);
    assert_eq!(creds_a.api_key, "sk-a");
    let home_a = tempdir().unwrap();
    let patches_a = harness::build_controlled_patches(
        &home_a.path().to_string_lossy(),
        "/bin/true",
        "/tmp/xingji-test.db",
        &creds_a.provider,
        &creds_a.base_url,
        &creds_a.model_key,
        "XINGJI_LLM_API_KEY",
    )
    .unwrap();
    let a_patch = std::fs::read_to_string(&patches_a[0]).unwrap();
    assert!(a_patch.contains("baseURL: https://a.example.com/v1"), "{a_patch}");
    assert!(a_patch.contains("id: model-a"), "{a_patch}");
    assert!(!a_patch.contains("model-b"), "载体不得混入 B 的配置");
    assert!(!a_patch.contains("b.example.com"), "载体不得混入 B 的端点");
    let _ = flag_a;

    // 默认路由仍是 A，但本轮传 B → 整条链路（ChatJob + 凭据 + carrier patch）都用 B
    let (job_b, _flag_b, creds_b) = chat::prepare_turn(&conn, s.id, Some(b.id), None).unwrap();
    assert_eq!(job_b.model.id, b.id, "本轮指定的模型 B 必须生效");
    assert_eq!(job_b.model.provider, "mock");
    assert_eq!(job_b.model.base_url, "https://b.example.com/v1");
    assert_eq!(job_b.model.model_key, "model-b");
    assert_eq!(job_b.model.secret_ref.as_deref(), Some("ref-b"));
    assert_eq!(creds_b.model_id, b.id);
    assert_eq!(creds_b.provider, job_b.model.provider);
    assert_eq!(creds_b.base_url, job_b.model.base_url);
    assert_eq!(creds_b.model_key, job_b.model.model_key);
    assert_eq!(creds_b.api_key, "sk-b", "密钥来自 B 的 secretRef，不是 A");
    let home_b = tempdir().unwrap();
    let patches_b = harness::build_controlled_patches(
        &home_b.path().to_string_lossy(),
        "/bin/true",
        "/tmp/xingji-test.db",
        &creds_b.provider,
        &creds_b.base_url,
        &creds_b.model_key,
        "XINGJI_LLM_API_KEY",
    )
    .unwrap();
    let b_patch = std::fs::read_to_string(&patches_b[0]).unwrap();
    assert!(b_patch.contains("baseURL: https://b.example.com/v1"), "{b_patch}");
    assert!(b_patch.contains("id: model-b"), "{b_patch}");
    assert!(!b_patch.contains("model-a"), "载体不得残留 A 的配置");
    assert!(!b_patch.contains("a.example.com"), "载体不得残留 A 的端点");

    // 单轮覆盖不篡改会话绑定；本轮实际模型记录在 ChatJob.model
    let sessions = chat::list_sessions(&conn).unwrap();
    assert_eq!(sessions.iter().find(|x| x.id == s.id).unwrap().model_id, Some(a.id));
    // ChatJob 序列化不含 secretRef / 明文密钥
    let job_json = serde_json::to_string(&job_b).unwrap();
    assert!(!job_json.contains("ref-b"), "secretRef 不下发：{job_json}");
    assert!(!job_json.contains("sk-b"), "明文密钥绝不下发：{job_json}");
    assert!(job_json.contains("\"modelKey\":\"model-b\""), "前端可见本轮实际模型：{job_json}");

    // 会话绑定优先于场景默认路由：新建时显式绑定 B → 即使默认路由仍 A，本轮也用 B
    let s_b = chat::create_session(&conn, Some("绑定 B"), Some(b.id), None).unwrap();
    assert_eq!(s_b.model_id, Some(b.id));
    let (job_bound, _f, creds_bound) = chat::prepare_turn(&conn, s_b.id, None, None).unwrap();
    assert_eq!(job_bound.model.id, b.id);
    assert_eq!(job_bound.model.model_key, "model-b");
    assert_eq!(creds_bound.base_url, "https://b.example.com/v1");
    assert_eq!(creds_bound.api_key, "sk-b");

    // 历史会话未绑定模型（model_id=NULL）→ 用场景默认路由 A，并把本轮实际模型写回会话绑定
    conn.execute(
        "INSERT INTO ai_session(title, model_id, updated_at) VALUES ('旧会话', NULL, datetime('now'))",
        [],
    )
    .unwrap();
    let legacy_id = conn.last_insert_rowid();
    let (job_legacy, _f, _c) = chat::prepare_turn(&conn, legacy_id, None, None).unwrap();
    assert_eq!(job_legacy.model.id, a.id);
    let legacy = chat::list_sessions(&conn).unwrap().into_iter().find(|x| x.id == legacy_id).unwrap();
    assert_eq!(legacy.model_id, Some(a.id), "历史会话应写回本轮实际模型");
}

#[test]
fn v03_model_selection_fails_closed_without_mock_fallback() {
    let conn = setup();

    // 无模型/无路由 → 建会话与发送均明确报错（不再回落 mock-model）
    let e = chat::create_session(&conn, Some("x"), None, None).unwrap_err();
    assert!(e.to_string().contains("对话场景尚未配置可用模型"), "{e}");

    credential::enable_mock();
    credential::store("ref-a", "sk-a").unwrap();
    credential::store("ref-b", "sk-b").unwrap();
    let a = save_model(&conn, "A", "https://a.example.com/v1", "model-a", Some("ref-a"));
    let b = save_model(&conn, "B", "https://b.example.com/v1", "model-b", Some("ref-b"));
    // 仅设置路由（没有 chat 路由时不能发）
    assert!(model::resolve_route(&conn, "chat").is_err());
    model::set_model_route(&conn, "chat", a.id, None, None).unwrap();

    // 绑定模型被停用 → 明确 VALIDATION，不静默改用默认/备选
    let s = chat::create_session(&conn, Some("绑定 A"), None, None).unwrap();
    model::set_model_enabled(&conn, a.id, false).unwrap();
    let e = chat::prepare_turn(&conn, s.id, None, None).unwrap_err();
    assert!(e.to_string().contains("模型已停用"), "{e}");
    assert_eq!(e.error_code(), "VALIDATION");
    // 本轮显式传被停用的 B → 同样明确报错
    model::set_model_enabled(&conn, b.id, false).unwrap();
    let e = chat::prepare_turn(&conn, s.id, Some(b.id), None).unwrap_err();
    assert!(e.to_string().contains("模型已停用"), "{e}");

    // 不存在的模型 → 清晰「不存在」错误
    let e = chat::prepare_turn(&conn, s.id, Some(999_999), None).unwrap_err();
    assert!(e.to_string().contains("不存在"), "{e}");

    // 路由主备均停用 → 明确报错（无可用模型）
    let s2 = chat::create_session(&conn, Some("临时"), None, Some(ChatScope::default()));
    // 上面创建会因无可用模型报错：主/备均停用
    let e2 = s2.unwrap_err();
    assert!(e2.to_string().contains("无可用模型"), "{e2}");

    // 模型启用但 secretRef 无凭据 → 明确提示 API Key 缺失
    let c = save_model(&conn, "C", "https://c.example.com/v1", "model-c", Some("ref-missing"));
    model::set_model_enabled(&conn, a.id, true).unwrap();
    model::set_model_route(&conn, "chat", a.id, None, None).unwrap();
    let s3 = chat::create_session(&conn, Some("缺凭据"), Some(c.id), None).unwrap();
    let e3 = chat::prepare_turn(&conn, s3.id, None, None).unwrap_err();
    assert!(e3.to_string().contains("API Key"), "{e3}");
}

// ===== 2. 会话范围：全局授权 ∩ 会话范围 =====

struct ScopeFixture {
    conn: Connection,
    topic1: i64,
    task_a: i64,
    task_b: i64,
    task_c: i64,
    ws_a: std::path::PathBuf,
    ws_b: std::path::PathBuf,
    file_a: std::path::PathBuf,
    file_b: std::path::PathBuf,
    file_c: std::path::PathBuf,
    pf_a: i64,
    pf_b: i64,
    doc_a: i64,
    doc_b: i64,
    doc_c: i64,
}

fn scope_fixture() -> ScopeFixture {
    let conn = setup();
    let base = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    let dirs = [base.join("a"), base.join("b"), base.join("c")];
    for d in &dirs {
        std::fs::create_dir_all(d).unwrap();
    }
    let topic1 = topic::create_topic(&conn, "专题一", None, None, None).unwrap().id;
    let topic2 = topic::create_topic(&conn, "专题二", None, None, None).unwrap().id;
    let task_a = bind_task(&conn, "任务A", Some(topic1), &dirs[0]);
    let task_b = bind_task(&conn, "任务B", Some(topic2), &dirs[1]);
    let task_c = bind_task(&conn, "任务C", Some(topic1), &dirs[2]);
    permission::grant_root(&conn, &base.to_string_lossy(), None, None, None).unwrap();

    let ws_of = |tid: i64| {
        std::path::PathBuf::from(workspace::primary_for_task(&conn, tid).unwrap().unwrap().root_path)
    };
    let (ws_a, ws_b, ws_c) = (ws_of(task_a), ws_of(task_b), ws_of(task_c));

    let pf_a = file::create_file(&conn, task_a, Some("01-任务要求"), "a.txt", Some("alpha 正文")).unwrap();
    let pf_b = file::create_file(&conn, task_b, Some("01-任务要求"), "b.txt", Some("beta 正文")).unwrap();
    let pf_c = file::create_file(&conn, task_c, Some("01-任务要求"), "c.txt", Some("gamma 正文")).unwrap();
    let file_a = ws_a.join(&pf_a.relative_path);
    let file_b = ws_b.join(&pf_b.relative_path);
    let file_c = ws_c.join(&pf_c.relative_path);
    let (pf_a_id, pf_b_id) = (pf_a.id, pf_b.id);
    let doc_a = pf_a.document_id.expect("create_file 应建文档");
    let doc_b = pf_b.document_id.expect("create_file 应建文档");
    let doc_c = pf_c.document_id.expect("create_file 应建文档");
    let ver_a = version::list_versions(&conn, doc_a, None).unwrap()[0].id;
    let ver_b = version::list_versions(&conn, doc_b, None).unwrap()[0].id;
    let ver_c = version::list_versions(&conn, doc_c, None).unwrap()[0].id;
    // 每文档一条变更总结（无需真实调用模型，直接建待处理记录供 query_summaries 过滤测试）
    for (doc, ver) in [(doc_a, ver_a), (doc_b, ver_b), (doc_c, ver_c)] {
        conn.execute(
            "INSERT INTO ai_change_summary(document_id, from_version_id, to_version_id, model_id, prompt_version, status) \
             VALUES (?1, ?2, ?2, NULL, 'v1', '待处理')",
            rusqlite::params![doc, ver],
        )
        .unwrap();
    }

    ScopeFixture {
        conn,
        topic1,
        task_a,
        task_b,
        task_c,
        ws_a,
        ws_b,
        file_a,
        file_b,
        file_c,
        pf_a: pf_a_id,
        pf_b: pf_b_id,
        doc_a,
        doc_b,
        doc_c,
    }
}

fn tasks_scope(ids: Vec<i64>) -> ChatScope {
    ChatScope { kind: "tasks".into(), task_ids: Some(ids), ..Default::default() }
}
fn paths_scope(paths: Vec<String>) -> ChatScope {
    ChatScope { kind: "paths".into(), paths: Some(paths), ..Default::default() }
}
fn task_ids_of(v: &Value) -> Vec<i64> {
    let mut ids: Vec<i64> = v["tasks"].as_array().unwrap().iter().filter_map(|t| t["id"].as_i64()).collect();
    ids.sort_unstable();
    ids
}
fn summary_docs_of(v: &Value) -> Vec<i64> {
    let mut ids: Vec<i64> = v["summaries"].as_array().unwrap().iter().filter_map(|s| s["documentId"].as_i64()).collect();
    ids.sort_unstable();
    ids
}

#[test]
fn v03_scope_tasks_restricts_file_and_db_tools() {
    let f = scope_fixture();
    let scope = tasks_scope(vec![f.task_a]);

    // 范围内：文件读取/列目录/搜索正常
    let r = tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&scope)).unwrap();
    assert_eq!(r["content"], "alpha 正文");
    assert_eq!(r["binary"], false);
    let dir = tools::dispatch_scoped(&f.conn, "list_dir", &json!({ "path": f.ws_a.to_string_lossy() }), Some(&scope)).unwrap();
    assert!(dir["entries"].as_array().unwrap().iter().any(|e| e["name"] == "01-任务要求"));
    let search = tools::dispatch_scoped(
        &f.conn,
        "search_files",
        &json!({ "path": f.ws_a.to_string_lossy(), "query": "a.txt" }),
        Some(&scope),
    )
    .unwrap();
    assert_eq!(search["files"].as_array().unwrap().len(), 1);

    // 范围外：读文件/列目录/搜索均明确拒绝（PERMISSION + 会话范围文案）
    for (tool, args) in [
        ("read_file", json!({ "path": f.file_b.to_string_lossy() })),
        ("list_dir", json!({ "path": f.ws_b.to_string_lossy() })),
        ("search_files", json!({ "path": f.ws_b.to_string_lossy() })),
    ] {
        let e = tools::dispatch_scoped(&f.conn, tool, &args, Some(&scope)).unwrap_err();
        assert_eq!(e.error_code(), "PERMISSION", "{tool}: {e}");
        assert!(e.to_string().contains("会话范围"), "{tool}: {e}");
    }
    // 兄弟任务 C（同专题但未列入 taskIds）也不在范围内
    assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_c.to_string_lossy() }), Some(&scope)).is_err());

    // DB 工具：任务/版本/总结都只返回任务 A
    let t = tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope)).unwrap();
    assert_eq!(task_ids_of(&t), vec![f.task_a]);
    let v = tools::dispatch_scoped(&f.conn, "read_versions", &json!({ "documentId": f.doc_a }), Some(&scope)).unwrap();
    assert_eq!(v["versions"].as_array().unwrap().len(), 1);
    let e = tools::dispatch_scoped(&f.conn, "read_versions", &json!({ "documentId": f.doc_b }), Some(&scope)).unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION");
    assert!(e.to_string().contains("会话范围"), "{e}");
    let s = tools::dispatch_scoped(&f.conn, "query_summaries", &json!({}), Some(&scope)).unwrap();
    assert_eq!(summary_docs_of(&s), vec![f.doc_a]);
    let e = tools::dispatch_scoped(&f.conn, "query_summaries", &json!({ "documentId": f.doc_b }), Some(&scope)).unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION");

    // 旧 dispatch（不传 scope）保持兼容：沿用全局授权
    assert!(tools::dispatch(&f.conn, "read_file", &json!({ "path": f.file_b.to_string_lossy() })).is_ok());
    let all = tools::dispatch(&f.conn, "query_tasks", &json!({})).unwrap();
    assert_eq!(task_ids_of(&all), vec![f.task_a, f.task_b, f.task_c]);
}

#[test]
fn v03_scope_topics_restricts_to_tasks_under_topics_and_accepts_singular_alias() {
    let f = scope_fixture();
    for kind in ["topics", "topic"] {
        let scope = ChatScope { kind: kind.into(), topic_ids: Some(vec![f.topic1]), ..Default::default() };
        // 专题一含任务 A、C；专题二的任务 B 在范围外
        assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&scope)).is_ok());
        assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_c.to_string_lossy() }), Some(&scope)).is_ok());
        let e = tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_b.to_string_lossy() }), Some(&scope)).unwrap_err();
        assert_eq!(e.error_code(), "PERMISSION");
        assert!(e.to_string().contains("会话范围"), "{e}");
        let t = tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope)).unwrap();
        assert_eq!(task_ids_of(&t), vec![f.task_a, f.task_c], "kind={kind}");
        let s = tools::dispatch_scoped(&f.conn, "query_summaries", &json!({}), Some(&scope)).unwrap();
        assert_eq!(summary_docs_of(&s), vec![f.doc_a, f.doc_c], "kind={kind}");
        assert!(tools::dispatch_scoped(&f.conn, "read_versions", &json!({ "documentId": f.doc_c }), Some(&scope)).is_ok());
        assert!(tools::dispatch_scoped(&f.conn, "read_versions", &json!({ "documentId": f.doc_b }), Some(&scope)).is_err());
    }

    // 空 topicIds → fail-closed（不放行任何任务/文件）
    let empty = ChatScope { kind: "topics".into(), topic_ids: Some(vec![]), ..Default::default() };
    assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&empty)).is_err());
    assert_eq!(task_ids_of(&tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&empty)).unwrap()), Vec::<i64>::new());
}

#[test]
fn v03_scope_paths_restricts_to_directories_and_supports_singular_alias() {
    let f = scope_fixture();
    let sub_a = f.ws_a.join("01-任务要求");
    let scratch = f.ws_a.join("scratch.txt");
    std::fs::write(&scratch, "同一任务但不在子目录范围").unwrap();

    for kind in ["paths", "path"] {
        let scope = ChatScope { kind: kind.into(), paths: Some(vec![sub_a.to_string_lossy().into_owned()]), ..Default::default() };
        // 指定子目录内可读；同任务工作目录下、但不在指定路径下的文件被拒绝
        let r = tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&scope)).unwrap();
        assert_eq!(r["content"], "alpha 正文");
        let e = tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": scratch.to_string_lossy() }), Some(&scope)).unwrap_err();
        assert_eq!(e.error_code(), "PERMISSION");
        assert!(e.to_string().contains("会话范围"), "{e}");
        // 父目录不在指定路径下 → 列目录拒绝；指定子目录本身允许
        assert!(tools::dispatch_scoped(&f.conn, "list_dir", &json!({ "path": f.ws_a.to_string_lossy() }), Some(&scope)).is_err());
        assert!(tools::dispatch_scoped(&f.conn, "list_dir", &json!({ "path": sub_a.to_string_lossy() }), Some(&scope)).is_ok());
        // 其它任务的文件被拒绝
        assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_b.to_string_lossy() }), Some(&scope)).is_err());
        // DB：任务 A 的工作目录与指定路径有交集 → A 在范围；B/C 不在
        let t = tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope)).unwrap();
        assert_eq!(task_ids_of(&t), vec![f.task_a], "kind={kind}");
        assert!(tools::dispatch_scoped(&f.conn, "read_versions", &json!({ "documentId": f.doc_a }), Some(&scope)).is_ok());
        assert!(tools::dispatch_scoped(&f.conn, "read_versions", &json!({ "documentId": f.doc_b }), Some(&scope)).is_err());
        let s = tools::dispatch_scoped(&f.conn, "query_summaries", &json!({}), Some(&scope)).unwrap();
        assert_eq!(summary_docs_of(&s), vec![f.doc_a], "kind={kind}");
    }

    // 指定父目录（覆盖全部工作目录）→ A/B/C 均落在会话范围内，但全局授权仍生效
    let scope_base = paths_scope(vec![f.ws_a.parent().unwrap().to_string_lossy().into_owned()]);
    assert_eq!(task_ids_of(&tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope_base)).unwrap()), vec![f.task_a, f.task_b, f.task_c]);
    assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_b.to_string_lossy() }), Some(&scope_base)).is_ok());

    // 不存在的范围路径 → 无法匹配任何文件（fail-closed）
    let missing = paths_scope(vec![f.ws_a.join("does-not-exist").to_string_lossy().into_owned()]);
    assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&missing)).is_err());
}

#[test]
fn v03_scope_is_intersection_with_global_authorization() {
    let f = scope_fixture();
    // 未授权的工作目录（在 grant 根之外）
    let outside = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    let outside_task = bind_task(&f.conn, "范围外任务", Some(f.topic1), &outside);
    let outside_file = outside.join("secret.txt");
    std::fs::write(&outside_file, "secret").unwrap();

    // 会话范围包含 outside_task，但全局授权未覆盖其工作目录 → 仍拒绝
    let scope = tasks_scope(vec![f.task_a, outside_task]);
    assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&scope)).is_ok());
    let e = tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": outside_file.to_string_lossy() }), Some(&scope)).unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION");
    assert!(e.to_string().contains("未授权"), "全局授权先拦截：{e}");
    // DB：未授权任务不出现在 query_tasks
    assert_eq!(task_ids_of(&tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope)).unwrap()), vec![f.task_a]);

    // 范围=paths 指向未授权目录 → 仍无法读取；也不会把未授权任务带出
    let scope_out = paths_scope(vec![outside.to_string_lossy().into_owned()]);
    assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": outside_file.to_string_lossy() }), Some(&scope_out)).is_err());
    assert_eq!(task_ids_of(&tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope_out)).unwrap()), Vec::<i64>::new());

    // 范围=all/未设置 → 沿用全局授权：授权内 A/B/C 可读，未授权的仍拒绝
    let all = ChatScope { kind: "all".into(), ..Default::default() };
    for scope in [None, Some(&all), Some(&ChatScope::default())] {
        assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_b.to_string_lossy() }), scope).is_ok());
        assert!(tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": outside_file.to_string_lossy() }), scope).is_err());
        assert_eq!(task_ids_of(&tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), scope).unwrap()), vec![f.task_a, f.task_b, f.task_c]);
    }

    // 未知 kind → 明确拒绝（fail-closed）
    let bad = ChatScope { kind: "everything".into(), ..Default::default() };
    let e = tools::dispatch_scoped(&f.conn, "read_file", &json!({ "path": f.file_a.to_string_lossy() }), Some(&bad)).unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION");
    assert!(e.to_string().contains("未知的会话范围类型"), "{e}");
}

#[test]
fn v03_mcp_scope_env_parsing_and_roundtrip() {
    // 未设置/空 → 无范围限制
    assert!(tools::parse_scope_env(None).unwrap().is_none());
    assert!(tools::parse_scope_env(Some("")).unwrap().is_none());
    assert!(tools::parse_scope_env(Some("   ")).unwrap().is_none());

    // ChatScope JSON → 解析回同值（MCP 进程读取 XINGJI_CHAT_SCOPE 的 helper）
    let scope = ChatScope {
        kind: "tasks".into(),
        topic_ids: Some(vec![7]),
        task_ids: Some(vec![1, 2]),
        paths: Some(vec!["/tmp/x".into()]),
    };
    let raw = serde_json::to_string(&scope).unwrap();
    let parsed = tools::parse_scope_env(Some(&raw)).unwrap().unwrap();
    assert_eq!(parsed.kind, "tasks");
    assert_eq!(parsed.topic_ids, Some(vec![7]));
    assert_eq!(parsed.task_ids, Some(vec![1, 2]));
    assert_eq!(parsed.paths, Some(vec!["/tmp/x".into()]));

    // 非法 JSON → 明确错误（MCP 启动时失败关闭）
    let e = tools::parse_scope_env(Some("{not-json")).unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG");
    assert!(e.to_string().contains("XINGJI_CHAT_SCOPE"), "{e}");

    // chat::scope_env 生成的值可被 MCP helper 还原；None 不设置环境变量
    assert!(chat::scope_env(None).is_none());
    let env_val = chat::scope_env(Some(&scope)).unwrap();
    let back = tools::parse_scope_env(Some(&env_val)).unwrap().unwrap();
    assert_eq!(back.kind, "tasks");
    assert_eq!(back.task_ids, Some(vec![1, 2]));
    assert_eq!(chat::CHAT_SCOPE_ENV, "XINGJI_CHAT_SCOPE");
}

#[test]
fn v03_auto_workspace_task_is_globally_authorized_on_symlinked_temp_root() {
    // 回归：macOS tempdir 为 /var/...（符号链接），workspace.root_path 可能未规范化；
    // 与 canonical 授权根比较时必须规范化，否则自动目录任务会被误判为未授权（DB/工具全空）。
    let conn = setup();
    let root = config::get_config(&conn).unwrap().root_path.unwrap();
    let t = task::create_task(
        &conn,
        CreateTaskInput { title: "自动目录任务".into(), folder_strategy: Some("auto".into()), ..Default::default() },
    )
    .unwrap()
    .detail
    .task;
    let ws = workspace::primary_for_task(&conn, t.id).unwrap().unwrap().root_path;
    let file = std::path::Path::new(&ws).join("auto.txt");
    std::fs::write(&file, "auto content").unwrap();
    permission::grant_root(&conn, &root, None, None, None).unwrap();

    let r = tools::dispatch(&conn, "query_tasks", &json!({})).unwrap();
    assert_eq!(task_ids_of(&r), vec![t.id], "自动目录任务应被全局授权覆盖");
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": file.to_string_lossy() })).unwrap();
    assert_eq!(r["content"], "auto content");
    // 叠加 task scope 后仍按 授权 ∩ 范围 工作（范围内可读）
    let scope = tasks_scope(vec![t.id]);
    assert!(tools::dispatch_scoped(&conn, "read_file", &json!({ "path": file.to_string_lossy() }), Some(&scope)).is_ok());
}

// ===== 2b. 本地工具循环 / 引用推导同样按 effective scope 过滤 =====

struct MockCarrier {
    frames: VecDeque<String>,
    cancelled: bool,
    tool_results: Vec<(String, Value)>,
}

impl MockCarrier {
    fn new(frames: Vec<String>) -> Self {
        MockCarrier { frames: frames.into_iter().collect(), cancelled: false, tool_results: Vec::new() }
    }
}

impl harness::Carrier for MockCarrier {
    fn boot(&mut self) -> xingji_lib::error::Result<()> {
        Ok(())
    }
    fn prompt(&mut self, _session_id: &str, _input: &str) -> xingji_lib::error::Result<()> {
        Ok(())
    }
    fn next_event(&mut self) -> xingji_lib::error::Result<Option<harness::CarrierEvent>> {
        if self.cancelled {
            return Ok(None);
        }
        match self.frames.pop_front() {
            Some(line) => harness::parse_frame(&line),
            None => Ok(None),
        }
    }
    fn tool_result(&mut self, call_id: &str, result: Value) -> xingji_lib::error::Result<()> {
        self.tool_results.push((call_id.to_string(), result));
        Ok(())
    }
    fn cancel(&mut self) {
        self.cancelled = true;
    }
    fn executes_tools_locally(&self) -> bool {
        true
    }
}

fn frame(event: Value) -> String {
    json!({ "jsonrpc": "2.0", "method": "session.event", "params": { "sessionId": "1", "event": event } }).to_string()
}

fn run_scoped(
    conn: &Connection,
    session_id: i64,
    frames: Vec<String>,
    scope: Option<&ChatScope>,
) -> (Vec<(String, Value)>, Vec<(String, Value)>) {
    let mut carrier = MockCarrier::new(frames);
    let cancel = AtomicBool::new(false);
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev2 = events.clone();
    let emit = move |ty: &str, payload: Value| {
        ev2.lock().unwrap().push((ty.to_string(), payload));
    };
    chat::run_turn_scoped(conn, session_id, "用户问题", &mut carrier, &emit, &cancel, false, scope).unwrap();
    let out = events.lock().unwrap().clone();
    (out, carrier.tool_results)
}

#[test]
fn v03_effective_scope_filters_local_tools_and_citations() {
    let f = scope_fixture();
    credential::enable_mock();
    credential::store("ref-chat-local", "sk-mock").unwrap();
    let m = save_model(&f.conn, "Chat", "http://127.0.0.1:8787/v1", "mock-model", Some("ref-chat-local"));
    model::set_model_route(&f.conn, "chat", m.id, None, None).unwrap();
    let s = chat::create_session(&f.conn, Some("范围会话"), None, None).unwrap();
    // 会话绑定 scope=tasks[A]，run_turn_scoped 与 commands 传入同一 effective scope
    let scope = tasks_scope(vec![f.task_a]);
    let frames = vec![
        frame(json!({ "type": "message", "role": "assistant", "content": "答" })),
        frame(json!({ "type": "tool_call", "id": "c1", "tool": "read_file", "args": { "path": f.file_a.to_string_lossy() } })),
        frame(json!({ "type": "tool_call", "id": "c2", "tool": "read_file", "args": { "path": f.file_b.to_string_lossy() } })),
        frame(json!({ "type": "citation", "fileId": f.pf_a, "locator": "a.txt" })),
        frame(json!({ "type": "citation", "fileId": f.pf_b, "locator": "b.txt" })),
        frame(json!({ "type": "done", "finalResponse": "答" })),
    ];
    let (events, tool_results) = run_scoped(&f.conn, s.id, frames, Some(&scope));

    let tools_ev: Vec<&Value> = events.iter().filter(|(t, _)| t == "tool_call").map(|(_, p)| &p["toolCall"]).collect();
    assert_eq!(tools_ev.len(), 2);
    let c1 = tools_ev.iter().find(|c| c["detail"].as_str().unwrap_or("").contains("alpha 正文")).expect("范围内 read_file 有正文");
    assert_eq!(c1["resultStatus"], "完成");
    let c2 = tools_ev.iter().find(|c| c["detail"].as_str().unwrap_or("").contains("会话范围")).expect("范围外 read_file 被拒");
    assert_eq!(c2["resultStatus"], "已拒绝");
    assert!(tool_results.iter().any(|(id, r)| id == "c2" && r.get("error").is_some()));

    // 引用推导/记录同样按 scope：只留 A 的引用，B 的引用被丢弃
    let citations: Vec<&Value> = events.iter().filter(|(t, _)| t == "citation").map(|(_, p)| &p["citation"]).collect();
    assert_eq!(citations.len(), 1, "范围外引用不应记录");
    assert_eq!(citations[0]["fileId"], f.pf_a);

    // 不传 scope（旧 run_turn 语义，全局授权）→ B 的工具调用正常完成
    let s2 = chat::create_session(&f.conn, Some("全量会话"), None, None).unwrap();
    let frames2 = vec![
        frame(json!({ "type": "message", "role": "assistant", "content": "答" })),
        frame(json!({ "type": "tool_call", "id": "c1", "tool": "read_file", "args": { "path": f.file_b.to_string_lossy() } })),
        frame(json!({ "type": "done", "finalResponse": "答" })),
    ];
    let (events2, _) = run_scoped(&f.conn, s2.id, frames2, None);
    let tc2: Vec<&Value> = events2.iter().filter(|(t, _)| t == "tool_call").map(|(_, p)| &p["toolCall"]).collect();
    assert_eq!(tc2.len(), 1);
    assert_eq!(tc2[0]["resultStatus"], "完成", "未设置 scope 时沿用全局授权");
}

// ===== 3. Office 正文读取（read_file）=====

const DOCX_XML: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>季度报告正文</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格单元格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>"#;

const XLSX_SHARED: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>销售额</t></si><si><t>一百万元</t></si></sst>"#;

const XLSX_SHEET: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2"><v>42</v></c></row>
</sheetData></worksheet>"#;

const PPTX_SLIDE: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;

fn write_zip(path: &std::path::Path, entries: &[(&str, &str)]) {
    let file = std::fs::File::create(path).unwrap();
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default();
    for (name, body) in entries {
        zip.start_file(*name, opts).unwrap();
        zip.write_all(body.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

#[test]
fn v03_read_file_returns_office_document_body() {
    let conn = setup();
    let root = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    std::fs::create_dir_all(&root).unwrap();
    permission::grant_root(&conn, &root.to_string_lossy(), None, None, None).unwrap();

    // 纯文本：txt/md/csv/json 原样返回
    for (name, body, fmt) in [
        ("notes.txt", "纯文本正文", "txt"),
        ("readme.md", "# 标题\n正文段落", "md"),
        ("data.csv", "name,value\nalpha,1\n", "csv"),
        ("config.json", "{\"k\":\"v\"}", "json"),
    ] {
        let p = root.join(name);
        std::fs::write(&p, body).unwrap();
        let r = tools::dispatch(&conn, "read_file", &json!({ "path": p.to_string_lossy() })).unwrap();
        assert_eq!(r["content"], body, "{name}");
        assert_eq!(r["format"], fmt, "{name}");
        assert_eq!(r["binary"], false, "{name}");
        assert_eq!(r["truncated"], false, "{name}");
        assert_eq!(r["size"], body.len(), "{name}");
    }

    // DOCX：段落 + 表格单元格正文
    let docx = root.join("report.docx");
    write_zip(&docx, &[("word/document.xml", DOCX_XML)]);
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": docx.to_string_lossy() })).unwrap();
    assert_eq!(r["binary"], false);
    assert_eq!(r["format"], "docx");
    let content = r["content"].as_str().expect("DOCX 应返回正文");
    assert!(content.contains("季度报告正文"), "{content}");
    assert!(content.contains("表格单元格"), "{content}");

    // XLSX：共享字符串单元格 + 数字单元格
    let xlsx = root.join("sales.xlsx");
    write_zip(
        &xlsx,
        &[("xl/sharedStrings.xml", XLSX_SHARED), ("xl/worksheets/sheet1.xml", XLSX_SHEET)],
    );
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": xlsx.to_string_lossy() })).unwrap();
    assert_eq!(r["binary"], false);
    assert_eq!(r["format"], "xlsx");
    let content = r["content"].as_str().expect("XLSX 应返回正文");
    assert!(content.contains("销售额"), "{content}");
    assert!(content.contains("一百万元"), "{content}");
    assert!(content.contains("42"), "{content}");

    // PPTX：幻灯片文本
    let pptx = root.join("deck.pptx");
    write_zip(&pptx, &[("ppt/slides/slide1.xml", PPTX_SLIDE)]);
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": pptx.to_string_lossy() })).unwrap();
    assert_eq!(r["binary"], false);
    assert_eq!(r["format"], "pptx");
    let content = r["content"].as_str().expect("PPTX 应返回正文");
    assert!(content.contains("第一页标题"), "{content}");

    // 损坏/空的 Office：不误报 binary，给出明确 note
    let broken = root.join("broken.docx");
    write_zip(&broken, &[("other.txt", "not a docx")]);
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": broken.to_string_lossy() })).unwrap();
    assert_eq!(r["binary"], false);
    assert!(r["content"].is_null());
    assert!(r["note"].as_str().unwrap().contains("未能从 .docx 提取到正文"), "{r}");
}

#[test]
fn v03_read_file_pdf_note_binary_and_truncation_limit() {
    let conn = setup();
    let root = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    std::fs::create_dir_all(&root).unwrap();
    permission::grant_root(&conn, &root.to_string_lossy(), None, None, None).unwrap();

    // 损坏的 PDF：说明解析失败的可能原因。
    let pdf = root.join("spec.pdf");
    std::fs::write(&pdf, b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<>>\nendobj\n").unwrap();
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": pdf.to_string_lossy() })).unwrap();
    assert!(r["content"].is_null());
    assert_eq!(r["binary"], false, "PDF 不应被当二进制含糊返回");
    assert_eq!(r["format"], "pdf");
    assert_eq!(r["size"], std::fs::metadata(&pdf).unwrap().len() as u64);
    assert!(r["note"].as_str().unwrap().contains("未能从 PDF 提取正文"), "{r}");

    // 图片等非文本 → binary:true + content:null
    let png = root.join("pic.png");
    std::fs::write(&png, [0x89u8, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0xff, 0xfe]).unwrap();
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": png.to_string_lossy() })).unwrap();
    assert_eq!(r["binary"], true);
    assert!(r["content"].is_null());
    assert!(r["note"].is_null());

    // 上限约 100KB 字符：按字符截断（不切断多字节），truncated=true
    let big = root.join("big.txt");
    let body = "字".repeat(document::MAX_CONTENT_CHARS + 5);
    std::fs::write(&big, &body).unwrap();
    let r = tools::dispatch(&conn, "read_file", &json!({ "path": big.to_string_lossy() })).unwrap();
    assert_eq!(r["truncated"], true);
    let content = r["content"].as_str().unwrap();
    assert_eq!(content.chars().count(), document::MAX_CONTENT_CHARS);
    assert_eq!(content, "字".repeat(document::MAX_CONTENT_CHARS));
    assert_eq!(r["size"], body.len(), "size 仍为文件字节数");

    // 直接调用统一解析入口的语义保持一致
    let parsed = document::read_document("一行\n二行".as_bytes(), "txt", 1024);
    assert_eq!(parsed.content.as_deref(), Some("一行\n二行"));
    assert!(!parsed.binary);
    assert_eq!(document::extension_of(std::path::Path::new("A.DOCX")), "docx");
}
