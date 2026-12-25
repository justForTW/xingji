#!/usr/bin/env python3
"""PoC 1: session create + streaming + final response against the mock endpoint.

Validates: custom model endpoint (DEEPSEEK_BASE_URL), session new, streaming
(deltas via session.event notifications), final_response, graceful shutdown.
"""
import sys
import time
from pathlib import Path

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig
from deepseek_harness_runtime import download_primary_runtime  # not used, import sanity only  # noqa: F401

HERE = Path(__file__).resolve().parent
HOME = HERE / "poc-home"
WORKSPACE = HERE / "workspace"


def main() -> None:
    WORKSPACE.mkdir(exist_ok=True)
    HOME.mkdir(exist_ok=True)

    def on_notification(n):
        m = n.method
        p = n.payload
        # Surface streaming text deltas and status transitions.
        if m == "session.event":
            ev = p.get("event")
            if isinstance(ev, dict) and ev.get("type") == "agent/assistant-stream":
                data = ev.get("data") or {}
                text = data.get("text")
                if text:
                    sys.stdout.write(text)
                    sys.stdout.flush()
        elif m == "session.status":
            print(f"\n[status] {p.get('sessionId')} -> {p.get('status')}", flush=True)

    cfg = DeepSeekHarnessConfig(
        provider="deepseek-official",
        model="mock-model",
        base_url="http://127.0.0.1:8787/v1",
        api_key="sk-mock",
        cwd=str(WORKSPACE),
        dsh_home=str(HOME),
        profile="sdk-minimal",
        max_tokens=512,
        # Use the signed-Electron wrapper instead of the broken pip runtime exe.
        dsh_bin=str(HERE / "dsh-wrapper"),
        initialize_timeout_seconds=90,
    )

    t0 = time.time()
    with DeepSeekHarness(cfg) as harness:
        result = harness.run(
            "Say hello and tell me your name.",
            session_id="poc-basic-001",
            on_notification=on_notification,
        )
    dt = time.time() - t0

    print(f"\n\n=== RESULT ===")
    print(f"session_id   : {result.session_id}")
    print(f"final_response: {result.final_response!r}")
    print(f"finish_reason : {result.finish_reason}")
    print(f"events        : {len(result.events)}")
    print(f"elapsed       : {dt:.2f}s")


if __name__ == "__main__":
    main()