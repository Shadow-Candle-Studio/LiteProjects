import { Color, Component, Graphics, Node, UITransform, _decorator } from 'cc';
import type { GameLogic } from '../GameLogic';
import { CoinController } from '../CoinController';

const { ccclass } = _decorator;

interface CircleOccluder {
    x: number;
    y: number;
    r: number;
    kind: 'coin' | 'blocker';
}

interface RayHit {
    x: number;
    y: number;
    dist: number;
    kind: 'wall' | 'coin' | 'blocker';
}

/**
 * Scratch-style 2D Raycasting overlay for CoinDuel2D:
 *  - Casts real 2D rays from the active shooter coin against the table walls,
 *    stone blockers, and other coins.
 *  - Renders a crisp lit visibility polygon, hard geometric shadow wedges behind
 *    obstacles/coins, and a focused Scratch raycast beam fan with hit-point dots
 *    while aiming.
 */
@ccclass('RaycastOverlay')
export class RaycastOverlay extends Component {
    private _gl: GameLogic | null = null;
    private _gfx: Graphics | null = null;

    /** Number of rays for the 360° visibility fan. */
    private static readonly FULL_RAYS = 108;
    /** Number of crisp visible rays in the focused aim cone while dragging. */
    private static readonly AIM_FAN_RAYS = 21;
    /** Half-angle (radians) of the focused Scratch aim cone (~20°). */
    private static readonly AIM_CONE_HALF = (20 * Math.PI) / 180;

    public static attach(gl: GameLogic): RaycastOverlay | null {
        const coinGroup = gl.coinGroup;
        const parent = coinGroup?.parent;
        if (!coinGroup || !parent) return null;

        let node = parent.getChildByName('RaycastOverlay');
        if (!node) {
            node = new Node('RaycastOverlay');
            node.layer = coinGroup.layer;
            parent.addChild(node);
            node.setPosition(0, 0, 0);
            node.addComponent(UITransform).setContentSize(gl.tableWidth, gl.tableHeight);
            node.addComponent(Graphics);
        }
        // Sit right beneath CoinGroup so rays & shadows lie cleanly on the felt under coins/blockers.
        const coinIdx = coinGroup.getSiblingIndex();
        if (node.getSiblingIndex() > coinIdx) {
            node.setSiblingIndex(coinIdx);
        }
        const comp = node.getComponent(RaycastOverlay) ?? node.addComponent(RaycastOverlay);
        comp._gl = gl;
        comp._gfx = node.getComponent(Graphics);
        return comp;
    }

