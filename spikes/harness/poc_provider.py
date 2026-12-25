#!/usr/bin/env python3
"""PoC 2: custom OpenAI-compatible model provider via the full `sdk` profile.

Validates: llm-pi-ai provider (api: openai-completions), session new, streaming,
final response. Uses the signed-Electron runtime wrapper.
"""
import sys
import time
from pathlib import Path

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig

HERE = Path(__file__).resolve().parent
HOME = HERE / "poc-home-sdk"
WORKSPACE = HERE / "workspace"


def main() -> None:
    WORKSPACE.mkdir(exist_ok=True)
    HOME.mkdir(exist_ok=True)

    seen_types = set()

    def on_notification(n):
        p = n.payload
        if n.method == "session.event":
            ev = p.get("event")
            if isinstance(ev, dict):
                t = ev.get("type")
                if t not in seen_types:
                    seen_types.add(t)
                    print(f"[event-type] {t}", flush=True)
                if t == "agent/assistant-stream":
                    txt = (ev.get("data") or {}).get("text")
                    if txt:
                        sys.stdout.write(txt)
                        sys.stdout.flush()
        elif n.method == "session.status":
            print(f"\n[status] {p.get('status')}", flush=True)

    cfg = DeepSeekHarnessConfig(
        provider="mock",
        model="mock-model",
        cwd=str(WORKSPACE),
        dsh_home=str(HOME),
        profile="sdk",
        patches=(str(HERE / "profile_provider.patch.yml"),),
        env={"MOCK_API_KEY": "sk-mock"},
        max_tokens=512,
        dsh_bin=str(HERE / "dsh-wrapper"),
        initialize_timeout_seconds=90,
    )

    t0 = time.time()
    with DeepSeekHarness(cfg) as harness:
        result = harness.run("Say hello, one sentence.", session_id="poc-provider-001", on_notification=on_notification)
    dt = time.time() - t0

    print(f"\n\n=== RESULT ===")
    print(f"session_id    : {result.session_id}")
    print(f"final_response: {result.final_response!r}")
    print(f"finish_reason : {result.finish_reason}")
    print(f"events        : {len(result.events)}")
    print(f"event types   : {sorted(seen_types)}")
    print(f"elapsed       : {dt:.2f}s")


if __name__ == "__main__":
    main()