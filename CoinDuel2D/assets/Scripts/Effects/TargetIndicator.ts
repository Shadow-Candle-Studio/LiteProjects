import { _decorator, Component, Node, UITransform } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('TargetIndicator')
export class TargetIndicator extends Component {
    @property(Node)
    public arrowUp:Node = null;
    @property(Node)
    public arrowDown:Node = null;
    @property(Node)
    public arrowLeft:Node = null;
    @property(Node)
    public arrowRight:Node = null;

    /** 箭头在轨道上的来回移动范围（从最近距离向外延伸） */
    @property({ tooltip: '箭头来回移动的范围（像素）' })
    public bounceAmplitude: number = 30;

    /** 箭头来回移动的速度（越大越快） */
    @property({ tooltip: '箭头来回移动的速度' })
    public bounceSpeed: number = 3;

    /** Clear gap between the target coin rim and each arrow tip at closest approach. */
    @property({ tooltip: 'Minimum clearance outside the target coin edge' })
    public tipGap: number = 6;

    /** 目标圆半径（由 open / setRadius 设置） */
    private _radius: number = 0;

    private _elapsed: number = 0;

    update(deltaTime: number) {
        if (!this.node.active) return;

        this._elapsed += deltaTime * this.bounceSpeed;
        this._applyArrowPositions();
    }

    private _arrowRadialHalfExtent(): number {
        for (const arrow of [this.arrowUp, this.arrowDown, this.arrowLeft, this.arrowRight]) {
            if (!arrow || !arrow.isValid) continue;
            const ut = arrow.getComponent(UITransform);
            if (ut && ut.height > 0) {
                const scaleY = Math.abs(arrow.scale?.y ?? 1);
                return ut.height * 0.5 * (scaleY > 1e-4 ? scaleY : 1);
            }
        }
        return 0;
    }

    private _applyArrowPositions(): void {
        const t = Math.sin(this._elapsed); // -1 ~ 1
        // Offset arrow centers by arrow half-height so inner tips pulse cleanly outside the coin rim.
        const dist = this._radius + this._arrowRadialHalfExtent() + Math.max(0, this.tipGap)
            + (t * 0.5 + 0.5) * this.bounceAmplitude;

        this._setArrowPos(this.arrowUp,    0,  dist);
        this._setArrowPos(this.arrowDown,  0, -dist);
        this._setArrowPos(this.arrowLeft, -dist, 0);
        this._setArrowPos(this.arrowRight, dist, 0);
    }

    private _setArrowPos(node: Node | null, x: number, y: number): void {
        if (node && node.isValid) {
            node.setPosition(x, y, node.position.z);
        }
    }

    /** Update tracked coin radius without resetting bounce phase (e.g. during camera zoom). */
    public setRadius(radius: number): void {
        if (!Number.isFinite(radius)) return;
        const safe = Math.max(0, radius);
        if (Math.abs(safe - this._radius) > 0.01) {
            this._radius = safe;
            if (this.node.active) this._applyArrowPositions();
        }
    }

    public open(radius:number){
        this._radius = Number.isFinite(radius) ? Math.max(0, radius) : 0;
        this._elapsed = 0;
        this.node.active = true;
        this._applyArrowPositions();
    }

    public close(){
        this.node.active = false;
    }
}
