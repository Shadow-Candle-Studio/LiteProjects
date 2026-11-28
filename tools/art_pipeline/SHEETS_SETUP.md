# CoinDuel — Google Sheet Setup (`CoinDuel_Asset_Pipeline`)

Everything an artist needs to know lives in one workbook with two tabs.

## Get the workbook (do this first)

I could not create the Google Sheet for you — this repo has no Google account
or Sheets API access. What you have instead is **two ways to generate it**,
both already tested:

### Option A — run the Apps Script builder (recommended, 100% native)

Creates a real Google Sheet with native validations, filters and conditional
formats. No import quirks, no manual typing.

1. Open <https://script.google.com/home> → **New project**
2. Paste all of [`build_sheet.gs`](build_sheet.gs) over the stub, **Save**
3. **Run** → `buildCoinDuelSheet` → authorise (it only creates a file in your Drive)
4. The log prints the URL **and the `sheetId`** for the n8n `Config` node

Re-running creates a fresh copy; it never mutates an existing sheet.

### Option B — import the generated `.xlsx`

```bash
python tools/art_pipeline/generate_sheet.py     # needs: pip install openpyxl
```

→ writes `CoinDuel_Asset_Pipeline.xlsx`. Upload it to Drive, then
**right-click → Open with → Google Sheets → File → Save as Google Sheets**.

