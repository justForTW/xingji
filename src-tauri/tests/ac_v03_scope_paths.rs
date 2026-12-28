//! v0.5.2（task-61）文件级会话范围验收：
//! 同一任务下的两个文件 A/B，scope = `{ kind: "paths", paths: [A 的绝对路径] }`：
//! 1) read_file 只允许 A，同任务的 B 仍被 PERMISSION 拒绝（不会按任务粒度放行）；
//! 2) search_document_content 只命中 A，不命中 B；
//! 3) 任务查询仍可见所属任务（task_touches_paths：任务工作目录与范围路径有交集）；
//! 4) 显式空 paths scope fail-closed：不能读取、搜索无命中、任务不可见。

use serde_json::{json, Value};
use std::path::PathBuf;
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{ChatScope, CreateTaskInput};
use xingji_lib::services::{config, file, permission, task, tools, workspace};
use xingji_lib::Connection;

struct Fixture {
    conn: Connection,
    task_id: i64,
    file_a: PathBuf,
    file_b: PathBuf,
}

fn paths_scope(paths: Vec<String>) -> ChatScope {
    ChatScope { kind: "paths".into(), paths: Some(paths), ..Default::default() }
}

fn task_ids_of(v: &Value) -> Vec<i64> {
    v["tasks"].as_array().unwrap().iter().filter_map(|t| t["id"].as_i64()).collect()
}

fn fixture() -> Fixture {
    let conn = db::open_in_memory().unwrap();
    let base = std::fs::canonicalize(tempdir().unwrap().keep()).unwrap();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &base.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();

    let ws = base.join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let task_id = task::create_task(
        &conn,
        CreateTaskInput {
            title: "文件级范围任务".into(),
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task
    .id;
    workspace::bind_workspace(&conn, task_id, &ws.to_string_lossy()).unwrap();
    permission::grant_root(&conn, &base.to_string_lossy(), None, None, None).unwrap();

    // 同一任务的两个文件，正文含同一检索词（验证仅 A 命中）。
    let pf_a = file::create_file(
        &conn,
        task_id,
        Some("01-任务要求"),
        "A-范围文件.txt",
        Some("范围关键词 scopeonly 只应命中 A 的正文\n第二行"),
    )
    .unwrap();
    let pf_b = file::create_file(
        &conn,
        task_id,
        Some("02-参考资料"),
        "B-范围外文件.txt",
        Some("范围关键词 scopeonly 也出现在 B 的正文\n第二行"),
    )
    .unwrap();
    let root = PathBuf::from(workspace::primary_for_task(&conn, task_id).unwrap().unwrap().root_path);
    Fixture {
        conn,
        task_id,
        file_a: root.join(&pf_a.relative_path),
        file_b: root.join(&pf_b.relative_path),
    }
}

#[test]
fn file_path_scope_allows_only_the_selected_file_for_read_and_search() {
    let f = fixture();
    let scope = paths_scope(vec![f.file_a.to_string_lossy().into_owned()]);

    // read_file：A 成功
    let r = tools::dispatch_scoped(
        &f.conn,
        "read_file",
        &json!({ "path": f.file_a.to_string_lossy() }),
        Some(&scope),
    )
    .unwrap();
    assert!(r["content"].as_str().unwrap().contains("范围关键词"), "{r}");

    // read_file：同一任务下的 B 不在文件级范围 → PERMISSION（会话范围）
    let e = tools::dispatch_scoped(
        &f.conn,
        "read_file",
        &json!({ "path": f.file_b.to_string_lossy() }),
        Some(&scope),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    assert!(e.to_string().contains("会话范围"), "{e}");

    // search_document_content：只命中 A，不命中 B
    let hits = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "范围关键词" }),
        Some(&scope),
    )
    .unwrap();
    let arr = hits["hits"].as_array().unwrap();
    assert_eq!(arr.len(), 1, "{hits}");
    assert_eq!(arr[0]["name"], "A-范围文件.txt", "{hits}");
    assert_eq!(arr[0]["taskId"], f.task_id, "{hits}");
    assert!(arr[0]["path"].as_str().unwrap().ends_with("A-范围文件.txt"), "{hits}");
    assert!(
        !hits.to_string().contains("B-范围外文件.txt"),
        "搜索不应带出同任务的 B 文件：{hits}"
    );

    // 不传 scope（沿用全局授权）时两个文件均可读、搜索均可命中：证明差异来自文件级 scope。
    assert!(tools::dispatch(&f.conn, "read_file", &json!({ "path": f.file_b.to_string_lossy() })).is_ok());
    let all_hits = tools::dispatch(&f.conn, "search_document_content", &json!({ "query": "范围关键词" })).unwrap();
    assert_eq!(all_hits["hits"].as_array().unwrap().len(), 2, "{all_hits}");
}

#[test]
fn file_path_scope_keeps_task_visible_and_empty_paths_fail_closed() {
    let f = fixture();
    let scope = paths_scope(vec![f.file_a.to_string_lossy().into_owned()]);

    // 任务查询仍可见所属任务（工作目录包含范围路径 → task_touches_paths）
    let t = tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&scope)).unwrap();
    assert_eq!(task_ids_of(&t), vec![f.task_id], "{t}");
    let progress = tools::dispatch_scoped(
        &f.conn,
        "get_task_progress",
        &json!({ "taskId": f.task_id }),
        Some(&scope),
    )
    .unwrap();
    assert_eq!(progress["task"]["id"], f.task_id, "{progress}");

    // 显式空 paths scope：fail-closed（不能读取、搜索无命中、任务不可见）
    let empty = paths_scope(vec![]);
    let e = tools::dispatch_scoped(
        &f.conn,
        "read_file",
        &json!({ "path": f.file_a.to_string_lossy() }),
        Some(&empty),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
    let hits = tools::dispatch_scoped(
        &f.conn,
        "search_document_content",
        &json!({ "query": "范围关键词" }),
        Some(&empty),
    )
    .unwrap();
    assert!(hits["hits"].as_array().unwrap().is_empty(), "{hits}");
    let t = tools::dispatch_scoped(&f.conn, "query_tasks", &json!({}), Some(&empty)).unwrap();
    assert!(task_ids_of(&t).is_empty(), "{t}");
    let e = tools::dispatch_scoped(
        &f.conn,
        "get_task_progress",
        &json!({ "taskId": f.task_id }),
        Some(&empty),
    )
    .unwrap_err();
    assert_eq!(e.error_code(), "PERMISSION", "{e}");
}
