import {
    _decorator,
    Color,
    Component,
    director,
    ERigidBody2DType,
    Graphics,
    Label,
    Node,
    RigidBody2D,
    tween,
    Tween,
    UIOpacity,
    UITransform,
    Vec2,
    Vec3,
    Widget,
} from 'cc';
import { CoinController } from '../CoinController';
import type { GameLogic } from '../GameLogic';
import { HudSafeArea } from '../UI/HudSafeArea';
import { JuiceKit } from '../UI/JuiceKit';
import { UITweens } from '../UI/UITweens';
import { SoundManager } from '../SoundManager';
import { LadderContent } from './LadderContent';
import { CoinFlowLight } from './CoinFlowLight';
import { dealFaces, legalTargets, MatchFace } from './LadderContentSchema';
import type { LadderTier } from './LadderContentSchema';

const { ccclass, property } = _decorator;

type LadderSide = 'player' | 'ai';
type LadderState = LadderSide | 'resolving' | 'ended';
/** Final outcome of one ladder match. */
export type LadderResult = 'win' | 'lose' | 'draw';

/** Ring colours for colour groups 0..3. */
const RING_COLORS = [
    new Color(255, 92, 92, 255),   // red
    new Color(92, 168, 255, 255),  // blue
    new Color(110, 220, 120, 255), // green
    new Color(255, 205, 70, 255),  // gold
];
const SCORE_GOLD = new Color(255, 214, 90, 255);
const FOUL_RED = new Color(255, 96, 96, 255);
const PASS_CYAN = new Color(120, 230, 255, 255);
const WILD_PINK = new Color(255, 130, 230, 255);
const TIER_TEXT = new Color(200, 210, 235, 235);

/** Applies a meme face (memes.json key or codex id) to a coin. Injected by GameScene. */
export type LadderSkinApplier = (coin: Node, memeKey: string) => void;

interface Obstacle { x: number; y: number; r: number }

/**
 * 天梯「配对模式」控制器（玩家 vs AI，共享一枚发射硬币，每发轮换）。
 *
 * 规则（类似 UNO）：
 * - 桌上每枚硬币有「颜色」（外圈）和「meme」（头像）。
 * - 发射硬币只能打「同颜色」或「同 meme」的硬币；桌上没有可配对的硬币时，发射硬币变成 WILD（任意可打）。
 * - 合法命中：发射硬币消失、得分 += 倍率、倍率 +1，第一枚被直接命中的硬币成为新的发射硬币。
 * - 犯规（直接碰到不配对的硬币）或未命中：发射硬币留在原地，该方倍率清 1。
 * - 不论结果，每发之后都轮到对方，用同一枚发射硬币。
 * - 胜负：打中「最后一枚」硬币（命中后桌上只剩新的发射硬币）的一方获胜；
 *   达到 maxShots 仍未分胜负 → 比分高者胜，同分和局。
 * - 让过：玩家每局有 passes 次机会把这一回合直接让给 AI（不计分、不扣倍率）。
 * - 障碍：tiers 中的 walls（静态墙块）与 mud（泥潭）随机布置在桌上。
 */
@ccclass('LadderManager')
export class LadderManager extends Component {
    @property({ tooltip: '每回合限时（秒）' })
    public turnSeconds: number = 10;

    @property({ tooltip: 'AI 命中率 0..1（越高抖动越小）' })
    public aiAccuracy: number = 0.7;

    @property({ tooltip: 'AI 发射力度倍数' })
    public aiShotPower: number = 1;

    @property({ tooltip: 'AI 出手前等待（秒）' })
    public aiDelay: number = 0.7;

    /** Set by GameScene before setup(). */
    public skinApplier: LadderSkinApplier | null = null;

    private _gl: GameLogic | null = null;
    private _tier: LadderTier | null = null;
    private _memes: string[] = [];

