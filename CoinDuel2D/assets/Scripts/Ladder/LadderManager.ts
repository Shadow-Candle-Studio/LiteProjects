import {
    _decorator,
    Color,
    Component,
    director,
    ERigidBody2DType,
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
import { JuiceKit } from '../UI/JuiceKit';
import { SoundManager } from '../SoundManager';

const { ccclass, property } = _decorator;

export interface LadderOptions {
    turnSeconds?: number;
    publicCoinCount?: number;
    aiAccuracy?: number;
    aiShotPower?: number;
    aiDelay?: number;
    advantageMomentumScale?: number;
    disadvantageMomentumScale?: number;
    showCoinTypes?: boolean;
}

type LadderSide = 'player' | 'ai';
type LadderState = LadderSide | 'resolving' | 'ended';
/** 硬币属性：A 克 B，B 克 C，C 克 A */
export type LadderCoinType = 'A' | 'B' | 'C';

/** 连锁时同一枚硬币被多次修正时的速度上限，避免物理数值失控。 */
const MAX_TYPE_SPEED = 2400;

interface PendingMomentum {
    coin: Node;
    factor: number;
}

/**
 * 天梯 模式控制器（玩家 vs AI，轮流弹射）。
 *
 * 规则：
 * - 双方各有一枚「发射硬币」，这枚硬币不会消失，也不会被替换；每次轮到自己时
 *   从它当前停留的位置再次发射。
 * - 场上有固定数量的公共硬币。一发中直接或间接碰到的公共硬币都会消失，
 *   发射方每枚 +1 分。
 * - 双方轮流出手，每回合限时（默认 10 秒，可在 config.json 的 ladder 段配置）。
 *   超时（包括正在蓄力时超时）会取消蓄力并换人。
 * - 谁击落场上最后一枚公共硬币，谁获胜。
 * - AI 发射硬币和公共硬币带 A/B/C 属性并参与相克；玩家发射硬币没有属性，
 *   打击别人或被击打都不会因相克产生速度变化。
 *
 * 该类同时实现 GameLogic 的 天梯 接口（isLauncher / isPublic / onShotSettled），
 * 由 GameLogic 在碰撞与结算时回调。
 */
@ccclass('LadderManager')
export class LadderManager extends Component {
    @property({ tooltip: '每回合限时（秒）' })
    public turnSeconds: number = 10;

    @property({ tooltip: '场上公共硬币数量' })
    public publicCoinCount: number = 9;

    @property({ tooltip: 'AI 命中率 0..1（越高抖动越小）' })
    public aiAccuracy: number = 0.7;

    @property({ tooltip: 'AI 发射力度倍数' })
    public aiShotPower: number = 1;

    @property({ tooltip: 'AI 出手前等待（秒）' })
    public aiDelay: number = 0.7;

    @property({ tooltip: '克制方命中时，被命中硬币的速度倍数' })
    public advantageMomentumScale: number = 2;

    @property({ tooltip: '被克制方命中时，被命中硬币的速度倍数' })
    public disadvantageMomentumScale: number = 0.5;

    /** 调试开关：在硬币上显示 A/B/C。默认仅开发环境显示。 */
    @property({ tooltip: '调试：在硬币上显示 A/B/C' })
    public showCoinTypes: boolean = !JuiceKit.isRelease;

    private _gl: GameLogic | null = null;
    private _playerCoin: Node | null = null;
    private _aiCoin: Node | null = null;
    private _publicCoins: Node[] = [];
    /** 每枚硬币的属性（发射硬币 + 公共硬币） */
    private _coinTypes = new Map<Node, LadderCoinType>();
    /** 调试用的 A/B/C 标签节点 */
    private _typeTags: Node[] = [];
    /** 碰撞回调里记录、下一帧物理结算后统一施加的速度修正 */
    private _pendingMomentum: PendingMomentum[] = [];
    /** 本发直接或间接碰到的公共硬币（含连锁碰撞），结算时统一计分并消除。 */
    private _shotHitPublicCoins = new Set<Node>();
    private _playerScore = 0;
    private _aiScore = 0;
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
        if (typeof opts.publicCoinCount === 'number') this.publicCoinCount = opts.publicCoinCount;
        if (typeof opts.aiAccuracy === 'number') this.aiAccuracy = opts.aiAccuracy;
        if (typeof opts.aiShotPower === 'number') this.aiShotPower = opts.aiShotPower;
        if (typeof opts.aiDelay === 'number') this.aiDelay = opts.aiDelay;
        if (typeof opts.advantageMomentumScale === 'number') {
            this.advantageMomentumScale = opts.advantageMomentumScale;
        }
        if (typeof opts.disadvantageMomentumScale === 'number') {
            this.disadvantageMomentumScale = opts.disadvantageMomentumScale;
        }
        if (typeof opts.showCoinTypes === 'boolean') this.showCoinTypes = opts.showCoinTypes;
    }

    public get playerScore(): number { return this._playerScore; }
    public get aiScore(): number { return this._aiScore; }
    public get publicCoinsLeft(): number { return this._publicCoins.length; }
    public get hudNode(): Node | null { return this._hudRoot; }

    /** 建好桌面与 HUD。返回 false 表示缺少必需的 prefab。 */
    public setup(gl: GameLogic): boolean {
        if (this._started) return true;
        if (!gl?.coinPrefab) {
            console.warn('[天梯] GameLogic.coinPrefab 未设置，无法建立 天梯 桌面');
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
        this._state = 'player';
        this._currentSide = 'player';
        this._beginTurn('player');
    }

    public setHudVisible(visible: boolean): void {
        if (this._hudRoot?.isValid) this._hudRoot.active = visible;
    }

    /** 退出确认弹窗等场景下暂停回合计时与 AI 出手。 */
    public setPaused(paused: boolean): void {
        this._paused = paused;
    }

    /** 调试开关：是否在硬币上显示 A/B/C。 */
    public setShowCoinTypes(show: boolean): void {
        this.showCoinTypes = show;
        for (const tag of this._typeTags) {
            if (tag?.isValid) tag.active = show;
        }
    }

    public toggleCoinTypes(): void {
        this.setShowCoinTypes(!this.showCoinTypes);
    }

    // ── GameLogic 天梯 接口 ───────────────────────────────────────────────

    /** 是否是双方那枚「不会消失」的发射硬币。 */
    public isLauncher(node: Node): boolean {
        return node === this._playerCoin || node === this._aiCoin;
    }

    /** 是否仍是场上的公共硬币（打掉后立刻移出列表）。 */
    public isPublic(node: Node): boolean {
        return this._publicCoins.indexOf(node) >= 0;
    }

    /** 只有玩家回合、且对象是玩家自己的发射硬币时，才允许玩家拖动。 */
    public canPlayerLaunch(coin: Node): boolean {
        return coin === this._playerCoin && this._state === 'player';
    }

    /**
     * GameLogic 在任意两枚硬币接触时调用（含连锁碰撞）。
     *
     * 判定「撞击方」：
     * - 当前发射硬币参与的碰撞，它一定是撞击方；
     * - 其余连锁碰撞，按接触瞬间谁在朝对方运动/谁更快来判定。
     *
     * 被撞方的速度修正会先入队，在下一帧物理结算完成后统一应用。
     */
    public onCoinCollision(a: Node, b: Node): void {
        if (this._state === 'ended') return;

        // 直接或间接碰到都计分：只要这一发还在飞行/连锁结算中，
        // 任何与公共硬币发生的接触都记下来，到结算时统一处理。
        if (this._state === 'resolving') {
            if (this.isPublic(a)) this._shotHitPublicCoins.add(a);
            if (this.isPublic(b)) this._shotHitPublicCoins.add(b);
        }

        const typeA = this._coinTypes.get(a);
        const typeB = this._coinTypes.get(b);
        // 任意一方没有属性（玩家硬币）就完全不参与相克：
        // 玩家打击别人、或被别人击中，都不会有类型导致的速度变化。
        if (!typeA || !typeB) return;

        let hitter = a;
        let target = b;
        const active = this._gl?.activeShotCoin ?? null;
        if (active === b) {
            hitter = b;
            target = a;
        } else if (active !== a) {
            const pick = this._pickHitter(a, b);
            if (!pick) return;
            hitter = pick.hitter;
            target = pick.target;
        }

        const hitterType = this._coinTypes.get(hitter);
        const targetType = this._coinTypes.get(target);
        if (!hitterType || !targetType) return;

        let factor = 1;
        if (this._beats(hitterType, targetType)) {
            factor = this.advantageMomentumScale;
        } else if (this._beats(targetType, hitterType)) {
            factor = this.disadvantageMomentumScale;
        }
        if (factor === 1) return;

        this._pendingMomentum.push({ coin: target, factor });
    }

    /** 连锁碰撞里没有「当前发射硬币」时，按闭合速度判断谁撞谁。 */
    private _pickHitter(a: Node, b: Node): { hitter: Node; target: Node } | null {
        const dx = b.position.x - a.position.x;
        const dy = b.position.y - a.position.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.001) return null;

        const nx = dx / dist;
        const ny = dy / dist;
        const va = a.getComponent(RigidBody2D)?.linearVelocity;
        const vb = b.getComponent(RigidBody2D)?.linearVelocity;
        const aTowardB = va ? va.x * nx + va.y * ny : 0;
        const bTowardA = vb ? -(vb.x * nx + vb.y * ny) : 0;
        if (aTowardB <= 0 && bTowardA <= 0) return null;

        return aTowardB >= bTowardA
            ? { hitter: a, target: b }
            : { hitter: b, target: a };
    }

    private _beats(attacker: LadderCoinType, defender: LadderCoinType): boolean {
        return (attacker === 'A' && defender === 'B')
            || (attacker === 'B' && defender === 'C')
            || (attacker === 'C' && defender === 'A');
    }

    /** 在物理结算完成后统一施加被撞方的速度倍数，避免读到碰撞前的 0 速度。 */
    private _flushMomentum(): void {
        if (this._pendingMomentum.length === 0) return;
        if (this._state === 'ended') {
            this._pendingMomentum.length = 0;
            return;
        }

        for (const item of this._pendingMomentum) {
            const coin = item.coin;
            if (!coin?.isValid || !coin.active) continue;
            const ctrl = coin.getComponent(CoinController);
            if (ctrl?.isKnockingOut) continue;
            const rb = coin.getComponent(RigidBody2D);
            if (!rb) continue;

            const v = rb.linearVelocity;
            const speed = Math.hypot(v.x, v.y);
            if (speed < 1e-4) continue;

            let scale = item.factor;
            // 连锁叠加时给一个上限，避免速度无限放大、穿透碰撞体。
            if (scale > 1 && speed * scale > MAX_TYPE_SPEED) {
                scale = Math.max(1, MAX_TYPE_SPEED / speed);
            }
            rb.linearVelocity = new Vec2(v.x * scale, v.y * scale);
        }
        this._pendingMomentum.length = 0;
    }

    /** GameLogic 在硬币真正发射后调用。 */
    public onShotLaunched(_coin: Node): void {
        if (this._state !== 'player' && this._state !== 'ai') return;
        this._shotHitPublicCoins.clear();
        this._state = 'resolving';
        this._refreshHud();
    }

    /**
     * GameLogic 在所有硬币静止、准备结算时调用。
     * 这里决定这一发打掉了哪些公共硬币、加分，并安排下一回合。
     */
    public onShotSettled(): void {
        if (this._state === 'ended' || !this._gl) return;

        const side = this._currentSide;

        // 直接命中（GameLogic 记录的当前发射硬币首次碰撞）+
        // 间接命中（连锁碰撞中所有接触过的公共硬币）合并去重。
        const hitSet = new Set<Node>();
        for (const coin of this._gl.ladderHitCoins) {
            if (coin && coin.isValid && coin.active && this.isPublic(coin)) hitSet.add(coin);
        }
        for (const coin of this._shotHitPublicCoins) {
            if (coin && coin.isValid && coin.active && this.isPublic(coin)) hitSet.add(coin);
        }
        this._shotHitPublicCoins.clear();

        const hits = Array.from(hitSet);
        for (const coin of hits) this._removePublicCoin(coin);

        if (hits.length > 0) {
            if (side === 'player') {
                this._playerScore += hits.length;
                this._gl.addLadderScore(hits.length);
            } else {
                this._aiScore += hits.length;
            }
            SoundManager.instance?.playCollisionCoin(1.2);
        }
        this._refreshHud();

        this._state = 'resolving';
        const token = ++this._turnToken;

        // 最后一枚公共硬币被击落：击落它的一方获胜（哪怕这一发同时打掉多枚）。
        if (this._publicCoins.length === 0) {
            this.scheduleOnce(() => {
                if (token === this._turnToken) this._finish(side === 'player');
            }, 0.7);
            return;
        }

        this.scheduleOnce(() => {
            if (token !== this._turnToken || this._state === 'ended') return;
            this._beginTurn(side === 'player' ? 'ai' : 'player');
        }, 0.55);
    }

    // ── 回合 / 计时 ─────────────────────────────────────────────────────

    update(deltaTime: number): void {
        // 碰撞回调发生在物理步内，修正统一放到物理步之后再施加。
        this._flushMomentum();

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

        // 新回合开始，清掉上一发可能残留的碰撞记录。
        this._shotHitPublicCoins.clear();

        const gl = this._gl;
        const token = ++this._turnToken;
        this._currentSide = side;
        this._state = side;
        this._timeLeft = Math.max(1, this.turnSeconds);

        const shooter = side === 'player' ? this._playerCoin : this._aiCoin;
        // 回到可操作状态，但只解锁当前出手方的那一枚。
        gl.waitingPlayerOperation();
        gl.setOnlyCoinInteractive(shooter);
        this._tintLaunchers();
        this._refreshHud();

        if (side === 'ai') {
            this.scheduleOnce(() => {
                if (token === this._turnToken && this._state === 'ai') this._aiShoot();
            }, Math.max(0.15, this.aiDelay));
        }
    }

    private _aiShoot(): void {
        if (this._paused) {
            // 弹窗期间不改变出手顺序，稍后重试。
            const token = this._turnToken;
            this.scheduleOnce(() => {
                if (token === this._turnToken && this._state === 'ai') this._aiShoot();
            }, 0.2);
            return;
        }
        const gl = this._gl;
        const ai = this._aiCoin;
        if (!gl || !ai?.isValid) return;

        const targets = this._publicCoins.filter((coin) => coin?.isValid && coin.active);
        if (targets.length === 0) {
            // 理论上不会走到这里：最后一枚会在结算时直接判胜。
            this._finish(false);
            return;
        }

        const origin = ai.position;
        let target = targets[0];
        let bestDist = Number.POSITIVE_INFINITY;
        for (const coin of targets) {
            const d = Math.hypot(coin.position.x - origin.x, coin.position.y - origin.y);
            if (d < bestDist) {
                bestDist = d;
                target = coin;
            }
        }

        let angle = Math.atan2(target.position.y - origin.y, target.position.x - origin.x);
        const accuracy = Math.min(1, Math.max(0, this.aiAccuracy));
        const spread = (1 - accuracy) * 0.55;
        angle += (Math.random() * 2 - 1) * spread;

        // 阻尼会快速吃掉速度，按距离给一个足够走到的初速，同时设上限避免穿模。
        // 上限略高于玩家在屏幕范围内能拖出的力度，保证 AI 不会因为够不到目标而永远空挥。
        const speed = Math.min(900, Math.max(500, bestDist * 4)) * Math.max(0.2, this.aiShotPower);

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

        this._playerCoin = gl.spawnCoinAt(prefab, 0, playerY, radius);
        this._aiCoin = gl.spawnCoinAt(prefab, 0, aiY, radius);
        this._tagLauncher(this._playerCoin, I18n.t('ladder_you'), new Color(90, 180, 255, 255));
        this._tagLauncher(this._aiCoin, I18n.t('ladder_ai'), new Color(255, 110, 110, 255));

        const maxX = Math.min(tableW / 2 - wall - radius - 16, 300);
        const maxY = Math.min(tableH / 2 - wall - radius - 60, 120);
        const positions = this._pickPublicPositions(
            Math.max(1, Math.floor(this.publicCoinCount)),
            maxX,
            maxY,
            playerY,
            aiY,
            radius,
        );
        for (const pos of positions) {
            this._publicCoins.push(gl.spawnCoinAt(prefab, pos.x, pos.y, radius));
        }

        // 统一使用配置的滑动阻尼（天梯 不走 _setCoinsInteraction 的全员解锁流程）。
        const all = [this._playerCoin, this._aiCoin, ...this._publicCoins];
        // 玩家硬币没有属性：不进入类型表、不显示 A/B/C；AI 发射硬币和公共硬币正常分配。
        const typedCoins = [this._aiCoin, ...this._publicCoins];
        this._assignCoinTypes(typedCoins);
        for (const coin of all) {
            const rb = coin.getComponent(RigidBody2D);
            if (rb) rb.linearDamping = gl.coinDamping;
            const type = this._coinTypes.get(coin);
            if (type) this._addTypeBadge(coin, type);
        }
    }

    /** 把 A/B/C 洗牌后平均分给 AI 发射硬币和公共硬币，保证三种属性都会出现。 */
    private _assignCoinTypes(coins: Node[]): void {
        const base: LadderCoinType[] = ['A', 'B', 'C'];
        const bag: LadderCoinType[] = [];
        while (bag.length < coins.length) bag.push(...base);
        for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = bag[i];
            bag[i] = bag[j];
            bag[j] = tmp;
        }
        for (let i = 0; i < coins.length; i++) {
            this._coinTypes.set(coins[i], bag[i]);
        }
    }

    /** 在硬币正中叠一个字母标签；由 showCoinTypes 开关控制显隐。 */
    private _addTypeBadge(coin: Node, type: LadderCoinType): void {
        const tag = new Node('LadderType');
        tag.layer = coin.layer;
        coin.addChild(tag);
        tag.setPosition(0, 0, 0);

        const ut = tag.addComponent(UITransform);
        ut.setContentSize(56, 56);
        const lbl = tag.addComponent(Label);
        lbl.string = type;
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = 30;
        lbl.lineHeight = 34;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = this._typeColor(type);
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(15, 18, 26, 235);
        lbl.outlineWidth = 4;

        tag.active = this.showCoinTypes;
        this._typeTags.push(tag);
    }

    private _typeColor(type: LadderCoinType): Color {
        if (type === 'A') return new Color(255, 120, 105, 255);
        if (type === 'B') return new Color(125, 235, 150, 255);
        return new Color(130, 190, 255, 255);
    }

    /** 在中央区域随机撒公共硬币，避开双方发射硬币与彼此。 */
    private _pickPublicPositions(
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

    /** 在发射硬币上方挂一个「你 / AI」标签，并给硬币一个阵营色。 */
    private _tagLauncher(coin: Node, text: string, color: Color): void {
        const sprite = CoinController.getCoinSprite(coin);
        if (sprite) sprite.color = color;

        const tag = new Node('LadderTag');
        tag.layer = coin.layer;
        coin.addChild(tag);
        tag.setPosition(0, (this._gl?.coinRadius ?? 32) + 22, 0);
        const ut = tag.addComponent(UITransform);
        ut.setContentSize(120, 30);
        const lbl = tag.addComponent(Label);
        lbl.string = text;
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = 20;
        lbl.lineHeight = 24;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(20, 22, 30, 220);
        lbl.outlineWidth = 2;
    }

    /** showIndicator(false) 会把硬币刷白，换回合后重新上阵营色。 */
    private _tintLaunchers(): void {
        const player = CoinController.getCoinSprite(this._playerCoin);
        if (player) player.color = new Color(90, 180, 255, 255);
        const ai = CoinController.getCoinSprite(this._aiCoin);
        if (ai) ai.color = new Color(255, 110, 110, 255);
    }

    private _removePublicCoin(coin: Node): void {
        const index = this._publicCoins.indexOf(coin);
        if (index >= 0) this._publicCoins.splice(index, 1);

        const rb = coin.getComponent(RigidBody2D);
        if (rb) {
            rb.linearVelocity = new Vec2(0, 0);
            rb.angularVelocity = 0;
            rb.type = ERigidBody2DType.Static;
        }
        const ctrl = coin.getComponent(CoinController);
        if (ctrl) ctrl.isKnockingOut = true;

        // 缩放整个硬币节点，让 A/B/C 标签跟着一起消失。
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
        ut.setContentSize(520, 86);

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
        ut.setContentSize(500, size + 10);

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
            left: this._publicCoins.length,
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
        this._pendingMomentum.length = 0;
        this._shotHitPublicCoins.clear();
        this._typeTags.length = 0;
        this._coinTypes.clear();
        this._gl = null;
        this._hudRoot = null;
    }
}
