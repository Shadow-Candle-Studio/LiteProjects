import { _decorator, Color, Component, Graphics, Node, UITransform } from 'cc';

const { ccclass } = _decorator;

/**
 * 流光：一道斜向亮带周期性扫过硬币表面。
 *
 * 挂在硬币节点上，自己创建一个「画在最上层」的 Graphics 子节点来绘制，
 * 因此会跟着硬币移动/缩放，且不会被硬币贴图盖住。
 *
 * 天梯模式把它加在「当前可发射」的那枚硬币上（见 LadderManager）。
 * 组件被禁用时清空画面，避免飞行途中残留冻结的一帧。
 */
@ccclass('CoinFlowLight')
export class CoinFlowLight extends Component {
    /** 一次完整扫过的周期（秒）。 */
    private static readonly PERIOD = 1;
    /** 两次流光之间的间隔（秒）：扫完后静止、不显示光，到点再扫下一次。 */
    private static readonly GAP = 3;
    /** 光带半宽（从中心算起的像素数；条纹按线宽等距排布，带内亮度一致）。 */
    private static readonly HALF = 5;

    private _g: Graphics | null = null;
    private _t = 0;
    private _r = 32;

    onLoad(): void {
        const ut = this.node.getComponent(UITransform);
        this._r = ut && ut.width > 0 ? ut.width / 2 : 32;

        // 画在硬币的最后一个子节点上，保证渲染在贴图 / 颜色环之上。
        const flow = new Node('FlowLight');
        flow.layer = this.node.layer;
        this.node.addChild(flow);
        flow.setPosition(0, 0, 0);
        flow.addComponent(UITransform).setContentSize(this._r * 2, this._r * 2);
        this._g = flow.addComponent(Graphics);
    }

    onEnable(): void {
        // 每次成为「可发射硬币」时从头扫一遍。
        this._t = 0;
    }

    onDisable(): void {
        // 禁用（例如已出手、飞行中）时清空，避免残留最后一帧。
        if (this._g && this._g.isValid) this._g.clear();
    }

    update(dt: number): void {
        const g = this._g;
        if (!g || !g.isValid) return;
        this._t += dt;
        this._draw(g);
    }

    /**
     * 画一条斜向（45°）的亮带，从硬币一侧扫到另一侧。
     *
     * 亮度均匀：整条带子同一亮度（不再中间亮、两边淡）；
     * 亮带长度取硬币在该位置的弦长，所以始终落在圆形内；
     * 整条带按中心位置一起淡入淡出（靠近圆边整体变淡），
     * 回绕时两端都已看不见，不会跳变。
     */
    private _draw(g: Graphics): void {
        g.clear();
        const R = this._r * 0.9;
        if (R <= 1) return;

        // 一个循环 = 扫掠(PERIOD) + 间隔(GAP)；处于间隔期就什么都不画（上面已 clear）。
        const cycle = CoinFlowLight.PERIOD + CoinFlowLight.GAP;
        const tt = this._t % cycle;
        if (tt >= CoinFlowLight.PERIOD) return;
        const phase = tt / CoinFlowLight.PERIOD;

        const th = Math.PI / 4; // 斜向 45°
        const dx = Math.cos(th);
        const dy = Math.sin(th);
        const px = -Math.sin(th);
        const py = Math.cos(th);
        const s = -R + phase * 2 * R; // 沿扫掠方向的位置，-R → +R

        // 整条光带一起淡入淡出（以中心位置为准）：带内亮度一致，
        // 靠近圆边整体变淡，回绕时两端都已不可见，不会跳变。
        const k = Math.min(1, Math.abs(s) / R);
        const env = k <= 0.8 ? 1 : 1 - (k - 0.8) / 0.2;
        if (env <= 0.01) return;

        const half = CoinFlowLight.HALF;
        const alpha = Math.round(170 * env);
        // 线宽 = 步长：相邻条纹刚好相接、不重叠，
        // 否则重叠处 alpha 会叠加，带内反而出现明暗条纹。
        const lw = 2;
        for (let off = -half; off <= half; off += lw) {
            const ss = s + off;
            if (Math.abs(ss) >= R) continue;
            const h = Math.sqrt(R * R - ss * ss);
            const cx = ss * dx;
            const cy = ss * dy;
            g.strokeColor = new Color(255, 251, 232, alpha);
            g.lineWidth = lw;
            g.moveTo(cx - h * px, cy - h * py);
            g.lineTo(cx + h * px, cy + h * py);
            g.stroke();
        }
    }
}
