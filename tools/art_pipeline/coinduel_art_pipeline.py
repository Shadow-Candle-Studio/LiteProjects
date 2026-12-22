#!/usr/bin/env python3
"""
CoinDuel art pipeline — HITL post-processing + deterministic QA gate.

One file, no GPU, no ML weights required. Reads a raw AI-generated PNG, and:

  1. CUTOUT      white-background removal -> straight-alpha transparent PNG
                 (border flood-fill + soft threshold + despill, no halo)
  2. QA GATE     aspect ratio / fill ratio / edge clipping / centering
                 -> machine-readable verdict, never an opinion
  3. FINISH      unified 2.5D "paper-cut" bevel + one ambient shadow
                 stamped at exactly +4px X / +6px Y for every asset
  4. REPORT      single-line JSON on stdout for n8n to parse

Exit codes (n8n Execute Command reads these):
  0  QA passed  -> route to 02_Approved_Assets
  3  QA failed  -> route to 99_Rejected, status Retry
  2  hard error -> bad input/params, status Invalid

Usage (the way n8n calls it):

  python3 coinduel_art_pipeline.py \
      --in  /data/in/coin_gold_01.png \
      --out /data/out/coin_gold_01.png \
      --asset-id coin_gold_01 --layer-type coin_token --theme classic \
      --need-cutout true --width 1024 --height 1024 \
      --fill-min 0.73 --fill-max 0.83 \
      --json-out /data/out/coin_gold_01.json

Usage (human debugging a single file):

  python3 coinduel_art_pipeline.py --in raw.png --out out.png \
      --asset-id test --need-cutout true --fill-min 0.0 --fill-max 1.0 \
      --debug-dir ./debug
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

__version__ = "1.1.0"

# --------------------------------------------------------------------------- #
# Tunables                                                                     #
# --------------------------------------------------------------------------- #

ALPHA_QA_THRESHOLD = 0.5     # a pixel counts as "solid" at >= 50% alpha
ALPHA_VISIBLE = 0.04         # below this we treat alpha as noise
WHITE_CUT = 246.0            # "near white" for non-cutout content detection
# A clipped subject leaves a long contiguous run on a canvas border. But an
# inscribed circle (the 78.5% = pi/4 fill case) *tangents* every border, and
# antialiasing turns that tangency into an ~80px run on a 1024 canvas (8%).
# Run length therefore cannot distinguish the two. Edge *coverage* can: a
# tangent circle covers ~8-10% of each edge, while a genuinely cut-off subject
# covers 25%+ of at least one edge.
CLIP_EDGE_COVERAGE = 0.25
DEFAULT_CENTER_TOL = 0.06    # max bbox-centre drift, fraction of half-canvas
MAX_PROC_SIDE = 640          # mask estimation works at <= this size
# A frame window must be a large enclosed gap. A coin's specular highlight is
# also enclosed near-white, but only ~2-4% of the canvas, so this threshold
# keeps highlights solid while still punching a real frame window.
HOLE_MIN_FRAC = 0.08


# --------------------------------------------------------------------------- #
# Small numeric helpers (numpy only - keeps the n8n image slim)                #
# --------------------------------------------------------------------------- #

def _box_radius_for_sigma(sigma: float) -> int:
    """3 chained box blurs have variance r(r+1); invert that."""
    if sigma <= 0:
        return 0
    return max(0, int(round((math.sqrt(1.0 + 4.0 * sigma * sigma) - 1.0) / 2.0)))


def _box1d(a: np.ndarray, r: int, axis: int) -> np.ndarray:
    if r <= 0:
        return a
    a = np.moveaxis(a, axis, -1)
    pad = np.zeros(a.shape[:-1] + (r,), dtype=np.float32)
    p = np.concatenate([pad, a.astype(np.float32, copy=False), pad], axis=-1)
    cs = np.concatenate(
        [np.zeros(p.shape[:-1] + (1,), np.float32), np.cumsum(p, axis=-1, dtype=np.float64)],
        axis=-1,
    )
    out = (cs[..., 2 * r + 1 :] - cs[..., : -(2 * r + 1)]) / float(2 * r + 1)
    return np.moveaxis(out.astype(np.float32), -1, axis)


def gaussian(a: np.ndarray, sigma: float) -> np.ndarray:
    """Zero-padded gaussian (correct for alpha: outside the canvas is empty)."""
    r = _box_radius_for_sigma(sigma)
    if r <= 0:
        return a.astype(np.float32, copy=False)
    out = a.astype(np.float32, copy=False)
    for _ in range(3):
        out = _box1d(out, r, axis=0)
        out = _box1d(out, r, axis=1)
    return out


def _shift(a: np.ndarray, dy: int, dx: int) -> np.ndarray:
    """Integer translate with zero fill (numpy roll wraps - we do not want that)."""
    out = np.zeros_like(a)
    h, w = a.shape[:2]
    ys, yd = (slice(0, h - dy), slice(dy, h)) if dy >= 0 else (slice(-dy, h), slice(0, h + dy))
    xs, xd = (slice(0, w - dx), slice(dx, w)) if dx >= 0 else (slice(-dx, w), slice(0, w + dx))
    out[yd, xd] = a[ys, xs]
    return out


def _resize(a: np.ndarray, w: int, h: int, resample: int) -> np.ndarray:
    mode = "F" if a.dtype == np.float32 else "L"
    return np.asarray(Image.fromarray(a.astype(np.float32), mode=mode).resize((w, h), resample),
                      dtype=np.float32)


def _flood(seed: np.ndarray, passable: np.ndarray, max_iter: int = 4096) -> np.ndarray:
    """4-connected flood fill from `seed` through `passable` (bool arrays)."""
    cur = seed & passable
    for _ in range(max_iter):
        nxt = cur.copy()
        nxt[1:, :] |= cur[:-1, :]
        nxt[:-1, :] |= cur[1:, :]
        nxt[:, 1:] |= cur[:, :-1]
        nxt[:, :-1] |= cur[:, 1:]
        nxt &= passable
        if np.array_equal(nxt, cur):
            return cur
        cur = nxt
    return cur


# --------------------------------------------------------------------------- #
# Image I/O                                                                    #
# --------------------------------------------------------------------------- #

def load_rgba(path: Path) -> np.ndarray:
    """Always (H, W, 4) float32 in 0..255, straight (non-premultiplied) alpha."""
    with Image.open(path) as im:
        im = im.convert("RGBA")  # flattens palette/16-bit safely
        return np.asarray(im, dtype=np.float32)


def save_rgba(arr: np.ndarray, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA").save(
        path, format="PNG", optimize=True
    )


# --------------------------------------------------------------------------- #
# Cutout                                                                       #
# --------------------------------------------------------------------------- #

@dataclass
class CutoutInfo:
    applied: bool = False
    method: str = "none"
    bg_color: list[float] = field(default_factory=list)
    border_purity: float = 1.0
    noise_sigma: float = 0.0
    t_lo: float = 0.0
    t_hi: float = 0.0
    had_alpha: bool = False
    holes_punched: bool = False


def estimate_border_color(rgb: np.ndarray) -> tuple[np.ndarray, float, float]:
    """
    Median background colour of the outer band, plus a noise sigma.

    The band is intentionally thin (2%): it captures the generator's page
    background, which for detachable layers is always a margin.

    The returned *purity* is only a soft signal and is deliberately tolerant.
    A spec-perfect coin is an inscribed circle (78.5% fill = pi/4) that
    tangents all four edges, so it legitimately covers ~25% of a thin border
    band - pure art can therefore score ~0.75. Purity only drops sharply when
    the background is actually dirty or the subject bleeds into the margin,
    which is what this metric is for.
    """
    h, w = rgb.shape[:2]
    band = max(2, int(round(min(h, w) * 0.02)))
    ring = np.concatenate(
        [
            rgb[:band, :, :].reshape(-1, 3),
            rgb[-band:, :, :].reshape(-1, 3),
            rgb[:, :band, :].reshape(-1, 3),
            rgb[:, -band:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    bg = np.median(ring, axis=0)
    dist = np.sqrt(((ring - bg) ** 2).sum(axis=1))
    purity = float((dist <= 18.0).mean())
    mad = float(np.median(np.abs(dist - np.median(dist))))
    sigma = max(1.5, 1.4826 * mad)
    return bg.astype(np.float32), purity, sigma


def _white_distance(rgb: np.ndarray, bg: np.ndarray) -> np.ndarray:
    """Perceptual-ish distance from the background colour, 0..255 scale."""
    d = rgb - bg
    # weight green most (Rec.709 luma-ish), scale back to 0..255
    lum = 0.2126 * d[..., 0] + 0.7152 * d[..., 1] + 0.0722 * d[..., 2]
    chroma = np.sqrt((d ** 2).sum(axis=-1) - lum ** 2).clip(0.0)
    return np.sqrt(lum ** 2 + 1.6 * chroma ** 2)


def cutout(rgba: np.ndarray, info: CutoutInfo, punch_holes: bool = False) -> np.ndarray:
    """
    Remove a (near-)uniform background. Designed for flat pastel art on pure
    white: the black outline blocks the flood, so interior whites survive.

    Strategy: estimate bg -> distance field -> flood the *connected* background
    -> alpha = 1 - background_probability -> despill the antialiased rim.

    Enclosed regions (e.g. a white highlight inside the coin) are unreachable
    from the border, so they stay fully opaque - that is the whole point of
    flooding instead of keying on "is this pixel white".

    punch_holes=True additionally clears *enclosed* near-white regions when
    they are large enough to be a frame window rather than a highlight. Needed
    for board_frame, whose centre must be transparent so the board shows
    through. Only meaningful with a generous HOLE_MIN_FRAC - see callers.
    """
    h, w = rgba.shape[:2]
    rgb = rgba[..., :3]
    a_in = rgba[..., 3] / 255.0

    info.had_alpha = bool(a_in.min() < 0.98)

    # Some generators already hand us a real alpha channel - trust it.
    if info.had_alpha and float((a_in < ALPHA_VISIBLE).mean()) > 0.02:
        info.applied = True
        info.method = "existing-alpha"
        return rgba

    bg, purity, sigma_noise = estimate_border_color(rgb)
    info.bg_color = [round(float(v), 1) for v in bg]
    info.border_purity = round(purity, 4)
    info.noise_sigma = round(sigma_noise, 2)

    t_lo = float(max(6.0, 3.0 * sigma_noise))
    t_hi = float(max(22.0, 2.4 * t_lo))
    info.t_lo, info.t_hi = round(t_lo, 2), round(t_hi, 2)

    # --- work small for the flood, then upsample the decision ---------------
    scale = min(1.0, MAX_PROC_SIDE / float(max(h, w)))
    sw, sh = max(8, int(round(w * scale))), max(8, int(round(h * scale)))
    d_small = _resize(_white_distance(rgb, bg), sw, sh, Image.BILINEAR)

    border_seed = np.zeros((sh, sw), dtype=bool)
    border_seed[0, :] = border_seed[-1, :] = True
    border_seed[:, 0] = border_seed[:, -1] = True
    seed = border_seed & (d_small <= t_lo)
    passable = d_small <= max(t_lo, t_hi * 0.5)
    bg_small = _flood(seed, passable)

    if punch_holes:
        enclosed = passable & ~bg_small
        enclosed_area = float(enclosed.sum()) / float(sh * sw)
        info.holes_punched = enclosed_area >= HOLE_MIN_FRAC
        if info.holes_punched:
            # seed from every enclosed pixel at once: disconnected holes fill
            # in the same pass, no per-component labelling required
            bg_small = bg_small | _flood(enclosed, passable)

    bg_prob = _resize(bg_small.astype(np.float32), w, h, Image.NEAREST)
    bg_prob = gaussian(bg_prob, max(0.6, 0.8 * scale))
    # remap so the ramp is centred on 0.5 coverage (gaussian blur flattens it)
    bg_prob = np.clip((bg_prob - 0.20) / 0.60, 0.0, 1.0)
    bg_prob = bg_prob * bg_prob * (3.0 - 2.0 * bg_prob)

    alpha = np.clip(1.0 - bg_prob, 0.0, 1.0)
    # kill stray near-white speckle the flood could not reach in the bg area
    d_full = _white_distance(rgb, bg)
    alpha = np.where((alpha < 0.98) & (d_full < t_lo * 0.6), 0.0, alpha)

    # --- despill the antialiased rim (kills the pinkish/grey halo) ----------
    a3 = alpha[..., None]
    edge = (alpha > 0.02) & (alpha < 0.985)
    fg = (rgb - bg * (1.0 - a3)) / np.maximum(a3, 0.25)
    rgb_out = np.where(edge[..., None], fg, rgb)

    out = np.dstack([np.clip(rgb_out, 0, 255), alpha * 255.0]).astype(np.float32)
    info.applied = True
    info.method = "flood-white+holes" if info.holes_punched else "flood-white"
    return out


# --------------------------------------------------------------------------- #
# Metrics + QA                                                                 #
# --------------------------------------------------------------------------- #

@dataclass
class Rule:
    need_cutout: bool = True
    fill_min: float = 0.0
    fill_max: float = 1.0
    target_w: int = 0
    target_h: int = 0
    aspect_tol: float = 0.02
    center_tol: float = DEFAULT_CENTER_TOL
    # A spec-perfect inscribed coin covers ~18% of a thin border band, so
    # flawless art scores ~0.82 purity. Only a genuinely dirty background
    # (gradient, vignette, paper texture) drops below ~0.65, so anything
    # stricter than that would warn on good assets.
    min_border_purity: float = 0.65
    # board_surface and board_frame are designed to bleed past the canvas edge
    # (a surface must tile; a frame must sit flush), so edge contact and
    # off-centre framing are correct for them, not defects. Driven by the
    # Style_Rules sheet rather than guessed from the layer name.
    allow_edge_bleed: bool = False


def content_mask(rgba: np.ndarray, need_cutout: bool):
    """
    cutout  -> alpha silhouette
    opaque  -> "opaque AND not near-white", so a generator that letterboxes a
               board surface with white margins is caught by the fill check,
               while transparent padding never counts as paint.
    """
    alpha = rgba[..., 3] / 255.0
    if need_cutout:
        return alpha >= ALPHA_QA_THRESHOLD, alpha
    opaque = alpha > 0.5
    rgb = rgba[..., :3]
    near_white = rgb.min(axis=-1) >= WHITE_CUT
    mask = opaque & ~near_white
    return mask, mask.astype(np.float32)


def measure(rgba: np.ndarray, rule: Rule) -> dict[str, Any]:
    h, w = rgba.shape[:2]
    mask, _soft = content_mask(rgba, rule.need_cutout)
    area = float(mask.sum())
    fill = area / float(w * h)

    ys, xs = np.where(mask)
    if area > 0:
        x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
        dx = (cx - (w - 1) / 2.0) / (w / 2.0)
        dy = (cy - (h - 1) / 2.0) / (h / 2.0)
    else:
        x0 = x1 = y0 = y1 = 0
        bw = bh = 0
        dx = dy = 0.0

    # --- clipping: fraction of each canvas edge the subject occupies --------
    coverage = {
        "top": float(mask[0, :].mean()),
        "bottom": float(mask[-1, :].mean()),
        "left": float(mask[:, 0].mean()),
        "right": float(mask[:, -1].mean()),
    }
    clipped = [f"{side}" for side, cov in coverage.items() if cov >= CLIP_EDGE_COVERAGE]
    clipped_frac = [f"{side} ({coverage[side] * 100:.0f}%)" for side in clipped]

    return {
        "width": w,
        "height": h,
        "aspect": round(w / float(h), 4),
        "target_aspect": round(rule.target_w / float(rule.target_h), 4)
        if rule.target_w and rule.target_h
        else None,
        "fill_ratio": round(fill, 4),
        "fill_pct": f"{fill * 100:.1f}%",
        "fill_min": rule.fill_min,
        "fill_max": rule.fill_max,
        "bbox": [x0, y0, bw, bh],
        "bbox_center_dx": round(dx, 4),
        "bbox_center_dy": round(dy, 4),
        "center_dev": round(max(abs(dx), abs(dy)), 4),
        "center_tol": rule.center_tol,
        "edge_coverage": {k: round(v, 4) for k, v in coverage.items()},
        "clipped_edges": clipped_frac,
        "solidity": round(area / float(bw * bh), 4) if bw and bh else 0.0,
    }


def qa(metrics: dict[str, Any], rule: Rule) -> tuple[bool, list[str], list[str]]:
    """Returns (passed, hard_failures, warnings). Messages are employee-facing."""
    fails: list[str] = []
    warns: list[str] = []

    # 1) aspect ratio - always measured on the SOURCE, before any resize
    if metrics["target_aspect"]:
        ta = metrics["target_aspect"]
        if abs(metrics["aspect"] - ta) > ta * rule.aspect_tol:
            fails.append(
                f"Aspect ratio {metrics['width']}x{metrics['height']} "
                f"({metrics['aspect']:.3f}) is not {ta:.3f} (+/-{rule.aspect_tol * 100:.0f}%)"
            )

    # 2) fill ratio - wording matters, employees read this
    fill = metrics["fill_ratio"]
    if fill < rule.fill_min:
        fails.append(
            f"Fill ratio {metrics['fill_pct']} is below {rule.fill_min * 100:.0f}% minimum"
        )
    elif fill > rule.fill_max:
        fails.append(
            f"Fill ratio {metrics['fill_pct']} is above {rule.fill_max * 100:.0f}% maximum "
            f"(subject touches or overflows the canvas)"
        )

    # 3) clipped at the canvas edge - bleed layers are exempt by design
    if metrics["clipped_edges"] and not rule.allow_edge_bleed:
        fails.append("Subject clipped at canvas edge: " + ", ".join(metrics["clipped_edges"]))

    # 4) centring - meaningless for a layer that is supposed to fill the frame
    if not rule.allow_edge_bleed and metrics["center_dev"] > rule.center_tol:
        fails.append(
            f"Subject off-centre (dx={metrics['bbox_center_dx'] * 100:+.1f}%, "
            f"dy={metrics['bbox_center_dy'] * 100:+.1f}%, "
            f"max {rule.center_tol * 100:.0f}%)"
        )

    # soft signals
    if rule.target_w and rule.target_h:
        if metrics["width"] < rule.target_w * 0.9 or metrics["height"] < rule.target_h * 0.9:
            warns.append(
                f"Source {metrics['width']}x{metrics['height']} is below spec "
                f"{rule.target_w}x{rule.target_h} - upscaled, will look soft"
            )
    if metrics["solidity"] and metrics["solidity"] < 0.45:
        warns.append(f"Silhouette is very thin (solidity {metrics['solidity']:.2f})")

    return (len(fails) == 0), fails, warns


# --------------------------------------------------------------------------- #
# Fit + 2.5D paper-cut finish                                                  #
# --------------------------------------------------------------------------- #

def place_on_canvas(rgba: np.ndarray, w: int, h: int) -> np.ndarray:
    """
    Centre the subject on an (w, h) canvas. Never enlarges - it only shrinks a
    subject that would otherwise overflow, so the fill ratio the QA gate just
    validated is preserved for review.

    Note: on max-fill assets (a coin inscribed at 78.5%) up to ~6px of the soft
    ambient shadow can fall outside the frame. That is intentional - the shadow
    is lowest-contrast exactly there, and shrinking the subject to make room
    would break the fill spec instead.
    """
    mask = rgba[..., 3] / 255.0 >= ALPHA_QA_THRESHOLD
    if not mask.any():
        return np.zeros((h, w, 4), np.float32)

    ys, xs = np.where(mask)
    y0, y1, x0, x1 = int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())
    x0, y0 = max(0, x0 - 2), max(0, y0 - 2)
    x1, y1 = min(rgba.shape[1] - 1, x1 + 2), min(rgba.shape[0] - 1, y1 + 2)
    sub = rgba[y0 : y1 + 1, x0 : x1 + 1]

    sh, sw = sub.shape[:2]
    scale = min(1.0, w / float(sw), h / float(sh))
    nw, nh = max(1, int(round(sw * scale))), max(1, int(round(sh * scale)))

    im = Image.fromarray(np.clip(sub, 0, 255).astype(np.uint8), "RGBA")
    if (nw, nh) != (sw, sh):
        im = im.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    canvas.alpha_composite(im, ((w - nw) // 2, (h - nh) // 2))
    return np.asarray(canvas, dtype=np.float32)


def normalize_resolution(rgba: np.ndarray, w: int, h: int) -> np.ndarray:
    """Resample to the exact spec size (aspect is already validated)."""
    if (rgba.shape[1], rgba.shape[0]) == (w, h):
        return rgba
    im = Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), "RGBA").resize(
        (w, h), Image.LANCZOS
    )
    return np.asarray(im, dtype=np.float32)


def papercut_finish(
    rgba: np.ndarray,
    bevel: float = 5.0,
    bevel_gain: float = 0.20,
    shadow_dx: int = 4,
    shadow_dy: int = 6,
    shadow_blur: float = 7.0,
    shadow_opacity: float = 0.22,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    One deterministic lighting model for the whole game:
      * inner bevel: light from top-left (paper-cut rim highlight + shade)
      * ambient shadow: solid black, offset +4/+6, soft, single opacity

    The shadow offset is applied verbatim and never clamped, so every asset in
    the game is lit from the identical angle. If the subject fills the frame
    (a 78.5% inscribed coin touches all four borders) the shadow *will* run off
    the canvas; we measure exactly how much and report it rather than quietly
    shrinking the subject, which would break the fill spec instead.
    """
    h, w = rgba.shape[:2]
    alpha = rgba[..., 3] / 255.0
    rgb = rgba[..., :3]

    # --- inner bevel -------------------------------------------------------
    ab = gaussian(alpha, max(1.0, bevel * 0.55))
    off = max(1, int(round(bevel * 0.5)))
    rim_light = np.clip(ab - _shift(ab, -off, -off), 0.0, 1.0)   # top-left rim
    rim_dark = np.clip(_shift(ab, off, off) - ab, 0.0, 1.0)       # bottom-right rim
    shade = 1.0 + bevel_gain * (rim_light - 0.85 * rim_dark)
    rgb = np.clip(rgb * shade[..., None], 0, 255)

    subject = np.dstack([rgb, rgba[..., 3]])

    # --- ambient shadow ----------------------------------------------------
    if shadow_opacity <= 0.0:
        shadow_alpha = np.zeros((h, w), np.float32)
        clip_frac = 0.0
    else:
        shadow_alpha = gaussian(alpha, shadow_blur) * float(shadow_opacity)
        shadow_alpha = _shift(shadow_alpha, shadow_dy, shadow_dx)

        # how much shadow mass fell outside the canvas (0..1)?
        raw_mass = float((gaussian(alpha, shadow_blur) * shadow_opacity).sum())
        clip_frac = 0.0
        if raw_mass > 0:
            clip_frac = max(0.0, 1.0 - float(shadow_alpha.sum()) / raw_mass)

    base = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sh_img = np.zeros((h, w, 4), np.float32)
    sh_img[..., 3] = np.clip(shadow_alpha, 0, 1) * 255.0
    base.alpha_composite(Image.fromarray(sh_img.astype(np.uint8), "RGBA"))

    top = Image.fromarray(np.clip(subject, 0, 255).astype(np.uint8), "RGBA")
    base.alpha_composite(top)

    return np.asarray(base, dtype=np.float32), {
        "bevel_px": bevel,
        "bevel_gain": bevel_gain,
        "shadow_offset": [shadow_dx, shadow_dy],
        "shadow_blur_px": shadow_blur,
        "shadow_opacity": shadow_opacity,
        "shadow_clipped": round(clip_frac, 4),
    }


