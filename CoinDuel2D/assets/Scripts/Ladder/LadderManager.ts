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
    UITransform,
    Vec2,
    Vec3,
    Widget,
} from 'cc';
import { CoinController } from '../CoinController';
import type { GameLogic } from '../GameLogic';
import { HudSafeArea } from '../UI/HudSafeArea';
import { I18n } from '../I18n';
import { SoundManager } from '../SoundManager';

const { ccclass, property } = _decorator;

export interface LadderOptions {
    turnSeconds?: number;
    coinsPerColor?: number;
    aiAccuracy?: number;
    aiShotPower?: number;
    aiDelay?: number;
}

type LadderSide = 'player' | 'ai';
type LadderState = LadderSide | 'resolving' | 'ended';
/** 硬币颜色：玩家 = 红，AI = 蓝。 */
type LadderColor = 'red' | 'blue';

const PLAYER_COLOR: LadderColor = 'red';
const AI_COLOR: LadderColor = 'blue';
const RED_RING = new Color(255, 92, 92, 255);
const BLUE_RING = new Color(92, 168, 255, 255);

/**
 * 天梯「传递模式」控制器（玩家 vs AI，轮流弹射）。
 *
 * 规则：
 * - 场上硬币分红 / 蓝两色，玩家用红、AI 用蓝；双方只能击打本方同色硬币。
 * - 传递：发射硬币 A 击中同色 B → A 消失，下一次只能用 B 发射（以碰到的第一枚为准；
 *   同时碰到的其他同色硬币 C 不消失、不计分）。
 * - 犯规：这一发任意方式碰到对方颜色硬币 → 本方发射硬币不消失、不计分、分数倍率清 1。
 * - 计分：只有完全没碰到对方颜色时才计分并让发射硬币消失；得分 = 当前倍率，
 *   每连续成功一次倍率 +1。
 * - 回合：每次出手后换人，每回合限时（默认 10 秒，config.json 的 ladder 段可配）。
 * - 胜负：任一方同色硬币用尽（只剩当前发射硬币、无法再合法击打同色）时结束，分数高者胜。
 *
 * 该类实现 GameLogic 的天梯接口（onShotLaunched / onShotSettled / canPlayerLaunch）。
 */
@ccclass('LadderManager')
export class LadderManager extends Component {
    @property({ tooltip: '每回合限时（秒）' })
    public turnSeconds: number = 10;

    @property({ tooltip: '每方同色硬币数量（含当前发射硬币）' })
    public coinsPerColor: number = 4;

    @property({ tooltip: 'AI 命中率 0..1（越高抖动越小）' })
    public aiAccuracy: number = 0.7;

    @property({ tooltip: 'AI 发射力度倍数' })
    public aiShotPower: number = 1;

    @property({ tooltip: 'AI 出手前等待（秒）' })
    public aiDelay: number = 0.7;

    private _gl: GameLogic | null = null;
    /** 玩家当前发射硬币（红）。 */
    private _playerCoin: Node | null = null;
    /** AI 当前发射硬币（蓝）。 */
    private _aiCoin: Node | null = null;
    private _redCoins: Node[] = [];
    private _blueCoins: Node[] = [];
    /** 本发（含连锁/间接）所有接触过的硬币，用于判定间接碰到对方颜色的犯规。 */
    private _shotTouched = new Set<Node>();
    private _playerScore = 0;
    private _aiScore = 0;
    private _playerMult = 1;
    private _aiMult = 1;
    private _currentSide: LadderSide = 'player';
    private _state: LadderState = 'ended';
    private _timeLeft = 0;
    /** 每次换回合 / 结算都会 +1，过期的定时回调直接失效。 */
    private _turnToken = 0;
    private _started = false;
    /** 退出确认弹窗打开时暂停计时与 AI。 */
    private _paused = false;

    private _hudRoot: Node | null = null;
    private _scoreLabel: Label | null = null;
    private _statusLabel: Label | null = null;
    private _lastScoreText = '';
    private _lastStatusText = '';
    private _lastLowTime = false;

