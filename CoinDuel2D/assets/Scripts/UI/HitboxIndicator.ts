import { CircleCollider2D, Color, Component, Graphics, Label, Node, UITransform, _decorator } from 'cc';
import type { GameLogic } from '../GameLogic';
import { CoinController } from '../CoinController';

const { ccclass } = _decorator;

/**
 * Crisp exact-hitbox visualizer so players clearly see:
 *  1. While aiming: exact physics collider rings on all coins, highlighting the 1st coin
 *     on the aim path (green) and warning in bright red if the shot path grazes a 2nd coin.
 *  2. On a 2+ coin foul (direct or chain): flashes bold red exact-hitbox rings around all
 *     touched coins, connects them with a red impact line, and tags `#1` / `#2 FOUL`!
 */
@ccclass('HitboxIndicator')
export class HitboxIndicator extends Component {
    private static _instance: HitboxIndicator | null = null;

    private _aimGfx: Graphics | null = null;
    private _foulGfx: Graphics | null = null;
    private _badgeRoot: Node | null = null;

    private _foulCoins: Node[] = [];
    private _foulRadii: number[] = [];
    private _foulTimer: number = 0;
    private _foulDuration: number = 1.35;

    public static get instance(): HitboxIndicator | null {
        return HitboxIndicator._instance?.isValid ? HitboxIndicator._instance : null;
    }

    public static attach(gl: GameLogic): HitboxIndicator | null {
        const coinGroup = gl.coinGroup;
        const parent = coinGroup?.parent;
        if (!coinGroup || !parent) return null;

        let node = parent.getChildByName('HitboxIndicator');
        if (!node) {
            node = new Node('HitboxIndicator');
            node.layer = 1; // WORLD
            parent.addChild(node);
            node.setPosition(coinGroup.position);
            node.addComponent(UITransform).setContentSize(gl.tableWidth, gl.tableHeight);
            node.addComponent(Graphics);

            const foulNode = new Node('FoulHitboxGfx');
            foulNode.layer = 1;
            node.addChild(foulNode);
            foulNode.addComponent(UITransform).setContentSize(gl.tableWidth, gl.tableHeight);
            foulNode.addComponent(Graphics);

            const badges = new Node('FoulHitboxBadges');
            badges.layer = 1;
            node.addChild(badges);
        }

        // Render right ABOVE CoinGroup so hitbox rings & #1/#2 badges are never hidden under coins.
        const afterCoins = coinGroup.getSiblingIndex() + 1;
        if (node.getSiblingIndex() < afterCoins) {
            node.setSiblingIndex(afterCoins);
        }

        const comp = node.getComponent(HitboxIndicator) ?? node.addComponent(HitboxIndicator);
        comp._aimGfx = node.getComponent(Graphics);
        comp._foulGfx = node.getChildByName('FoulHitboxGfx')?.getComponent(Graphics) ?? null;
        comp._badgeRoot = node.getChildByName('FoulHitboxBadges');
        HitboxIndicator._instance = comp;
        return comp;
    }

    protected onDestroy(): void {
        if (HitboxIndicator._instance === this) HitboxIndicator._instance = null;
        this._foulCoins.length = 0;
        this._foulRadii.length = 0;
    }

    /** Draw exact physics hitbox rings on all coins while aiming, flagging 1st & potential 2nd hits. */
    public showAimHitboxes(
        gl: GameLogic,
        shooter: Node | null | undefined,
        pts: { x: number; y: number }[],
    ): void {
        const g = this._aimGfx;
        if (!g?.isValid || !gl.coinGroup?.isValid) return;
        g.clear();
        if (pts.length < 2) return;

        const shooterCol = shooter?.getComponent(CircleCollider2D);
        const sr = shooterCol && shooterCol.radius > 0
            ? shooterCol.radius * Math.abs(shooter!.scale.x || 1)
            : gl.coinRadius;
        const candidates: { node: Node; x: number; y: number; r: number; hitDist: number }[] = [];

        // Extend final aim segment past the 1st contact so 2nd coins right behind the
        // 1st target are still flagged with the red 2-coin warning ring in Stage Mode.
        const probePts = pts.slice();
        if (probePts.length >= 2) {
            const p0 = probePts[probePts.length - 2];
            const p1 = probePts[probePts.length - 1];
            const ex = p1.x - p0.x;
            const ey = p1.y - p0.y;
            const eLen = Math.hypot(ex, ey);
            if (eLen > 1) {
                probePts.push({ x: p1.x + (ex / eLen) * (sr * 3.2), y: p1.y + (ey / eLen) * (sr * 3.2) });
            }
        }

        for (const child of gl.coinGroup.children) {
            if (!child?.isValid || !child.active || child === shooter) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl || ctrl.isKnockingOut) continue;
            const col = child.getComponent(CircleCollider2D);
            const ut = child.getComponent(UITransform);
            const r = col && col.radius > 0
                ? col.radius * Math.abs(child.scale.x || 1)
                : (ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : sr);
            const hitDist = this._pathHitDistance(probePts, child.position.x, child.position.y, sr + r);
            candidates.push({ node: child, x: child.position.x, y: child.position.y, r, hitDist });
        }

