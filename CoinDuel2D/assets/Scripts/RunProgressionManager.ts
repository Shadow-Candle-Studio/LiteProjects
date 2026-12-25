import { _decorator, Color, Component, Graphics, Label, Node, UITransform } from 'cc';
import { CoinController } from './CoinController';
import { SketchDraw, SKETCH_GREEN, SKETCH_INK } from './UI/SketchDraw';

const { ccclass } = _decorator;

export type RunBuffKind = 'aim' | 'combo' | 'mulligan';

/** 局內強化：每清掉 3 枚給一項 buff，並在出手硬幣底下畫光環。 */
@ccclass('RunProgressionManager')
export class RunProgressionManager extends Component {
    public cleared = 0;
    public aimBoost = 1;
    public comboCapExtra = 0;
    public mulligan = 0;
    public lastBuff: RunBuffKind | null = null;

    private _aura: Node | null = null;
    private _auraEnabled = false;
    private _lastNearTop = false;
    private _bobTime = 0;

    public beginRun(_baseAim: number): void {
        this.cleared = 0;
        this.aimBoost = 1;
        this.comboCapExtra = 0;
        this.mulligan = 0;
        this.lastBuff = null;
        this.hideAura();
    }

    /** 成功清掉一枚（發射硬幣離場）。每滿 3 枚隨機給一項。 */
    public onCoinCleared(): RunBuffKind | null {
        this.cleared++;
        if (this.cleared % 3 !== 0) return null;
        const roll = Math.floor(Math.random() * 3);
        if (roll === 0) {
            this.aimBoost *= 1.15;
            this.lastBuff = 'aim';
        } else if (roll === 1) {
            this.comboCapExtra++;
            this.lastBuff = 'combo';
        } else {
            this.mulligan++;
            this.lastBuff = 'mulligan';
        }
        console.log(`[Run] buff ${this.lastBuff} aim=${this.aimBoost.toFixed(2)} combo+${this.comboCapExtra} mulligan=${this.mulligan}`);
        return this.lastBuff;
    }

    public effectiveAim(base: number): number {
        return base * this.aimBoost;
    }

    public trySpendMulligan(): boolean {
        if (this.mulligan <= 0) return false;
        this.mulligan--;
        return true;
    }

    public attachAura(parent: Node | null, shooter: Node | null): void {
        if (!parent || !shooter?.isValid) {
            this.hideAura();
            return;
        }
        this._auraEnabled = true;
        const aura = this._ensureAura(parent);
        aura.active = true;
        this._positionAura(shooter);
    }

    public followShooter(shooter: Node | null): void {
        if (!this._auraEnabled || !this._aura?.isValid || !shooter?.isValid) return;
        const ctrl = shooter.getComponent(CoinController);
        if (ctrl?.isDragging) {
            this._aura.active = false;
            return;
        }
        this._aura.active = true;
        this._bobTime += 1 / 60;
        this._positionAura(shooter);
    }

    private _positionAura(shooter: Node): void {
        if (!this._aura?.isValid) return;
        const ut = shooter.getComponent(UITransform);
        const r = ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : 24;
        const bob = Math.sin(this._bobTime * 7) * 5;
        // Flip below the coin when near the top rail so "YOU" never overlaps top HUD banners.
        const nearTop = shooter.position.y > 195;
        if (nearTop !== this._lastNearTop) {
            this._lastNearTop = nearTop;
            this._paintAura(this._aura.getComponent(Graphics), nearTop);
        }
        this._aura.setPosition(
            shooter.position.x,
            nearTop ? shooter.position.y - r - 26 - bob : shooter.position.y + r + 26 + bob,
            0,
        );
        if (this._aura.parent) {
            this._aura.setSiblingIndex(this._aura.parent.children.length - 1);
        }
    }

    public hideAura(): void {
        this._auraEnabled = false;
        if (this._aura?.isValid) this._aura.active = false;
    }

    public findShooter(coinGroup: Node | null): Node | null {
        if (!coinGroup) return null;
        for (const child of coinGroup.children) {
            if (!child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (ctrl?.allowedOperation) return child;
        }
        return null;
    }

    private _paintAura(g: Graphics | null, nearTop: boolean): void {
        if (!g?.isValid) return;
        const w = 78;
        const h = 26;
        g.clear();
        SketchDraw.box(g, -w / 2, -h / 2 + 2, w, h, SKETCH_GREEN, 71, {
            paperBase: false,
            scribbleDensity: 6,
            inkWidth: 2.0,
            wobble: 1.8,
        });
        g.fillColor = SKETCH_GREEN;
        if (nearTop) {
            g.moveTo(-6, h / 2 + 2);
            g.lineTo(6, h / 2 + 2);
            g.lineTo(0, h / 2 + 12);
        } else {
            g.moveTo(-6, -h / 2 + 2);
            g.lineTo(6, -h / 2 + 2);
            g.lineTo(0, -h / 2 - 8);
        }
        g.close();
        g.fill();
        g.strokeColor = SKETCH_INK;
        g.lineWidth = 2;
        g.stroke();
    }

    /** Bobbing hand-drawn green crayon "YOU" indicator matching Ladder Mode. */
    private _ensureAura(parent: Node): Node {
        if (this._aura?.isValid) return this._aura;
        const node = new Node('RunAura');
        node.layer = parent.layer;
        parent.addChild(node);
        node.addComponent(UITransform).setContentSize(88, 34);
        node.angle = 2.5;

        const g = node.addComponent(Graphics);
        this._lastNearTop = false;
        this._paintAura(g, false);

        const txtNode = new Node('Label');
        txtNode.layer = node.layer;
        node.addChild(txtNode);
        txtNode.setPosition(0, 2, 0);
        txtNode.addComponent(UITransform).setContentSize(76, 24);
        const lbl = txtNode.addComponent(Label);
        lbl.fontSize = 15;
        lbl.lineHeight = 22;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        SketchDraw.styleLabel(lbl, false);
        lbl.string = 'YOU';

        this._aura = node;
        return node;
    }
}
