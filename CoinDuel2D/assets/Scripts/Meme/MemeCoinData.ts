/**
 * Meme Coin data contract — the Codex entry for a single meme.
 *
 * Design rule: this file imports NOTHING from `cc`, so the parsing and gacha
 * maths can be unit-tested in plain Node (see tools/…/test_meme_gacha.ts).
 *
 * Relationship to the existing skin contract (MemeSchema.MemeConfig):
 *   - `MemeConfig` answers "how does this coin look and behave on the table".
 *   - `IMemeCoinData` answers "what is this meme, how rare, what does it sound
 *     like, and how does the player earn it".
 * They share the same `id`, so a codex entry augments a skin rather than
 * replacing it. A meme with a skin but no codex entry still works: the
 * manager synthesises a minimal entry so nothing disappears from the game.
 */

export type MemeRarity = 'Common' | 'Rare' | 'Epic' | 'Mythic';

export const MEME_RARITIES: readonly MemeRarity[] = ['Common', 'Rare', 'Epic', 'Mythic'] as const;

/** Ability kinds the gameplay layer already understands, plus an escape hatch. */
export type MemeAbilityType = 'striker' | 'flash' | 'freeze' | 'custom';

export interface IMemeAbility {
    type: MemeAbilityType;
    /** Free-form tuning, e.g. { durationMs: 1200, radiusScale: 1.4 }. */
    params?: Record<string, number | string | boolean>;
}

/**
 * SFX hooks. Every field is optional on purpose: a meme may only ship a hit
 * sound, and the juice controller must fall back to the global SoundManager
 * clips rather than play nothing.
 *
 * Values are CDN-relative paths (`audio/x_hit.mp3`) or absolute URLs; the
 * asset layer decides how to resolve them.
 */
export interface IMemeSfx {
    onLaunch?: string;
    onHit?: string;
    onAbility?: string;
    onPerfect?: string;
    onUnlock?: string;
}

export type MemeVfxPreset = 'none' | 'spark' | 'burst' | 'confetti' | 'shockwave';

export interface IMemeVfx {
    onAbility?: MemeVfxPreset;
    onPerfect?: MemeVfxPreset;
    /** 0..1 intensity hint for screen shake. */
    shake?: number;
}

/**
 * Unlock conditions.
 *
 *   starter        — owned from the first launch
 *   gacha_pool     — can appear in a Ladder pull
 *   ladder_streakN — free unlock at streak >= N
 *   stage_N_clear  — free unlock on clearing campaign stage N
 *   always_locked  — debug / unreleased content
 */
export type MemeUnlockCondition =
    | 'starter'
    | 'gacha_pool'
    | 'always_locked'
    | `ladder_streak_${number}`
    | `stage_${number}_clear`;

export interface IMemeCoinData {
    id: string;
    name: string;
    rarity: MemeRarity;
    /** 512x512 transparent PNG used on the table. */
    coinTextureUrl: string;
    /** Full illustration for the unlock popup and codex detail view. */
    fullMemeArtUrl: string;
    sfx: IMemeSfx;
    vfx: IMemeVfx;
    ability: IMemeAbility;
    /** Short, funny origin note shown in the codex. */
    loreDescription: string;
    unlockCondition: MemeUnlockCondition;
    /** Optional one-line tease shown on a locked (silhouette) card. */
    hint?: string;
    /**
     * Comic caption for the meme's sound ("BONK!", "BRRR!"). Shown on screen
     * whenever the ability/unlock SFX plays, so the joke lands with sound off.
     * Absent = a default per ability type (see sfxCaptionFor).
     */
    sfxCaption?: string;
    /**
     * Voice pitch for every SFX slot of this meme (1 = as recorded). Lets 12
     * memes share a handful of clips and still each sound like themselves.
     */
    sfxPitch?: number;
}

