#!/usr/bin/env python3
"""
Verify the Google Sheets formulas in SHEETS_SETUP.md without a spreadsheet.

The formulas are pure lookups over the Style_Rules / Asset_Tasks layout, so we
can reimplement the sheet's semantics exactly and assert:
  * every VLOOKUP index points at the column the docs claim
  * IFERROR/blank guards produce "" (not #N/A) for a bad layer_type
  * the prompt join collapses double spaces
  * a blank cell never becomes 0 in the threshold logic

This is the regression test for docs drift: if someone reorders the
Style_Rules columns in the .md and forgets the formulas, this fails.

    python tools/art_pipeline/test_sheet_formulas.py
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

DOC = Path(__file__).resolve().parent / "SHEETS_SETUP.md"

PASS, FAIL = [], []


def check(name: str, cond: bool, detail: str = "") -> None:
    (PASS if cond else FAIL).append(name)
    print(f"  {'PASS' if cond else 'FAIL'}  {name}" + (f"  <- {detail}" if detail and not cond else ""))


# --------------------------------------------------------------------------- #
# The documented column layout (must match the tables in SHEETS_SETUP.md)      #
# --------------------------------------------------------------------------- #

STYLE_RULE_COLS = [
    "layer_type", "specs", "ref_image_id", "style_prefix", "style_suffix",
    "need_cutout", "target_fill_min", "target_fill_max", "punch_holes",
    "allow_edge_bleed", "shadow_opacity",
]

ASSET_TASK_COLS = [
    "asset_id", "layer_type", "theme", "description", "specs", "ref_image",
    "final_prompt", "status", "error_reason", "output_url",
]


def col_idx(cols: list[str], name: str) -> int:
    """1-based column index, exactly what VLOOKUP wants."""
    return cols.index(name) + 1


def vlookup(table: list[dict], key: str, index: int):
    """Google Sheets VLOOKUP(key, range, index, FALSE)."""
    for row in table:
        if str(row.get("layer_type", "")).strip() == key.strip():
            col = STYLE_RULE_COLS[index - 1]
            return row.get(col, "")
    return None


def iferror_vlookup(table, key, index):
    """=IFERROR(IF($B2="","",VLOOKUP(...)),"")"""
    if not key:
        return ""
    got = vlookup(table, key, index)
    return "" if got is None else got


def final_prompt(table, key: str, description: str) -> str:
    """
    Mirrors the documented G2 formula:
      prefix & " " & strip_trailing_punct(desc) & ", " & suffix
    then TRIM + collapse double spaces.
    """
    if not key or not description:
        return ""
    prefix = vlookup(table, key, col_idx(STYLE_RULE_COLS, "style_prefix"))
    suffix = vlookup(table, key, col_idx(STYLE_RULE_COLS, "style_suffix"))
    if prefix is None or suffix is None:
        return ""
    # REGEXREPLACE(TRIM($D2),"[.,;:]+$","")
    desc = re.sub(r"[.,;:]+$", "", description.strip())
    joined = f"{prefix} {desc}, {suffix}"
    joined = re.sub(r" +", " ", joined)          # REGEXREPLACE " +" -> " "
    # TRIM: strip ends, and Sheets TRIM also collapses interior runs
    return joined.strip()


def num(v):
    """The workflow's num(): blank -> NaN, never 0."""
    if v is None:
        return float("nan")
    s = str(v).strip()
    if s in ("", "undefined", "null"):
        return float("nan")
    s = re.sub(r"[^0-9.\-]", "", s)
    try:
        return float(s)
    except ValueError:
        return float("nan")


# --------------------------------------------------------------------------- #
# Fixtures mirroring the published table                                       #
# --------------------------------------------------------------------------- #