    // ── 供 GameScene 使用 ────────────────────────────────────────────────

    public configure(opts: LadderOptions | null | undefined): void {
        if (!opts) return;
        if (typeof opts.turnSeconds === 'number') this.turnSeconds = opts.turnSeconds;
        if (typeof opts.coinsPerColor === 'number') this.coinsPerColor = opts.coinsPerColor;
        if (typeof opts.aiAccuracy === 'number') this.aiAccuracy = opts.aiAccuracy;
        if (typeof opts.aiShotPower === 'number') this.aiShotPower = opts.aiShotPower;
        if (typeof opts.aiDelay === 'number') this.aiDelay = opts.aiDelay;
    }

    public get playerScore(): number { return this._playerScore; }
    public get aiScore(): number { return this._aiScore; }
    public get hudNode(): Node | null { return this._hudRoot; }

    /** 建好桌面与 HUD。返回 false 表示缺少必需的 prefab。 */
    public setup(gl: GameLogic): boolean {
        if (this._started) return true;
        if (!gl?.coinPrefab) {
            console.warn('[Ladder] GameLogic.coinPrefab 未设置，无法建立天梯桌面');
            return false;
        }
        this._started = true;
        this._gl = gl;
        this._buildHud();
        this._spawnBoard();
        return true;
    }

    public startGame(): void {
        if (!this._gl) return;
        if (this._isExhausted('player') || this._isExhausted('ai')) {
            this._finish(this._playerScore > this._aiScore);
            return;
        }
        this._state = 'player';
        this._currentSide = 'player';
        this._beginTurn('player');
    }

    public setHudVisible(visible: boolean): void {
        if (this._hudRoot?.isValid) this._hudRoot.active = visible;
    }

    /** 退出确认弹窗等场景下暂停回合计时与 AI。 */
    public setPaused(paused: boolean): void {
        this._paused = paused;
    }

    // ── GameLogic 天梯接口 ───────────────────────────────────────────────

    /** 只有玩家回合、且对象是玩家自己的发射硬币时，才允许玩家拖动。 */
    public canPlayerLaunch(coin: Node): boolean {
        return coin === this._playerCoin && this._state === 'player';
    }

    /** GameLogic 在硬币真正发射后调用。 */
    public onShotLaunched(_coin: Node): void {
        if (this._state !== 'player' && this._state !== 'ai') return;
        this._shotTouched.clear();
        this._state = 'resolving';
        this._refreshHud();
    }

    /**
     * GameLogic 记录本发中任意两枚硬币的接触（含连锁）。
     *
     * 只在本发飞行/结算期间（resolving）记录，用于犯规判定：
     * 间接碰到对方颜色（例如 发射红 A → 打中红 B → B 又碰到蓝 C）同样算犯规。
     */
    public onCoinContact(a: Node, b: Node): void {
        if (this._state !== 'resolving') return;
        if (this._colorOf(a) !== null && a?.isValid && a.active) this._shotTouched.add(a);
        if (this._colorOf(b) !== null && b?.isValid && b.active) this._shotTouched.add(b);
    }

