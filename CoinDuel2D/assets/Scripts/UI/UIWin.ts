import { _decorator, BlockInputEvents, Button, Color, Component, Graphics, Label, Node, tween, Tween, UIOpacity, UITransform, Vec3 } from 'cc';
import { I18n } from '../I18n';
import { UITweens } from './UITweens';
import { SketchDraw, SKETCH_BLUE, SKETCH_INK, SKETCH_YELLOW } from './SketchDraw';
const { ccclass, property } = _decorator;

const PERFECT_GOLD = new Color(255, 214, 90, 255);
const PERFECT_INK = new Color(92, 40, 8, 255);
const STAR_OFF = new Color(96, 100, 116, 255);
const STREAK_ORANGE = new Color(255, 160, 60, 255);
const PITY_FILL = new Color(190, 120, 255, 255);
const SOFT_TEXT = new Color(230, 232, 240, 255);
const OUTLINE = new Color(20, 22, 30, 230);

/** Match summary stats shown when tapping the Summary button after clearing a level. */
export interface IWinSummary {
    shots: number;
    bankShots: number;
    rewinds: number;
    maxCombo: number;
    durationSec: number;
    accuracyPct: number;
    grade: 'S' | 'A' | 'B';
}

/** Progress shown under the win board. Everything is optional; absent = hidden. */
export interface IWinPayoff {
    /** Campaign stars earned this clear (1..3). */
    stars?: number;
    /** Optional detailed round summary for Level Mode. */
    summary?: IWinSummary | null;
    /** Ladder streak before and after this win. */
    streakFrom?: number;
    streakTo?: number;
    /** Best streak before this win, to call out a new record. */
    bestBefore?: number;
    /** Ladder pity bar: fill before/after this win and wins left until a guaranteed new meme. */
    pity?: { progressFrom: number; progress: number; winsLeft: number } | null;
    /** Set when the player banked this streak at a milestone (streak is now 0). */
    banked?: number;
}

@ccclass('UIWin')
export class UIWin extends Component {
    @property(Label)
    public level:Label = null;
    @property(Label)
    public score:Label = null;
    @property(Label)
    public time:Label = null;
    @property(Node)
    public btnNext:Node = null;
    @property(Node)
    public btnHome:Node = null;

    public onBtnNextClick:()=>void = null;
    public onBtnHomeClick:()=>void = null;

    /** Prefab size of the score box (NONE-overflow labels resize to their text). */
    private _scoreBox: { w: number; h: number } | null = null;
    private _summaryBtn: Node | null = null;
    private _summaryCard: Node | null = null;
    private _activeSummary: IWinSummary | null = null;

    onLoad() {
        const st = this.score?.node.getComponent(UITransform);
        if (st) this._scoreBox = { w: st.width, h: st.height };
        // 绑定按钮点击事件
        if (this.btnNext) {
            this.btnNext.on(Button.EventType.CLICK, () => {
                if (this._summaryCard?.isValid) this._summaryCard.active = false;
                if (this.onBtnNextClick) this.onBtnNextClick();
            }, this);
        }
        if (this.btnHome) {
            this.btnHome.on(Button.EventType.CLICK, () => {
                if (this._summaryCard?.isValid) this._summaryCard.active = false;
                if (this.onBtnHomeClick) this.onBtnHomeClick();
            }, this);
        }
    }

