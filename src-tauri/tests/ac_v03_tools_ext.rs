//! V0.4-C（task-49）AI 只读工作管理工具扩展验收：
//! 1) MCP `tools/list` 已登记新工具（名称/description/inputSchema）并能经 `tools/call` 往返；
//! 2) search_document_content / compare_versions / get_task_progress / get_task_history /
//!    get_pending_tasks / search_similar_documents 在范围内返回稳定结构、限长限条；
//! 3) scope=task 时跨任务调用被拒（PERMISSION + 会话范围）；全局授权 ∩ 会话范围 仍生效；
//! 4) 空/非法参数（query / limit / taskId / versionId / overdueOnly）均明确拒绝；
//! 5) 大 diff 时 compare_versions 的 sample/文本限长生效。
//!
//! 全部只读、不联网；通过 `tools::dispatch_scoped` 与真实 `xingji-mcp` 子进程两条路径验证。

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{ChatScope, CreateTaskInput, Progress};
use xingji_lib::services::{
    activity, config, file, permission, result, task, tools, topic, version, workspace,
};
use xingji_lib::Connection;

// ===== 装配：任务 / 文件扫描 / 版本 / 活动 / 成果 =====

const V1_A: &str = "第一段 保持不变 预算报告 正文\n第二段 将被删除\n第三段 旧内容\n";
const V2_A: &str = "第一段 保持不变 预算报告 正文\n第三段 新内容\n新增第四段\n";
const V1_B: &str = "beta 预算报告 初始正文\n同段保留\n";
const V2_B: &str = "beta 预算报告 更新正文\n同段保留\n新增内容\n";

struct ExtFixture {
    conn: Connection,
    task_a: i64,
    task_b: i64,
    task_c: i64,
    task_done: i64,
    task_canceled: i64,
    doc_a: i64,
    pf_a: i64,
    pf_b: i64,
    ver_a1: i64,
    ver_a2: i64,
    ver_b1: i64,
    ver_b2: i64,
    biz_a: i64,
}

