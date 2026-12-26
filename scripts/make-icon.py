#!/usr/bin/env python3
"""按用户参考图生成"行迹"应用图标：深色圆角方形 + 叠放文档 + 橙色对勾。
输出 src-tauri/icons/{icon.png,32x32.png,128x128.png,icon.ico,icon.icns} 与 public/{favicon.png,app-icon.png}。"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"
PUBLIC = ROOT / "public"
ICONS.mkdir(parents=True, exist_ok=True)
PUBLIC.mkdir(parents=True, exist_ok=True)

S = 1024
BG_TOP = (27, 30, 34)
BG_BOT = (10, 12, 15)
DOC_BACK = (112, 117, 122, 255)
DOC_BACK_FOLD = (140, 146, 151, 255)
DOC_MID = (186, 190, 193, 255)
DOC_MID_FOLD = (214, 217, 219, 255)
DOC_FRONT = (245, 240, 229, 255)
DOC_FRONT_FOLD = (228, 222, 208, 255)
BAR = (26, 29, 33, 255)
CHECK = (255, 91, 0, 255)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# 1) 深色圆角方形（竖向渐变）
grad = Image.new("RGBA", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1)
    c = tuple(int(BG_TOP[i] + (BG_BOT[i] - BG_TOP[i]) * t) for i in range(3)) + (255,)
    gd.line([(0, y), (S, y)], fill=c)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([36, 36, S - 36, S - 36], radius=205, fill=255)
img.paste(grad, (0, 0), mask)

# 顶部柔和高光
hl = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(hl).rounded_rectangle([70, 70, S - 70, 260], radius=140, fill=(255, 255, 255, 16))
hl = hl.filter(ImageFilter.GaussianBlur(40))
img.alpha_composite(Image.composite(hl, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))


def make_doc(w, h, color, fold_color, bars=False):
    """一张带折角的文档；bars=True 时画文字横条。返回 RGBA 图层。"""
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle([0, 0, w - 1, h - 1], radius=22, fill=color)
    # 折角：右上角浅色三角 + 切角
    cut = 86
    d.polygon([(w - cut, 0), (w, cut), (w - 18, cut + 18)], fill=fold_color)
    d.polygon([(w - cut, 0), (w, 0), (w, cut)], fill=fold_color)
    if bars:
        bw = int(w * 0.55)
        for i, (yy, ww) in enumerate([(int(h * 0.30), bw), (int(h * 0.38), int(bw * 0.9)), (int(h * 0.46), int(bw * 0.62))]):
            d.rounded_rectangle([int(w * 0.16), yy, int(w * 0.16) + ww, yy + int(h * 0.055)], radius=6, fill=BAR)
    return layer


def paste_rot(dst, layer, center, angle=0.0):
    if angle:
        layer = layer.rotate(angle, resample=Image.BICUBIC, expand=True)
    x = int(center[0] - layer.width / 2)
    y = int(center[1] - layer.height / 2)
    dst.alpha_composite(layer, (x, y))


# 2) 叠放文档
back = make_doc(340, 430, DOC_BACK, DOC_BACK_FOLD)
mid = make_doc(360, 450, DOC_MID, DOC_MID_FOLD)
front = make_doc(420, 490, DOC_FRONT, DOC_FRONT_FOLD, bars=True)
# 阴影
shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(shadow)
sd.rounded_rectangle([300, 430, 760, 900], radius=24, fill=(0, 0, 0, 120))
shadow = shadow.filter(ImageFilter.GaussianBlur(50))
img.alpha_composite(shadow)
paste_rot(img, back, (372, 410), angle=4)
paste_rot(img, mid, (452, 498), angle=2)
paste_rot(img, front, (556, 612))

# 3) 橙色对勾（横跨前页并向右上延伸）
check_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
cd = ImageDraw.Draw(check_layer)
pts = [(398, 676), (522, 810), (936, 458)]
cd.line(pts, fill=CHECK, width=74, joint="curve")
for px, py in (pts[0], pts[-1]):
    cd.ellipse([px - 37, py - 37, px + 37, py + 37], fill=CHECK)
img.alpha_composite(check_layer)

# 输出
master = img
master.save(ICONS / "icon.png")
for size, name in [(32, "32x32.png"), (128, "128x128.png")]:
    master.resize((size, size), Image.LANCZOS).save(ICONS / name)
# favicon / 应用内品牌标
master.resize((64, 64), Image.LANCZOS).save(PUBLIC / "favicon.png")
master.resize((256, 256), Image.LANCZOS).save(PUBLIC / "app-icon.png")

# ico（多尺寸）
ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
ico_frames = [master.resize(s, Image.LANCZOS) for s in ico_sizes]
ico_frames[-1].save(ICONS / "icon.ico", format="ICO", sizes=ico_sizes, append_images=ico_frames[:-1])

# icns（iconset + iconutil）
iconset = ICONS / "icon.iconset"
iconset.mkdir(exist_ok=True)
pairs = [
    (16, "icon_16x16.png"), (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png"),
]
for size, name in pairs:
    master.resize((size, size), Image.LANCZOS).save(iconset / name)

print("icon files written; run iconutil to build .icns")
