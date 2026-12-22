/**
 * Collection + Ladder gacha.
 *
 * Responsibilities
 *   1. Fetch cdn/memes/codex.json (cache-busted, two mirrors, graceful failure).
 *   2. Merge with the local save so unlocks survive offline starts.
 *   3. Run the weighted Ladder pull.
 *   4. Evaluate free unlocks (streak milestones, stage clears).
 *
 * Deliberately NOT a Monobehaviour. GameScene calls `ensureLoaded()` once during
 * boot; everything else is a plain static call, which keeps the scene wiring
 * small and makes the logic unit-testable without Cocos.
 */
import { sys } from 'cc';
import { githubRawUrl, jsdelivrUrl, memeAssetUrl } from './CdnConfig';
import { BUNDLED_CODEX } from './BundledCodex';
import {
    IMemeCoinData,
    IGachaReward,
    IPlayerCollectionSave,
    IUnlockedMemeRecord,
    MemeRarity,
    isGachaEligible,
    parseMemeCodex,
    readUnlockCondition,
} from './MemeCoinData';
import { rarityRank } from './StreakLadderRules';

const SAVE_KEY = 'coinduel_collection_v2';
const EQUIP_KEY = 'coinduel_equipped_meme';
const SPOTTED_KEY = 'coinduel_spotted_memes';

function readKey(key: string): string | null {
    try { return sys.localStorage.getItem(key); } catch { return null; }
}

function writeKey(key: string, value: string): void {
    try { sys.localStorage.setItem(key, value); } catch { /* private mode / quota: keep in memory */ }
}
const CODEX_PATH = 'cdn/memes/codex.json';

/** Base pull weights. Rarity is the *only* thing that changes with streak. */
const BASE_WEIGHTS: Record<MemeRarity, number> = {
    Common: 60,
    Rare: 28,
    Epic: 10,
    Mythic: 2,
};

/** Per-streak multiplier applied to higher rarities; Commons shrink instead. */
const STREAK_RARITY_BOOST: Record<MemeRarity, number> = {
    Common: -0.06,
    Rare: 0.04,
    Epic: 0.10,
    Mythic: 0.16,
};

/** Uncollected memes are favoured by this factor so the codex fills up. */
const UNOWNED_BIAS = 3.0;
/** Guarantee a new meme after this many pulls without one. */
const PITY_THRESHOLD = 10;
/** Streak boost stops growing here so Mythic never becomes routine. */
const MAX_BOOST_STREAK = 12;

function emptySave(): IPlayerCollectionSave {
    return {
        version: 2,
        newTracking: true,
        unlocked: {},
        ladderStreak: 0,
        bestLadderStreak: 0,
        ladderWins: 0,
        gachaPulls: 0,
        pullsSinceNew: 0,
        ladderStage: 1,
        duplicateTokens: 0,
        updatedAt: 0,
    };
}

export class MemeCollectionManager {
    private static _codex: IMemeCoinData[] = [];
    private static _byId = new Map<string, IMemeCoinData>();
    private static _save: IPlayerCollectionSave | null = null;
    private static _loading: Promise<boolean> | null = null;
    private static _loadedOk = false;

    private static _listeners = new Set<() => void>();

    // ------------------------------------------------------------------ load
    /**
     * Catalogue, in CDN order. Starts as the bundled codex so a win that lands
     * before the CDN responds (up to 2×8s on a bad mobile link) still grants rewards.
     */
    public static get catalogue(): readonly IMemeCoinData[] {
        return MemeCollectionManager._list;
    }

    public static getMeme(id: string): IMemeCoinData | null {
        MemeCollectionManager._ensureBaseline();
        return MemeCollectionManager._byId.get(id) ?? null;
    }

    private static get _list(): IMemeCoinData[] {
        return MemeCollectionManager._ensureBaseline();
    }

