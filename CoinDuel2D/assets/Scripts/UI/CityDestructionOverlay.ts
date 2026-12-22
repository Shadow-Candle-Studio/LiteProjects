import { Color, Component, Graphics, Node, RigidBody2D, UITransform, _decorator } from 'cc';
import type { GameLogic } from '../GameLogic';
import { CoinController } from '../CoinController';

const { ccclass } = _decorator;

interface SmokePuff {
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    age: number;
    life: number;
    kind: 'smoke' | 'darkSmoke' | 'ember' | 'debris';
}

interface Shockwave {
    x: number;
    y: number;
    maxR: number;
    age: number;
    life: number;
    fireball: boolean;
}

interface FireSpot {
    x: number;
    y: number;
    r: number;
    phase: number;
}

/**
 * High-impact satellite-city destruction layer:
 *  - Every moving coin carves a deep charred rubble trench across Shanghai,
 *    scattering shattered building chunks, flying sparks, lingering fires, and smoke plumes.
 *  - Collisions and rail slams detonate with fireball flashes, expanding shockwave rings,
 *    branched concrete fractures, flying debris, and permanent scorched craters.
 */
@ccclass('CityDestructionOverlay')
export class CityDestructionOverlay extends Component {
    private static _instance: CityDestructionOverlay | null = null;

    private _gl: GameLogic | null = null;
    private _scarGfx: Graphics | null = null;
    private _fxGfx: Graphics | null = null;

    private _lastPos = new Map<Node, { x: number; y: number }>();
    private _puffs: SmokePuff[] = [];
    private _waves: Shockwave[] = [];
    private _fires: FireSpot[] = [];
    private _stampCount = 0;
    private _time = 0;

    private static readonly MAX_STAMPS = 1800;
    private static readonly MAX_FIRES = 42;
    private static readonly STEP_PX = 6;
    private static readonly MIN_SPEED_PX = 30;

    public static get instance(): CityDestructionOverlay | null {
        return CityDestructionOverlay._instance?.isValid ? CityDestructionOverlay._instance : null;
    }

    public static attach(gl: GameLogic): CityDestructionOverlay | null {
        const coinGroup = gl.coinGroup;
        const parent = coinGroup?.parent;
        if (!coinGroup || !parent) return null;

        let node = parent.getChildByName('CityDestructionOverlay');
        if (!node) {
            node = new Node('CityDestructionOverlay');
            node.layer = 1; // WORLD (same as TableDress / Walls / Coins)
            parent.addChild(node);
            node.setPosition(coinGroup.position);
            node.addComponent(UITransform).setContentSize(gl.tableWidth, gl.tableHeight);
            node.addComponent(Graphics);
        }

        // Permanent scars sit right beneath CoinGroup on the Shanghai satellite map.
        const coinIdx = coinGroup.getSiblingIndex();
        if (node.getSiblingIndex() > coinIdx) {
            node.setSiblingIndex(coinIdx);
        }

        // Live explosion FX (fireballs, shockwaves, flying rubble, smoke) sit ABOVE CoinGroup!
        let fxNode = parent.getChildByName('CityLiveFxLayer');
        if (!fxNode) {
            fxNode = new Node('CityLiveFxLayer');
            fxNode.layer = 1;
            parent.addChild(fxNode);
            fxNode.setPosition(coinGroup.position);
            fxNode.addComponent(UITransform).setContentSize(gl.tableWidth, gl.tableHeight);
            fxNode.addComponent(Graphics);
        }
        const afterCoinsIdx = coinGroup.getSiblingIndex() + 1;
        if (fxNode.getSiblingIndex() < afterCoinsIdx) {
            fxNode.setSiblingIndex(afterCoinsIdx);
        }

        const comp = node.getComponent(CityDestructionOverlay) ?? node.addComponent(CityDestructionOverlay);
        comp._gl = gl;
        comp._scarGfx = node.getComponent(Graphics);
        comp._fxGfx = fxNode.getComponent(Graphics);
        CityDestructionOverlay._instance = comp;
        return comp;
    }

    protected onDestroy(): void {
        if (CityDestructionOverlay._instance === this) CityDestructionOverlay._instance = null;
        this._lastPos.clear();
        this._puffs.length = 0;
        this._waves.length = 0;
        this._fires.length = 0;
        this._gl = null;
    }

    /** Wipe all destruction scars, fires, shockwaves, and smoke for a fresh round. */
    public clear(): void {
        this._scarGfx?.clear();
        this._fxGfx?.clear();
        this._lastPos.clear();
        this._puffs.length = 0;
        this._waves.length = 0;
        this._fires.length = 0;
        this._stampCount = 0;
    }

