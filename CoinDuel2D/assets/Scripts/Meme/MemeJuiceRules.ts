/**
 * Pure "juice" rules — no `cc` import, so they can be unit-tested in Node.
 *
 * Perfect-score definition
 * ------------------------
 * There is no "perfect" flag anywhere in GameLogic, so the codebase needs one
 * written down. A run is PERFECT when all of the following hold:
 *
 *   finalShotHits <= 1  the winning shot touched at most one coin, i.e. it did
 *                       not clip a second coin on the way in
 *   combo >= 2          the combo multiplier reached its top tier
 *                       (GameLogic._COMBO_MULTIPLIERS caps at x2 on the third
 *                       consecutive success)
 *   score > 0           something was actually played
 *
 * All three inputs are publicly readable (score, coinHitCount, comboCount), so
 * this is skill expression rather than a dice roll and needs no new game state.
 */

/** Combo tier at which the multiplier stops growing. */
export const TOP_COMBO_TIER = 2;

export interface IPerfectScoreContext {
    /** Coins touched by the final (winning) shot. */
    finalShotHits: number;
    /** Combo count at the end of the run. */
    combo: number;
    score: number;
    duration: number;
}

export function isPerfectScore(ctx: IPerfectScoreContext): boolean {
    return ctx.finalShotHits <= 1 && ctx.combo >= TOP_COMBO_TIER && ctx.score > 0;
}

/** Short label for the win banner. */
export function perfectGrade(ctx: IPerfectScoreContext): 'perfect' | 'clean' | 'normal' {
    if (isPerfectScore(ctx)) return 'perfect';
    if (ctx.combo >= TOP_COMBO_TIER) return 'clean';
    return 'normal';
}
