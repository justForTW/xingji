#!/usr/bin/env python3
"""End-to-end validation of the npm-vendor runtime carrier (no desktop app,
no pip pkg-SEA): ad-hoc-signed vendored Node + @deepseek-ai/dsh@0.3.0-rc.2 npm
closure. Reuses the spike's mock OpenAI endpoint and the pi-ai provider patch.
"""
import time
from pathlib import Path

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig

HERE = Path(__file__).resolve().parent
HARNESS_SPIKE = HERE.parent / "harness"
HOME = HERE / "dsh-carrier-home"
WORKSPACE = HERE / "workspace"


def main() -> None:
    WORKSPACE.mkdir(exist_ok=True)
    HOME.mkdir(exist_ok=True)

    def on_notification(n):
        if n.method == "session.status":
            print(f"[status] {n.payload.get('status')}", flush=True)

    cfg = DeepSeekHarnessConfig(
        provider="mock",
        model="mock-model",
        cwd=str(WORKSPACE),
        dsh_home=str(HOME),
        profile="sdk",
        patches=(
            str(HARNESS_SPIKE / "profile_provider.patch.yml"),
            str(HARNESS_SPIKE / "profile_controlled.patch.yml"),
        ),
        env={"MOCK_API_KEY": "sk-mock"},
        max_tokens=512,
        dsh_bin=str(HERE / "dsh-node-wrapper"),  # npm carrier
        initialize_timeout_seconds=90,
    )

    t0 = time.time()
    with DeepSeekHarness(cfg) as harness:
        result = harness.run("Say hello in one sentence.", session_id="carrier-verify-001", on_notification=on_notification)
    dt = time.time() - t0

    print(f"final_response: {result.final_response!r}")
    print(f"finish_reason : {result.finish_reason}")
    print(f"events        : {len(result.events)}")
    print(f"elapsed       : {dt:.2f}s")


if __name__ == "__main__":
    main()