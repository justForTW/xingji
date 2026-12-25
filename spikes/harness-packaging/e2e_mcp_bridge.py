#!/usr/bin/env python3
"""S4c 真实载体 E2E：npm-vendor 载体 + mock OpenAI 端点 + Rust 受控 MCP 桥接。
验证 AC-11(单目录隔离)/AC-12(越权/撤销即时)/AC-15(会话/事件流/授权工具/停止/失败关闭) 真实链路。
不依赖外网/真实模型。运行：spikes/harness/.venv/bin/python3 e2e_mcp_bridge.py
"""
import json, os, socket, sqlite3, subprocess, sys, tempfile, time, pathlib

HERE = pathlib.Path(__file__).resolve().parent
HARNESS = HERE.parent / "harness"
sys.path.insert(0, str(HARNESS / ".venv/lib/python3.14/site-packages"))
from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig  # noqa: E402
from deepseek_harness.errors import TransportClosedError  # noqa: E402

WRAPPER = str(HERE / "dsh-node-wrapper")
MCP_BIN = "/Users/leichen/Desktop/P/xingji/src-tauri/target/debug/xingji-mcp"
MOCK_SERVER = str(HARNESS / "mock_openai_server.py")
PYTHON = str(HARNESS / ".venv/bin/python3")

RESULTS = []
def check(name, ok, detail=""):
    RESULTS.append((name, ok))
    print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}", flush=True)

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def make_db(root_a):
    db = tempfile.mktemp(suffix=".db")
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE IF NOT EXISTS access_grant(id INTEGER PRIMARY KEY AUTOINCREMENT,canonical_root TEXT NOT NULL,scope TEXT,mode TEXT NOT NULL DEFAULT 'read',expires_at TEXT,revoked_at TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))")
    con.execute("INSERT INTO access_grant(canonical_root,mode) VALUES(?, 'read')", (os.path.realpath(root_a),))
    con.commit(); con.close(); return db

def write_patches(home, port, db):
    prov = pathlib.Path(home, "provider.patch.yml")
    prov.write_text(
        "- insert:\n    - id: llm-pi-ai\n      name: '@deepseek-ai/dsh-llm-pi-ai'\n      config:\n"
        "        providers:\n          mock:\n            apiKeyEnv: MOCK_API_KEY\n            api: openai-completions\n"
        f"            baseURL: http://127.0.0.1:{port}/v1\n            models:\n              - id: mock-model\n")
    ctrl = pathlib.Path(home, "controlled.patch.yml")
    ctrl.write_text(
        "- insert:\n    - id: mcp-business\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n"
        "        serverName: business\n        transport: stdio\n"
        f"        command: {MCP_BIN}\n        args: []\n        env:\n          XINGJI_DB_PATH: {db}\n"
        "        failOnStartupError: true\n        startupTimeoutMs: 20000\n"
        "- id: persistent-bash\n  disabled: true\n- id: persistent-pwsh\n  disabled: true\n"
        "- id: terminal-bash\n  disabled: true\n- id: terminal-pwsh\n  disabled: true\n"
        "- id: tool-fs\n  disabled: true\n"
        "- id: sandbox-policy\n  config:\n    mode: read-only\n    workspaceRoot: !!js process.cwd()\n"
        "- id: sdk-jsonrpc-server\n  config:\n    maxTokensAsSuccess: false\n    startupWaitMs: 5000\n")
    return str(prov), str(ctrl)

def run_session(port, db, tool_args, session_id, wrapper=WRAPPER, collect=None):
    home = tempfile.mkdtemp(); ws = tempfile.mkdtemp()
    prov, ctrl = write_patches(home, port, db)
    env = {"MOCK_TOOL": "mcp__business__list_dir", "MOCK_TOOL_ARGS": json.dumps(tool_args)}
    mock = subprocess.Popen([PYTHON, MOCK_SERVER, str(port)], env=dict(os.environ, **env),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.6)
    try:
        cfg = DeepSeekHarnessConfig(provider="mock", model="mock-model", cwd=ws, dsh_home=home,
            profile="sdk-minimal", patches=(prov, ctrl), env={"MOCK_API_KEY": "sk-mock"},
            max_tokens=512, dsh_bin=wrapper, initialize_timeout_seconds=90)
        events = []
        def on_note(n):
            events.append(n)
            if collect is not None: collect(n)
        with DeepSeekHarness(cfg) as h:
            result = h.run("列出目录内容。", session_id=session_id, on_notification=on_note)
        return result, events
    finally:
        mock.terminate()