fn mk_task(
    conn: &Connection,
    title: &str,
    topic_id: i64,
    dir: &Path,
    start_at: Option<&str>,
    due_at: Option<&str>,
) -> i64 {
    std::fs::create_dir_all(dir).unwrap();
    let t = task::create_task(
        conn,
        CreateTaskInput {
            title: title.into(),
            topic_id: Some(topic_id),
            folder_strategy: Some("none".into()),
            start_at: start_at.map(str::to_string),
            due_at: due_at.map(str::to_string),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task;
    workspace::bind_workspace(conn, t.id, &dir.to_string_lossy()).unwrap();
    t.id
}

fn write_and_scan(conn: &Connection, task_id: i64, path: &Path, content: &str) {
    std::fs::write(path, content).unwrap();
    let mut progress = |_: Progress| {};
    file::scan_workspace_sync(conn, task_id, &mut progress, &|| false).unwrap();
}

fn build_fixture(conn: Connection) -> ExtFixture {
    let base = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &base.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    for name in ["a", "b", "c", "d", "e"] {
        std::fs::create_dir_all(base.join(name)).unwrap();
    }
    let topic1 = topic::create_topic(&conn, "专题一", None, None, None).unwrap().id;
    let topic2 = topic::create_topic(&conn, "专题二", None, None, None).unwrap().id;

    let task_a = mk_task(&conn, "任务A 预算报告", topic1, &base.join("a"), Some("2019-12-01"), Some("2020-01-01"));
    let task_b = mk_task(&conn, "任务B 技术方案", topic2, &base.join("b"), Some("2026-01-01"), Some("2099-01-01"));
    let task_c = mk_task(&conn, "任务C 归档材料", topic1, &base.join("c"), None, None);
    // 已完成 / 已取消（同样绑定授权内工作目录，用于验证 pending/list 的状态过滤）
    let task_done = mk_task(&conn, "已完成任务", topic1, &base.join("d"), Some("2020-01-01"), Some("2020-02-02"));
    task::transition_task(&conn, task_done, "进行中", None).unwrap();
    task::transition_task(&conn, task_done, "待验收", None).unwrap();
    task::transition_task(&conn, task_done, "已完成", None).unwrap();
    let task_canceled = mk_task(&conn, "已取消任务", topic1, &base.join("e"), Some("2020-01-01"), Some("2020-03-03"));
    task::transition_task(&conn, task_canceled, "已取消", Some("测试取消".into())).unwrap();

    permission::grant_root(&conn, &base.to_string_lossy(), None, None, None).unwrap();

    // 任务 A：a.txt（两版正文，用于搜索/版本对比）+ 两份用于 limit/truncated 的文件
    let pf_a = file::create_file(&conn, task_a, Some("01-任务要求"), "a.txt", Some(V1_A)).unwrap();
    file::create_file(&conn, task_a, Some("02-参考资料"), "notes.md", Some("补充说明 检索关键字 第一处")).unwrap();
    file::create_file(&conn, task_a, Some("02-参考资料"), "more.txt", Some("另一份 检索关键字 第二处")).unwrap();
    // 任务 B：同关键词（验证跨任务不外泄）
    let pf_b = file::create_file(&conn, task_b, Some("02-参考资料"), "b.txt", Some(V1_B)).unwrap();
    // 任务 C：仅用于范围外验证
    let _pf_c = file::create_file(&conn, task_c, Some("01-任务要求"), "c.txt", Some("gamma 正文\n")).unwrap();

    let file_a = PathBuf::from(workspace::primary_for_task(&conn, task_a).unwrap().unwrap().root_path)
        .join(&pf_a.relative_path);
    let file_b = PathBuf::from(workspace::primary_for_task(&conn, task_b).unwrap().unwrap().root_path)
        .join(&pf_b.relative_path);
    write_and_scan(&conn, task_a, &file_a, V2_A);
    write_and_scan(&conn, task_b, &file_b, V2_B);

    let doc_a = pf_a.document_id.expect("a.txt 应有逻辑文档");
    let doc_b = pf_b.document_id.expect("b.txt 应有逻辑文档");

    let mut snaps_a: Vec<i64> = version::list_versions(&conn, doc_a, Some("snapshot"))
        .unwrap()
        .iter()
        .map(|v| v.id)
        .collect();
    snaps_a.sort_unstable();
    assert_eq!(snaps_a.len(), 2, "a.txt 应有两次快照");
    let (ver_a1, ver_a2) = (snaps_a[0], snaps_a[1]);
    let mut snaps_b: Vec<i64> = version::list_versions(&conn, doc_b, Some("snapshot"))
        .unwrap()
        .iter()
        .map(|v| v.id)
        .collect();
    snaps_b.sort_unstable();
    assert_eq!(snaps_b.len(), 2, "b.txt 应有两次快照");
    let (ver_b1, ver_b2) = (snaps_b[0], snaps_b[1]);

    // 任务 A：关键版本 + 正式成果
    let biz_a = version::mark_version(
        &conn,
        doc_a,
        None,
        Some(ver_a2),
        "定稿V1",
        Some("业务定稿说明"),
        Some("报告"),
    )
    .unwrap()
    .id;
    result::mark_result(
        &conn,
        task_a,
        biz_a,
        "预算报告定稿",
        Some("报告"),
        None,
        Some("用于汇报"),
    )
    .unwrap();

    // 任务 A：办理记录（含一条超长正文，验证 300 字符截断）
    activity::add_activity(&conn, task_a, "work", "完成预算初稿", Some("预算初稿摘要")).unwrap();
    let long = "长".repeat(400);
    activity::add_activity(&conn, task_a, "note", &long, Some("长内容记录")).unwrap();
    activity::add_activity(&conn, task_a, "plan", "已确认字段", None).unwrap();
    activity::add_activity(&conn, task_b, "note", "任务B的记录", None).unwrap();

    ExtFixture {
        conn,
        task_a,
        task_b,
        task_c,
        task_done,
        task_canceled,
        doc_a,
        pf_a: pf_a.id,
        pf_b: pf_b.id,
        ver_a1,
        ver_a2,
        ver_b1,
        ver_b2,
        biz_a,
    }
}

fn fixture() -> ExtFixture {
    build_fixture(db::open_in_memory().unwrap())
}

fn fixture_file_db() -> (ExtFixture, PathBuf) {
    let dir = tempdir().unwrap().keep();
    let db_path = dir.join("xingji.db");
    let conn = db::open(&db_path).unwrap();
    (build_fixture(conn), db_path)
}

fn tasks_scope(ids: Vec<i64>) -> ChatScope {
    ChatScope { kind: "tasks".into(), task_ids: Some(ids), ..Default::default() }
}

fn ids_of(v: &Value, key: &str) -> Vec<i64> {
    v[key].as_array().unwrap().iter().filter_map(|x| x["id"].as_i64()).collect()
}

// ===== 1. MCP tools/list 登记 + tools/call 往返（真实子进程 + scope 环境变量） =====

fn mcp_bin() -> PathBuf {
    if let Some(p) = option_env!("CARGO_BIN_EXE_xingji-mcp") {
        return PathBuf::from(p);
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/xingji-mcp")
}

fn run_mcp(db_path: &Path, scope: Option<&str>, requests: &[Value]) -> Vec<Value> {
    let mut cmd = Command::new(mcp_bin());
    cmd.env("XINGJI_DB_PATH", db_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    match scope {
        Some(s) => {
            cmd.env("XINGJI_CHAT_SCOPE", s);
        }
        None => {
            cmd.env_remove("XINGJI_CHAT_SCOPE");
        }
    }
    let mut child = cmd.spawn().expect("启动 xingji-mcp 失败（需先构建 bin）");
    {
        let mut stdin = child.stdin.take().expect("stdin");
        for req in requests {
            writeln!(stdin, "{}", serde_json::to_string(req).unwrap()).unwrap();
        }
        // 离开作用域关闭 stdin → 子进程读到 EOF 后退出
    }
    let stdout = child.stdout.take().expect("stdout");
    let mut reader = BufReader::new(stdout);
    let mut out = Vec::new();
    let mut buf = String::new();
    loop {
        buf.clear();
        let n = reader.read_line(&mut buf).unwrap();
        if n == 0 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&buf) {
            out.push(v);
        }
    }
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "xingji-mcp 异常退出：{}",
        String::from_utf8_lossy(&output.stderr)
    );
    out
}

fn tool_text(resp: &Value) -> Value {
    serde_json::from_str(resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn ext_tools_registered_and_reachable_via_mcp_tools_list_and_call() {
    let (f, db_path) = fixture_file_db();
    let scope_raw = serde_json::to_string(&tasks_scope(vec![f.task_a])).unwrap();
    let requests = vec![
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
            "name": "search_document_content", "arguments": { "query": "预算报告" } } }),
        json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {
            "name": "search_document_content", "arguments": { "query": "预算报告", "taskId": f.task_b } } }),
        json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {
            "name": "get_pending_tasks", "arguments": {} } }),
        json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {
            "name": "compare_versions", "arguments": { "fromVersionId": f.ver_b1, "toVersionId": f.ver_b2 } } }),
        json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {
            "name": "get_task_progress", "arguments": { "taskId": f.task_a } } }),
    ];
    let responses = run_mcp(&db_path, Some(&scope_raw), &requests);
    assert_eq!(responses.len(), requests.len(), "每个请求都应有回包：{responses:?}");
    for (i, r) in responses.iter().enumerate() {
        assert_eq!(r["id"], json!(i + 1), "响应 id 顺序：{r}");
    }

    // tools/list 登记：名称 + description + inputSchema（参数名与 dispatch 一致）
    let names: Vec<&str> = responses[1]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for expected in [
        "list_dir",
        "search_files",
        "read_file",
        "query_tasks",
        "read_versions",
        "query_summaries",
        "search_document_content",
        "compare_versions",
        "get_task_progress",
        "get_task_history",
        "get_pending_tasks",
        "search_similar_documents",
    ] {
        assert!(names.contains(&expected), "tools/list 缺少 {expected}：{names:?}");
    }
    for (tool, required, prop) in [
        ("search_document_content", vec!["query"], vec!["query", "taskId", "limit"]),
        ("compare_versions", vec!["fromVersionId", "toVersionId"], vec!["fromVersionId", "toVersionId"]),
        ("get_task_progress", vec![], vec!["taskId"]),
        ("get_task_history", vec!["taskId"], vec!["taskId"]),
        ("get_pending_tasks", vec![], vec!["overdueOnly"]),
        ("search_similar_documents", vec![], vec!["fileId", "query", "limit"]),
    ] {
        let def = responses[1]["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == tool)
            .unwrap_or_else(|| panic!("缺少工具定义 {tool}"));
        assert!(
            !def["description"].as_str().unwrap_or("").trim().is_empty(),
            "{tool} 缺少 description"
        );
        let props = def["inputSchema"]["properties"].as_object().unwrap();
        for p in prop {
            assert!(props.contains_key(p), "{tool} inputSchema 缺少 {p}：{def}");
        }
        let req: Vec<&str> = def["inputSchema"]["required"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str()).collect())
            .unwrap_or_default();
        for p in required {
            assert!(req.contains(&p), "{tool} required 缺少 {p}：{def}");
        }
    }

    // 范围内经 MCP 调用成功（scope=tasks[A]）
    let r3 = &responses[2]["result"];
    assert_eq!(r3["isError"], false, "{r3}");
    let body3 = tool_text(&responses[2]);
    let hits3 = body3["hits"].as_array().unwrap();
    assert_eq!(hits3.len(), 1, "scope=A 只应命中 A 的文档：{body3}");
    assert_eq!(hits3[0]["taskId"], f.task_a);
    assert_eq!(body3["truncated"], false);

    // 跨任务 taskId → 明确会话范围拒绝
    let r4 = &responses[3]["result"];
    assert_eq!(r4["isError"], true, "{r4}");
    assert!(r4["content"][0]["text"].as_str().unwrap().contains("会话范围"), "{r4}");

    // 范围内待办只含 A
    let r5 = &responses[4]["result"];
    assert_eq!(r5["isError"], false, "{r5}");
    assert_eq!(ids_of(&tool_text(&responses[4]), "tasks"), vec![f.task_a]);

    // 范围外版本对比 → 拒绝
    let r6 = &responses[5]["result"];
    assert_eq!(r6["isError"], true, "{r6}");
    assert!(r6["content"][0]["text"].as_str().unwrap().contains("会话范围"), "{r6}");

    // 范围内任务进度
    let r7 = &responses[6]["result"];
    assert_eq!(r7["isError"], false, "{r7}");
    let body7 = tool_text(&responses[6]);
    assert_eq!(body7["task"]["id"], f.task_a);
    assert_eq!(body7["task"]["title"], "任务A 预算报告");
}

