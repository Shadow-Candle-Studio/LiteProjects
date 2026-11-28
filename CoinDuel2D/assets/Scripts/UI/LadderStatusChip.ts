/**
 * Small pill beside the main-menu Ladder button:
 *   "🔥 3 → 5  ·  🎁 4"   (current streak → next bank milestone · wins to pity)
 *
 * Makes the stakes visible *before* the run starts. Refreshes on every
 * collection save; the subscription is released in onDestroy.
 */
import { _decorator, Color, Component, Graphics, Label, Node, UITransform } from 'cc';
import { MemeCollectionManager } from '../Meme/MemeCollectionManager';
import { nextMilestone } from '../Meme/StreakLadderRules';
import { UITweens } from './UITweens';

const { ccclass } = _decorator;

const PILL_H = 34;

@ccclass('LadderStatusChip')
export class LadderStatusChip extends Component {
    private _pill: Node | null = null;
    private _label: Label | null = null;
    private _unsub: (() => void) | null = null;
    private _lastText = '';

    /** Attach to a menu button node; the pill sits to the right of it. */
    public static attach(button: Node | null): LadderStatusChip | null {
        if (!button?.isValid) return null;
        return button.getComponent(LadderStatusChip) ?? button.addComponent(LadderStatusChip);
    }

    onLoad(): void {
        const pill = new Node('LadderChip');
        pill.layer = this.node.layer;
        this.node.addChild(pill);
        pill.addComponent(UITransform).setContentSize(200, PILL_H);
        pill.addComponent(Graphics);
        const textNode = new Node('Text');
        textNode.layer = pill.layer;
        pill.addChild(textNode);
        textNode.addComponent(UITransform).setContentSize(200, PILL_H);
        const l = textNode.addComponent(Label);
        l.useSystemFont = true;
        l.isBold = true;
        l.fontSize = 17;
        l.lineHeight = 22;
        l.overflow = Label.Overflow.NONE;
        l.horizontalAlign = Label.HorizontalAlign.CENTER;
        l.verticalAlign = Label.VerticalAlign.CENTER;
        l.color = new Color(255, 244, 220, 255);
        this._pill = pill;
        this._label = l;
        pill.active = false;
    }

    start(): void {
        this._unsub = MemeCollectionManager.subscribe(() => this.refresh());
        void MemeCollectionManager.ensureLoaded().then(() => this.refresh());
        this.refresh();
    }

    onDestroy(): void {
        this._unsub?.();
        this._unsub = null;
    }

    public refresh(): void {
        if (!this._pill?.isValid || !this._label?.isValid) return;
        const streak = MemeCollectionManager.streak;
        const pity = MemeCollectionManager.pityStatus;
        const parts: string[] = [];
        parts.push(`🔥 ${streak} → ${nextMilestone(streak)}`);
        if (pity) parts.push(`🎁 ${pity.winsLeft}`);
        const text = parts.join('  ·  ');
        this._label.string = text;
        this._pill.active = true;

        // Size the pill to the text, then park it right of the button, vertically centred.
        this._label.updateRenderData(true);
        const tw = Math.max(90, this._label.node.getComponent(UITransform)!.width + 28);
        this._pill.getComponent(UITransform)!.setContentSize(tw, PILL_H);
        const bw = this.node.getComponent(UITransform)?.width ?? 300;
        this._pill.setPosition(bw / 2 + 14 + tw / 2, 0, 0);
        const g = this._pill.getComponent(Graphics)!;
        g.clear();
        g.fillColor = new Color(30, 24, 40, 220);
        g.roundRect(-tw / 2, -PILL_H / 2, tw, PILL_H, PILL_H / 2);
        g.fill();
        g.strokeColor = streak > 0 ? new Color(255, 160, 60, 255) : new Color(190, 120, 255, 255);
        g.lineWidth = 2;
        g.roundRect(-tw / 2, -PILL_H / 2, tw, PILL_H, PILL_H / 2);
        g.stroke();

        if (this._lastText && text !== this._lastText) UITweens.punch(this._pill, 1.12);
        this._lastText = text;
    }
}
