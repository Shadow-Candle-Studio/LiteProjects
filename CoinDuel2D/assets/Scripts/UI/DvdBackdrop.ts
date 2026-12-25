import { Color, Component, ERigidBody2DType, Graphics, Label, Node, RigidBody2D, UITransform, Vec2, _decorator } from 'cc';
import { CoinController } from '../CoinController';
import type { GameLogic } from '../GameLogic';
import { SoundManager } from '../SoundManager';
import { Haptics } from './Haptics';

const { ccclass } = _decorator;

/** Exact match to LadderManager RING_COLORS (0=Red, 1=Blue, 2=Green, 3=Gold). */
const DVD_COLORS = [
    new Color(255, 92, 92, 255),   // 0: Red
    new Color(92, 168, 255, 255),  // 1: Blue
    new Color(110, 220, 120, 255), // 2: Green
    new Color(255, 205, 70, 255),  // 3: Gold
];

/**
 * Bouncing DVD logo over the play table image:
 *  - Glides diagonally across the table and switches between the exact 4 coin colors
 *    on every wall bounce.
 *  - Whenever the DVD logo's color matches a coin's color (or Gold in Campaign mode),
 *    colliding with that coin PHYSICALLY PUSHES the coin across the table!
 *  - Still triggers a "CORNER HIT!" burst whenever it nails a corner.
 */
@ccclass('DvdBackdrop')
export class DvdBackdrop extends Component {
    private static _instance: DvdBackdrop | null = null;
    private static _pendingGl: GameLogic | null = null;
    private static _active: boolean = false;

    private _innerW: number = 1152;
    private _innerH: number = 592;
    private _coinGroup: Node | null = null;
    private _gl: GameLogic | null = null;

    private _fxGfx: Graphics | null = null;
    private _logoNode: Node | null = null;
    private _logoGfx: Graphics | null = null;
    private _dvdLbl: Label | null = null;
    private _videoLbl: Label | null = null;
    private _matchLbl: Label | null = null;
    private _cornerLbl: Label | null = null;
    private _pulseTime: number = 0;

    private _x: number = 0;
    private _y: number = 0;
    private _vx: number = 185;
    private _vy: number = 142;
    private _colorIdx: number = 0;
    private _cornerHits: number = 0;
    private _cornerFlash: number = 0;
    private _cornerPosX: number = 0;
    private _cornerPosY: number = 0;
    private _pushCooldown = new Map<Node, number>();
    private _pushPulse: number = 0;
    private _deflectedShotCoin: Node | null = null;

    private static readonly LOGO_W = 148;
    private static readonly LOGO_H = 74;

    public setBounds(innerW: number, innerH: number): void {
        this._innerW = Math.max(200, innerW);
        this._innerH = Math.max(140, innerH);
        const ut = this.node.getComponent(UITransform);
        if (ut) ut.setContentSize(this._innerW, this._innerH);
    }

    public static setGameLogic(gl: GameLogic): void {
        DvdBackdrop._pendingGl = gl;
        if (DvdBackdrop._instance?.isValid) {
            DvdBackdrop._instance._gl = gl;
        }
    }

    /** Enable or disable the bouncing DVD logo (disabled on Campaign Stages 1–2, active on Stage 3+ & Ladder). */
    public static setActive(active: boolean): void {
        DvdBackdrop._active = active;
        const inst = DvdBackdrop._instance;
        if (!inst?.isValid) return;
        if (inst._logoNode?.isValid) inst._logoNode.active = active;
        if (!active) {
            inst._fxGfx?.clear();
            if (inst._cornerLbl?.node?.isValid) inst._cornerLbl.node.active = false;
        }
    }

    public setCoinGroup(coinGroup: Node | null): void {
        this._coinGroup = coinGroup;
    }