        // Sort coins intersected by the aim path by travel distance
        const hitOrder = candidates
            .filter((c) => Number.isFinite(c.hitDist))
            .sort((a, b) => a.hitDist - b.hitDist);
        const firstHit = hitOrder[0]?.node ?? null;
        const multiHit = new Set<Node>(hitOrder.slice(1).map((c) => c.node));

        // Exact hitbox ring on shooter
        if (shooter?.isValid) {
            g.strokeColor = new Color(255, 224, 96, 175);
            g.lineWidth = 1.8;
            g.circle(shooter.position.x, shooter.position.y, sr);
            g.stroke();
        }

        // Exact hitbox ring on every target coin
        for (const c of candidates) {
            if (multiHit.has(c.node)) {
                // Warning: path grazes/hits a 2nd coin -> bright red hitbox!
                g.fillColor = new Color(255, 58, 58, 55);
                g.circle(c.x, c.y, c.r);
                g.fill();
                g.strokeColor = new Color(255, 58, 58, 240);
                g.lineWidth = 3;
                g.circle(c.x, c.y, c.r);
                g.stroke();
            } else if (c.node === firstHit) {
                // Primary hit target -> crisp green hitbox ring
                g.strokeColor = new Color(72, 238, 148, 235);
                g.lineWidth = 2.6;
                g.circle(c.x, c.y, c.r);
                g.stroke();
            } else {
                // Clean subtle exact-collider outline on all other coins
                g.strokeColor = new Color(28, 36, 48, 125);
                g.lineWidth = 1.4;
                g.circle(c.x, c.y, c.r);
                g.stroke();
            }
        }
    }

    /** Hide the aiming hitbox rings. */
    public clearAimHitboxes(): void {
        this._aimGfx?.clear();
    }

    /** Flash bold red hitbox rings + connector line + `#1` / `#2 FOUL` tags on all coins involved in a 2+ hit. */
    public flashFoulHitboxes(gl: GameLogic, touchedCoins: Node[]): void {
        const live = touchedCoins.filter((n) => n?.isValid && n.active);
        if (live.length < 2) return;

        this._foulCoins = live.slice(0, 4);
        this._foulRadii = this._foulCoins.map((c) => {
            const ut = c.getComponent(UITransform);
            return ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : gl.coinRadius;
        });
        this._foulTimer = this._foulDuration;
        this._rebuildBadges();
        this._drawFoulOverlay();
    }

    /** Clear both aiming and foul hitbox visuals. */
    public clearAll(): void {
        this._aimGfx?.clear();
        this._clearFoul();
    }

    private _clearFoul(): void {
        this._foulTimer = 0;
        this._foulCoins.length = 0;
        this._foulRadii.length = 0;
        this._foulGfx?.clear();
        if (this._badgeRoot?.isValid) this._badgeRoot.removeAllChildren();
    }

    private _rebuildBadges(): void {
        if (!this._badgeRoot?.isValid) return;
        this._badgeRoot.removeAllChildren();

        for (let i = 0; i < this._foulCoins.length; i++) {
            const coin = this._foulCoins[i];
            const r = this._foulRadii[i] ?? 24;
            const n = new Node(`HitTag_${i + 1}`);
            n.layer = 1;
            this._badgeRoot.addChild(n);
            n.setPosition(coin.position.x, coin.position.y + r + 16, 0);
            n.addComponent(UITransform).setContentSize(110, 26);

            const lbl = n.addComponent(Label);
            lbl.useSystemFont = true;
            lbl.fontFamily = 'Arial';
            lbl.fontSize = i === 0 ? 18 : 20;
            lbl.lineHeight = 22;
            lbl.isBold = true;
            lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
            lbl.verticalAlign = Label.VerticalAlign.CENTER;
            lbl.color = i === 0 ? new Color(255, 224, 96, 255) : new Color(255, 72, 72, 255);
            lbl.enableOutline = true;
            lbl.outlineColor = new Color(16, 18, 24, 245);
            lbl.outlineWidth = 3;
            lbl.string = i === 0 ? 'HIT #1' : `HIT #${i + 1} FOUL`;
        }
    }

    protected update(dt: number): void {
        if (this._foulTimer <= 0) return;
        this._foulTimer -= Math.min(dt, 0.05);
        if (this._foulTimer <= 0) {
            this._clearFoul();
            return;
        }
        this._drawFoulOverlay();
    }

    private _drawFoulOverlay(): void {
        const g = this._foulGfx;
        if (!g?.isValid) return;
        g.clear();
        if (this._foulCoins.length < 2) return;

        const fade = Math.min(1, this._foulTimer / 0.35);
        const pulse = 1 + 0.12 * Math.sin(this._foulTimer * 24);

        // Red connector line linking the hit coins so chain / double hits are unmistakable
        g.strokeColor = new Color(255, 64, 64, Math.round(220 * fade));
        g.lineWidth = 3;
        for (let i = 0; i < this._foulCoins.length - 1; i++) {
            const a = this._foulCoins[i];
            const b = this._foulCoins[i + 1];
            if (!a?.isValid || !b?.isValid) continue;
            g.moveTo(a.position.x, a.position.y);
            g.lineTo(b.position.x, b.position.y);
        }
        g.stroke();

        // Bold exact-hitbox rings on every touched coin + keep #1/#2 badges tracking their coins
        const badges = this._badgeRoot?.children ?? [];
        for (let i = 0; i < this._foulCoins.length; i++) {
            const c = this._foulCoins[i];
            if (!c?.isValid) continue;
            const r = this._foulRadii[i] ?? 24;
            const x = c.position.x;
            const y = c.position.y;
            const isFoul = i >= 1;

            g.fillColor = isFoul
                ? new Color(255, 52, 52, Math.round(78 * fade))
                : new Color(255, 206, 66, Math.round(52 * fade));
            g.circle(x, y, r);
            g.fill();

            g.strokeColor = isFoul
                ? new Color(255, 56, 56, Math.round(250 * fade))
                : new Color(255, 214, 72, Math.round(240 * fade));
            g.lineWidth = isFoul ? 4 : 3;
            g.circle(x, y, r * pulse);
            g.stroke();

            if (badges[i]?.isValid) {
                badges[i].setPosition(x, y + r + 18, 0);
            }
        }
    }

    /** Distance along polyline `pts` to first circle intersection of radius `sumR`, or Infinity on miss. */
    private _pathHitDistance(pts: { x: number; y: number }[], cx: number, cy: number, sumR: number): number {
        let traveled = 0;
        const r2 = sumR * sumR;
        for (let i = 0; i < pts.length - 1; i++) {
            const ax = pts[i].x;
            const ay = pts[i].y;
            const dx = pts[i + 1].x - ax;
            const dy = pts[i + 1].y - ay;
            const segLen = Math.hypot(dx, dy);
            if (segLen < 0.001) continue;
            const ux = dx / segLen;
            const uy = dy / segLen;
            const fx = ax - cx;
            const fy = ay - cy;
            const b = fx * ux + fy * uy;
            const c = fx * fx + fy * fy - r2;
            if (c <= 0) return traveled;
            const disc = b * b - c;
            if (disc >= 0) {
                const t = -b - Math.sqrt(disc);
                if (t >= -1e-2 && t <= segLen + 1e-2) return traveled + Math.max(0, t);
            }
            traveled += segLen;
        }
        return Number.POSITIVE_INFINITY;
    }
}