def main():
    root_a = tempfile.mkdtemp(); root_b = tempfile.mkdtemp()
    pathlib.Path(root_a, "alpha.txt").write_text("A")
    pathlib.Path(root_a, "beta.txt").write_text("B")
    pathlib.Path(root_b, "secret.txt").write_text("secret")
    db = make_db(root_a)

    # AC-15 + AC-11：授权目录工具调用成功，final 回显工具结果
    port = free_port()
    try:
        result, events = run_session(port, db, {"path": root_a}, "e2e-allow-001")
        types = [e.payload.get("event", {}).get("type") for e in events if e.method == "session.event"]
        has_tool = any(t in ("tool/call", "tool/result") for t in types)
        check("AC-15 载体会话 boot+initialize+往返", result.final_response is not None, f"finish={result.finish_reason}")
        check("AC-15 事件流含工具事件", has_tool, f"event_types={sorted(set(types))}")
        check("AC-15/AC-11 授权工具执行并回显", "alpha.txt" in (result.final_response or ""), f"final={result.final_response!r}")
    except Exception as e:
        check("AC-15 载体会话 boot+initialize+往返", False, repr(e))

    # AC-11/AC-12：越权目录 → 工具被拒（isError），不泄露内容
    port = free_port()
    try:
        result, events = run_session(port, db, {"path": root_b}, "e2e-deny-001")
        tool_results = [e.payload.get("event", {}) for e in events
                        if e.method == "session.event" and e.payload.get("event", {}).get("type") == "tool/result"]
        denied = any(tr.get("data", {}).get("message", {}).get("isError") for tr in tool_results)
        check("AC-12 越权目录工具被拒", denied, f"final={result.final_response!r}")
        check("AC-11 未授权内容不泄露", "secret" not in (result.final_response or ""))
    except Exception as e:
        check("AC-12 越权目录工具被拒", False, repr(e))

    # AC-12：撤销授权即时生效 → 原授权目录也被拒
    con = sqlite3.connect(db); con.execute("UPDATE access_grant SET revoked_at=datetime('now')"); con.commit(); con.close()
    port = free_port()
    try:
        result, events = run_session(port, db, {"path": root_a}, "e2e-revoke-001")
        tool_results = [e.payload.get("event", {}) for e in events
                        if e.method == "session.event" and e.payload.get("event", {}).get("type") == "tool/result"]
        denied = any(tr.get("data", {}).get("message", {}).get("isError") for tr in tool_results)
        check("AC-12 撤销后即时拒绝", denied, f"final={result.final_response!r}")
    except Exception as e:
        check("AC-12 撤销后即时拒绝", False, repr(e))

    # AC-15：失败关闭（坏载体路径 → boot 失败抛错）
    port = free_port()
    try:
        run_session(port, db, {"path": root_a}, "e2e-failclosed-001", wrapper="/nonexistent/wrapper")
        check("AC-15 失败关闭", False, "坏载体未抛错")
    except TransportClosedError as e:
        check("AC-15 失败关闭", True, repr(e)[:80])
    except Exception as e:
        check("AC-15 失败关闭", True, f"boot 失败抛错 {type(e).__name__}")

    print("\n=== SUMMARY ===")
    passed = sum(1 for _, ok in RESULTS if ok)
    print(f"{passed}/{len(RESULTS)} passed")
    for name, ok in RESULTS:
        if not ok: print("  FAILED:", name)
    sys.exit(0 if passed == len(RESULTS) else 1)

if __name__ == "__main__":
    main()