    protected onLoad(): void {
        DvdBackdrop._instance = this;
        if (DvdBackdrop._pendingGl?.isValid) {
            this._gl = DvdBackdrop._pendingGl;
        }
        this._fxGfx = this.node.getComponent(Graphics) ?? this.node.addComponent(Graphics);

        this._x = (Math.random() - 0.5) * 260;
        this._y = (Math.random() - 0.5) * 140;
        this._vx = Math.random() < 0.5 ? 185 : -185;
        this._vy = Math.random() < 0.5 ? 142 : -142;
        this._colorIdx = Math.floor(Math.random() * DVD_COLORS.length);

        const logo = new Node('DvdLogo');
        logo.layer = this.node.layer;
        this.node.addChild(logo);
        logo.addComponent(UITransform).setContentSize(DvdBackdrop.LOGO_W, DvdBackdrop.LOGO_H);
        this._logoGfx = logo.addComponent(Graphics);

        const dvdNode = new Node('DvdText');
        dvdNode.layer = this.node.layer;
        logo.addChild(dvdNode);
        dvdNode.setPosition(0, 12, 0);
        dvdNode.addComponent(UITransform).setContentSize(DvdBackdrop.LOGO_W, 44);
        const dvd = dvdNode.addComponent(Label);
        dvd.useSystemFont = true;
        dvd.fontFamily = 'Arial Black, Arial';
        dvd.fontSize = 30;
        dvd.lineHeight = 36;
        dvd.isBold = true;
        dvd.isItalic = true;
        dvd.enableOutline = true;
        dvd.outlineColor = new Color(16, 18, 24, 235);
        dvd.outlineWidth = 3;
        dvd.horizontalAlign = Label.HorizontalAlign.CENTER;
        dvd.verticalAlign = Label.VerticalAlign.CENTER;
        dvd.string = 'BOUNCE';
        this._dvdLbl = dvd;

        const vidNode = new Node('VideoText');
        vidNode.layer = this.node.layer;
        logo.addChild(vidNode);
        vidNode.setPosition(0, -18, 0);
        vidNode.addComponent(UITransform).setContentSize(DvdBackdrop.LOGO_W, 18);
        const vid = vidNode.addComponent(Label);
        vid.useSystemFont = true;
        vid.fontFamily = 'Arial';
        vid.fontSize = 11;
        vid.lineHeight = 14;
        vid.isBold = true;
        vid.horizontalAlign = Label.HorizontalAlign.CENTER;
        vid.verticalAlign = Label.VerticalAlign.CENTER;
        vid.string = 'M E M E';
        this._videoLbl = vid;

        // Crisp "PUSH!" cue above the DVD logo whenever its color matches your active coin
        const matchNode = new Node('DvdMatchTag');
        matchNode.layer = this.node.layer;
        logo.addChild(matchNode);
        matchNode.setPosition(0, 44, 0);
        matchNode.addComponent(UITransform).setContentSize(110, 22);
        const ml = matchNode.addComponent(Label);
        ml.useSystemFont = true;
        ml.fontFamily = 'Arial';
        ml.fontSize = 15;
        ml.lineHeight = 18;
        ml.isBold = true;
        ml.enableOutline = true;
        ml.outlineColor = new Color(16, 18, 24, 240);
        ml.outlineWidth = 3;
        ml.horizontalAlign = Label.HorizontalAlign.CENTER;
        ml.verticalAlign = Label.VerticalAlign.CENTER;
        ml.color = new Color(255, 232, 92, 255);
        ml.string = 'PUSH!';
        matchNode.active = false;
        this._matchLbl = ml;

        const cNode = new Node('CornerHitText');
        cNode.layer = this.node.layer;
        this.node.addChild(cNode);
        cNode.addComponent(UITransform).setContentSize(260, 36);
        const cl = cNode.addComponent(Label);
        cl.useSystemFont = true;
        cl.fontFamily = 'Arial';
        cl.fontSize = 24;
        cl.lineHeight = 28;
        cl.isBold = true;
        cl.enableOutline = true;
        cl.outlineColor = new Color(16, 18, 24, 240);
        cl.outlineWidth = 3;
        cl.horizontalAlign = Label.HorizontalAlign.CENTER;
        cl.verticalAlign = Label.VerticalAlign.CENTER;
        cl.color = new Color(255, 236, 92, 255);
        cl.string = '';
        cNode.active = false;
        this._cornerLbl = cl;

        this._logoNode = logo;
        this._logoNode.active = DvdBackdrop._active;
        this._paintLogo();
    }

