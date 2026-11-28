# CoinDuel — Art Production Pipeline

A spreadsheet-driven, human-in-the-loop art pipeline for a 2D casual game.
Artists generate in a web UI that has **no API**; everything after the download
is automated and deterministic.

```
┌─ Google Sheet (CoinDuel_Asset_Pipeline) ─────────────────────────────┐
│  Asset_Tasks: what to make     Style_Rules: how to measure it        │
│  final_prompt is a formula → copy-paste straight into the generator  │
└───────────────┬──────────────────────────────────────────────────────┘
                │  artist copies prompt, generates, downloads
                ▼
       01_Raw_Upload/<asset_id>.png
                │
                ▼   n8n (Drive trigger → Sheets → HTTP)
┌──────────────────────────────────────────────────────────────────────┐
│  coinduel_art_pipeline.py                                            │
│   1. cutout    border flood + alpha threshold → transparent PNG      │
│   2. QA gate   aspect · fill ratio · edge clipping · centering        │
│   3. finish    paper-cut bevel + shadow at exactly +4px / +6px        │
└───────────────┬──────────────────────────────────────────────────────┘
                │
        ┌───────┴────────┐
        ▼                ▼
02_Approved_Assets/   99_Rejected/
   <theme>/x.png        x.png
        │                │
   status=Done      status=Retry
   output_url       error_reason="Fill ratio 54% is below 73% minimum"
```

## Files