    /** Every coin on the table, shooter included. */
    private _coins: Node[] = [];
    /** 当前挂着流光效果的硬币（= 可发射硬币）。 */
    private _flowCoin: Node | null = null;
    private _faces = new Map<Node, MatchFace>();
    private _shooter: Node | null = null;
    /** Legal targets for the current turn (computed at turn start). */
    private _legal = new Set<Node>();
    private _wild = false;
    private _obstacles: Obstacle[] = [];

    private _playerScore = 0;
    private _aiScore = 0;
    private _playerMult = 1;
    private _aiMult = 1;
    private _passesLeft = 0;
    private _shots = 0;
    private _maxShots = 40;
    private _currentSide: LadderSide = 'player';
    private _state: LadderState = 'ended';
    private _timeLeft = 0;
    private _turnToken = 0;
    private _started = false;
    private _paused = false;
    private _result: LadderResult | null = null;
    private _hintShown = false;

    private _tierIndex = 0;
    private _tierName = '';
    private _streak = 0;

    private _hudRoot: Node | null = null;
    private _scoreLabel: Label | null = null;
    private _statusLabel: Label | null = null;
    private _tierLabel: Label | null = null;
    private _passBtn: Node | null = null;
    private _passLabel: Label | null = null;
    private _lastScoreText = '';
    private _lastStatusText = '';
    private _lastLowTime = false;
    private _lastTickSecond = -1;

    // ── GameScene API ────────────────────────────────────────────────────

    /** Apply one difficulty tier (from ladder.json) + the player's current streak. Call before setup(). */
    public applyTier(tier: LadderTier, tierIndex: number, streak: number, memePool: string[]): void {
        this._tier = { ...tier };
        this.turnSeconds = tier.turnSeconds;
        this.aiAccuracy = tier.aiAccuracy;
        this.aiShotPower = tier.aiShotPower;
        this.aiDelay = tier.aiDelay;
        this._passesLeft = tier.passes;
        this._maxShots = tier.maxShots;
        this._tierIndex = Math.max(0, tierIndex);
        this._tierName = tier.name || '';
        this._streak = Math.max(0, streak);
        const pool = (memePool && memePool.length ? memePool : ['1', '2']).slice();
        this._memes = pool.slice(0, Math.max(1, Math.min(pool.length, tier.memes)));
    }

    public get playerScore(): number { return this._playerScore; }
    public get aiScore(): number { return this._aiScore; }
    public get hudNode(): Node | null { return this._hudRoot; }
    public get result(): LadderResult | null { return this._result; }
    public get tierIndex(): number { return this._tierIndex; }
    public get tierName(): string { return this._tierName; }

    /** Build the table and HUD. Returns false when a required prefab is missing. */
    public setup(gl: GameLogic): boolean {
        if (this._started) return true;
        if (!gl?.coinPrefab) {
            console.warn('[Ladder] GameLogic.coinPrefab 未设置，无法建立天梯桌面');
            return false;
        }
        if (!this._tier) this.applyTier(LadderContent.tierFor(0), 0, 0, LadderContent.data.memePool);
        this._started = true;
        this._gl = gl;
        this._buildHud();
        this._spawnObstacles();
        this._spawnBoard();
        return true;
    }

    public startGame(): void {
        if (!this._gl || this._result) return;
        // _state starts as 'ended' (nothing to update before setup); _beginTurn ignores ended matches.
        this._state = 'resolving';
        this._beginTurn('player');
    }

    public setHudVisible(visible: boolean): void {
        if (this._hudRoot?.isValid) this._hudRoot.active = visible;
        if (this._passBtn?.isValid) this._passBtn.active = visible;
    }

    public setPaused(paused: boolean): void {
        this._paused = paused;
    }

    // ── GameLogic ladder runtime ─────────────────────────────────────────

    public canPlayerLaunch(coin: Node): boolean {
        return coin === this._shooter && this._state === 'player';
    }