    protected onDestroy(): void {
        if (DvdBackdrop._instance === this) DvdBackdrop._instance = null;
        if (DvdBackdrop._pendingGl === this._gl) DvdBackdrop._pendingGl = null;
        this._pushCooldown.clear();
        this._coinGroup = null;
        this._gl = null;
    }

    protected update(dt: number): void {
        if (!DvdBackdrop._active) return;
        const safeDt = Math.min(dt, 0.05);
        this._pulseTime += safeDt;
        const halfW = Math.max(10, this._innerW / 2 - DvdBackdrop.LOGO_W / 2 - 4);
        const halfH = Math.max(10, this._innerH / 2 - DvdBackdrop.LOGO_H / 2 - 4);

        this._x += this._vx * safeDt;
        this._y += this._vy * safeDt;

        let hitX = false;
        let hitY = false;

        if (this._x >= halfW) {
            this._x = halfW;
            this._vx = -Math.abs(this._vx);
            hitX = true;
        } else if (this._x <= -halfW) {
            this._x = -halfW;
            this._vx = Math.abs(this._vx);
            hitX = true;
        }

        if (this._y >= halfH) {
            this._y = halfH;
            this._vy = -Math.abs(this._vy);
            hitY = true;
        } else if (this._y <= -halfH) {
            this._y = -halfH;
            this._vy = Math.abs(this._vy);
            hitY = true;
        }

        if (hitX || hitY) {
            this._pickNextColor();
            this._paintLogo();

            const nearCorner = (hitX && Math.abs(Math.abs(this._y) - halfH) <= 14)
                || (hitY && Math.abs(Math.abs(this._x) - halfW) <= 14);
            if (nearCorner) {
                this._cornerHits++;
                this._cornerFlash = 1.0;
                this._cornerPosX = this._x > 0 ? this._innerW / 2 - 12 : -this._innerW / 2 + 12;
                this._cornerPosY = this._y > 0 ? this._innerH / 2 - 12 : -this._innerH / 2 + 12;
                if (this._cornerLbl?.node?.isValid) {
                    this._cornerLbl.node.active = true;
                    this._cornerLbl.node.setPosition(this._x * 0.55, this._y * 0.55, 0);
                    this._cornerLbl.string = this._cornerHits > 1
                        ? `CORNER HIT! ×${this._cornerHits}`
                        : 'CORNER HIT!';
                }
            }
        }

        // Push any coin whose color matches the DVD logo's current color!
        this._pushMatchingCoins(safeDt);

        const matchingActive = this._isMatchingActiveCoin();
        if (this._matchLbl?.node?.isValid) {
            this._matchLbl.node.active = matchingActive;
        }

        if (this._logoNode?.isValid) {
            this._logoNode.setPosition(this._x, this._y, 0);
            if (this._pushPulse > 0) {
                this._pushPulse = Math.max(0, this._pushPulse - safeDt * 5);
                const s = 1 + this._pushPulse * 0.16;
                this._logoNode.setScale(s, s, 1);
            } else if (matchingActive) {
                const s = 1 + 0.045 * Math.sin(this._pulseTime * 9);
                this._logoNode.setScale(s, s, 1);
            } else {
                this._logoNode.setScale(1, 1, 1);
            }
        }

        if (this._cornerFlash > 0) {
            this._cornerFlash = Math.max(0, this._cornerFlash - safeDt * 1.1);
            this._drawCornerFx();
            if (this._cornerFlash <= 0 && this._cornerLbl?.node?.isValid) {
                this._cornerLbl.node.active = false;
            }
        } else if (this._fxGfx?.isValid) {
            this._fxGfx.clear();
        }
    }

