# Ladder content via n8n (`cdn/ladder.json`)

The ladder's difficulty tiers, board makeup (coins, colours, memes), obstacles
(walls, mud), passes, shot cap, reward cadence and HUD text are **data**, not code.
Designers change them in a Google Sheet (or POST JSON), n8n publishes
`cdn/ladder.json`, and players get it on their next launch, without a Cocos rebuild.

## Match rules (schema v2)

- Every coin has a **colour** (its ring) and a **meme** (its face). Player and AI share **one shooter**.
- A shot is legal if the shooter hits a coin with the **same colour OR the same meme** (UNO-style). If nothing on the table matches, the shooter turns **WILD** and any coin is legal.
- **Legal hit:** the shooter disappears, the side scores its multiplier (+1 multiplier), and the hit coin becomes the new shooter.
- **Foul** (touching a non-matching coin), a **miss**, or **running out of time:** the shooter stays put and that side's multiplier resets to ×1.
- Turns **alternate after every shot**, whatever the result.
- **Hitting the last coin wins.** If `maxShots` runs out first, the higher score wins; equal scores are a draw.
- **Pass:** the player can hand a turn to the AI up to `passes` times per match, with no penalty.

```mermaid
flowchart LR
  Sheet["Google Sheet (tab: Ladder)"] --> N8N["n8n: CoinDuel — Publish Ladder Content"]
  Hook["POST /webhook/coinduel-publish-ladder"] --> N8N
  N8N -->|validate + clamp| Commit["GitHub: cdn/ladder.json + manifest hash bump"]
  Commit --> CDN["jsDelivr (purged)"]
  CDN --> Sync["AssetSyncManager → serverdata/ladder.json"]
  Sync --> Game["LadderContent → LadderManager tier per streak"]
```

## Import

1. n8n → **Import from File** → [`coinduel-publish-ladder.json`](coinduel-publish-ladder.json).
2. **Repo Config**: set `githubToken` (fine-grained PAT, *Contents: Read/Write* on `LiteProjects`), or set the n8n variable `GITHUB_PAT`.
   Defaults `Shadow-Candle-Studio` / `LiteProjects` / `main` match `CdnConfig.ts`. Don't change them unless the game's CDN changes too.
   Optional: `webhookSecret` (callers then send header `X-Coinduel-Secret`).
3. **Sheets: Ladder**: attach a Google Sheets credential and paste the Sheet ID.
4. Save → **Active**. Run **Publish from Sheet (manual)** once.
5. Optional: enable **Every 15 min**. Unchanged content is skipped, so it never spams commits.

## Sheet layout (tab `Ladder`)

One header row, then rows with a `kind` column. Blank cells inherit from the tier below.

| kind | fromStreak | name | aiAccuracy | aiShotPower | aiDelay | turnSeconds | coins | colors | memes | walls | mud | passes | maxShots | key | value | lang |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| tier | 0 | Bronze | 0.55 | 0.95 | 0.9 | 12 | 7 | 2 | 2 | 0 | 0 | 2 | 40 | | | |
| tier | 2 | Silver | 0.7 | 1 | 0.7 | 11 | 8 | 3 | 2 | 1 | 1 | 2 | 40 | | | |
| tier | 5 | Gold | 0.8 | | 0.6 | 10 | 9 | 3 | 3 | 2 | 1 | 1 | 45 | | | |
| tier | 8 | Diamond | 0.88 | 1.05 | 0.5 | 9 | 10 | 4 | 3 | 3 | 2 | 1 | 50 | | | |
| setting | | | | | | | | | | | | | | memePool | 1,2,5,8 | |
| setting | | | | | | | | | | | | | | rewards.pullEveryNWins | 1 | |
| setting | | | | | | | | | | | | | | rewards.milestones | 3,5,10,20 | |
| string | | | | | | | | | | | | | | ladder_match_hint | Match colour or meme! | en |

| Field | Meaning | Allowed range (clamped) |
|---|---|---|
| `fromStreak` | Tier applies while the player's win streak ≥ this. The first tier is forced to 0. | 0–9999 |
| `aiAccuracy` | 1 = AI aims perfectly | 0–1 |
| `aiShotPower` | AI launch power multiplier | 0.2–3 |
| `aiDelay` | AI "thinking" time (s) | 0.15–5 |
| `turnSeconds` | Turn timer (s) | 3–60 |
| `coins` | Coins on the table at the start, incl. the shooter | 3–16 |
| `colors` | Ring colours in play (red, blue, green, gold) | 1–4 |
| `memes` | Meme faces in play (first N of `memePool`) | 1–4 |
| `walls` | Static wall blocks | 0–6 |
| `mud` | Mud traps (slow rolling coins) | 0–4 |
| `passes` | Passes the player gets per match | 0–5 |
| `maxShots` | Shot cap before the score decides | 10–200 |
| `memePool` setting | Meme faces: `memes.json` coin keys (`1`, `2`, …) or codex meme ids | up to 8 |
| `rewards.pullEveryNWins` | Meme gacha pull every N wins (0 = off) | 0–100 |
| `rewards.milestones` | Streaks that get a "N wins in a row!" callout | list |
| `string` rows | Override any `ladder_*` i18n key for one language (`en`, `zh-Hans`, `zh-Hant`, `ja`, `ko`) | ≤ 200 chars |

Old v1 files still load: `coinsPerColor` becomes `coins = coinsPerColor × 2`, and `suddenDeath` is ignored.

## Webhook

```http
POST https://<you>.app.n8n.cloud/webhook/coinduel-publish-ladder
Content-Type: application/json
X-Coinduel-Secret: <optional>

{ "memePool": ["1", "2", "5"],
  "tiers": [ { "fromStreak": 0, "name": "Bronze", "coins": 7, "colors": 2, "memes": 2, "walls": 1, "passes": 2 } ],
  "rewards": { "pullEveryNWins": 1, "milestones": [3, 5, 10] } }
```

The reply includes `warnings` for anything that was clamped or dropped, plus `hash`, `manifestVersion` and `commit`.

## Safety

- The validator in n8n is a line-for-line port of the game's
  [`LadderContentSchema.ts`](../../CoinDuel2D/assets/Scripts/Ladder/LadderContentSchema.ts).
  `node tools/n8n/test-ladder-content.mjs` runs both on the same inputs, and runs the commit
  node against a mock GitHub API.
- The game validates again on load. Bad or missing values fall back to the bundled
  `Resources/ladder.json`, then to built-in defaults. A broken publish can change
  difficulty but can't crash the ladder.
- After editing `publish-ladder-code-node.js` or `publish-ladder-commit.js`, run
  `node tools/n8n/build-publish-ladder.mjs` and re-import.
