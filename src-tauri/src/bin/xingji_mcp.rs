//! 行迹受控只读业务工具 MCP server（stdio）。
//! 由 DSH 载体经 dsh-mcp-client(stdio) 拉起；每次 tools/call 经独立权限层
//! （permission::check_path / 授权范围隔离），禁 Shell/联网/写入。失败关闭。
//! 通过环境变量 XINGJI_DB_PATH 指定主 SQLite 库（WAL，独立连接读 access_grant）。
//! 通过环境变量 XINGJI_CHAT_SCOPE 接收本轮有效会话范围（ChatScope JSON），
//! 工具执行按 全局授权 ∩ 会话范围 过滤；范围解析失败即启动失败（fail-closed）。

use serde_json::{json, Value};
use std::io::{BufRead, Write};
use xingji_lib::db;
use xingji_lib::models::ChatScope;
use xingji_lib::services::permission::ScopeFilter;
use xingji_lib::services::{chat, tools};

fn tool_defs() -> Value {
    json!([
        {
            "name": "list_dir",
            "description": "列出目录内的文件/子目录名（只读）。path 须在全局授权根内且在当前会话范围内。",
            "inputSchema": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] }
        },
        {
            "name": "search_files",
            "description": "在授权且会话范围内的目录内按文件名搜索（只读）。",
            "inputSchema": { "type": "object", "properties": { "path": { "type": "string" }, "query": { "type": "string" } }, "required": ["path"] }
        },
        {
            "name": "read_file",
            "description": "读取并解析授权文件正文（只读）：txt/md/csv/json 原文，DOCX/XLSX/PPTX 正文；PDF 暂不支持正文提取（返回 note 说明）；图片等二进制返回 binary=true。",
            "inputSchema": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] }
        },
        {
            "name": "query_tasks",
            "description": "查询授权且会话范围内的工作任务（只读）。",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "read_versions",
            "description": "读取授权且会话范围内文档的版本链（只读）。",
            "inputSchema": { "type": "object", "properties": { "documentId": { "type": "integer" } }, "required": ["documentId"] }
        },
        {
            "name": "query_summaries",
            "description": "查询授权且会话范围内的变更/周期总结（只读）。",
            "inputSchema": { "type": "object", "properties": { "documentId": { "type": "integer" } } }
        },
        {
            "name": "search_document_content",
            "description": "在授权且会话范围内的文档正文中搜索关键词（只读，大小写不敏感）。返回命中 [{fileId, documentId, taskId, title, name, path, snippet}] 与 truncated；snippet 约 300 字符内，最多扫描 500 个活跃文件。query 不能为空（最长 200 字符）；可用 taskId 限定任务（须在范围内），limit 默认 10、最大 50。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "minLength": 1, "description": "搜索关键词（非空，最长 200 字符）" },
                    "taskId": { "type": "integer", "minimum": 1, "description": "可选：仅搜索该任务（须在授权且会话范围内）" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "最多返回条数，默认 10" }
                },
                "required": ["query"]
            }
        },
        {
            "name": "compare_versions",
            "description": "对比两个文档版本（只读）：返回 fromLabel/toLabel、counts{added,removed,modified}、精简 sample（最多 8 项、每段最多 200 字符）、limitations 与 truncated，不返回全文。两个版本所属任务都须在授权且会话范围内。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fromVersionId": { "type": "integer", "minimum": 1 },
                    "toVersionId": { "type": "integer", "minimum": 1 }
                },
                "required": ["fromVersionId", "toVersionId"]
            }
        },
        {
            "name": "get_task_progress",
            "description": "任务进度摘要（只读）：传 taskId 返回 {task, subtasks, subtaskTotal, subtasksTruncated, today}，其中 task 含 code/title/status/progress/dueAt/startAt/overdue 等（任务须在授权且会话范围内）；不传 taskId 返回范围内任务列表（最多 100 条）。",
            "inputSchema": {
                "type": "object",
                "properties": { "taskId": { "type": "integer", "minimum": 1 } }
            }
        },
        {
            "name": "get_task_history",
            "description": "任务办理历史（只读）：返回该任务（须在授权且会话范围内）最近 10 条 activity（正文限长）、版本摘要与成果摘要（各最多 10 条），附总数与 truncated。",
            "inputSchema": {
                "type": "object",
                "properties": { "taskId": { "type": "integer", "minimum": 1 } },
                "required": ["taskId"]
            }
        },
        {
            "name": "get_pending_tasks",
            "description": "未完成任务列表（只读）：返回授权且会话范围内非「已完成/已取消」的任务，按 dueAt 升序（无 dueAt 置后），最多 100 条。overdueOnly=true 仅返回已超期任务。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "overdueOnly": { "type": "boolean", "description": "仅返回已超期任务，默认 false" }
                }
            }
        },
        {
            "name": "search_similar_documents",
            "description": "按名称/正文相似度查找候选文档（只读，字符 bigram 相似度）：提供 fileId 时以该文件为基准（须在授权且会话范围内），或提供 query 文本；均提供时合并。返回精简候选 [{fileId, documentId, taskId, title, name, path, score}]，不含正文。limit 默认 5、最大 20。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fileId": { "type": "integer", "minimum": 1 },
                    "query": { "type": "string", "minLength": 1 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
                },
                "anyOf": [
                    { "required": ["fileId"] },
                    { "required": ["query"] }
                ]
            }
        }
    ])
}

fn handle_call(conn: &rusqlite::Connection, params: &Value, scope: Option<&ChatScope>) -> Value {
    let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
    match tools::dispatch_scoped(conn, name, &args, scope) {
        Ok(result) => json!({
            "content": [{ "type": "text", "text": result.to_string() }],
            "isError": false
        }),
        Err(e) => json!({
            "content": [{ "type": "text", "text": format!("拒绝或失败：{e}") }],
            "isError": true
        }),
    }
}

fn main() {
    let db_path = match std::env::var("XINGJI_DB_PATH") {
        Ok(p) if !p.is_empty() => p,
        _ => {
            eprintln!("xingji-mcp: XINGJI_DB_PATH 未设置（失败关闭）");
            std::process::exit(1);
        }
    };
    let conn = match db::open(std::path::Path::new(&db_path)) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("xingji-mcp: 打开数据库失败（失败关闭）：{e}");
            std::process::exit(1);
        }
    };
    // 会话范围：未设置 → 沿用全局授权；非法 JSON / 未知范围类型 → 直接失败关闭。
    let scope = match tools::parse_scope_env(std::env::var(chat::CHAT_SCOPE_ENV).ok().as_deref()) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("xingji-mcp: 会话范围解析失败（失败关闭）：{e}");
            std::process::exit(1);
        }
    };
    if let Err(e) = ScopeFilter::from_scope(&conn, scope.as_ref()) {
        eprintln!("xingji-mcp: 会话范围无效（失败关闭）：{e}");
        std::process::exit(1);
    }

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let id = msg.get("id").cloned();
        let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

        // 通知（无 id）不回包
        let result: Option<Value> = match method {
            "initialize" => Some(json!({
                "protocolVersion": params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("2024-11-05"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "xingji-mcp", "version": "0.1.0" }
            })),
            "ping" => Some(json!({})),
            "tools/list" => Some(json!({ "tools": tool_defs() })),
            "tools/call" => Some(handle_call(&conn, &params, scope.as_ref())),
            _ => None,
        };

        let Some(id) = id else { continue };
        let response = match result {
            Some(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            None => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("method not found: {method}") } }),
        };
        if writeln!(stdout, "{}", response).is_err() {
            break;
        }
        let _ = stdout.flush();
    }
}