    /** True when the DVD logo's current color matches the player's active coin (and not currently dragging). */
    private _isMatchingActiveCoin(): boolean {
        if (!this._coinGroup?.isValid) return false;
        const activeShot = this._gl?.activeShotCoin ?? null;
        for (const coin of this._coinGroup.children) {
            if (!coin?.isValid || !coin.active) continue;
            const ctrl = coin.getComponent(CoinController);
            if (!ctrl) continue;
            if (ctrl.isDragging) return false;
            const isPlayerCoin = coin === activeShot || ctrl.allowedOperation;
            if (!isPlayerCoin) continue;
            const idx = (coin as unknown as { __dvdColorIndex?: number }).__dvdColorIndex;
            if (typeof idx === 'number' ? idx === this._colorIdx : this._colorIdx === 3) {
                return true;
            }
        }
        return false;
    }

    /** Cycle cleanly through colors present on the board (or all 4 coin colors). */
    private _pickNextColor(): void {
        const present = new Set<number>();
        if (this._coinGroup?.isValid) {
            for (const c of this._coinGroup.children) {
                if (!c?.isValid || !c.active) continue;
                const idx = (c as unknown as { __dvdColorIndex?: number }).__dvdColorIndex;
                if (typeof idx === 'number') present.add(idx);
            }
        }
        const pool = present.size >= 2
            ? Array.from(present).filter((i) => i !== this._colorIdx)
            : [0, 1, 2, 3].filter((i) => i !== this._colorIdx);
        this._colorIdx = pool[Math.floor(Math.random() * pool.length)] ?? ((this._colorIdx + 1) % DVD_COLORS.length);
    }