    private static _ensureBaseline(): IMemeCoinData[] {
        if (!MemeCollectionManager._codex.length) {
            MemeCollectionManager._apply(MemeCollectionManager._withOwnedPlaceholders(
                BUNDLED_CODEX.slice() as IMemeCoinData[],
            ));
        }
        return MemeCollectionManager._codex;
    }

    /** Owned ids missing from `memes` get a placeholder so a collected coin never disappears. */
    private static _withOwnedPlaceholders(memes: IMemeCoinData[]): IMemeCoinData[] {
        const known = new Set(memes.map((m) => m.id));
        for (const id of Object.keys(MemeCollectionManager.save.unlocked)) {
            if (!known.has(id)) memes.push(MemeCollectionManager.makePlaceholderMeme(id));
        }
        return memes;
    }

    /** Fires after every save commit (unlock, streak, seen). Returns an unsubscribe fn. */
    public static subscribe(listener: () => void): () => void {
        MemeCollectionManager._listeners.add(listener);
        return () => { MemeCollectionManager._listeners.delete(listener); };
    }

    /**
     * Load the codex once. Resolves true when a catalogue is available; false
     * means the caller should run with whatever is already cached (or nothing).
     * Never rejects — a missing CDN must not break boot.
     */
    public static ensureLoaded(fallbackUrl?: string): Promise<boolean> {
        if (MemeCollectionManager._loading) return MemeCollectionManager._loading;
        MemeCollectionManager._loading = MemeCollectionManager._loadOnce(fallbackUrl)
            .catch(() => MemeCollectionManager._loadedOk);
        return MemeCollectionManager._loading;
    }

    public static get isLoaded(): boolean {
        return MemeCollectionManager._loadedOk;
    }

    private static async _loadOnce(fallbackUrl?: string): Promise<boolean> {
        // Try raw first (fresh branch content), jsDelivr second (faster, but can
        // serve a stale edge copy — hence the cache-buster on both).
        const candidates = fallbackUrl
            ? [fallbackUrl]
            : [githubRawUrl(CODEX_PATH), jsdelivrUrl(CODEX_PATH)];

        for (const base of candidates) {
            try {
                const body = await httpGetText(withBust(base));
                const parsed = JSON.parse(body);
                const memes = parseMemeCodex(parsed);
                if (memes.length) {
                    // MERGE, never replace: the CDN file used to win outright, so an
                    // online player saw 3 memes while an offline one saw 12.
                    const merged = mergeCodex(BUNDLED_CODEX as IMemeCoinData[], memes);
                    MemeCollectionManager._apply(MemeCollectionManager._withOwnedPlaceholders(merged));
                    MemeCollectionManager._loadedOk = true;
                    return true;
                }
                console.warn('[Collection] codex had no usable entries:', base);
            } catch (e) {
                console.warn('[Collection] codex fetch failed:', base, e);
            }
        }

        // The remote catalogue is unavailable (missing file, offline, bad JSON).
        // Fall back to the bundled codex so the book still shows its full set
        // of slots — a collector's page with no holes has nothing to collect.
        // Owned remote-only memes get placeholders so they never vanish.
        const owned = MemeCollectionManager.save.unlocked;
        const bundled = MemeCollectionManager._withOwnedPlaceholders(BUNDLED_CODEX.slice() as IMemeCoinData[]);

        MemeCollectionManager._apply(bundled);
        MemeCollectionManager._loadedOk = true;
        console.warn(
            '[Collection] remote codex unavailable; using bundled catalogue of',
            bundled.length,
            'memes (',
            Object.keys(owned).length,
            'owned )',
        );
        return true;
    }

    /**
     * Minimal entry for a meme the player owns but that is missing from the
     * bundled list (e.g. authored remotely and later removed from the CDN).
     */
    private static makePlaceholderMeme(id: string): IMemeCoinData {
        return {
            id,
            name: id,
            rarity: 'Common' as MemeRarity,
            coinTextureUrl: `textures/${id}.png`,
            fullMemeArtUrl: `textures/${id}.png`,
            sfx: {},
            vfx: { onAbility: 'spark', onPerfect: 'none', shake: 0 },
            ability: { type: 'striker' as const, params: {} },
            loreDescription: '（離線資料，重新連線後補齊）',
            unlockCondition: 'gacha_pool' as const,
        };
    }

