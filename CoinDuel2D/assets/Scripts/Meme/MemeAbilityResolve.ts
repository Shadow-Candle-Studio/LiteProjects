/**
 * Maps codex `ability` entries to BehaviorRegistry ids (no `cc` import — testable).
 */
import { IMemeAbility, IMemeCoinData } from './MemeCoinData';

const FLASH = 'FlashStepBehavior';
const FREEZE = 'FreezeBehavior';

/** Registry id for this meme's table ability, or null (striker / unknown). */
export function behaviorIdForMeme(meme: IMemeCoinData | null): string | null {
    if (!meme?.ability) return null;
    return behaviorIdForAbility(meme.ability);
}

export function behaviorIdForAbility(ability: IMemeAbility): string | null {
    switch (ability.type) {
        case 'freeze':
            return FREEZE;
        case 'flash':
            return FLASH;
        case 'custom': {
            const id = ability.params?.behaviorId;
            return typeof id === 'string' && id.length > 0 ? id : null;
        }
        case 'striker':
        default:
            return null;
    }
}

/** True when this meme must never appear in the Ladder gacha pool (punisher bombs, etc.). */
export function isGachaExcluded(m: IMemeCoinData): boolean {
    return m.ability?.type === 'custom' && m.ability.params?.behaviorId === 'BombBehavior';
}

/** Freeze duration in seconds from codex params (default 1.2s). */
export function freezeSeconds(ability: IMemeAbility): number {
    const ms = ability.params?.freezeMs;
    if (typeof ms === 'number' && ms > 0) return ms / 1000;
    return 1.2;
}

/** Flash dodge distance in world units. */
export function flashDodgeDistance(ability: IMemeAbility): number {
    const d = ability.params?.teleportDistance;
    if (typeof d === 'number' && d > 0) return d;
    return 80;
}