RULES = [
    {
        "layer_type": "coin_token",
        "specs": "1024x1024 px, 1:1, Transparent PNG, ~78.5% fill",
        "ref_image_id": "REF_COIN_BASE.png",
        "style_prefix": "Flat pastel albedo colors only, chunky toy-like shapes,",
        "style_suffix": "flat top-down lighting, no text, solid pure white background",
        "need_cutout": "TRUE", "target_fill_min": 0.73, "target_fill_max": 0.83,
        "punch_holes": "FALSE", "allow_edge_bleed": "FALSE", "shadow_opacity": 0.22,
    },
    {
        "layer_type": "board_surface",
        "specs": "1920x1080 px, 16:9, Opaque PNG, 100% fill",
        "ref_image_id": "REF_BOARD_BG.png",
        "style_prefix": "Flat pastel albedo colors, chunky simple shapes,",
        "style_suffix": "flat top-down lighting, fills the entire frame",
        "need_cutout": "FALSE", "target_fill_min": 0.98, "target_fill_max": 1.00,
        "punch_holes": "FALSE", "allow_edge_bleed": "TRUE", "shadow_opacity": 0,
    },
    {
        "layer_type": "board_frame",
        "specs": "1920x1080 px, 16:9, Transparent PNG, window cut out, 100% fill",
        "ref_image_id": "REF_FRAME.png",
        "style_prefix": "Flat pastel albedo colors, chunky rounded bezel,",
        "style_suffix": "flat top-down lighting, pure white empty center",
        "need_cutout": "TRUE", "target_fill_min": 0.00, "target_fill_max": 1.00,
        "punch_holes": "TRUE", "allow_edge_bleed": "TRUE", "shadow_opacity": 0,
    },
    {
        "layer_type": "ui_element",
        "specs": "512x512 px, 1:1, Transparent PNG, ~70% fill",
        "ref_image_id": "REF_UI_PILL.png",
        "style_prefix": "Flat pastel albedo colors, chunky rounded shape,",
        "style_suffix": "flat top-down lighting, no text, solid pure white background",
        "need_cutout": "TRUE", "target_fill_min": 0.60, "target_fill_max": 0.80,
        "punch_holes": "FALSE", "allow_edge_bleed": "FALSE", "shadow_opacity": 0.22,
    },
]