    private static _apply(memes: IMemeCoinData[]): void {
        // Normalise every remote ref to an absolute CDN URL up front. The codex
        // stores repo-relative paths, but resolving them lazily would depend on
        // AssetSyncManager's manifest having loaded first.
        const resolved = memes.map((m) => ({
            ...m,
            coinTextureUrl: memeAssetUrl(m.coinTextureUrl),
            fullMemeArtUrl: memeAssetUrl(m.fullMemeArtUrl),
            sfx: {
                onLaunch: memeSfxUrl(m.sfx?.onLaunch),
                onHit: memeSfxUrl(m.sfx?.onHit),
                onAbility: memeSfxUrl(m.sfx?.onAbility),
                onPerfect: memeSfxUrl(m.sfx?.onPerfect),
                onUnlock: memeSfxUrl(m.sfx?.onUnlock),
            },
        }));
        MemeCollectionManager._codex = resolved;
        MemeCollectionManager._byId = new Map(resolved.map((m) => [m.id, m]));

        // Anyone marked `starter` is owned without ceremony, once.
        const save = MemeCollectionManager.save;
        let dirty = false;
        for (const m of resolved) {
            const c = readUnlockCondition(m.unlockCondition);
            if (c.kind === 'starter' && !save.unlocked[m.id]) {
                save.unlocked[m.id] = {
                    id: m.id,
                    unlockedAt: Date.now(),
                    source: 'starter',
                };
                dirty = true;
            }
        }
        if (dirty) MemeCollectionManager._commit();
    }

    // ------------------------------------------------------------------ save
    public static get save(): IPlayerCollectionSave {
        if (!MemeCollectionManager._save) {
            MemeCollectionManager._save = MemeCollectionManager._read();
        }
        return MemeCollectionManager._save;
    }

    private static _read(): IPlayerCollectionSave {
        try {
            const raw = sys.localStorage.getItem(SAVE_KEY);
            if (!raw) return emptySave();
            const p = JSON.parse(raw) as Partial<IPlayerCollectionSave>;
            // Field-by-field merge: a truncated or older save must not zero the
            // player's streak.
            const unlocked: Record<string, IUnlockedMemeRecord> =
                p.unlocked && typeof p.unlocked === 'object' ? p.unlocked : {};
            // Saves from before NEW tracking: everything already owned counts as seen,
            // otherwise a returning player's whole book lights up NEW at once.
            if (!p.newTracking) {
                for (const id of Object.keys(unlocked)) {
                    if (unlocked[id]) unlocked[id].seen = true;
                }
            }
            return {
                version: 2,
                newTracking: true,
                unlocked,
                ladderStreak: int(p.ladderStreak),
                bestLadderStreak: int(p.bestLadderStreak),
                ladderWins: int(p.ladderWins),
                gachaPulls: int(p.gachaPulls),
                pullsSinceNew: int(p.pullsSinceNew),
                ladderStage: Math.max(1, int(p.ladderStage) || 1),
                duplicateTokens: Math.max(0, int(p.duplicateTokens)),
                updatedAt: int(p.updatedAt),
            };
        } catch {
            return emptySave();
        }
    }

    private static _commit(): void {
        const save = MemeCollectionManager.save;
        save.updatedAt = Date.now();
        try {
            sys.localStorage.setItem(SAVE_KEY, JSON.stringify(save));
        } catch (e) {
            // Private browsing / full quota: progress is best-effort.
            console.warn('[Collection] could not persist save:', e);
        }
        MemeCollectionManager._listeners.forEach((fn) => {
            try {
                fn();
            } catch (err) {
                console.warn('[Collection] listener failed:', err);
            }
        });
    }

