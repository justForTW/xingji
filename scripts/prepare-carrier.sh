#!/bin/sh
# S5 发布准备：载体打包前置（可重复运行）。
# 1) 构建 xingji-mcp release 并放入 src-tauri/binaries/（tauri.conf.json bundle.resources 引用）
# 2) 瘦身 npm 闭包（删非目标平台预编译/无关 locale/source map）
# 用法：CARGO_HOME=<工作区>/.cargo-home sh scripts/prepare-carrier.sh [platform]
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLATFORM="${1:-darwin-arm64}"
: "${CARGO_HOME:=$ROOT/.cargo-home}"
export CARGO_HOME

echo "[1/2] 构建 xingji-mcp (release)…"
( cd "$ROOT/src-tauri" && cargo build --bin xingji-mcp --release )
mkdir -p "$ROOT/src-tauri/binaries"
cp "$ROOT/src-tauri/target/release/xingji-mcp" "$ROOT/src-tauri/binaries/xingji-mcp"
echo "  -> src-tauri/binaries/xingji-mcp"

echo "[2/2] 瘦身 npm 闭包（目标平台 $PLATFORM）…"
python3 "$ROOT/scripts/slim-closure.py" --platform "$PLATFORM"

echo "完成。随后可运行 cargo tauri build 产出含载体的安装包（签名/公证需外部证书）。"