// ===== 2. search_document_content =====

#[test]
fn ext_search_document_content_scoped_bounded_and_validated() {
    let f = fixture();
    let scope_a = tasks_scope(vec![f.task_a]);

    // 范围内：只命中 A；返回预期键；snippet 含关键词
    let r = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "预算报告" }),
        Some(&scope_a),
    )
    .unwrap();
    let hits = r["hits"].as_array().unwrap();
    assert_eq!(hits.len(), 1, "{r}");
    let h = &hits[0];
    assert_eq!(h["fileId"], f.pf_a);
    assert_eq!(h["documentId"], f.doc_a);
    assert_eq!(h["taskId"], f.task_a);
    assert_eq!(h["name"], "a.txt");
    assert_eq!(h["title"], "a.txt");
    assert!(h["path"].as_str().unwrap().ends_with("a.txt"));
    assert!(h["snippet"].as_str().unwrap().contains("预算报告"), "{h}");
    assert!(h["snippet"].as_str().unwrap().chars().count() <= 400);
    assert_eq!(r["truncated"], false);

    // 不传 scope（旧 dispatch）：沿用全局授权 → A、B 都命中
    let all = tools::dispatch(&f.conn, "search_document_content", &json!({ "query": "预算报告" })).unwrap();
    let mut tids: Vec<i64> = all["hits"].as_array().unwrap().iter().map(|x| x["taskId"].as_i64().unwrap()).collect();
    tids.sort_unstable();
    assert_eq!(tids, vec![f.task_a, f.task_b]);
    // 正文关键词：不加 scope 时 A/B/C 全命中；scope=A 只留 A
    let all_body = tools::dispatch(&f.conn, "search_document_content", &json!({ "query": "正文" })).unwrap();
    assert_eq!(all_body["hits"].as_array().unwrap().len(), 3);
    let scoped_body = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "正文" }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(scoped_body["hits"].as_array().unwrap().len(), 1);
    assert_eq!(scoped_body["hits"][0]["taskId"], f.task_a);

    // limit：截断 + truncated；按路径排序稳定
    let limited = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "检索关键字", "limit": 1 }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(limited["hits"].as_array().unwrap().len(), 1);
    assert_eq!(limited["truncated"], true);
    let two = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "检索关键字" }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(two["hits"].as_array().unwrap().len(), 2);
    assert_eq!(two["truncated"], false);
    for hit in two["hits"].as_array().unwrap() {
        assert_eq!(hit["taskId"], f.task_a);
        assert!(hit["snippet"].as_str().unwrap().contains("检索关键字"));
    }

    // taskId 限定：范围内正常；全局授权但范围外 → 会话范围拒绝；未知任务 → NotFound
    let only_b = tools::dispatch(
        &f.conn,
        "search_document_content",
        &json!({ "query": "正文", "taskId": f.task_b }),
    )
    .unwrap();
    assert_eq!(only_b["hits"].as_array().unwrap().len(), 1);
    assert_eq!(only_b["hits"][0]["taskId"], f.task_b);
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "正文", "taskId": f.task_b }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "正文", "taskId": 999_999 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND", "{e}");
    assert!(e.to_string().contains("不存在"), "{e}");

    // 无命中 → 空数组，不报错
    let none = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "绝对不存在的词xyz" }),
        Some(&scope_a),
    )
    .unwrap();
    assert!(none["hits"].as_array().unwrap().is_empty());
    assert_eq!(none["truncated"], false);

    // 空/非法参数拒绝
    for bad in [
        json!({}),
        json!({ "query": "" }),
        json!({ "query": "   " }),
        json!({ "query": 123 }),
        json!({ "query": null }),
        json!({ "query": "x", "limit": 0 }),
        json!({ "query": "x", "limit": -1 }),
        json!({ "query": "x", "limit": 51 }),
        json!({ "query": "x", "limit": "5" }),
        json!({ "query": "x", "taskId": 0 }),
        json!({ "query": "x", "taskId": "1" }),
        json!({ "query": "x", "taskId": -3 }),
    ] {
        let e = tools::dispatch_scoped(&f.conn, "search_document_content", &bad, Some(&scope_a)).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "args={bad}: {e}");
    }
    let too_long = "字".repeat(201);
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": too_long }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "INVALID_ARG", "{e}");
}