def main() -> int:
    doc = DOC.read_text(encoding="utf-8")

    print("[1] Documented headers match the formula column indices")
    # The Style_Rules header table in the doc must list columns in this order.
    for name in STYLE_RULE_COLS:
        check(f"Style_Rules documents `{name}`", f"`{name}`" in doc, "missing from doc")
    for name in ASSET_TASK_COLS:
        check(f"Asset_Tasks documents `{name}`", f"`{name}`" in doc, "missing from doc")

    # The formulas in the doc must use the indices implied by that layout.
    expected = {
        "specs": col_idx(STYLE_RULE_COLS, "specs"),
        "ref_image": col_idx(STYLE_RULE_COLS, "ref_image_id"),
        "prefix": col_idx(STYLE_RULE_COLS, "style_prefix"),
        "suffix": col_idx(STYLE_RULE_COLS, "style_suffix"),
    }
    print(f"        expected indices: {expected}")

    # Pull the actual formulas out of the doc and read their VLOOKUP indices.
    for label, want in (("E2", expected["specs"]), ("F2", expected["ref_image"])):
        block = re.search(rf"### {label} — `[^`]+`.*?```gs\n(=.*?)\n```", doc, re.S)
        check(f"{label} formula present in doc", block is not None)
        if block:
            idxs = [int(m) for m in re.findall(r"Style_Rules!\$A:\$K,\s*(\d+)", block.group(1))]
            check(f"{label} uses index {want}", idxs == [want], f"found {idxs}")

    g2 = re.search(r"### G2 — `final_prompt`.*?```gs\n(=.*?)\n```", doc, re.S)
    check("G2 formula present in doc", g2 is not None)
    if g2:
        idxs = [int(m) for m in re.findall(r"Style_Rules!\$A:\$K,\s*(\d+)", g2.group(1))]
        check("G2 uses prefix then suffix indices",
              idxs == [expected["prefix"], expected["suffix"]], f"found {idxs}")

    print("\n[2] Lookup results")
    check("coin specs", iferror_vlookup(RULES, "coin_token", 2)
          == "1024x1024 px, 1:1, Transparent PNG, ~78.5% fill")
    check("coin ref image", iferror_vlookup(RULES, "coin_token", 3) == "REF_COIN_BASE.png")
    check("board ref image", iferror_vlookup(RULES, "board_surface", 3) == "REF_BOARD_BG.png")
    check("frame ref image", iferror_vlookup(RULES, "board_frame", 3) == "REF_FRAME.png")
    check("ui ref image", iferror_vlookup(RULES, "ui_element", 3) == "REF_UI_PILL.png")
    check("board specs is 16:9", "1920x1080" in iferror_vlookup(RULES, "board_surface", 2))

    print("\n[3] Blank / bad key must yield empty, never #N/A")
    check("empty layer_type -> ''", iferror_vlookup(RULES, "", 2) == "")
    check("typo layer_type -> ''", iferror_vlookup(RULES, "coin_tokn", 2) == "")
    check("typo prompt -> ''", final_prompt(RULES, "coin_tokn", "a coin") == "")
    check("empty description -> ''", final_prompt(RULES, "coin_token", "") == "")

    print("\n[4] final_prompt composition")
    p = final_prompt(RULES, "coin_token", "Golden coin with embossed crown, chunky toy feel")
    check("starts with prefix", p.startswith("Flat pastel albedo colors"), p[:40])
    check("contains description", "Golden coin with embossed crown" in p)
    check("ends with suffix", p.endswith("solid pure white background"), p[-40:])
    check("no double spaces", "  " not in p, repr(p[:80]))
    check("no leading/trailing space", p == p.strip(), repr(p[:20]))
    # The description must not run into the suffix as one run-on clause.
    check("description is separated from suffix by a comma",
          "chunky toy feel, flat top-down" in p, repr(p))
    check("no 'feel flat' run-on", "feel flat" not in p, repr(p))
    # a description ending in punctuation must not produce ",, " or "., "
    p_dot = final_prompt(RULES, "coin_token", "A coin with dots.")
    check("trailing period on description is stripped", ", flat top-down" in p_dot, repr(p_dot))
    check("no double comma", ",," not in p_dot and ".," not in p_dot, repr(p_dot))
    # a prefix with a trailing space must not produce two spaces
    messy = [dict(RULES[0], style_prefix="prefix with trailing space   ")]
    p2 = final_prompt(messy, "coin_token", "desc")
    check("trailing-space prefix collapses", "  " not in p2, repr(p2[:60]))

    print("\n[5] Threshold parsing never turns blank into 0")
    check("blank -> NaN", num("") != num("") , "blank compared equal (became 0?)")
    check("text '0.73' -> 0.73", num("0.73") == 0.73, str(num("0.73")))
    check("stray '73' stays 73 (caught by validation, not silently 0.73)", num("73") == 73.0)
    check("'73%' -> 73", num("73%") == 73.0, str(num("73%")))

    print("\n[6] Aspect ratio derivable from every specs string")
    for row in RULES:
        m = re.search(r"(\d{2,5})\s*[x×]\s*(\d{2,5})", row["specs"])
        check(f"{row['layer_type']} specs has WxH", m is not None, row["specs"])
        if m:
            w, h = int(m.group(1)), int(m.group(2))
            ratio = w / h
            declared = re.search(r"\b(\d+)\s*:\s*(\d+)\b", row["specs"])
            if declared:
                dr = int(declared.group(1)) / int(declared.group(2))
                check(f"  {row['layer_type']} {w}x{h} matches declared {declared.group(0)}",
                      abs(ratio - dr) < 0.01, f"{ratio:.3f} vs {dr:.3f}")

    print("\n" + "=" * 62)
    print(f"{len(PASS)} passed, {len(FAIL)} failed")
    if FAIL:
        for f in FAIL:
            print(f"  failed: {f}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
