#!/bin/sh
# S5 发布准备：载体打包前置（可重复运行，按平台）。
# 1) 构建 xingji-mcp release 并放入 src-tauri/binaries/（tauri.conf.json bundle.resources 引用）
# 2) 按平台准备 Node 运行时 + npm 闭包预编译
# 3) 瘦身 npm 闭包（删非目标平台预编译/无关 locale/source map）
#
# 用法：CARGO_HOME=<工作区>/.cargo-home sh scripts/prepare-carrier.sh --platform <darwin-arm64|win-x64>
# 说明：本机 macOS 仅可靠产出 darwin-arm64；win-x64 须在 Windows runner（CI）执行（npm 预编译/签名按平台）。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLATFORM="darwin-arm64"
while [ $# -gt 0 ]; do
  case "$1" in
    --platform) PLATFORM="$2"; shift 2 ;;
    *) shift ;;
  esac
done
: "${CARGO_HOME:=$ROOT/.cargo-home}"
export CARGO_HOME
PKG="$ROOT/spikes/harness-packaging"
NODE_VERSION="v24.22.3"

echo "[1/3] 构建 xingji-mcp (release, $PLATFORM)…"
# 载体资源在本步骤生成，先独立编译 MCP，打包时再加载完整资源配置。
( cd "$ROOT/src-tauri" && TAURI_CONFIG='{"bundle":{"resources":[]}}' cargo build --locked --bin xingji-mcp --release )
mkdir -p "$ROOT/src-tauri/binaries"
if [ "$PLATFORM" = "win-x64" ]; then
  cp "$ROOT/src-tauri/target/release/xingji-mcp.exe" "$ROOT/src-tauri/binaries/xingji-mcp.exe"
  echo "  -> src-tauri/binaries/xingji-mcp.exe"
else
  cp "$ROOT/src-tauri/target/release/xingji-mcp" "$ROOT/src-tauri/binaries/xingji-mcp"
  echo "  -> src-tauri/binaries/xingji-mcp"
fi

echo "[2/3] 准备 Node 运行时 + npm 闭包（$PLATFORM）…"
case "$PLATFORM" in
  win-x64)
    # 下载 Windows Node（与 spike 同版本），产出 node-vendor.exe
    ZIP="$PKG/node-win.zip"
    curl -L --fail -o "$ZIP" "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win-x64.zip"
    # Windows runner 的 Git Bash 没有 unzip；用 PowerShell Expand-Archive（兼容 zip）
    ( cd "$PKG" && powershell -NoProfile -Command "Expand-Archive -Path 'node-win.zip' -DestinationPath '.' -Force" && cp "node-$NODE_VERSION-win-x64/node.exe" node-vendor.exe && rm -rf "node-$NODE_VERSION-win-x64" node-win.zip )
    # Windows 平台：按 lockfile 重新安装闭包（拉取 win32 预编译可选依赖：koffi/sharp/node-pty 等）。
    # 注意：不能只 npm rebuild —— koffi 等平台包是 optionalDependencies，rebuild 会尝试源码编译并失败。
    ( cd "$PKG/vendor-node" && npm ci --no-audit --no-fund --foreground-scripts )
    # Windows 载体 wrapper（.cmd）：node-vendor.exe 运行 npm 闭包 bin.js
    printf '@echo off\r\nset "HERE=%%~dp0"\r\n"%%HERE%%node-vendor.exe" "%%HERE%%vendor-node\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %%*\r\n' > "$PKG/dsh-node-wrapper.cmd"
    echo "  -> node-vendor.exe + dsh-node-wrapper.cmd（win 预编译已 rebuild）"
    ;;
  darwin-arm64)
    # 复用 spike 已 ad-hoc 签名的 node-vendor 与 npm 闭包（darwin-arm64）
    echo "  -> 复用本机 node-vendor（darwin-arm64）"
    ;;
  *)
    echo "未知平台：$PLATFORM（支持 darwin-arm64 / win-x64）" >&2
    exit 1
    ;;
esac

echo "[3/3] 瘦身 npm 闭包（目标平台 $PLATFORM）…"
python3 "$ROOT/scripts/slim-closure.py" --platform "$PLATFORM"

echo "完成（$PLATFORM）。随后可运行 pnpm tauri build 产出含载体的安装包（签名/公证需外部证书）。"