    /**
     * Replace the in-memory catalogue directly.
     *
     * Used by the editor's live preview and by the test harness, which need a
     * pool larger than the shipping codex without standing up a CDN.
     */
    public static injectCatalogue(memes: IMemeCoinData[]): void {
        MemeCollectionManager._apply(memes);
        MemeCollectionManager._loadedOk = memes.length > 0;
    }

    // --------------------------------------------------------------- queries
    public static isUnlocked(id: string): boolean {
        return !!MemeCollectionManager.save.unlocked[id];
    }

    public static get unlockedCount(): number {
        return Object.keys(MemeCollectionManager.save.unlocked).length;
    }

    public static get totalCount(): number {
        return MemeCollectionManager._list.length;
    }

    /**
     * Progress toward the pity guarantee, for the win-screen bar. `progress` is 1
     * when the very next Ladder win is guaranteed a new meme. Null once every
     * gacha meme is owned (no bar to fill).
     */
    public static get pityStatus(): { winsLeft: number; progress: number } | null {
        const s = MemeCollectionManager.save;
        const pool = MemeCollectionManager._list.filter(isGachaEligible);
        if (!pool.some((m) => !s.unlocked[m.id])) return null;
        const filled = Math.min(PITY_THRESHOLD - 1, s.pullsSinceNew);
        return { winsLeft: PITY_THRESHOLD - filled, progress: filled / (PITY_THRESHOLD - 1) };
    }

    /** Unlocked by play (not a starter) and not yet opened in the Dictionary. */
    public static isNew(id: string): boolean {
        const rec = MemeCollectionManager.save.unlocked[id];
        return !!rec && rec.source !== 'starter' && !rec.seen;
    }

    /** Count for the "N NEW" badge on the Dictionary entry button. */
    public static get unseenCount(): number {
        const unlocked = MemeCollectionManager.save.unlocked;
        let n = 0;
        for (const id of Object.keys(unlocked)) {
            if (MemeCollectionManager.isNew(id)) n++;
        }
        return n;
    }

    /** Clear the NEW marker. One commit for the whole batch. */
    public static markSeen(ids: Iterable<string>): void {
        const unlocked = MemeCollectionManager.save.unlocked;
        let dirty = false;
        for (const id of Array.from(ids)) {
            const rec = unlocked[id];
            if (rec && !rec.seen) {
                rec.seen = true;
                dirty = true;
            }
        }
        if (dirty) MemeCollectionManager._commit();
    }

    // ------------------------------------------------ equipped + spotted
    // Kept in their own localStorage keys: the v2 save parser drops unknown
    // fields, and neither needs a save migration.

    /** The meme the player chose to play with, if they still own it. */
    public static get equippedId(): string | null {
        const id = readKey(EQUIP_KEY);
        return id && MemeCollectionManager.isUnlocked(id) ? id : null;
    }

    public static equip(id: string): boolean {
        if (!MemeCollectionManager.isUnlocked(id)) return false;
        writeKey(EQUIP_KEY, id);
        MemeCollectionManager._notify();
        return true;
    }

    /**
     * "Spotted": met on the table but not owned yet. The Dictionary shows
     * spotted memes as silhouettes with their hint; memes never met stay a
     * plain "?" — the player never learns how many there are in total.
     */
    public static isSpotted(id: string): boolean {
        return MemeCollectionManager._spotted().has(id);
    }

    public static markSpotted(id: string): boolean {
        if (!MemeCollectionManager._byId.has(id) && !MemeCollectionManager.getMeme(id)) return false;
        const set = MemeCollectionManager._spotted();
        if (set.has(id)) return false;
        set.add(id);
        writeKey(SPOTTED_KEY, JSON.stringify(Array.from(set)));
        MemeCollectionManager._notify();
        return true;
    }

    private static _spottedCache: Set<string> | null = null;
    private static _spotted(): Set<string> {
        if (!MemeCollectionManager._spottedCache) {
            let ids: string[] = [];
            try { ids = JSON.parse(readKey(SPOTTED_KEY) || '[]'); } catch { ids = []; }
            MemeCollectionManager._spottedCache = new Set(Array.isArray(ids) ? ids.map(String) : []);
        }
        return MemeCollectionManager._spottedCache;
    }

