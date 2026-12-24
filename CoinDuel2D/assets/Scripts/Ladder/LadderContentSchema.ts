/**
 * Ladder content schema (`ladder.json`) — pure data, no `cc` imports.
 *
 * Kept engine-free on purpose so the same validator runs in:
 *  - the game (LadderContent.ts),
 *  - the offline test (`tools/n8n/test-ladder-content.mjs`, via Node type stripping),
 *  - and mirrors the checks in the n8n "Publish Ladder Content" workflow
 *    (`tools/n8n/publish-ladder-code-node.js` — edit both together).
 *
 * Every field is optional in the incoming JSON. Anything missing, mistyped or
 * out of range falls back to the bundled default, so a bad remote file can make
 * the ladder easier or harder but can never break it.
 *
 * v2 (2026-12): "match" rules — shared shooter, hit a coin with the same colour OR
 * the same meme, hitting the last coin wins. Tiers gained board composition
 * (coins / colors / memes), obstacles (walls / mud), passes and a shot cap.
 * v1 files still load: `coinsPerColor` maps to `coins`, `suddenDeath` is ignored.
 */

export const LADDER_SCHEMA_VERSION = 2;

/** One difficulty band. Applies while `streak >= fromStreak` (highest match wins). */
export interface LadderTier {
    /** Lowest win streak that uses this tier. The first tier is forced to 0. */
    fromStreak: number;
    /** Short display name, e.g. "Bronze". Shown in the HUD next to the rank number. */
    name: string;
    /** AI aim accuracy 0..1 (1 = no aim jitter). */
    aiAccuracy: number;
    /** AI launch power multiplier. */
    aiShotPower: number;
    /** Seconds the AI "thinks" before shooting. */
    aiDelay: number;
    /** Seconds per turn. */
    turnSeconds: number;
    /** Coins on the table at the start, including the shooter. */
    coins: number;
    /** Distinct ring colours in play (1..4). */
    colors: number;
    /** Distinct meme faces in play (1..4, taken from `memePool`). */
    memes: number;
    /** Static wall blocks on the table. */
    walls: number;
    /** Mud traps (slow coins that roll through). */
    mud: number;
    /** Times the player may pass their turn to the AI per match. */
    passes: number;
    /** Shot cap; when reached, the higher score wins (equal = draw). */
    maxShots: number;
    /** Optional bouncing color-push obstacle (off by default on low ranks; enable per tier). */
    dvd?: boolean;
}

export interface LadderRewards {
    /** Run a meme gacha pull on every Nth ladder win (0 disables pulls). */
    pullEveryNWins: number;
    /** Streak values that get a "milestone" callout on the win screen. */
    milestones: number[];
}

export interface LadderContentData {
    schemaVersion: number;
    /** Free-form content revision, shown in logs (e.g. "2026-12-14 sheet"). */
    revision: string;
    tiers: LadderTier[];
    /**
     * Meme faces used on the table, in order (a tier with `memes: 3` uses the first 3).
     * Each entry is a `memes.json` coin key ("1", "2", ...) or a codex meme id.
     */
    memePool: string[];
    rewards: LadderRewards;
    /** Per-language string overrides: strings[lang][i18nKey] = text. */
    strings: Record<string, Record<string, string>>;
}

export const DEFAULT_LADDER_CONTENT: LadderContentData = {
    schemaVersion: LADDER_SCHEMA_VERSION,
    revision: 'builtin',
    tiers: [
        { fromStreak: 0, name: 'Bronze', aiAccuracy: 0.55, aiShotPower: 0.95, aiDelay: 0.9, turnSeconds: 12, coins: 7, colors: 2, memes: 2, walls: 0, mud: 0, passes: 2, maxShots: 40, dvd: false },
        { fromStreak: 2, name: 'Silver', aiAccuracy: 0.7, aiShotPower: 1, aiDelay: 0.7, turnSeconds: 11, coins: 8, colors: 3, memes: 2, walls: 1, mud: 1, passes: 2, maxShots: 40, dvd: false },
        { fromStreak: 5, name: 'Gold', aiAccuracy: 0.8, aiShotPower: 1, aiDelay: 0.6, turnSeconds: 10, coins: 9, colors: 3, memes: 3, walls: 2, mud: 1, passes: 1, maxShots: 45, dvd: false },
        { fromStreak: 8, name: 'Diamond', aiAccuracy: 0.88, aiShotPower: 1.05, aiDelay: 0.5, turnSeconds: 9, coins: 10, colors: 4, memes: 3, walls: 3, mud: 2, passes: 1, maxShots: 50, dvd: false },
    ],
    memePool: ['1', '2', '5', '8'],
    rewards: { pullEveryNWins: 1, milestones: [3, 5, 10, 20] },
    strings: {},
};

const LIMITS = {
    aiAccuracy: [0, 1],
    aiShotPower: [0.2, 3],
    aiDelay: [0.15, 5],
    turnSeconds: [3, 60],
    coins: [3, 16],
    colors: [1, 4],
    memes: [1, 4],
    walls: [0, 6],
    mud: [0, 4],
    passes: [0, 5],
    maxShots: [10, 200],
    fromStreak: [0, 9999],
    pullEveryNWins: [0, 100],
} as const;

