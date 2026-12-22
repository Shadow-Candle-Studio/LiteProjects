import { macro, ResolutionPolicy, screen, sys, view } from 'cc';
import { AndroidBack } from './AndroidBack';
import { JuiceKit } from './JuiceKit';

const DESIGN_W = 1280;
const DESIGN_H = 720;

/**
 * Keeps the whole 1280x720 design box on screen for every aspect ratio.
 *
 * The project ships with "fit width" only, so any viewport wider than 16:9
 * (most phones in landscape) shrank the visible height below 720 and clipped
 * panels laid out for 720. Here the policy flips per aspect:
 *   wider than 16:9  -> FIXED_HEIGHT (720 tall, extra width on the sides)
 *   narrower         -> FIXED_WIDTH  (1280 wide, extra height top/bottom)
 * so visible height is always >= 720 and visible width always >= 1280.
 *
 * On phones/tablets the game is also locked to landscape: Cocos rotates the
 * canvas when the browser is portrait, instead of rendering the landscape UI
 * at ~30% size with unreadable text and tiny tap targets.
 *
 * Idempotent; every scene calls install() in onLoad because the preview and
 * deep links can start on any scene.
 */
export class ScreenFit {
    private static _installed = false;
    private static _policy = -1;

    public static install(): void {
        if (sys.isMobile && sys.isBrowser) {
            view.setOrientation(macro.ORIENTATION_LANDSCAPE);
        }
        // Every scene calls install() first, so it is also the one place for app-wide setup.
        AndroidBack.install();
        JuiceKit.quietConsole();
        ScreenFit.apply();
        if (ScreenFit._installed) return;
        ScreenFit._installed = true;
        screen.on('window-resize', ScreenFit.apply);
        screen.on('orientation-change', ScreenFit.apply);
    }

    /** Re-pick the resolution policy for the current window aspect. */
    public static apply(): void {
        // windowSize already reports the rotated size when the landscape lock rotates the frame.
        const size = screen.windowSize;
        if (!size || size.width <= 0 || size.height <= 0) return;
        const aspect = size.width / size.height;
        const policy = aspect >= DESIGN_W / DESIGN_H
            ? ResolutionPolicy.FIXED_HEIGHT
            : ResolutionPolicy.FIXED_WIDTH;
        if (policy === ScreenFit._policy) return;
        ScreenFit._policy = policy;
        view.setDesignResolutionSize(DESIGN_W, DESIGN_H, policy);
    }
}