// ===== 3. compare_versions =====

#[test]
fn ext_compare_versions_counts_sample_and_scope() {
    let f = fixture();
    let scope_a = tasks_scope(vec![f.task_a]);
    let r = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": f.ver_a1, "toVersionId": f.ver_a2 }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(r["counts"]["added"], 1, "{r}");
    assert_eq!(r["counts"]["removed"], 1, "{r}");
    assert_eq!(r["counts"]["modified"], 1, "{r}");
    assert_eq!(r["totalBlocks"], 3);
    assert_eq!(r["truncated"], false);
    assert_eq!(r["diffKind"], "text");
    assert!(!r["fromLabel"].as_str().unwrap().is_empty());
    assert!(!r["toLabel"].as_str().unwrap().is_empty());
    assert!(r["limitations"].as_array().unwrap().is_empty());
    let sample = r["sample"].as_array().unwrap();
    assert_eq!(sample.len(), 3);
    let kinds: Vec<&str> = sample.iter().map(|s| s["type"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"added") && kinds.contains(&"deleted") && kinds.contains(&"modified"), "{kinds:?}");
    // 只给精简 sample，不返回完整 blocks/长文本
    assert!(r.get("blocks").is_none());
    for s in sample {
        for k in ["text", "oldText", "newText"] {
            if let Some(t) = s[k].as_str() {
                assert!(t.chars().count() <= 201, "{k} 应限长：{}", t.chars().count());
            }
        }
    }
    assert!(r.to_string().len() < 4000, "compare 响应不应返回全文");
    // 版本元信息可用于定位
    assert_eq!(r["from"]["taskId"], f.task_a);
    assert_eq!(r["to"]["versionId"], f.ver_a2);

    // 相同版本 → 全 0，空 sample
    let same = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": f.ver_a2, "toVersionId": f.ver_a2 }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(same["counts"], json!({ "added": 0, "removed": 0, "modified": 0 }));
    assert!(same["sample"].as_array().unwrap().is_empty());

    // 范围外（scope=A 时对比 B 的版本）→ 拒绝；混合（A→B）也拒绝
    let e = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": f.ver_b1, "toVersionId": f.ver_b2 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": f.ver_a1, "toVersionId": f.ver_b2 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");

    // 不存在 / 非法参数
    let e = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": 999_999, "toVersionId": f.ver_a2 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND", "{e}");
    assert!(e.to_string().contains("不存在"), "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": f.ver_a1, "toVersionId": 999_999 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND", "{e}");
    for bad in [
        json!({}),
        json!({ "fromVersionId": f.ver_a1 }),
        json!({ "toVersionId": f.ver_a2 }),
        json!({ "fromVersionId": 0, "toVersionId": f.ver_a2 }),
        json!({ "fromVersionId": f.ver_a1, "toVersionId": 0 }),
        json!({ "fromVersionId": "abc", "toVersionId": f.ver_a2 }),
        json!({ "fromVersionId": f.ver_a1, "toVersionId": "x" }),
    ] {
        let e = tools::dispatch_scoped(&f.conn, "compare_versions", &bad, Some(&scope_a)).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "args={bad}: {e}");
    }
}

