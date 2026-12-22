import { Color } from 'cc';
import { MemeCollectionManager } from './MemeCollectionManager';

/**
 * Chain-link ("消消乐") geometry profile for a meme coin.
 *
 * Every meme coin can feel radically different with just 4 numbers:
 *  - `linkRange`: max distance (px) along its facing ray to link the next matching coin.
 *  - `linkConeDeg`: half-angle tolerance (degrees) around each facing ray.
 *  - `linkDirs`: number of evenly-spaced rays (1 = forward arrow, 2 = straight line ↔, 4 = cross +).
 *  - `maxChain`: max number of linked coins that can cascade in one shot (up to 20 for Mythic fever!).
 */
export interface MemeLinkProfile {
    linkRange: number;
    linkConeDeg: number;
    linkDirs: 1 | 2 | 4;
    maxChain: number;
    accent: Color;
    tierTag: string;
}

export interface LinkableCoin {
    id: number;
    x: number;
    y: number;
    facingRad: number;
    matchKey: string;
    profile: MemeLinkProfile;
}

export interface ChainStep {
    fromId: number;
    toId: number;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    stepIndex: number;
}

const COMMON_PROFILE: MemeLinkProfile = {
    linkRange: 230,
    linkConeDeg: 28,
    linkDirs: 1,
    maxChain: 4,
    accent: new Color(84, 152, 224, 240),
    tierTag: 'LINK',
};

const RARE_PROFILE: MemeLinkProfile = {
    linkRange: 310,
    linkConeDeg: 34,
    linkDirs: 2,
    maxChain: 8,
    accent: new Color(110, 196, 86, 245),
    tierTag: 'LINE LINK',
};

const EPIC_PROFILE: MemeLinkProfile = {
    linkRange: 390,
    linkConeDeg: 38,
    linkDirs: 2,
    maxChain: 14,
    accent: new Color(214, 118, 242, 245),
    tierTag: 'HYPER LINK',
};

const MYTHIC_PROFILE: MemeLinkProfile = {
    linkRange: 490,
    linkConeDeg: 44,
    linkDirs: 4,
    maxChain: 20,
    accent: new Color(246, 184, 48, 255),
    tierTag: 'MEGA LINK',
};

/** Optional per-memeId overrides so signature viral memes get standout reach. */
const MEME_OVERRIDES: Record<string, Partial<MemeLinkProfile>> = {
    meme_doge: { linkRange: 250, linkDirs: 1, maxChain: 5 },
    meme_pepe: { linkRange: 270, linkDirs: 2, maxChain: 6 },
    meme_cat_huh: { linkRange: 320, linkDirs: 2, maxChain: 8 },
    meme_crying_cat: { linkRange: 330, linkDirs: 2, maxChain: 9 },
    meme_chad: { linkRange: 420, linkDirs: 4, maxChain: 15, tierTag: 'CHAD LINK' },
    meme_gigachad: { linkRange: 500, linkDirs: 4, maxChain: 20, tierTag: 'GIGA 20×' },
    meme_stonks: { linkRange: 480, linkDirs: 4, maxChain: 20, tierTag: 'STONKS 20×' },
};

/** Resolve the chain-link profile for a given memeId (or fallback by color index). */
export function getMemeLinkProfile(memeId?: string | null, colorIdx?: number): MemeLinkProfile {
    let base: MemeLinkProfile = COMMON_PROFILE;
    if (memeId) {
        const entry = MemeCollectionManager.getMeme(memeId);
        if (entry) {
            if (entry.rarity === 'Mythic') base = MYTHIC_PROFILE;
            else if (entry.rarity === 'Epic') base = EPIC_PROFILE;
            else if (entry.rarity === 'Rare') base = RARE_PROFILE;
            else base = COMMON_PROFILE;
        }
        const ov = MEME_OVERRIDES[memeId];
        if (ov) {
            return { ...base, ...ov };
        }
        return base;
    }
    // Campaign / untyped fallback: Gold coins (idx 3) get boosted 2-way reach; others get 1-way
    if (colorIdx === 3) return RARE_PROFILE;
    return COMMON_PROFILE;
}

/** Normalize angle delta to [-PI, PI]. */
function angleDiff(a: number, b: number): number {
    let d = (a - b) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
}

/**
 * Returns true if `target` lies within `source`'s facing cone(s) and `linkRange`.
 * When `incomingRayRad` is provided (for relay hops 2+), also allows straight-line
 * continuation along the incoming chain vector within the same cone tolerance.
 */
export function isCoinInLinkCone(
    source: LinkableCoin,
    target: LinkableCoin,
    incomingRayRad: number | null = null,
): boolean {
    if (source.id === target.id) return false;
    if (!source.matchKey || source.matchKey !== target.matchKey) return false;
    const dx = target.x - source.x;
    const dy = target.y - source.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1 || dist > source.profile.linkRange) return false;

    const toTarget = Math.atan2(dy, dx);
    const maxRad = (source.profile.linkConeDeg * Math.PI) / 180;
    const step = (Math.PI * 2) / source.profile.linkDirs;

    for (let k = 0; k < source.profile.linkDirs; k++) {
        const ray = source.facingRad + k * step;
        if (Math.abs(angleDiff(toTarget, ray)) <= maxRad) {
            return true;
        }
    }
    // Straight-line continuation: if A → B already lined up, B → C in the same straight line links too!
    if (incomingRayRad !== null && Math.abs(angleDiff(toTarget, incomingRayRad)) <= maxRad) {
        return true;
    }
    return false;
}

/**
 * Find the cascading chain-link sequence starting from `anchorId`.
 * Visits matching coins in nearest-first order up to `anchor.profile.maxChain`,
 * returning ordered link edges `from → to` for sequential pop animation.
 */
export function findLinkChain(coins: ReadonlyArray<LinkableCoin>, anchorId: number): ChainStep[] {
    const byId = new Map<number, LinkableCoin>();
    for (const c of coins) byId.set(c.id, c);
    const anchor = byId.get(anchorId);
    if (!anchor) return [];

    const maxChain = Math.max(1, anchor.profile.maxChain);
    const visited = new Set<number>([anchorId]);
    const queue: { coin: LinkableCoin; incomingRay: number | null }[] = [
        { coin: anchor, incomingRay: null },
    ];
    const steps: ChainStep[] = [];

    while (queue.length > 0 && steps.length < maxChain) {
        const current = queue.shift()!;
        // Collect all unvisited matching coins inside current's facing cone, nearest first
        const matches: { coin: LinkableCoin; dist: number; ray: number }[] = [];
        for (const cand of coins) {
            if (visited.has(cand.id)) continue;
            if (!isCoinInLinkCone(current.coin, cand, current.incomingRay)) continue;
            const dx = cand.x - current.coin.x;
            const dy = cand.y - current.coin.y;
            matches.push({ coin: cand, dist: Math.hypot(dx, dy), ray: Math.atan2(dy, dx) });
        }
        matches.sort((a, b) => a.dist - b.dist);

        for (const m of matches) {
            if (steps.length >= maxChain) break;
            if (visited.has(m.coin.id)) continue;
            visited.add(m.coin.id);
            steps.push({
                fromId: current.coin.id,
                toId: m.coin.id,
                fromX: current.coin.x,
                fromY: current.coin.y,
                toX: m.coin.x,
                toY: m.coin.y,
                stepIndex: steps.length + 1,
            });
            queue.push({ coin: m.coin, incomingRay: m.ray });
        }
    }

    return steps;
}
