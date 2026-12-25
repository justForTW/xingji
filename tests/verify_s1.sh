#!/usr/bin/env bash
# S1 出口门禁：AC-01（服务级集成测试）+ 前后端构建/测试
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_HOME="$PWD/.cargo-home"

echo "== [1/3] Rust 测试（含 AC-01：ac01_*）=="
(cd src-tauri && cargo test)

echo "== [2/3] 前端类型检查 + 构建 =="
pnpm build

echo "== [3/3] 前端测试 =="
pnpm test

echo "S1 GATES PASSED"