    /** Detonate a high-impact blast crater with fireball, shockwave, fractures, debris & live fires. */
    public stampCrater(x: number, y: number, strength: number = 0.7): void {
        const g = this._scarGfx;
        if (!g?.isValid) return;

        const eff = Math.min(1.5, Math.max(0.3, strength));
        const r = 24 + eff * 34;

        // Live fireball + expanding shockwave ring
        this._waves.push({
            x,
            y,
            maxR: r * (2.2 + eff * 0.6),
            age: 0,
            life: 0.34 + eff * 0.14,
            fireball: true,
        });
        if (eff >= 0.9) {
            // Double shockwave on mega hits / finishers
            this._waves.push({
                x,
                y,
                maxR: r * 3.2,
                age: -0.05,
                life: 0.48,
                fireball: false,
            });
        }

        if (this._stampCount < CityDestructionOverlay.MAX_STAMPS) {
            this._stampCount += 8;

            // 1. Wide black blast soot halo
            g.fillColor = new Color(10, 8, 8, 155);
            g.circle(x, y, r * 1.55);
            g.fill();

            // 2. Jagged shattered concrete rim
            g.fillColor = new Color(76, 68, 60, 200);
            const rimPts = 12;
            for (let i = 0; i < rimPts; i++) {
                const a = (i / rimPts) * Math.PI * 2;
                const rr = r * (0.88 + (i % 2 === 0 ? 0.24 : -0.08) + Math.random() * 0.12);
                const px = x + Math.cos(a) * rr;
                const py = y + Math.sin(a) * rr;
                if (i === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.close();
            g.fill();

            // 3. Deep charred crater pit
            g.fillColor = new Color(16, 12, 12, 238);
            g.circle(x, y, r * 0.68);
            g.fill();

            // 4. Molten scorch ring inside pit
            g.strokeColor = new Color(255, 96, 24, 175);
            g.lineWidth = 2.4;
            g.circle(x, y, r * 0.46);
            g.stroke();

            // 5. Branched radial city-block fracture cracks
            g.strokeColor = new Color(12, 10, 10, 220);
            g.lineWidth = 2.2;
            const cracks = Math.round(7 + eff * 5);
            for (let i = 0; i < cracks; i++) {
                const ang = (i / cracks) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
                const len1 = r * (1.1 + Math.random() * 0.5);
                const mx = x + Math.cos(ang) * len1;
                const my = y + Math.sin(ang) * len1;
                g.moveTo(x + Math.cos(ang) * r * 0.4, y + Math.sin(ang) * r * 0.4);
                g.lineTo(mx, my);
                const ang2 = ang + (Math.random() - 0.5) * 0.7;
                const len2 = r * (0.55 + Math.random() * 0.55);
                g.lineTo(mx + Math.cos(ang2) * len2, my + Math.sin(ang2) * len2);
            }
            g.stroke();

            // 6. Scattered concrete rubble chunks around blast zone
            g.fillColor = new Color(108, 100, 92, 225);
            const chunks = Math.round(6 + eff * 6);
            for (let i = 0; i < chunks; i++) {
                const a = Math.random() * Math.PI * 2;
                const d = r * (0.85 + Math.random() * 0.95);
                const s = 3 + Math.random() * 4.5;
                g.rect(x + Math.cos(a) * d - s * 0.5, y + Math.sin(a) * d - s * 0.5, s, s * 0.78);
            }
            g.fill();
        }

        // 7. Plant 1–2 lingering live fires inside the crater
        const fireCount = eff >= 0.85 ? 2 : 1;
        for (let i = 0; i < fireCount; i++) {
            this._addFire(
                x + (Math.random() - 0.5) * r * 0.75,
                y + (Math.random() - 0.5) * r * 0.75,
                4.5 + eff * 3.5,
            );
        }

        // 8. Burst of flying building debris, glowing sparks, and billowing smoke plumes
        const burstN = Math.min(22, Math.round(10 + eff * 10));
        for (let i = 0; i < burstN; i++) {
            const a = Math.random() * Math.PI * 2;
            const kind: SmokePuff['kind'] = i < 5 ? 'debris' : i < 11 ? 'ember' : i % 2 === 0 ? 'darkSmoke' : 'smoke';
            const spd = kind === 'debris'
                ? 85 + Math.random() * 140
                : kind === 'ember'
                    ? 55 + Math.random() * 110
                    : 18 + Math.random() * 45;
            this._spawnPuff(
                x + (Math.random() - 0.5) * r * 0.5,
                y + (Math.random() - 0.5) * r * 0.5,
                Math.cos(a) * spd,
                Math.sin(a) * spd + (kind === 'smoke' || kind === 'darkSmoke' ? 22 : 0),
                kind === 'debris' ? 4.5 + Math.random() * 3.5 : kind === 'ember' ? 3 + Math.random() * 2.5 : 10 + Math.random() * 14,
                kind === 'debris' ? 0.35 + Math.random() * 0.25 : 0.6 + Math.random() * 0.65,
                kind,
            );
        }
    }

    protected update(dt: number): void {
        const gl = this._gl;
        if (!gl?.isValid || !gl.coinGroup?.isValid) return;
        this._time += dt;

        const rBase = gl.coinRadius;
        const safeDt = Math.max(0.004, Math.min(0.1, dt));

        for (const child of gl.coinGroup.children) {
            if (!child?.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl || ctrl.isDragging || ctrl.isKnockingOut) {
                this._lastPos.delete(child);
                continue;
            }
            const rb = child.getComponent(RigidBody2D);
            if (!rb) continue;

            const cx = child.position.x;
            const cy = child.position.y;
            const prev = this._lastPos.get(child);
            if (!prev) {
                this._lastPos.set(child, { x: cx, y: cy });
                continue;
            }

            const dx = cx - prev.x;
            const dy = cy - prev.y;
            const dist = Math.hypot(dx, dy);
            const pxPerSec = dist / safeDt;

            if (dist < CityDestructionOverlay.STEP_PX) {
                if (rb.linearVelocity.length() < gl.speedThreshold * 1.5) {
                    this._lastPos.set(child, { x: cx, y: cy });
                }
                continue;
            }

            if (dist > 180) {
                this._lastPos.set(child, { x: cx, y: cy });
                continue;
            }

            if (pxPerSec < CityDestructionOverlay.MIN_SPEED_PX) {
                this._lastPos.set(child, { x: cx, y: cy });
                continue;
            }

            const intensity = Math.min(1, pxPerSec / 900);
            this._carveSegment(prev.x, prev.y, cx, cy, rBase, intensity);
            this._lastPos.set(child, { x: cx, y: cy });
        }

        this._tickLiveFx(dt);
    }

    private _carveSegment(
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        coinRadius: number,
        intensity: number,
    ): void {
        const g = this._scarGfx;
        if (!g?.isValid || this._stampCount >= CityDestructionOverlay.MAX_STAMPS) return;
        this._stampCount++;

        const trenchW = coinRadius * (1.15 + intensity * 0.6);
        const coreW = trenchW * 0.58;

        // Wide charred destruction swath
        g.strokeColor = new Color(18, 14, 14, Math.round(135 + intensity * 80));
        g.lineWidth = trenchW;
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        g.stroke();

        // Deep black scorched inner trench
        g.strokeColor = new Color(8, 6, 6, Math.round(175 + intensity * 65));
        g.lineWidth = coreW;
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        g.stroke();

        // Glowing molten streak inside fast trails
        if (intensity > 0.32) {
            g.strokeColor = new Color(255, 118, 28, Math.round(85 + intensity * 120));
            g.lineWidth = Math.max(2, coreW * 0.28);
            g.moveTo(x0, y0);
            g.lineTo(x1, y1);
            g.stroke();
        }

        // Shattered concrete rubble chunks kicked along both edges of the trench
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.max(1, Math.hypot(dx, dy));
        const nx = -dy / len;
        const ny = dx / len;
        for (let s = -1; s <= 1; s += 2) {
            if (Math.random() > 0.65) continue;
            const off = trenchW * (0.48 + Math.random() * 0.38) * s;
            const sz = 2.6 + Math.random() * 3.4;
            g.fillColor = s > 0 ? new Color(96, 90, 84, 215) : new Color(54, 48, 44, 215);
            g.rect(x1 + nx * off - sz * 0.5, y1 + ny * off - sz * 0.5, sz, sz * 0.8);
            g.fill();
        }

        // Occasional lingering fire spot left behind by high-speed coins
        if (intensity > 0.5 && Math.random() < 0.08) {
            this._addFire(x1 + (Math.random() - 0.5) * coreW, y1 + (Math.random() - 0.5) * coreW, 3.8 + intensity * 2.5);
        }

        // Flying rubble / sparks / smoke behind moving coins
        if (Math.random() < 0.45 + intensity * 0.45) {
            const side = Math.random() < 0.5 ? 1 : -1;
            const kind: SmokePuff['kind'] = intensity > 0.48 && Math.random() < 0.3
                ? 'ember'
                : intensity > 0.4 && Math.random() < 0.25
                    ? 'debris'
                    : Math.random() < 0.5 ? 'darkSmoke' : 'smoke';
            this._spawnPuff(
                x1 + (Math.random() - 0.5) * coreW,
                y1 + (Math.random() - 0.5) * coreW,
                nx * side * (16 + Math.random() * 36) - (dx / len) * 18,
                ny * side * (16 + Math.random() * 36) + (kind === 'smoke' || kind === 'darkSmoke' ? 20 : 0),
                kind === 'debris' ? 3.5 + Math.random() * 2.5 : kind === 'ember' ? 2.8 + Math.random() * 2 : 7 + intensity * 10,
                0.45 + Math.random() * 0.45,
                kind,
            );
        }
    }

    private _addFire(x: number, y: number, r: number): void {
        if (this._fires.length >= CityDestructionOverlay.MAX_FIRES) {
            this._fires.shift();
        }
        this._fires.push({ x, y, r, phase: Math.random() * Math.PI * 2 });
    }

    private _spawnPuff(
        x: number,
        y: number,
        vx: number,
        vy: number,
        r: number,
        life: number,
        kind: SmokePuff['kind'],
    ): void {
        if (this._puffs.length >= 110) return;
        this._puffs.push({ x, y, vx, vy, r, age: 0, life, kind });
    }

    private _tickLiveFx(dt: number): void {
        const g = this._fxGfx;
        if (!g?.isValid) return;
        g.clear();

        // 1. Lingering flickering fires burning in the ruined city blocks
        for (let i = 0; i < this._fires.length; i++) {
            const f = this._fires[i];
            const flick = 0.78 + 0.34 * Math.sin(this._time * 16 + f.phase);
            const rr = f.r * flick;
            // Warm orange flame aura
            g.fillColor = new Color(255, 92, 18, 125);
            g.circle(f.x, f.y, rr * 1.65);
            g.fill();
            // Bright flame core
            g.fillColor = new Color(255, 198, 52, 225);
            g.circle(f.x, f.y + rr * 0.25, rr * 0.78);
            g.fill();
            // Occasional wisp of smoke rising from burning ruins
            if (Math.random() < dt * 2.2) {
                this._spawnPuff(f.x, f.y + rr, (Math.random() - 0.5) * 10, 20 + Math.random() * 14, 6 + Math.random() * 5, 0.75, 'darkSmoke');
            }
        }

        // 2. Expanding fireball & shockwave rings
        for (let i = this._waves.length - 1; i >= 0; i--) {
            const w = this._waves[i];
            w.age += dt;
            if (w.age < 0) continue;
            if (w.age >= w.life) {
                this._waves.splice(i, 1);
                continue;
            }
            const t = w.age / w.life;
            const ease = 1 - (1 - t) * (1 - t);
            const curR = 8 + w.maxR * ease;

            // Fireball flash during the first 45% of the detonation
            if (w.fireball && t < 0.45) {
                const ft = 1 - t / 0.45;
                g.fillColor = new Color(255, 120, 26, Math.round(ft * 210));
                g.circle(w.x, w.y, curR * 0.52);
                g.fill();
                g.fillColor = new Color(255, 248, 210, Math.round(ft * 240));
                g.circle(w.x, w.y, curR * 0.26);
                g.fill();
            }

            // Crisp expanding blast shockwave ring
            g.strokeColor = new Color(255, Math.round(220 - t * 120), Math.round(130 - t * 100), Math.round((1 - t) * 230));
            g.lineWidth = Math.max(1.5, (1 - t) * 7.5);
            g.circle(w.x, w.y, curR);
            g.stroke();
        }

        // 3. Flying debris, sparks, and billowing dual-tone smoke
        for (let i = this._puffs.length - 1; i >= 0; i--) {
            const p = this._puffs[i];
            p.age += dt;
            if (p.age >= p.life) {
                this._puffs.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            if (p.kind === 'debris' || p.kind === 'ember') {
                p.vx *= 0.94;
                p.vy *= 0.94;
            }
            const t = p.age / p.life;
            const inv = 1 - t;

            if (p.kind === 'debris') {
                const s = Math.max(1.8, p.r * (0.7 + inv * 0.4));
                g.fillColor = new Color(96, 88, 82, Math.round(inv * 240));
                g.rect(p.x - s * 0.5, p.y - s * 0.5, s, s * 0.8);
                g.fill();
            } else if (p.kind === 'ember') {
                g.fillColor = new Color(255, Math.round(205 - t * 140), 36, Math.round(inv * 245));
                g.circle(p.x, p.y, Math.max(1.2, p.r * inv));
                g.fill();
            } else if (p.kind === 'darkSmoke') {
                g.fillColor = new Color(28, 26, 26, Math.round(inv * 150));
                g.circle(p.x, p.y, p.r * (0.7 + t * 1.45));
                g.fill();
            } else {
                g.fillColor = new Color(94, 90, 86, Math.round(inv * 125));
                g.circle(p.x, p.y, p.r * (0.65 + t * 1.55));
                g.fill();
            }
        }
    }
}