    public onShotLaunched(_coin: Node): void {
        if (this._state !== 'player' && this._state !== 'ai') return;
        this._state = 'resolving';
        this._showLegal(false);
        // 已出手，飞行途中熄灭流光（结算后由 _beginTurn 重新点亮）。
        this._setFlowOn(null);
        this._refreshHud();
    }

    /** Chain contacts are not used by the match rule (only the shooter's direct hits count). */
    public onCoinContact(_a: Node, _b: Node): void { /* intentionally empty */ }

    public onShotSettled(): void {
        if (this._state === 'ended' || !this._gl) return;
        const side = this._currentSide;
        const shooter = this._shooter;
        const mult = side === 'player' ? this._playerMult : this._aiMult;
        const fxAt = shooter?.isValid ? shooter.position.clone() : new Vec3();

        const direct = this._gl.ladderHitCoins.filter((c) => this._isLive(c) && c !== shooter && this._faces.has(c));

        if (direct.length === 0) {
            this._resetMult(side);
            this._fxCaption(fxAt, LadderContent.t('ladder_miss'), new Color(220, 220, 230, 255), 26);
        } else if (direct.some((c) => !this._legal.has(c))) {
            this._resetMult(side);
            SoundManager.instance?.playSecondaryCollision(0.8);
            this._fxCaption(fxAt, LadderContent.t('ladder_foul'), FOUL_RED, 30);
            if (this._scoreLabel) UITweens.shakeX(this._scoreLabel.node, 8, 0.3);
        } else {
            const first = direct[0];
            if (side === 'player') { this._playerScore += mult; this._playerMult = mult + 1; }
            else { this._aiScore += mult; this._aiMult = mult + 1; }
            if (shooter) this._removeCoin(shooter);
            this._shooter = first;

            SoundManager.instance?.playCollisionCoin(JuiceKit.comboPitch(mult));
            this._fxCaption(fxAt, `+${mult}`, side === 'player' ? SCORE_GOLD : PASS_CYAN, 26 + Math.min(14, mult * 3));
            UITweens.burst(this._gl.coinGroup, mult >= 3 ? 'burst' : 'spark', first.position.clone(), 0.8 + Math.min(0.6, mult * 0.1));
            if (this._scoreLabel) UITweens.punch(this._scoreLabel.node, 1.1 + Math.min(0.15, mult * 0.03));

            // Hit the last coin → that side wins outright.
            if (this._liveCoins().filter((c) => c !== first).length === 0) {
                this._fxCaption(first.position.clone(), LadderContent.t('ladder_last_coin'), SCORE_GOLD, 40);
                this._refreshHud();
                this._state = 'resolving';
                this.scheduleOnce(() => this._finish(side === 'player' ? 'win' : 'lose'), 0.6);
                return;
            }
        }

        this._shots++;
        this._refreshHud();
        this._afterTurn(side);
    }

    // ── turns ────────────────────────────────────────────────────────────

    update(deltaTime: number): void {
        if (this._state !== 'player' && this._state !== 'ai') return;
        if (!this._gl || this._paused) return;

        this._timeLeft -= deltaTime;
        this._tickLowTime();
        this._refreshHud();
        if (this._timeLeft > 0) return;

        // Time up = a miss: shooter stays, multiplier resets, turn passes.
        const side = this._currentSide;
        if (side === 'player') {
            this._shooter?.getComponent(CoinController)?.cancelDrag();
            SoundManager.instance?.playSecondaryCollision(0.8);
        }
        const at = this._shooter?.isValid ? this._shooter.position.clone() : new Vec3();
        this._fxCaption(at, LadderContent.t('ladder_time_up'), FOUL_RED, 28);
        this._resetMult(side);
        this._showLegal(false);
        this._shots++;
        this._state = 'resolving';
        this._afterTurn(side);
    }