const MAX_TIERS = 32;
const MAX_NAME = 24;
const MAX_STRING = 200;
const MEME_ID = /^[A-Za-z0-9_-]{1,64}$/;

function num(v: unknown, fallback: number, [lo, hi]: readonly [number, number], int = false): number {
    let n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (!Number.isFinite(n)) return fallback;
    if (int) n = Math.round(n);
    return Math.min(hi, Math.max(lo, n));
}

function str(v: unknown, fallback: string, max: number): string {
    if (typeof v !== 'string' && typeof v !== 'number') return fallback;
    const s = String(v).trim();
    return s ? s.slice(0, max) : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') {
        const s = v.trim().toLowerCase();
        if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
        if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
    }
    return fallback;
}

function tierOf(raw: unknown, base: LadderTier): LadderTier {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    // v1 compatibility: coinsPerColor (per side, incl. shooter) -> total coins.
    let coinsRaw: unknown = r.coins;
    if (coinsRaw === undefined || coinsRaw === '') {
        const cpc = Number(r.coinsPerColor);
        if (r.coinsPerColor !== undefined && r.coinsPerColor !== '' && Number.isFinite(cpc)) coinsRaw = cpc * 2;
    }
    return {
        fromStreak: num(r.fromStreak, base.fromStreak, LIMITS.fromStreak, true),
        name: str(r.name, base.name, MAX_NAME),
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

/** Legacy `config.json → ladder` block (v1 field names). */
export interface LegacyLadderConfig {
    aiAccuracy?: number;
    aiShotPower?: number;
    aiDelay?: number;
    turnSeconds?: number;
    coinsPerColor?: number;
}

function legacyTier(legacy?: LegacyLadderConfig | null): Record<string, number> | null {
    if (!legacy || typeof legacy !== 'object') return null;
    const out: Record<string, number> = {};
    for (const k of ['aiAccuracy', 'aiShotPower', 'aiDelay', 'turnSeconds', 'coinsPerColor'] as const) {
        if (typeof legacy[k] === 'number') out[k] = legacy[k] as number;
    }
    return Object.keys(out).length ? out : null;
}

/**
 * Validate and normalise untrusted ladder content.
 *
 * `legacy` is the old `config.json → ladder` block; it seeds the base tier so
 * existing tuning keeps working when a remote file leaves fields out.
 *
 * Returns the cleaned data plus human-readable warnings (for logs / n8n replies).
 */
export function parseLadderContent(
    input: unknown,
    legacy?: LegacyLadderConfig | null,
): { data: LadderContentData; warnings: string[] } {
    const warnings: string[] = [];
    const def = DEFAULT_LADDER_CONTENT;
    const src = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
    if (input != null && src !== input) warnings.push('ladder content is not an object; using defaults');

    const schemaVersion = num(src.schemaVersion, LADDER_SCHEMA_VERSION, [1, 999], true);
    if (schemaVersion > LADDER_SCHEMA_VERSION) {
        warnings.push(`schemaVersion ${schemaVersion} is newer than this client (${LADDER_SCHEMA_VERSION}); unknown fields ignored`);
    }

    // ── tiers ──
    let tiers: LadderTier[];
    const rawTiers = Array.isArray(src.tiers) ? src.tiers.slice(0, MAX_TIERS) : null;
    if (Array.isArray(src.tiers) && src.tiers.length > MAX_TIERS) warnings.push(`only the first ${MAX_TIERS} tiers are used`);
    const base0 = tierOf(legacyTier(legacy) ?? {}, def.tiers[0]);
    if (rawTiers && rawTiers.length) {
        // Sort rows by streak first (sheet rows can arrive in any order), then let each
        // tier inherit from the one below it, so a row may fill only the columns it changes.
        const keyOf = (r: unknown) => {
            const v = Number((r as Record<string, unknown> | null)?.fromStreak);
            return Number.isFinite(v) ? v : 0;
        };
        const ordered = rawTiers.map((r, i) => ({ r, i })).sort((a, b) => keyOf(a.r) - keyOf(b.r) || a.i - b.i);
        tiers = [];
        let prev: LadderTier = base0;
        for (const { r } of ordered) {
            const t = tierOf(r, prev);
            tiers.push(t);
            prev = t;
        }
    } else {
        tiers = def.tiers.map((t) => ({ ...t }));
        tiers[0] = base0;
        if (src.tiers !== undefined) warnings.push('tiers missing or empty; using built-in tiers');
    }
    tiers.sort((a, b) => a.fromStreak - b.fromStreak);
    if (tiers[0].fromStreak !== 0) {
        warnings.push(`first tier started at streak ${tiers[0].fromStreak}; forced to 0`);
        tiers[0].fromStreak = 0;
    }
    const dedup: LadderTier[] = [];
    for (const t of tiers) {
        if (dedup.length && dedup[dedup.length - 1].fromStreak === t.fromStreak) {
            warnings.push(`duplicate tier at streak ${t.fromStreak}; later row wins`);
            dedup[dedup.length - 1] = t;
        } else {
            dedup.push(t);
        }
    }

    // ── meme pool ──
    let memePool = def.memePool.slice();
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
            warnings.push(`tier "${t.name}" wants ${t.memes} memes but memePool has ${memePool.length}; capped`);
            t.memes = memePool.length;
        }
    }

    // ── rewards ──
    const rwRaw = (src.rewards && typeof src.rewards === 'object' ? src.rewards : {}) as Record<string, unknown>;
    let milestones = def.rewards.milestones.slice();
    if (Array.isArray(rwRaw.milestones)) {
        milestones = rwRaw.milestones
            // Drop (not clamp) junk: a "-1" or "x" cell must not become a milestone at 1.
            .map((m) => {
                const n = typeof m === 'number' ? m : typeof m === 'string' && m.trim() !== '' ? Number(m) : NaN;
                return Number.isFinite(n) && n >= 1 ? Math.min(9999, Math.round(n)) : -1;
            })
            .filter((m) => m > 0)
            .filter((m, i, a) => a.indexOf(m) === i)
            .sort((a, b) => a - b)
            .slice(0, 64);
    }
    const rewards: LadderRewards = {
        pullEveryNWins: num(rwRaw.pullEveryNWins, def.rewards.pullEveryNWins, LIMITS.pullEveryNWins, true),
        milestones,
    };

    // ── strings ──
    const strings: Record<string, Record<string, string>> = {};
    if (src.strings && typeof src.strings === 'object' && !Array.isArray(src.strings)) {
        for (const lang of Object.keys(src.strings as object).slice(0, 16)) {
            if (!/^[a-zA-Z]{2}(-[a-zA-Z]{2,4})?$/.test(lang)) { warnings.push(`ignored strings for bad language code "${lang}"`); continue; }
            const table = (src.strings as Record<string, unknown>)[lang];
            if (!table || typeof table !== 'object') continue;
            const out: Record<string, string> = {};
            for (const key of Object.keys(table as object).slice(0, 200)) {
                if (!/^[a-z0-9_]{1,64}$/.test(key)) continue;
                const v = (table as Record<string, unknown>)[key];
                if (typeof v === 'string' && v.trim()) out[key] = v.slice(0, MAX_STRING);
            }
            strings[lang] = out;
        }
    }

    return {
        data: {
            schemaVersion: LADDER_SCHEMA_VERSION,
            revision: str(src.revision, def.revision, 64),
            tiers: dedup,
            memePool,
            rewards,
            strings,
        },
        warnings,
    };
}

