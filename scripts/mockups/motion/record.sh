#!/usr/bin/env bash
# record.sh — 一条命令重录全部动效 GIF 与关键帧：
#   1) capture.mjs 启动 headless Chrome（CDP + screencast 取帧），录完自动退出；
#   2) build_gif.py 用 Pillow 合成 GIF / 关键帧 PNG / 关键帧条。
#
# 用法：
#   bash scripts/mockups/motion/record.sh            # 全部 6 个场景
#   ONLY=liquid,fold bash scripts/mockups/motion/record.sh   # 只重录部分场景（会覆盖 manifest）
#
# 依赖：本机 Chrome（可用 CHROME_PATH 覆盖）与带 Pillow 的 Python（可用 PYTHON 覆盖）。
set -euo pipefail
cd "$(dirname "$0")/../../.."

CHROME_DEFAULT="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ ! -x "${CHROME_PATH:-$CHROME_DEFAULT}" ]; then
  echo "找不到 Chrome：请设置 CHROME_PATH" >&2
  exit 1
fi

PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  BUNDLED="/Users/leichen/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3"
  if [ -x "$BUNDLED" ]; then
    PY="$BUNDLED"
  else
    PY="python3"
  fi
fi
if ! "$PY" -c "import PIL" >/dev/null 2>&1; then
  echo "当前 Python 缺少 Pillow：$PY（可用 PYTHON=... 指定）" >&2
  exit 1
fi

ONLY="${ONLY:-}"
if [ -n "$ONLY" ]; then
  node scripts/mockups/motion/capture.mjs --only="$ONLY"
  "$PY" scripts/mockups/motion/build_gif.py --only "$ONLY"
else
  node scripts/mockups/motion/capture.mjs
  "$PY" scripts/mockups/motion/build_gif.py
fi