#[test]
fn ext_compare_versions_caps_sample_for_large_diff() {
    let conn = db::open_in_memory().unwrap();
    let root = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    let snaps = tempdir().unwrap().keep();
    std::fs::create_dir_all(&root).unwrap();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    permission::grant_root(&conn, &root.to_string_lossy(), None, None, None).unwrap();

    let t = task::create_task(
        &conn,
        CreateTaskInput { title: "大差异任务".into(), folder_strategy: Some("auto".into()), ..Default::default() },
    )
    .unwrap()
    .detail
    .task;
    // 20 段，每段只有中间一个字变化 → 高相似度配对为 modified；超过 sample 上限 8
    let tail = "甲".repeat(150);
    let v1: String = (1..=20).map(|i| format!("第{i}段 旧内容 {tail}\n")).collect();
    let v2: String = (1..=20).map(|i| format!("第{i}段 新内容 {tail}\n")).collect();
    let pf = file::create_file(&conn, t.id, Some("01-任务要求"), "big.txt", Some(&v1)).unwrap();
    let doc = pf.document_id.unwrap();
    let abs = PathBuf::from(workspace::primary_for_task(&conn, t.id).unwrap().unwrap().root_path)
        .join(&pf.relative_path);
    write_and_scan(&conn, t.id, &abs, &v2);
    let mut ids: Vec<i64> = version::list_versions(&conn, doc, Some("snapshot"))
        .unwrap()
        .iter()
        .map(|v| v.id)
        .collect();
    ids.sort_unstable();
    assert_eq!(ids.len(), 2);

    let r = tools::dispatch(&conn, "compare_versions", &json!({ "fromVersionId": ids[0], "toVersionId": ids[1] })).unwrap();
    assert_eq!(r["sample"].as_array().unwrap().len(), 8, "sample 最多 8 项：{r}");
    assert_eq!(r["truncated"], true);
    assert_eq!(r["totalBlocks"], 20);
    let sum = r["counts"]["added"].as_u64().unwrap()
        + r["counts"]["removed"].as_u64().unwrap()
        + r["counts"]["modified"].as_u64().unwrap();
    assert_eq!(sum, 20);
    assert!(
        r["limitations"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().contains("sample")),
        "截断时应说明 limitations：{r}"
    );
    for s in r["sample"].as_array().unwrap() {
        for k in ["text", "oldText", "newText"] {
            if let Some(t) = s[k].as_str() {
                assert!(t.chars().count() <= 201, "文本应限长：{}", t.chars().count());
            }
        }
    }
    assert!(r.to_string().chars().count() < 4000, "大 diff 也只返回精简 sample");
}

// ===== 4. get_task_progress / get_task_history / get_pending_tasks =====

