# CoinDuel n8n — Add Meme Pic pipeline

Webhook from the Blockly editor → commits a new meme PNG + JSON into the GitHub CDN (`cdn/`).

---

## Other CoinDuel workflows in this folder

| Workflow | Trigger | What it does |
|----------|---------|--------------|
| [`coinduel-art-pipeline.json`](coinduel-art-pipeline.json) | Drive file created in `01_Raw_Upload` | **HITL art production**: cutout → deterministic QA → paper-cut finish → approved/rejected. Sheet-driven. See [ART_PIPELINE.md](ART_PIPELINE.md) and [SHEETS_SETUP.md](../art_pipeline/SHEETS_SETUP.md). |
| [`coinduel-gdrive-cdn-sync.json`](coinduel-gdrive-cdn-sync.json) | Drive file created | Uploads a texture and upserts `cdn/manifest.json`. See [GDRIVE_CDN_SYNC.md](GDRIVE_CDN_SYNC.md). |
| [`coinduel-gdrive-cdn-delete.json`](coinduel-gdrive-cdn-delete.json) | Drive file deleted | Removes the texture and its manifest entry. |
| `coinduel-add-meme.json` | Editor webhook (below) | Adds a meme PNG + JSON to the CDN from the Blockly editor. |
| [`coinduel-publish-ladder.json`](coinduel-publish-ladder.json) | Google Sheet (manual / 15-min) or webhook | Publishes ladder tiers, sudden death, rewards and strings to `cdn/ladder.json` + bumps the manifest. See [LADDER_CONTENT.md](LADDER_CONTENT.md). |
| `coinduel-save-level.json` | Editor webhook | Commits `cdn/levels/{id}.json` **and** bumps its manifest hash (added 2026-12). |

> **Repo target (fixed 2026-12):** every workflow now defaults to `Shadow-Candle-Studio/LiteProjects@main`, the repo the game reads (`CdnConfig.ts`). `coinduel-add-meme` used to default to `Meyyds34555343/LiteProjects@behavior-scratch`, so editor memes never reached players. If you imported it before, update **Repo Config** in n8n.

Tests for the ladder pipeline: `node tools/n8n/test-ladder-content.mjs`.

The art pipeline stops at `02_Approved_Assets/` — it does **not** publish to the
game. To ship an approved asset, drop it into the CDN sync folder, or point
`coinduel-gdrive-cdn-sync.json` at `02_Approved_Assets`. Keeping production and
publishing separate means a bad asset can be rejected without touching the CDN.

### Testing the art pipeline without touching n8n

Three layers, cheapest first:

```powershell
# 1. static: node wiring, references, Drive/Sheets ops, $binary misuse
python tools/n8n/check-workflow.py

# 2. logic: runs the real Code nodes against mock sheet rows
node tools/n8n/test-workflow-logic.js

# 3. live: replays the whole chain against a running serve.py
python tools/art_pipeline/serve.py --port 8787 --token <token>
node tools/n8n/test-live-chain.js            # or: ?/run URL as argv[1]
```

`test-live-chain.js` evaluates the **actual expressions stored in the workflow
file** — including the HTTP node's `jsonBody` and the `Authorization` header — so
a bad field reference fails here instead of silently rejecting a real upload.
It covers the happy path, the QA-reject path, bad filenames, unknown assets, and
a wrong token (26 assertions).

`python tools/art_pipeline/run_tests.py` runs everything and auto-skips the live
suite when nothing is listening on port 8787.

> **Why the live suite exists.** n8n Cloud offloads binary data to object
> storage, so `$binary.data.data` is `undefined` there. `JSON.stringify` then
> **drops** the `image_base64` key, the service answers `400 image_base64 is
> required`, and because the HTTP node sets `neverError: true` the run looks
> green while the asset quietly lands in `99_Rejected`. The conversion node
> `Raw to Base64` (`getBinaryDataBuffer`) exists to prevent exactly that, and
> both `check-workflow.py` and the live suite fail if `$binary` reappears.

---

---

## Add Meme Pic

## 1. n8n Cloud

1. Open [n8n Cloud](https://app.n8n.cloud/) → **Workflows** → **…** → **Import from File**.
2. Import [`coinduel-add-meme.json`](coinduel-add-meme.json).
3. Open **Repo Config** → paste your GitHub PAT into **`githubToken`**  
   (fine-grained, Contents Read/Write on `LiteProjects`).  
   Optional: also set Global Variable `GITHUB_PAT` (read as `$vars.GITHUB_PAT`).  
   Do **not** rely on `$env` on n8n Cloud — it is often blocked and causes HTTP 500.
4. Optional: set `webhookSecret`. Defaults: `Shadow-Candle-Studio` / `LiteProjects` / `main` (must match `CdnConfig.ts`).
5. **Save** → **Active** (toggle on).
6. Open the **Webhook** node → copy the **Production** URL  
   (looks like `https://<your>.app.n8n.cloud/webhook/coinduel-add-meme`).

## 2. Blockly editor

1. Open the editor → **Meme** (or expand the meme bar).
2. Paste the Production webhook URL.
3. If you set `webhookSecret` in n8n, paste the same value in **Secret**.
4. Enter `memeId` (e.g. `cool_cat`), pick a behavior, choose a PNG → **Add Meme → n8n**.

On success the workflow commits:

- `cdn/textures/{memeId}.png`
- `cdn/memes/{memeId}.json`
- updates `cdn/memes/index.json`
- bumps hashes in `cdn/manifest.json`

jsDelivr may lag 1–5 minutes before the catalog refresh shows the new meme.

## POST body (editor → n8n)

```json
{
  "memeId": "cool_cat",
  "behavior": "FreezeBehavior",
  "mime": "image/png",
  "radius": 32,
  "imageBase64": "<raw base64, no data: prefix required but accepted>"
}
```

Optional header: `X-Coinduel-Secret: <webhookSecret>`.
