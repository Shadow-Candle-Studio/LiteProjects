import { _decorator, Color, Component, Graphics, Label, Node, tween, Tween, UIOpacity, UITransform, Vec3 } from 'cc';
import { I18n } from './I18n';

const { ccclass } = _decorator;

interface ActiveHintCard {
    node: Node;
    /** Board container the card is laid out against (coinGroup); clamping uses its local space. */
    board: Node;
    /** Render host the card is attached to (World canvas root, above stones / mud / coins). */
    host: Node;
    cx: number;
    cy: number;
    width: number;
    height: number;
    desiredX: number;
    desiredY: number;
    primaryText: string | null;
    showRewind: boolean;
}

/** Board-space (coinGroup-local) rectangle of the visible failure card. */
export interface FailCardRect {
    x: number;
    y: number;
    width: number;
    height: number;
    /** Table half-extents the card is clamped inside. */
    halfW: number;
    halfH: number;
}

/**
 * Displays Stage Mode failure causes and tap-to-rewind guidance inside table bounds.
 *
 * Render order: blockers (stones), mud and world FX are spawned on the World canvas root
 * *after* CoinGroup, so any node inside CoinGroup is drawn before them. The card is therefore
 * hosted on the World root itself and kept as its last sibling, while still being laid out in
 * coinGroup space so it follows the original board camera / zoom.
 */
@ccclass('FailureAnalysisManager')
export class FailureAnalysisManager extends Component {
    private static readonly MAX_CARD_W = 396;
    private static readonly MIN_CARD_W = 200;
    private static readonly PAD_X = 18;
    private static readonly PAD_Y = 10;
    private static readonly LINE_GAP = 4;
    private static readonly PRIMARY_H = 50;
    private static readonly PROMPT_H = 24;
    private static readonly SOLO_PROMPT_H = 34;

    /** Active failure hint nodes currently rendered on the table. */
    private _hints: Node[] = [];
    private _activeCard: ActiveHintCard | null = null;
    private _halfW = 640;
    private _halfH = 360;

    /** Immediately remove any active failure hint (e.g. on rewind or round reset). */
    public clear(): void {
        const hints = this._hints;
        this._hints = [];
        this._activeCard = null;
        for (const node of hints) {
            if (!node || !node.isValid) continue;
            Tween.stopAllByTarget(node);
            const opacity = node.getComponent(UIOpacity);
            if (opacity) Tween.stopAllByTarget(opacity);
            node.destroy();
        }
    }

    public explain(
        parent: Node | null,
        x: number,
        y: number,
        hitCount: number,
        _foul?: Node | null,
        _shot?: Node | null,
    ): void {
        if (!parent) return;
        let line = I18n.t('fail_missed');
        if (hitCount >= 2) {
            line = I18n.t('fail_two_coins');
        } else if (hitCount === 0) {
            line = I18n.t('fail_no_contact');
        }
        this._spawn(parent, x, y + 48, line, false);
    }

    public explainFall(parent: Node | null, x: number, y: number): void {
        if (!parent) return;
        this._spawn(parent, x, y + 48, I18n.t('fail_fell'), false);
    }

    /**
     * Keep the failure card visible and attach the "Tap to rewind and try again."
     * prompt while waiting for manual tap-to-rewind.
     */
    public attachRewindPrompt(parent: Node | null): void {
        if (this._activeCard && this._activeCard.node.isValid) {
            const card = this._activeCard;
            card.showRewind = true;
            const opacity = card.node.getComponent(UIOpacity);
            if (opacity) {
                Tween.stopAllByTarget(opacity);
                opacity.opacity = 255;
            }
            this._layoutCard(card);
            return;
        }
        if (!parent) return;
        this._spawn(parent, 0, 0, null, true);
    }

    /** Board-space rectangle of the tap-to-rewind card, or null when no rewind prompt is shown. */
    public getRewindCardRect(): FailCardRect | null {
        const card = this._activeCard;
        if (!card || !card.showRewind || !card.node.isValid) return null;
        return {
            x: card.cx,
            y: card.cy,
            width: card.width,
            height: card.height,
            halfW: this._halfW,
            halfH: this._halfH,
        };
    }