    protected update(): void {
        const gl = this._gl;
        const g = this._gfx;
        if (!gl?.isValid || !g?.isValid || !gl.coinGroup?.isValid) return;

        g.clear();

        const shooter = this._findShooter(gl);
        if (!shooter) return;

        const innerW = Math.max(80, gl.tableWidth - gl.wallThickness * 2);
        const innerH = Math.max(80, gl.tableHeight - gl.wallThickness * 2);
        const hw = innerW / 2;
        const hh = innerH / 2;

        const ut = this.node.getComponent(UITransform);
        if (ut && (ut.width !== gl.tableWidth || ut.height !== gl.tableHeight)) {
            ut.setContentSize(gl.tableWidth, gl.tableHeight);
        }

        const ox = shooter.position.x;
        const oy = shooter.position.y;
        const occluders = this._collectOccluders(gl, shooter);

        // 1. Cast 360° visibility polygon (Scratch raycaster style)
        const N = RaycastOverlay.FULL_RAYS;
        const polyX = new Float32Array(N);
        const polyY = new Float32Array(N);
        for (let i = 0; i < N; i++) {
            const ang = (i / N) * Math.PI * 2;
            const hit = this._castRay(ox, oy, Math.cos(ang), Math.sin(ang), hw, hh, occluders);
            polyX[i] = hit.x;
            polyY[i] = hit.y;
        }

        // Subtle ambient dim over the felt so lit line-of-sight stands out crisply
        g.fillColor = new Color(4, 12, 14, 54);
        g.rect(-hw, -hh, innerW, innerH);
        g.fill();

        // Lit visibility polygon (line-of-sight area from the shooter)
        g.fillColor = new Color(235, 255, 232, 34);
        g.moveTo(polyX[0], polyY[0]);
        for (let i = 1; i < N; i++) {
            g.lineTo(polyX[i], polyY[i]);
        }
        g.close();
        g.fill();

        // Crisp geometric shadow wedges cast behind each blocker and coin
        const maxDiag = Math.hypot(innerW, innerH) + 80;
        g.fillColor = new Color(2, 8, 10, 96);
        for (let i = 0; i < occluders.length; i++) {
            const occ = occluders[i];
            const dx = occ.x - ox;
            const dy = occ.y - oy;
            const d = Math.hypot(dx, dy);
            if (d <= occ.r + 2) continue;
            const baseAng = Math.atan2(dy, dx);
            const halfSpread = Math.asin(Math.min(0.999, occ.r / d));
            const a1 = baseAng - halfSpread;
            const a2 = baseAng + halfSpread;
            const tDist = Math.sqrt(Math.max(1, d * d - occ.r * occ.r));
            const p1x = ox + Math.cos(a1) * tDist;
            const p1y = oy + Math.sin(a1) * tDist;
            const p2x = ox + Math.cos(a2) * tDist;
            const p2y = oy + Math.sin(a2) * tDist;
            const f1x = ox + Math.cos(a1) * maxDiag;
            const f1y = oy + Math.sin(a1) * maxDiag;
            const f2x = ox + Math.cos(a2) * maxDiag;
            const f2y = oy + Math.sin(a2) * maxDiag;

            // Clamp far shadow points to table rect so shadows stay strictly inside the walls
            const c1 = this._clampToBox(ox, oy, f1x - ox, f1y - oy, hw, hh);
            const c2 = this._clampToBox(ox, oy, f2x - ox, f2y - oy, hw, hh);

            g.moveTo(p1x, p1y);
            g.lineTo(c1.x, c1.y);
            g.lineTo(c2.x, c2.y);
            g.lineTo(p2x, p2y);
            g.close();
            g.fill();
        }

        // Subtle Scratch-style radial scan rays (every 3rd ray) when idle so the raycast feel is always alive
        const aim = gl.getAimVector();
        if (!aim.active) {
            g.lineWidth = 1;
            g.strokeColor = new Color(210, 255, 220, 26);
            for (let i = 0; i < N; i += 3) {
                g.moveTo(ox, oy);
                g.lineTo(polyX[i], polyY[i]);
            }
            g.stroke();
            return;
        }

        // 2. Focused Scratch Raycast Aim Cone (drawn live while aiming/dragging or CALC-locked)
        const aimAng = Math.atan2(aim.dirY, aim.dirX);
        const fanN = RaycastOverlay.AIM_FAN_RAYS;
        const halfCone = RaycastOverlay.AIM_CONE_HALF;
        const hits: RayHit[] = [];

        for (let i = 0; i < fanN; i++) {
            const t = (i / (fanN - 1)) * 2 - 1;
            const ang = aimAng + t * halfCone;
            hits.push(this._castRay(ox, oy, Math.cos(ang), Math.sin(ang), hw, hh, occluders));
        }

        // Translucent sight cone wedge
        g.fillColor = new Color(255, 248, 180, 28);
        g.moveTo(ox, oy);
        for (let i = 0; i < hits.length; i++) {
            g.lineTo(hits[i].x, hits[i].y);
        }
        g.close();
        g.fill();

        // Individual Scratch raycast beams (color-coded by what each ray hits!)
        for (let i = 0; i < hits.length; i++) {
            const h = hits[i];
            const isCenter = i === Math.floor(fanN / 2);
            g.lineWidth = isCenter ? 2.0 : 1.1;
            if (h.kind === 'coin') {
                g.strokeColor = new Color(92, 238, 164, isCenter ? 210 : 115);
            } else if (h.kind === 'blocker') {
                g.strokeColor = new Color(255, 118, 108, isCenter ? 195 : 95);
            } else {
                g.strokeColor = new Color(255, 236, 150, isCenter ? 185 : 72);
            }
            g.moveTo(ox, oy);
            g.lineTo(h.x, h.y);
            g.stroke();
        }

        // Crisp Scratch raycast hit-point dots where each beam terminates
        for (let i = 0; i < hits.length; i++) {
            const h = hits[i];
            const isCenter = i === Math.floor(fanN / 2);
            if (h.kind === 'coin') {
                g.fillColor = new Color(110, 255, 178, isCenter ? 245 : 190);
            } else if (h.kind === 'blocker') {
                g.fillColor = new Color(255, 110, 100, isCenter ? 240 : 185);
            } else {
                g.fillColor = new Color(255, 240, 160, isCenter ? 225 : 140);
            }
            g.circle(h.x, h.y, isCenter ? 4.2 : 2.6);
            g.fill();
        }
    }