#[test]
fn ext_task_progress_history_pending_scoped_and_validated() {
    let f = fixture();
    let scope_a = tasks_scope(vec![f.task_a]);

    // ---- get_task_progress：列表（scope=A 仅 A）----
    let list_a = tools::dispatch_scoped(&f.conn, "get_task_progress", &json!({}), Some(&scope_a)).unwrap();
    assert_eq!(ids_of(&list_a, "tasks"), vec![f.task_a]);
    assert_eq!(list_a["total"], 1);
    assert_eq!(list_a["truncated"], false);
    let ta = &list_a["tasks"][0];
    assert_eq!(ta["title"], "任务A 预算报告");
    assert_eq!(ta["status"], "待办");
    assert_eq!(ta["progress"], 0);
    assert_eq!(ta["startAt"], "2019-12-01");
    assert_eq!(ta["dueAt"], "2020-01-01");
    assert_eq!(ta["overdue"], true);
    assert!(!ta["code"].as_str().unwrap().is_empty());
    assert!(ta["priority"].is_string());
    assert!(ta.get("id").is_some() && ta.get("topicId").is_some() && ta.get("updatedAt").is_some());

    // 不传 scope：范围内含已完成/已取消（进度列表含全部状态，由 pending 负责过滤）
    let all = tools::dispatch(&f.conn, "get_task_progress", &json!({})).unwrap();
    assert_eq!(all["total"], 5, "{all}");
    let all_ids = ids_of(&all, "tasks");
    for id in [f.task_a, f.task_b, f.task_c, f.task_done, f.task_canceled] {
        assert!(all_ids.contains(&id), "列表应含 {id}：{all_ids:?}");
    }

    // 单个任务：范围内正常；范围外/不存在/非法拒绝
    let one = tools::dispatch_scoped(
        &f.conn,
        "get_task_progress",
        &json!({ "taskId": f.task_a }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(one["task"]["id"], f.task_a);
    assert_eq!(one["task"]["code"], ta["code"]);
    assert_eq!(one["task"]["status"], "待办");
    assert_eq!(one["task"]["progress"], 0);
    assert_eq!(one["task"]["dueAt"], "2020-01-01");
    assert_eq!(one["task"]["startAt"], "2019-12-01");
    assert_eq!(one["task"]["overdue"], true);
    assert!(one["subtasks"].as_array().unwrap().is_empty());
    assert_eq!(one["subtaskTotal"], 0);
    assert_eq!(one["subtasksTruncated"], false);
    assert!(one["today"].as_str().unwrap().len() == 10);

    let e = tools::dispatch_scoped(
        &f.conn,
        "get_task_progress",
        &json!({ "taskId": f.task_b }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "get_task_progress",
        &json!({ "taskId": f.task_done }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "get_task_progress",
        &json!({ "taskId": 999_999 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND", "{e}");
    assert!(e.to_string().contains("不存在"), "{e}");
    for bad in [json!({ "taskId": 0 }), json!({ "taskId": -1 }), json!({ "taskId": "abc" }), json!({ "taskId": "1" })] {
        let e = tools::dispatch_scoped(&f.conn, "get_task_progress", &bad, Some(&scope_a)).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "args={bad}: {e}");
    }

    // ---- get_pending_tasks ----
    let pending = tools::dispatch(&f.conn, "get_pending_tasks", &json!({})).unwrap();
    assert_eq!(ids_of(&pending, "tasks"), vec![f.task_a, f.task_b, f.task_c], "按 dueAt 升序、无 dueAt 置后：{pending}");
    assert_eq!(pending["total"], 3);
    assert_eq!(pending["overdueOnly"], false);
    assert_eq!(pending["truncated"], false);
    assert_eq!(pending["tasks"][0]["overdue"], true);
    assert_eq!(pending["tasks"][1]["overdue"], false);
    assert_eq!(pending["tasks"][1]["dueAt"], "2099-01-01");

    let overdue = tools::dispatch(&f.conn, "get_pending_tasks", &json!({ "overdueOnly": true })).unwrap();
    assert_eq!(ids_of(&overdue, "tasks"), vec![f.task_a]);

    // scope 过滤：只 A；含已完成/已取消的范围也只返回未完成
    let pending_a = tools::dispatch_scoped(&f.conn, "get_pending_tasks", &json!({}), Some(&scope_a)).unwrap();
    assert_eq!(ids_of(&pending_a, "tasks"), vec![f.task_a]);
    let pending_mixed = tools::dispatch_scoped(
        &f.conn,
        "get_pending_tasks",
        &json!({}),
        Some(&tasks_scope(vec![f.task_a, f.task_done, f.task_canceled])),
    )
    .unwrap();
    assert_eq!(ids_of(&pending_mixed, "tasks"), vec![f.task_a]);
    let pending_b = tools::dispatch_scoped(
        &f.conn,
        "get_pending_tasks",
        &json!({ "overdueOnly": true }),
        Some(&tasks_scope(vec![f.task_b])),
    )
    .unwrap();
    assert!(pending_b["tasks"].as_array().unwrap().is_empty(), "B 未超期：{pending_b}");

    for bad in [json!({ "overdueOnly": "yes" }), json!({ "overdueOnly": 1 }), json!({ "overdueOnly": [] })] {
        let e = tools::dispatch_scoped(&f.conn, "get_pending_tasks", &bad, Some(&scope_a)).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "args={bad}: {e}");
    }

    // ---- get_task_history ----
    let hist = tools::dispatch_scoped(
        &f.conn,
        "get_task_history",
        &json!({ "taskId": f.task_a }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(hist["task"]["id"], f.task_a);
    assert_eq!(hist["task"]["title"], "任务A 预算报告");
    assert_eq!(hist["task"]["status"], "待办");
    assert_eq!(hist["activityTotal"], 4, "创建 + 3 条手动记录：{hist}");
    let acts = hist["activity"].as_array().unwrap();
    assert_eq!(acts.len(), 4);
    assert_eq!(acts[0]["content"], "已确认字段", "最近记录在前：{acts:?}");
    assert_eq!(acts[0]["action"], "手动记录");
    // 超长正文被截断到 300 字符 + 省略号
    let long_act = acts.iter().find(|a| a["summary"] == "长内容记录").unwrap();
    let long_content = long_act["content"].as_str().unwrap();
    assert_eq!(long_content.chars().count(), 301, "{long_content}");
    assert!(long_content.ends_with('…'));
    assert!(acts.iter().any(|a| a["summary"] == "预算初稿摘要"), "{acts:?}");
    assert!(acts.iter().any(|a| a["action"] == "创建"), "{acts:?}");
    assert_eq!(hist["activityTruncated"], false);
    assert_eq!(hist["truncated"], true, "正文截断也应标记 truncated");

    // 任务 A 的全部文档版本：a.txt 两次快照 + 一个关键版本，notes.md/more.txt 各一次快照
    assert_eq!(hist["versionsTotal"], 5, "{hist}");
    let vers = hist["versions"].as_array().unwrap();
    assert_eq!(vers.len(), 5);
    assert!(vers.iter().any(|v| v["label"] == "定稿V1" && v["kind"] == "business"), "{vers:?}");
    assert!(vers.iter().any(|v| v["kind"] == "snapshot"));
    assert_eq!(hist["versionsTruncated"], false);

    assert_eq!(hist["resultsTotal"], 1, "{hist}");
    let results = hist["results"].as_array().unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["name"], "预算报告定稿");
    assert_eq!(results[0]["resultType"], "报告");
    assert_eq!(results[0]["versionId"], f.biz_a);
    assert_eq!(results[0]["versionLabel"], "定稿V1");
    assert_eq!(hist["resultsTruncated"], false);

    // 范围外 / 不存在 / 非法
    let e = tools::dispatch_scoped(
        &f.conn,
        "get_task_history",
        &json!({ "taskId": f.task_b }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "get_task_history",
        &json!({ "taskId": 999_999 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND", "{e}");
    for bad in [json!({}), json!({ "taskId": 0 }), json!({ "taskId": "abc" })] {
        let e = tools::dispatch_scoped(&f.conn, "get_task_history", &bad, Some(&scope_a)).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "args={bad}: {e}");
    }
}

// ===== 5. 全局授权 ∩ 会话范围：未授权任务对新工具一律不可见 =====

#[test]
fn ext_extended_tools_respect_global_authorization_intersection() {
    let f = fixture();
    // 未授权任务（工作目录在 grant 根之外）
    let outside_root = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    std::fs::create_dir_all(&outside_root).unwrap();
    let t_out = task::create_task(
        &f.conn,
        CreateTaskInput { title: "未授权任务".into(), folder_strategy: Some("none".into()), due_at: Some("2020-05-05".into()), ..Default::default() },
    )
    .unwrap()
    .detail
    .task
    .id;
    workspace::bind_workspace(&f.conn, t_out, &outside_root.to_string_lossy()).unwrap();
    let pf_out = file::create_file(&f.conn, t_out, Some("01-任务要求"), "secret.txt", Some("绝密 预算报告 不可泄露")).unwrap();
    let doc_out = pf_out.document_id.unwrap();
    let ver_out = version::list_versions(&f.conn, doc_out, None).unwrap()[0].id;

    // 即使 scope 显式包含未授权任务，也不得放大全局授权
    let scope_with_out = tasks_scope(vec![f.task_a, t_out]);

    // search：只出 A，不出未授权任务（正文/关键词）
    let r = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "预算报告" }),
        Some(&scope_with_out),
    )
    .unwrap();
    assert_eq!(r["hits"].as_array().unwrap().len(), 1, "{r}");
    assert_eq!(r["hits"][0]["taskId"], f.task_a);
    assert!(!r.to_string().contains("secret"), "未授权路径/内容不得泄露：{r}");
    // 未授权任务即使不带 scope（沿用全局授权）也不可见
    let all = tools::dispatch(&f.conn, "search_document_content", &json!({ "query": "绝密" })).unwrap();
    assert!(all["hits"].as_array().unwrap().is_empty(), "{all}");
    // 显式 taskId=未授权任务 → 拒绝（未授权）
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "预算报告", "taskId": t_out }),
        Some(&scope_with_out),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("授权"), "{e}");

    // 列表类：进度/待办都不含未授权任务
    let prog = tools::dispatch_scoped(&f.conn, "get_task_progress", &json!({}), Some(&scope_with_out)).unwrap();
    assert_eq!(ids_of(&prog, "tasks"), vec![f.task_a]);
    let pending = tools::dispatch_scoped(&f.conn, "get_pending_tasks", &json!({}), Some(&scope_with_out)).unwrap();
    assert_eq!(ids_of(&pending, "tasks"), vec![f.task_a]);
    let e = tools::dispatch_scoped(&f.conn, "get_task_progress", &json!({ "taskId": t_out }), Some(&scope_with_out)).unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("授权"), "{e}");

    // 历史 / 版本对比：未授权任务 → 拒绝（授权文案）
    let e = tools::dispatch_scoped(&f.conn, "get_task_history", &json!({ "taskId": t_out }), Some(&scope_with_out)).unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("授权"), "{e}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "compare_versions",
        &json!({ "fromVersionId": ver_out, "toVersionId": ver_out }),
        Some(&scope_with_out),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("授权"), "{e}");

    // 相似文档：未授权 fileId 作基准 → 拒绝；范围内基准不会命中未授权文件
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "fileId": pf_out.id }),
        Some(&scope_with_out),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("授权"), "{e}");
    let sim = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "query": "预算报告" }),
        Some(&scope_with_out),
    )
    .unwrap();
    assert!(sim["candidates"].as_array().unwrap().iter().all(|c| c["taskId"] == f.task_a), "{sim}");
    assert!(!sim.to_string().contains("secret"), "未授权路径不得出现在候选中：{sim}");
}

