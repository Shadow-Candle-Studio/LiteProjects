import { _decorator, Button, Color, Component, Label, Node, Tween, UITransform } from 'cc';
import { I18n } from '../I18n';
import { UITweens } from './UITweens';
const { ccclass, property } = _decorator;

@ccclass('UIFail')
export class UIFail extends Component {
    @property(Label)
    public level:Label = null;
    @property(Label)
    public score:Label = null;
    @property(Label)
    public time:Label = null;
    @property(Node)
    public btnHome:Node = null;
    @property(Node)
    public btnRank:Node = null;
    @property(Node)
    public btnRetry:Node = null;

    public onBtnHomeClick:()=>void = null;
    public onBtnRankClick:()=>void = null;
    public onBtnRetryClick:()=>void = null;

    onLoad() {
        // 绑定按钮点击事件
        if (this.btnHome) {
            this.btnHome.on(Button.EventType.CLICK, () => {
                this.close();
                if (this.onBtnHomeClick) this.onBtnHomeClick();
            }, this);
        }
        if (this.btnRank) {
            this.btnRank.on(Button.EventType.CLICK, () => {
                if (this.onBtnRankClick) this.onBtnRankClick();
            }, this);
        }
        if (this.btnRetry) {
            const retryLabel = this.btnRetry.getComponentInChildren(Label);
            if (retryLabel) retryLabel.string = I18n.t('fail_retry_level');
            this.btnRetry.on(Button.EventType.CLICK, () => {
                this.close();
                if (this.onBtnRetryClick) this.onBtnRetryClick();
            }, this);
        }
    }

    /** 修改重试按钮文字（天梯模式显示“重新开始”）。 */
    public setRetryText(text: string): void {
        const retryLabel = this.btnRetry?.getComponentInChildren(Label);
        if (retryLabel) retryLabel.string = text;
    }

    public show(
        level:number, score:number, time:number, retryText?: string,
        opts?: { streakLost?: number; pityWinsLeft?: number },
    ){
        if (this.level) this.level.string = level.toString();
        if (this.score) this.score.string = score.toString();
        if (this.time) {
            const h = Math.floor(time / 3600);
            const m = Math.floor((time % 3600) / 60);
            const s = time % 60;
            const pad = (n: number) => n < 10 ? '0' + n : '' + n;
            this.time.string = `${pad(h)}:${pad(m)}:${pad(s)}`;
        }
        if (this.btnRetry) this.btnRetry.active = true;
        this.node.active = true;
        UITweens.showDim(this.node);
        UITweens.panelIn(this.node.getChildByName('Board') ?? this.node);
        // 首次弹出时 node.active=true 才触发 onLoad，必须在激活后再覆盖默认按钮文案
        if (retryText) this.setRetryText(retryText);
        this._showStreakLost(opts?.streakLost ?? 0);
        this._showPity(opts?.pityWinsLeft ?? 0);
    }

    /**
     * Ladder only: "New meme guaranteed in N wins" under the buttons. The loss
     * stings, but the guarantee is untouched — that is the retry hook.
     */
    private _showPity(winsLeft: number): void {
        const board = this.node.getChildByName('Board') ?? this.node;
        let node = board.getChildByName('PityLine');
        if (winsLeft <= 0) {
            if (node) node.active = false;
            return;
        }
        if (!node) {
            node = new Node('PityLine');
            node.layer = board.layer;
            board.addChild(node);
            node.addComponent(UITransform).setContentSize(420, 30);
            const lbl = node.addComponent(Label);
            lbl.useSystemFont = true;
            lbl.fontSize = 18;
            lbl.lineHeight = 24;
            lbl.isBold = true;
            lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
            lbl.overflow = Label.Overflow.SHRINK;
            lbl.color = new Color(200, 160, 255, 255);
            lbl.enableOutline = true;
            lbl.outlineColor = new Color(20, 22, 30, 230);
            lbl.outlineWidth = 2;
        }
        node.getComponent(Label)!.string = '🎁 ' + (winsLeft <= 1
            ? I18n.t('win_pity_next')
            : I18n.t('win_pity_left', { n: winsLeft }));
        // Below the button row (buttons hang ~40px under the board edge), same band as UIWin's payoff.
        const h = board.getComponent(UITransform)?.height ?? 307;
        node.setPosition(0, -h / 2 - 72, 0);
        node.active = true;
    }

    /** Ladder only: name the streak that just ended, above the board ribbon. */
    private _showStreakLost(lost: number): void {
        this.unscheduleAllCallbacks();
        const board = this.node.getChildByName('Board') ?? this.node;
        let node = board.getChildByName('StreakLost');
        if (lost <= 0) {
            if (node) node.active = false;
            return;
        }
        if (!node) {
            node = new Node('StreakLost');
            node.layer = board.layer;
            board.addChild(node);
            node.addComponent(UITransform);
            const lbl = node.addComponent(Label);
            lbl.useSystemFont = true;
            lbl.fontSize = 24;
            lbl.lineHeight = 30;
            lbl.isBold = true;
            lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
            lbl.color = new Color(255, 120, 110, 255);
            lbl.enableOutline = true;
            lbl.outlineColor = new Color(20, 22, 30, 230);
            lbl.outlineWidth = 3;
        }
        node.getComponent(Label)!.string = '💔 ' + I18n.t('fail_streak_lost', { n: lost });
        const head = board.getChildByName('head');
        const headTop = head
            ? head.position.y + (head.getComponent(UITransform)?.height ?? 0) / 2
            : (board.getComponent(UITransform)?.height ?? 400) / 2;
        node.setPosition(0, headTop + 22, 0);
        node.active = true;
        Tween.stopAllByTarget(node);
        node.setScale(0, 0, 1);
        this.scheduleOnce(() => {
            if (!node?.isValid) return;
            node.setScale(1, 1, 1);
            UITweens.shakeX(node, 8, 0.3);
            UITweens.sfx('thud');
        }, 0.16);
    }

    public close(){
        this.unscheduleAllCallbacks();
        this.node.active = false;
    }
}

