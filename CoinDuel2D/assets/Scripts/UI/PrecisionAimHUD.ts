import { Color, Component, director, Graphics, Label, Node, UITransform, Widget, _decorator } from 'cc';
import { HudSafeArea } from './HudSafeArea';
import { Haptics } from './Haptics';
import { UITweens } from './UITweens';

const { ccclass } = _decorator;

const PREF_KEY = 'coinduel_calc_aim';

export interface LockedAimRequest {
    /** Current aim angle in degrees (0 = East, 90 = North). */
    angleDeg: number;
    /** Current pull distance in px (0..400 = 0..100%). */
    pullDist: number;
    /** Called whenever the user nudges angle or power so the aim line & telemetry redraw live. */
    onChange: (angleDeg: number, pullDist: number) => void;
    /** Called when the user taps FIRE. */
    onFire: (angleDeg: number, pullDist: number) => void;
    /** Called when the user cancels. */
    onCancel: () => void;
}

/**
 * Clean, flat matte-slate precision geometry control bar.
 *
 * - Bottom-right `CALC` toggle lets players switch between instant drag-release
 *   and precision Lock & Nudge mode (`-5° / -0.5° / +0.5° / +5°`, `-5% / +5%`, `FIRE`).
 * - Mounts dynamically onto the UI Canvas (no scene edits needed).
 */
@ccclass('PrecisionAimHUD')
export class PrecisionAimHUD extends Component {
    private static _instance: PrecisionAimHUD | null = null;
    private static _enabled: boolean = false;
    private static _loadedPref: boolean = false;

    private _toggleNode: Node | null = null;
    private _toggleBg: Graphics | null = null;
    private _toggleLbl: Label | null = null;

    private _barNode: Node | null = null;
    private _angleReadout: Label | null = null;
    private _powerReadout: Label | null = null;
    private _activeReq: LockedAimRequest | null = null;

    public static get instance(): PrecisionAimHUD | null {
        return PrecisionAimHUD._instance?.isValid ? PrecisionAimHUD._instance : null;
    }

    public static get isPrecisionMode(): boolean {
        if (!PrecisionAimHUD._loadedPref) {
            PrecisionAimHUD._loadedPref = true;
            try {
                if (typeof localStorage !== 'undefined') {
                    PrecisionAimHUD._enabled = localStorage.getItem(PREF_KEY) === '1';
                }
            } catch { /* ignore */ }
        }
        return PrecisionAimHUD._enabled;
    }