// ===== 6. search_similar_documents =====

#[test]
fn ext_search_similar_documents_scoped_and_validated() {
    let f = fixture();
    let scope_a = tasks_scope(vec![f.task_a]);

    // fileId（A 的 a.txt）为基准：仅 A 范围 → 候选只可能是 A 的其它文件（非自身），且不含基准本身
    let sim = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "fileId": f.pf_a }),
        Some(&scope_a),
    )
    .unwrap();
    let cands = sim["candidates"].as_array().unwrap();
    assert!(cands.iter().all(|c| c["fileId"] != f.pf_a), "不应包含基准文件自身：{sim}");
    assert!(cands.iter().all(|c| c["taskId"] == f.task_a), "scope=A 候选只应来自 A：{sim}");
    for c in cands {
        assert!(c["score"].as_f64().unwrap() > 0.0);
        assert!(c["name"].is_string() && c["path"].is_string() && c["title"].is_string());
        assert!(c.get("snippet").is_none() && c.get("content").is_none(), "候选不应返回正文");
    }
    // 不传 scope：可跨任务命中 B（同为“预算报告/正文”主题）
    let all = tools::dispatch(
        &f.conn,
        "search_similar_documents",
        &json!({ "fileId": f.pf_a }),
    )
    .unwrap();
    assert!(all["candidates"].as_array().unwrap().iter().any(|c| c["taskId"] == f.task_b), "{all}");

    // 仅 query：按关键词找相关文档；scope=A 时 B/C 不出现
    let by_query = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "query": "预算报告" }),
        Some(&scope_a),
    )
    .unwrap();
    let q_cands = by_query["candidates"].as_array().unwrap();
    assert!(!q_cands.is_empty(), "{by_query}");
    assert!(q_cands.iter().all(|c| c["taskId"] == f.task_a), "{by_query}");
    assert!(q_cands.iter().any(|c| c["fileId"] == f.pf_a), "{by_query}");
    // limit=1 → 截断标记
    let limited = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "query": "检索关键字", "limit": 1 }),
        Some(&scope_a),
    )
    .unwrap();
    assert_eq!(limited["candidates"].as_array().unwrap().len(), 1);
    assert_eq!(limited["truncated"], true);

    // 范围外 fileId
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "fileId": f.pf_b }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");
    // 不存在 / 非法
    let e = tools::dispatch_scoped(
        &f.conn,
        "search_similar_documents",
        &json!({ "fileId": 999_999 }),
        Some(&scope_a),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "NOT_FOUND", "{e}");
    for bad in [
        json!({}),
        json!({ "query": "" }),
        json!({ "query": "   " }),
        json!({ "query": 12 }),
        json!({ "fileId": 0 }),
        json!({ "query": "x", "limit": 0 }),
        json!({ "query": "x", "limit": 21 }),
        json!({ "query": "x", "limit": "2" }),
    ] {
        let e = tools::dispatch_scoped(&f.conn, "search_similar_documents", &bad, Some(&scope_a)).unwrap_err();
        assert_eq!(e.error_code(), "INVALID_ARG", "args={bad}: {e}");
    }
}

