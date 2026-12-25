#!/usr/bin/env python3
"""PoC 4: session resume — restore persisted history and continue.

Reuses the controlled home (full `sdk` profile + provider + custom tool) and
resumes the session written by poc_controlled.py, then runs a follow-up turn.
"""
from pathlib import Path

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig

HERE = Path(__file__).resolve().parent
HOME = HERE / "dsh-home-controlled"
WORKSPACE = HERE / "workspace"


def main() -> None:
    cfg = DeepSeekHarnessConfig(
        provider="mock", model="mock-model",
        cwd=str(WORKSPACE), dsh_home=str(HOME), profile="sdk",
        patches=(str(HERE / "profile_provider.patch.yml"), str(HERE / "profile_controlled.patch.yml")),
        env={"MOCK_API_KEY": "sk-mock"}, max_tokens=512,
        dsh_bin=str(HERE / "dsh-wrapper"), initialize_timeout_seconds=90,
    )
    with DeepSeekHarness(cfg) as harness:
        s = harness.resume_session("poc-controlled-001")  # restores history
        r = s.run("Thanks. List it again.")
    print(f"resumed session_id: {s.id}")
    print(f"final_response    : {r.final_response!r}")
    print(f"finish_reason     : {r.finish_reason}")


if __name__ == "__main__":
    main()