    private _findShooter(gl: GameLogic): Node | null {
        if (gl.activeShotCoin?.isValid && gl.activeShotCoin.active) {
            return gl.activeShotCoin;
        }
        let fallback: Node | null = null;
        for (const child of gl.coinGroup.children) {
            if (!child.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl) continue;
            if (ctrl.isDragging) return child;
            if (ctrl.allowedOperation) return child;
            if (!fallback) fallback = child;
        }
        return fallback;
    }

    private _collectOccluders(gl: GameLogic, shooter: Node): CircleOccluder[] {
        const list: CircleOccluder[] = [];
        for (const b of gl.getBlockerCircles()) {
            list.push({ x: b.x, y: b.y, r: b.r, kind: 'blocker' });
        }
        const defaultR = gl.coinRadius;
        for (const child of gl.coinGroup.children) {
            if (child === shooter || !child.isValid || !child.active) continue;
            if (!child.getComponent(CoinController)) continue;
            const ut = child.getComponent(UITransform);
            const r = ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : defaultR;
            list.push({ x: child.position.x, y: child.position.y, r, kind: 'coin' });
        }
        return list;
    }

    /** Ray-vs-box and ray-vs-circles intersection (exact analytic 2D raycast). */
    private _castRay(
        ox: number,
        oy: number,
        dx: number,
        dy: number,
        hw: number,
        hh: number,
        occluders: CircleOccluder[],
    ): RayHit {
        const wallPt = this._clampToBox(ox, oy, dx, dy, hw, hh);
        let bestDist = Math.hypot(wallPt.x - ox, wallPt.y - oy);
        let bestKind: 'wall' | 'coin' | 'blocker' = 'wall';

        for (let i = 0; i < occluders.length; i++) {
            const c = occluders[i];
            const fx = ox - c.x;
            const fy = oy - c.y;
            const b = fx * dx + fy * dy;
            if (b > 0) continue; // circle is behind the ray
            const disc = b * b - (fx * fx + fy * fy - c.r * c.r);
            if (disc < 0) continue;
            const t = -b - Math.sqrt(disc);
            if (t > 0.5 && t < bestDist) {
                bestDist = t;
                bestKind = c.kind;
            }
        }

        return {
            x: ox + dx * bestDist,
            y: oy + dy * bestDist,
            dist: bestDist,
            kind: bestKind,
        };
    }

    /** Intersect ray (ox, oy) + t*(dx, dy) with inner table box [-hw, hw] × [-hh, hh]. */
    private _clampToBox(ox: number, oy: number, dx: number, dy: number, hw: number, hh: number): { x: number; y: number } {
        let tMin = 1e9;
        if (Math.abs(dx) > 1e-6) {
            const tx = ((dx > 0 ? hw : -hw) - ox) / dx;
            if (tx >= 0 && tx < tMin) tMin = tx;
        }
        if (Math.abs(dy) > 1e-6) {
            const ty = ((dy > 0 ? hh : -hh) - oy) / dy;
            if (ty >= 0 && ty < tMin) tMin = ty;
        }
        if (tMin > 1e8) tMin = 0;
        return { x: ox + dx * tMin, y: oy + dy * tMin };
    }
}