    /** Player gives this turn to the AI (limited per match). */
    public passTurn(): void {
        if (this._state !== 'player' || this._paused || this._passesLeft <= 0) return;
        const ctrl = this._shooter?.getComponent(CoinController);
        if (ctrl?.isDragging) return;
        this._passesLeft--;
        this._showLegal(false);
        UITweens.sfx('clink', 1.1);
        const at = this._shooter?.isValid ? this._shooter.position.clone() : new Vec3();
        this._fxCaption(at, LadderContent.t('ladder_pass'), PASS_CYAN, 30);
        if (this._passBtn) UITweens.punch(this._passBtn, 1.1);
        this._state = 'resolving';
        this._refreshPassButton();
        this._afterTurn('player');
    }

    private _afterTurn(side: LadderSide): void {
        if (this._state === 'ended') return;
        if (this._shots >= this._maxShots) {
            const p = this._playerScore;
            const a = this._aiScore;
            this._finish(p > a ? 'win' : p < a ? 'lose' : 'draw');
            return;
        }
        this._state = 'resolving';
        const token = ++this._turnToken;
        this.scheduleOnce(() => {
            if (token !== this._turnToken || this._state === 'ended') return;
            this._beginTurn(side === 'player' ? 'ai' : 'player');
        }, 0.55);
    }

    private _beginTurn(side: LadderSide): void {
        if (this._state === 'ended' || !this._gl) return;
        if (!this._isLive(this._shooter)) {
            // Should not happen (the table is closed), but never leave a turn without a shooter.
            this._shooter = this._liveCoins()[0] ?? null;
            if (!this._shooter) { this._finish('draw'); return; }
        }

        const gl = this._gl;
        const token = ++this._turnToken;
        const changed = this._currentSide !== side;
        this._currentSide = side;
        this._state = side;
        this._timeLeft = Math.max(1, this.turnSeconds);
        this._lastTickSecond = -1;

        this._computeLegal();
        gl.waitingPlayerOperation();
        gl.setOnlyCoinInteractive(this._shooter);
        // 当前可发射硬币显示流光。
        this._setFlowOn(this._shooter);
        if (side === 'player') this._showLegal(true);
        this._refreshHud();
        this._refreshPassButton();
        if (changed && this._statusLabel) UITweens.punch(this._statusLabel.node, 1.12);

        if (this._wild) {
            this._fxCaption(this._shooter!.position.clone(), LadderContent.t('ladder_wild'), WILD_PINK, 32);
        } else if (side === 'player' && !this._hintShown) {
            this._hintShown = true;
            this._fxCaption(new Vec3(0, 60, 0), LadderContent.t('ladder_match_hint'), SCORE_GOLD, 26);
        }

        if (side === 'ai') {
            this.scheduleOnce(() => {
                if (token === this._turnToken && this._state === 'ai') this._aiShoot();
            }, Math.max(0.15, this.aiDelay));
        }
    }

    private _tickLowTime(): void {
        if (this._currentSide !== 'player') return;
        const sec = Math.ceil(this._timeLeft);
        if (sec > 3 || sec <= 0 || sec === this._lastTickSecond) return;
        this._lastTickSecond = sec;
        UITweens.sfx('tick', 1 + (3 - sec) * 0.12);
        if (this._statusLabel) UITweens.punch(this._statusLabel.node, 1.08, 0.12);
    }

    private _computeLegal(): void {
        this._legal.clear();
        const shooter = this._shooter;
        const face = shooter ? this._faces.get(shooter) : null;
        const others = this._liveCoins().filter((c) => c !== shooter);
        if (!face) { others.forEach((c) => this._legal.add(c)); this._wild = true; return; }
        const withFaces = others.map((n) => ({ n, ...this._faces.get(n)! }));
        const { targets, wild } = legalTargets(face, withFaces);
        for (const t of targets) this._legal.add(t.n);
        this._wild = wild;
    }

    /** Green pulse on legal targets during the player's turn (CoinController's built-in highlight). */
    private _showLegal(show: boolean): void {
        for (const c of this._liveCoins()) {
            if (c === this._shooter) continue;
            c.getComponent(CoinController)?.showTargetable(show && this._legal.has(c));
        }
    }

