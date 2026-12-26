#!/usr/bin/env python3
"""build_gif.py — 把 capture.mjs 录到的帧序列合成为 GIF、关键帧 PNG 与关键帧条。

用法：
  python3 scripts/mockups/motion/build_gif.py \
    --frames /tmp/xingji-motion-capture \
    --out docs/mockups/motion

依赖：Pillow（本会话使用 DSH bundled Python：/Users/leichen/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

GIF_W = 900
TARGET_MB = 2.0
# 亮色全息强调色：显式并入共用调色板，避免细小的流光 / 星标 / 粒子高光被中位切分吞掉。
ACCENT_HEX = [
    '#06b6d4', '#22d3ee', '#a5f3fc', '#67e8f9', '#0e7490',
    '#6366f1', '#4f46e5', '#7c3aed', '#a78bfa',
    '#d946ef', '#e879f9', '#f0abfc', '#f5d0fe',
    '#f59e0b', '#fbbf24', '#fcd34d', '#fb923c',
    '#10b981', '#34d399', '#ef4444', '#f87171',
    '#94a3b8', '#64748b',
]
FONT_CANDIDATES = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
]


def load_font(size: int):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def load_manifest(frames_dir: Path) -> dict:
    return json.loads((frames_dir / "manifest.json").read_text(encoding="utf-8"))


def crop_resize(img: Image.Image, clip: dict, view_w: int, target_w: int = GIF_W) -> Image.Image:
    scale = img.width / view_w
    box = (
        round(clip["x"] * scale),
        round(clip["y"] * scale),
        round((clip["x"] + clip["w"]) * scale),
        round((clip["y"] + clip["h"]) * scale),
    )
    # 防止越界
    box = (
        max(0, box[0]),
        max(0, box[1]),
        min(img.width, box[2]),
        min(img.height, box[3]),
    )
    cropped = img.crop(box)
    h = round(cropped.height * target_w / cropped.width)
    return cropped.resize((target_w, h), Image.Resampling.LANCZOS)


def pick_frame(frames: list[dict], t: float) -> dict:
    """选择时间最接近 t 的帧（优先已到达的帧，避免选到未来帧造成错位）。"""
    best = None
    best_key = None
    for f in frames:
        dt = abs(f["t"] - t)
        # 允许略微偏好已到达帧：未来帧加 15ms 惩罚
        key = dt + (15 if f["t"] > t + 15 else 0)
        if best_key is None or key < best_key:
            best_key = key
            best = f
    if best is None:
        raise RuntimeError("没有可用帧")
    return best


def build_gif(scene: dict, frames_dir: Path, out_dir: Path, colors: int) -> tuple[Path, int, int, int]:
    frames = scene["frames"]
    step = scene["stepMs"]
    duration = scene["durationMs"]
    hold = scene.get("holdMs", 600)
    clip = scene["clip"]
    view_w = 1040
    times = []
    t = 0
    while t < duration:
        times.append(t)
        t += step

    cache: dict[str, Image.Image] = {}
    out_frames: list[Image.Image] = []
    durations: list[int] = []
    last_sig = ""

    def frame_img(file: str) -> Image.Image:
        if file not in cache:
            img = Image.open(frames_dir / file).convert("RGB")
            cache[file] = crop_resize(img, clip, view_w, GIF_W)
        return cache[file]

    for target in times:
        f = pick_frame(frames, target)
        img = frame_img(f["file"])
        raw = img.tobytes()
        sig = hashlib.md5(raw).hexdigest()
        if out_frames and last_sig == sig:
            durations[-1] += step
        else:
            last_sig = sig
            out_frames.append(img)
            durations.append(step)
    if not out_frames:
        raise RuntimeError("GIF 没有任何帧")
    durations[-1] += hold

    gif_path = out_dir / scene["gif"]

    # 关键：全片共用一套调色板 + 不抖动 + optimize=True。
    # Pillow 的 GIF 写入器在 optimize 模式会做帧间差分（透明 delta），
    # 共用调色板才能命中该路径，GIF 体积可从数 MB 降到 0.1–1.5MB。
    def make_palette(imgs: list[Image.Image], color_count: int) -> Image.Image:
        n = min(len(imgs), 10)
        idxs = [round(i * (len(imgs) - 1) / (n - 1)) for i in range(n)] if n > 1 else [0]
        w, h = imgs[0].size
        montage = Image.new("RGB", (w, h * n), "#f4f7fb")
        for k, idx in enumerate(idxs):
            montage.paste(imgs[idx], (0, k * h))
        base = montage.quantize(colors=color_count, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        base_cols = [tuple(base.getpalette()[i * 3:i * 3 + 3]) for i in range(color_count)]
        accents = [tuple(int(hh[i:i + 2], 16) for i in (1, 3, 5)) for hh in ACCENT_HEX]
        merged: list[tuple[int, int, int]] = []
        seen = set()
        for c in base_cols + accents:
            if c not in seen:
                seen.add(c)
                merged.append(c)
        merged = merged[:256]
        pal = Image.new("P", (1, 1))
        flat: list[int] = []
        for c in merged:
            flat.extend(c)
        flat += [0] * (768 - len(flat))
        pal.putpalette(flat)
        return pal

    chosen_colors = colors
    for attempt_colors in [colors, 128, 96, 64]:
        palette = make_palette(out_frames, attempt_colors)
        quantized = [img.quantize(palette=palette, dither=Image.Dither.NONE) for img in out_frames]
        quantized[0].save(
            gif_path,
            save_all=True,
            append_images=quantized[1:],
            duration=durations,
            loop=0,
            optimize=True,
        )
        chosen_colors = attempt_colors
        size_mb = gif_path.stat().st_size / (1024 * 1024)
        if size_mb <= TARGET_MB:
            break
    return gif_path, len(out_frames), chosen_colors, gif_path.stat().st_size


def make_keyframes(scene: dict, frames_dir: Path, out_dir: Path) -> tuple[list[Path], Path, list[str]]:
    frames = scene["frames"]
    clip = scene["clip"]
    view_w = 1040
    kf_dir = out_dir / "keyframes"
    kf_dir.mkdir(parents=True, exist_ok=True)
    base = scene["gif"].replace(".gif", "")
    paths: list[Path] = []
    imgs: list[Image.Image] = []
    labels: list[str] = []
    for kf in scene["keyframes"]:
        f = pick_frame(frames, kf["t"])
        img = Image.open(frames_dir / f["file"]).convert("RGB")
        img = crop_resize(img, clip, view_w, GIF_W)
        p = kf_dir / f"{base}-{kf['name']}.png"
        img.save(p, optimize=True)
        paths.append(p)
        imgs.append(img)
        labels.append(kf["label"])

    # 关键帧条（contact strip）
    n = len(imgs)
    cell_w = 420 if n <= 4 else 360
    gap = 12
    pad = 16
    header_h = 46
    label_h = 26
    h0 = round(imgs[0].height * cell_w / imgs[0].width)
    total_w = pad * 2 + n * cell_w + (n - 1) * gap
    total_h = pad + header_h + h0 + label_h + pad
    strip = Image.new("RGB", (total_w, total_h), "#f4f7fb")
    draw = ImageDraw.Draw(strip)
    font_title = load_font(17)
    font_small = load_font(30)
    font_label = load_font(13)
    draw.text((pad, pad + 2), scene["label"], fill="#1f2328", font=font_title)
    # 渐变装饰线
    for x in range(pad, min(total_w - pad, pad + 360)):
        r = int(6 + (99 - 6) * (x - pad) / 360)
        g = int(182 + (102 - 182) * (x - pad) / 360)
        b = int(212 + (241 - 212) * (x - pad) / 360)
        draw.line([(x, pad + 30), (x, pad + 32)], fill=(r, g, b))
    for i, (img, lab) in enumerate(zip(imgs, labels)):
        x = pad + i * (cell_w + gap)
        y = pad + header_h
        thumb = img.resize((cell_w, h0), Image.Resampling.LANCZOS)
        strip.paste(thumb, (x, y))
        draw.rectangle([x, y, x + cell_w - 1, y + h0 - 1], outline="#d0d7de")
        # 标签（小字，可自动截断）
        text = lab
        max_chars = int(cell_w / 13.5)
        if len(text) > max_chars:
            text = text[: max_chars - 1] + "…"
        draw.text((x + 2, y + h0 + 6), text, fill="#656d76", font=font_label)
    strip_path = kf_dir / f"{base}-keyframes.png"
    strip.save(strip_path, optimize=True)
    return paths, strip_path, labels


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", default="/tmp/xingji-motion-capture")
    ap.add_argument("--out", default="docs/mockups/motion")
    ap.add_argument("--colors", type=int, default=160)
    ap.add_argument("--only", default="")
    args = ap.parse_args()

    frames_dir = Path(args.frames)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest(frames_dir)
    only = [s for s in args.only.split(",") if s]
    scenes = [s for s in manifest["scenes"] if not only or s["id"] in only]

    report = []
    for scene in scenes:
        gif_path, gif_frames, used_colors, size = build_gif(scene, frames_dir, out_dir, args.colors)
        kf_paths, strip_path, labels = make_keyframes(scene, frames_dir, out_dir)
        mb = size / (1024 * 1024)
        report.append((scene["gif"], mb, gif_frames, used_colors, len(kf_paths), strip_path.name))
        print(
            f"✓ {scene['gif']:<28} {mb:5.2f} MB · {gif_frames:3d} 帧 · {used_colors} 色 · "
            f"{len(kf_paths)} 关键帧 · {strip_path.name}"
        )

    print("\n生成清单：")
    for gif, mb, nf, colors, nk, strip in report:
        print(f"  - {gif}: {mb:.2f}MB / {nf} 帧 / {colors} 色 / {nk} 关键帧 / {strip}")
    over = [r for r in report if r[1] > TARGET_MB + 0.05]
    if over:
        print("\n⚠ 以下 GIF 超过 2MB：", ", ".join(f"{r[0]} ({r[1]:.2f}MB)" for r in over))
    return 0


if __name__ == "__main__":
    sys.exit(main())
