#!/usr/bin/env python3
"""PoC 3: controlled profile — custom tool executes, dangerous tools disabled.

Full `sdk` profile + OpenAI-compatible provider (pi-ai) + controlled patch.
The mock endpoint emits a `list_dir` tool call on the first request; DSH must
route it to our custom tool and send the result back; the mock then returns a
final text that echoes the tool result, proving the custom tool executed.
"""
import sys
import time
from pathlib import Path

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig

HERE = Path(__file__).resolve().parent
HOME = HERE / "dsh-home-controlled"
WORKSPACE = HERE / "workspace"


def main() -> None:
    WORKSPACE.mkdir(exist_ok=True)
    HOME.mkdir(exist_ok=True)
    (WORKSPACE / "sample.txt").write_text("hello")

    def on_notification(n):
        p = n.payload
        if n.method == "session.event":
            ev = p.get("event")
            if isinstance(ev, dict) and ev.get("type") in ("tool/call", "tool/result", "assistant/message", "turn/end"):
                data = ev.get("data") or {}
                brief = {k: data.get(k) for k in ("name", "toolName") if k in data}
                print(f"[event] {ev['type']} {brief or ''}", flush=True)
        elif n.method == "session.status":
            print(f"[status] {p.get('status')}", flush=True)

    cfg = DeepSeekHarnessConfig(
        provider="mock",
        model="mock-model",
        cwd=str(WORKSPACE),
        dsh_home=str(HOME),
        profile="sdk",
        patches=(
            str(HERE / "profile_provider.patch.yml"),
            str(HERE / "profile_controlled.patch.yml"),
        ),
        env={"MOCK_API_KEY": "sk-mock"},
        max_tokens=512,
        dsh_bin=str(HERE / "dsh-wrapper"),
        initialize_timeout_seconds=90,
    )

    t0 = time.time()
    with DeepSeekHarness(cfg) as harness:
        result = harness.run(
            "List the contents of the current directory for me.",
            session_id="poc-controlled-001",
            on_notification=on_notification,
        )
    dt = time.time() - t0

    print(f"\n=== RESULT ===")
    print(f"session_id    : {result.session_id}")
    print(f"final_response: {result.final_response!r}")
    print(f"finish_reason : {result.finish_reason}")
    print(f"elapsed       : {dt:.2f}s")


if __name__ == "__main__":
    main()