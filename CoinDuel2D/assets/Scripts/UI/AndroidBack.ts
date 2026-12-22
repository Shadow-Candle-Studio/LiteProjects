import { EventKeyboard, game, input, Input, KeyCode, sys } from 'cc';

/**
 * Android hardware/gesture Back button.
 *
 * Google Play's core quality guidelines expect Back to do something sensible on
 * every screen instead of nothing (or killing the app mid-run). Each scene
 * registers one handler; the handler returns true when it consumed the press.
 * When nothing consumes it (main menu), a second press within 2 s quits.
 *
 * ESC is mapped too, so the behaviour can be tested in the desktop browser preview.
 */
export class AndroidBack {
    private static _installed = false;
    private static _handler: (() => boolean) | null = null;
    private static _lastUnhandledAt = 0;
    /** Shown on the first unhandled press ("press again to exit"). */
    public static onExitHint: (() => void) | null = null;

    public static install(): void {
        if (AndroidBack._installed) return;
        AndroidBack._installed = true;
        input.on(Input.EventType.KEY_UP, AndroidBack._onKey);
    }

    /** Replace the current screen's handler (scenes call this in onLoad; null on destroy). */
    public static setHandler(fn: (() => boolean) | null): void {
        AndroidBack._handler = fn;
    }

    /** Clear only if `fn` is still the active handler (a newer scene may already own it). */
    public static clearHandler(fn: (() => boolean) | null): void {
        if (AndroidBack._handler === fn) AndroidBack._handler = null;
    }

    private static _onKey(e: EventKeyboard): void {
        if (e.keyCode !== KeyCode.MOBILE_BACK && e.keyCode !== KeyCode.ESCAPE) return;
        let consumed = false;
        try {
            consumed = !!AndroidBack._handler?.();
        } catch (err) {
            console.warn('[AndroidBack] handler failed', err);
        }
        if (consumed) return;

        const now = Date.now();
        if (now - AndroidBack._lastUnhandledAt < 2000) {
            // Only native apps can quit; a web page must stay open.
            if (sys.isNative) game.end();
            return;
        }
        AndroidBack._lastUnhandledAt = now;
        AndroidBack.onExitHint?.();
    }
}
