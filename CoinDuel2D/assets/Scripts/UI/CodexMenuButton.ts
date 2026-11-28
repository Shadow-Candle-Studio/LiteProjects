/**
 * Runtime-built "圖鑑 / Codex" entry button for the main menu.
 *
 * Design decisions, and why
 * -------------------------
 * 1. Drawn with Graphics, never a cloned Sprite. A cloned menu button copies the
 *    template's components but NOT its decoded `spriteFrame`, so the copy
 *    rendered as an invisible click target. Graphics always paints.
 * 2. Self-positioning. The button does not depend on MainMenuLayout's internal
 *    `buttons` array being mutated from outside; it parks itself directly under
 *    the last visible menu button. That removes the overlap that happened when
 *    the layout and the button disagreed about who owned the slot.
 * 3. Same hand-drawn language as the rest of the codex: parchment fill, ink
 *    outline, chunky bevel, handwriting font.
 */
import {
    _decorator, Button, Color, Component, Graphics, Label, Node, UITransform,
    Vec3, view,
} from 'cc';
import { I18n } from '../I18n';
import { MemeCollectionManager } from '../Meme/MemeCollectionManager';
import { UITweens } from './UITweens';

const { ccclass, property } = _decorator;

/**
 * Handwriting font stack. Cocos passes `fontFamily` straight to CSS on web, so
 * the browser resolves the first face the OS actually has. No font file needed.
 */
const HAND_FONT = '"Chalkboard SE", "Comic Sans MS", "Segoe Print", "Bradley Hand", cursive';

const BTN_W = 240;
const BTN_H = 68;
const BTN_GAP = 18;

const PAPER = new Color(243, 237, 226, 255);
const INK = new Color(42, 47, 61, 255);
const BEVEL = new Color(38, 43, 56, 255);
const BADGE_RED = new Color(217, 86, 79, 255);

@ccclass('CodexMenuButton')
export class CodexMenuButton extends Component {
    /** Called on click. Wired by MainScene. */
    public onClick: (() => void) | null = null;

    /** Vertical gap between the last menu button and this one. */
    @property({ tooltip: '與上一個按鈕的間距' })
    public gap: number = BTN_GAP;

    private _node: Node | null = null;

    /**
     * Build (or reuse) the button and place it under the existing menu stack.
     * Safe to call repeatedly. Returns the button node.
     */
    public setup(): Node | null {
        if (this._node?.isValid) return this._node;

        // Parent to the Canvas: MainScene lives on a "Scene" child of Canvas, so
        // this.node.parent is the Canvas — the node UI must live under.
        const container = this.node.parent ?? this.node;

        let node = container.getChildByName('ButtonCodex');
        if (!node) {
            node = new Node('ButtonCodex');
            node.layer = container.layer;
            container.addChild(node);
        }

        node.getComponent(UITransform) ?? node.addComponent(UITransform);
        node.getComponent(UITransform)!.setContentSize(BTN_W, BTN_H);

        this._paint(node);
        this.refreshLabel();

        const btn = node.getComponent(Button) ?? node.addComponent(Button);
        btn.transition = Button.Transition.SCALE;
        btn.zoomScale = 0.93;
        btn.node.off(Button.EventType.CLICK, this._fire, this);
        btn.node.on(Button.EventType.CLICK, this._fire, this);

        this._node = node;
        this.reposition();
        this._unsubscribe?.();
        this._unsubscribe = MemeCollectionManager.subscribe(() => this.refreshNewBadge());
        this.refreshNewBadge();
        return node;
    }

    private _unsubscribe: (() => void) | null = null;
    private _shownUnseen = -1;