    public static setPrecisionMode(on: boolean): void {
        PrecisionAimHUD._loadedPref = true;
        PrecisionAimHUD._enabled = on;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(PREF_KEY, on ? '1' : '0');
            }
        } catch { /* ignore */ }
        PrecisionAimHUD.instance?._refreshToggle();
        if (!on) PrecisionAimHUD.instance?.dismiss(true);
    }

    /** Ensure a PrecisionAimHUD is mounted on the active UI Canvas. */
    public static ensure(hostNode: Node): PrecisionAimHUD | null {
        if (PrecisionAimHUD._instance?.isValid) return PrecisionAimHUD._instance;
        const scene = director.getScene() ?? hostNode.scene;
        const uiCanvas = scene?.getChildByName('UICanvas') ?? scene?.getChildByName('Canvas') ?? null;
        if (!uiCanvas) return null;
        const existing = uiCanvas.getComponent(PrecisionAimHUD);
        if (existing) {
            PrecisionAimHUD._instance = existing;
            return existing;
        }
        const comp = uiCanvas.addComponent(PrecisionAimHUD);
        PrecisionAimHUD._instance = comp;
        return comp;
    }

    protected onLoad(): void {
        PrecisionAimHUD._instance = this;
        this._buildToggle();
        this._buildNudgeBar();
    }

    protected onDestroy(): void {
        if (PrecisionAimHUD._instance === this) PrecisionAimHUD._instance = null;
        if (this._toggleNode?.isValid) this._toggleNode.destroy();
        if (this._barNode?.isValid) this._barNode.destroy();
        this._toggleNode = null;
        this._barNode = null;
        this._activeReq = null;
    }

    /** True while a shot is locked waiting for nudge / FIRE. */
    public get isLocked(): boolean {
        return this._activeReq !== null;
    }

    /** Open the precision nudge bar for a locked shot. */
    public openLock(req: LockedAimRequest): void {
        if (this._activeReq) this.dismiss(true);
        this._activeReq = req;
        if (this._barNode?.isValid) {
            this._barNode.active = true;
            this._barNode.setSiblingIndex(this.node.children.length - 1);
            this._refreshReadouts();
        }
        Haptics.tap();
    }

    /** Close the precision nudge bar (optionally invoking onCancel). */
    public dismiss(invokeCancel: boolean = false): void {
        const req = this._activeReq;
        this._activeReq = null;
        if (this._barNode?.isValid) this._barNode.active = false;
        if (invokeCancel && req) req.onCancel();
    }

    private _buildToggle(): void {
        const btn = new Node('PrecisionAimToggle');
        btn.layer = this.node.layer;
        this.node.addChild(btn);
        const w = 104;
        const h = 42;
        btn.addComponent(UITransform).setContentSize(w, h);
        const widget = btn.addComponent(Widget);
        widget.isAlignBottom = true;
        widget.isAbsoluteBottom = true;
        widget.bottom = 18 + HudSafeArea.insets().bottom;
        widget.isAlignRight = true;
        widget.isAbsoluteRight = true;
        widget.right = 18 + HudSafeArea.insets().right;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        this._toggleBg = btn.addComponent(Graphics);
        this._toggleLbl = this._makeLabel(btn, 0, 0, w - 10, 17, Color.WHITE);
        btn.on(Node.EventType.TOUCH_END, () => {
            PrecisionAimHUD.setPrecisionMode(!PrecisionAimHUD.isPrecisionMode);
            Haptics.tap();
            UITweens.punch(btn, 1.08, 0.1);
        }, this);
        this._toggleNode = btn;
        this._refreshToggle();
    }

    private _refreshToggle(): void {
        const g = this._toggleBg;
        const lbl = this._toggleLbl;
        if (!g?.isValid || !lbl?.isValid) return;
        const on = PrecisionAimHUD.isPrecisionMode;
        const w = 104;
        const h = 42;
        g.clear();
        g.fillColor = on ? new Color(214, 158, 36, 250) : new Color(22, 32, 48, 232);
        g.roundRect(-w / 2, -h / 2, w, h, 11);
        g.fill();
        g.strokeColor = on ? new Color(255, 240, 180, 240) : new Color(12, 16, 24, 240);
        g.lineWidth = 2.5;
        g.roundRect(-w / 2, -h / 2, w, h, 11);
        g.stroke();
        lbl.string = on ? 'CALC ON' : 'CALC';
        lbl.color = on ? new Color(22, 18, 10, 255) : new Color(225, 232, 245, 235);
    }

    private _buildNudgeBar(): void {
        const bar = new Node('PrecisionNudgeBar');
        bar.layer = this.node.layer;
        this.node.addChild(bar);
        const w = 590;
        const h = 64;
        bar.addComponent(UITransform).setContentSize(w, h);
        const widget = bar.addComponent(Widget);
        widget.isAlignBottom = true;
        widget.isAbsoluteBottom = true;
        widget.bottom = 14 + HudSafeArea.insets().bottom;
        widget.isAlignHorizontalCenter = true;
        widget.horizontalCenter = 0;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        const bg = bar.addComponent(Graphics);
        bg.fillColor = new Color(18, 26, 40, 244);
        bg.roundRect(-w / 2, -h / 2, w, h, 14);
        bg.fill();
        bg.strokeColor = new Color(235, 198, 105, 180);
        bg.lineWidth = 2.5;
        bg.roundRect(-w / 2, -h / 2, w, h, 14);
        bg.stroke();

        // Left group: Angle nudges (-5°, -0.5°, readout, +0.5°, +5°)
        this._makeBtn(bar, -258, 0, 50, 44, '-5°', new Color(40, 56, 82, 255), () => this._nudgeAngle(-5));
        this._makeBtn(bar, -202, 0, 52, 44, '-0.5°', new Color(48, 68, 98, 255), () => this._nudgeAngle(-0.5));
        this._angleReadout = this._makeLabel(bar, -138, 0, 68, 19, new Color(255, 232, 148, 255));
        this._makeBtn(bar, -74, 0, 52, 44, '+0.5°', new Color(48, 68, 98, 255), () => this._nudgeAngle(0.5));
        this._makeBtn(bar, -18, 0, 50, 44, '+5°', new Color(40, 56, 82, 255), () => this._nudgeAngle(5));

        // Middle group: Power nudges (-5%, readout, +5%)
        this._makeBtn(bar, 44, 0, 48, 44, '-5%', new Color(40, 56, 82, 255), () => this._nudgePower(-20));
        this._powerReadout = this._makeLabel(bar, 98, 0, 54, 19, new Color(138, 230, 255, 255));
        this._makeBtn(bar, 152, 0, 48, 44, '+5%', new Color(40, 56, 82, 255), () => this._nudgePower(20));

        // Right group: FIRE & Cancel
        this._makeBtn(bar, 218, 0, 72, 46, 'FIRE', new Color(224, 148, 26, 255), () => this._fire(), new Color(20, 16, 8, 255));
        this._makeBtn(bar, 272, 0, 38, 44, '✕', new Color(148, 44, 48, 255), () => this.dismiss(true));

        bar.active = false;
        this._barNode = bar;
    }

    private _nudgeAngle(deltaDeg: number): void {
        const req = this._activeReq;
        if (!req) return;
        req.angleDeg = ((req.angleDeg + deltaDeg) % 360 + 360) % 360;
        req.angleDeg = Math.round(req.angleDeg * 10) / 10;
        this._refreshReadouts();
        req.onChange(req.angleDeg, req.pullDist);
        Haptics.tap();
    }

    private _nudgePower(deltaPx: number): void {
        const req = this._activeReq;
        if (!req) return;
        req.pullDist = Math.max(20, Math.min(400, Math.round(req.pullDist + deltaPx)));
        this._refreshReadouts();
        req.onChange(req.angleDeg, req.pullDist);
        Haptics.tap();
    }

    private _fire(): void {
        const req = this._activeReq;
        if (!req) return;
        this._activeReq = null;
        if (this._barNode?.isValid) this._barNode.active = false;
        req.onFire(req.angleDeg, req.pullDist);
    }

    private _refreshReadouts(): void {
        const req = this._activeReq;
        if (!req) return;
        if (this._angleReadout?.isValid) {
            this._angleReadout.string = `${req.angleDeg.toFixed(1)}°`;
        }
        if (this._powerReadout?.isValid) {
            const pct = Math.min(100, Math.max(1, Math.round((req.pullDist / 400) * 100)));
            this._powerReadout.string = `${pct}%`;
        }
    }

    private _makeBtn(
        parent: Node,
        x: number,
        y: number,
        w: number,
        h: number,
        text: string,
        fill: Color,
        onTap: () => void,
        textColor: Color = Color.WHITE,
    ): Node {
        const n = new Node(`Btn_${text}`);
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(x, y, 0);
        n.addComponent(UITransform).setContentSize(w, h);
        const g = n.addComponent(Graphics);
        g.fillColor = fill;
        g.roundRect(-w / 2, -h / 2, w, h, 9);
        g.fill();
        g.strokeColor = new Color(10, 14, 20, 230);
        g.lineWidth = 2;
        g.roundRect(-w / 2, -h / 2, w, h, 9);
        g.stroke();
        this._makeLabel(n, 0, 0, w - 4, 17, textColor).string = text;
        n.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            onTap();
        }, this);
        return n;
    }

    private _makeLabel(parent: Node, x: number, y: number, w: number, size: number, color: Color): Label {
        const n = new Node('Lbl');
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(x, y, 0);
        n.addComponent(UITransform).setContentSize(w, size + 8);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 4;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.overflow = Label.Overflow.SHRINK;
        lbl.color = color;
        return lbl;
    }
}