    /** Keep the card drawn last: world FX or props added after it would otherwise cover it. */
    protected lateUpdate(): void {
        const node = this._activeCard?.node;
        const host = node?.isValid ? node.parent : null;
        if (!node || !host) return;
        const siblings = host.children;
        if (siblings.length > 0 && siblings[siblings.length - 1] !== node) {
            node.setSiblingIndex(siblings.length - 1);
        }
    }

    /** Table half-extents in coinGroup space; hints and backgrounds are clamped inside them. */
    public setBounds(halfWidth: number, halfHeight: number): void {
        this._halfW = Number.isFinite(halfWidth) && halfWidth > 0 ? halfWidth : 640;
        this._halfH = Number.isFinite(halfHeight) && halfHeight > 0 ? halfHeight : 360;
        if (this._activeCard && this._activeCard.node.isValid) {
            this._layoutCard(this._activeCard);
        }
    }

    private _spawn(
        parent: Node,
        desiredX: number,
        desiredY: number,
        primaryText: string | null,
        showRewind: boolean,
    ): void {
        this.clear();

        // `parent` is the board (coinGroup); render on its parent (World root) when available.
        const host = parent.parent && parent.parent.isValid ? parent.parent : parent;
        const node = new Node('FailHint');
        node.layer = parent.layer;
        host.addChild(node);
        node.setSiblingIndex(host.children.length - 1);
        this._hints.push(node);

        node.addComponent(UITransform);
        node.addComponent(Graphics);
        const opacity = node.addComponent(UIOpacity);
        opacity.opacity = 255;

        const card: ActiveHintCard = {
            node,
            board: parent,
            host,
            cx: desiredX,
            cy: desiredY,
            width: 0,
            height: 0,
            desiredX,
            desiredY,
            primaryText,
            showRewind,
        };
        this._activeCard = card;
        this._layoutCard(card);

        node.setScale(0.4, 0.4, 1);
        tween(node).to(0.12, { scale: new Vec3(1.05, 1.05, 1) }).to(0.08, { scale: new Vec3(1, 1, 1) }).start();
        if (!showRewind) {
            this._scheduleFadeOut(node, opacity);
        }
    }

    private _scheduleFadeOut(node: Node, opacity: UIOpacity): void {
        Tween.stopAllByTarget(opacity);
        tween(opacity).delay(0.8).to(0.4, { opacity: 0 }).call(() => {
            const index = this._hints.indexOf(node);
            if (index >= 0) this._hints.splice(index, 1);
            if (this._activeCard?.node === node) this._activeCard = null;
            if (node.isValid) node.destroy();
        }).start();
    }

