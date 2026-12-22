# CoinDuel — n8n Wiring Guide (HITL Art Pipeline)

`coinduel-art-pipeline.json` is import-ready. This document explains **why** each
node exists and what to set, so you can repair it when something drifts.

- [The flow in one picture](#the-flow-in-one-picture)
- [0. Prerequisites](#0-prerequisites)
- [1. Import the workflow](#1-import-the-workflow)
- [2. Node-by-node](#2-node-by-node)
- [3. Two ways to run the Python step](#3-two-ways-to-run-the-python-step)
- [4. Drive folder layout](#4-drive-folder-layout)
- [5. First test run](#5-first-test-run)
- [6. Troubleshooting](#6-troubleshooting)

---

## The flow in one picture

```
Drive: 01_Raw_Upload  (file created: coin_gold_01.png)
        │
        ▼
  Parse Filename ──► valid slug? ──no──► Log: Bad Filename (stop)
        │yes
        ▼
  Sheets: Asset_Tasks (all rows)  ──►  Sheets: Style_Rules (all rows)
        │
        ▼
  Resolve Task + Build Params  ◄── the join. Produces the pipeline arguments.
        │
        ├── not found / already Done ──► Log: Unknown Asset (stop)
        │
        ▼
  Drive: Download Raw  ──►  Pipeline: Cutout + QA + Finish (HTTP)
        │
        ▼
     QA Passed?
        ├── yes ──► Resolve Theme Folder ID ──► 02_Approved_Assets/<theme>/
        │              ──► Sheets: status=Done, output_url=<link>, error_reason=""
        │
        └── no  ──► 99_Rejected/  ──► Sheets: status=Retry, error_reason="Fill ratio 54% is below 73% minimum"
```

Two design decisions worth knowing:

**The Python step returns QA failures as normal data, not exceptions.** The HTTP
node uses `neverError: true`, so a 422 "Retry" flows down the `false` branch just
like a pass flows down the `true` branch. A QA rejection is an expected outcome,
not a workflow error — artists must not see a red execution.

**Bad files stop quietly.** A misspelled filename, an `asset_id` that is not in
the sheet, or an asset that is already `Done` all end in a `Log:` node that
writes one line and returns. One stray file must never abort a batch.

---

## 0. Prerequisites

| Thing | Why | Check |
|---|---|---|
| Google Sheet built per [`SHEETS_SETUP.md`](SHEETS_SETUP.md) | The pipeline reads specs/thresholds from it | `Asset_Tasks` and `Style_Rules` tabs exist |
| Google Drive OAuth2 credential in n8n | Drive trigger + upload/move | n8n → Credentials → Google Drive OAuth2 |
| Google Sheets OAuth2 credential in n8n | Read + update | n8n → Credentials → Google Sheets OAuth2 |
| Python 3.10+ with `pillow` + `numpy` | The image work | `python -c "import PIL, numpy"` |
| A reachable host for the Python step | n8n calls it over HTTP | see [§3](#3-two-ways-to-run-the-python-step) |

Credentials must be attached to **every** Drive and Sheets node — n8n will not
inherit them across nodes. There are 6 Drive nodes and 4 Sheets nodes.

---

## 1. Import the workflow

1. n8n → **Workflows** → **⋯** → **Import from File**
2. Choose `tools/n8n/coinduel-art-pipeline.json`
3. Open the **Config** node and fill in the five values (below)
4. Attach credentials to each Drive/Sheets node
5. **Save**, then **Active** (toggle top-right)

`Config` holds every environment-specific value, so nothing else needs editing:

| Field | Where to get it | Example |
|---|---|---|
| `sheetId` | Sheet URL `.../spreadsheets/d/`**`THIS`**`/edit` | `1AbC…xyz` |
| `themeFolders` | JSON map of theme → folder id. Id is the part after `/folders/` in the folder URL | `{"classic":"1FdA…"}` |
| `rejectedFolderId` | URL of `99_Rejected` | `1FdB…` |
| `pipelineUrl` | Wherever `serve.py` runs | `https://easeful-choosy-daintily.ngrok-free.dev/run` |
| `reprocessDone` | `false` normally. `true` lets a `Done` asset be regenerated | `false` |

> **The pipeline token is not in `Config` any more.** It lives in an n8n
> **Bearer Auth** credential, so exporting the workflow no longer leaks it. See
> [Pipeline token → credential](#pipeline-token--credential) below.

### Pipeline token → credential

`serve.py` authenticates with `Authorization: Bearer <token>`. The workflow
stores **only a reference** to that secret, never the value:

```json
"authentication": "genericCredentialType",
"genericAuthType": "httpBearerAuth",
"credentials": { "httpBearerAuth": { "id": "", "name": "CoinDuel Pipeline (Bearer)" } }
```

Bearer Auth (not Header Auth) is the right type here: n8n adds the
`Authorization` header and the `Bearer ` prefix itself, so the secret field
holds the raw token and there is no way to accidentally double-prefix it.

**One-time setup after importing the workflow:**

1. n8n → **Credentials** → **Create Credential** → **Bearer Auth**
2. Name it `CoinDuel Pipeline (Bearer)`
3. **Bearer Token** = the same string you pass to `serve.py --token`
4. Save, then open `Pipeline: Cutout + QA + Finish` and pick that credential

Until step 4 the node shows "Credential not selected" and the run fails
before the request is sent — a visible failure, not a silent 401.

To rotate the token: change it in the credential, restart `serve.py` with the
new `--token`, done. Nothing in the workflow JSON changes.

**Don't** put the token in `Config`, in a header field, or in the URL. The
static checker rejects a workflow that contains a bearer-shaped secret:

```powershell
python tools/n8n/check-workflow.py
```

---

## 2. Node-by-node

### 1) `Drive: Raw Upload` — Google Drive Trigger

| Setting | Value |
|---|---|
| Trigger On | **Specific Folder** |
| Event | **File Created** |
| Folder to Watch | your `01_Raw_Upload` folder |
| Poll Times | Every Minute |

This is the entire employee-facing interface: drop a file, done.

> **If artists overwrite files instead of uploading new ones,** duplicate this
> node with `event = fileUpdated`. Drive reports a new file id on overwrite in
> some clients and an update in others; watching both is the safe default.

### 2) `Config` — Set

Static values above. Keeping them here means the workflow is portable between
your laptop and a server without touching ten nodes.

### 3) `Parse Filename` — Code

Derives `asset_id` from `<asset_id>.png` and enforces the contract:

- must match `^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$`
- extension must be `.png` or `.webp`

This runs **before** anything touches Sheets or Python, so a malicious or
sloppy filename (`../../etc/passwd.png`, `my coin (1).png`) cannot reach the
filesystem or the sheet. It returns `valid: false` plus a human-readable
`problems[]` instead of throwing.

### 4) `Filename OK?` — IF

`$json.valid === true` → Sheets. Otherwise → `Log: Bad Filename`.

### 5) `Sheets: Asset_Tasks` — Google Sheets (read)

Reads the whole tab. Do **not** add a filter here: `Resolve Task + Build Params`
does the matching in JS, because it needs case-insensitive comparison and must
distinguish "not in the sheet" from "already Done".

`row_number` comes back with each row, so a later write-back could target the
exact row if you ever switch to raw range writes.

### 6) `Sheets: Style_Rules` — Google Sheets (read)

Reads the whole dictionary. This is why thresholds live in one place: the
workflow never hardcodes `0.73`.

### 7) `Resolve Task + Build Params` — Code ★

The heart of the workflow. It:

1. finds the `Asset_Tasks` row whose `asset_id` matches (trimmed, case-insensitive)
2. finds the matching `Style_Rules` row by `layer_type`
3. **skips** assets already `Done` (unless `reprocessDone`)
4. parses `1024x1024` out of `specs` → the output canvas
5. resolves fill thresholds: dedicated columns first, else parse `73%-83%` out of
   `specs`, else a single `~78.5% fill` becomes `0.735–0.835` (mid ± 5 points)
6. derives `punch_holes` / `allow_edge_bleed` / `shadow_opacity` per layer

Returns either `{ok:false, reason}` or `{ok:true, ...pipelineArgs}`.

> **A blank cell must never become `0`.** An empty `target_fill_max` read as `0`
> would demand "at most 0% coverage" and reject every asset. The `num()` helper
> returns `NaN` for blank so the fallback chain engages. There is a regression
> test for exactly this in `tools/n8n/test-workflow-logic.js`.

### 8) `Asset Known?` — IF

`$json.ok === true` → download. Otherwise → `Log: Unknown Asset`.

### 9) `Drive: Download Raw` — Google Drive

| Setting | Value |
|---|---|
| Operation | **Download** |
| File ID | `={{ $json.driveFileId }}` |
| Binary Property | `data` |

### 10) `Pipeline: Cutout + QA + Finish` — HTTP Request ★

| Setting | Value |
|---|---|
| Method | POST |
| URL | `={{ $('Config').first().json.pipelineUrl }}` |
| Authentication | **Generic Credential Type → Bearer Auth** (`CoinDuel Pipeline (Bearer)`) |
| Header | `ngrok-skip-browser-warning: 1` (only if you tunnel through ngrok's free tier) |
| Body | JSON (see below) |
| Timeout | `120000` ms |
| **Response → Never Error** | **on** ← important |

Body:

```json
{
  "asset_id": "coin_gold_01",
  "layer_type": "coin_token",
  "theme": "classic",
  "need_cutout": true,
  "punch_holes": false,
  "allow_edge_bleed": false,
  "width": 1024,
  "height": 1024,
  "fill_min": 0.73,
  "fill_max": 0.83,
  "shadow_opacity": 0.22,
  "image_base64": "{{ $binary.data.data }}"
}
```

`$binary.data.data` is the base64 string n8n already holds — no extra
conversion node needed.

### 11) `QA Passed?` — IF

```js
{{ $json.status }} === "Done"
```

`true` → approved path. `false` → rejected path. Nothing else branches.

### 12) `Resolve Theme Folder ID` — Code

Maps `theme` to a Drive folder id using an explicit map in `Config`:

```json
{"classic":"1AbC...","bakery":"1DeF...","cyber":"1GhI..."}
```

**Why not a Drive "search folder" node?** Some n8n builds don't expose
`operation: search` under `resource: folder` — only Create / Delete / Share.
Importing a workflow that references a non-existent operation leaves the node
showing a red **!** and the workflow refuses to activate. An explicit map is
deterministic, one API call cheaper, and fails with a message that names the
exact key to fix.

The lookup is case- and whitespace-insensitive (`Classic` == `classic `), so a
typo in casing won't break an asset; a genuinely missing key throws:

```
No Drive folder id configured for theme 'bakery'.
Open Config -> themeFolders and set the id for that key, e.g.
{"classic":"1AbC...","bakery":"1DeF..."}.
The id is the part after /folders/ in the Drive folder URL.
```

There is no separate "Attach Theme Folder" node any more — this single node
merges the resolved id onto the pipeline report.

### 14) `Base64 → Binary` — Convert to File

| Setting | Value |
|---|---|
| Operation | **Convert to Binary** |
| Source Property | `output_base64` |
| File Name | `={{ $('Resolve Task + Build Params').first().json.asset_id }}.png` |
| MIME Type | `image/png` |

The filename is read from the resolve node, **not** from this node's own input —
the pipeline report carries `asset_id`, but referencing
`$('Resolve Task + Build Params')` is the explicit, unambiguous source.

### 15) `Drive: Upload Approved` — Google Drive

| Setting | Value |
|---|---|
| Operation | Upload |
| Input Data Field | `data` |
| Name | `={{ $('Resolve Task + Build Params').first().json.asset_id }}.png` |
| Parent Folder | `={{ $('Resolve Theme Folder ID').first().json.themeFolderId }}` |

The folder id comes from **`Resolve Theme Folder ID`**, which is the only node
that produces `themeFolderId`. Referencing the wrong node here is the easiest
mistake to make in this workflow and it fails with
`Cannot read properties of undefined`, so `tools/n8n/check-workflow.py` asserts
this reference statically.

The filename is the `asset_id`, so the approved path is stable and predictable:
`02_Approved_Assets/classic/coin_gold_01.png`.

### 16) `Sheets: Mark Done` — Google Sheets (update)

| Column | Value |
|---|---|
| `asset_id` | matching column for the update |
| `status` | `Done` |
| `error_reason` | *(empty string)* |
| `output_url` | `={{ $json.webViewLink }}` from the upload node |

`matchingColumns: ["asset_id"]` means n8n finds the row itself. Clearing
`error_reason` matters: a previously failed asset that now passes must not keep
its old complaint.

### 17) `Drive: Move to Rejected` — Google Drive

Moves the **raw** file into `99_Rejected`. Moving (not copying) keeps
`01_Raw_Upload` clean so the trigger never re-fires on the same file.

### 18) `Sheets: Mark Retry` — Google Sheets (update)

| Column | Value |
|---|---|
| `status` | `Retry` |
| `error_reason` | `={{ $('Pipeline: Cutout + QA + Finish').first().json.error_reason }}` |
| `output_url` | *(empty)* |

`error_reason` is written verbatim from the pipeline, e.g.
`Fill ratio 54.1% is below 73% minimum`. That string is the artist's
instruction — do not reformat it.

---

## 3. Two ways to run the Python step

### A) HTTP service (recommended — works on n8n Cloud)

n8n Cloud blocks the `Execute Command` node, so an HTTP hop is the portable
choice. On the machine that will do the image work:

```bash
python -m pip install pillow numpy
python tools/art_pipeline/serve.py --port 8787 --token "long-random-string"
```

Set `Config.pipelineUrl` to that address, and put the same token in the
**Bearer Auth** credential named `CoinDuel Pipeline (Bearer)`.

Expose it only to n8n:

- **Same machine** → leave it on `127.0.0.1` (already the default).
- **n8n Cloud** → put it behind HTTPS (Caddy/nginx/Cloudflare Tunnel). Do not
  open port 8787 to the internet unauthenticated; the token is the only lock.

The service is stateless: it writes to a temp dir, returns base64, deletes.
Nothing to clean up, safe to run several workers.

### B) `Execute Command` (self-hosted n8n only)

If you self-host n8n next to the files, skip the HTTP node and call the CLI
directly. Replace `Pipeline: Cutout + QA + Finish` with an **Execute Command**
node:

| Setting | Value |
|---|---|
| Command | `python /srv/coinduel/coinduel_art_pipeline.py` |
| Arguments | see below |

```
--in    /data/raw/{{ $('Resolve Task + Build Params').first().json.driveName }}
--out   /data/out/{{ $('Resolve Task + Build Params').first().json.asset_id }}.png
--asset-id       {{ $('Resolve Task + Build Params').first().json.asset_id }}
--layer-type     {{ $('Resolve Task + Build Params').first().json.layer_type }}
--theme          {{ $('Resolve Task + Build Params').first().json.theme }}
--need-cutout    {{ $('Resolve Task + Build Params').first().json.need_cutout }}
--punch-holes    {{ $('Resolve Task + Build Params').first().json.punch_holes }}
--allow-edge-bleed {{ $('Resolve Task + Build Params').first().json.allow_edge_bleed }}
--width   {{ $('Resolve Task + Build Params').first().json.width }}
--height  {{ $('Resolve Task + Build Params').first().json.height }}
--fill-min {{ $('Resolve Task + Build Params').first().json.fill_min }}
--fill-max {{ $('Resolve Task + Build Params').first().json.fill_max }}
--json-out /data/out/{{ $('Resolve Task + Build Params').first().json.asset_id }}.json
```

Then read the JSON file with a Code node and continue. The CLI uses **exit
codes** so n8n's "Continue on Fail" can branch on them:

| Exit | Meaning | Route |
|---|---|---|
| `0` | QA passed, asset written | approved |
| `3` | QA failed | rejected / `Retry` |
| `2` | bad input or internal error | `Invalid`, alert a human |

Note the CLI needs the file to already be at `--in`. Either mount the Drive
folder or add a `Write Binary File` node before it.

---

## 4. Drive folder layout

```
My Drive/
├── 01_Raw_Upload/                 ← the only folder artists touch
│   ├── coin_gold_01.png
│   └── ui_pause_01.png
├── 02_Approved_Assets/
│   ├── classic/
│   │   └── coin_gold_01.png       ← pipeline output, same filename
│   ├── bakery/
│   └── cyber/
└── 99_Rejected/
    └── coin_gold_01.png           ← the raw file, moved here on failure
```

`02_Approved_Assets/<theme>/` is created **once per theme by you**. The theme
name in `Asset_Tasks` must match the folder name exactly (case-insensitive).

---

## 5. First test run

Do this before telling artists it exists.

1. **Sheet ready.** One row: `asset_id = test_coin`, `layer_type = coin_token`,
   `theme = classic`, any description. Confirm `specs`, `ref_image` and
   `final_prompt` populated. If they are blank, `layer_type` is misspelled.
2. **Folders ready.** `01_Raw_Upload`, `02_Approved_Assets/classic`, `99_Rejected`.
3. **Service up.** `curl http://127.0.0.1:8787/health` → `{"ok":true,...}`
4. **Drop a file.** Any 1024×1024 PNG with a coin on white, named `test_coin.png`.
5. **Watch the execution.** n8n → Executions → the run should be **green**.

Verify:

- `02_Approved_Assets/classic/test_coin.png` exists with a transparent
  background and a soft shadow down-right
- the sheet row reads `Done` with a Drive link in `output_url`
- `01_Raw_Upload` no longer contains `test_coin.png`

Now prove the failure path — **this is the half people forget to test**:

6. Set that row's fill thresholds to something impossible (`0.95` / `1.00`) and
   re-run, or drop a deliberately tiny coin as `test_small.png`.
7. Expect: file moved to `99_Rejected`, `status = Retry`, and
   `error_reason = Fill ratio 12.3% is below 73% minimum`.

If both paths behave, the pipeline is live.

### Regression tests (no n8n, no Drive needed)

```bash
python tools/art_pipeline/run_tests.py
```

That runs all four suites (33 + 55 + 37 assertions, plus the workflow wiring
check). Run them after editing `Style_Rules` column order, the prompt formula,
the resolve logic, or any `$('Node')` reference:

| Suite | Command | Guards against |
|---|---|---|
| Image + QA | `python tools/art_pipeline/test_pipeline.py` | cutout regressions, fill/clipping/shadow logic |
| Sheet formulas | `python tools/art_pipeline/test_sheet_formulas.py` | VLOOKUP index drift, blank-vs-zero |
| Workflow wiring | `python tools/n8n/check-workflow.py` | `$('Node')` pointing at a missing node or a field it never produces |
| Workflow logic | `node tools/n8n/test-workflow-logic.js` | resolve/guard-rail behaviour against mock sheets |

All run offline in a few seconds. The wiring check exists because a wrong
`$('Node')` reference is invisible in the editor and only explodes at runtime.

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Execution green, nothing uploaded, `Log: Bad Filename` ran | Filename is not `<asset_id>.png` | Rename to the exact `asset_id` from the sheet |
| `Log: Unknown Asset`: *not found in Asset_Tasks* | `asset_id` typo, or the row is missing | Check the sheet; matching is trimmed + case-insensitive |
| `Log: Unknown Asset`: *layer_type has no row in Style_Rules* | `layer_type` in the task does not match the dictionary | Fix the dropdown value |
| `Log: Unknown Asset`: *is already Done* | Asset already shipped | Set `Config.reprocessDone = true` to force |
| `specs` column blank in the sheet | `layer_type` mistyped, or `Style_Rules` has no matching row | The `⚠ unknown layer_type` helper column flags this |
| `status` stays `Retry`, `error_reason` = *Fill ratio … below …* | Subject is too small for the frame | Regenerate with the object larger / cropping tighter |
| …*above … maximum* | Subject overflows the canvas | Regenerate with margin around the object |
| …*Aspect ratio … is not …* | Wrong output shape from the generator | Fix the generator's aspect setting (e.g. 16:9 for boards) |
| …*Subject clipped at canvas edge* | Object runs off the frame | Ask for "centered, not cropped" |
| …*Subject off-centre* | Object sits off to one side | Same |
| `No folder found for theme 'x'` | `02_Approved_Assets/<x>` missing | Create it once |
| HTTP node returns 401 | Token in the **Bearer Auth credential** does not match `serve.py --token` | Fix the credential, not `Config` |
| HTTP node says "Credential not selected" | The Bearer Auth credential was never picked on the node | Open the node → Authentication → select `CoinDuel Pipeline (Bearer)` |
| HTTP node times out | 4K source on a slow box | Raise timeout past `120000`; the pipeline downscales internally to 640px for masking |
| Shadow looks cut off on coins | Expected at 78.5% fill | See [Why the numbers work](SHEETS_SETUP.md#why-the-numbers-work) — lower the fill target to ~70% if you need a full shadow |

### A note on the shadow being clipped at max fill

At the `coin_token` target of `~78.5%` the coin tangents all four edges, so the
`+4px/+6px` shadow has nowhere to go. The pipeline applies the offset **anyway**
(so every asset in the game shares one light direction) and reports
`shadow_clipped` in its JSON. It does not silently shrink the subject, because
that would break the fill spec and produce inconsistent coin sizes in game.

If you would rather have a fully visible shadow than a maximally large coin,
set `coin_token` to `~70%` fill. That is a *design* decision, which is why it
lives in the sheet and not in code.