/** Caption for a meme's sound, falling back to one per ability type. */
export function sfxCaptionFor(meme: IMemeCoinData | null): string {
    if (!meme) return 'BONK!';
    if (meme.sfxCaption) return meme.sfxCaption;
    switch (meme.ability?.type) {
        case 'flash': return 'ZAP!';
        case 'freeze': return 'BRRR!';
        case 'striker': return 'BONK!';
        default: return (meme.name || 'BONK').toUpperCase() + '!';
    }
}

/** Payload of cdn/memes/codex.json. */
export interface IMemeCodexFile {
    version: number;
    /** Bump to force clients to refetch even when the bytes look identical. */
    memes: IMemeCoinData[];
}

// ---------------------------------------------------------------------------
// Player save
// ---------------------------------------------------------------------------

export interface IUnlockedMemeRecord {
    id: string;
    /** epoch ms */
    unlockedAt: number;
    /** How it was obtained, for the codex "obtained via" line. */
    source: 'starter' | 'gacha' | 'streak' | 'stage' | 'migrated';
    /** Streak at the moment of unlock (gacha/streak only). */
    streak?: number;
    /** Opened in the Dictionary at least once; absent = show the NEW marker. */
    seen?: boolean;
}

export interface IPlayerCollectionSave {
    version: 2;
    /** Save has been migrated to per-meme `seen` tracking. */
    newTracking?: boolean;
    unlocked: Record<string, IUnlockedMemeRecord>;

    // --- Ladder progression -------------------------------------------------
    /** Current consecutive Ladder wins. Reset on a loss. */
    ladderStreak: number;
    /** Best streak ever, for the codex header. */
    bestLadderStreak: number;
    /** Total Ladder wins, used for pacing and stats. */
    ladderWins: number;
    /** Total gacha pulls, for pity tracking. */
    gachaPulls: number;
    /** Pulls since the last newly-unlocked meme; drives the pity rule. */
    pullsSinceNew: number;
    /** Highest Ladder stage reached, shown on the mode select. */
    ladderStage: number;
    /** Tokens from duplicate gacha pulls (shown in codex / reward popup). */
    duplicateTokens: number;

    /** Bumped every write so a future migration can detect real data. */
    updatedAt: number;
}

/** One gacha outcome, returned to the caller to drive the reveal animation. */
export interface IGachaReward {
    meme: IMemeCoinData;
    /** True when the player did not already own it. */
    isNew: boolean;
    /** True when the pity rule forced this pull. */
    fromPity: boolean;
    streak: number;
    /** Shards awarded when `isNew` is false (duplicate pull). */
    duplicateBonus?: number;
}

// ---------------------------------------------------------------------------
// Defensive parsing
// ---------------------------------------------------------------------------

/**
 * Parse untrusted codex JSON.
 *
 * Anything malformed is dropped rather than throwing: a single bad entry from
 * the CDN must not stop the whole catalogue from loading, and must never crash
 * the game mid-run. Missing optional fields get sane defaults so older codex
 * revisions keep working.
 */
