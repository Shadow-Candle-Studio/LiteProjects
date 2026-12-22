#!/usr/bin/env python3
"""
Generate the CoinDuel_Asset_Pipeline workbook as a real .xlsx file.

Why a file and not a link: the agent that built this pipeline has no Google
account, so it cannot create a Sheet for you. This produces the next best
thing - a workbook you drag into Drive and convert in two clicks, with tabs,
headers, data validation and formulas already in place.

    python tools/art_pipeline/generate_sheet.py
    -> writes tools/art_pipeline/CoinDuel_Asset_Pipeline.xlsx

Then: drive.google.com -> New -> File upload -> the .xlsx
      -> right-click -> Open with -> Google Sheets
      -> File -> Save as Google Sheets   (converts it properly)

Requires: openpyxl
"""

from __future__ import annotations

import sys
from pathlib import Path

try:
    from openpyxl import Workbook
    from openpyxl.formatting.rule import FormulaRule
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
    from openpyxl.workbook.defined_name import DefinedName
    from openpyxl.worksheet.datavalidation import DataValidation
except ImportError:
    print("Missing dependency. Run:\n  python -m pip install openpyxl", file=sys.stderr)
    raise SystemExit(1)

HERE = Path(__file__).resolve().parent
OUT = HERE / "CoinDuel_Asset_Pipeline.xlsx"

# --------------------------------------------------------------------------- #
# Style_Rules content (must stay in sync with SHEETS_SETUP.md)                 #
# --------------------------------------------------------------------------- #

STYLE_HEADERS = [
    "layer_type", "specs", "ref_image_id", "style_prefix", "style_suffix",
    "need_cutout", "target_fill_min", "target_fill_max", "punch_holes",
    "allow_edge_bleed", "shadow_opacity",
]

COIN_PREFIX = (
    "Flat pastel albedo colors only, chunky toy-like shapes, thick 4px "
    "pure-black outline, bold readable silhouette, Supercell-lite 2D casual "
    "game style, single object,"
)
COIN_SUFFIX = (
    "flat top-down lighting, even unshaded albedo, strictly no cast shadows, "
    "no drop shadow, no text, no watermark, solid pure white background, "
    "object centered and not cropped"
)
BOARD_PREFIX = (
    "Flat pastel albedo colors, chunky simple shapes, thick clean edge, "
    "top-down orthographic view, seamless table surface, Supercell-lite 2D "
    "casual game style,"
)
BOARD_SUFFIX = (
    "flat top-down lighting, no cast shadows, no drop shadow, no text, no "
    "watermark, no border, no vignette, fills the entire frame edge to edge"
)
FRAME_PREFIX = (
    "Flat pastel albedo colors, chunky rounded bezel, thick 4px pure-black "
    "outline, top-down orthographic view, Supercell-lite 2D casual game style,"
)
FRAME_SUFFIX = (
    "flat top-down lighting, no cast shadows, no drop shadow, no text, no "
    "watermark, frame reaches all four canvas edges, pure white empty center"
)
UI_PREFIX = (
    "Flat pastel albedo colors, chunky rounded shape, thick 4px pure-black "
    "outline, bold icon silhouette, Supercell-lite 2D casual UI style,"
)
UI_SUFFIX = (
    "flat top-down lighting, no cast shadows, no drop shadow, no text, no "
    "letters, no watermark, solid pure white background, centered and not cropped"
)

STYLE_ROWS = [
    ["coin_token", "1024x1024 px, 1:1, Transparent PNG, ~78.5% fill",
     "REF_COIN_BASE.png", COIN_PREFIX, COIN_SUFFIX,
     "TRUE", 0.73, 0.83, "FALSE", "FALSE", 0.22],
    ["board_surface", "1920x1080 px, 16:9, Opaque PNG, 100% fill",
     "REF_BOARD_BG.png", BOARD_PREFIX, BOARD_SUFFIX,
     "FALSE", 0.98, 1.00, "FALSE", "TRUE", 0],
    ["board_frame", "1920x1080 px, 16:9, Transparent PNG, window cut out, 100% fill",
     "REF_FRAME.png", FRAME_PREFIX, FRAME_SUFFIX,
     "TRUE", 0.00, 1.00, "TRUE", "TRUE", 0],
    ["ui_element", "512x512 px, 1:1, Transparent PNG, ~70% fill",
     "REF_UI_PILL.png", UI_PREFIX, UI_SUFFIX,
     "TRUE", 0.60, 0.80, "FALSE", "FALSE", 0.22],
]

