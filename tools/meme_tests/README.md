# Meme system tests

Plain-Node verification for the meme coin / Ladder gacha / codex systems.
No Cocos Creator needed.

```powershell
# from the repo root
node tools/meme_tests/run.js             # 120 assertions, offline, deterministic
node tools/meme_tests/ui_wiring_check.js # 22 assertions: Codex button placement + i18n
node tools/meme_tests/ui_render_check.js # 25 assertions: nothing is invisible
node tools/meme_tests/live_check.js      # hits the real CDN, proves offline degradation
```

`run.js` copies the real scripts out of `CoinDuel2D/assets/Scripts/Meme/`,
verifies the copies are byte-identical (sha256), compiles them with `cc` stubbed
to an in-memory `sys.localStorage`, and then exercises the shipping code.

Requires `typescript` in `CoinDuel2D/node_modules`:

```powershell
cd CoinDuel2D
npm install --no-save typescript@5.4.5 @types/node@20.14.10
```

## What is covered

| Area | Checks |
|---|---|
| `codex.json` | entry count, ids, rarities, lore, ability params, all 5 SFX slots |
| asset refs | every texture/art URL exists in `/cdn`; every SFX resolves to a CDN path, a `PRESET_SFX` key, or a real `Resources/` file |
| parser | bad ids dropped, duplicate ids collapsed, unknown rarity/ability defaulted, `null`/garbage input safe |
| remote sync | `?t=` cache-buster present, catalogue loaded, starter auto-granted, save persisted |
| degradation | dead URL does not throw, previously unlocked memes survive |
| gacha | only gacha-eligible memes, no starter duplicates, rarity distribution within tolerance |
| pity | fires, always yields a new meme, dry spell never exceeds threshold |
| maxed codex | duplicates still respect rarity (Common > Epic > Mythic) |
| streak | boosts high-rarity share; 0.100 → 0.230 Epic share at streak 10 |
| bookkeeping | streak/best/stage tracked, loss resets streak but keeps memes |
| unlocks | streak milestones and stage gates grant once, `always_locked` never |
| save | round-trip, corrupt JSON falls back to defaults without throwing |
| perfect rule | all three conditions enforced (`finalShotHits`, combo tier, score) |
| e2e | 5 Ladder wins → streak, pulls, full codex, loss keeps everything |

## ui_wiring_check.js

Guards the runtime-built Codex entry, which has no prefab to inspect:

- parses the real `main.scene` and asserts `MainScene` sits on the **`Scene`**
  node (a child of Canvas), not on Canvas itself;
- confirms the button template resolves to the real `ButtonLadder`, so the entry
  clones the menu art instead of falling back to a grey rectangle;
- confirms `ButtonCodex` lands **inside Canvas** beside its siblings, never on
  the `Scene` root (a UI node there has no Canvas transform);
- checks `main_codex` / `codex_back` exist in all 5 languages.

## ui_render_check.js

Guards the "invisible UI" class of bug.

`MemeDictionaryUI` originally built every solid shape as `addComponent(Sprite)`
with only a `color` set. **A Sprite with no `spriteFrame` renders nothing in
Cocos**, so the whole dictionary was invisible and the Codex button looked dead.
This suite fails if that pattern returns:

- solid shapes must use `Graphics` (`circle` / `roundRect` / `fill` / `stroke`);
- the only Sprites allowed are real artwork, and they must assign a
  `spriteFrame` and clear the placeholder disc when the texture arrives;
- the fallback menu button must draw with Graphics too;
- both files must use the handwriting font stack;
- `MainScene` must create the host, create the button, and wire the click.

It also asserts the `Graphics` methods used actually exist in the installed
Cocos 3.8.8 `cc.d.ts`, so a typo cannot pass silently.

## Notes

- The gacha takes an injectable `rand`, so every trial is reproducible from a seed.
- `live_check.js` is expected to log 404s for `codex.json` until that file is
  pushed to the CDN. It asserts the game still boots and stays playable.
