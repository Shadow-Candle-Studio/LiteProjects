#!/usr/bin/env python3
"""
Verify the generated .xlsx workbook, not just the docs.

`generate_sheet.py` writes real formulas into cells; a typo there produces a
workbook that opens fine and then shows #NAME? in Google Sheets. This asserts
the actual cell contents of the built file: headers, rule rows, formula shape,
validation count, and the conditional-format ranges.

    python tools/art_pipeline/test_sheet_workbook.py

Requires openpyxl (build-time concern only - the pipeline itself needs just
pillow + numpy).
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

try:
    import openpyxl
except ImportError:
    print("SKIP: openpyxl not installed (python -m pip install openpyxl)")
    sys.exit(0)

XLSX = HERE / "CoinDuel_Asset_Pipeline.xlsx"

PASS, FAIL = [], []


def check(name: str, cond: bool, detail: str = "") -> None:
    (PASS if cond else FAIL).append(name)
    print(f"  {'PASS' if cond else 'FAIL'}  {name}" + (f"  <- {detail}" if detail and not cond else ""))


STYLE_HEADERS = [
    "layer_type", "specs", "ref_image_id", "style_prefix", "style_suffix",
    "need_cutout", "target_fill_min", "target_fill_max", "punch_holes",
    "allow_edge_bleed", "shadow_opacity",
]
TASK_HEADERS = [
    "asset_id", "layer_type", "theme", "description", "specs", "ref_image",
    "final_prompt", "status", "error_reason", "output_url", "rule_ok",
]


def main() -> int:
    # Always regenerate so this tests current code, not a stale artifact.
    print("[0] regenerate the workbook")
    proc = subprocess.run([sys.executable, str(HERE / "generate_sheet.py")],
                          capture_output=True, text=True)
    check("generate_sheet.py succeeded", proc.returncode == 0,
          proc.stderr.strip()[:200])
    if proc.returncode != 0:
        return 1
    check("xlsx exists", XLSX.exists())

    wb = openpyxl.load_workbook(XLSX)

    print("\n[1] tabs")
    for tab in ("Start_Here", "Style_Rules", "Asset_Tasks"):
        check(f"tab '{tab}' present", tab in wb.sheetnames, str(wb.sheetnames))
    check("Start_Here is first", wb.sheetnames[0] == "Start_Here", str(wb.sheetnames))

    print("\n[2] Style_Rules")
    sr = wb["Style_Rules"]
    got = [sr.cell(row=1, column=i + 1).value for i in range(len(STYLE_HEADERS))]
    check("headers match the docs exactly", got == STYLE_HEADERS, str(got))
    check("4 layer types", sr.max_row - 1 == 4, str(sr.max_row - 1))
    layers = [sr.cell(row=r, column=1).value for r in range(2, 6)]
    check("all four layer types present",
          layers == ["coin_token", "board_surface", "board_frame", "ui_element"], str(layers))

    # every rule row must be complete: an empty style_suffix silently produces
    # prompts with no "no text" guard.
    for r in range(2, 6):
        row = [sr.cell(row=r, column=c).value for c in range(1, 12)]
        name = row[0]
        check(f"{name}: specs has WxH", bool(re.search(r"\d+x\d+", str(row[1]))), str(row[1]))
        check(f"{name}: ref image named", str(row[2]).startswith("REF_"), str(row[2]))
        check(f"{name}: prefix non-empty", bool(row[3]) and len(str(row[3])) > 30)
        check(f"{name}: suffix non-empty", bool(row[4]) and len(str(row[4])) > 30)
        check(f"{name}: need_cutout is TRUE/FALSE", row[5] in ("TRUE", "FALSE"), str(row[5]))
        lo, hi = row[6], row[7]
        check(f"{name}: fill min<=max", isinstance(lo, (int, float)) and isinstance(hi, (int, float))
              and 0 <= lo <= hi <= 1, f"{lo}-{hi}")

    # the two numbers that are geometrically load-bearing
    coin = [sr.cell(row=2, column=c).value for c in range(1, 12)]
    check("coin fill is 0.73-0.83", (coin[6], coin[7]) == (0.73, 0.83), f"{coin[6]}-{coin[7]}")
    board = [sr.cell(row=3, column=c).value for c in range(1, 12)]
    check("board fill maxes at 1.00", (board[6], board[7]) == (0.98, 1.0), f"{board[6]}-{board[7]}")
    check("board has no cutout", board[5] == "FALSE", str(board[5]))
    check("board casts no shadow", board[10] == 0, str(board[10]))
    frame = [sr.cell(row=4, column=c).value for c in range(1, 12)]
    check("frame punches holes", frame[8] == "TRUE", str(frame[8]))
    check("frame casts no shadow", frame[10] == 0, str(frame[10]))

    print("\n[3] Asset_Tasks")
    at = wb["Asset_Tasks"]
    got = [at.cell(row=1, column=i + 1).value for i in range(len(TASK_HEADERS))]
    check("headers match the docs exactly", got == TASK_HEADERS, str(got))
    for r in range(2, 6):
        check(f"row {r} has an asset_id", bool(at.cell(row=r, column=1).value))
        check(f"row {r} has a description", bool(at.cell(row=r, column=4).value))

    print("\n[4] formulas")
    e2 = str(at["E2"].value)
    f2 = str(at["F2"].value)
    g2 = str(at["G2"].value)
    k2 = str(at["K2"].value)
    check("E2 looks up column 2 (specs)",
          "VLOOKUP($B2,Style_Rules!$A:$K,2,FALSE)" in e2, e2)
    check("F2 looks up column 3 (ref_image_id)",
          "VLOOKUP($B2,Style_Rules!$A:$K,3,FALSE)" in f2, f2)
    check("G2 uses prefix index 4", ",4,FALSE)" in g2, g2)
    check("G2 uses suffix index 5", ",5,FALSE)" in g2, g2)
    check("G2 strips trailing punctuation", '"[.,;:]+$"' in g2, g2)
    check("G2 joins with a comma", '&", "&' in g2, g2)
    check("every formula has IFERROR", all("IFERROR" in s for s in (e2, f2, g2)), "")
    check("K2 flags an unknown layer_type", "unknown layer_type" in k2, k2)
    check("all formulas are pre-filled to row 201",
          str(at["E201"].value).startswith("=") and str(at["G201"].value).startswith("="),
          f"E201={at['E201'].value}")

    print("\n[5] validations and formatting")
    dv_task = at.data_validations.dataValidation
    dv_rule = sr.data_validations.dataValidation
    check("Asset_Tasks has 3 validations", len(dv_task) == 3, str(len(dv_task)))
    check("Style_Rules has 2 validations", len(dv_rule) == 2, str(len(dv_rule)))
    status_dv = [d for d in dv_task if d.formula1 and "Pending" in str(d.formula1)]
    check("status dropdown lists all 5 states", bool(status_dv),
          str([d.formula1 for d in dv_task]))
    fill_dv = [d for d in dv_rule if d.type == "decimal"]
    check("fill ratio constrained to 0-1", bool(fill_dv),
          str([(d.type, d.formula1, d.formula2) for d in dv_rule]))
    check("conditional formatting present", len(at.conditional_formatting._cf_rules) > 0,
          str(len(at.conditional_formatting._cf_rules)))
    check("autofilter covers A1:K201", at.auto_filter.ref == "A1:K201", str(at.auto_filter.ref))
    check("defined name LAYER_TYPES exists",
          any("LAYER_TYPES" in str(dn) for dn in wb.defined_names), str(list(wb.defined_names)))

    print("\n[6] no cross-sheet references in conditional formatting")
    # Sheets throws "Conditional formatting rules cannot refer to other
    # worksheets", so a CF predicate must only touch the local sheet.
    cf_formulas = []
    for rng, rules in at.conditional_formatting._cf_rules.items():
        for rule in rules:
            for f in getattr(rule, "formula", []) or []:
                cf_formulas.append(str(f))
    check("CF rules exist to inspect", len(cf_formulas) == 3, str(cf_formulas))
    offenders = [f for f in cf_formulas
                 if "Style_Rules!" in f or "Asset_Tasks!" in f or "Start_Here!" in f]
    check("no CF formula crosses sheets", not offenders, " | ".join(offenders))
    check("unknown-layer_type rule reads local column K",
          any("$K2" in f for f in cf_formulas), str(cf_formulas))
    # The helper column itself MAY cross sheets - that is the whole point.
    check("helper column K still uses the cross-sheet COUNTIF",
          "COUNTIF(Style_Rules!$A:$A" in k2, k2)

    print("\n" + "=" * 62)
    print(f"{len(PASS)} passed, {len(FAIL)} failed")
    if FAIL:
        for f in FAIL:
            print(f"  failed: {f}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