TASK_HEADERS = [
    "asset_id", "layer_type", "theme", "description", "specs", "ref_image",
    "final_prompt", "status", "error_reason", "output_url", "rule_ok",
]

SAMPLE_TASKS = [
    ["coin_gold_01", "coin_token", "classic",
     "Golden coin with embossed crown, chunky toy feel"],
    ["coin_bakery_01", "coin_token", "bakery",
     "Croissant-shaped coin, buttery pastel yellow, flaky ridges"],
    ["board_cyber_01", "board_surface", "cyber",
     "Neon grid table surface, dark teal, subtle glow lines"],
    ["ui_pause_01", "ui_element", "classic",
     "Round pause button with two chunky bars"],
]

# --------------------------------------------------------------------------- #
# Formatting                                                                   #
# --------------------------------------------------------------------------- #

HEADER_FILL = PatternFill("solid", fgColor="1F3864")
HEADER_FONT = Font(bold=True, color="FFFFFF", size=10)
FORMULA_FILL = PatternFill("solid", fgColor="EAF1FB")
AUTO_FILL = PatternFill("solid", fgColor="FFF2CC")
SAMPLE_FILL = PatternFill("solid", fgColor="F2F2F2")
THIN = Side(style="thin", color="BFBFBF")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical="top")

ROWS_TO_PREFILL = 200   # formulas below row 200 can be dragged down


def style_header(ws, headers: list[str], widths: list[int]) -> None:
    for i, (h, w) in enumerate(zip(headers, widths), start=1):
        c = ws.cell(row=1, column=i, value=h)
        c.fill = HEADER_FILL
        c.font = HEADER_FONT
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = BOX
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[1].height = 30
    ws.freeze_panes = "A2"