#[test]
fn content_search_respects_subdirectory_scope_and_live_index() {
    let f = fixture();
    let workspace = workspace::primary_for_task(&f.conn, f.task_a).unwrap().unwrap();
    let file_a = PathBuf::from(workspace.root_path).join("01-任务要求/a.txt");
    let scope = ChatScope {
        kind: "paths".into(),
        paths: Some(vec![file_a.parent().unwrap().to_string_lossy().into_owned()]),
        ..Default::default()
    };
    let query = |needle: &str| tools::dispatch_scoped(
        &f.conn, "search_document_content", &json!({ "query": needle }), Some(&scope),
    ).unwrap();
    assert!(query("检索关键字")["hits"].as_array().unwrap().is_empty());
    let first = query("预算报告");
    assert_eq!(first["hits"][0]["versionId"], f.biz_a);
    assert!(first["hits"][0]["locator"].as_str().unwrap().contains("正文第"));
    write_and_scan(&f.conn, f.task_a, &file_a, "跨平台索引更新校验");
    assert!(query("预算报告")["hits"].as_array().unwrap().is_empty());
    assert_eq!(query("索引更新")["hits"].as_array().unwrap().len(), 1);
    std::fs::remove_file(&file_a).unwrap();
    let mut progress = |_: Progress| {};
    file::scan_workspace_sync(&f.conn, f.task_a, &mut progress, &|| false).unwrap();
    assert!(query("索引更新")["hits"].as_array().unwrap().is_empty());
}

#[test]
fn text_pdf_is_searchable_with_a_version_reference() {
    // Minimal one-page PDF with an embedded text operation and a standard font.
    let stream = "BT /F1 14 Tf 50 100 Td (Xingji PDF evidence) Tj ET";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"));

    let f = fixture();
    let workspace = workspace::primary_for_task(&f.conn, f.task_a).unwrap().unwrap();
    let abs = PathBuf::from(workspace.root_path).join("PDF 证据.pdf");
    std::fs::write(abs, pdf).unwrap();
    let mut progress = |_: Progress| {};
    file::scan_workspace_sync(&f.conn, f.task_a, &mut progress, &|| false).unwrap();
    let result = tools::dispatch(
        &f.conn, "search_document_content", &json!({ "query": "PDF evidence", "taskId": f.task_a }),
    ).unwrap();
    assert_eq!(result["hits"].as_array().unwrap().len(), 1, "{result}");
    assert_eq!(result["hits"][0]["name"], "PDF 证据.pdf");
    assert!(result["hits"][0]["versionId"].is_number());
}