    /**
     * GameLogic 在所有硬币静止、准备结算时调用。
     *
     * 犯规看「本发所有接触过的硬币」（含连锁/间接）：
     * 只要直接或间接碰到任意对方颜色 → 犯规：发射硬币保留、不计分、本方倍率清 1。
     *   例：发射红 A → 打中红 B → B 又碰到蓝 C，也算犯规。
     *
     * 传递目标看「发射硬币直接碰到的硬币（按接触顺序）」：
     * - 没犯规且有直接命中 → 成功：发射硬币消失、得分 += 当前倍率、倍率 +1，
     *   第一个直接碰到的同色硬币成为下一次发射硬币（同时碰到的其他同色不影响）；
     * - 一枚都没直接碰到 → 未命中：发射硬币保留、不计分、倍率不变。
     *
     * 之后检查是否有一方同色用尽，否则换人。
     */
    public onShotSettled(): void {
        if (this._state === 'ended' || !this._gl) return;

        const side = this._currentSide;
        const shooter = side === 'player' ? this._playerCoin : this._aiCoin;
        const oppColor = side === 'player' ? AI_COLOR : PLAYER_COLOR;

        // 本发所有接触过的硬币（含连锁/间接）→ 犯规判定。
        const allTouched = Array.from(this._shotTouched).filter(
            (c) => !!c && c.isValid && c.active && this._colorOf(c) !== null,
        );
        this._shotTouched.clear();
        // 发射硬币直接碰到的硬币（ladderHitCoins 按接触顺序）→ 传递目标。
        const touched = this._gl.ladderHitCoins.filter(
            (c) => !!c && c.isValid && c.active && this._colorOf(c) !== null,
        );

        let mult = side === 'player' ? this._playerMult : this._aiMult;
        let foul = false;
        let scored = false;

        // 犯规：直接或间接碰到任意对方颜色。
        if (allTouched.some((c) => this._colorOf(c) === oppColor)) {
            foul = true;
            mult = 1;
        } else if (touched.length > 0) {
            // 成功：第一个直接碰到的同色硬币成为下一次发射硬币。
            const first = touched[0];
            if (side === 'player') {
                this._playerScore += mult;
                this._playerMult = mult + 1;
            } else {
                this._aiScore += mult;
                this._aiMult = mult + 1;
            }
            scored = true;
            if (shooter) this._removeCoin(shooter);
            if (side === 'player') this._playerCoin = first;
            else this._aiCoin = first;
        }
        // 未命中：什么都不做（发射硬币保留、不计分、倍率不变）。

        if (foul) {
            if (side === 'player') this._playerMult = 1;
            else this._aiMult = 1;
            SoundManager.instance?.playSecondaryCollision(0.8);
        } else if (scored) {
            SoundManager.instance?.playCollisionCoin(1.2);
        }
        this._refreshHud();

        // 胜负：任一方同色用尽。
        if (this._isExhausted('player') || this._isExhausted('ai')) {
            this._finish(this._playerScore > this._aiScore);
            return;
        }

        // 换人。
        this._state = 'resolving';
        const token = ++this._turnToken;
        this.scheduleOnce(() => {
            if (token !== this._turnToken || this._state === 'ended') return;
            this._beginTurn(side === 'player' ? 'ai' : 'player');
        }, 0.55);
    }

    // ── 回合 / 计时 ─────────────────────────────────────────────────────

    update(deltaTime: number): void {
        if (this._state !== 'player' && this._state !== 'ai') return;
        if (!this._gl || this._paused) return;

        this._timeLeft -= deltaTime;
        this._refreshHud();
        if (this._timeLeft > 0) return;

        // 超时：取消正在蓄力的拖拽，直接换人。
        if (this._currentSide === 'player') {
            this._playerCoin?.getComponent(CoinController)?.cancelDrag();
            SoundManager.instance?.playSecondaryCollision(0.8);
            this._beginTurn('ai');
        } else {
            this._beginTurn('player');
        }
    }