# --------------------------------------------------------------------------- #
# Orchestration                                                                #
# --------------------------------------------------------------------------- #

def parse_bool(v: Any, default: bool = True) -> bool:
    if v is None:
        return default
    if isinstance(v, bool):
        return v
    return str(v).strip().lower() in ("1", "true", "yes", "y", "t")


def run(args: argparse.Namespace) -> dict[str, Any]:
    t0 = time.time()
    src = Path(args.inp)
    out_path = Path(args.out)
    report: dict[str, Any] = {
        "ok": False,
        "asset_id": args.asset_id,
        "layer_type": args.layer_type,
        "theme": args.theme,
        "status": "Invalid",
        "error_reason": "",
        "warnings": [],
        "pipeline_version": __version__,
    }

    if not src.exists():
        report["error_reason"] = f"Input file not found: {src}"
        return report

    rule = Rule(
        need_cutout=parse_bool(args.need_cutout, True),
        fill_min=float(args.fill_min),
        fill_max=float(args.fill_max),
        target_w=int(args.width or 0),
        target_h=int(args.height or 0),
        center_tol=float(args.max_center_dev),
        allow_edge_bleed=parse_bool(args.allow_edge_bleed, False),
    )

    rgba = load_rgba(src)
    report["source"] = {"width": rgba.shape[1], "height": rgba.shape[0]}

    # --- 0. aspect gate FIRST, on the untouched source ----------------------
    # Resizing before this check would normalise the aspect ratio and make the
    # QA gate unable to ever fail it.
    if rule.target_w and rule.target_h:
        src_aspect = rgba.shape[1] / float(rgba.shape[0])
        tgt_aspect = rule.target_w / float(rule.target_h)
        if abs(src_aspect - tgt_aspect) > tgt_aspect * rule.aspect_tol:
            report["status"] = "Retry"
            report["error_reason"] = (
                f"Aspect ratio {rgba.shape[1]}x{rgba.shape[0]} ({src_aspect:.3f}) "
                f"is not {tgt_aspect:.3f} (+/-{rule.aspect_tol * 100:.0f}%)"
            )
            report["failures"] = [report["error_reason"]]
            report["elapsed_ms"] = int((time.time() - t0) * 1000)
            return report

    # --- 1. cutout ---------------------------------------------------------
    info = CutoutInfo()
    if rule.need_cutout:
        rgba = cutout(rgba, info, punch_holes=parse_bool(args.punch_holes, False))
    else:
        info.method = "skipped (need_cutout=FALSE)"

    # --- 2. QA gate on the cut-out subject ---------------------------------
    metrics = measure(rgba, rule)
    passed, fails, warns = qa(metrics, rule)
    if info.applied and info.border_purity < rule.min_border_purity:
        warns.append(
            f"Background not uniform (border purity {info.border_purity * 100:.0f}%) - "
            "cutout may have eaten part of the subject or left a haze"
        )

    report.update(
        {
            "cutout": {
                "applied": info.applied,
                "method": info.method,
                "bg_color": info.bg_color,
                "border_purity": info.border_purity,
                "holes_punched": info.holes_punched,
                "t_lo": info.t_lo,
                "t_hi": info.t_hi,
            },
            "metrics": metrics,
            "warnings": warns,
        }
    )

    if not passed:
        report["status"] = "Retry"
        report["error_reason"] = " | ".join(fails)
        report["failures"] = fails
        report["elapsed_ms"] = int((time.time() - t0) * 1000)
        return report

    # --- 3. normalise to spec size, then finish ----------------------------
    w = rule.target_w or rgba.shape[1]
    h = rule.target_h or rgba.shape[0]

    if rule.need_cutout:
        rgba = place_on_canvas(rgba, w, h)
        final, finfo = papercut_finish(
            rgba,
            bevel=float(args.bevel),
            bevel_gain=float(args.bevel_gain),
            shadow_dx=int(args.shadow_dx),
            shadow_dy=int(args.shadow_dy),
            shadow_blur=float(args.shadow_blur),
            shadow_opacity=float(args.shadow_opacity),
        )
        report["finish"] = finfo
    else:
        # full-bleed layers get no shadow/bevel - a board surface must tile
        # seamlessly with its neighbours, so any rim shading would show a seam
        final = normalize_resolution(rgba, w, h)
        report["finish"] = {"applied": False, "reason": "need_cutout=FALSE (full-bleed layer)"}

    save_rgba(final, out_path)

    if args.debug_dir:
        dbg = Path(args.debug_dir)
        dbg.mkdir(parents=True, exist_ok=True)
        mask, _ = content_mask(rgba, rule.need_cutout)
        Image.fromarray((mask * 255).astype(np.uint8), "L").save(
            dbg / f"{args.asset_id or 'debug'}_mask.png"
        )
        save_rgba(final, dbg / f"{args.asset_id or 'debug'}_final.png")

    data = out_path.read_bytes()
    report.update(
        {
            "ok": True,
            "status": "Done",
            "error_reason": "",
            "output_path": str(out_path),
            "output_sha1": hashlib.sha1(data).hexdigest(),
            "output_bytes": len(data),
            "output_size": {"width": final.shape[1], "height": final.shape[0]},
            "metrics_final": measure(final, rule),
            "elapsed_ms": int((time.time() - t0) * 1000),
        }
    )
    return report


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="coinduel_art_pipeline",
        description="CoinDuel HITL art pipeline: cutout -> QA gate -> 2.5D paper-cut finish",
    )
    p.add_argument("--in", dest="inp", required=True, help="raw generated PNG")
    p.add_argument("--out", required=True, help="destination PNG (approved asset)")
    p.add_argument("--asset-id", default="", help="e.g. coin_gold_01")
    p.add_argument("--layer-type", default="", help="coin_token|board_surface|board_frame|ui_element")
    p.add_argument("--theme", default="classic")
    p.add_argument("--need-cutout", default="true", help="true|false")
    p.add_argument(
        "--punch-holes",
        default="false",
        help="true for board_frame: also clear large enclosed near-white regions (the window)",
    )
    p.add_argument("--width", type=int, default=0, help="target width from specs")
    p.add_argument("--height", type=int, default=0, help="target height from specs")
    p.add_argument("--fill-min", type=float, default=0.0)
    p.add_argument("--fill-max", type=float, default=1.0)
    p.add_argument("--max-center-dev", type=float, default=DEFAULT_CENTER_TOL)
    p.add_argument(
        "--allow-edge-bleed",
        default="false",
        help="true for board_surface/board_frame: edge contact and off-centre framing are intentional",
    )
    p.add_argument("--bevel", type=float, default=5.0, help="bevel radius in px")
    p.add_argument("--bevel-gain", type=float, default=0.20)
    p.add_argument("--shadow-dx", type=int, default=4)
    p.add_argument("--shadow-dy", type=int, default=6)
    p.add_argument("--shadow-blur", type=float, default=7.0)
    p.add_argument("--shadow-opacity", type=float, default=0.22)
    p.add_argument("--json-out", default="", help="also write the report here")
    p.add_argument("--debug-dir", default="")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        report = run(args)
    except Exception as exc:  # noqa: BLE001 - the report *is* the error channel
        report = {
            "ok": False,
            "asset_id": args.asset_id,
            "status": "Invalid",
            "error_reason": f"{type(exc).__name__}: {exc}",
            "traceback": traceback.format_exc(limit=6),
            "pipeline_version": __version__,
        }

    line = json.dumps(report, ensure_ascii=False)
    if args.json_out:
        Path(args.json_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json_out).write_text(line, encoding="utf-8")
    print(line, flush=True)

    if report.get("status") == "Done":
        return 0
    if report.get("status") == "Retry":
        return 3
    return 2


if __name__ == "__main__":
    sys.exit(main())
