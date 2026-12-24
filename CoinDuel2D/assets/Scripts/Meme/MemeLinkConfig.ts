import { Color } from 'cc';
import { MemeCollectionManager } from './MemeCollectionManager';

/**
 * Search-shape types for per-meme Chain Strike ("消消乐") detection.
 * No coin rotation required — each meme coin defines its own clear geometric search zone:
 *  - `circle`:  radial area around the struck coin (`radius`)
 *  - `rect`:    horizontal band/row (`halfW × halfH`)
 *  - `cross`:   row + column cross (`halfW × halfH` plus `halfH × halfW`)
 *  - `diamond`: large diamond area (`|dx| + |dy| <= radius`)
 */
export type LinkSearchShape = 'circle' | 'rect' | 'cross' | 'diamond';

export interface MemeLinkProfile {
    shape: LinkSearchShape;
    /** Used by `circle` and `diamond` shapes (px). */
    radius: number;
    /** Used by `rect` and `cross` shapes (px). */
    halfW: number;
    halfH: number;
    /** Max total linked coins that can shatter together in one chain. */
    maxChain: number;
    accent: Color;
    tierTag: string;
}

export interface LinkableCoin {
    id: number;
    x: number;
    y: number;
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
    shape: 'circle',
    radius: 190,
    halfW: 190,
    halfH: 190,
    maxChain: 6,
    accent: new Color(84, 152, 224, 240),
    tierTag: 'CIRCLE',
};

const RARE_PROFILE: MemeLinkProfile = {
    shape: 'rect',
    radius: 260,
    halfW: 270,
    halfH: 72,
    maxChain: 10,
    accent: new Color(110, 196, 86, 245),
    tierTag: 'ROW RECT',
};

const EPIC_PROFILE: MemeLinkProfile = {
    shape: 'cross',
    radius: 320,
    halfW: 320,
    halfH: 66,
    maxChain: 16,
    accent: new Color(214, 118, 242, 245),
    tierTag: 'CROSS',
};

const MYTHIC_PROFILE: MemeLinkProfile = {
    shape: 'diamond',
    radius: 420,
    halfW: 420,
    halfH: 420,
    maxChain: 20,
    accent: new Color(246, 184, 48, 255),
    tierTag: 'MEGA DIAMOND',
};

/** Optional per-memeId overrides so each meme coin has a distinct search shape & size. */
const MEME_OVERRIDES: Record<string, Partial<MemeLinkProfile>> = {
    meme_doge: { shape: 'circle', radius: 205, maxChain: 6, tierTag: 'CIRCLE' },
    meme_pepe: { shape: 'rect', halfW: 280, halfH: 74, maxChain: 8, tierTag: 'ROW RECT' },
    meme_cat_huh: { shape: 'circle', radius: 235, maxChain: 10, tierTag: 'BIG CIRCLE' },
    meme_crying_cat: { shape: 'rect', halfW: 310, halfH: 78, maxChain: 10, tierTag: 'WIDE RECT' },
    meme_chad: { shape: 'cross', halfW: 340, halfH: 70, maxChain: 16, tierTag: 'CHAD CROSS' },
    meme_gigachad: { shape: 'diamond', radius: 460, maxChain: 20, tierTag: 'GIGA 20×' },
    meme_stonks: { shape: 'cross', halfW: 480, halfH: 80, maxChain: 20, tierTag: 'STONKS 20×' },
};

/** Resolve the chain-link search shape profile for a memeId (or color fallback). */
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
        if (ov) return { ...base, ...ov };
        return base;
    }
    // Untyped / color-keyed coins still get distinct shapes by color!
    if (colorIdx === 1) return RARE_PROFILE;   // Blue = horizontal rect
    if (colorIdx === 2) return EPIC_PROFILE;   // Green = cross
    if (colorIdx === 3) return MYTHIC_PROFILE; // Gold = diamond
    return COMMON_PROFILE;                     // Red = circle
}

/**
 * Pure geometric search-shape test: returns true if `target` lies inside `source`'s
 * search shape (`circle`, `rect`, `cross`, or `diamond`) and shares the same `matchKey`.
 */
export function isCoinInLinkShape(source: LinkableCoin, target: LinkableCoin): boolean {
    if (source.id === target.id) return false;
    if (!source.matchKey || source.matchKey !== target.matchKey) return false;
    const dx = Math.abs(target.x - source.x);
    const dy = Math.abs(target.y - source.y);
    const p = source.profile;

    switch (p.shape) {
        case 'circle':
            return dx * dx + dy * dy <= p.radius * p.radius;
        case 'rect':
            return dx <= p.halfW && dy <= p.halfH;
        case 'cross':
            return (dx <= p.halfW && dy <= p.halfH) || (dx <= p.halfH && dy <= p.halfW);
        case 'diamond':
            return dx + dy <= p.radius;
        default:
            return dx * dx + dy * dy <= p.radius * p.radius;
    }
}

/**
 * Post-hit chain search starting from `anchorId` (the struck coin, after the fired coin is eaten).
 * Collects ALL reachable matching coins across every valid search-shape connection ("取所有可被消消乐的可能行 一起消灭").
 */
export function findLinkChain(coins: ReadonlyArray<LinkableCoin>, anchorId: number): ChainStep[] {
    const byId = new Map<number, LinkableCoin>();
    for (const c of coins) byId.set(c.id, c);
    const anchor = byId.get(anchorId);
    if (!anchor) return [];

    const maxChain = Math.max(1, anchor.profile.maxChain);
    const visited = new Set<number>([anchorId]);
    const queue: LinkableCoin[] = [anchor];
    const steps: ChainStep[] = [];

    while (queue.length > 0 && steps.length < maxChain) {
        const current = queue.shift()!;
        const matches: { coin: LinkableCoin; dist: number }[] = [];
        for (const cand of coins) {
            if (visited.has(cand.id)) continue;
            // Symmetric check: either `current`'s shape reaches `cand` or `cand`'s shape reaches `current`
            if (!isCoinInLinkShape(current, cand) && !isCoinInLinkShape(cand, current)) continue;
            matches.push({ coin: cand, dist: Math.hypot(cand.x - current.x, cand.y - current.y) });
        }
        matches.sort((a, b) => a.dist - b.dist);

        for (const m of matches) {
            if (steps.length >= maxChain) break;
            if (visited.has(m.coin.id)) continue;
            visited.add(m.coin.id);
            steps.push({
                fromId: current.id,
                toId: m.coin.id,
                fromX: current.x,
                fromY: current.y,
                toX: m.coin.x,
                toY: m.coin.y,
                stepIndex: steps.length + 1,
            });
            queue.push(m.coin);
        }
    }

    return steps;
}
