/**
 * "Bank vs. Push On" risk card, shown on a Ladder streak milestone (5/10/15…).
 *
 * Built at runtime (no prefab), laid out inside the 1280x720 safe box. Two big
 * choice cards; the decision is the player's, so there is no auto-timeout.
 * Every tween/schedule is cancelled in hide(), and the callback can fire once.
 */
import {
    _decorator, BlockInputEvents, Button, Color, Component, director, Graphics, Label, Node,
    Tween, tween, UITransform, Vec3, Widget,
} from 'cc';
import { I18n } from '../I18n';
import { MemeRarity } from '../Meme/MemeCoinData';
import { UITweens } from './UITweens';
import { JuiceKit, TapFeedback } from './JuiceKit';

const { ccclass } = _decorator;

export type StreakChoice = 'bank' | 'push';

export interface IStreakOffer {
    streak: number;
    minRarity: MemeRarity;
    nextMilestone: number;
    nextRarity: MemeRarity;
}

const RARITY_COLOR: Record<MemeRarity, Color> = {
    Common: new Color(150, 158, 176, 255),
    Rare: new Color(90, 170, 255, 255),
    Epic: new Color(190, 120, 255, 255),
    Mythic: new Color(255, 176, 60, 255),
};
const INK = new Color(24, 26, 36, 255);
const BANK_FILL = new Color(70, 190, 120, 255);
const PUSH_FILL = new Color(240, 96, 64, 255);
const CARD_W = 250;
const CARD_H = 230;

@ccclass('StreakRiskCard')
export class StreakRiskCard extends Component {
    private _dim: Graphics | null = null;
    private _title: Label | null = null;
    private _bank: Node | null = null;
    private _push: Node | null = null;
    private _bankBody: Label | null = null;
    private _pushBody: Label | null = null;
    private _onChoose: ((c: StreakChoice) => void) | null = null;
    private _shownAt = 0;

    /** Find or create the card under the scene's UICanvas. */
    public static ensure(fallbackHost: Node): StreakRiskCard | null {
        const scene = director.getScene();
        const existing = scene?.getComponentInChildren(StreakRiskCard);
        if (existing?.isValid) return existing;
        const host = scene?.getChildByName('UICanvas') ?? fallbackHost;
        if (!host?.isValid) return null;
        const node = new Node('StreakRiskCard');
        node.layer = host.layer;
        host.addChild(node);
        return node.addComponent(StreakRiskCard);
    }

    /** Hide every instance in the scene without firing callbacks (new round / scene leave). */
    public static hideAll(): void {
        for (const c of director.getScene()?.getComponentsInChildren(StreakRiskCard) ?? []) c.hide();
    }

    onLoad(): void {
        this._build();
        this.node.active = false;
    }

    onDestroy(): void {
        this._stopAll();
    }