/** Tier index (0-based) for a win streak. */
export function tierIndexForStreak(data: LadderContentData, streak: number): number {
    const s = Math.max(0, Math.floor(streak || 0));
    let idx = 0;
    for (let i = 0; i < data.tiers.length; i++) {
        if (s >= data.tiers[i].fromStreak) idx = i;
    }
    return idx;
}

/** Whether this win (the streak value *after* recording it) earns a gacha pull. */
export function winEarnsPull(data: LadderContentData, streakAfterWin: number): boolean {
    const n = data.rewards.pullEveryNWins;
    if (n <= 0) return false;
    return streakAfterWin > 0 && streakAfterWin % n === 0;
}

/** Whether the streak just hit a configured milestone. */
export function isMilestone(data: LadderContentData, streak: number): boolean {
    return data.rewards.milestones.indexOf(streak) >= 0;
}

// ── Match rules (pure, shared by the game and the tests) ─────────────────────

/** What a table coin "is" for the match rule. */
export interface MatchFace {
    color: number;
    meme: string;
}

/** UNO rule: a target is legal when it shares the shooter's colour or meme. */
export function facesMatch(shooter: MatchFace, target: MatchFace): boolean {
    return shooter.color === target.color || shooter.meme === target.meme;
}

/**
 * Legal targets for a shooter. When nothing on the table matches, the shooter
 * is "wild" and every coin is legal, so a match can never dead-lock.
 */
export function legalTargets<T extends MatchFace>(shooter: MatchFace, others: T[]): { targets: T[]; wild: boolean } {
    const matching = others.filter((o) => facesMatch(shooter, o));
    if (matching.length) return { targets: matching, wild: false };
    return { targets: others.slice(), wild: true };
}

/**
 * Pick colour/meme faces for a fresh board. Combinations are dealt from a shuffled
 * deck of every colour×meme pair, so they spread evenly before any repeats.
 */
export function dealFaces(count: number, colors: number, memes: string[], rand: () => number = Math.random): MatchFace[] {
    const combos: MatchFace[] = [];
    for (let c = 0; c < colors; c++) for (const m of memes) combos.push({ color: c, meme: m });
    const out: MatchFace[] = [];
    while (out.length < count) {
        const deck = combos.slice();
        for (let i = deck.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [deck[i], deck[j]] = [deck[j], deck[i]];
        }
        for (const f of deck) {
            if (out.length >= count) break;
            out.push(f);
        }
    }
    return out;
}
