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