    private static _notify(): void {
        for (const l of Array.from(MemeCollectionManager._listeners)) {
            try { l(); } catch (e) { console.warn('[Collection] listener failed', e); }
        }
    }

    public static get streak(): number {
        return MemeCollectionManager.save.ladderStreak;
    }

    public static get bestStreak(): number {
        return MemeCollectionManager.save.bestLadderStreak;
    }

    /** Most recent unlocks first, for a "recently collected" strip. */
    public static recentUnlocks(limit = 5): IUnlockedMemeRecord[] {
        const all = Object.values(MemeCollectionManager.save.unlocked);
        all.sort((a, b) => b.unlockedAt - a.unlockedAt);
        return all.slice(0, limit);
    }

    // ------------------------------------------------------- ladder + gacha
    /** Call on a Ladder win. Returns the updated streak. */
    public static recordLadderWin(): number {
        const s = MemeCollectionManager.save;
        s.ladderStreak += 1;
        s.ladderWins += 1;
        s.bestLadderStreak = Math.max(s.bestLadderStreak, s.ladderStreak);
        s.ladderStage = Math.max(s.ladderStage, s.ladderStreak + 1);
        MemeCollectionManager._commit();
        return s.ladderStreak;
    }

    /** Call on a Ladder loss. Returns the streak that was lost. */
    public static recordLadderLoss(): number {
        const s = MemeCollectionManager.save;
        const lost = s.ladderStreak;
        s.ladderStreak = 0;
        s.ladderStage = 1;
        MemeCollectionManager._commit();
        return lost;
    }

    /**
     * Award anything earned for free by progression (streak milestones and
     * stage clears). Returns the memes newly granted this call, so the caller
     * can queue unlock animations.
     */
    public static collectProgressionUnlocks(): IMemeCoinData[] {
        const s = MemeCollectionManager.save;
        const granted: IMemeCoinData[] = [];

        for (const m of MemeCollectionManager._list) {
            if (s.unlocked[m.id]) continue;
            const c = readUnlockCondition(m.unlockCondition);

            let earned = false;
            let source: IUnlockedMemeRecord['source'] = 'streak';

            if (c.kind === 'streak' && s.ladderStreak >= c.streak) {
                earned = true;
                source = 'streak';
            } else if (c.kind === 'stage') {
                // Stage clears are pushed in by the caller via unlockFromStage;
                // handled separately so this loop stays about streaks.
                continue;
            }

            if (earned) {
                s.unlocked[m.id] = {
                    id: m.id,
                    unlockedAt: Date.now(),
                    source,
                    streak: s.ladderStreak,
                };
                granted.push(m);
            }
        }

        if (granted.length) MemeCollectionManager._commit();
        return granted;
    }

    /** Unlock everything gated on a specific campaign stage being cleared. */
    public static unlockFromStage(stageId: number): IMemeCoinData[] {
        const s = MemeCollectionManager.save;
        const granted: IMemeCoinData[] = [];
        for (const m of MemeCollectionManager._list) {
            if (s.unlocked[m.id]) continue;
            const c = readUnlockCondition(m.unlockCondition);
            if (c.kind === 'stage' && stageId >= c.stage) {
                s.unlocked[m.id] = {
                    id: m.id,
                    unlockedAt: Date.now(),
                    source: 'stage',
                };
                granted.push(m);
            }
        }
        if (granted.length) MemeCollectionManager._commit();
        return granted;
    }