    private _aiShoot(): void {
        if (this._paused) {
            const token = this._turnToken;
            this.scheduleOnce(() => {
                if (token === this._turnToken && this._state === 'ai') this._aiShoot();
            }, 0.2);
            return;
        }
        const gl = this._gl;
        const shooter = this._shooter;
        if (!gl || !this._isLive(shooter)) return;

        const origin = shooter.position;
        const targets = Array.from(this._legal).filter((c) => this._isLive(c));
        if (!targets.length) return; // turn will time out

        // Prefer the nearest target whose straight path avoids illegal coins and walls.
        const illegal = this._liveCoins().filter((c) => c !== shooter && !this._legal.has(c));
        const r = gl.coinRadius;
        let target: Node | null = null;
        let best = Number.POSITIVE_INFINITY;
        let nearest = targets[0];
        let bestNearest = Number.POSITIVE_INFINITY;
        for (const t of targets) {
            const d = Math.hypot(t.position.x - origin.x, t.position.y - origin.y);
            if (d < bestNearest) { bestNearest = d; nearest = t; }
            const clearCoins = illegal.every((c) => this._pointSegDist(c.position.x, c.position.y, origin, t.position) >= 2 * r);
            const clearWalls = this._obstacles.every((o) => o.r <= 0 || this._pointSegDist(o.x, o.y, origin, t.position) >= o.r + r);
            if (clearCoins && clearWalls && d < best) { best = d; target = t; }
        }
        if (!target) target = nearest;

        let angle = Math.atan2(target.position.y - origin.y, target.position.x - origin.x);
        const accuracy = Math.min(1, Math.max(0, this.aiAccuracy));
        angle += (Math.random() * 2 - 1) * (1 - accuracy) * 0.55;
        const dist = Math.hypot(target.position.x - origin.x, target.position.y - origin.y);
        const speed = Math.min(900, Math.max(500, dist * 4)) * Math.max(0.2, this.aiShotPower);

        this._state = 'resolving';
        gl.launchCoin(shooter, new Vec2(Math.cos(angle) * speed, Math.sin(angle) * speed));
    }

    private _finish(result: LadderResult): void {
        if (this._state === 'ended') return;
        this._state = 'ended';
        this._result = result;
        this._turnToken++;
        this._showLegal(false);
        this._setFlowOn(null);
        this.setHudVisible(false);
        this._gl?.endLadderRound(result === 'win');
    }

    /**
     * 把「流光」效果挂到当前可发射的硬币上（传 null 表示全部熄灭）。
     * 只在回合进行中点亮，出手飞行途中熄灭。
     */
    private _setFlowOn(coin: Node | null): void {
        const prev = this._flowCoin;
        this._flowCoin = null;
        if (prev && prev.isValid && prev !== coin) {
            const f = prev.getComponent(CoinFlowLight);
            if (f) f.enabled = false;
        }
        if (!coin || !coin.isValid) return;
        let f = coin.getComponent(CoinFlowLight);
        if (!f) f = coin.addComponent(CoinFlowLight);
        f.enabled = true;
        this._flowCoin = coin;
    }

    // ── helpers ──────────────────────────────────────────────────────────

    private _isLive(c: Node | null | undefined): c is Node {
        return !!c && c.isValid && c.active && this._coins.indexOf(c) >= 0;
    }

    private _liveCoins(): Node[] {
        return this._coins.filter((c) => c.isValid && c.active);
    }

    private _resetMult(side: LadderSide): void {
        if (side === 'player') this._playerMult = 1;
        else this._aiMult = 1;
    }