Then continue below to understand what's in it — or skip to
[Data validation](#data-validation) if you just want to verify the result.

---

Create a blank Sheet, rename it `CoinDuel_Asset_Pipeline`, then build the tabs
in the order below (**`Style_Rules` first** — `Asset_Tasks` formulas look it up).

- [Tab 1 — `Style_Rules`](#tab-1--style_rules)
- [Tab 2 — `Asset_Tasks`](#tab-2--asset_tasks)
- [Data validation](#data-validation)
- [Formulas (paste into Row 2, drag down)](#formulas-paste-into-row-2-drag-down)
- [Optional: bulk ARRAYFORMULA variant](#optional-bulk-arrayformula-variant)
- [The artist loop](#the-artist-loop)

---

## Tab 1 — `Style_Rules`

The master dictionary. It is the **only** place a spec, prompt fragment or
threshold is allowed to exist — the n8n workflow and the Python script read
every number from here.

### Headers (row 1, columns A→K)

| Col | Header | Type | Purpose |
|-----|--------|------|---------|
| A | `layer_type` | String (key) | Lookup key. Must match `Asset_Tasks.layer_type` exactly. |
| B | `specs` | String | Human-readable spec. **The `WxH` in here is the output canvas.** |
| C | `ref_image_id` | String | Reference image the employee uploads to the generator. |
| D | `style_prefix` | String | Prompt boilerplate prepended to the description. |
| E | `style_suffix` | String | Prompt boilerplate appended to the description. |
| F | `need_cutout` | `TRUE`/`FALSE` | Run background removal → transparent PNG. |
| G | `target_fill_min` | Number 0–1 | Minimum non-transparent area / canvas area. |
| H | `target_fill_max` | Number 0–1 | Maximum fill. `1.00` = must paint every pixel. |
| I | `punch_holes` | `TRUE`/`FALSE` | Also clear large *enclosed* white regions (frame windows). |
| J | `allow_edge_bleed` | `TRUE`/`FALSE` | Edge contact + off-centre framing are intentional. |
| K | `shadow_opacity` | Number 0–1 | Ambient shadow strength. `0` = none (flush/tiling layers). |

> Columns I, J and K are optional. If they are absent the workflow falls back to
> per-layer defaults (`board_frame` punches holes and bleeds; `board_surface`
> bleeds; both get `shadow_opacity = 0`; everything else gets `0.22`).

### Complete `Style_Rules` table

| layer_type | specs | ref_image_id | style_prefix | style_suffix | need_cutout | target_fill_min | target_fill_max | punch_holes | allow_edge_bleed | shadow_opacity |
|---|---|---|---|---|---|---|---|---|---|---|
| `coin_token` | `1024x1024 px, 1:1, Transparent PNG, ~78.5% fill` | `REF_COIN_BASE.png` | `Flat pastel albedo colors only, chunky toy-like shapes, thick 4px pure-black outline, bold readable silhouette, Supercell-lite 2D casual game style, single object,` | `flat top-down lighting, even unshaded albedo, strictly no cast shadows, no drop shadow, no text, no watermark, solid pure white background, object centered and not cropped` | `TRUE` | `0.73` | `0.83` | `FALSE` | `FALSE` | `0.22` |
| `board_surface` | `1920x1080 px, 16:9, Opaque PNG, 100% fill` | `REF_BOARD_BG.png` | `Flat pastel albedo colors, chunky simple shapes, thick clean edge, top-down orthographic view, seamless table surface, Supercell-lite 2D casual game style,` | `flat top-down lighting, no cast shadows, no drop shadow, no text, no watermark, no border, no vignette, fills the entire frame edge to edge` | `FALSE` | `0.98` | `1.00` | `FALSE` | `TRUE` | `0` |
| `board_frame` | `1920x1080 px, 16:9, Transparent PNG, window cut out, 100% fill` | `REF_FRAME.png` | `Flat pastel albedo colors, chunky rounded bezel, thick 4px pure-black outline, top-down orthographic view, Supercell-lite 2D casual game style,` | `flat top-down lighting, no cast shadows, no drop shadow, no text, no watermark, frame reaches all four canvas edges, pure white empty center` | `TRUE` | `0.00` | `1.00` | `TRUE` | `TRUE` | `0` |
| `ui_element` | `512x512 px, 1:1, Transparent PNG, ~70% fill` | `REF_UI_PILL.png` | `Flat pastel albedo colors, chunky rounded shape, thick 4px pure-black outline, bold icon silhouette, Supercell-lite 2D casual UI style,` | `flat top-down lighting, no cast shadows, no drop shadow, no text, no letters, no watermark, solid pure white background, centered and not cropped` | `TRUE` | `0.60` | `0.80` | `FALSE` | `FALSE` | `0.22` |

**Why `~78.5%` for coins:** 78.5% is π/4 — the exact fill of a circle inscribed
in a square. A coin at spec therefore *tangents* all four canvas edges. The QA
gate knows this and will not report it as clipping (see
[Why the numbers work](#why-the-numbers-work)).

### A note on background removal

The pipeline uses a **border flood fill + alpha threshold**, not `rembg`. That is
deliberate and it is the better choice *for this art direction*:

- The `style_suffix` mandates a **solid pure white background** and **thick 4px
  black outlines**. The outline is an impassable wall, so the flood cannot leak
  into the subject, and closed shapes (a coin's specular highlight) survive
  fully opaque.
- It is deterministic — the same input always yields the same mask, which is
  what makes a pixel-based QA gate meaningful run to run.
- It needs no ~170 MB ONNX model, no GPU, and no model-version pinning in an
  n8n-triggered service.

**When it breaks:** soft-edged or painterly subjects, gradient backgrounds, or
art whose subject touches the canvas border with its own white pixels. The
symptom is `Background not uniform (border purity NN%)` in the pipeline
`warnings[]`. If you start generating that kind of art, enable the optional
`rembg` dependency in [`requirements.txt`](requirements.txt) — the cutout path is
isolated in one function (`cutout()`), so swapping it in does not disturb the QA
or finish stages.

**Why `board_surface` gets `shadow_opacity = 0`:** it is the board itself. A
shadow on it would darken the play area and create seams where surfaces meet.
`board_frame` is the same — it sits flush, so it must not shadow its neighbours.

**Want a pill-shaped UI button instead of a square one?** Change
`ui_element.specs` to `512x256 px, 2:1, ...`. The aspect-ratio gate reads the
ratio out of `specs`, so nothing else needs to change.

---

## Tab 2 — `Asset_Tasks`

One row per asset that needs to exist. Artists only ever fill in
`asset_id`, `layer_type`, `theme`, `description` — everything else is formula
or automation output.

### Headers (row 1, columns A→J)

| Col | Header | Filled by | Notes |
|-----|--------|-----------|-------|
| A | `asset_id` | Artist | Unique filename stem. Dropping `coin_gold_01.png` in Drive claims this row. |
| B | `layer_type` | Artist | Dropdown from `Style_Rules!A`. |
| C | `theme` | Artist | `classic` / `bakery` / `cyber` … becomes a sub-folder. |
| D | `description` | Artist | Plain language, e.g. *“Golden coin with embossed crown, chunky toy feel”*. |
| E | `specs` | **Formula** | Pulled from `Style_Rules`. |
| F | `ref_image` | **Formula** | Pulled from `Style_Rules`. |
| G | `final_prompt` | **Formula** | prefix + description + suffix, ready to copy-paste. |
| H | `status` | Artist + automation | Dropdown. Automation sets `Done` / `Retry`. |
| I | `error_reason` | **Automation** | Exact QA failure text. |
| J | `output_url` | **Automation** | Drive link to the approved asset. |

`asset_id` is the join key across Drive, Sheets and the CDN. Keep it a slug:
lowercase letters, digits, `_` and `-`. The workflow rejects anything else
(spaces, dots, slashes) before it ever reaches the pipeline, so path traversal
like `../../evil.png` cannot get through.

### 4 sample rows

| asset_id | layer_type | theme | description | specs | ref_image | final_prompt | status | error_reason | output_url |
|---|---|---|---|---|---|---|---|---|---|
| `coin_gold_01` | `coin_token` | `classic` | Golden coin with embossed crown, chunky toy feel | `1024x1024 px, 1:1, Transparent PNG, ~78.5% fill` | `REF_COIN_BASE.png` | *(formula)* | `Pending` | | |
| `coin_bakery_01` | `coin_token` | `bakery` | Croissant-shaped coin, buttery pastel yellow, flaky ridges | `1024x1024 px, 1:1, Transparent PNG, ~78.5% fill` | `REF_COIN_BASE.png` | *(formula)* | `Pending` | | |
| `board_cyber_01` | `board_surface` | `cyber` | Neon grid table surface, dark teal, subtle glow lines | `1920x1080 px, 16:9, Opaque PNG, 100% fill` | `REF_BOARD_BG.png` | *(formula)* | `Pending` | | |
| `ui_pause_01` | `ui_element` | `classic` | Round pause button with two chunky bars | `512x512 px, 1:1, Transparent PNG, ~70% fill` | `REF_UI_PILL.png` | *(formula)* | `Pending` | | |

---

## Data validation

Set these up once via **Data → Data validation → Add rule**.

### 1. `Asset_Tasks!B2:B` — `layer_type` dropdown from the dictionary

| Field | Value |
|---|---|
| Range | `Asset_Tasks!B2:B1000` |
| Criteria | **Dropdown (from a range)** |
| Range | `Style_Rules!$A$2:$A$50` |
| On invalid data | **Reject the input** |

Using the rule range (not a hand-typed list) means adding a new `layer_type`
immediately makes it selectable everywhere. `Reject the input` is important: a
typo'd layer type would otherwise produce a blank `specs` and a confusing
`VLOOKUP` failure at automation time.

### 2. `Asset_Tasks!H2:H` — `status` dropdown

| Field | Value |
|---|---|
| Range | `Asset_Tasks!H2:H1000` |
| Criteria | **Dropdown** (literal list) |
| Values | `Pending, Reviewing, Done, Retry, Invalid` |
| On invalid data | **Reject the input** |

### 3. `Style_Rules!F2:F`, `I2:I`, `J2:J` — boolean dropdowns

| Field | Value |
|---|---|
| Range | `Style_Rules!F2:F50` (repeat for `I2:I50`, `J2:J50`) |
| Criteria | **Dropdown** (literal list) |
| Values | `TRUE, FALSE` |

`TRUE`/`FALSE` are stored as text, which is deliberate — the workflow parses
`true`/`false`/`yes`/`1` case-insensitively, so a real checkbox boolean works too.

### 4. `Style_Rules!G2:H` — fill ratio must be a 0–1 number

| Field | Value |
|---|---|
| Range | `Style_Rules!G2:H50` |
| Criteria | **Number** → *is between* → `0` and `1` |
| On invalid data | **Reject the input** |

A stray `73` here (instead of `0.73`) would require a 7300% fill and reject every
asset. This rule catches it at the source.

### 5. `Asset_Tasks!A2:A` — `asset_id` must be a filename-safe slug

| Field | Value |
|---|---|
| Range | `Asset_Tasks!A2:A1000` |
| Criteria | **Text is valid email** → *not applicable*; use **Custom formula** instead |

Use **Custom formula** (Data → Data validation → *Custom formula is*):

```
=REGEXMATCH(TO_TEXT(A2),"^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$")
```

Catch a bad `asset_id` in the sheet, not after an artist has already generated art.

---

## Formulas (paste into Row 2, drag down)

All three formulas use `IFERROR` so a blank or mistyped `layer_type` yields an
empty cell rather than `#N/A` — a wall of red errors trains people to ignore red.

### E2 — `specs`

```gs
=IFERROR(IF($B2="","",VLOOKUP($B2,Style_Rules!$A:$K,2,FALSE)),"")
```

### F2 — `ref_image`

```gs
=IFERROR(IF($B2="","",VLOOKUP($B2,Style_Rules!$A:$K,3,FALSE)),"")
```

### G2 — `final_prompt` (prefix + description + suffix)

Composes the exact string an employee pastes into the generator. It trims the
result and collapses double spaces, so a trailing space in `style_prefix` cannot
produce `"...,  flat top-down"`.

It also **strips any trailing punctuation from the description and joins with a
comma**. Without that, `"chunky toy feel"` runs straight into the suffix and
produces `"...chunky toy feel flat top-down lighting..."`, which reads as one
run-on clause and degrades the generation.

```gs
=IFERROR(IF(OR($B2="",$D2=""),"",TRIM(REGEXREPLACE(VLOOKUP($B2,Style_Rules!$A:$K,4,FALSE)&" "&REGEXREPLACE(TRIM($D2),"[.,;:]+$","")&", "&VLOOKUP($B2,Style_Rules!$A:$K,5,FALSE)," +"," "))),"")
```

### Optional: a red flag for an unknown `layer_type`

Put this in an unused column (e.g. `K1` = `rule_ok`) to make a broken row
visually obvious instead of silently blank:

```gs
=IF($B2="","",IF(COUNTIF(Style_Rules!$A:$A,$B2)=0,"⚠ unknown layer_type",""))
```

Then **Format → Conditional formatting** on `K2:K` → *Text contains* `⚠` →
red fill. This is the single highest-value guard in the sheet: it catches the
mistake *before* an artist spends a generation on it.

---

## Optional: bulk ARRAYFORMULA variant

If you prefer one formula that covers the whole column (no dragging, new rows
auto-fill), clear `E2:G` and put these in `E2`, `F2`, `G2` respectively.

`E2`:

```gs
=ARRAYFORMULA(IF($B2:$B="","",IFERROR(VLOOKUP($B2:$B,Style_Rules!$A:$K,2,FALSE),"")))
```

`F2`:

```gs
=ARRAYFORMULA(IF($B2:$B="","",IFERROR(VLOOKUP($B2:$B,Style_Rules!$A:$K,3,FALSE),"")))
```

`G2`:

```gs
=ARRAYFORMULA(IF(($B2:$B="")+($D2:$D=""),"",IFERROR(TRIM(REGEXREPLACE(VLOOKUP($B2:$B,Style_Rules!$A:$K,4,FALSE)&" "&REGEXREPLACE(TRIM($D2:$D),"[.,;:]+$","")&", "&VLOOKUP($B2:$B,Style_Rules!$A:$K,5,FALSE)," +"," ")),"")))
```

> **Trade-off:** an `ARRAYFORMULA` owns its whole column, so you cannot
> hand-override a single `final_prompt` for a one-off asset. Use the per-row
> version (above) if artists need to tweak prompts per asset; use
> `ARRAYFORMULA` if the rules are stable and you want zero maintenance.

> **Do not** put a formula in `H`, `I` or `J`. The workflow writes to those
> columns, and a formula there causes a `#REF!` on the first automation run.

---

## Why the numbers work

Two thresholds in `Style_Rules` look arbitrary but are geometric facts, and
getting them wrong makes the QA gate reject valid art:

**`coin_token` fill `0.73–0.83`.** A circle inscribed in a square has area
π/4 = **78.5%** of it. So the *target* coin fill is exactly 78.5%, and at that
size the coin touches all four edges. The gate's clipping check therefore keys
on **edge coverage** (a tangent circle covers ~8–10% of each edge, a genuinely
cut-off subject covers 25%+), not on run length — run length cannot tell the two
apart. `0.73–0.83` is ±5 points around the ideal, which tolerates real
generator variation.

**`board_surface` fill `0.98–1.00`.** A board must tile with its neighbours. Any
white margin, decorative inset border or vignette leaves a visible seam, so the
gate demands essentially full coverage — and reports
`Fill ratio 83.3% is below 98% minimum` rather than silently shipping a seam.

**`+4px X / +6px Y` shadow vs. a 78.5% coin.** These conflict: a subject that
touches all four edges has nowhere to cast a shadow. The pipeline applies the
offset **verbatim anyway** (so every asset in the game is lit from the identical
angle) and reports `shadow_clipped` in its JSON. Do not "fix" this by shrinking
the coin — that breaks the fill spec. If you want a fully visible shadow, set
`coin_token` fill to `~70%` and the shadow fits with room to spare.

---

## The artist loop

1. Filter `Asset_Tasks` to `status = Pending`.
2. Open the internal generator UI.
3. Upload the `ref_image` for that row.
4. Copy `final_prompt` → paste → generate.
5. Download, rename to **`<asset_id>.png`** (e.g. `coin_gold_01.png`).
6. Drop it in Drive `01_Raw_Upload`.
7. Read the updated `status`:
   - `Done` → open `output_url`, eyeball it.
   - `Retry` → read `error_reason`, fix that one thing, go to step 3.

The whole handoff is step 5–6. No filenames to remember beyond the `asset_id`,
no prompts to retype, no spec to re-read.
