/**
 * Ladder streak milestones and the "Bank vs. Push On" offer — pure rules, no
 * `cc` import, so they can be unit-tested in Node.
 *
 * At 5 / 10 / 15 (then every 5) wins in a row the player chooses:
 *   BANK     cash the streak in for a guaranteed new meme of at least
 *            `minRarity`; streak and Ladder difficulty reset to the start.
 *   PUSH ON  keep climbing: the streak keeps boosting pull rarity and the
 *            next bank tier is better, but one loss wipes it out.
 *
 * Tiers climb so pushing on is always a real temptation, never a trap.
 */
import { MemeRarity } from './MemeCoinData';

export const STREAK_MILESTONES: readonly number[] = [5, 10, 15];
/** After the last listed milestone, offer again every N wins. */
const MILESTONE_EVERY = 5;

const RARITY_RANK: Record<MemeRarity, number> = { Common: 0, Rare: 1, Epic: 2, Mythic: 3 };

export function rarityRank(r: MemeRarity): number {
    return RARITY_RANK[r] ?? 0;
}

export function isStreakMilestone(streak: number): boolean {
    if (streak <= 0) return false;
    if (STREAK_MILESTONES.indexOf(streak) >= 0) return true;
    const last = STREAK_MILESTONES[STREAK_MILESTONES.length - 1];
    return streak > last && (streak - last) % MILESTONE_EVERY === 0;
}

/** Smallest milestone strictly above `streak`. */
export function nextMilestone(streak: number): number {
    for (const m of STREAK_MILESTONES) if (m > streak) return m;
    const last = STREAK_MILESTONES[STREAK_MILESTONES.length - 1];
    return last + Math.ceil((streak - last + 1) / MILESTONE_EVERY) * MILESTONE_EVERY;
}

export interface IBankReward {
    /** Lowest rarity the banked meme may be. */
    minRarity: MemeRarity;
    /** Shards granted instead when no eligible meme is left to unlock. */
    tokens: number;
}

export function bankRewardFor(streak: number): IBankReward {
    const minRarity: MemeRarity = streak >= 15 ? 'Mythic' : streak >= 10 ? 'Epic' : 'Rare';
    return { minRarity, tokens: 20 * Math.max(1, Math.floor(streak / 5)) };
}