    /**
     * Run one Ladder pull.
     *
     * Rules, in priority order:
     *   1. If nothing is left to win, return null (all owned).
     *   2. Pity: after PITY_THRESHOLD pulls with nothing new, force a new one.
     *   3. Otherwise weighted pick; unowned memes are multiplied by UNOWNED_BIAS
     *      and higher rarities grow with the streak.
     *
     * `rand` is injectable so the tests can drive exact outcomes.
     */
    public static pullLadderReward(rand: () => number = Math.random): IGachaReward | null {
        const s = MemeCollectionManager.save;
        const pool = MemeCollectionManager._list.filter(isGachaEligible);
        if (!pool.length) return null;

        const unowned = pool.filter((m) => !s.unlocked[m.id]);
        const pity = s.pullsSinceNew + 1 >= PITY_THRESHOLD;

        let chosen: IMemeCoinData | null = null;
        let fromPity = false;

        if (!unowned.length) {
            // Everything owned: duplicates still respect rarity, otherwise a
            // maxed-out player's pull would flatten into a coin flip and the
            // streak boost would silently stop mattering.
            chosen = pickWeighted(pool, (m) => MemeCollectionManager._weightOf(m, false), rand);
        } else if (pity) {
            chosen = pickWeighted(unowned, (m) => MemeCollectionManager._weightOf(m, true), rand);
            fromPity = true;
        } else {
            chosen = pickWeighted(pool, (m) => MemeCollectionManager._weightOf(m, !s.unlocked[m.id]), rand);
        }

        if (!chosen) return null;

        s.gachaPulls += 1;
        const isNew = !s.unlocked[chosen.id];
        if (isNew) {
            s.unlocked[chosen.id] = {
                id: chosen.id,
                unlockedAt: Date.now(),
                source: 'gacha',
                streak: s.ladderStreak,
            };
            s.pullsSinceNew = 0;
        } else {
            s.pullsSinceNew += 1;
        }

        let duplicateBonus = 0;
        if (!isNew) {
            duplicateBonus = 5 + Math.min(s.ladderStreak, 20) * 2;
            s.duplicateTokens += duplicateBonus;
        }
        MemeCollectionManager._commit();

        return {
            meme: chosen,
            isNew,
            fromPity,
            streak: s.ladderStreak,
            duplicateBonus: isNew ? undefined : duplicateBonus,
        };
    }

    /**
     * Weight for one meme.
     *
     * Rarity weight is scaled by the streak, then multiplied when the meme is
     * still missing so a player filling a codex mostly sees new faces. The
     * multiplier is capped (MAX_BOOST_STREAK) so long streaks cannot make
     * Mythic common.
     */
    private static _weightOf(m: IMemeCoinData, unowned: boolean): number {
        const streak = Math.min(MemeCollectionManager.save.ladderStreak, MAX_BOOST_STREAK);
        const boost = STREAK_RARITY_BOOST[m.rarity] ?? 0;
        let w = (BASE_WEIGHTS[m.rarity] ?? 1) * Math.max(0.05, 1 + boost * streak);
        if (unowned) w *= UNOWNED_BIAS;
        return w;
    }

    /**
     * "Bank" a streak milestone: guaranteed new gacha meme of at least
     * `minRarity` (falls back to any missing meme, then to shards), and the
     * streak + Ladder difficulty reset to the start. One commit.
     */
    public static bankStreak(
        minRarity: MemeRarity, tokens: number, rand: () => number = Math.random,
    ): { reward: IGachaReward | null; tokens: number; banked: number } {
        const s = MemeCollectionManager.save;
        const banked = s.ladderStreak;
        const unowned = MemeCollectionManager._list.filter((m) => isGachaEligible(m) && !s.unlocked[m.id]);
        const tiered = unowned.filter((m) => rarityRank(m.rarity) >= rarityRank(minRarity));
        const pool = tiered.length ? tiered : unowned;
        const chosen = pool.length
            ? pickWeighted(pool, (m) => MemeCollectionManager._weightOf(m, true), rand)
            : null;

        let reward: IGachaReward | null = null;
        let granted = 0;
        if (chosen) {
            s.unlocked[chosen.id] = { id: chosen.id, unlockedAt: Date.now(), source: 'streak', streak: banked };
            s.pullsSinceNew = 0;
            reward = { meme: chosen, isNew: true, fromPity: false, streak: banked };
        } else {
            granted = tokens;
            s.duplicateTokens += tokens;
        }
        s.ladderStreak = 0;
        s.ladderStage = 1;
        MemeCollectionManager._commit();
        return { reward, tokens: granted, banked };
    }

