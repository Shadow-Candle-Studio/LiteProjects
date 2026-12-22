/**
 * Mobile haptic feedback (phone vibration) with multi-platform support:
 *  - WeChat MiniGame (`wx.vibrateShort` / `wx.vibrateLong`)
 *  - ByteDance / Douyin MiniGame (`tt.vibrateShort` / `tt.vibrateLong`)
 *  - Standard mobile web (`navigator.vibrate`)
 *
 * Safe no-op on desktop browsers or devices without vibration support; never throws.
 * Rate-limited so rapid multi-contacts do not turn into a continuous buzz.
 */

type MiniGameApi = {
    vibrateShort?: (opts?: { type?: 'light' | 'medium' | 'heavy' }) => void;
    vibrateLong?: (opts?: Record<string, unknown>) => void;
};

/** Cocos native (Android/iOS app) bridge: `jsb.Device.vibrate(seconds)`. */
type JsbApi = { Device?: { vibrate?: (seconds: number) => void } };

const STORAGE_KEY = 'coinduel_haptics_enabled';
/** Minimum gap between low-priority vibrations so rapid bounces feel crisp. */
const MIN_GAP_MS = 45;

export class Haptics {
    private static _enabled: boolean | null = null;
    private static _lastAt = 0;

    public static get enabled(): boolean {
        if (Haptics._enabled === null) {
            Haptics._enabled = true;
            try {
                const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
                if (raw === '0' || raw === 'false') Haptics._enabled = false;
            } catch { /* private mode / native */ }
        }
        return Haptics._enabled;
    }

    public static set enabled(v: boolean) {
        Haptics._enabled = !!v;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(STORAGE_KEY, Haptics._enabled ? '1' : '0');
            }
        } catch { /* ignore */ }
    }

    /** Crisp micro-tick: power band crossed, pass button, low-time countdown. */
    public static tap(): void {
        Haptics._fire(10, 'light', false);
    }

    /** Coin flick release: scales slightly with launch power (0..1). */
    public static launch(power01 = 0.5): void {
        const k = clamp01(power01);
        const ms = Math.round(12 + k * 14);
        Haptics._fire(ms, k >= 0.7 ? 'medium' : 'light', false);
    }

    /** Wall / blocker bounce: scales with impact speed (0..1). */
    public static wall(speed01 = 0.4): void {
        const k = clamp01(speed01);
        if (k < 0.08) return;
        const ms = Math.round(10 + k * 14);
        Haptics._fire(ms, k >= 0.65 ? 'medium' : 'light', false);
    }

    /** Coin-to-coin collision: scales from firm tap to heavy thump (0..1). */
    public static hit(strength01 = 0.5): void {
        const k = clamp01(strength01);
        const ms = Math.round(20 + k * 28);
        Haptics._fire(ms, k >= 0.55 ? 'heavy' : 'medium', true);
    }

    /** Clean score / combo hit: snappy double-tap that grows with multiplier. */
    public static combo(mult = 1): void {
        const boost = Math.min(20, Math.max(0, mult - 1) * 6);
        Haptics._fire([18, 28, 24 + boost], mult >= 3 ? 'heavy' : 'medium', true);
    }

    /** Foul, miss, coin fall, or time up: heavier warning double-buzz. */
    public static foul(): void {
        Haptics._fire([36, 40, 56], 'heavy', true);
    }

    /** Bomb explosion: strong rumble. */
    public static explode(): void {
        Haptics._fire([65, 30, 95], 'long', true);
    }

    /** Victory / last-coin celebration. */
    public static win(): void {
        Haptics._fire([22, 32, 26, 32, 54], 'heavy', true);
    }

    /** Last-coin K.O. finisher: triple-stage anime impact rumble. */
    public static finisher(): void {
        Haptics._fire([45, 28, 65, 28, 115], 'long', true);
    }

    private static _fire(pattern: number | number[], strength: 'light' | 'medium' | 'heavy' | 'long', force: boolean): void {
        if (!Haptics.enabled) return;
        const now = Date.now();
        if (!force && now - Haptics._lastAt < MIN_GAP_MS) return;
        Haptics._lastAt = now;

        // Cocos web, native and mini-game runtimes all expose `window` (= GameGlobal in WeChat / Douyin).
        const g = (typeof window !== 'undefined' ? window : {}) as unknown as { wx?: MiniGameApi; tt?: MiniGameApi; jsb?: JsbApi };

        // Native Android app (Google Play build): navigator.vibrate does not exist there.
        // Needs <uses-permission android:name="android.permission.VIBRATE"/> (see docs/ANDROID_RELEASE.md).
        const nativeVibrate = g.jsb?.Device?.vibrate;
        if (typeof nativeVibrate === 'function') {
            try {
                const onMs = Array.isArray(pattern)
                    ? pattern.reduce((sum, v, i) => (i % 2 === 0 ? sum + v : sum), 0)
                    : pattern;
                nativeVibrate(Math.max(0.01, onMs / 1000));
            } catch { /* ignore */ }
            return;
        }
        const mini = g.wx ?? g.tt;
        if (mini) {
            try {
                if (strength === 'long' && typeof mini.vibrateLong === 'function') {
                    mini.vibrateLong({});
                    return;
                }
                if (typeof mini.vibrateShort === 'function') {
                    mini.vibrateShort({ type: strength === 'long' ? 'heavy' : strength });
                    return;
                }
            } catch { /* fall through */ }
        }

        try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate(pattern);
            }
        } catch { /* ignore */ }
    }
}

function clamp01(v: number): number {
    if (!Number.isFinite(v)) return 0;
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
