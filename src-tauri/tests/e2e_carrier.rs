//! S4c 真实载体 E2E（Rust ProcessCarrier 直驱）：npm-vendor 载体 + mock OpenAI + Rust MCP 桥接。
//! 默认 #[ignore]（需真实载体/二进制，避免并行 cargo test 拉起子进程）；显式运行：
//!   cargo test --test e2e_carrier -- --ignored
//! 证明 Rust 适配器协议对齐 + MCP 受控工具 + 权限层真实链路。

use std::process::{Command, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::services::{harness, permission};
use xingji_lib::services::harness::Carrier;

fn workspace_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

#[test]
#[ignore]
fn real_carrier_mcp_e2e() {
    let root = workspace_root();
    let wrapper = root.join("spikes/harness-packaging/dsh-node-wrapper");
    let mcp_bin = root.join("src-tauri/target/debug/xingji-mcp");
    let mock = root.join("spikes/harness/mock_openai_server.py");
    let python = root.join("spikes/harness/.venv/bin/python3");
    if !wrapper.exists() || !mcp_bin.exists() || !python.exists() {
        eprintln!("skip: 载体/MCP/python 缺失");
        return;
    }

    let granted = tempdir().unwrap();
    std::fs::write(granted.path().join("alpha.txt"), "A").unwrap();
    let dbdir = tempdir().unwrap();
    let db_path = dbdir.path().join("e2e.db");
    {
        let conn = db::open(&db_path).unwrap();
        permission::grant_root(&conn, &granted.path().to_string_lossy(), None, None, None).unwrap();
    }

    let port = 8791u16;
    let mut mock_proc = Command::new(&python)
        .arg(&mock)
        .arg(port.to_string())
        .env("MOCK_TOOL", "mcp__business__list_dir")
        .env("MOCK_TOOL_ARGS", format!("{{\"path\": \"{}\"}}", granted.path().display()))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(800));

    let home = dbdir.path().join("dsh-home");
    let patches = harness::build_controlled_patches(
        &home.to_string_lossy(),
        &mcp_bin.to_string_lossy(),
        &db_path.to_string_lossy(),
        "mock",
        &format!("http://127.0.0.1:{port}/v1"),
        "mock-model",
        "XINGJI_LLM_API_KEY",
    )
    .unwrap();
    let patches2 = patches.clone();
    let config = harness::CarrierConfig {
        wrapper_path: wrapper.to_string_lossy().into_owned(),
        profile: "sdk-minimal".into(),
        home: home.to_string_lossy().into_owned(),
        cwd: dbdir.path().to_string_lossy().into_owned(),
        provider: "mock".into(),
        model: "mock-model".into(),
        max_tokens: 512,
        patches,
        env: vec![("XINGJI_LLM_API_KEY".into(), "sk-mock".into())],
    };
    // v0.5.2 回归：第二轮换新载体进程续聊同一已持久化会话（旧实现直接 session/query 会报
    // `session "e2e-rust-001" already exists`；修复为 prompt 前先 session/resume）。
    let wrapper2 = wrapper.to_string_lossy().into_owned();
    let home2 = home.to_string_lossy().into_owned();
    let dbdir2 = dbdir.path().to_string_lossy().into_owned();
    let flag = Arc::new(AtomicBool::new(false));
    let mut carrier = harness::ProcessCarrier::new(config, flag.clone());
    let boot = carrier.boot();
    if let Err(e) = boot {
        let _ = mock_proc.kill();
        panic!("carrier boot 失败：{e}");
    }
    carrier.prompt("e2e-rust-001", "列出目录内容。").unwrap();

    let mut final_text = String::new();
    let mut saw_tool = false;
    let mut saw_message = false;
    loop {
        match carrier.next_event().unwrap() {
            Some(harness::CarrierEvent::ToolCall { .. }) => saw_tool = true,
            Some(harness::CarrierEvent::Message { .. }) => saw_message = true,
            Some(harness::CarrierEvent::Done { final_response }) => {
                final_text = final_response;
                break;
            }
            Some(_) => {}
            None => break,
        }
    }
    // 第一轮结束 → 丢弃载体（模拟应用下一轮重新 spawn 载体进程）
    drop(carrier);
    let config2 = harness::CarrierConfig {
        wrapper_path: wrapper2,
        profile: "sdk-minimal".into(),
        home: home2,
        cwd: dbdir2,
        provider: "mock".into(),
        model: "mock-model".into(),
        max_tokens: 512,
        patches: patches2,
        env: vec![("XINGJI_LLM_API_KEY".into(), "sk-mock".into())],
    };
    let flag2 = Arc::new(AtomicBool::new(false));
    let mut carrier2 = harness::ProcessCarrier::new(config2, flag2);
    carrier2.boot().expect("第二轮 carrier boot 应成功");
    carrier2
        .prompt("e2e-rust-001", "第二轮：继续。")
        .expect("已持久化会话续聊不得报 session already exists（应先 session/resume）");
    let mut second_text = String::new();
    let mut second_done = false;
    loop {
        match carrier2.next_event().unwrap() {
            Some(harness::CarrierEvent::Message { content, .. }) => second_text = content,
            Some(harness::CarrierEvent::Done { final_response }) => {
                second_done = true;
                if second_text.is_empty() {
                    second_text = final_response;
                }
                break;
            }
            Some(_) => {}
            None => break,
        }
    }
    let _ = mock_proc.kill();
    let _ = mock_proc.wait();

    assert!(saw_tool, "应观察到 MCP 工具调用");
    assert!(saw_message, "应观察到 assistant 消息");
    assert!(final_text.contains("alpha.txt"), "final 应回显授权目录内容：{final_text}");
    assert!(second_done, "第二轮应正常完成（resume 后 query）");
    assert!(!second_text.is_empty(), "第二轮应有回答：{second_text}");
}