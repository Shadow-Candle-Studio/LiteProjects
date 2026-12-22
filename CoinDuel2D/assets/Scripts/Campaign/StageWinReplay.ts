/** One clean shot from a winning stage clear (lightweight JSON, ~40 bytes/shot). */
export interface WinReplayShot {
    /** Index into the stage's initial spawned coin array. */
    coinIndex: number;
    vx: number;
    vy: number;
}

const KEY_PREFIX = 'coinduel_win_replay_v1_';

/**
 * Persists the exact clean winning shot sequence for each cleared Campaign stage
 * so tapping "▶" on LevelsScene replays the real winning clear in-engine.
 */
export class StageWinReplay {
    private static _buffer: WinReplayShot[] = [];

    /** Start a fresh shot buffer at the beginning of a stage attempt. */
    public static beginAttempt(): void {
        StageWinReplay._buffer = [];
    }

    /** Append a launched shot (coin index in initial spawn order + exact launch velocity). */
    public static pushShot(coinIndex: number, vx: number, vy: number): void {
        if (coinIndex < 0 || !Number.isFinite(vx) || !Number.isFinite(vy)) return;
        StageWinReplay._buffer.push({
            coinIndex,
            vx: Math.round(vx * 100) / 100,
            vy: Math.round(vy * 100) / 100,
        });
    }

    /** Remove the last shot when the player rewinds a miss/foul so only clean winning shots remain. */
    public static popRewoundShot(): void {
        if (StageWinReplay._buffer.length > 0) StageWinReplay._buffer.pop();
    }

    /** Save the current winning shot list for `stageId` to localStorage. */
    public static save(stageId: number, coinCount?: number): void {
        if (stageId < 1 || StageWinReplay._buffer.length === 0) return;
        try {
            if (typeof localStorage !== 'undefined') {
                const payload = {
                    coinCount: typeof coinCount === 'number' ? coinCount : 0,
                    shots: StageWinReplay._buffer,
                };
                localStorage.setItem(KEY_PREFIX + stageId, JSON.stringify(payload));
            }
        } catch { /* ignore storage quota / private mode */ }
    }

    /** Load the saved winning shot list for `stageId`, or null if none recorded / layout changed. */
    public static load(stageId: number, expectedCoinCount?: number): WinReplayShot[] | null {
        if (stageId < 1) return null;
        try {
            if (typeof localStorage === 'undefined') return null;
            const raw = localStorage.getItem(KEY_PREFIX + stageId);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            let list: unknown[] | null = null;
            if (Array.isArray(parsed)) {
                list = parsed;
            } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.shots)) {
                if (typeof expectedCoinCount === 'number' && expectedCoinCount > 0
                    && typeof parsed.coinCount === 'number' && parsed.coinCount > 0
                    && parsed.coinCount !== expectedCoinCount) {
                    return null;
                }
                list = parsed.shots;
            }
            if (!list || list.length === 0) return null;
            const clean: WinReplayShot[] = [];
            for (const s of list as Array<{ coinIndex?: unknown; vx?: unknown; vy?: unknown }>) {
                if (s && typeof s.coinIndex === 'number' && typeof s.vx === 'number' && typeof s.vy === 'number') {
                    if (typeof expectedCoinCount === 'number' && expectedCoinCount > 0
                        && (s.coinIndex < 0 || s.coinIndex >= expectedCoinCount)) {
                        return null;
                    }
                    clean.push({ coinIndex: s.coinIndex, vx: s.vx, vy: s.vy });
                }
            }
            return clean.length > 0 ? clean : null;
        } catch {
            return null;
        }
    }
}
