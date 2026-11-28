import { _decorator, Component, Node, Tween, UITransform, screen, view } from 'cc';

const { ccclass, property } = _decorator;

/**
 * Responsive main-menu layout for CoinDuel2D.
 *
 * Why this exists: the menu uses `cc.Widget` for the background + update label,
 * but the logo and the mode buttons are plain nodes with absolute positions
 * tuned for 1280x720. On wide / short browser windows that either overlaps the
 * logo or pushes buttons off-screen.
 *
 * This component re-flows those nodes in `onLoad` and on every canvas resize,
 * so the layout is correct on the first frame (no visible shift) and stays
 * correct on itch.io iframes, 16:10 laptops and phone landscape.
 *
 * Scene setup (attach to Canvas, then drag nodes into the slots):
 *   Canvas
 *   ├── Background   (Widget: stretch all)
 *   ├── Logo         -> logo
 *   ├── ButtonLevels -> buttons[0]
 *   ├── ButtonLadder -> buttons[1]
 *   ├── ButtonPVP    -> buttons[2] (hidden)
 *   ├── UpdateMessage(Widget: bottom)
 *   └── MainMenuLayout (this component)
 *
 * Reference resolution is 1280x720; all values below are design pixels.
 */
@ccclass('MainMenuLayout')
export class MainMenuLayout extends Component {
    @property(Node)
    public logo: Node | null = null;

    @property([Node])
    public buttons: Node[] = [];

    /** Vertical distance between two buttons. */
    @property
    public buttonGap: number = 118;

    /** Distance from the logo baseline down to the first button. */
    @property
    public logoGap: number = 96;

    /** Nudges the whole stack up/down to balance the bottom update label. */
    @property
    public stackOffsetY: number = -30;

    /** Minimum uniform scale applied to buttons on short screens. */
    @property
    public minScale: number = 0.78;

    /** Space kept free at the bottom for the update/progress label. */
    @property
    public bottomReserve: number = 110;

    /** Called after every re-layout (MainScene re-parks dependent UI here). */
    public onApplied: (() => void) | null = null;

    onLoad(): void {
        this.apply();
    }

    onEnable(): void {
        // `window-resize` fires for browser window + itch iframe resizes; the
        // resolution policy can also flip (ScreenFit), which changes the canvas size.
        screen.on('window-resize', this._applySoon, this);
        view.on('design-resolution-changed', this._applySoon, this);
        this.apply();
    }

    onDisable(): void {
        screen.off('window-resize', this._applySoon, this);
        view.off('design-resolution-changed', this._applySoon, this);
        this.unschedule(this.apply);
    }

    /** Next frame, after Canvas/Widget have picked up the new size. */
    private _applySoon(): void {
        this.unschedule(this.apply);
        this.scheduleOnce(this.apply, 0);
    }

    /**
     * The menu nodes live directly under the Canvas, but this component sits on
     * the 100x100 "Scene" node. Measuring that node made the layout think the
     * screen was 100px tall, so the gap collapsed and Level/Ladder overlapped.
     */
    private _layoutSize(): { width: number; height: number } {
        const container = this.buttons?.find((b) => !!b?.parent)?.parent ?? this.logo?.parent ?? null;
        const t = container?.getComponent(UITransform);
        if (t && t.width > 200 && t.height > 200) return { width: t.width, height: t.height };
        return view.getVisibleSize();
    }

    /** Re-layout now. Safe to call any time (editor, rotate, iframe resize). */
    public apply(): void {
        // Only visible buttons participate, otherwise a hidden PVP button would
        // leave a hole in the stack.
        const active = (this.buttons ?? []).filter((b) => !!b && b.activeInHierarchy);
        if (active.length === 0 && !this.logo) return;

        const { width, height } = this._layoutSize();
        const halfH = height / 2;
        /** Never let content touch the screen edge. */
        const MARGIN = 16;

        // Shrink as the viewport gets shorter than the 720 design height.
        const fit = this._clamp(height / 720, this.minScale, 1);

        let gap = this.buttonGap * fit;
        const firstOffset = this.logoGap * fit;
        const count = active.length;

        const logoHeight = this.logo?.getComponent(UITransform)?.height ?? 176;
        // Distance from the stack's top edge up to the logo's own top edge.
        const logoReach = (logoHeight * 0.5 + 24) * fit + logoHeight * 0.5;

        // Adding a 4th/5th mode would otherwise push the wordmark off the top of
        // the screen. Tighten the gap just enough to keep the logo fully visible
        // and the last button above the bottom edge; the 3-button menu is
        // unaffected because its gap never hits either limit.
        if (count > 1) {
            const maxTopY = halfH - MARGIN - logoReach;
            const gapByTop = (2 * (maxTopY - this.stackOffsetY) - firstOffset) / (count - 1);
            const gapByBottom =
                (2 * (halfH - Math.max(MARGIN, this.bottomReserve) + this.stackOffsetY) - firstOffset) / (count - 1);
            gap = Math.min(gap, gapByTop, gapByBottom);
            gap = Math.max(gap, 24);
        }

        const stackHeight = firstOffset + gap * Math.max(0, count - 1);
        const topY = stackHeight / 2 + this.stackOffsetY;

        for (let i = 0; i < count; i++) {
            const node = active[i];
            Tween.stopAllByTarget(node);
            node.setPosition(0, topY - firstOffset - gap * i, 0);
            node.setScale(fit, fit, 1);
        }

        if (this.logo) {
            this.logo.setPosition(0, topY + (logoHeight * 0.5 + 24) * fit, 0);

            // Never let the wordmark overflow horizontally in narrow windows.
            const logoWidth = this.logo.getComponent(UITransform)?.width ?? 640;
            const widthFit = this._clamp((width * 0.88) / Math.max(1, logoWidth), this.minScale, 1);
            const s = Math.min(widthFit, fit);
            this.logo.setScale(s, s, 1);
        }
        this.onApplied?.();
    }

    private _clamp(value: number, min: number, max: number): number {
        if (!Number.isFinite(value)) return max;
        return Math.min(max, Math.max(min, value));
    }
}