def build() -> Path:
    wb = Workbook()

    # ---------------------------------------------------------------- README
    ws0 = wb.active
    ws0.title = "Start_Here"
    ws0.column_dimensions["A"].width = 4
    ws0.column_dimensions["B"].width = 100
    lines = [
        ("CoinDuel Asset Pipeline", True, 16),
        ("", False, 10),
        ("How to use this workbook", True, 12),
        ("1.  Fill in Asset_Tasks columns A-D only: asset_id, layer_type, theme, description.", False, 10),
        ("     Everything else (specs, ref_image, final_prompt) fills itself from Style_Rules.", False, 10),
        ("2.  Filter Asset_Tasks to status = Pending.", False, 10),
        ("3.  For each row: copy 'final_prompt' into the image generator, upload the 'ref_image'.", False, 10),
        ("4.  Download the result and rename it to <asset_id>.png  (e.g. coin_gold_01.png).", False, 10),
        ("5.  Drop that file into the Drive folder  01_Raw_Upload.", False, 10),
        ("6.  Watch the 'status' column:", False, 10),
        ("        Done  -> open 'output_url' and eyeball the asset.", False, 10),
        ("        Retry -> read 'error_reason', fix that one thing, regenerate.", False, 10),
        ("", False, 10),
        ("The tabs", True, 12),
        ("Style_Rules   The master dictionary. Specs, prompts and QA thresholds. Edit here,", False, 10),
        ("              never in Asset_Tasks - the formulas look everything up from this tab.", False, 10),
        ("Asset_Tasks   One row per asset. Columns E-G are formulas. Columns I-J are written", False, 10),
        ("              by the automation. Column K flags a typo'd layer_type in red.", False, 10),
        ("", False, 10),
        ("Colour key", True, 12),
        ("Blue    A formula - do not type over it.", False, 10),
        ("Yellow  Filled by the automation (error_reason, output_url).", False, 10),
        ("Grey    Sample rows. Delete them once you understand the pattern.", False, 10),
        ("", False, 10),
        ("Two numbers that look odd but are correct", True, 12),
        ("78.5%   The fill of a circle inscribed in a square (pi/4). That is why a coin at", False, 10),
        ("        spec touches all four edges - the QA gate knows this is intended.", False, 10),
        ("100%    A board surface must tile with its neighbours, so it must paint every", False, 10),
        ("        pixel. Any white margin would show as a seam in game.", False, 10),
    ]
    r = 2
    for text, bold, size in lines:
        c = ws0.cell(row=r, column=2, value=text)
        c.font = Font(bold=bold, size=size)
        c.alignment = Alignment(wrap_text=False, vertical="center")
        r += 1

    # ------------------------------------------------------------ Style_Rules
    ws1 = wb.create_sheet("Style_Rules")
    style_header(ws1, STYLE_HEADERS, [16, 46, 20, 52, 56, 12, 14, 14, 12, 16, 14])
    for row in STYLE_ROWS:
        ws1.append(row)
    for r_i in range(2, 2 + len(STYLE_ROWS)):
        ws1.row_dimensions[r_i].height = 78
        for c_i in range(1, len(STYLE_HEADERS) + 1):
            cell = ws1.cell(row=r_i, column=c_i)
            cell.border = BOX
            cell.alignment = WRAP
    for r_i in range(2, 2 + len(STYLE_ROWS)):
        ws1.cell(row=r_i, column=1).font = Font(bold=True, size=10)

    # ------------------------------------------------------------ Asset_Tasks
    ws2 = wb.create_sheet("Asset_Tasks")
    style_header(ws2, TASK_HEADERS, [20, 16, 12, 46, 44, 20, 90, 12, 46, 40, 22])

    for i, row in enumerate(SAMPLE_TASKS, start=2):
        for col, val in enumerate(row, start=1):
            c = ws2.cell(row=i, column=col, value=val)
            c.fill = SAMPLE_FILL
            c.border = BOX
            c.alignment = WRAP

    # Formulas, pre-filled for ROWS_TO_PREFILL rows so artists can just add data.
    last = ROWS_TO_PREFILL + 1
    for i in range(2, last + 1):
        ws2.cell(row=i, column=5, value=(
            f'=IFERROR(IF($B{i}="","",VLOOKUP($B{i},Style_Rules!$A:$K,2,FALSE)),"")'))
        ws2.cell(row=i, column=6, value=(
            f'=IFERROR(IF($B{i}="","",VLOOKUP($B{i},Style_Rules!$A:$K,3,FALSE)),"")'))
        ws2.cell(row=i, column=7, value=(
            f'=IFERROR(IF(OR($B{i}="",$D{i}=""),"",TRIM(REGEXREPLACE('
            f'VLOOKUP($B{i},Style_Rules!$A:$K,4,FALSE)&" "&REGEXREPLACE(TRIM($D{i}),"[.,;:]+$","")'
            f'&", "&VLOOKUP($B{i},Style_Rules!$A:$K,5,FALSE)," +"," "))),"")'))
        ws2.cell(row=i, column=11, value=(
            f'=IF($B{i}="","",IF(COUNTIF(Style_Rules!$A:$A,$B{i})=0,"⚠ unknown layer_type",""))'))

        # colour key: formulas light blue, automation output light yellow
        for col in (5, 6, 7):
            ws2.cell(row=i, column=col).fill = FORMULA_FILL
        for col in (9, 10):
            ws2.cell(row=i, column=col).fill = AUTO_FILL
        ws2.cell(row=i, column=11).fill = FORMULA_FILL
        for col in range(1, 12):
            ws2.cell(row=i, column=col).border = BOX
            if col in (4, 5, 7, 9):
                ws2.cell(row=i, column=col).alignment = WRAP

    for i in range(2, 2 + len(SAMPLE_TASKS)):
        ws2.row_dimensions[i].height = 44

    # ---------------------------------------------------- data validation
    # Named range: Excel does not allow a cross-sheet list directly, but does
    # allow one via a defined name. Google Sheets accepts the same.
    wb.defined_names.add(DefinedName("LAYER_TYPES", attr_text="Style_Rules!$A$2:$A$50"))

    dv_layer = DataValidation(
        type="list", formula1="=LAYER_TYPES", allow_blank=True,
        showErrorMessage=True, showInputMessage=True,
        errorTitle="Unknown layer_type",
        error="Pick a layer_type from the dropdown. It must exist in Style_Rules.",
        promptTitle="layer_type",
        prompt="Choose the layer this asset belongs to.",
    )
    ws2.add_data_validation(dv_layer)
    dv_layer.add(f"B2:B{last}")

    dv_status = DataValidation(
        type="list", formula1='"Pending,Reviewing,Done,Retry,Invalid"',
        allow_blank=True, showErrorMessage=True,
        errorTitle="Unknown status",
        error="Use Pending, Reviewing, Done, Retry or Invalid.",
    )
    ws2.add_data_validation(dv_status)
    dv_status.add(f"H2:H{last}")

    dv_bool = DataValidation(
        type="list", formula1='"TRUE,FALSE"', allow_blank=True,
        showErrorMessage=True, errorTitle="Must be TRUE or FALSE",
    )
    ws1.add_data_validation(dv_bool)
    for col in ("F", "I", "J"):
        dv_bool.add(f"{col}2:{col}50")

    dv_fill = DataValidation(
        type="decimal", operator="between", formula1="0", formula2="1",
        allow_blank=True, showErrorMessage=True,
        errorTitle="Fill ratio must be 0-1",
        error="Use a decimal between 0 and 1 (0.73), NOT a percentage (73).",
    )
    ws1.add_data_validation(dv_fill)
    dv_fill.add("G2:H50")

    dv_slug = DataValidation(
        type="custom", formula1='=REGEXMATCH(TO_TEXT(A2),"^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$")',
        allow_blank=True, showErrorMessage=True,
        errorTitle="Invalid asset_id",
        error="Letters, digits, _ and - only. This becomes a filename.",
    )
    ws2.add_data_validation(dv_slug)
    dv_slug.add(f"A2:A{last}")

    # ---------------------------------------------- conditional formatting
    # Big visible red flag when B is set but has no matching Style_Rules row.
    #
    # Conditional formatting cannot reference another sheet (Sheets throws
    # "Conditional formatting rules cannot refer to other worksheets"). Column K
    # already does that lookup, and a *cell* formula may cross sheets freely,
    # so the rule just reads K.
    ws2.conditional_formatting.add(
        f"A2:K{last}",
        FormulaRule(
            formula=['=$K2<>""'],
            fill=PatternFill("solid", bgColor="FFC7CE"),
            font=Font(color="9C0006", bold=True),
            stopIfTrue=False,
        ),
    )
    # Row turns green when the automation marks it Done.
    ws2.conditional_formatting.add(
        f"A2:D{last}",
        FormulaRule(formula=['=$H2="Done"'],
                    fill=PatternFill("solid", bgColor="C6EFCE")),
    )

    # Status dropdown colour hints
    ws2.conditional_formatting.add(
        f"H2:H{last}",
        FormulaRule(formula=['=$H2="Retry"'],
                    fill=PatternFill("solid", bgColor="FFEB9C"),
                    font=Font(color="9C6500", bold=True)),
    )

    # Autofilter so "filter to Pending" is one click
    ws2.auto_filter.ref = f"A1:K{last}"

    wb.save(OUT)
    return OUT


def main() -> int:
    path = build()
    print(f"wrote {path}")
    print("\nNext steps:")
    print("  1. drive.google.com -> New -> File upload -> this .xlsx")
    print("  2. right-click it -> Open with -> Google Sheets")
    print("  3. File -> Save as Google Sheets   (makes it a real Sheet)")
    print("\nOr use build_sheet.gs for a 100% native build (no import quirks).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
