import { Node, SafeArea, sys, view, Widget } from 'cc';

/**
 * Keeps HUD chrome (Back, music, tutorial Skip, callouts) inside the device's
 * safe rect so it never sits under a notch or the home indicator, and tells the
 * camera fit how much extra band to reserve so table rails never slide under it.
 */
export class HudSafeArea {
    /**
     * Add cc.SafeArea to a full-screen HUD root. Only applied when the root is
     * stretched on all four sides: SafeArea rewrites the Widget margins, and on
     * any other layout that would move the HUD rather than inset it.
     */
    public static apply(root: Node | null): boolean {
        if (!root?.isValid || root.getComponent(SafeArea)) return !!root?.getComponent(SafeArea);
        const w = root.getComponent(Widget);
        const fullScreen = !!w && w.isAlignTop && w.isAlignBottom && w.isAlignLeft && w.isAlignRight;
        if (!fullScreen) {
            console.warn('[HudSafeArea] skipped: HUD root is not stretched on all 4 sides:', root.name);
            return false;
        }
        root.addComponent(SafeArea);
        return true;
    }

    /** Safe-area insets in design units (0 on desktop / devices without a notch). */
    public static insets(): { top: number; bottom: number; left: number; right: number } {
        try {
            const vis = view.getVisibleSize();
            const r = sys.getSafeAreaRect();
            if (!r || r.width <= 0 || r.height <= 0) return { top: 0, bottom: 0, left: 0, right: 0 };
            return {
                bottom: Math.max(0, r.y),
                top: Math.max(0, vis.height - (r.y + r.height)),
                left: Math.max(0, r.x),
                right: Math.max(0, vis.width - (r.x + r.width)),
            };
        } catch {
            return { top: 0, bottom: 0, left: 0, right: 0 };
        }
    }
}
