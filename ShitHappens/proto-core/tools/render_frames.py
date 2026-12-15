"""把 demo.ts 导出的 frames.json 画成 PNG：肚子容器 + 蛇形肠道 + 手。"""

import json
import math
import os

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "out")
IMG = os.path.join(OUT, "frames")
os.makedirs(IMG, exist_ok=True)

W, H = 560, 760
CX, CY = W / 2, H / 2 + 10

PAPER = (242, 232, 213)
BELLY_FILL = (233, 221, 200)
BELLY_WALL = (150, 128, 100)
TUBE_FILL = (216, 200, 170)
TUBE_EDGE = (110, 92, 68)
HAND = (198, 118, 92)
HAND_EDGE = (120, 60, 40)
INK = (70, 58, 42)


def make_mapper(belly):
    # 世界 -> 像素：按肚子大小铺满画布
    scale = min((W - 60) / (belly["hw"] * 2 + 2.5), (H - 90) / (belly["hh"] * 2 + 2.5))

    def to_px(x, y):
        return (CX + (x - belly["cx"]) * scale, CY - (y - belly["cy"]) * scale)

    return scale, to_px


def draw_tube(d, pts, r_px):
    d.line(pts, fill=TUBE_EDGE, width=int(r_px * 2 + 4), joint="curve")
    d.line(pts, fill=TUBE_FILL, width=int(r_px * 2), joint="curve")


def draw_frame(frame, belly, path, font):
    scale, to_px = make_mapper(belly)
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img, "RGBA")

    # 肚子：填充 + 墙（开口处天然断开）
    x0, y0 = to_px(belly["cx"] - belly["hw"], belly["cy"] + belly["hh"])
    x1, y1 = to_px(belly["cx"] + belly["hw"], belly["cy"] - belly["hh"])
    d.rounded_rectangle([x0, y0, x1, y1], radius=belly["corner"] * scale,
                        fill=BELLY_FILL, outline=None)
    for seg in belly["outline"]:
        pts = [to_px(seg[i], seg[i + 1]) for i in range(0, len(seg), 2)]
        if len(pts) >= 2:
            d.line(pts, fill=BELLY_WALL, width=6, joint="curve")

    # 开口标记
    for i, o in enumerate(belly["openings"]):
        px, py = to_px(o["x"], o["y"])
        d.ellipse([px - 7, py - 7, px + 7, py + 7], fill=(120, 150, 110))
        d.text((px + 10, py - 8), "AB"[i], fill=(70, 110, 70), font=font)

    # 肠道
    tube = frame["tube"]
    pts = [to_px(tube["x"][i], tube["y"][i]) for i in range(len(tube["x"]))]
    draw_tube(d, pts, tube["r"][0] * scale)

    # 手
    if frame.get("hand"):
        hx, hy = frame["hand"]
        px, py = to_px(hx, hy)
        r = 0.5 * scale
        d.ellipse([px - r, py - r, px + r, py + r], fill=HAND, outline=HAND_EDGE, width=3)

    d.text((14, 12), f"frame {frame['f']}", fill=INK, font=font)
    img.save(path)
    return img


def main():
    with open(os.path.join(OUT, "frames.json"), "r", encoding="utf-8") as f:
        data = json.load(f)
    frames = data["frames"]
    belly = data["belly"]
    print(f"{len(frames)} frames")

    try:
        font = ImageFont.truetype("arial.ttf", 16)
    except OSError:
        font = ImageFont.load_default()

    images = []
    for fr in frames:
        p = os.path.join(IMG, f"frame_{fr['f']:04d}.png")
        images.append(draw_frame(fr, belly, p, font))

    idx = [0, 8, 12, 16, 20, 24, 28, 34]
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
