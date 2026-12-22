#!/usr/bin/env python3
"""
Fixture-driven smoke tests for coinduel_art_pipeline.py.

Generates synthetic "AI output" PNGs (flat pastel shapes on pure white with a
thick black outline), runs the pipeline, and asserts the verdicts. No network,
no model weights - safe to run in CI.

    python tools/art_pipeline/test_pipeline.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "coinduel_art_pipeline.py"

PASS, FAIL = [], []


def check(name: str, cond: bool, detail: str = "") -> None:
    (PASS if cond else FAIL).append(name)
    print(f"  {'PASS' if cond else 'FAIL'}  {name}" + (f"  <- {detail}" if detail and not cond else ""))


def make_coin(size=1024, radius_frac=0.42, cx=0.5, cy=0.5, bg=255, outline=6) -> Image.Image:
    """A paper-cut coin: pastel disc, thick black ring, embossed star."""
    im = Image.new("RGB", (size, size), (bg, bg, bg))
    d = ImageDraw.Draw(im)
    cx_px, cy_px = int(size * cx), int(size * cy)
    r = int(size * radius_frac)
    d.ellipse([cx_px - r, cy_px - r, cx_px + r, cy_px + r], fill=(250, 214, 88), outline=(0, 0, 0), width=outline)
    ri = int(r * 0.62)
    d.ellipse([cx_px - ri, cy_px - ri, cx_px + ri, cy_px + ri], outline=(0, 0, 0), width=outline)
    # a white highlight blob inside -> must survive the cutout
    d.ellipse([cx_px - r // 3, cy_px - r // 2, cx_px, cy_px - r // 8], fill=(255, 255, 255))
    return im


def add_spec_noise(im: Image.Image, sigma=2.5, seed=7) -> Image.Image:
    """Real generators are never pixel-clean; add mild grain so the threshold
    logic is exercised instead of a mathematically perfect white."""
    rng = np.random.default_rng(seed)
    a = np.asarray(im, dtype=np.float32)
    a = a + rng.normal(0.0, sigma, a.shape).astype(np.float32)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), "RGB")


def run(src: Path, out: Path, **kw) -> dict:
    cmd = [sys.executable, str(SCRIPT), "--in", str(src), "--out", str(out)]
    for k, v in kw.items():
        cmd += [f"--{k.replace('_', '-')}", str(v).lower() if isinstance(v, bool) else str(v)]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    line = [ln for ln in proc.stdout.strip().splitlines() if ln.startswith("{")]
    if not line:
        raise RuntimeError(f"no json from pipeline\nstdout={proc.stdout}\nstderr={proc.stderr}")
    rep = json.loads(line[-1])
    rep["_exit"] = proc.returncode
    return rep


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="coinduel_art_"))
    print(f"workdir: {tmp}\n")

    # ---------------------------------------------------------------- 1 happy
    # A coin at 78.5% fill is an INSCRIBED circle (pi/4 = 0.7854): radius 0.5,
    # tangent to all four edges. That is the spec, so it must pass QA.
    print("[1] spec-perfect inscribed coin (78.5% fill) -> should PASS")
    src = tmp / "coin_gold_01.png"
    add_spec_noise(make_coin(radius_frac=0.50)).save(src)
    out = tmp / "out1.png"
    r = run(src, out, asset_id="coin_gold_01", layer_type="coin_token", theme="classic",
            need_cutout=True, width=1024, height=1024, fill_min=0.73, fill_max=0.83,
            debug_dir=tmp / "dbg")
    m = r.get("metrics", {})
    check("status Done", r.get("status") == "Done", r.get("error_reason", ""))
    check("exit 0", r["_exit"] == 0, str(r["_exit"]))
    check("fill inside 73-83%", 0.73 <= m.get("fill_ratio", 0) <= 0.83, str(m.get("fill_ratio")))
    check("tangent touch not flagged as clipped", not m.get("clipped_edges"), str(m.get("clipped_edges")))
    check("shadow stamped +4/+6", r.get("finish", {}).get("shadow_offset") == [4, 6], str(r.get("finish")))
    check("shadow clipping reported honestly",
          isinstance(r.get("finish", {}).get("shadow_clipped"), float),
          str(r.get("finish")))
    # A spec-perfect inscribed coin tangents all four edges, covering ~18% of a
    # thin border band, so flawless art legitimately scores ~0.82 purity. The
    # important assertion is that this does NOT trigger a warning.
    purity = r.get("cutout", {}).get("border_purity", 0)
    check("no false 'background not uniform' warning",
          not any("not uniform" in w for w in r.get("warnings", [])),
          f"purity={purity} warnings={r.get('warnings')}")
    check("purity within the expected inscribed-coin range",
          0.70 < purity <= 1.0, f"purity={purity}")
    if out.exists():
        arr = np.asarray(Image.open(out).convert("RGBA"))
        alpha = arr[..., 3]
        check("output has transparency", alpha.min() == 0 and alpha.max() == 255)
        h, w = alpha.shape
        # interior white highlight must still be opaque (flood must not leak in)
        check("interior survives cutout", alpha[h // 2 - 40, w // 2 - 40] > 240,
              f"alpha={alpha[h // 2 - 40, w // 2 - 40]}")
        # shadow must exist in the lower-right band, inside the frame
        band = alpha[h // 2 + 60 : h - 2, w // 2 + 60 : w - 2]
        check("shadow visible lower-right", band.max() > 0, f"band max={band.max()}")

    # ------------------------------------------------- 1a shadow fully visible
    print("\n[1a] coin at 70% fill -> shadow fits inside the frame")
    src1a = tmp / "coin_gold_03.png"
    add_spec_noise(make_coin(radius_frac=0.472)).save(src1a)
    r1a = run(src1a, tmp / "out1a.png", asset_id="coin_gold_03", need_cutout=True,
              width=1024, height=1024, fill_min=0.60, fill_max=0.83)
    a1a = np.asarray(Image.open(tmp / "out1a.png").convert("RGBA")).astype(np.float32)
    alpha1 = a1a[..., 3] / 255.0
    h1, w1 = alpha1.shape

    # The shadow is black and translucent - but the coin's own 6px black
    # outline is dark too, so darkness alone would count the outline's
    # antialiased rim. Exclude everything near the subject silhouette.
    subj = alpha1 >= 0.9
    grown = subj.copy()
    for _ in range(4):                       # tolerant dilation, ~4px
        g = grown.copy()
        g[1:, :] |= grown[:-1, :]
        g[:-1, :] |= grown[1:, :]
        g[:, 1:] |= grown[:, :-1]
        g[:, :-1] |= grown[:, 1:]
        grown = g
    shadow_px = (alpha1 > 0.01) & (alpha1 < 0.9) & (a1a[..., :3].max(axis=-1) < 40) & ~grown

    check("shadow pixels exist", shadow_px.sum() > 500, str(int(shadow_px.sum())))
    quad_lr = float(shadow_px[h1 // 2 :, w1 // 2 :].sum())
    quad_ul = float(shadow_px[: h1 // 2, : w1 // 2].sum())
    check("shadow falls lower-right (+4/+6)", quad_lr > max(1.0, quad_ul) * 5,
          f"lr={quad_lr:.0f} ul={quad_ul:.0f}")

    # Centroid offset: visible shadow crescent centre should sit below-right of
    # the subject centre, consistent with a +4/+6 translation.
    sy, sx = np.mgrid[0:h1, 0:w1]
    subj_cy, subj_cx = sy[subj].mean(), sx[subj].mean()
    sh_cy, sh_cx = sy[shadow_px].mean(), sx[shadow_px].mean()
    check("shadow centre offset down-right", sh_cy > subj_cy and sh_cx > subj_cx,
          f"shadow_c=({sh_cx:.0f},{sh_cy:.0f}) subj_c=({subj_cx:.0f},{subj_cy:.0f})")

    check("shadow stays clipped-free at 70% fill",
          r1a.get("finish", {}).get("shadow_clipped", 1.0) < 0.05,
          str(r1a.get("finish", {}).get("shadow_clipped")))

    # ------------------------------------------------------- 1b moderate coin
    print("\n[1b] smaller coin (~43% fill) -> should FAIL fill (too small)")
    src1b = tmp / "coin_gold_02.png"
    add_spec_noise(make_coin(radius_frac=0.37)).save(src1b)
    r1b = run(src1b, tmp / "out1b.png", asset_id="coin_gold_02", need_cutout=True,
              width=1024, height=1024, fill_min=0.73, fill_max=0.83)
    check("status Retry", r1b.get("status") == "Retry", str(r1b.get("status")))
    check("reason mentions fill", "Fill ratio" in r1b.get("error_reason", ""), r1b.get("error_reason", ""))
    print(f"        reason: {r1b.get('error_reason')}")

    # --------------------------------------------------------------- 2 too small
    print("\n[2] tiny coin -> should FAIL fill ratio")
    src2 = tmp / "coin_small.png"
    make_coin(radius_frac=0.18).save(src2)
    r2 = run(src2, tmp / "out2.png", asset_id="coin_small", need_cutout=True,
             width=1024, height=1024, fill_min=0.73, fill_max=0.83)
    check("status Retry", r2.get("status") == "Retry", str(r2.get("status")))
    check("exit 3", r2["_exit"] == 3, str(r2["_exit"]))
    check("reason mentions fill", "Fill ratio" in r2.get("error_reason", ""), r2.get("error_reason", ""))
    print(f"        reason: {r2.get('error_reason')}")

    # ---------------------------------------------------------------- 3 clipped
    print("\n[3] coin hanging off the edge -> should FAIL clipping")
    src3 = tmp / "coin_clip.png"
    make_coin(radius_frac=0.40, cx=0.50, cy=0.50).save(tmp / "tmpc.png")
    im = Image.open(tmp / "tmpc.png")
    shifted = Image.new("RGB", im.size, (255, 255, 255))
    shifted.paste(im, (-260, 0))                   # push subject off the left edge
    shifted.save(src3)
    r3 = run(src3, tmp / "out3.png", asset_id="coin_clip", need_cutout=True,
             width=1024, height=1024, fill_min=0.0, fill_max=1.0)
    check("status Retry", r3.get("status") == "Retry", str(r3.get("status")))
    check("clipping detected", "clipped" in r3.get("error_reason", "").lower(), r3.get("error_reason", ""))
    print(f"        reason: {r3.get('error_reason')}")

    # ------------------------------------------------------------- 4 aspect bad
    print("\n[4] 4:3 image for a 16:9 board -> should FAIL aspect")
    src4 = tmp / "board_bakery_01.png"
    Image.new("RGB", (1200, 900), (255, 255, 255)).save(src4)
    im4 = Image.open(src4)
    d = ImageDraw.Draw(im4)
    d.rectangle([10, 10, 1190, 890], fill=(240, 200, 170), outline=(0, 0, 0), width=6)
    im4.save(src4)
    r4 = run(src4, tmp / "out4.png", asset_id="board_bakery_01", layer_type="board_surface",
             need_cutout=False, width=1920, height=1080, fill_min=0.98, fill_max=1.0,
             allow_edge_bleed=True)
    check("status Retry", r4.get("status") == "Retry", str(r4.get("status")))
    check("aspect reported", "Aspect ratio" in r4.get("error_reason", ""), r4.get("error_reason", ""))
    print(f"        reason: {r4.get('error_reason')}")

    # ------------------------------------------------------- 5 board surface ok
    print("\n[5] clean 16:9 board surface (full-bleed to the edges) -> should PASS")
    src5 = tmp / "board_classic_01.png"
    im5 = Image.new("RGB", (1920, 1080), (255, 255, 255))
    # fill_max=1.00 for a board surface means "paint every pixel" - no margin,
    # no white letterbox, no decorative border inset.
    ImageDraw.Draw(im5).rectangle([0, 0, 1919, 1079], fill=(196, 226, 205))
    im5.save(src5)
    r5 = run(src5, tmp / "out5.png", asset_id="board_classic_01", layer_type="board_surface",
             need_cutout=False, width=1920, height=1080, fill_min=0.98, fill_max=1.0,
             allow_edge_bleed=True)
    check("status Done", r5.get("status") == "Done", r5.get("error_reason", ""))
    check("no shadow on full-bleed", r5.get("finish", {}).get("applied") is False, str(r5.get("finish")))

    # ------------------------------------------------- 5b board with margin
    print("\n[5b] board surface with a white margin -> should FAIL fill")
    src5b = tmp / "board_classic_02.png"
    im5b = Image.new("RGB", (1920, 1080), (255, 255, 255))
    ImageDraw.Draw(im5b).rectangle([60, 60, 1859, 1019], fill=(196, 226, 205))
    im5b.save(src5b)
    r5b = run(src5b, tmp / "out5b.png", asset_id="board_classic_02", layer_type="board_surface",
              need_cutout=False, width=1920, height=1080, fill_min=0.98, fill_max=1.0,
             allow_edge_bleed=True)
    check("status Retry", r5b.get("status") == "Retry", str(r5b.get("status")))
    print(f"        reason: {r5b.get('error_reason')}")

    # ----------------------------------------------------------- 6 missing file
    print("\n[6] missing input -> Invalid")
    r6 = run(tmp / "nope.png", tmp / "out6.png", asset_id="nope")
    check("status Invalid", r6.get("status") == "Invalid", str(r6.get("status")))
    check("exit 2", r6["_exit"] == 2, str(r6["_exit"]))

    # ------------------------------------------------------- 7 frame window
    print("\n[7] board_frame: window must be punched, rim must survive")
    src7 = tmp / "frame_classic_01.png"
    im7 = Image.new("RGB", (1920, 1080), (255, 255, 255))
    d7 = ImageDraw.Draw(im7)
    # a thick wooden frame with a white (transparent-to-be) window
    d7.rectangle([40, 40, 1879, 1039], fill=(214, 160, 106), outline=(0, 0, 0), width=8)
    d7.rectangle([180, 180, 1739, 899], fill=(255, 255, 255), outline=(0, 0, 0), width=8)
    im7.save(src7)
    r7 = run(src7, tmp / "out7.png", asset_id="frame_classic_01", layer_type="board_frame",
             need_cutout=True, punch_holes=True, width=1920, height=1080,
             fill_min=0.0, fill_max=1.0, allow_edge_bleed=True)
    check("status Done", r7.get("status") == "Done", r7.get("error_reason", ""))
    check("holes punched", r7.get("cutout", {}).get("holes_punched") is True, str(r7.get("cutout")))
    a7 = np.asarray(Image.open(tmp / "out7.png").convert("RGBA"))[..., 3]
    h7, w7 = a7.shape
    check("window centre transparent", a7[h7 // 2, w7 // 2] == 0, f"alpha={a7[h7 // 2, w7 // 2]}")
    check("frame rim opaque", a7[h7 // 2, 100] > 240, f"alpha={a7[h7 // 2, 100]}")

    print("\n[7b] coin with a highlight must NOT have its highlight punched out")
    src7b = tmp / "coin_gold_04.png"
    add_spec_noise(make_coin(radius_frac=0.50)).save(src7b)
    r7b = run(src7b, tmp / "out7b.png", asset_id="coin_gold_04", need_cutout=True,
              punch_holes=True, width=1024, height=1024, fill_min=0.60, fill_max=0.83)
    check("coin still passes", r7b.get("status") == "Done", r7b.get("error_reason", ""))
    check("coin highlight not punched", r7b.get("cutout", {}).get("holes_punched") is False,
          str(r7b.get("cutout")))

    print("\n" + "=" * 62)
    print(f"{len(PASS)} passed, {len(FAIL)} failed")
    if FAIL:
        for f in FAIL:
            print(f"  failed: {f}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
