// n8n Code node: "Validate Ladder"  (mode: Run Once for All Items)
//
// Input (one item, after the "Repo Config" Set node with "Include Other Input Fields"):
//   - Webhook path : { body: <ladder.json object or JSON string>, headers: {...}, ...repoConfig }
//   - Sheet path   : { rows: [ {kind:'tier'|'setting'|'string', ...}, ... ], source: 'sheet', ...repoConfig }
//
// Output: { ok, statusCode, source, content, contentText, contentBase64, warnings, ... }
//
// This is a 1:1 port of CoinDuel2D/assets/Scripts/Ladder/LadderContentSchema.ts
// (parseLadderContent, schema v2). tools/n8n/test-ladder-content.mjs runs both on
// the same inputs and fails if they ever disagree — edit them together.

const input = $input.first().json || {};

const LADDER_SCHEMA_VERSION = 2;
const DEFAULT = {
  tiers: [
    { fromStreak: 0, name: 'Bronze', aiAccuracy: 0.55, aiShotPower: 0.95, aiDelay: 0.9, turnSeconds: 12, coins: 7, colors: 2, memes: 2, walls: 0, mud: 0, passes: 2, maxShots: 40, dvd: false },
    { fromStreak: 2, name: 'Silver', aiAccuracy: 0.7, aiShotPower: 1, aiDelay: 0.7, turnSeconds: 11, coins: 8, colors: 3, memes: 2, walls: 1, mud: 1, passes: 2, maxShots: 40, dvd: false },
    { fromStreak: 5, name: 'Gold', aiAccuracy: 0.8, aiShotPower: 1, aiDelay: 0.6, turnSeconds: 10, coins: 9, colors: 3, memes: 3, walls: 2, mud: 1, passes: 1, maxShots: 45, dvd: false },
    { fromStreak: 8, name: 'Diamond', aiAccuracy: 0.88, aiShotPower: 1.05, aiDelay: 0.5, turnSeconds: 9, coins: 10, colors: 4, memes: 3, walls: 3, mud: 2, passes: 1, maxShots: 50, dvd: false },
  ],
  memePool: ['1', '2', '5', '8'],
  rewards: { pullEveryNWins: 1, milestones: [3, 5, 10, 20] },
};
const LIMITS = {
  aiAccuracy: [0, 1], aiShotPower: [0.2, 3], aiDelay: [0.15, 5], turnSeconds: [3, 60],
  coins: [3, 16], colors: [1, 4], memes: [1, 4], walls: [0, 6], mud: [0, 4], passes: [0, 5], maxShots: [10, 200],
  fromStreak: [0, 9999], pullEveryNWins: [0, 100],
};
const TIER_FIELDS = ['fromStreak', 'name', 'aiAccuracy', 'aiShotPower', 'aiDelay', 'turnSeconds', 'coins', 'colors', 'memes', 'walls', 'mud', 'passes', 'maxShots', 'coinsPerColor', 'dvd'];
const MEME_ID = /^[A-Za-z0-9_-]{1,64}$/;

