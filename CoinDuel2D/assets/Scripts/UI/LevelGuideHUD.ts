import { Color, Component, director, Graphics, Label, Node, UITransform, Widget, _decorator } from 'cc';
import { HudSafeArea } from './HudSafeArea';
import { Haptics } from './Haptics';
import { UITweens } from './UITweens';
import { SketchDraw, SKETCH_BLUE, SKETCH_GREEN, SKETCH_INK, SKETCH_YELLOW } from './SketchDraw';

const { ccclass } = _decorator;

/**
 * Reusable "?" Rules / Summary button + clean flat matte-slate How-to-Play popup
 * accessible anytime during Level Mode (both on the in-game HUD and on Level Select).
 */
@ccclass('LevelGuideHUD')
export class LevelGuideHUD extends Component {
    private static _instance: LevelGuideHUD | null = null;

    private _btn: Node | null = null;
    private _modal: Node | null = null;

    /** Mount the "?" button in the top-left of UICanvas (matches Ladder's "?" position). */
    public static ensure(host?: Node | null): LevelGuideHUD | null {
        const uiCanvas = host ?? director.getScene()?.getChildByName('UICanvas') ?? null;
        if (!uiCanvas?.isValid) return null;
        let comp = uiCanvas.getComponent(LevelGuideHUD);
        if (!comp) comp = uiCanvas.addComponent(LevelGuideHUD);
        LevelGuideHUD._instance = comp;
        if (comp._btn?.isValid) comp._btn.active = true;
        return comp;
    }

    /** Hide the "?" button (e.g. in Ladder Mode which has its own "?" demo button). */
    public static hide(): void {
        const inst = LevelGuideHUD._instance;
        if (!inst?.isValid) return;
        if (inst._btn?.isValid) inst._btn.active = false;
        if (inst._modal?.isValid) inst._modal.active = false;
    }

    /** If the guide popup is open, close it and return true (for Android Back). */
    public static closeIfOpen(): boolean {
        const inst = LevelGuideHUD._instance;
        if (inst?.isValid && inst._modal?.isValid && inst._modal.active) {
            inst._modal.active = false;
            return true;
        }
        return false;
    }

    protected onLoad(): void {
        LevelGuideHUD._instance = this;
        this._buildButton();
    }

    protected onDestroy(): void {
        if (LevelGuideHUD._instance === this) LevelGuideHUD._instance = null;
        if (this._btn?.isValid) this._btn.destroy();
        if (this._modal?.isValid) this._modal.destroy();
        this._btn = null;
        this._modal = null;
    }