| File | What it is |
|---|---|
| [`build_sheet.gs`](build_sheet.gs) | **Creates the Google Sheet natively.** Paste into script.google.com, run, done. |
| [`generate_sheet.py`](generate_sheet.py) | Alternative: writes `CoinDuel_Asset_Pipeline.xlsx` to import into Drive. |
| [`CoinDuel_Asset_Pipeline.xlsx`](CoinDuel_Asset_Pipeline.xlsx) | The generated workbook (tabs, formulas, validations already in place). |
| [`SHEETS_SETUP.md`](SHEETS_SETUP.md) | **Reference.** Tab layouts, headers, validation, formulas, sample rows. |
| [`coinduel_art_pipeline.py`](coinduel_art_pipeline.py) | The image work: cutout → QA → paper-cut finish. CLI, exits 0/3/2. |
| [`gui.py`](gui.py) | **Desktop checker** for people who should not touch Python. Drag a PNG, get a pass/fail with a fix hint. |
| [`build_exe.ps1`](build_exe.ps1) | Compiles `gui.py` into a single `CoinDuelArtChecker.exe` (no Python needed on the recipient's PC). |
| [`serve.py`](serve.py) | HTTP wrapper for n8n Cloud (which blocks `Execute Command`). |
| [`requirements.txt`](requirements.txt) | `pillow` + `numpy`. That's it. |
| [`test_pipeline.py`](test_pipeline.py) | 33 assertions on real synthetic images. |
| [`test_sheet_formulas.py`](test_sheet_formulas.py) | 55 assertions guarding the formulas in the docs. |
| [`run_tests.py`](run_tests.py) | Runs every suite. |
| [`../n8n/ART_PIPELINE.md`](../n8n/ART_PIPELINE.md) | Node-by-node n8n wiring guide. |
| [`../n8n/coinduel-art-pipeline.json`](../n8n/coinduel-art-pipeline.json) | Import-ready workflow. |

## Quick start

```bash
# 1. dependencies
python -m pip install -r tools/art_pipeline/requirements.txt

# 2. prove it works (no Drive, no n8n, no credentials)
python tools/art_pipeline/run_tests.py
```

**3. Get the spreadsheet.** Either paste [`build_sheet.gs`](build_sheet.gs) into
<https://script.google.com/home> and run `buildCoinDuelSheet`, or run
`python tools/art_pipeline/generate_sheet.py` and import the `.xlsx` into Drive.
Full steps: [SHEETS_SETUP.md](SHEETS_SETUP.md#get-the-workbook-do-this-first).

```bash
# 4. run the service for n8n
python tools/art_pipeline/serve.py --port 8787 --token "your-long-token"
```

Then follow [ART_PIPELINE.md](../n8n/ART_PIPELINE.md) to import the workflow.

## Try it on one image, by hand

```bash
python tools/art_pipeline/coinduel_art_pipeline.py \
  --in  raw/coin_gold_01.png \
  --out out/coin_gold_01.png \
  --asset-id coin_gold_01 --layer-type coin_token --theme classic \
  --need-cutout true --width 1024 --height 1024 \
  --fill-min 0.73 --fill-max 0.83 \
  --debug-dir out/debug
```

It prints one line of JSON — the same object n8n receives:

```json
{
  "ok": true,
  "status": "Done",
  "error_reason": "",
  "metrics": {
    "fill_ratio": 0.7812, "fill_pct": "78.1%",
    "center_dev": 0.004, "clipped_edges": [],
    "bbox": [10, 12, 1004, 1000]
  },
  "cutout": { "applied": true, "method": "flood-white", "border_purity": 0.998 },
  "finish": { "shadow_offset": [4, 6], "shadow_clipped": 0.041 },
  "warnings": []
}
```

Exit codes: `0` pass · `3` QA fail · `2` bad input. CI-friendly, n8n-friendly.

## Giving it to someone who does not use Python

Build a single executable:

```powershell
powershell -ExecutionPolicy Bypass -File tools/art_pipeline/build_exe.ps1
# -> tools/art_pipeline/dist/CoinDuelArtChecker.exe   (~31 MB)
```

Send only that file. The recipient double-clicks it, drags a PNG onto the
window, picks the asset type, and presses **开始检查**. No Python, no pip, no
terminal, no Google account, no n8n.

- **Pass** → the cleaned-up asset is saved to `Desktop\CoinDuel_Checked\`
  (transparent background, bevel, +4/+6 shadow)
- **Fail** → the exact reason plus a concrete fix, e.g.
  *"subject too small — add `filling most of the frame` to the prompt"*

Verify a build before sending it — `--selftest` runs the real pipeline inside
the frozen bundle and writes `selftest.log` beside the exe:

```powershell
.\tools\art_pipeline\dist\CoinDuelArtChecker.exe --selftest
```

It uses synthetic images, so it proves Pillow/numpy are bundled correctly
without needing any of your artwork.

Two caveats: the exe is unsigned, so SmartScreen shows *"More info → Run
anyway"* on first launch, and it is Windows-only (PyInstaller does not
cross-compile — build on macOS for macOS).

## Three decisions worth knowing

**1. QA runs on the source, before any resize.** Resizing first would normalise
the aspect ratio and make the aspect check impossible to fail. The gate measures
the source, *then* the canvas is normalised to spec.

**2. Cutout is a flood fill, not a segmentation model.** The art direction
mandates a pure-white background and thick black outlines, so the outline walls
off the flood and enclosed whites (a coin's highlight) stay opaque. Deterministic,
no model download. When it breaks: soft/painterly subjects — see
[the note in SHEETS_SETUP.md](SHEETS_SETUP.md#a-note-on-background-removal).

**3. `78.5%` fill is π/4 — a real geometric constraint.** A circle inscribed in a
square covers exactly 78.5%, so a spec-perfect coin *tangents* all four canvas
edges. Clipping detection therefore uses **edge coverage**, not run length, and
the `+4/+6` shadow is applied verbatim even when it must run off the edge — one
light direction for the whole game beats one perfectly framed coin. Both
reasonings are documented in
[Why the numbers work](SHEETS_SETUP.md#why-the-numbers-work).

## What this pipeline does *not* do

- **It does not call the image generator.** That UI has no API by design; the
  human step is the artist copying a prompt and uploading a file.
- **It does not publish to the game CDN.** Approved art lands in
  `02_Approved_Assets/`. Publishing is a separate, deliberate step
  (`coinduel-gdrive-cdn-sync.json`) so a bad asset can be pulled without
  touching what players download.
- **It does not judge art quality.** It checks geometry — resolution, fill,
  framing, clipping. "Does this coin look good?" stays a human call on
  `output_url`.