function fail(statusCode, error) {
  return [{ json: { ok: false, statusCode, error, source: input.source || 'webhook' } }];
}
function parseMaybe(v) {
  if (v == null) return null;
  if (typeof v === 'string') { const s = v.trim(); if (!s) return null; try { return JSON.parse(s); } catch (e) { return null; } }
  return typeof v === 'object' ? v : null;
}
function num(v, fallback, lim, int) {
  let n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return fallback;
  if (int) n = Math.round(n);
  return Math.min(lim[1], Math.max(lim[0], n));
}
function str(v, fallback, max) {
  if (typeof v !== 'string' && typeof v !== 'number') return fallback;
  const s = String(v).trim();
  return s ? s.slice(0, max) : fallback;
}
function bool(v, fallback) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
    if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  }
  return fallback;
}
function tierOf(raw, base) {
  const r = raw && typeof raw === 'object' ? raw : {};
  let coinsRaw = r.coins;
  if (coinsRaw === undefined || coinsRaw === '') {
    const cpc = Number(r.coinsPerColor);
    if (r.coinsPerColor !== undefined && r.coinsPerColor !== '' && Number.isFinite(cpc)) coinsRaw = cpc * 2;
  }
  return {
    fromStreak: num(r.fromStreak, base.fromStreak, LIMITS.fromStreak, true),
    name: str(r.name, base.name, 24),
    aiAccuracy: num(r.aiAccuracy, base.aiAccuracy, LIMITS.aiAccuracy),
    aiShotPower: num(r.aiShotPower, base.aiShotPower, LIMITS.aiShotPower),
    aiDelay: num(r.aiDelay, base.aiDelay, LIMITS.aiDelay),
    turnSeconds: num(r.turnSeconds, base.turnSeconds, LIMITS.turnSeconds),
    coins: num(coinsRaw, base.coins, LIMITS.coins, true),
    colors: num(r.colors, base.colors, LIMITS.colors, true),
    memes: num(r.memes, base.memes, LIMITS.memes, true),
    walls: num(r.walls, base.walls, LIMITS.walls, true),
    mud: num(r.mud, base.mud, LIMITS.mud, true),
    passes: num(r.passes, base.passes, LIMITS.passes, true),
    maxShots: num(r.maxShots, base.maxShots, LIMITS.maxShots, true),
    dvd: bool(r.dvd, Boolean(base.dvd)),
  };
}

function parseLadderContent(src) {
  const warnings = [];
  src = src && typeof src === 'object' && !Array.isArray(src) ? src : {};
  let tiers;
  const rawTiers = Array.isArray(src.tiers) ? src.tiers.slice(0, 32) : null;
  const base0 = tierOf({}, DEFAULT.tiers[0]);
  if (rawTiers && rawTiers.length) {
    const keyOf = (r) => { const v = Number(r && r.fromStreak); return Number.isFinite(v) ? v : 0; };
    const ordered = rawTiers.map((r, i) => ({ r, i })).sort((a, b) => keyOf(a.r) - keyOf(b.r) || a.i - b.i);
    tiers = [];
    let prev = base0;
    for (const o of ordered) { const t = tierOf(o.r, prev); tiers.push(t); prev = t; }
  } else {
    tiers = DEFAULT.tiers.map((t) => Object.assign({}, t));
    tiers[0] = base0;
    if (src.tiers !== undefined) warnings.push('tiers missing or empty; using built-in tiers');
  }
  tiers.sort((a, b) => a.fromStreak - b.fromStreak);
  if (tiers[0].fromStreak !== 0) { warnings.push('first tier started at streak ' + tiers[0].fromStreak + '; forced to 0'); tiers[0].fromStreak = 0; }
  const dedup = [];
  for (const t of tiers) {
    if (dedup.length && dedup[dedup.length - 1].fromStreak === t.fromStreak) { warnings.push('duplicate tier at streak ' + t.fromStreak + '; later row wins'); dedup[dedup.length - 1] = t; }
    else dedup.push(t);
  }

  let memePool = DEFAULT.memePool.slice();
  if (Array.isArray(src.memePool)) {
    const cleaned = src.memePool
      .map((m) => (typeof m === 'number' ? String(m) : typeof m === 'string' ? m.trim() : ''))
      .filter((m) => MEME_ID.test(m))
      .filter((m, i, a) => a.indexOf(m) === i)
      .slice(0, 8);
    if (cleaned.length) memePool = cleaned;
    else warnings.push('memePool had no valid ids; using built-in pool');
  }
  for (const t of dedup) {
    if (t.memes > memePool.length) {
      warnings.push('tier "' + t.name + '" wants ' + t.memes + ' memes but memePool has ' + memePool.length + '; capped');
      t.memes = memePool.length;
    }
  }

  const rw = src.rewards && typeof src.rewards === 'object' ? src.rewards : {};
  let milestones = DEFAULT.rewards.milestones.slice();
  if (Array.isArray(rw.milestones)) {
    milestones = rw.milestones.map((m) => {
      const n = typeof m === 'number' ? m : (typeof m === 'string' && m.trim() !== '' ? Number(m) : NaN);
      return Number.isFinite(n) && n >= 1 ? Math.min(9999, Math.round(n)) : -1;
    }).filter((m) => m > 0).filter((m, i, a) => a.indexOf(m) === i).sort((a, b) => a - b).slice(0, 64);
  }

  const strings = {};
  if (src.strings && typeof src.strings === 'object' && !Array.isArray(src.strings)) {
    for (const lang of Object.keys(src.strings).slice(0, 16)) {
      if (!/^[a-zA-Z]{2}(-[a-zA-Z]{2,4})?$/.test(lang)) { warnings.push('ignored strings for bad language code "' + lang + '"'); continue; }
      const table = src.strings[lang];
      if (!table || typeof table !== 'object') continue;
      const out = {};
      for (const key of Object.keys(table).slice(0, 200)) {
        if (!/^[a-z0-9_]{1,64}$/.test(key)) continue;
        const v = table[key];
        if (typeof v === 'string' && v.trim()) out[key] = v.slice(0, 200);
      }
      strings[lang] = out;
    }
  }
  return {
    data: {
      schemaVersion: LADDER_SCHEMA_VERSION,
      revision: str(src.revision, 'n8n', 64),
      tiers: dedup,
      memePool,
      rewards: { pullEveryNWins: num(rw.pullEveryNWins, DEFAULT.rewards.pullEveryNWins, LIMITS.pullEveryNWins, true), milestones },
      strings,
    },
    warnings,
  };
}