    /** Reset everything (options screen / debug). */
    public static reset(): void {
        MemeCollectionManager._save = emptySave();
        MemeCollectionManager._commit();
        // Re-grant starters so the game is still playable.
        MemeCollectionManager._apply(MemeCollectionManager._list);
    }
}

// ---------------------------------------------------------------- helpers
/**
 * Bundled codex overlaid with the remote one: remote entries replace bundled
 * ones with the same id (live tuning / new art), remote-only entries are
 * appended. Bundled order is kept so slot numbers never shuffle.
 */
export function mergeCodex(bundled: readonly IMemeCoinData[], remote: readonly IMemeCoinData[]): IMemeCoinData[] {
    const remoteById = new Map(remote.map((m) => [m.id, m]));
    const out = bundled.map((m) => remoteById.get(m.id) ?? { ...m });
    const seen = new Set(out.map((m) => m.id));
    for (const m of remote) if (!seen.has(m.id)) out.push(m);
    return out;
}

function int(v: unknown): number {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** `?t=` defeats browser and CDN caching; the editor had a stale-codex bug. */
function withBust(url: string): string {
    const sep = url.indexOf('?') >= 0 ? '&' : '?';
    return `${url}${sep}t=${Date.now()}`;
}

/**
 * Resolve an SFX ref.
 *
 * Three legitimate forms:
 *   - absolute URL / data URI      -> use as-is
 *   - path with an audio extension -> remote CDN asset (e.g. audio/frog_hit.mp3)
 *   - bare key or extension-less path (e.g. `shot`, `sounds/bomb`)
 *                                   -> leave alone so DynamicAssetLoader can
 *                                      resolve it as a preset or a bundled
 *                                      asset under assets/Resources
 *
 * The extension check matters: `sounds/bomb` is a bundled Resources clip that
 * already ships with the game, and rewriting it into a CDN URL would turn a
 * working sound into a 404.
 */
function memeSfxUrl(ref: string | undefined): string | undefined {
    const r = String(ref || '').trim();
    if (!r) return undefined;
    if (/^(https?:\/\/|data:)/i.test(r)) return r;
    const hasAudioExt = /\.(mp3|wav|ogg|m4a|aac|webm)(\?|$)/i.test(r);
    if (!hasAudioExt) return r;
    return memeAssetUrl(r);
}

/** Weighted pick. Returns null only for an empty list. */
function pickWeighted<T>(
    items: T[],
    weightOf: (item: T) => number,
    rand: () => number,
): T | null {
    if (!items.length) return null;
    let total = 0;
    const weights = items.map((it) => {
        const w = Math.max(0, weightOf(it));
        total += w;
        return w;
    });
    if (total <= 0) return items[Math.floor(rand() * items.length) % items.length];

    let roll = rand() * total;
    for (let i = 0; i < items.length; i++) {
        roll -= weights[i];
        if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
}

/** Small promise wrapper over fetch with a hard timeout. */
function httpGetText(url: string, timeoutMs = 8000): Promise<string> {
    return new Promise((resolve, reject) => {
        const g = globalThis as unknown as {
            fetch?: (u: string, init?: unknown) => Promise<{
                ok: boolean; status: number; text(): Promise<string>;
            }>;
        };
        if (!g.fetch) {
            reject(new Error('fetch unavailable'));
            return;
        }
        const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        g.fetch(url, { cache: 'no-store' })
            .then((r) => {
                clearTimeout(timer);
                if (!r.ok) {
                    reject(new Error('HTTP ' + r.status));
                    return;
                }
                r.text().then(resolve, reject);
            })
            .catch((e) => {
                clearTimeout(timer);
                reject(e);
            });
    });
}