    /**
     * DVD push rules:
     *  - During WAITING_PLAYER: gently relocates any matching-color coin (changes positions,
     *    never causes a win/foul).
     *  - During flight BEFORE first coin hit: can deflect ONLY the active flying shooter coin
     *    if its color matches (indirectly altering aim so the shot may miss or foul).
     *  - Once a shot has hit a coin (or is settling / ended): NEVER pushes anything so it
     *    can NEVER interrupt a win or block settling.
     */
    private _pushMatchingCoins(dt: number): void {
        if (!this._coinGroup?.isValid) return;

        for (const [node, t] of this._pushCooldown) {
            const nt = t - dt;
            if (nt <= 0 || !node.isValid) this._pushCooldown.delete(node);
            else this._pushCooldown.set(node, nt);
        }

        const gl = this._gl;
        if (!gl?.isValid || gl.inputLocked || gl.isAwaitingTapRewind) return;
        const waiting = gl.isWaitingPlayer;
        const animating = gl.isAnimating;
        if (!waiting && !animating) return;
        const activeShot = gl.activeShotCoin ?? null;

        // Never interrupt while the player is actively aiming/dragging a coin.
        for (const c of this._coinGroup.children) {
            if (c?.isValid && c.active && c.getComponent(CoinController)?.isDragging) {
                return;
            }
        }

        if (waiting) {
            this._deflectedShotCoin = null;
        } else {
            // Shot already hit a coin, or already deflected once this shot -> hands off!
            // Prevents DVD from repeatedly kicking a slowing coin and trapping the game in ANIMATING.
            if (!activeShot?.isValid || activeShot === this._deflectedShotCoin
                || gl.coinHitCount > 0 || gl.ladderHitCoins.length > 0) {
                return;
            }
            const shotRb = activeShot.getComponent(RigidBody2D);
            if (!shotRb) return;
            const sv = shotRb.linearVelocity;
            if (Math.hypot(sv.x, sv.y) < 3.0) {
                return;
            }
        }

        const halfLogoW = DvdBackdrop.LOGO_W * 0.48;
        const halfLogoH = DvdBackdrop.LOGO_H * 0.48;
        const dvdSpeed = Math.max(1, Math.hypot(this._vx, this._vy));
        const dirX = this._vx / dvdSpeed;
        const dirY = this._vy / dvdSpeed;

        for (const coin of this._coinGroup.children) {
            if (!coin?.isValid || !coin.active) continue;
            // Mid-flight before hit: only deflect the flying shooter coin, never bump unrelated coins into a phantom foul.
            if (!waiting && coin !== activeShot) continue;
            if (this._pushCooldown.has(coin)) continue;
            const ctrl = coin.getComponent(CoinController);
            if (!ctrl || ctrl.isDragging || ctrl.isKnockingOut) continue;
            const rb = coin.getComponent(RigidBody2D);
            if (!rb || rb.type !== ERigidBody2DType.Dynamic) continue;

            const coinColor = (coin as unknown as { __dvdColorIndex?: number }).__dvdColorIndex;
            const matches = typeof coinColor === 'number'
                ? coinColor === this._colorIdx
                : (this._colorIdx === 3 && (ctrl.allowedOperation || coin === activeShot));
            if (!matches) continue;

            const ut = coin.getComponent(UITransform);
            const r = ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : 24;
            const dx = coin.position.x - this._x;
            const dy = coin.position.y - this._y;
            if (Math.abs(dx) > halfLogoW + r || Math.abs(dy) > halfLogoH + r) continue;

            const dist = Math.max(1, Math.hypot(dx, dy));
            const pushX = dirX * 0.72 + (dx / dist) * 0.28;
            const pushY = dirY * 0.72 + (dy / dist) * 0.28;
            const pLen = Math.max(0.001, Math.hypot(pushX, pushY));
            const mass = Math.max(0.01, rb.getMass());
            // Waiting: gentle relocation nudge so the coin remains easy to grab & drag.
            // Mid-flight: crisp one-time trajectory deflection!
            const shoveSpeed = waiting ? 135 : 300;
            rb.applyLinearImpulseToCenter(
                new Vec2((pushX / pLen) * shoveSpeed * mass, (pushY / pLen) * shoveSpeed * mass),
                true,
            );

            if (!waiting) this._deflectedShotCoin = coin;
            this._pushCooldown.set(coin, waiting ? 1.15 : 0.8);
            this._pushPulse = 1.0;
            Haptics.tap();
            SoundManager.instance?.playCollisionWall();
        }
    }

    private _drawCornerFx(): void {
        const g = this._fxGfx;
        if (!g?.isValid) return;
        g.clear();
        if (this._cornerFlash <= 0) return;

        const t = 1 - this._cornerFlash;
        const c = DVD_COLORS[this._colorIdx];
        g.strokeColor = new Color(c.r, c.g, c.b, Math.round(this._cornerFlash * 235));
        g.lineWidth = 4.5 * this._cornerFlash + 1.5;
        g.circle(this._cornerPosX, this._cornerPosY, 16 + t * 180);
        g.stroke();
    }

    private _paintLogo(): void {
        const c = DVD_COLORS[this._colorIdx];
        const col = new Color(c.r, c.g, c.b, 235);

        if (this._dvdLbl?.isValid) this._dvdLbl.color = col;
        if (this._videoLbl?.isValid) this._videoLbl.color = new Color(16, 18, 24, 245);

        const g = this._logoGfx;
        if (!g?.isValid) return;
        g.clear();

        // Crisp dark outline + vibrant colored tilted disc oval beneath "DVD"
        g.fillColor = new Color(16, 18, 24, 220);
        g.ellipse(0, -18, 63, 15.5);
        g.fill();

        g.fillColor = col;
        g.ellipse(0, -18, 60, 13);
        g.fill();
    }
}