/** Google Sheet rows -> ladder.json shape. See tools/n8n/LADDER_CONTENT.md for the column layout. */
function rowsToContent(rows) {
  const out = { tiers: [], rewards: {}, strings: {} };
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const kind = String(row.kind || '').trim().toLowerCase();
    if (kind === 'tier') {
      const t = {};
      for (const k of TIER_FIELDS) if (row[k] !== undefined && row[k] !== '') t[k] = row[k];
      out.tiers.push(t);
    } else if (kind === 'setting') {
      const key = String(row.key || '').trim();
      const value = row.value;
      if (key === 'rewards.pullEveryNWins') out.rewards.pullEveryNWins = value;
      else if (key === 'rewards.milestones') out.rewards.milestones = String(value).split(/[,\s]+/).filter(Boolean);
      else if (key === 'memePool') out.memePool = String(value).split(/[,\s]+/).filter(Boolean);
      else if (key === 'revision') out.revision = value;
    } else if (kind === 'string') {
      const lang = String(row.lang || '').trim();
      const key = String(row.key || '').trim();
      if (!lang || !key) continue;
      (out.strings[lang] = out.strings[lang] || {})[key] = String(row.value == null ? '' : row.value);
    }
  }
  return out;
}

// ── auth (webhook path only; sheet runs come from inside n8n) ──
const source = Array.isArray(input.rows) ? 'sheet' : 'webhook';
const secret = String(input.webhookSecret || '').trim();
if (source === 'webhook' && secret) {
  const h = input.headers || {};
  const b = parseMaybe(input.body) || {};
  const got = String(h['x-coinduel-secret'] || h['X-Coinduel-Secret'] || b.secret || '');
  if (got !== secret) return fail(401, 'Unauthorized (bad secret)');
}

// ── payload ──
let raw;
if (source === 'sheet') {
  raw = rowsToContent(input.rows);
  if (!raw.tiers.length) return fail(400, 'Sheet has no rows with kind = tier');
} else {
  const body = parseMaybe(input.body) || {};
  raw = parseMaybe(body.ladderJson) || parseMaybe(body.ladder) || body;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tiers) || !raw.tiers.length) {
    return fail(400, 'ladder content needs a non-empty "tiers" array (POST the ladder.json object, or { "ladder": {...} })');
  }
}
if (!raw.revision) {
  raw.revision = source + '-' + new Date().toISOString().slice(0, 16).replace('T', ' ');
}

const parsed = parseLadderContent(raw);
const contentText = JSON.stringify(parsed.data, null, 4) + '\n';

return [{
  json: {
    ok: true,
    statusCode: 200,
    source,
    content: parsed.data,
    contentText,
    contentBase64: Buffer.from(contentText, 'utf8').toString('base64'),
    warnings: parsed.warnings,
    tiers: parsed.data.tiers.length,
    owner: input.owner,
    repo: input.repo,
    branch: input.branch,
    githubToken: input.githubToken,
  },
}];