    /** Red "N NEW" pill on the corner; pops when the count goes up. */
    public refreshNewBadge(): void {
        const node = this._node;
        if (!node?.isValid) return;
        const count = MemeCollectionManager.unseenCount;
        let badge = node.getChildByName('NewBadge');
        if (count <= 0) {
            if (badge) badge.active = false;
            this._shownUnseen = 0;
            return;
        }
        if (!badge) {
            badge = new Node('NewBadge');
            badge.layer = node.layer;
            node.addChild(badge);
            badge.addComponent(UITransform).setContentSize(64, 28);
            const textNode = new Node('Text');
            textNode.layer = node.layer;
            badge.addChild(textNode);
            textNode.addComponent(UITransform).setContentSize(64, 28);
            const text = textNode.addComponent(Label);
            text.useSystemFont = true;
            text.fontSize = 16;
            text.lineHeight = 20;
            text.isBold = true;
            text.color = PAPER;
            text.horizontalAlign = Label.HorizontalAlign.CENTER;
            text.verticalAlign = Label.VerticalAlign.CENTER;
        }
        const g = badge.getComponent(Graphics) ?? badge.addComponent(Graphics);
        g.clear();
        g.fillColor = BADGE_RED;
        g.roundRect(-32, -14, 64, 28, 14);
        g.fill();
        g.strokeColor = INK;
        g.lineWidth = 2;
        g.roundRect(-32, -14, 64, 28, 14);
        g.stroke();
        const label = badge.getComponentInChildren(Label);
        if (label) label.string = count > 9 ? '9+ NEW' : `${count} NEW`;
        badge.setPosition(BTN_W / 2 - 18, BTN_H / 2 - 4, 0);
        badge.angle = -8;
        badge.active = true;
        if (count > this._shownUnseen) UITweens.popIn(badge, 0.2);
        this._shownUnseen = count;
    }

    /**
     * Park the button directly beneath the lowest visible menu button.
     *
     * Reading the siblings' live positions (rather than asking the layout to
     * reflow) means this works no matter how MainMenuLayout arranged them, and
     * cannot end up stacked on top of another entry.
     */
    public reposition(): void {
        const node = this._node;
        if (!node?.isValid) return;
        const parent = node.parent;
        if (!parent) return;

        let lowestY = Number.POSITIVE_INFINITY;
        let reference: Node | null = null;

        for (const sib of parent.children) {
            if (sib === node || !sib.active) continue;
            if (!/^Button/.test(sib.name)) continue;
            const t = sib.getComponent(UITransform);
            if (!t) continue;
            // Bottom edge of that button, in parent space.
            const bottom = sib.position.y - t.height * sib.scale.y * 0.5;
            if (bottom < lowestY) {
                lowestY = bottom;
                reference = sib;
            }
        }

        if (reference && Number.isFinite(lowestY)) {
            node.setPosition(reference.position.x, lowestY - this.gap - BTN_H / 2, 0);
        } else {
            // No menu buttons at all: centre it.
            node.setPosition(0, -BTN_H, 0);
        }
    }

    /** Re-read the translated label (call again after I18n finishes loading). */
    public refreshLabel(): void {
        const node = this._node ?? this.node.getChildByName('ButtonCodex');
        const label = node?.getComponentInChildren(Label);
        if (label) label.string = I18n.t('main_codex');
    }

    /** Parchment face, ink outline, dark bevel underneath. */
    private _paint(node: Node): void {
        const g = node.getComponent(Graphics) ?? node.addComponent(Graphics);
        g.clear();

        // Bevel: a dark slab offset down gives the button physical thickness.
        g.fillColor = BEVEL;
        g.roundRect(-BTN_W / 2, -BTN_H / 2 - 5, BTN_W, BTN_H, 12);
        g.fill();

        // Face.
        g.fillColor = PAPER;
        g.roundRect(-BTN_W / 2, -BTN_H / 2, BTN_W, BTN_H, 12);
        g.fill();

        // Outline.
        g.strokeColor = INK;
        g.lineWidth = 3;
        g.roundRect(-BTN_W / 2, -BTN_H / 2, BTN_W, BTN_H, 12);
        g.stroke();

        // Label.
        let labelNode = node.getChildByName('Label');
        if (!labelNode) {
            labelNode = new Node('Label');
            labelNode.layer = node.layer;
            node.addChild(labelNode);
        }
        labelNode.getComponent(UITransform) ?? labelNode.addComponent(UITransform);
        labelNode.getComponent(UITransform)!.setContentSize(BTN_W, BTN_H);
        labelNode.setPosition(0, 0, 0);
        const label = labelNode.getComponent(Label) ?? labelNode.addComponent(Label);
        label.useSystemFont = true;
        label.fontFamily = HAND_FONT;
        label.fontSize = 28;
        label.lineHeight = 32;
        label.color = INK;
        label.horizontalAlign = Label.HorizontalAlign.CENTER;
        label.verticalAlign = Label.VerticalAlign.CENTER;
    }

    private _fire = (): void => {
        if (this._node?.isValid) UITweens.squashStretch(this._node);
        this.onClick?.();
    };

    onDestroy(): void {
        this._node?.off(Button.EventType.CLICK, this._fire, this);
        this._unsubscribe?.();
        this._unsubscribe = null;
    }
}
