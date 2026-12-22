/**
 * Rarity ranking — shared by the collection/gacha system.
 *
 * (The former Ladder streak milestone / "Bank vs. Push On" rules lived here and
 * were removed together with the old Ladder mode.)
 */
import { MemeRarity } from './MemeCoinData';

const RARITY_RANK: Record<MemeRarity, number> = { Common: 0, Rare: 1, Epic: 2, Mythic: 3 };

export function rarityRank(r: MemeRarity): number {
    return RARITY_RANK[r] ?? 0;
}