    private _beginTurn(side: LadderSide): void {
        if (this._state === 'ended' || !this._gl) return;
        // 任一方同色用尽 → 结束，比分。
        if (this._isExhausted('player') || this._isExhausted('ai')) {
            this._finish(this._playerScore > this._aiScore);
            return;
        }
        // 新回合开始，清掉上一发可能残留的接触记录。
        this._shotTouched.clear();

        const gl = this._gl;
        const token = ++this._turnToken;
        this._currentSide = side;
        this._state = side;
        this._timeLeft = Math.max(1, this.turnSeconds);

        const shooter = side === 'player' ? this._playerCoin : this._aiCoin;
        gl.waitingPlayerOperation();
        gl.setOnlyCoinInteractive(shooter);
        this._refreshHud();

        if (side === 'ai') {
            this.scheduleOnce(() => {
                if (token === this._turnToken && this._state === 'ai') this._aiShoot();
            }, Math.max(0.15, this.aiDelay));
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
        const ai = this._aiCoin;
        if (!gl || !ai?.isValid) return;

        const origin = ai.position;
        const targets = this._blueCoins.filter(
            (c) => c !== ai && c?.isValid && c.active,
        );
        if (targets.length === 0) {
            // 理论上不会走到这里：用尽会在结算时直接判胜。
            this._finish(this._playerScore > this._aiScore);
            return;
        }

        // 优先选「路径上不碰到红币」的目标，避免犯规；否则退而求其次打最近的蓝币。
        let target: Node | null = null;
        let bestClear = Number.POSITIVE_INFINITY;
        let nearest: Node = targets[0];
        let bestNearest = Number.POSITIVE_INFINITY;
        for (const t of targets) {
            const d = Math.hypot(t.position.x - origin.x, t.position.y - origin.y);
            if (d < bestNearest) { bestNearest = d; nearest = t; }
            if (this._pathClearOfColor(origin, t.position, PLAYER_COLOR)) {
                if (d < bestClear) { bestClear = d; target = t; }
            }
        }
        if (!target) target = nearest;

        let angle = Math.atan2(target.position.y - origin.y, target.position.x - origin.x);
        const accuracy = Math.min(1, Math.max(0, this.aiAccuracy));
        const spread = (1 - accuracy) * 0.55;
        angle += (Math.random() * 2 - 1) * spread;

        const dist = Math.hypot(target.position.x - origin.x, target.position.y - origin.y);
        const speed = Math.min(900, Math.max(500, dist * 4)) * Math.max(0.2, this.aiShotPower);

        this._state = 'resolving';
        gl.launchCoin(ai, new Vec2(Math.cos(angle) * speed, Math.sin(angle) * speed));
    }

    private _finish(playerWon: boolean): void {
        if (this._state === 'ended') return;
        this._state = 'ended';
        this._turnToken++;
        this.setHudVisible(false);
        this._gl?.endLadderRound(playerWon);
    }

    // ── 颜色 / 用尽 ─────────────────────────────────────────────────────

    private _colorOf(coin: Node): LadderColor | null {
        if (this._redCoins.indexOf(coin) >= 0) return 'red';
        if (this._blueCoins.indexOf(coin) >= 0) return 'blue';
        return null;
    }

    /** 该方是否已用尽同色硬币（只剩当前发射硬币，无法再合法击打同色）。 */
    private _isExhausted(side: LadderSide): boolean {
        const active = side === 'player' ? this._playerCoin : this._aiCoin;
        const list = side === 'player' ? this._redCoins : this._blueCoins;
        return !list.some((c) => c !== active && !!c?.isValid && c.active);
    }

    /** 直线路径上是否避开指定颜色的硬币（用于 AI 选目标，避免犯规）。 */
    private _pathClearOfColor(from: Vec3, to: Vec3, avoid: LadderColor): boolean {
        const r = this._gl?.coinRadius ?? 32;
        const list = avoid === 'red' ? this._redCoins : this._blueCoins;
        for (const c of list) {
            if (!c?.isValid || !c.active) continue;
            if (this._pointSegDist(c.position, from, to) < 2 * r) return false;
        }
        return true;
    }

    /** 点到线段的距离（用于判断发射路径是否会蹭到对方硬币）。 */
    private _pointSegDist(p: Vec3, a: Vec3, b: Vec3): number {
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
        let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
    }

    // ── 桌面搭建 ────────────────────────────────────────────────────────

    private _spawnBoard(): void {
        const gl = this._gl!;
        const prefab = gl.coinPrefab!;
        const radius = gl.coinRadius;
        const tableW = gl.tableWidth || 1280;
        const tableH = gl.tableHeight || 720;
        const wall = gl.wallThickness;
        const safeY = Math.max(80, tableH / 2 - wall - radius - 12);
        // 不要太贴上下墙：玩家朝反方向拖拽时需要足够的屏幕空间蓄力。
        const playerY = -safeY * 0.7;
        const aiY = safeY * 0.7;

        // 双方当前发射硬币：玩家红（下）、AI 蓝（上）。
        this._playerCoin = gl.spawnCoinAt(prefab, 0, playerY, radius);
        this._aiCoin = gl.spawnCoinAt(prefab, 0, aiY, radius);
        this._redCoins.push(this._playerCoin);
        this._blueCoins.push(this._aiCoin);
        this._addColorRing(this._playerCoin, RED_RING);
        this._addColorRing(this._aiCoin, BLUE_RING);

        // 中间区域再撒 (每方数量-1) 枚同色目标，红蓝交错、混在一起（才有犯规风险）。
        const perSide = Math.max(2, Math.floor(this.coinsPerColor));
        const redTargets = perSide - 1;
        const blueTargets = perSide - 1;
        const totalTargets = redTargets + blueTargets;

        const maxX = Math.min(tableW / 2 - wall - radius - 16, 300);
        const maxY = Math.min(tableH / 2 - wall - radius - 60, 120);
        const positions = this._pickPositions(totalTargets, maxX, maxY, playerY, aiY, radius);

        // 交错分配红/蓝，使两种颜色在场上混合分布。
        // redTargets === blueTargets 且 positions.length === 两者之和（偶数），
        // 所以按奇偶严格交替即可得到准确数量。
        for (let i = 0; i < positions.length; i++) {
            const coin = gl.spawnCoinAt(prefab, positions[i].x, positions[i].y, radius);
            if (i % 2 === 0) {
                this._redCoins.push(coin);
                this._addColorRing(coin, RED_RING);
            } else {
                this._blueCoins.push(coin);
                this._addColorRing(coin, BLUE_RING);
            }
        }

        // 统一使用配置的滑动阻尼。
        const all = [...this._redCoins, ...this._blueCoins];
        for (const coin of all) {
            const rb = coin.getComponent(RigidBody2D);
            if (rb) rb.linearDamping = gl.coinDamping;
        }
    }

    /** 在中央区域随机撒点，避开双方发射硬币与彼此。 */
    private _pickPositions(
        count: number,
        maxX: number,
        maxY: number,
        playerY: number,
        aiY: number,
        radius: number,
    ): Vec3[] {
        const positions: Vec3[] = [];
        const minDist = radius * 2 + 10;
        const minDistSq = minDist * minDist;
        const guardSq = (radius * 2 + 14) * (radius * 2 + 14);
        const maxAttempts = Math.max(400, count * 120);

        for (let attempts = 0; attempts < maxAttempts && positions.length < count; attempts++) {
            const x = (Math.random() * 2 - 1) * maxX;
            const y = (Math.random() * 2 - 1) * maxY;
            if (x * x + (y - playerY) * (y - playerY) < guardSq) continue;
            if (x * x + (y - aiY) * (y - aiY) < guardSq) continue;
            let overlap = false;
            for (const p of positions) {
                const dx = p.x - x;
                const dy = p.y - y;
                if (dx * dx + dy * dy < minDistSq) { overlap = true; break; }
            }
            if (overlap) continue;
            positions.push(new Vec3(x, y, 0));
        }

        // 极端情况下随机撒点不够，用规则网格补齐，保证开局数量正确。
        const cols = 5;
        while (positions.length < count) {
            const index = positions.length;
            const x = ((index % cols) - (cols - 1) / 2) * minDist;
            const y = (Math.floor(index / cols) - 1) * minDist;
            positions.push(new Vec3(x, y, 0));
        }
        return positions;
    }

    /** 给硬币加一圈颜色描边（红/蓝），清晰区分阵营，且不受硬币贴图颜色影响。 */
    private _addColorRing(coin: Node, color: Color): void {
        const ring = new Node('ColorRing');
        ring.layer = coin.layer;
        coin.addChild(ring);
        ring.setPosition(0, 0, 0);
        ring.addComponent(UITransform).setContentSize(
            (this._gl?.coinRadius ?? 32) * 2,
            (this._gl?.coinRadius ?? 32) * 2,
        );
        const g = ring.addComponent(Graphics);
        const r = (this._gl?.coinRadius ?? 32) * 0.92;
        g.strokeColor = color;
        g.lineWidth = 5;
        g.circle(0, 0, r);
        g.stroke();
    }

    private _removeCoin(coin: Node): void {
        let idx = this._redCoins.indexOf(coin);
        if (idx >= 0) this._redCoins.splice(idx, 1);
        idx = this._blueCoins.indexOf(coin);
        if (idx >= 0) this._blueCoins.splice(idx, 1);

        const rb = coin.getComponent(RigidBody2D);
        if (rb) {
            rb.linearVelocity = new Vec2(0, 0);
            rb.angularVelocity = 0;
            rb.type = ERigidBody2DType.Static;
        }
        const ctrl = coin.getComponent(CoinController);
        if (ctrl) ctrl.isKnockingOut = true;

        // 缩放整个硬币节点，让颜色描边跟着一起消失。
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

    // ── HUD ─────────────────────────────────────────────────────────────

    private _buildHud(): void {
        const uiCanvas = director.getScene()?.getChildByName('UICanvas');
        if (!uiCanvas?.isValid) return;

        const root = new Node('Ladder_HUD');
        root.layer = uiCanvas.layer;
        uiCanvas.addChild(root);
        // 放在 UIManager 之下：正常 HUD 与退出/胜负弹窗都盖在它上面。
        const uiManagerNode = uiCanvas.getChildByName('UIManager');
        root.setSiblingIndex(uiManagerNode
            ? uiManagerNode.getSiblingIndex()
            : Math.max(0, uiCanvas.children.length - 1));

        const ut = root.addComponent(UITransform);
        ut.setContentSize(560, 86);

        const widget = root.addComponent(Widget);
        widget.isAlignTop = true;
        widget.isAbsoluteTop = true;
        widget.top = 12 + HudSafeArea.insets().top;
        widget.isAlignHorizontalCenter = true;
        widget.horizontalCenter = 0;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        this._hudRoot = root;
        this._scoreLabel = this._makeHudLabel(root, 14, 26, new Color(255, 236, 180, 255));
        this._statusLabel = this._makeHudLabel(root, -20, 20, new Color(255, 255, 255, 235));
        this._refreshHud();
    }

    private _makeHudLabel(parent: Node, y: number, size: number, color: Color): Label {
        const node = new Node('Label');
        node.layer = parent.layer;
        parent.addChild(node);
        node.setPosition(0, y, 0);

        const ut = node.addComponent(UITransform);
        ut.setContentSize(540, size + 10);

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

        const scoreText = I18n.t('ladder_score', {
            player: this._playerScore,
            ai: this._aiScore,
            pm: this._playerMult,
            am: this._aiMult,
        });
        if (scoreText !== this._lastScoreText) {
            this._lastScoreText = scoreText;
            this._scoreLabel.string = scoreText;
        }

        if (this._state === 'ended') {
            if (this._lastStatusText !== '') {
                this._lastStatusText = '';
                this._statusLabel.string = '';
            }
            return;
        }

        const turn = this._currentSide === 'player'
            ? I18n.t('ladder_your_turn')
            : I18n.t('ladder_ai_turn');
        const time = Math.max(0, this._timeLeft);
        const statusText = `${turn} · ${time.toFixed(1)}s`;
        if (statusText !== this._lastStatusText) {
            this._lastStatusText = statusText;
            this._statusLabel.string = statusText;
        }
        const low = time <= 3;
        if (low !== this._lastLowTime) {
            this._lastLowTime = low;
            this._statusLabel.color = low
                ? new Color(255, 120, 110, 255)
                : new Color(255, 255, 255, 235);
        }
    }

    protected onDestroy(): void {
        this.unscheduleAllCallbacks();
        if (this._hudRoot?.isValid) this._hudRoot.destroy();
        this._redCoins.length = 0;
        this._blueCoins.length = 0;
        this._shotTouched.clear();
        this._gl = null;
        this._hudRoot = null;
    }
}