    private _layoutCard(card: ActiveHintCard): void {
        const { node, primaryText, showRewind } = card;
        const hasPrimary = typeof primaryText === 'string' && primaryText.length > 0;
        const cardW = Math.min(
            FailureAnalysisManager.MAX_CARD_W,
            Math.max(FailureAnalysisManager.MIN_CARD_W, this._halfW * 2 - 20),
        );
        const textW = Math.max(120, cardW - FailureAnalysisManager.PAD_X * 2);

        let cardH: number;
        if (hasPrimary && showRewind) {
            cardH = FailureAnalysisManager.PAD_Y * 2
                + FailureAnalysisManager.PRIMARY_H
                + FailureAnalysisManager.LINE_GAP
                + FailureAnalysisManager.PROMPT_H;
        } else if (hasPrimary) {
            cardH = FailureAnalysisManager.PAD_Y * 2 + FailureAnalysisManager.PRIMARY_H;
        } else {
            cardH = FailureAnalysisManager.PAD_Y * 2 + FailureAnalysisManager.SOLO_PROMPT_H;
        }

        const maxX = Math.max(0, this._halfW - cardW / 2 - 8);
        const maxY = Math.max(0, this._halfH - cardH / 2 - 8);
        const cx = Math.max(-maxX, Math.min(maxX, card.desiredX));
        const cy = Math.max(-maxY, Math.min(maxY, card.desiredY));
        card.cx = cx;
        card.cy = cy;
        card.width = cardW;
        card.height = cardH;
        this._placeOnHost(card, cx, cy);

        const cardUi = node.getComponent(UITransform) ?? node.addComponent(UITransform);
        cardUi.setAnchorPoint?.(0.5, 0.5);
        cardUi.setContentSize(cardW, cardH);

        const gfx = node.getComponent(Graphics);
        if (gfx) {
            gfx.clear();
            gfx.fillColor = new Color(16, 22, 32, 218);
            this._traceCardRect(gfx, cardW, cardH, 12);
            gfx.fill();
            gfx.strokeColor = new Color(255, 224, 120, 190);
            gfx.lineWidth = 2;
            this._traceCardRect(gfx, cardW, cardH, 12);
            gfx.stroke();
        }

        if (hasPrimary) {
            const primaryY = showRewind
                ? (FailureAnalysisManager.LINE_GAP + FailureAnalysisManager.PROMPT_H) * 0.5
                : 0;
            this._syncLabel(
                node,
                'PrimaryLabel',
                primaryText!,
                textW,
                FailureAnalysisManager.PRIMARY_H,
                primaryY,
                {
                    fontSize: 20,
                    lineHeight: 25,
                    bold: true,
                    color: new Color(255, 236, 128, 255),
                    outlineWidth: 2,
                },
            );
        }

        if (showRewind) {
            const promptH = hasPrimary ? FailureAnalysisManager.PROMPT_H : FailureAnalysisManager.SOLO_PROMPT_H;
            const promptY = hasPrimary
                ? -(FailureAnalysisManager.LINE_GAP + FailureAnalysisManager.PRIMARY_H) * 0.5
                : 0;
            this._syncLabel(
                node,
                'RewindLabel',
                I18n.t('fail_tap_rewind'),
                textW,
                promptH,
                promptY,
                {
                    fontSize: 15,
                    lineHeight: 20,
                    bold: false,
                    color: new Color(210, 238, 255, 245),
                    outlineWidth: 1.5,
                },
            );
        }
    }

    /** Convert a board-local point to the host's local space (identity when hosted on the board). */
    private _placeOnHost(card: ActiveHintCard, x: number, y: number): void {
        const { node, board, host } = card;
        if (host === board || !board.isValid) {
            node.setPosition(x, y, 0);
            return;
        }
        const s = board.scale;
        const p = board.position;
        node.setPosition(p.x + x * s.x, p.y + y * s.y, 0);
    }

    private _syncLabel(
        parent: Node,
        name: string,
        text: string,
        width: number,
        height: number,
        y: number,
        style: {
            fontSize: number;
            lineHeight: number;
            bold: boolean;
            color: Color;
            outlineWidth: number;
        },
    ): void {
        let child = parent.getChildByName(name);
        if (!child || !child.isValid) {
            child = new Node(name);
            child.layer = parent.layer;
            parent.addChild(child);
        }
        child.setPosition(0, y, 0);
        const ui = child.getComponent(UITransform) ?? child.addComponent(UITransform);
        ui.setAnchorPoint?.(0.5, 0.5);
        ui.setContentSize(width, height);

        const label = child.getComponent(Label) ?? child.addComponent(Label);
        label.string = text;
        label.fontSize = style.fontSize;
        label.lineHeight = style.lineHeight;
        label.useSystemFont = true;
        label.fontFamily = 'Arial';
        label.isBold = style.bold;
        label.horizontalAlign = Label.HorizontalAlign?.CENTER ?? 1;
        label.verticalAlign = Label.VerticalAlign?.CENTER ?? 1;
        label.overflow = Label.Overflow?.SHRINK ?? Label.Overflow.RESIZE_HEIGHT;
        label.enableWrapText = true;
        label.color = style.color;
        label.enableOutline = true;
        label.outlineColor = new Color(0, 0, 0, 230);
        label.outlineWidth = style.outlineWidth;
        label.updateRenderData?.(true);
    }

    private _traceCardRect(gfx: Graphics, width: number, height: number, radius: number): void {
        if (typeof gfx.roundRect === 'function') {
            gfx.roundRect(-width / 2, -height / 2, width, height, radius);
        } else {
            gfx.rect(-width / 2, -height / 2, width, height);
        }
    }
}