export function parseMemeCodex(raw: unknown): IMemeCoinData[] {
    const root = raw as { memes?: unknown } | null;
    const list = root && Array.isArray(root.memes) ? root.memes : Array.isArray(raw) ? raw : [];
    const out: IMemeCoinData[] = [];

    for (const item of list as unknown[]) {
        if (!item || typeof item !== 'object') continue;
        const o = item as Record<string, unknown>;
        const id = String(o.id ?? '').trim();
        if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;

        const rarity = MEME_RARITIES.includes(o.rarity as MemeRarity)
            ? (o.rarity as MemeRarity)
            : 'Common';

        const sfxRaw = (o.sfx && typeof o.sfx === 'object' ? o.sfx : {}) as Record<string, unknown>;
        const vfxRaw = (o.vfx && typeof o.vfx === 'object' ? o.vfx : {}) as Record<string, unknown>;
        const abilityRaw = (o.ability && typeof o.ability === 'object' ? o.ability : {}) as Record<string, unknown>;

        const abilityType = ['striker', 'flash', 'freeze', 'custom'].includes(String(abilityRaw.type))
            ? (abilityRaw.type as MemeAbilityType)
            : 'striker';

        out.push({
            id,
            name: String(o.name ?? id),
            rarity,
            coinTextureUrl: str(o.coinTextureUrl),
            fullMemeArtUrl: str(o.fullMemeArtUrl),
            sfx: {
                onLaunch: str(sfxRaw.onLaunch) || undefined,
                onHit: str(sfxRaw.onHit) || undefined,
                onAbility: str(sfxRaw.onAbility) || undefined,
                onPerfect: str(sfxRaw.onPerfect) || undefined,
                onUnlock: str(sfxRaw.onUnlock) || undefined,
            },
            vfx: {
                onAbility: vfxPreset(vfxRaw.onAbility),
                onPerfect: vfxPreset(vfxRaw.onPerfect),
                shake: clamp01(Number(vfxRaw.shake ?? 0)),
            },
            ability: {
                type: abilityType,
                params: params(abilityRaw.params),
            },
            loreDescription: String(o.loreDescription ?? ''),
            unlockCondition: unlockCond(o.unlockCondition),
            hint: str(o.hint) || undefined,
            sfxCaption: str(o.sfxCaption) || undefined,
            sfxPitch: typeof o.sfxPitch === 'number' && o.sfxPitch > 0.2 && o.sfxPitch < 4 ? o.sfxPitch : undefined,
        });
    }

    // Duplicate ids would make the codex lie about progress.
    const seen = new Set<string>();
    return out.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
}

function str(v: unknown): string {
    return typeof v === 'string' ? v.trim() : '';
}

function clamp01(n: number): number {
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
}

function vfxPreset(v: unknown): MemeVfxPreset {
    const s = String(v ?? 'none');
    return (['none', 'spark', 'burst', 'confetti', 'shockwave'].includes(s)
        ? s
        : 'none') as MemeVfxPreset;
}

function params(v: unknown): Record<string, number | string | boolean> {
    const out: Record<string, number | string | boolean> = {};
    if (!v || typeof v !== 'object') return out;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') {
            out[k] = val;
        }
    }
    return out;
}

function unlockCond(v: unknown): MemeUnlockCondition {
    const s = String(v ?? 'gacha_pool');
    if (s === 'starter' || s === 'gacha_pool' || s === 'always_locked') return s;
    if (/^ladder_streak_\d+$/.test(s)) return s as MemeUnlockCondition;
    if (/^stage_\d+_clear$/.test(s)) return s as MemeUnlockCondition;
    return 'gacha_pool';
}

/** Parse an unlock condition into a comparable shape. */
export function readUnlockCondition(
    cond: MemeUnlockCondition
): { kind: 'starter' } | { kind: 'gacha' } | { kind: 'locked' }
    | { kind: 'streak'; streak: number } | { kind: 'stage'; stage: number } {
    if (cond === 'starter') return { kind: 'starter' };
    if (cond === 'always_locked') return { kind: 'locked' };
    if (cond === 'gacha_pool') return { kind: 'gacha' };
    const s = String(cond);
    const streak = s.match(/^ladder_streak_(\d+)$/);
    if (streak) return { kind: 'streak', streak: Number(streak[1]) };
    const stage = s.match(/^stage_(\d+)_clear$/);
    if (stage) return { kind: 'stage', stage: Number(stage[1]) };
    return { kind: 'gacha' };
}

/** Punisher behaviors must never drop from gacha (stage / streak only). */
function gachaExcludedByAbility(m: IMemeCoinData): boolean {
    return m.ability?.type === 'custom' && m.ability.params?.behaviorId === 'BombBehavior';
}

/** Whether a meme may be won from a Ladder pull. */
export function isGachaEligible(m: IMemeCoinData): boolean {
    if (gachaExcludedByAbility(m)) return false;
    const c = readUnlockCondition(m.unlockCondition);
    return c.kind === 'gacha';
}