    /** Clean flat-cartoon "Summary" button on the Level Complete board to inspect round stats. */
    private _showSummaryButton(host: Node): void {
        if (!this._summaryBtn?.isValid) {
            const btn = new Node('SummaryBtn');
            btn.layer = host.layer;
            host.addChild(btn);
            const w = 136;
            const h = 42;
            btn.addComponent(UITransform).setContentSize(w, h);
            btn.angle = -2.2;
            const g = btn.addComponent(Graphics);
            SketchDraw.box(g, -w / 2, -h / 2, w, h, SKETCH_BLUE, 401, {
                paperBase: false,
                scribbleDensity: 7,
                inkWidth: 2.6,
                wobble: 2.2,
            });
            const lbl = this._label(btn, 'Lbl', 18, SKETCH_INK);
            SketchDraw.styleLabel(lbl, true);
            lbl.string = 'Summary';
            btn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
                e.propagationStopped = true;
                this._toggleSummaryCard(host);
            }, this);
            this._summaryBtn = btn;
        }
        const bw = host.getComponent(UITransform)?.width ?? 480;
        const bh = host.getComponent(UITransform)?.height ?? 307;
        // Park at the top-right shoulder of the board, well clear of the centered "Level Complete!" ribbon.
        this._summaryBtn.setPosition(bw / 2 - 74, bh / 2 - 34, 0);
        this._summaryBtn.active = true;
    }

    private _toggleSummaryCard(host: Node): void {
        const s = this._activeSummary;
        if (!s) return;
        if (this._summaryCard?.isValid && this._summaryCard.active) {
            this._summaryCard.active = false;
            return;
        }
        if (!this._summaryCard?.isValid) {
            const card = new Node('LevelSummaryCard');
            card.layer = host.layer;
            host.addChild(card);
            const w = 360;
            const h = 248;
            card.addComponent(UITransform).setContentSize(w, h);
            card.addComponent(BlockInputEvents);
            card.setPosition(0, 26, 0);
            card.angle = 1.4;
            const g = card.addComponent(Graphics);
            SketchDraw.box(g, -w / 2, -h / 2, w, h, SKETCH_YELLOW, 402, {
                paperBase: true,
                scribbleDensity: 14,
                inkWidth: 3.0,
                wobble: 3.0,
            });

            const title = this._label(card, 'Title', 22, SKETCH_INK);
            SketchDraw.styleLabel(title, true);
            title.node.setPosition(0, h / 2 - 28, 0);
            title.string = 'LEVEL SUMMARY';

            const body = this._label(card, 'Body', 18, SKETCH_INK);
            SketchDraw.styleLabel(body, true);
            body.node.getComponent(UITransform)?.setContentSize(w - 36, 150);
            body.node.setPosition(0, -4, 0);
            body.overflow = Label.Overflow.SHRINK;
            body.enableWrapText = true;
            body.lineHeight = 28;

            const closeLbl = this._label(card, 'CloseHint', 14, new Color(92, 82, 72, 230));
            SketchDraw.styleLabel(closeLbl, true);
            closeLbl.node.setPosition(0, -h / 2 + 22, 0);
            closeLbl.string = 'Tap card to close';

            card.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
                e.propagationStopped = true;
                card.active = false;
            }, this);
            this._summaryCard = card;
        }

        const bodyLbl = this._summaryCard.getChildByName('Body')?.getComponent(Label);
        if (bodyLbl) {
            bodyLbl.string =
                `Rank Grade:  ${s.grade}\n` +
                `Shots Fired:  ${s.shots}   (${s.accuracyPct}% clean)\n` +
                `Bank Shots:  ${s.bankShots}   ·   Max Combo:  ×${Math.max(1, s.maxCombo)}\n` +
                `Rewinds:  ${s.rewinds}   ·   Time:  ${s.durationSec}s`;
        }
        this._summaryCard.setPosition(0, 0, 0);
        this._summaryCard.setSiblingIndex(host.children.length - 1);
        this._summaryCard.active = true;
        UITweens.punch(this._summaryCard, 1.05, 0.14);
    }

    public show(
        level: number,
        score: number,
        time: number,
        opts?: {
            perfect?: boolean; combo?: number; nextLabelKey?: string;
            payoff?: IWinPayoff | null; perfectVfx?: string;
        },
    ): void {
        this._resetPayoff();
        if (this.level) this.level.string = level.toString();
        if (this.score) {
            // "12 ×4" read as a ×4 score multiplier (the real cap is ×2); it is the combo count.
            const combo = opts?.combo ?? 0;
            this.score.string = combo > 1
                ? `${score}  ${I18n.t('win_combo', { count: combo })}`
                : score.toString();
            // The value box is ~134px; longer text overflowed left and clipped the score.
            this.score.overflow = Label.Overflow.SHRINK;
            this.score.enableWrapText = false;
            if (this._scoreBox) {
                this.score.node.getComponent(UITransform)?.setContentSize(this._scoreBox.w, this._scoreBox.h);
            }
        }
        if (this.time) {
            const h = Math.floor(time / 3600);
            const m = Math.floor((time % 3600) / 60);
            const s = time % 60;
            const pad = (n: number) => n < 10 ? '0' + n : '' + n;
            this.time.string = `${pad(h)}:${pad(m)}:${pad(s)}`;
        }
        const nextLabel = this.btnNext?.getComponentInChildren(Label);
        if (nextLabel) nextLabel.string = I18n.t(opts?.nextLabelKey ?? 'game_next_level');

        this.node.active = true;
        UITweens.showDim(this.node);
        const board = this.node.getChildByName('Board');
        UITweens.panelIn(board ?? this.node);
        this._showPerfect(!!opts?.perfect, board, opts?.perfectVfx ?? 'confetti');
        this._showPayoff(opts?.payoff ?? null, board);
    }

    // ── payoff strip (stars / streak / pity) ──
    // Pure decoration: buttons stay live the whole time, and close() cancels every
    // pending step so a fast "Next" never leaves a star popping on the next round.

    private _payoffRoot(board: Node | null): Node {
        const host = board ?? this.node;
        let root = host.getChildByName('WinPayoff');
        if (!root) {
            root = new Node('WinPayoff');
            root.layer = host.layer;
            host.addChild(root);
            root.addComponent(UITransform).setContentSize(400, 100);
        }
        // Below the board's button row (buttons hang ~40px under the board edge).
        const h = host.getComponent(UITransform)?.height ?? 307;
        root.setPosition(0, -h / 2 - 72, 0);
        root.active = true;
        return root;
    }

    private _resetPayoff(): void {
        this.unscheduleAllCallbacks();
        this._activeSummary = null;
        if (this._summaryBtn?.isValid) this._summaryBtn.active = false;
        if (this._summaryCard?.isValid) this._summaryCard.active = false;
        const board = this.node.getChildByName('Board') ?? this.node;
        const root = board.getChildByName('WinPayoff');
        if (!root) return;
        for (const child of root.children) {
            Tween.stopAllByTarget(child);
            child.setScale(1, 1, 1);
            child.active = false;
        }
    }

    private _label(parent: Node, name: string, size: number, color: Color): Label {
        let node = parent.getChildByName(name);
        if (!node) {
            node = new Node(name);
            node.layer = parent.layer;
            parent.addChild(node);
            node.addComponent(UITransform);
        }
        const lbl = node.getComponent(Label) ?? node.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontSize = size;
        lbl.lineHeight = Math.round(size * 1.2);
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = OUTLINE;
        lbl.outlineWidth = 3;
        node.setScale(1, 1, 1);
        node.angle = 0;
        node.active = true;
        return lbl;
    }

    private _showPayoff(payoff: IWinPayoff | null, board: Node | null): void {
        if (!payoff) return;
        const root = this._payoffRoot(board);
        if (typeof payoff.stars === 'number' && payoff.stars > 0) {
            this._showStars(root, Math.min(3, payoff.stars));
        }
        if (payoff.summary) {
            this._activeSummary = payoff.summary;
            this._showSummaryButton(board ?? this.node);
        }
        if (typeof payoff.banked === 'number' && payoff.banked > 0) {
            // Banked: celebrate the cash-out instead of rolling a streak that is now 0.
            const lbl = this._label(root, 'Streak', 30, PERFECT_GOLD);
            lbl.node.setPosition(0, 0, 0);
            lbl.string = '🏦 ' + I18n.t('win_banked', { n: payoff.banked });
            lbl.node.setScale(0, 0, 1);
            this.scheduleOnce(() => {
                if (!lbl.isValid) return;
                UITweens.punch(lbl.node, 1.3, 0.2);
                UITweens.sfx('clink', 1.4);
            }, 0.18);
        } else if (typeof payoff.streakTo === 'number' && payoff.streakTo > 0) {
            this._showStreak(root, payoff.streakFrom ?? payoff.streakTo - 1, payoff.streakTo, payoff.bestBefore ?? 0);
        }
        if (payoff.pity) this._showPity(root, payoff.pity);
    }

    /** Stars light up one by one, each a higher clink: the classic "1-2-3" reveal. */
    private _showStars(root: Node, earned: number): void {
        for (let i = 0; i < 3; i++) {
            const lbl = this._label(root, 'Star' + i, 46, STAR_OFF);
            lbl.string = '★';
            lbl.node.setPosition((i - 1) * 58, 0, 0);
            if (i >= earned) continue;
            this.scheduleOnce(() => {
                if (!lbl.isValid) return;
                lbl.color = PERFECT_GOLD;
                UITweens.punch(lbl.node, 1.45, 0.2);
                UITweens.sfx('clink', 1 + i * 0.2);
            }, 0.2 + i * 0.13);
        }
    }

    /** Ladder streak rolls from the old value to the new one; a record gets a sticker. */
    private _showStreak(root: Node, from: number, to: number, bestBefore: number): void {
        const lbl = this._label(root, 'Streak', 30, STREAK_ORANGE);
        lbl.node.setPosition(0, 0, 0);
        const fmt = (n: number) => '🔥 ' + I18n.t('win_streak', { n });
        lbl.string = fmt(from);
        this.scheduleOnce(() => {
            UITweens.countUp(lbl, from, to, fmt, 0.25, (n) => UITweens.sfx('tick', 0.8 + Math.min(n, 10) * 0.04));
        }, 0.18);

        if (to > bestBefore && to > 1) {
            const best = this._label(root, 'NewBest', 18, PERFECT_GOLD);
            best.string = I18n.t('win_new_best');
            best.node.setPosition(150, 14, 0);
            best.node.angle = -10;
            best.node.setScale(0, 0, 1);
            this.scheduleOnce(() => {
                if (!best.isValid) return;
                UITweens.popIn(best.node, 0.2);
                UITweens.sfx('clink', 1.5);
            }, 0.5);
        }
    }

    /** Bar toward the guaranteed new meme; the text says exactly how close it is. */
    private _showPity(root: Node, pity: { progressFrom: number; progress: number; winsLeft: number }): void {
        const bar = UITweens.progressBar(root, 'PityBar', 260, 14, pity.progressFrom, pity.progress, PITY_FILL, 0.3, 0.3);
        bar.setPosition(0, -38, 0);
        bar.active = true;
        const text = this._label(root, 'PityText', 16, SOFT_TEXT);
        text.outlineWidth = 2;
        text.string = pity.winsLeft <= 1
            ? I18n.t('win_pity_next')
            : I18n.t('win_pity_left', { n: pity.winsLeft });
        text.node.setPosition(0, -62, 0);
    }

    /**
     * Gold sticker on the board corner. It used to be a default white Label at the
     * panel centre, printed over the Time row and unreadable on the cream board.
     */
    private _showPerfect(on: boolean, board: Node | null, vfx: string): void {
        const host = board ?? this.node;
        let banner = host.getChildByName('PerfectBanner') ?? this.node.getChildByName('PerfectBanner');
        if (!on) {
            if (banner) banner.active = false;
            return;
        }
        if (!banner) {
            banner = new Node('PerfectBanner');
            banner.layer = host.layer;
            host.addChild(banner);
            banner.addComponent(UITransform).setContentSize(220, 52);
            const lbl = banner.addComponent(Label);
            lbl.useSystemFont = true;
            lbl.fontSize = 34;
            lbl.lineHeight = 40;
            lbl.isBold = true;
            lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
            lbl.verticalAlign = Label.VerticalAlign.CENTER;
            lbl.overflow = Label.Overflow.SHRINK;
            lbl.color = PERFECT_GOLD;
            lbl.enableOutline = true;
            lbl.outlineColor = PERFECT_INK;
            lbl.outlineWidth = 3;
            banner.addComponent(UIOpacity);
        }
        banner.getComponent(Label)!.string = I18n.t('win_perfect');
        const t = host.getComponent(UITransform);
        const w = t?.width ?? 440;
        const h = t?.height ?? 306;
        // Below the ribbon tail so it never covers the "Level Complete!" text.
        banner.setPosition(w / 2 - 20, h / 2 - 40, 0);
        banner.angle = -12;
        banner.setSiblingIndex(host.children.length - 1);
        banner.active = true;

        Tween.stopAllByTarget(banner);
        banner.setScale(0, 0, 1);
        const at = banner.position.clone();
        tween(banner)
            .delay(0.12)
            .call(() => UITweens.burst(host, vfx, at))
            .to(0.16, { scale: new Vec3(1.2, 1.2, 1) }, { easing: 'quadOut' })
            .to(0.1, { scale: new Vec3(1, 1, 1) }, { easing: 'quadIn' })
            .start();
    }

    public close(){
        this._resetPayoff();
        this.node.active = false;
    }

    /** 设置下一关按钮是否可用 */
    public setNextEnabled(enabled: boolean): void {
        if (!this.btnNext) return;
        const btn = this.btnNext.getComponent(Button);
        if (btn) btn.interactable = enabled;
        // A 0.9 scale alone did not read as disabled; dim it as well.
        const op = this.btnNext.getComponent(UIOpacity) ?? this.btnNext.addComponent(UIOpacity);
        op.opacity = enabled ? 255 : 110;
        this.btnNext.setScale(1, 1, 1);
    }
}