    private _buildButton(): void {
        const btn = new Node('LevelGuide_Btn');
        btn.layer = this.node.layer;
        this.node.addChild(btn);
        const s = 48;
        btn.addComponent(UITransform).setContentSize(s, s);
        const widget = btn.addComponent(Widget);
        widget.isAlignBottom = true;
        widget.isAbsoluteBottom = true;
        widget.bottom = 18 + HudSafeArea.insets().bottom;
        widget.isAlignLeft = true;
        widget.isAbsoluteLeft = true;
        widget.left = 20 + HudSafeArea.insets().left;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        btn.angle = -3.4;
        const g = btn.addComponent(Graphics);
        SketchDraw.box(g, -s / 2, -s / 2, s, s, SKETCH_YELLOW, 121, {
            paperBase: false,
            scribbleDensity: 7,
            inkWidth: 2.4,
            wobble: 2.2,
        });

        this._makeLabel(btn, 0, 0, s, 26, SKETCH_INK).string = '?';
        btn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            Haptics.tap();
            UITweens.punch(btn, 1.1, 0.12);
            this._toggleModal();
        }, this);
        this._btn = btn;
    }

    private _toggleModal(): void {
        if (this._modal?.isValid) {
            this._modal.active = !this._modal.active;
            if (this._modal.active) {
                this._modal.setSiblingIndex(this.node.children.length - 1);
                const card = this._modal.getChildByName('Card');
                if (card) UITweens.punch(card, 1.04, 0.14);
            }
            return;
        }

        const modal = new Node('LevelGuide_Modal');
        modal.layer = this.node.layer;
        this.node.addChild(modal);
        const hostUt = this.node.getComponent(UITransform);
        modal.addComponent(UITransform).setContentSize(hostUt?.width || 1280, hostUt?.height || 720);
        const mw = modal.addComponent(Widget);
        mw.isAlignTop = mw.isAlignBottom = mw.isAlignLeft = mw.isAlignRight = true;
        mw.top = mw.bottom = mw.left = mw.right = 0;
        mw.updateAlignment();

        const dim = modal.addComponent(Graphics);
        dim.fillColor = new Color(6, 10, 16, 185);
        dim.rect(-1200, -1200, 2400, 2400);
        dim.fill();
        modal.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            modal.active = false;
        }, this);

        const w = 560;
        const h = 396;
        const card = new Node('Card');
        card.layer = modal.layer;
        modal.addChild(card);
        card.addComponent(UITransform).setContentSize(w, h);
        card.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
        }, this);

        card.angle = -1.2;
        const cg = card.addComponent(Graphics);
        SketchDraw.box(cg, -w / 2, -h / 2, w, h, SKETCH_BLUE, 122, {
            paperBase: true,
            scribbleDensity: 15,
            inkWidth: 3.0,
            wobble: 3.2,
        });

        this._makeLabel(card, 0, h / 2 - 34, w - 40, 26, SKETCH_INK).string =
            'HOW TO PLAY · LEVEL MODE';

        const rules = this._makeLabel(card, 0, 8, w - 56, 17, SKETCH_INK);
        rules.horizontalAlign = Label.HorizontalAlign.LEFT;
        rules.enableWrapText = true;
        rules.overflow = Label.Overflow.NONE;
        rules.lineHeight = 28;
        rules.node.getComponent(UITransform)?.setContentSize(w - 56, 240);
        rules.string =
            '1. 1-COIN RELAY: Pull back & release to hit ONLY 1 coin.\n' +
            '    The coin you hit becomes your next shooter!\n' +
            '2. NO 2-COIN FOULS: Green ring = clean hit.\n' +
            '    Red hitbox ring = 2+ coins (FOUL!).\n' +
            '3. BANK SHOTS (×2 / ×3): Bounce off a rail first for bonus score.\n' +
            '4. CHAIN STRIKE: Each meme has a shape zone (circle/row/cross) — hit 1 coin to pop all matching coins inside together!\n' +
            '5. TAP TO REWIND: Miss or foul? Tap anywhere to rewind.';

        const okBtn = new Node('GotItBtn');
        okBtn.layer = card.layer;
        card.addChild(okBtn);
        okBtn.setPosition(0, -h / 2 + 38, 0);
        okBtn.addComponent(UITransform).setContentSize(170, 46);
        okBtn.angle = 2.0;
        const bg = okBtn.addComponent(Graphics);
        SketchDraw.box(bg, -85, -23, 170, 46, SKETCH_GREEN, 123, {
            paperBase: false,
            scribbleDensity: 7,
            inkWidth: 2.6,
            wobble: 2.2,
        });
        this._makeLabel(okBtn, 0, 0, 150, 20, SKETCH_INK).string = 'GOT IT!';
        okBtn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            Haptics.tap();
            modal.active = false;
        }, this);

        this._modal = modal;
        UITweens.punch(card, 1.04, 0.14);
    }

    private _makeLabel(parent: Node, x: number, y: number, w: number, size: number, color: Color): Label {
        const n = new Node('Lbl');
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(x, y, 0);
        n.addComponent(UITransform).setContentSize(w, size + 10);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Comic Sans MS, Chalkboard SE, Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 6;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(255, 252, 240, 210);
        lbl.outlineWidth = 2;
        return lbl;
    }
}
