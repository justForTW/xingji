#!/usr/bin/env python3
"""S5 发布准备：npm 载体闭包瘦身（FR 打包）。

删除非目标平台的 .node 预编译 / 平台专属包、无关 locale、source map，
输出瘦身清单与前后体积。闭包可由 npm 重新生成，故瘦身可安全重跑。

用法：
  python3 scripts/slim-closure.py [--closure PATH] [--platform darwin-arm64] [--dry-run]

默认目标平台 darwin-arm64（本机）；--dry-run 仅预览不删除。
"""
import argparse
import os
import re
import shutil
import sys
from pathlib import Path

# Windows 控制台默认 GBK/CP1252，直接打印中文会 UnicodeEncodeError；强制 UTF-8 输出。
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

DEFAULT_CLOSURE = Path(__file__).resolve().parent.parent / "spikes/harness-packaging/vendor-node"
PLATFORM_TOKENS = ("darwin-arm64", "darwin-x64", "win32-x64", "win32-arm64", "win32-ia32",
                   "linux-x64", "linux-arm64", "linux-arm", "linuxmusl-x64", "linuxmusl-arm64")
KEEP_LOCALES = {"en", "en-us", "zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant"}
# 平台专属包后缀（保留目标平台，删其余）
PKG_PLATFORM_RE = re.compile(r"-(darwin|win32|linux|linuxmusl|freebsd|android)-(arm64|x64|ia32|arm|s390x|ppc64)$")


def dir_size(p: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(p):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def human(n: int) -> str:
    for unit in ("B", "K", "M", "G"):
        if n < 1024 or unit == "G":
            return f"{n:.1f}{unit}"
        n /= 1024
    return f"{n}B"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--closure", default=str(DEFAULT_CLOSURE))
    ap.add_argument("--platform", default="darwin-arm64")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    closure = Path(args.closure).resolve()
    if not closure.is_dir():
        print(f"闭包不存在：{closure}", file=sys.stderr)
        return 1
    target = {"win-x64": "win32-x64"}.get(args.platform, args.platform)
    nm = closure / "node_modules"
    before = dir_size(closure)
    removed = []  # (path, size, reason)

    def record(p: Path, reason: str):
        sz = dir_size(p) if p.is_dir() else (p.stat().st_size if p.exists() else 0)
        removed.append((str(p.relative_to(closure)), sz, reason))
        if not args.dry_run:
            if p.is_dir():
                shutil.rmtree(p, ignore_errors=True)
            elif p.exists():
                p.unlink()

    # 1) 非目标平台 .node 预编译目录（node-pty / libreoffice-kit frame-forwarding 等 prebuilds/<platform>）
    for prebuilds in nm.rglob("prebuilds"):
        if not prebuilds.is_dir():
            continue
        for child in sorted(prebuilds.iterdir()):
            if child.is_dir() and child.name in PLATFORM_TOKENS and child.name != target:
                record(child, f"非目标平台预编译 {child.name}")

    # 2) 平台专属包（@img/sharp-*、koffi-*、sherpa-onnx-*、node-addon-*、libreoffice-kit-* 等）
    def scan_pkgs(scope: Path):
        if not scope.is_dir():
            return
        for child in sorted(scope.iterdir()):
            if child.is_dir() and child.name.startswith("@"):
                scan_pkgs(child)
                continue
            m = PKG_PLATFORM_RE.search(child.name)
            if m and child.is_dir():
                plat = f"{m.group(1)}-{m.group(2)}"
                if plat != target:
                    record(child, f"非目标平台包 {plat}")
    scan_pkgs(nm)

    # 3) 无关 locale（dsh-*/locale、zod locales 等）：保留中英文
    for locdir in nm.rglob("locale"):
        if locdir.is_dir():
            for f in sorted(locdir.iterdir()):
                if f.is_file() and f.suffix == ".json":
                    stem = f.stem.lower()
                    if stem not in KEEP_LOCALES:
                        record(f, f"无关 locale {f.stem}")
    for locdir in nm.rglob("locales"):
        if locdir.is_dir():
            for f in sorted(locdir.rglob("*.json")):
                stem = f.stem.lower()
                if stem not in KEEP_LOCALES and not any(k in stem for k in ("en", "zh")):
                    record(f, f"无关 locale {f.stem}")

    # 4) source map（运行时不需要）
    for mapfile in nm.rglob("*.map"):
        if mapfile.is_file():
            record(mapfile, "source map")

    after = dir_size(closure) if not args.dry_run else before - sum(s for _, s, _ in removed)
    mode = "预览(dry-run)" if args.dry_run else "已应用"
    print(f"=== npm 闭包瘦身 [{mode}] 目标平台={target} ===")
    print(f"闭包：{closure}")
    print(f"前：{human(before)}  →  后：{human(after)}  （节省 {human(before - after)}，{(before-after)/before*100:.1f}%）")
    print(f"移除条目：{len(removed)}")
    # 按原因汇总
    by_reason = {}
    for _, sz, reason in removed:
        key = reason.split(" ")[0]
        by_reason.setdefault(key, [0, 0])
        by_reason[key][0] += 1
        by_reason[key][1] += sz
    for key, (cnt, sz) in sorted(by_reason.items(), key=lambda x: -x[1][1]):
        print(f"  {key}: {cnt} 项, {human(sz)}")
    # 明细（前 40）
    print("--- 明细（前 40，按体积）---")
    for path, sz, reason in sorted(removed, key=lambda x: -x[1])[:40]:
        print(f"  {human(sz):>8}  {reason}: {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
