import { _decorator, Color, Component, Label, Node, tween, Tween, UIOpacity, UITransform, Vec3 } from 'cc';
import { I18n } from './I18n';

const { ccclass } = _decorator;

/** 失誤時在撞點上方浮出可執行的提示，0.6 秒淡出。 */
@ccclass('FailureAnalysisManager')
export class FailureAnalysisManager extends Component {
    /** 目前仍在顯示中的提示節點。 */
    private _hints: Node[] = [];

    /** 立即清除所有失誤提示（例如玩家馬上點擊回退時）。 */
    public clear(): void {
        const hints = this._hints;
        this._hints = [];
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
        foul: Node | null,
        shot: Node | null,
    ): void {
        if (!parent) return;
        let line = I18n.t('fail_missed');
        if (hitCount >= 2) {
            const side = this._sideHint(shot, foul);
            line = side
                ? I18n.t('fail_two_coins_side', { side: I18n.t('side_' + side) })
                : I18n.t('fail_two_coins');
        } else if (hitCount === 0) {
            line = I18n.t('fail_no_contact');
        }
        this._spawn(parent, x, y + 48, line);
    }

    public explainFall(parent: Node | null, x: number, y: number): void {
        if (!parent) return;
        this._spawn(parent, x, y + 48, I18n.t('fail_fell'));
    }

    /** Table half-extents in coinGroup space; hints are clamped inside them. */
    public setBounds(halfWidth: number, halfHeight: number): void {
        this._halfW = halfWidth;
        this._halfH = halfHeight;
    }
    private _halfW = 640;
    private _halfH = 360;

    private _sideHint(shot: Node | null, foul: Node | null): string | null {
        if (!shot?.isValid || !foul?.isValid) return null;
        const dx = foul.position.x - shot.position.x;
        const dy = foul.position.y - shot.position.y;
        if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
        return dy >= 0 ? 'upper' : 'lower';
    }

    private _spawn(parent: Node, x: number, y: number, text: string): void {
        const W = 380;
        const H = 56;
        // A miss next to a wall used to put half the sentence outside the table/screen.
        const maxX = Math.max(0, this._halfW - W / 2 - 8);
        const maxY = Math.max(0, this._halfH - H / 2 - 8);
        const cx = Math.max(-maxX, Math.min(maxX, x));
        const cy = Math.max(-maxY, Math.min(maxY, y));
        const node = new Node('FailHint');
        node.layer = parent.layer;
        parent.addChild(node);
        this._hints.push(node);
        node.setPosition(cx, cy, 0);
        node.setScale(0.4, 0.4, 1);
        const ui = node.addComponent(UITransform);
        ui.setContentSize(W, H);
        const label = node.addComponent(Label);
        label.string = text;
        label.fontSize = 22;
        label.lineHeight = 26;
        label.useSystemFont = true;
        label.fontFamily = 'Arial';
        label.horizontalAlign = Label.HorizontalAlign.CENTER;
        label.overflow = Label.Overflow.RESIZE_HEIGHT;
        label.enableWrapText = true;
        label.color = new Color(255, 240, 120, 255);
        label.enableOutline = true;
        label.outlineColor = new Color(0, 0, 0, 230);
        label.outlineWidth = 2;
        const opacity = node.addComponent(UIOpacity);
        tween(node).to(0.12, { scale: new Vec3(1.05, 1.05, 1) }).to(0.08, { scale: new Vec3(1, 1, 1) }).start();
        tween(opacity).delay(0.8).to(0.4, { opacity: 0 }).call(() => {
            const index = this._hints.indexOf(node);
            if (index >= 0) this._hints.splice(index, 1);
            if (node.isValid) node.destroy();
        }).start();
    }
}