    private _pointSegDist(px: number, py: number, a: Vec3, b: Vec3): number {
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        if (len2 < 1e-6) return Math.hypot(px - a.x, py - a.y);
        let t = ((px - a.x) * vx + (py - a.y) * vy) / len2;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy));
    }

    // ── table ────────────────────────────────────────────────────────────

    private _area(): { maxX: number; maxY: number; shooterY: number } {
        const gl = this._gl!;
        const r = gl.coinRadius;
        const tableW = gl.tableWidth || 1280;
        const tableH = gl.tableHeight || 720;
        const wall = gl.wallThickness;
        const maxX = Math.max(120, Math.min(tableW / 2 - wall - r - 24, 460));
        const maxY = Math.max(80, Math.min(tableH / 2 - wall - r - 36, 200));
        const safeY = Math.max(80, tableH / 2 - wall - r - 12);
        return { maxX, maxY, shooterY: -safeY * 0.75 };
    }

    /** Random point in the play area at least `gap` away from every point in `taken`. */
    private _freeSpot(taken: Obstacle[], gap: number, maxX: number, maxY: number, tries = 400): Vec3 | null {
        for (let i = 0; i < tries; i++) {
            const x = (Math.random() * 2 - 1) * maxX;
            const y = (Math.random() * 2 - 1) * maxY;
            if (taken.every((t) => Math.hypot(t.x - x, t.y - y) >= t.r + gap)) return new Vec3(x, y, 0);
        }
        return null;
    }

    private _spawnObstacles(): void {
        const gl = this._gl!;
        const tier = this._tier!;
        const { maxX, maxY, shooterY } = this._area();
        const r = gl.coinRadius;
        // Keep the shooter's start and the lane above it open.
        const reserved: Obstacle[] = [{ x: 0, y: shooterY, r: r * 3 }];
        // Mud is stored with a negative radius ("not solid"); spacing uses its real size.
        const placed = () => [...reserved, ...this._obstacles.map((o) => ({ x: o.x, y: o.y, r: Math.abs(o.r) }))];

        const wallR = Math.round(r * 1.15);
        for (let i = 0; i < tier.walls && gl.blockerPrefab; i++) {
            const p = this._freeSpot(placed(), wallR + r * 2.4, maxX * 0.9, maxY * 0.85);
            if (!p) break;
            gl.spawnBlockerAt(p.x, p.y, wallR);
            this._obstacles.push({ x: p.x, y: p.y, r: wallR });
        }

        const mudR = Math.round(r * 2.1);
        for (let i = 0; i < tier.mud && gl.mudPrefab; i++) {
            const p = this._freeSpot(placed(), mudR + r, maxX, maxY);
            if (!p) break;
            gl.spawnMudAt(p.x, p.y, mudR);
            // Mud is a sensor: coins may roll through it, but none should *start* inside it.
            this._obstacles.push({ x: p.x, y: p.y, r: -mudR });
        }
    }

    private _spawnBoard(): void {
        const gl = this._gl!;
        const tier = this._tier!;
        const prefab = gl.coinPrefab!;
        const r = gl.coinRadius;
        const { maxX, maxY, shooterY } = this._area();

        const faces = dealFaces(tier.coins, Math.max(1, tier.colors), this._memes);
        const taken: Obstacle[] = this._obstacles.map((o) => ({ x: o.x, y: o.y, r: Math.abs(o.r) }));
        taken.push({ x: 0, y: shooterY, r: r * 2 });

        for (let i = 0; i < faces.length; i++) {
            let pos: Vec3;
            if (i === 0) {
                pos = new Vec3(0, shooterY, 0);
            } else {
                pos = this._freeSpot(taken, r * 2 + 12, maxX, maxY)
                    ?? new Vec3(((i % 6) - 2.5) * (r * 2 + 12), (Math.floor(i / 6) - 1) * (r * 2 + 12), 0);
                taken.push({ x: pos.x, y: pos.y, r: r });
            }
            const coin = gl.spawnCoinAt(prefab, pos.x, pos.y, r);
            const face = faces[i];
            this._coins.push(coin);
            this._faces.set(coin, face);
            this._addColorRing(coin, RING_COLORS[face.color % RING_COLORS.length]);
            this.skinApplier?.(coin, face.meme);
            const rb = coin.getComponent(RigidBody2D);
            if (rb) rb.linearDamping = gl.coinDamping;
        }
        this._shooter = this._coins[0] ?? null;
    }

    private _addColorRing(coin: Node, color: Color): void {
        const ring = new Node('ColorRing');
        ring.layer = coin.layer;
        coin.addChild(ring);
        ring.setPosition(0, 0, 0);
        const r0 = this._gl?.coinRadius ?? 32;
        ring.addComponent(UITransform).setContentSize(r0 * 2, r0 * 2);
        const g = ring.addComponent(Graphics);
        g.strokeColor = color;
        g.lineWidth = 6;
        g.circle(0, 0, r0 * 0.92);
        g.stroke();
    }

    private _removeCoin(coin: Node): void {
        const idx = this._coins.indexOf(coin);
        if (idx >= 0) this._coins.splice(idx, 1);
        this._faces.delete(coin);
        this._legal.delete(coin);

        const rb = coin.getComponent(RigidBody2D);
        if (rb) {
            rb.linearVelocity = new Vec2(0, 0);
            rb.angularVelocity = 0;
            rb.type = ERigidBody2DType.Static;
        }
        const ctrl = coin.getComponent(CoinController);
        if (ctrl) ctrl.isKnockingOut = true;

        Tween.stopAllByTarget(coin);
        tween(coin)
            .to(0.12, { scale: new Vec3(1.25, 1.25, 1) }, { easing: 'quadOut' })
            .to(0.18, { scale: new Vec3(0, 0, 1) }, { easing: 'quadIn' })
            .call(() => {
                if (coin.isValid) {
                    coin.removeFromParent();
                    coin.destroy();
                }
            })
            .start();
    }

    private _fxCaption(at: Vec3, text: string, color: Color, size: number): void {
        const parent = this._gl?.coinGroup;
        if (!parent?.isValid || !text) return;
        JuiceKit.caption(parent, at, text, color, size, true);
    }

    // ── HUD ──────────────────────────────────────────────────────────────

    private _buildHud(): void {
        const uiCanvas = director.getScene()?.getChildByName('UICanvas');
        if (!uiCanvas?.isValid) return;
        const uiManagerNode = uiCanvas.getChildByName('UIManager');
        const below = uiManagerNode ? uiManagerNode.getSiblingIndex() : Math.max(0, uiCanvas.children.length - 1);

        const root = new Node('Ladder_HUD');
        root.layer = uiCanvas.layer;
        uiCanvas.addChild(root);
        root.setSiblingIndex(below);
        root.addComponent(UITransform).setContentSize(560, 110);
        const widget = root.addComponent(Widget);
        widget.isAlignTop = true;
        widget.isAbsoluteTop = true;
        widget.top = 12 + HudSafeArea.insets().top;
        widget.isAlignHorizontalCenter = true;
        widget.horizontalCenter = 0;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        this._hudRoot = root;
        this._tierLabel = this._makeLabel(root, 0, 38, 540, 16, TIER_TEXT);
        this._scoreLabel = this._makeLabel(root, 0, 10, 540, 26, new Color(255, 236, 180, 255));
        this._statusLabel = this._makeLabel(root, 0, -24, 540, 20, new Color(255, 255, 255, 235));

        this._buildPassButton(uiCanvas, below);
        this._refreshHud();
    }

    private _buildPassButton(uiCanvas: Node, siblingIndex: number): void {
        if (!this._tier || this._tier.passes <= 0) return;
        const btn = new Node('Ladder_Pass');
        btn.layer = uiCanvas.layer;
        uiCanvas.addChild(btn);
        btn.setSiblingIndex(siblingIndex);
        const w = 190;
        const h = 58;
        btn.addComponent(UITransform).setContentSize(w, h);
        const widget = btn.addComponent(Widget);
        widget.isAlignBottom = true;
        widget.isAbsoluteBottom = true;
        widget.bottom = 18 + HudSafeArea.insets().bottom;
        widget.isAlignHorizontalCenter = true;
        widget.horizontalCenter = 0;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();
        btn.addComponent(UIOpacity);

        const g = btn.addComponent(Graphics);
        g.fillColor = new Color(40, 140, 170, 235);
        g.roundRect(-w / 2, -h / 2, w, h, 18);
        g.fill();
        g.strokeColor = new Color(255, 255, 255, 200);
        g.lineWidth = 3;
        g.roundRect(-w / 2, -h / 2, w, h, 18);
        g.stroke();

        this._passLabel = this._makeLabel(btn, 0, 0, w - 16, 24, new Color(255, 255, 255, 255));
        btn.on(Node.EventType.TOUCH_END, () => this.passTurn(), this);
        this._passBtn = btn;
        this._refreshPassButton();
    }

    private _refreshPassButton(): void {
        if (!this._passBtn?.isValid || !this._passLabel) return;
        this._passLabel.string = LadderContent.t('ladder_pass_btn', { n: this._passesLeft });
        const usable = this._state === 'player' && this._passesLeft > 0;
        const op = this._passBtn.getComponent(UIOpacity);
        if (op) op.opacity = usable ? 255 : 110;
    }

    private _makeLabel(parent: Node, x: number, y: number, width: number, size: number, color: Color): Label {
        const node = new Node('Label');
        node.layer = parent.layer;
        parent.addChild(node);
        node.setPosition(x, y, 0);
        node.addComponent(UITransform).setContentSize(width, size + 10);
        const lbl = node.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 6;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.overflow = Label.Overflow.SHRINK;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(20, 22, 30, 220);
        lbl.outlineWidth = 3;
        return lbl;
    }

    private _refreshHud(): void {
        if (!this._scoreLabel || !this._statusLabel) return;

        if (this._tierLabel) {
            const tierText = LadderContent.t('ladder_tier_line', { rank: this._tierIndex + 1, tier: this._tierName, streak: this._streak });
            if (this._tierLabel.string !== tierText) this._tierLabel.string = tierText;
        }

        const scoreText = LadderContent.t('ladder_score', { player: this._playerScore, ai: this._aiScore, pm: this._playerMult, am: this._aiMult });
        if (scoreText !== this._lastScoreText) {
            this._lastScoreText = scoreText;
            this._scoreLabel.string = scoreText;
        }

        if (this._state === 'ended') {
            if (this._lastStatusText !== '') { this._lastStatusText = ''; this._statusLabel.string = ''; }
            return;
        }

        const turn = this._currentSide === 'player' ? LadderContent.t('ladder_your_turn') : LadderContent.t('ladder_ai_turn');
        const time = Math.max(0, this._timeLeft);
        const left = this._maxShots - this._shots;
        const shots = left <= 10 ? ` · ${LadderContent.t('ladder_shots_left', { n: left })}` : '';
        const coins = ` · ${LadderContent.t('ladder_coins_left', { n: this._liveCoins().length })}`;
        const statusText = `${turn} · ${time.toFixed(1)}s${coins}${shots}`;
        if (statusText !== this._lastStatusText) {
            this._lastStatusText = statusText;
            this._statusLabel.string = statusText;
        }
        const low = time <= 3;
        if (low !== this._lastLowTime) {
            this._lastLowTime = low;
            this._statusLabel.color = low ? new Color(255, 120, 110, 255) : new Color(255, 255, 255, 235);
        }
    }

    protected onDestroy(): void {
        this.unscheduleAllCallbacks();
        if (this._hudRoot?.isValid) this._hudRoot.destroy();
        if (this._passBtn?.isValid) this._passBtn.destroy();
        this._coins.length = 0;
        this._faces.clear();
        this._legal.clear();
        this._gl = null;
        this._hudRoot = null;
        this._passBtn = null;
    }
}
