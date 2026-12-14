"""把 demo.ts 导出的 frames.json 画成 PNG，用于肉眼验证形变/切分是否正确。"""

import json
import math
import os

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "out")
IMG = os.path.join(OUT, "frames")
os.makedirs(IMG, exist_ok=True)

W, H = 520, 900
SCALE = 46.0  # 世界单位 -> 像素
CX = W / 2 - 6
CY = H / 2

PAPER = (242, 232, 213)
TUBE_FILL = (216, 200, 170)
TUBE_EDGE = (122, 106, 82)
WATER = (120, 175, 195, 60)
STATE_COLOR = {
    "SOLID": (107, 75, 42),
    "SEMI": (150, 110, 62),
    "LIQUID": (176, 150, 96),
}


def to_px(x, y):
    # 世界 y 轴向上，图像 y 轴向下
    return (CX + x * SCALE, CY - y * SCALE)


def tube_walls(frame):
    xs, ys, rs = frame["tube"]["x"], frame["tube"]["y"], frame["tube"]["r"]
    n = len(xs)
    left, right = [], []
    for i in range(n):
        i0 = max(0, i - 1)
        i1 = min(n - 1, i + 1)
        tx, ty = xs[i1] - xs[i0], ys[i1] - ys[i0]
        L = math.hypot(tx, ty) or 1e-9
        nx, ny = -ty / L, tx / L
        left.append(to_px(xs[i] + nx * rs[i], ys[i] + ny * rs[i]))
        right.append(to_px(xs[i] - nx * rs[i], ys[i] - ny * rs[i]))
    return left, right


def blend(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def draw_frame(frame, path, title=None):
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img, "RGBA")

    # 水洼
    w = frame["water"]
    if w:
        x, y, rx, ry = w
        p0 = to_px(x - rx, y + ry)
        p1 = to_px(x + rx, y - ry)
        d.ellipse([p0[0], p0[1], p1[0], p1[1]], fill=WATER)

    # 肠道管壁
    left, right = tube_walls(frame)
    d.polygon(left + right[::-1], fill=TUBE_FILL, outline=TUBE_EDGE)
    for wall in (left, right):
        d.line(wall, fill=TUBE_EDGE, width=3)

    # 内容物
    for c in frame["chunks"]:
        base = STATE_COLOR.get(c["state"], (140, 110, 70))
        # 越湿越偏冷色
        col = blend(base, (96, 128, 148), c["wet"] * 0.85)
        hull = [to_px(p[0], p[1]) for p in c["hull"]]
        if len(hull) >= 3:
            d.polygon(hull, fill=col, outline=(48, 34, 22))
        # 内部结构线：应变越大越红
        for (ax, ay, bx, by, strain) in c["cons"]:
            heat = max(0.0, min(1.0, strain / 0.35))
            line_col = blend((60, 44, 30), (200, 60, 40), heat)
            d.line([to_px(ax, ay), to_px(bx, by)], fill=line_col, width=1)

    # HUD
    try:
        font = ImageFont.truetype("arial.ttf", 17)
        small = ImageFont.truetype("arial.ttf", 14)
    except OSError:
        font = ImageFont.load_default()
        small = font
    lines = [
        f"frame {frame['f']}   angle={frame['angle']:.0f}deg",
        f"bend={frame['bend']:.2f}  pinch={frame['pinch']:.2f}  push={frame['push']}",
        f"pieces={len(frame['chunks'])}",
    ]
    for i, s in enumerate(lines):
        d.text((14, 12 + i * 20), s, fill=(70, 58, 42), font=font)

    # 每块的状态
    y0 = H - 24 * len(frame["chunks"]) - 12
    for i, c in enumerate(frame["chunks"]):
        txt = (
            f"#{c['id']} {c['state']} gen{c['gen']} "
            f"h={c['hard']:.2f} wet={c['wet']:.2f} strain={c['strain']:.3f}"
        )
        d.text((14, y0 + i * 22), txt, fill=(70, 58, 42), font=small)

    img.save(path)
    return img


def main():
    with open(os.path.join(OUT, "frames.json"), "r", encoding="utf-8") as f:
        data = json.load(f)
    frames = data["frames"]
    print(f"{len(frames)} frames")

    images = []
    for fr in frames:
        p = os.path.join(IMG, f"frame_{fr['f']:04d}.png")
        images.append(draw_frame(fr, p))

    # 联系表：挑 8 张
    idx = [0, 2, 4, 6, 8, 10, 12, 14]
    idx = [i for i in idx if i < len(images)]
    cols = 4
    rows = (len(idx) + cols - 1) // cols
    tw, th = W // 2, H // 2
    sheet = Image.new("RGB", (tw * cols, th * rows), (255, 255, 255))
    for k, i in enumerate(idx):
        thumb = images[i].resize((tw, th), Image.LANCZOS)
        sheet.paste(thumb, ((k % cols) * tw, (k // cols) * th))
    sheet_path = os.path.join(OUT, "contact_sheet.png")
    sheet.save(sheet_path)
    print("contact sheet ->", sheet_path)


if __name__ == "__main__":
    main()