    public offer(o: IStreakOffer, onChoose: (c: StreakChoice) => void): void {
        this._stopAll();
        this._onChoose = onChoose;
        this._shownAt = Date.now();
        this.node.active = true;
        const parent = this.node.parent;
        if (parent) this.node.setSiblingIndex(parent.children.length - 1);

        UITweens.fadeBackdrop(this._dim, 0, 0);
        UITweens.fadeBackdrop(this._dim, 190, 0.15);

        if (this._title) {
            this._title.string = I18n.t('streak_milestone_title', { n: o.streak });
            UITweens.popIn(this._title.node, 0.22);
        }
        if (this._bankBody) {
            this._bankBody.string = I18n.t('streak_bank_body', { rarity: I18n.t('rarity_' + o.minRarity) });
        }
        if (this._pushBody) {
            this._pushBody.string = I18n.t('streak_push_body', {
                n: o.nextMilestone, rarity: I18n.t('rarity_' + o.nextRarity),
            });
        }
        this._paintCard(this._bank, BANK_FILL, RARITY_COLOR[o.minRarity]);
        this._paintCard(this._push, PUSH_FILL, RARITY_COLOR[o.nextRarity]);

        // Staggered slide-up so the eye reads left (safe) then right (risk).
        const slide = (n: Node | null, delay: number) => {
            if (!n?.isValid) return;
            const home = n.position.clone();
            n.setPosition(home.x, home.y - 140, 0);
            n.setScale(0.9, 0.9, 1);
            tween(n).delay(delay)
                .to(0.24, { position: home, scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
                .start();
        };
        slide(this._bank, 0.06);
        slide(this._push, 0.14);
        UITweens.sfx('clink', 1.1);
        this.scheduleOnce(() => UITweens.sfx('tick', 1.3), 0.14);
        // Heartbeat on the risky option: two fast pulses every ~1s.
        this.schedule(this._heartbeat, 1.0, Number.MAX_SAFE_INTEGER, 0.6);
    }

    public hide(): void {
        this._stopAll();
        this._onChoose = null;
        UITweens.fadeBackdrop(this._dim, 0, 0);
        if (this.node?.isValid) this.node.active = false;
    }

    private _heartbeat = (): void => {
        const n = this._push;
        if (!n?.isValid) return;
        Tween.stopAllByTarget(n);
        n.setScale(1, 1, 1);
        tween(n)
            .to(0.07, { scale: new Vec3(1.04, 1.04, 1) }).to(0.08, { scale: new Vec3(1, 1, 1) })
            .to(0.07, { scale: new Vec3(1.03, 1.03, 1) }).to(0.1, { scale: new Vec3(1, 1, 1) })
            .start();
    };

    private _choose(c: StreakChoice): void {
        // Ignore taps in the first 250ms: a double-tap from the reward popup must not pick for the player.
        if (Date.now() - this._shownAt < 250) return;
        const cb = this._onChoose;
        if (!cb) return;
        this._onChoose = null;
        UITweens.sfx(c === 'bank' ? 'clink' : 'thud', c === 'bank' ? 1.5 : 0.9);
        const picked = c === 'bank' ? this._bank : this._push;
        JuiceKit.squash(picked, new Vec3(1, 1, 1));
        // Let the squash read (~160ms), then hand off.
        this.scheduleOnce(() => {
            this.hide();
            cb(c);
        }, 0.17);
    }

    private _stopAll(): void {
        this.unscheduleAllCallbacks();
        for (const n of [this._bank, this._push, this._title?.node]) {
            if (n?.isValid) {
                Tween.stopAllByTarget(n);
                n.setScale(1, 1, 1);
            }
        }
        this._layout();
    }

    // ------------------------------------------------------------ build
    private _build(): void {
        const t = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform);
        t.setContentSize(1280, 720);
        this.node.addComponent(BlockInputEvents);
        const w = this.node.addComponent(Widget);
        w.isAlignTop = w.isAlignBottom = w.isAlignLeft = w.isAlignRight = true;
        w.top = w.bottom = w.left = w.right = 0;

        const dim = this._child(this.node, 'Dim');
        dim.getComponent(UITransform)!.setContentSize(8000, 8000);
        this._dim = dim.addComponent(Graphics);

        this._title = this._label(this.node, 'Title', 44, new Color(255, 214, 90, 255), 760, 64);

        this._bank = this._makeChoice('Bank', I18n.t('streak_bank_title'), (l) => (this._bankBody = l), 'bank');
        this._push = this._makeChoice('Push', I18n.t('streak_push_title'), (l) => (this._pushBody = l), 'push');
        this._layout();
    }

    private _layout(): void {
        this._title?.node.setPosition(0, 200, 0);
        this._bank?.setPosition(-150, -10, 0);
        this._push?.setPosition(150, -10, 0);
    }

    private _makeChoice(name: string, title: string, bindBody: (l: Label) => void, choice: StreakChoice): Node {
        const card = this._child(this.node, name);
        card.getComponent(UITransform)!.setContentSize(CARD_W, CARD_H);
        card.addComponent(Graphics);
        const head = this._label(card, 'Head', 30, Color.WHITE, CARD_W - 24, 44);
        head.string = title;
        head.node.setPosition(0, CARD_H / 2 - 44, 0);
        const body = this._label(card, 'Body', 19, new Color(250, 250, 255, 255), CARD_W - 32, 120);
        body.enableWrapText = true;
        body.overflow = Label.Overflow.SHRINK;
        body.node.setPosition(0, -18, 0);
        bindBody(body);

        const btn = card.addComponent(Button);
        btn.transition = Button.Transition.NONE;
        card.addComponent(TapFeedback);
        card.on(Button.EventType.CLICK, () => this._choose(choice), this);
        return card;
    }

    /** Fill + crisp 4px rarity border (the reward tier is the border colour). */
    private _paintCard(card: Node | null, fill: Color, border: Color): void {
        const g = card?.getComponent(Graphics);
        if (!g) return;
        g.clear();
        g.fillColor = new Color(0, 0, 0, 90);
        g.roundRect(-CARD_W / 2 + 4, -CARD_H / 2 - 8, CARD_W, CARD_H, 20);
        g.fill();
        g.fillColor = fill;
        g.roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, 20);
        g.fill();
        g.strokeColor = border;
        g.lineWidth = 6;
        g.roundRect(-CARD_W / 2 + 3, -CARD_H / 2 + 3, CARD_W - 6, CARD_H - 6, 18);
        g.stroke();
        g.strokeColor = INK;
        g.lineWidth = 2;
        g.roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, 20);
        g.stroke();
    }

    private _child(parent: Node, name: string): Node {
        const n = new Node(name);
        n.layer = parent.layer;
        parent.addChild(n);
        n.addComponent(UITransform);
        return n;
    }

    private _label(parent: Node, name: string, size: number, color: Color, w: number, h: number): Label {
        const n = this._child(parent, name);
        n.getComponent(UITransform)!.setContentSize(w, h);
        const l = n.addComponent(Label);
        l.useSystemFont = true;
        l.isBold = true;
        l.fontSize = size;
        l.lineHeight = Math.round(size * 1.25);
        l.horizontalAlign = Label.HorizontalAlign.CENTER;
        l.verticalAlign = Label.VerticalAlign.CENTER;
        l.overflow = Label.Overflow.SHRINK;
        l.color = color;
        l.enableOutline = true;
        l.outlineColor = INK;
        l.outlineWidth = 3;
        return l;
    }
}
