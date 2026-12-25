import { _decorator, Component, Node, Vec2, Vec3, Color, Graphics, Label, Sprite, SpriteFrame, Texture2D, RigidBody2D, ERigidBody2DType, PhysicsSystem2D, Contact2DType, Collider2D, UITransform, CircleCollider2D, AnimationComponent, Camera, EventMouse, EventTouch, Prefab, instantiate, Tween, tween, input, Input, AudioClip, view } from 'cc';
import { Bomb } from './Effects/Bomb';
import { BombCoinMarker } from './BombCoinMarker';
import { MudController } from './Effects/MudController';
import { CoinController } from './CoinController';
import { HitEffectManager } from './HitEffectManager';
import { Leaderboard } from './Leaderboard';
import { SoundManager } from './SoundManager';
import { TutorialManager } from './TutorialManager';
import { BehaviorRegistry } from './Behaviors/BehaviorRegistry';
import { BehaviorResolver } from './Behaviors/BehaviorResolver';
import { BehaviorBase } from './Behaviors/BehaviorBase';
import './Behaviors/FreezeBehavior';
import './Behaviors/FlashStepBehavior';
import './Behaviors/KnockbackBehavior';
import { AssetSyncManager } from './Meme/AssetSyncManager';
import { RunProgressionManager } from './RunProgressionManager';
import { FailureAnalysisManager } from './FailureAnalysisManager';
import type { FailCardRect } from './FailureAnalysisManager';
import { WorldStatsDisplay } from './WorldStatsDisplay';
import { FakeCoinDecoy } from './FakeCoinDecoy';
import { GameLogicInterpreter, ModRuntimeHost } from './Mod/GameLogicInterpreter';
import { TableController } from './TableController';
import { JuiceKit } from './UI/JuiceKit';
import { Haptics } from './UI/Haptics';
import { DvdBackdrop } from './UI/DvdBackdrop';
import { HitboxIndicator } from './UI/HitboxIndicator';
import { MemeChainLink } from './Meme/MemeChainLink';
const { ccclass, property } = _decorator;

enum GamePhase {
    WAITING_PLAYER, // 等待操作
    ANIMATING,      // 硬币飞行/物理运动中
    SETTLING,       // 物理已静止，进行结算
    TAP_RESTART,    // 失敗後等待點擊倒流
    REVERSING,      // 時光倒流 0.3 秒
}

/**
 * 天梯模式运行时接口。
 *
 * GameLogic 在天梯下不再走「A 打 B、A 消失、下一发用 B」的常规结算，
 * 而是把碰撞归类（发射硬币 / 公共硬币）和结算交给模式控制器。
 */
export interface ILadderRuntime {
    /** 发射硬币真正出手后回调 */
    onShotLaunched?(coin: Node): void;
    /** 所有硬币静止、准备结算时回调 */
    onShotSettled(): void;
    /** 玩家当前能否直接拖动这枚硬币（AI 的发射硬币永远不可由玩家操作） */
    canPlayerLaunch?(coin: Node): boolean;
    /** 场上任意两枚硬币发生接触（含发射硬币之外的连锁碰撞），用于间接犯规判定 */
    onCoinContact?(a: Node, b: Node): void;
    /** 本次直接命中是否为「打中最后一枚」终结一击（用于触发终结技特效） */
    isLastCoinFinisher?(hitCoin: Node): boolean;
}

@ccclass('GameLogic')
export class GameLogic extends Component {

    @property({ type: Node, tooltip: "所有硬币的父节点" })
    public coinGroup: Node = null!;

    public tableWidth: number = 1280;

    public tableHeight: number = 720;

    @property({ tooltip: "硬币半径" })
    public coinRadius: number = 24;

    @property({ tooltip: "判定静止的速度阈值" })
    public speedThreshold: number = 0.05;

    @property({ tooltip: "速度映射系数：拖拽距离 × 系数 = 发射初速度" })
    public velocityFactor: number = 0.5;

    @property({ tooltip: "硬币滑动阻尼（值越大摩擦越大，减速越快）" })
    public coinDamping: number = 2;

    @property({ type: HitEffectManager, tooltip: "击中特效管理器（控制拖拽拉近/发射追踪/暂停/震动/粒子/碰撞追踪/恢复）" })
    public hitEffectManager: HitEffectManager | null = null;

    /** 由 GameScene 在初始化时注入。Meme 硬幣也用這顆 prefab。 */
    public coinPrefab: Prefab | null = null;
    /** 由 GameScene 在初始化时注入 */
    public blockerPrefab: Prefab | null = null;
    /** 由 GameScene 在初始化时注入 */
    public mudPrefab: Prefab | null = null;
    /** 由 GameScene 在初始化时注入 */
    public explosionPrefab: Prefab | null = null;

    @property({ tooltip: "炸弹爆炸推力半径（硬币中心在此范围内会被推开）" })
    public bombPushRadius: number = 200;

    @property({ tooltip: "炸弹爆炸推力大小（越大推开越远）" })
    public bombPushForce: number = 500;

    @property({ tooltip: "炸弹对泥潭的推力系数（相对于硬币推力的比例，0.333 = 硬币的1/3）" })
    public bombMudPushFactor: number = 0.333;

    @property({ tooltip: "瞄准线长度系数（拖动距离 × 系数 = 瞄准线长度）" })
    public aimLineFactor: number = 2;

    @property({ tooltip: "泥潭内硬币滑动阻尼（越大减速越明显）" })
    public mudDamping: number = 8;

    // ── 围墙与缺口数据（每局由 GameScene 从 TableController 同步） ──
    /** 围墙厚度 */
    public wallThickness: number = 8;
    /** 本局所有缺口 */
    public gaps: { side: number; center: number }[] = [];
    /** 缺口宽度 */
    public gapWidth: number = 80;

    // @property({ type: Graphics, tooltip: "拖拽引导线绘制组件" })
    // public dragGraphics: Graphics = null!;

    private _currentPhase: GamePhase = GamePhase.WAITING_PLAYER;

    /** 当前游戏阶段，切换时重置闲置计时 */
    private set currentPhase(value: GamePhase) {
        this._currentPhase = value;
        this.tutorialManager?.resetIdleTimer();
    }

    private get currentPhase(): GamePhase {
        return this._currentPhase;
    }

    /** 供 CoinController 判断是否处于可操作阶段（教程自救用）。 */
    public get isWaitingPlayer(): boolean {
        return this._currentPhase === GamePhase.WAITING_PLAYER;
    }

    public get isAnimating(): boolean {
        return this._currentPhase === GamePhase.ANIMATING;
    }

    /** 是否已指定下一發唯一可操作的硬幣（鏡頭還原期間）。 */
    public get hasPendingShooter(): boolean {
        return !!this._pendingLockedCoin || !!this._lockedCoin;
    }
    public coinHitCount: number = 0;
    public coinFallCount: number = 0;
    private _activeShotCoin: Node | null = null;
    private _lockedCoin: Node | null = null;
    private _lastHitCoin: Node | null = null;
    /** 這一發打到的第二枚硬幣，失敗回放時閃紅。 */
    private _foulCoin: Node | null = null;
    /** 這一發射已經計過分的硬幣。同一枚被碰到兩次只算 1 次。 */
    private _hitCoinsThisShot: Set<Node> = new Set();
    /** 本次发射中直接或连锁碰到的所有非发射硬币（A→B→C 也会计入 C，用于 2+ 犯规判定）。 */
    private _touchedCoinsThisShot: Set<Node> = new Set();
    /** 发射硬币在首次击中目标硬币前反弹墙面的次数（用于 1-Rail / 2-Rail Bank Shot 加成）。 */
    private _preHitWallBounces: number = 0;

    /** 本次发射击中目标前的反弹墙面次数（供天梯/战役结算 Bank Shot 奖励）。 */
    public get preHitWallBounces(): number {
        return this._preHitWallBounces;
    }
    private _gameStartTime: number = 0;
    /** 出手前硬幣快照，時光倒流時還原。 */
    private _shotSnapshot: { node: Node; x: number; y: number; vx: number; vy: number; shooter: boolean }[] = [];
    private _rewindFrom: { node: Node; x: number; y: number; toX: number; toY: number; shooter: boolean }[] = [];
    private _rewindElapsed = 0;
    private readonly _rewindDuration = 0.3;
    private _fallen = new Set<Node>();
    private _awaitingTapRestart = false;
    private _tapArmedAt = 0;
    private _run: RunProgressionManager | null = null;
    private _failHints: FailureAnalysisManager | null = null;
    private _worldStats: WorldStatsDisplay | null = null;
    /** Geometry Dash 式節奏音高。只有完全沒打中才回到 1。 */
    private _rhythmPitch = 1;

    /** 炸彈爆炸洗牌尚未完成時，暫停「全部靜止」判定，避免提前結算。 */
    private _shufflePending = false;
    /** 等待連鎖炸彈：上一顆爆炸動畫播完 + 0.2 秒前，不觸發下一顆。 */
    private _bombChainHold = false;
    /** 用於取消尚未執行的洗牌 / 連鎖（例如立即開始新一回合）。 */
    private _shuffleToken = 0;
    /** 爆炸洗牌延遲（爆炸環覆蓋桌面所需時間）。 */
    private static readonly _BOMB_SHUFFLE_DELAY = 0.5;
    /** 連續炸彈之間的間隔（上一段爆炸動畫結束後）。 */
    private static readonly _BOMB_CHAIN_DELAY = 0.2;
    /** 爆炸動畫時長兜底（Explosion.prefab 的 bomb.anim 約 1.283 秒）。 */
    private static readonly _BOMB_FX_DURATION = 1.3;

    /** 场上所有道具节点（障碍物 + 陷阱），关卡开始时统一清理 */
    private _props: Node[] = [];

    /** 场上所有泥潭区域节点（硬币中心进入后提高摩擦阻尼） */
    private _muds: Node[] = [];

    /** 场上所有炸弹硬币节点（被撞击静止后触发爆炸） */
    private _bombCoins: Node[] = [];

    @property({ type: Node, tooltip: "所有瞄准线节点的父节点" })
    public aimGroup: Node = null!;
    /** 瞄准线圆点对象池 */
    private _aimDots: Node[] = [];
    private _aimDotIdx: number = 0;
    /** Ghost Coin 预览节点与绘图组件 */
    private _ghostCoin: Node | null = null;
    private _ghostCoinGfx: Graphics | null = null;
    /** 瞄准几何遥测（坐标 + 角度 + 力度）与预测停球刻度 */
    private _aimTelemetryNode: Node | null = null;
    private _aimTelemetryBg: Graphics | null = null;
    private _aimTelemetryLabel: Label | null = null;
    private _aimStopMarker: Graphics | null = null;
    private _aimVector: { active: boolean; fromX: number; fromY: number; dirX: number; dirY: number } = {
        active: false,
        fromX: 0,
        fromY: 0,
        dirX: 0,
        dirY: 0,
    };

    /** Latest live aim ray for RaycastOverlay's focused Scratch aim cone. */
    public getAimVector(): Readonly<{ active: boolean; fromX: number; fromY: number; dirX: number; dirY: number }> {
        return this._aimVector;
    }

    /** Active solid blocker obstacles (excludes mud sensors and 2.5D base shadow nodes). */
    public getBlockerCircles(): { x: number; y: number; r: number }[] {
        const out: { x: number; y: number; r: number }[] = [];
        for (const p of this._props) {
            if (!p?.isValid || !p.active) continue;
            if (p.name === 'BlockerBase25D') continue;
            if (this._muds.indexOf(p) >= 0) continue;
            const cc = p.getComponent(CircleCollider2D);
            const ut = p.getComponent(UITransform);
            const r = cc && cc.radius > 0 ? cc.radius : (ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : 36);
            out.push({ x: p.position.x, y: p.position.y, r });
        }
        return out;
    }
    /** 圆点共用的白色 spriteFrame（启动时创建） */
    private _dotFrame: SpriteFrame | null = null;

    /** 场上泥潭区域列表 */
    public get muds(): Node[] {
        return this._muds;
    }

    // ── 摄像机追踪 ──
    private _mainCameraNode: Node | null = null;
    private _mainCameraComp: Camera | null = null;
    private _originalCamPos: Vec3 = new Vec3();
    private _defaultOrthoHeight: number = 0;

    /** 慢动作是否生效中 */
    private _isSlowMotion: boolean = false;

    /** 慢动作开始时间（毫秒） */
    private _slowMotionStartTime: number = 0;

    // ── 教程管理器 ──
    /** 教程管理器引用（由 GameScene 注入，可为 null） */
    public tutorialManager: TutorialManager | null = null;

    /** Stage Mode only: tint and scale aim dots by soft / medium / strong shot power. */
    public enablePowerAimFeedback: boolean = false;
    /** Stage Mode only: stop aiming dots at the first static blocker obstacle. */
    public enableObstacleAimLine: boolean = false;

    /** 非空时表示当前是天梯模式，结算与碰撞归类交给它处理。 */
    public ladder: ILadderRuntime | null = null;
    /** 示例回放模式中禁止玩家拖拽硬币（仅允许自动演示发射）。 */
    public inputLocked: boolean = false;

    /** 教程模式下是否允许拖动这枚硬币 */
    public canLaunchCoin(coin: Node): boolean {
        if (this.tutorialManager?.isActive()) {
            return this.tutorialManager.onCoinDragStart(coin);
        }
        return true;
    }

    /** 慢动作最长持续毫秒数 */
    private readonly _slowMotionMaxDuration: number = 3000;

    /** 设置拖拽距离（由 CoinController 每帧更新），委托给 HitEffectManager */
    public setDragDistance(dist: number): void {
        this.hitEffectManager?.setDragDistance(dist);
        this.tutorialManager?.onDragPowerChanged(dist, this.velocityFactor);
        // Phone tick each time the pull crosses into a new power band (soft → medium → strong).
        const tier = dist > 0 ? GameLogic.computeLaunchPowerProfile(dist, this.velocityFactor).tier : null;
        if (tier && this._dragTier && tier !== this._dragTier) Haptics.tap();
        this._dragTier = tier;
    }

    private _dragTier: 'soft' | 'medium' | 'strong' | null = null;

    /** Enable aim enhancements only for normal campaign Stage Mode (never Ladder, Scratch, or explicit mods). */
    public static shouldEnableStageAimFeedback(
        isLevelMode: boolean,
        hasLevelData: boolean,
        isScratchPack: boolean,
        hasExplicitModQuery: boolean,
    ): boolean {
        return isLevelMode && hasLevelData && !isScratchPack && !hasExplicitModQuery;
    }

    /** Classify a drag length into soft, medium, or strong power bands from existing launch scaling. */
    public static computeLaunchPowerProfile(dragLength: number, velocityFactor: number): {
        tier: 'soft' | 'medium' | 'strong';
        ratio: number;
        launchSpeed: number;
        color: [number, number, number];
        dotSize: number;
        maxAlpha: number;
    } {
        const safeDrag = Number.isFinite(dragLength) ? Math.max(0, dragLength) : 0;
        const safeFactor = Number.isFinite(velocityFactor) ? Math.max(0, velocityFactor) : 0;
        const launchSpeed = safeDrag * safeFactor;
        const fullPower = Math.max(1, safeFactor * 400);
        const ratio = launchSpeed / fullPower;

        if (ratio < 0.35) {
            return {
                tier: 'soft',
                ratio,
                launchSpeed,
                color: [100, 225, 255],
                dotSize: 5,
                maxAlpha: 220,
            };
        }
        if (ratio < 0.75) {
            return {
                tier: 'medium',
                ratio,
                launchSpeed,
                color: [255, 225, 85],
                dotSize: 6.5,
                maxAlpha: 225,
            };
        }
        return {
            tier: 'strong',
            ratio,
            launchSpeed,
            color: [255, 105, 70],
            dotSize: 8,
            maxAlpha: 240,
        };
    }

    /** Nearest non-negative hit distance along a ray against an expanded circle, or null on miss. */
    public static intersectRayCircle(
        originX: number,
        originY: number,
        dirX: number,
        dirY: number,
        centerX: number,
        centerY: number,
        combinedRadius: number,
        maxDistance: number,
    ): number | null {
        if (combinedRadius <= 0 || maxDistance < 0) return null;
        const dLen = Math.hypot(dirX, dirY);
        if (dLen < 1e-6) return null;
        const ux = dirX / dLen;
        const uy = dirY / dLen;

        const ox = originX - centerX;
        const oy = originY - centerY;
        const b = ox * ux + oy * uy;
        // Moving perpendicular or away from center never enters the obstacle forward along the ray.
        if (b >= 0) return null;

        const c = ox * ox + oy * oy - combinedRadius * combinedRadius;
        if (c <= 0) return 0;

        const disc = b * b - c;
        if (disc <= 0) return null;

        const t = -b - Math.sqrt(disc);
        if (t < 0 || t > maxDistance) return null;
        return t;
    }

    /** Find the earliest swept-circle obstacle contact within maxDistance along a segment. */
    public static findEarliestObstacleHit(
        originX: number,
        originY: number,
        dirX: number,
        dirY: number,
        maxDistance: number,
        coinRadius: number,
        obstacles: ReadonlyArray<{ x: number; y: number; radius: number }>,
    ): {
        distance: number;
        x: number;
        y: number;
        obstacleX: number;
        obstacleY: number;
        obstacleRadius: number;
    } | null {
        if (!obstacles || obstacles.length === 0 || maxDistance < 0) return null;
        const dLen = Math.hypot(dirX, dirY);
        if (dLen < 1e-6) return null;
        const ux = dirX / dLen;
        const uy = dirY / dLen;

        let bestT = Number.POSITIVE_INFINITY;
        let bestObs: { x: number; y: number; radius: number } | null = null;
        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            const combined = Math.max(0, coinRadius) + Math.max(0, obs.radius);
            const t = GameLogic.intersectRayCircle(
                originX,
                originY,
                ux,
                uy,
                obs.x,
                obs.y,
                combined,
                maxDistance,
            );
            if (t !== null && t < bestT) {
                bestT = t;
                bestObs = obs;
            }
        }
        if (!Number.isFinite(bestT) || !bestObs) return null;
        return {
            distance: bestT,
            x: originX + ux * bestT,
            y: originY + uy * bestT,
            obstacleX: bestObs.x,
            obstacleY: bestObs.y,
            obstacleRadius: bestObs.radius,
        };
    }

    /** Return true when the segment from A to B intersects or starts inside a circle. */
    public static doesSegmentIntersectCircle(
        ax: number,
        ay: number,
        bx: number,
        by: number,
        cx: number,
        cy: number,
        radius: number,
    ): boolean {
        if (radius <= 0) return false;
        const abx = bx - ax;
        const aby = by - ay;
        const lenSq = abx * abx + aby * aby;
        const t = lenSq > 1e-8
            ? Math.max(0, Math.min(1, ((cx - ax) * abx + (cy - ay) * aby) / lenSq))
            : 0;
        const dx = ax + abx * t - cx;
        const dy = ay + aby * t - cy;
        return dx * dx + dy * dy <= radius * radius;
    }

    public static readonly WALL_BOUNCE_RESTITUTION = 0.82;
    public static readonly PIXELS_PER_METER = 32;
    public static readonly POST_WALL_AIM_LENGTH = 50;

    /** Compute the aim center polyline together with reliable direct-shot contact data. */
    public static computeAimPathWithContact(
        fromX: number,
        fromY: number,
        dirX: number,
        dirY: number,
        aimLength: number,
        limitX: number,
        limitY: number,
        gapHalf: number,
        hitsGap: (edge: number, coord: number, gapHalf: number) => boolean,
        obstacles: ReadonlyArray<{ x: number; y: number; radius: number }>,
        coinRadius: number,
        options?: {
            wallRestitution?: number;
            launchSpeed?: number;
            coinDamping?: number;
            speedThreshold?: number;
            pixelsPerMeter?: number;
            maxBounces?: number;
            postBounceMaxLength?: number;
            allowPostBounceContact?: boolean;
            unreliableZones?: ReadonlyArray<{ x: number; y: number; radius: number }>;
        },
    ): {
        points: { x: number; y: number }[];
        contactHit: {
            x: number;
            y: number;
            obstacleX: number;
            obstacleY: number;
            obstacleRadius: number;
        } | null;
    } {
        const len = Math.hypot(dirX, dirY);
        if (len < 0.001 || aimLength <= 0) return { points: [], contactHit: null };
        let dx = dirX / len;
        let dy = dirY / len;

        const eps = 0.25;
        let x = Math.max(-limitX, Math.min(limitX, fromX));
        let y = Math.max(-limitY, Math.min(limitY, fromY));
        const pts: { x: number; y: number }[] = [{ x, y }];
        let contactHit: {
            x: number;
            y: number;
            obstacleX: number;
            obstacleY: number;
            obstacleRadius: number;
        } | null = null;
        let remaining = aimLength;

        const restitution = Math.max(0, Math.min(1, options?.wallRestitution ?? GameLogic.WALL_BOUNCE_RESTITUTION));
        const hasLaunchSpeed = options?.launchSpeed !== undefined && Number.isFinite(options.launchSpeed);
        const stopSpeed = Math.max(0, options?.speedThreshold ?? 0);
        const damping = options?.coinDamping ?? 0;
        const ppm = options?.pixelsPerMeter ?? GameLogic.PIXELS_PER_METER;
        const maxBounces = Math.max(0, Math.floor(options?.maxBounces ?? 8));
        const postBounceMaxLength = options?.postBounceMaxLength ?? Number.POSITIVE_INFINITY;
        const allowPostBounceContact = options?.allowPostBounceContact ?? true;
        const unreliableZones = options?.unreliableZones ?? [];
        let curSpeed = hasLaunchSpeed ? Math.max(0, options!.launchSpeed!) : 0;

        for (let bounce = 0; bounce <= maxBounces && remaining > eps; bounce++) {
            let segMax = remaining;
            if (hasLaunchSpeed) {
                if (curSpeed <= stopSpeed) break;
                if (damping > 0 && ppm > 0) {
                    const physReach = ((curSpeed - stopSpeed) * ppm) / damping;
                    if (physReach <= 1e-6) break;
                    segMax = Math.min(remaining, physReach);
                }
            }
            if (bounce > 0 && Number.isFinite(postBounceMaxLength)) {
                segMax = Math.min(segMax, Math.max(0, postBounceMaxLength));
                if (segMax <= 1e-6) break;
            }

            let tx = Number.POSITIVE_INFINITY;
            let ty = Number.POSITIVE_INFINITY;
            if (dx > 1e-6) tx = (limitX - x) / dx;
            else if (dx < -1e-6) tx = (-limitX - x) / dx;
            if (dy > 1e-6) ty = (limitY - y) / dy;
            else if (dy < -1e-6) ty = (-limitY - y) / dy;

            const minWallT = bounce === 0 ? 0 : eps;
            const hitX = tx >= minWallT && tx <= segMax;
            const hitY = ty >= minWallT && ty <= segMax;
            const nearCorner = hitX && hitY && Math.abs(tx - ty) <= 1;
            const t = (!hitX && !hitY)
                ? segMax
                : (nearCorner ? Math.min(tx, ty) : (hitX && (!hitY || tx <= ty) ? tx : ty));

            if (obstacles.length > 0) {
                const obsHit = GameLogic.findEarliestObstacleHit(x, y, dx, dy, t, coinRadius, obstacles);
                if (obsHit !== null) {
                    if (bounce === 0 || allowPostBounceContact) {
                        const blockedByEffect = unreliableZones.some((zone) =>
                            GameLogic.doesSegmentIntersectCircle(
                                pts[0].x, pts[0].y, obsHit.x, obsHit.y,
                                zone.x, zone.y, zone.radius,
                            ),
                        );
                        if (!blockedByEffect) {
                            contactHit = {
                                x: obsHit.x,
                                y: obsHit.y,
                                obstacleX: obsHit.obstacleX,
                                obstacleY: obsHit.obstacleY,
                                obstacleRadius: obsHit.obstacleRadius,
                            };
                        }
                    }
                    pts.push({ x: obsHit.x, y: obsHit.y });
                    break;
                }
            }

            if (!hitX && !hitY) {
                pts.push({ x: x + dx * segMax, y: y + dy * segMax });
                break;
            }

            const bounceX = nearCorner || (hitX && t === tx);
            const bounceY = nearCorner || (hitY && t === ty);

            x += dx * t;
            y += dy * t;
            remaining -= t;
            if (t > 1e-6) pts.push({ x, y });
            if (hasLaunchSpeed && damping > 0 && ppm > 0) {
                curSpeed = Math.max(0, curSpeed - (t * damping) / ppm);
            }

            const throughGap = (bounceX && hitsGap(dx > 0 ? 1 : 3, y, gapHalf))
                || (bounceY && hitsGap(dy > 0 ? 0 : 2, x, gapHalf));
            if (throughGap || remaining <= eps || bounce >= maxBounces) break;

            // Match _applyWallBounce: wall restitution (0.7) damps only the wall-normal component.
            const outDx = bounceX ? -dx * restitution : dx;
            const outDy = bounceY ? -dy * restitution : dy;
            const speedScale = Math.hypot(outDx, outDy);
            if (speedScale < 1e-6) break;
            if (hasLaunchSpeed) {
                curSpeed *= speedScale;
                if (curSpeed <= stopSpeed) break;
            }
            dx = outDx / speedScale;
            dy = outDy / speedScale;
        }

        return { points: pts, contactHit };
    }

    /** Compute the aim polyline with wall bounces and optional static blocker stopping. */
    public static computeAimPath(
        fromX: number,
        fromY: number,
        dirX: number,
        dirY: number,
        aimLength: number,
        limitX: number,
        limitY: number,
        gapHalf: number,
        hitsGap: (edge: number, coord: number, gapHalf: number) => boolean,
        obstacles: ReadonlyArray<{ x: number; y: number; radius: number }>,
        coinRadius: number,
        options?: {
            wallRestitution?: number;
            launchSpeed?: number;
            coinDamping?: number;
            speedThreshold?: number;
            pixelsPerMeter?: number;
            maxBounces?: number;
            postBounceMaxLength?: number;
            allowPostBounceContact?: boolean;
            unreliableZones?: ReadonlyArray<{ x: number; y: number; radius: number }>;
        },
    ): { x: number; y: number }[] {
        return GameLogic.computeAimPathWithContact(
            fromX,
            fromY,
            dirX,
            dirY,
            aimLength,
            limitX,
            limitY,
            gapHalf,
            hitsGap,
            obstacles,
            coinRadius,
            options,
        ).points;
    }

    private static readonly _SPECIAL_BEHAVIOR_NAMES = [
        'MagnetBehavior',
        'BombBehavior',
    ];

    /**
     * Exclude only special coins whose ability breaks straight solid first-contact
     * prediction (high-speed pass-through decoy, pre-contact magnetic pull, or bombs).
     * Solid contact behaviors (e.g. Freeze, FlashStep, Knockback, Mud) still register
     * initial collision on their CircleCollider2D rim and clip consistently everywhere.
     */
    private _hasSpecialAimBehavior(node: Node): boolean {
        if (node.getComponent(FakeCoinDecoy) || node.getComponent('FakeCoinDecoy')) return true;
        if (node.getComponent(BombCoinMarker) || node.getComponent('BombCoinMarker')) return true;

        for (let i = 0; i < GameLogic._SPECIAL_BEHAVIOR_NAMES.length; i++) {
            const comp = node.getComponent(GameLogic._SPECIAL_BEHAVIOR_NAMES[i]);
            if (comp && (comp as { enabled?: boolean }).enabled !== false) return true;
        }

        if (typeof node.getComponents === 'function') {
            const behaviors = node.getComponents(BehaviorBase);
            for (let i = 0; i < behaviors.length; i++) {
                const b = behaviors[i];
                if (!b || b.enabled === false) continue;
                const name = b.constructor ? b.constructor.name : '';
                if (GameLogic._SPECIAL_BEHAVIOR_NAMES.indexOf(name) >= 0) return true;
            }
        }

        return false;
    }

    /** Resolve effective shooter radius in coinGroup-local units (honouring per-coin custom collider radii). */
    private _resolveShooterCoinRadius(fromX: number, fromY: number, shooterCoin?: Node | null): number {
        let target: Node | null = shooterCoin && shooterCoin.isValid ? shooterCoin : null;
        if (!target && this.coinGroup && this.coinGroup.isValid) {
            const children = this.coinGroup.children;
            for (let i = 0; i < children.length; i++) {
                const c = children[i];
                if (!c || !c.isValid || !c.active) continue;
                if (!c.getComponent(CoinController)) continue;
                const dx = c.position.x - fromX;
                const dy = c.position.y - fromY;
                if (dx * dx + dy * dy <= 1) {
                    target = c;
                    break;
                }
            }
        }
        if (target) {
            const cc = target.getComponent(CircleCollider2D);
            if (cc && cc.enabled && cc.radius > 0) {
                const baseScaleX = (this.coinGroup && Math.abs(this.coinGroup.worldScale.x) > 1e-4)
                    ? Math.abs(this.coinGroup.worldScale.x) : 1;
                const scaleX = Math.abs(target.worldScale.x) / baseScaleX;
                return cc.radius * scaleX;
            }
        }
        return this.coinRadius;
    }

    /** Convert a node's position into coinGroup-local coordinates. */
    private _toCoinGroupLocal(
        node: Node,
        cgUi: UITransform | null,
        tmpPos: Vec3,
    ): { x: number; y: number } {
        if (node.parent === this.coinGroup) {
            return { x: node.position.x, y: node.position.y };
        }
        if (cgUi) {
            cgUi.convertToNodeSpaceAR(node.worldPosition, tmpPos);
            return { x: tmpPos.x, y: tmpPos.y };
        }
        if (this.coinGroup) {
            return {
                x: node.worldPosition.x - this.coinGroup.worldPosition.x,
                y: node.worldPosition.y - this.coinGroup.worldPosition.y,
            };
        }
        return { x: node.position.x, y: node.position.y };
    }

    /** Extract a circle in coinGroup-local units; returns null if disabled or invalid. */
    private _extractNodeCircle(
        node: Node,
        cgUi: UITransform | null,
        baseScaleX: number,
        baseScaleY: number,
        tmpPos: Vec3,
        opts: {
            fallbackRadius?: number;
            requireCollider?: boolean;
            includeSensors?: boolean;
            fixedRadius?: number;
        } = {},
    ): { x: number; y: number; radius: number } | null {
        const cc = node.getComponent(CircleCollider2D);
        if (!opts.includeSensors && cc && (!cc.enabled || cc.sensor)) return null;
        if (opts.requireCollider && !cc) return null;

        const scaleX = Math.abs(node.worldScale.x) / baseScaleX;
        const scaleY = Math.abs(node.worldScale.y) / baseScaleY;
        const scaleMax = Math.max(scaleX, scaleY);

        let radius = 0;
        if (opts.fixedRadius && opts.fixedRadius > 0) {
            radius = opts.fixedRadius * scaleMax;
        } else {
            radius = cc && cc.radius > 0 ? cc.radius * scaleMax : 0;
            if (radius <= 0 && !opts.requireCollider) {
                const ut = node.getComponent(UITransform);
                if (ut) radius = Math.min(ut.width, ut.height) * 0.5 * scaleMax;
            }
            if (radius <= 0 && opts.fallbackRadius && opts.fallbackRadius > 0) {
                radius = opts.fallbackRadius * scaleMax;
            }
        }
        if (radius <= 0) return null;

        const { x, y } = this._toCoinGroupLocal(node, cgUi, tmpPos);
        let cx = x;
        let cy = y;
        if (!opts.fixedRadius && cc && cc.offset) {
            cx += cc.offset.x * scaleX;
            cy += cc.offset.y * scaleY;
        }
        return { x: cx, y: cy, radius };
    }

    /** Collect active static blockers, solid targets, and trajectory-altering hazard zones. */
    private _collectAimInputs(
        fromX: number,
        fromY: number,
        shooterRadius: number,
        shooterCoin?: Node | null,
    ): {
        obstacles: { x: number; y: number; radius: number }[];
        unreliableZones: { x: number; y: number; radius: number }[];
    } {
        const obstacles: { x: number; y: number; radius: number }[] = [];
        const unreliableZones: { x: number; y: number; radius: number }[] = [];
        const cgUi = this.coinGroup && this.coinGroup.isValid ? this.coinGroup.getComponent(UITransform) : null;
        const baseScaleX = (this.coinGroup && Math.abs(this.coinGroup.worldScale.x) > 1e-4)
            ? Math.abs(this.coinGroup.worldScale.x) : 1;
        const baseScaleY = (this.coinGroup && Math.abs(this.coinGroup.worldScale.y) > 1e-4)
            ? Math.abs(this.coinGroup.worldScale.y) : 1;
        const tmpPos = new Vec3();

        for (let i = 0; i < this._props.length; i++) {
            const p = this._props[i];
            if (!p || !p.isValid || !p.active) continue;
            if (this._muds.indexOf(p) >= 0 || p.getComponent(MudController)) {
                const mudZone = this._extractNodeCircle(p, cgUi, baseScaleX, baseScaleY, tmpPos, {
                    fallbackRadius: 64,
                    includeSensors: true,
                });
                if (mudZone) unreliableZones.push(mudZone);
                continue;
            }
            const circle = this._extractNodeCircle(p, cgUi, baseScaleX, baseScaleY, tmpPos);
            if (circle) obstacles.push(circle);
        }

        if (this.coinGroup && this.coinGroup.isValid) {
            const children = this.coinGroup.children;
            for (let i = 0; i < children.length; i++) {
                const c = children[i];
                if (!c || !c.isValid || !c.active) continue;
                if (shooterCoin && c === shooterCoin) continue;
                if (this._activeShotCoin && c === this._activeShotCoin) continue;
                if (this._fallen.has(c)) continue;

                const isBlockerCoin = !!c.getComponent('BlockerBehavior');
                const ctrl = c.getComponent(CoinController);
                if (!isBlockerCoin) {
                    if (!ctrl || ctrl.isKnockingOut) continue;
                    const rb = c.getComponent(RigidBody2D);
                    if (!rb || !rb.enabled) continue;
                }

                // Passive field behaviors (Magnet, MudBehavior) affect shots around or past the coin.
                const mag = c.getComponent('MagnetBehavior') as { enabled?: boolean; range?: number } | null;
                if (mag && mag.enabled !== false) {
                    const z = this._extractNodeCircle(c, cgUi, baseScaleX, baseScaleY, tmpPos, {
                        includeSensors: true,
                        fixedRadius: mag.range && mag.range > 0 ? mag.range : 180,
                    });
                    if (z) unreliableZones.push(z);
                }
                const mudBeh = c.getComponent('MudBehavior') as { enabled?: boolean; range?: number } | null;
                if (mudBeh && mudBeh.enabled !== false) {
                    const z = this._extractNodeCircle(c, cgUi, baseScaleX, baseScaleY, tmpPos, {
                        includeSensors: true,
                        fixedRadius: mudBeh.range && mudBeh.range > 0 ? mudBeh.range : 128,
                    });
                    if (z) unreliableZones.push(z);
                }

                if (!isBlockerCoin && this._hasSpecialAimBehavior(c)) {
                    const specialCircle = this._extractNodeCircle(c, cgUi, baseScaleX, baseScaleY, tmpPos, {
                        fallbackRadius: this.coinRadius,
                    });
                    if (specialCircle) {
                        unreliableZones.push({
                            x: specialCircle.x,
                            y: specialCircle.y,
                            radius: specialCircle.radius + shooterRadius,
                        });
                    }
                    continue;
                }

                const dx = c.position.x - fromX;
                const dy = c.position.y - fromY;
                if (dx * dx + dy * dy <= 1) continue;

                const circle = this._extractNodeCircle(c, cgUi, baseScaleX, baseScaleY, tmpPos, {
                    fallbackRadius: isBlockerCoin ? this.coinRadius : 0,
                    requireCollider: !isBlockerCoin,
                });
                if (circle) obstacles.push(circle);
            }
        }
        return { obstacles, unreliableZones };
    }

    /** 获取或创建瞄准线圆点 */
    private _getAimDot(): Node | null {
        if (!this.aimGroup || !this.aimGroup.isValid) return null;
        while (this._aimDotIdx < this._aimDots.length) {
            const existing = this._aimDots[this._aimDotIdx];
            if (existing && existing.isValid) {
                this._aimDotIdx++;
                existing.active = true;
                return existing;
            }
            this._aimDots.splice(this._aimDotIdx, 1);
        }
        const dot = new Node('AimDot');
        dot.layer = 1;
        this.aimGroup.addChild(dot);
        const ut = dot.addComponent(UITransform);
        ut.setContentSize(6, 6);
        ut.setAnchorPoint(0.5, 0.5);
        const sp = dot.addComponent(Sprite);
        sp.sizeMode = Sprite.SizeMode.CUSTOM;
        sp.color = new Color(255, 255, 100, 220);
        if (this._dotFrame) sp.spriteFrame = this._dotFrame;
        this._aimDots.push(dot);
        this._aimDotIdx++;
        return dot;
    }

    /** 绘制带墙壁反射的瞄准线（用圆点阵列代替 Graphics） */
    public drawAimLine(
        fromX: number,
        fromY: number,
        dirX: number,
        dirY: number,
        shooterCoin?: Node | null,
    ): void {
        this._aimDotIdx = 0;
        if (!this.aimGroup || !this.aimGroup.isValid) return;

        const len = Math.hypot(dirX, dirY);
        if (len < 0.001) {
            this._aimVector.active = false;
            this._hideAimDots();
            this._hideGhostCoin();
            return;
        }
        this._aimVector.active = true;
        this._aimVector.fromX = fromX;
        this._aimVector.fromY = fromY;
        this._aimVector.dirX = dirX;
        this._aimVector.dirY = dirY;

        const legacyAimLength = len * (this._run?.effectiveAim(this.aimLineFactor) ?? this.aimLineFactor);
        const shooterRadius = this._resolveShooterCoinRadius(fromX, fromY, shooterCoin);
        const limitX = this.tableWidth / 2 - this.wallThickness - shooterRadius;
        const limitY = this.tableHeight / 2 - this.wallThickness - shooterRadius;
        const gapHalf = this.gapWidth / 2;

        let aimLength = legacyAimLength;
        let obstacles: { x: number; y: number; radius: number }[] = [];
        let pathOptions: {
            wallRestitution?: number;
            launchSpeed?: number;
            coinDamping?: number;
            speedThreshold?: number;
            pixelsPerMeter?: number;
            maxBounces?: number;
            postBounceMaxLength?: number;
            allowPostBounceContact?: boolean;
            unreliableZones?: ReadonlyArray<{ x: number; y: number; radius: number }>;
        } = {
            wallRestitution: GameLogic.WALL_BOUNCE_RESTITUTION,
            maxBounces: 1,
            postBounceMaxLength: 75,
        };

        if (this.enableObstacleAimLine) {
            const launchSpeed = len * this.velocityFactor;
            if (this.coinDamping > 0) {
                aimLength = launchSpeed > this.speedThreshold
                    ? ((launchSpeed - this.speedThreshold) * GameLogic.PIXELS_PER_METER) / this.coinDamping
                    : 0;
            }
            const inputs = this._collectAimInputs(fromX, fromY, shooterRadius, shooterCoin);
            obstacles = inputs.obstacles;
            pathOptions = {
                wallRestitution: GameLogic.WALL_BOUNCE_RESTITUTION,
                launchSpeed,
                coinDamping: this.coinDamping,
                speedThreshold: this.speedThreshold,
                pixelsPerMeter: GameLogic.PIXELS_PER_METER,
                maxBounces: 1,
                postBounceMaxLength: GameLogic.POST_WALL_AIM_LENGTH,
                allowPostBounceContact: false,
                unreliableZones: inputs.unreliableZones,
            };
        }

        const { points: pts, contactHit } = GameLogic.computeAimPathWithContact(
            fromX,
            fromY,
            dirX,
            dirY,
            aimLength,
            limitX,
            limitY,
            gapHalf,
            this._aimHitsGap.bind(this),
            obstacles,
            shooterRadius,
            pathOptions,
        );

        this._stampAimDots(pts, aimLength, len, contactHit, shooterRadius);
        this._hideAimDots();
        this._updateAimTelemetry(fromX, fromY, dirX, dirY, len, pts);
        HitboxIndicator.instance?.showAimHitboxes(this, shooterCoin, pts);
        const endPt = pts[pts.length - 1];
        if (endPt) {
            MemeChainLink.instance?.setAimPreview(shooterCoin, endPt.x, endPt.y, Math.atan2(dirY, dirX));
        }
    }

    /** Crisp tactical geometry readout (grid coord + angle + power%) and predicted stop tick. */
    private _updateAimTelemetry(
        fromX: number,
        fromY: number,
        dirX: number,
        dirY: number,
        pullLen: number,
        pts: { x: number; y: number }[],
    ): void {
        if (!this.aimGroup?.isValid) return;

        if (!this._aimTelemetryNode?.isValid) {
            const node = new Node('AimTelemetry');
            node.layer = this.aimGroup.layer ?? 1;
            this.aimGroup.addChild(node);
            node.addComponent(UITransform).setContentSize(210, 30);
            this._aimTelemetryBg = node.addComponent(Graphics);

            const lblNode = new Node('Lbl');
            lblNode.layer = node.layer;
            node.addChild(lblNode);
            lblNode.addComponent(UITransform).setContentSize(202, 26);
            const lbl = lblNode.addComponent(Label);
            lbl.useSystemFont = true;
            lbl.fontFamily = 'Arial';
            lbl.fontSize = 15;
            lbl.lineHeight = 18;
            lbl.isBold = true;
            lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
            lbl.verticalAlign = Label.VerticalAlign.CENTER;
            lbl.color = new Color(255, 244, 200, 255);
            this._aimTelemetryLabel = lbl;
            this._aimTelemetryNode = node;
        }

        const angleDeg = ((Math.atan2(dirY, dirX) * 180) / Math.PI + 360) % 360;
        const powerPct = Math.min(100, Math.max(1, Math.round((pullLen / 400) * 100)));
        const coord = TableController.worldToCoord(fromX, fromY, this.tableWidth, this.tableHeight, this.wallThickness);
        const hitsRail = pts.length >= 3;
        const text = `${coord} · ${angleDeg.toFixed(1)}° · ${powerPct}%${hitsRail ? ' ↗BANK' : ''}`;

        const pillW = hitsRail ? 236 : 178;
        const pillH = 28;
        const node = this._aimTelemetryNode;
        node.active = true;
        node.getComponent(UITransform)?.setContentSize(pillW, pillH);

        // Place readout above the shooter (or below if near the top rail), clamped inside table.
        const hw = this.tableWidth / 2 - pillW / 2 - 14;
        const hh = this.tableHeight / 2 - pillH / 2 - 18;
        const offsetY = fromY > hh - 70 ? -62 : 62;
        const tx = Math.max(-hw, Math.min(hw, fromX));
        const ty = Math.max(-hh, Math.min(hh, fromY + offsetY));
        node.setPosition(tx, ty, 0);

        if (this._aimTelemetryBg?.isValid) {
            const g = this._aimTelemetryBg;
            g.clear();
            g.fillColor = new Color(16, 24, 36, 224);
            g.roundRect(-pillW / 2, -pillH / 2, pillW, pillH, 8);
            g.fill();
            g.strokeColor = hitsRail ? new Color(245, 200, 76, 225) : new Color(148, 178, 214, 170);
            g.lineWidth = 1.8;
            g.roundRect(-pillW / 2, -pillH / 2, pillW, pillH, 8);
            g.stroke();
        }
        if (this._aimTelemetryLabel?.isValid) {
            this._aimTelemetryLabel.node.getComponent(UITransform)?.setContentSize(pillW - 8, pillH);
            this._aimTelemetryLabel.string = text;
            this._aimTelemetryLabel.color = hitsRail ? new Color(255, 228, 128, 255) : new Color(238, 245, 255, 255);
        }

        // Subtle perpendicular tick at the end of the aim segment (shows stopping / rail point).
        if (!this._aimStopMarker?.isValid) {
            const mNode = new Node('AimStopTick');
            mNode.layer = this.aimGroup.layer ?? 1;
            this.aimGroup.addChild(mNode);
            mNode.addComponent(UITransform).setContentSize(28, 28);
            this._aimStopMarker = mNode.addComponent(Graphics);
        }
        const marker = this._aimStopMarker;
        if (pts.length >= 2) {
            const pEnd = pts[pts.length - 1];
            const pPrev = pts[pts.length - 2];
            const segLen = Math.hypot(pEnd.x - pPrev.x, pEnd.y - pPrev.y);
            if (segLen > 1) {
                const nx = -(pEnd.y - pPrev.y) / segLen;
                const ny = (pEnd.x - pPrev.x) / segLen;
                marker.node.active = true;
                marker.node.setPosition(pEnd.x, pEnd.y, 0);
                marker.clear();
                marker.strokeColor = hitsRail ? new Color(255, 224, 110, 220) : new Color(235, 245, 255, 185);
                marker.lineWidth = 2.2;
                marker.moveTo(-nx * 9, -ny * 9);
                marker.lineTo(nx * 9, ny * 9);
                marker.stroke();
            } else {
                marker.node.active = false;
            }
        } else {
            marker.node.active = false;
        }
    }

    /** Get or lazily create the reusable Ghost Coin preview node under aimGroup. */
    private _getGhostCoin(): { node: Node; graphics: Graphics } | null {
        if (!this.aimGroup || !this.aimGroup.isValid) return null;
        if (this._ghostCoin && this._ghostCoin.isValid) {
            this._ghostCoin.active = true;
            const gfx = this._ghostCoinGfx && this._ghostCoinGfx.isValid
                ? this._ghostCoinGfx
                : (this._ghostCoin.getComponent(Graphics) ?? this._ghostCoin.addComponent(Graphics));
            this._ghostCoinGfx = gfx;
            return { node: this._ghostCoin, graphics: gfx };
        }
        const ghost = new Node('AimGhostCoin');
        ghost.layer = this.aimGroup.layer ?? 1;
        this.aimGroup.addChild(ghost);
        if (typeof ghost.setSiblingIndex === 'function') ghost.setSiblingIndex(0);
        const ut = ghost.addComponent(UITransform);
        ut.setAnchorPoint(0.5, 0.5);
        const gfx = ghost.addComponent(Graphics);
        this._ghostCoin = ghost;
        this._ghostCoinGfx = gfx;
        return { node: ghost, graphics: gfx };
    }

    /** Draw a subtle transparent Ghost Coin with a dashed outline at the predicted collision center. */
    private _showGhostCoin(
        x: number,
        y: number,
        radius: number,
        r: number,
        g: number,
        b: number,
        outlineAlpha: number,
    ): void {
        const entry = this._getGhostCoin();
        if (!entry) return;
        const safeRadius = Math.max(1, radius);
        entry.node.setPosition(x, y, 0);
        const ut = entry.node.getComponent(UITransform);
        if (ut) ut.setContentSize(safeRadius * 2, safeRadius * 2);

        const gfx = entry.graphics;
        gfx.clear();
        // Subtle interior tint preserves board visibility beneath the Ghost Coin.
        gfx.fillColor = new Color(r, g, b, 24);
        gfx.circle(0, 0, safeRadius);
        gfx.fill();

        const safeAlpha = Math.max(175, Math.min(230, Math.round(outlineAlpha)));
        gfx.strokeColor = new Color(r, g, b, safeAlpha);
        gfx.lineWidth = 2;
        const dashCount = Math.max(12, Math.min(24, Math.round((2 * Math.PI * safeRadius) / 13)));
        const sector = (Math.PI * 2) / dashCount;
        const dashSpan = sector * 0.56;
        for (let i = 0; i < dashCount; i++) {
            const startAngle = i * sector;
            // Cocos Graphics.arc sweeps positive angles only when counterclockwise=true.
            gfx.arc(0, 0, safeRadius, startAngle, startAngle + dashSpan, true);
        }
        gfx.stroke();
    }

    /** Hide and clear the temporary Ghost Coin indicator. */
    private _hideGhostCoin(): void {
        if (this._ghostCoin && this._ghostCoin.isValid) {
            this._ghostCoin.active = false;
            const gfx = this._ghostCoinGfx && this._ghostCoinGfx.isValid
                ? this._ghostCoinGfx
                : this._ghostCoin.getComponent(Graphics);
            if (gfx && gfx.isValid) gfx.clear();
        }
    }

    /** 這一點是不是落在牆的缺口上。缺口不反彈，線停在這裡。 */
    private _aimHitsGap(side: number, along: number, gapHalf: number): boolean {
        if (gapHalf <= 0 || this.gaps.length === 0) return false;
        return this.gaps.some((gap) => gap.side === side && Math.abs(along - gap.center) < gapHalf);
    }

    /** Place and style a single pooled aim dot node. */
    private _placeAimDot(x: number, y: number, size: number, r: number, g: number, b: number, a: number): boolean {
        const dot = this._getAimDot();
        if (!dot) return false;
        dot.setPosition(x, y, 0);
        const ut = dot.getComponent(UITransform);
        if (ut) ut.setContentSize(size, size);
        const sp = dot.getComponent(Sprite);
        if (sp) sp.color = new Color(r, g, b, Math.max(0, Math.min(255, Math.round(a))));
        return true;
    }

    /** 沿折線每 12px 放一個點（轉角把剩餘間距帶到下一段），並在可靠直射預測碰撞圓心顯示 Ghost Coin。 */
    private _stampAimDots(
        pts: { x: number; y: number }[],
        aimLength: number,
        dragLength: number = 0,
        contactHit: {
            x: number;
            y: number;
        } | null = null,
        shooterRadius: number = this.coinRadius,
    ): void {
        const step = 12;
        let untilDot = step;
        let traveled = 0;

        let dotR = 255;
        let dotG = 255;
        let dotB = 100;
        let dotMaxAlpha = 220;
        let dotSize = 6;
        if (this.enablePowerAimFeedback) {
            const profile = GameLogic.computeLaunchPowerProfile(dragLength, this.velocityFactor);
            dotR = profile.color[0];
            dotG = profile.color[1];
            dotB = profile.color[2];
            dotMaxAlpha = profile.maxAlpha;
            dotSize = profile.dotSize;
        }

        const safeAimLen = Math.max(1, aimLength);
        const isStageWallStub = this.enableObstacleAimLine && pts.length >= 3;
        for (let i = 0; i < pts.length - 1; i++) {
            const ax = pts[i].x;
            const ay = pts[i].y;
            const bx = pts[i + 1].x;
            const by = pts[i + 1].y;
            const segLen = Math.hypot(bx - ax, by - ay);
            if (segLen < 0.001) continue;

            let walked = 0;
            while (walked + untilDot <= segLen + 0.001) {
                walked += untilDot;
                traveled += untilDot;
                if (traveled > aimLength + 0.001) break;
                const t = walked / segLen;
                let alpha: number;
                if (isStageWallStub && i > 0) {
                    const stubFade = 1 - Math.min(1, walked / Math.max(1, segLen));
                    alpha = 35 + 85 * stubFade;
                } else {
                    const fade = 1 - Math.min(1, traveled / safeAimLen);
                    alpha = (contactHit || isStageWallStub)
                        ? Math.max(80, dotMaxAlpha * fade)
                        : dotMaxAlpha * fade;
                }
                if (!this._placeAimDot(ax + (bx - ax) * t, ay + (by - ay) * t, dotSize, dotR, dotG, dotB, alpha)) {
                    return;
                }
                untilDot = step;
            }
            const rest = segLen - walked;
            traveled += rest;
            untilDot -= rest;
            if (untilDot < 0.001) untilDot = step;
        }

        if (contactHit && this.enableObstacleAimLine) {
            this._showGhostCoin(contactHit.x, contactHit.y, shooterRadius, dotR, dotG, dotB, dotMaxAlpha);
        } else {
            this._hideGhostCoin();
        }
    }

    /** 隐藏多余的圆点 */
    private _hideAimDots(): void {
        for (let i = this._aimDotIdx; i < this._aimDots.length; i++) {
            const dot = this._aimDots[i];
            if (dot && dot.isValid) dot.active = false;
        }
    }

    /** 清除瞄准线 */
    public clearAimLine(): void {
        MemeChainLink.instance?.clearAimPreview();
        this._aimDotIdx = 0;
        for (let i = 0; i < this._aimDots.length; i++) {
            const dot = this._aimDots[i];
            if (!dot || !dot.isValid) continue;
            dot.active = false;
            const ut = dot.getComponent(UITransform);
            if (ut) ut.setContentSize(6, 6);
            const sp = dot.getComponent(Sprite);
            if (sp) sp.color = new Color(255, 255, 100, 220);
        }
        this._hideGhostCoin();
        this._aimVector.active = false;
        HitboxIndicator.instance?.clearAimHitboxes();
        if (this._aimTelemetryNode?.isValid) this._aimTelemetryNode.active = false;
        if (this._aimStopMarker?.isValid) {
            this._aimStopMarker.clear();
            this._aimStopMarker.node.active = false;
        }
    }

    /** 设置游戏物理速度倍率（只改 fixedTimeStep，不重置累积器） */
    private _setGameSpeed(speed: number): void {
        PhysicsSystem2D.instance.fixedTimeStep = (1 / 60) * speed;
        if (speed >= 1) {
            PhysicsSystem2D.instance.resetAccumulator(0);
        }
        this._isSlowMotion = speed < 1;
        if (this._isSlowMotion) {
            this._slowMotionStartTime = Date.now();
        }
    }

    /** 恢复速度到正常值（仅在慢动作时生效） */
    private _restoreSpeed(): void {
        if (!this._isSlowMotion) return;
        this._setGameSpeed(1);
    }

    public score: number = 0;
    /** 連續成功次數。失敗或開新關時歸零。 */
    private _combo = 0;
    private _shotsFired = 0;
    private _cleanHits = 0;
    private _bankShotsLanded = 0;
    private _rewindsUsed = 0;
    private _maxCombo = 0;

    /** Summary stats for the Level Mode post-match Summary card. */
    public getRoundSummary(durationSec: number): {
        shots: number;
        bankShots: number;
        rewinds: number;
        maxCombo: number;
        durationSec: number;
        accuracyPct: number;
        grade: 'S' | 'A' | 'B';
    } {
        const shots = Math.max(1, this._shotsFired);
        const accuracyPct = Math.min(100, Math.round((this._cleanHits / shots) * 100));
        const grade: 'S' | 'A' | 'B' = this._rewindsUsed === 0 && accuracyPct >= 90
            ? 'S'
            : this._rewindsUsed <= 2 && accuracyPct >= 65
                ? 'A'
                : 'B';
        return {
            shots: this._shotsFired,
            bankShots: this._bankShotsLanded,
            rewinds: this._rewindsUsed,
            maxCombo: this._maxCombo,
            durationSec: Math.max(0, Math.round(durationSec)),
            accuracyPct,
            grade,
        };
    }
    private static readonly _COMBO_MULTIPLIERS = [1, 1.5, 2];

    /** 目前連擊數（唯讀）。供 Juice／成就等外部系統判斷連擊檔位。 */
    public get comboCount(): number {
        return this._combo;
    }

    /** 連擊倍率的上限檔數（最後一檔的倍率）。 */
    public static get maxComboMultiplier(): number {
        return GameLogic._COMBO_MULTIPLIERS[GameLogic._COMBO_MULTIPLIERS.length - 1];
    }
    public onCoinsLeft: ((count: number) => void) | null = null;
    private _coinsLeftShown = -1;
    public onGameOver: ((duration: number) => void) | null = null;
    public onScoreUpdate: ((score: number, multiplier: number) => void) | null = null;
    public onGameWin: ((duration: number) => void) | null = null;

    /**
     * 附加掛鉤：硬幣發射時觸發。與 onGameWin 等既有回呼並存，互不覆寫。
     *
     * 註：JuiceFeedbackController 目前「不」使用這個掛鉤 —— 發射音效已由
     * _doLaunch 播放 CoinController.shotSfxClip，再播一次會重疊。保留給
     * 需要 per-meme 發射音的場合（例如之後想做發射語音）。
     */
    public onShotLaunch: ((coin: Node) => void) | null = null;
    /** Exact velocity vector of the most recent launch (used to save clean winning replays). */
    public lastLaunchVelocity: Vec2 = new Vec2();
    /** Optional callback fired when a failed shot is rewound (so replay recorder strips failed shots). */
    public onShotRewind: (() => void) | null = null;

    /** 附加掛鉤：本次發射的第一次碰撞（Juice 層用來觸發 ability 音效）。 */
    public onShotFirstHit: ((hitCoin: Node, pos: Vec3) => void) | null = null;

    /** 当前活跃的弹射硬币（用于碰撞检测） */
    public get activeShotCoin(): Node | null {
        return this._activeShotCoin;
    }

    /** Bumped on new level / rewind / end so delayed callbacks from an older round become no-ops. */
    private _roundEpoch = 0;
    /** Win/lose already reported for this level; blocks double rewards (mod declareWin + normal settle). */
    private _roundEnded = false;

    /** 新的一關開始。分數與過關時間都從這一關起算。 */
    public beginLevel(): void {
        this._roundEpoch++;
        this._roundEnded = false;
        MemeChainLink.instance?.cancelCascade();
        MemeChainLink.setVisible(true);
        this.score = 0;
        this._combo = 0;
        this._shotsFired = 0;
        this._cleanHits = 0;
        this._bankShotsLanded = 0;
        this._rewindsUsed = 0;
        this._maxCombo = 0;
        this._coinsLeftShown = -1;
        this._gameStartTime = Date.now();
        this._fallen.clear();
        this._awaitingTapRestart = false;
        this._rhythmPitch = 1;
        this._disarmTapRestart();
        this._failHints?.clear();
        // Clean slate between rounds/modes: no stray rings, captions or pending hit-stop.
        JuiceKit.clearFx();
        this.hitEffectManager?.cancelHitStop();
        this._ensureManagers();
        this._failHints?.setBounds(this.tableWidth / 2 - this.wallThickness, this.tableHeight / 2 - this.wallThickness);
        this._run?.beginRun(this.aimLineFactor);
        this._worldStats?.resetBest();
        this._worldStats?.ensure(this.coinGroup, this.tableHeight);
        this._worldStats?.sync(0, this.countCoins());
        this.onScoreUpdate?.(this.score, 1);
    }

    public countCoins(): number {
        if (!this.coinGroup) return 0;
        let count = 0;
        for (const child of this.coinGroup.children) {
            // 掉出桌面后被隐藏的硬币不再计入剩余硬币
            if (child.active && child.getComponent(CoinController)) count++;
        }
        return count;
    }

    /** 這一發成功。第 1 發 x1，第 2 發 x1.5，之後 x2；局內 buff 可再加一檔。 */
    private _awardSuccess(): void {
        const caps = GameLogic._COMBO_MULTIPLIERS.slice();
        const extra = this._run?.comboCapExtra ?? 0;
        for (let i = 0; i < extra; i++) caps.push(caps[caps.length - 1] + 1);
        const index = Math.min(this._combo, caps.length - 1);
        const multiplier = caps[index];
        this._combo++;
        // Next clean hit sounds one scale step higher.
        const banks = this._preHitWallBounces;
        this._cleanHits++;
        if (this._combo > this._maxCombo) this._maxCombo = this._combo;
        if (banks >= 1) this._bankShotsLanded++;
        const bankMult = banks >= 2 ? 3 : banks === 1 ? 2 : 1;
        const gained = multiplier * bankMult;
        this._rhythmPitch = JuiceKit.comboPitch(this._combo + (banks > 0 ? 1 : 0));
        this.score += gained;
        this.onScoreUpdate?.(this.score, gained);
        if (banks >= 1 && this._lastHitCoin?.isValid && this.coinGroup?.isValid) {
            this._spawnBankCallout(
                this._lastHitCoin.position.clone(),
                banks >= 2 ? '2-RAIL BANK ×3' : '1-RAIL BANK ×2',
            );
        }
        // Clean shot: a double-tap that grows with the combo.
        Haptics.combo(this._combo + (banks > 0 ? 1 : 0));
        this._worldStats?.sync(this._combo, this.countCoins());
    }

    /** Crisp world-space callout for geometry bank shots. */
    private _spawnBankCallout(pos: Vec3, text: string): void {
        if (!this.coinGroup?.isValid) return;
        const n = new Node('BankCallout');
        n.layer = this.coinGroup.layer;
        this.coinGroup.addChild(n);
        n.setPosition(pos.x, pos.y + 44, 0);
        n.addComponent(UITransform).setContentSize(260, 40);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = 24;
        lbl.lineHeight = 28;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = new Color(255, 224, 96, 255);
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(18, 22, 30, 235);
        lbl.outlineWidth = 3;
        lbl.string = text;
        n.setScale(0.6, 0.6, 1);
        tween(n)
            .to(0.14, { scale: new Vec3(1.12, 1.12, 1) })
            .to(0.12, { scale: new Vec3(1, 1, 1) })
            .by(0.65, { position: new Vec3(0, 42, 0) })
            .call(() => { if (n.isValid) n.destroy(); })
            .start();
    }

    private _mod: GameLogicInterpreter | null = null;
    private _modShotCount = 0;

    private _ensureManagers(): void {
        this._run = this.getComponent(RunProgressionManager) ?? this.addComponent(RunProgressionManager);
        this._failHints = this.getComponent(FailureAnalysisManager) ?? this.addComponent(FailureAnalysisManager);
        this._worldStats = this.getComponent(WorldStatsDisplay) ?? this.addComponent(WorldStatsDisplay);
        this._bindModInterpreter();
    }

    /**
     * GameLogicInterpreter caches the host in onLoad(). When the component is
     * added at runtime (addComponent after the scene loaded) Cocos does NOT call
     * onLoad, so the host stays null and every behavior pipeline silently no-ops.
     * Binding explicitly makes the interpreter work regardless of when it exists.
     */
    private _bindModInterpreter(): void {
        this._mod = GameLogicInterpreter.getOrCreate();
        const host: ModRuntimeHost = {
            coinGroup: this.coinGroup,
            countCoins: () => this.countCoins(),
            getShotCount: () => this._modShotCount,
            getCombo: () => this._combo,
            getActiveShotCoin: () => this._activeShotCoin,
            getLastHitCoin: () => this._lastHitCoin,
            getCoinDamping: () => this.coinDamping,
            setCoinDamping: (v) => { this.coinDamping = v; },
            triggerTimeReverse: () => this.startTimeReverse(),
            declareWin: () => this._handleGameWin(),
            declareLose: () => this._handleGameOver(),
            shakeCamera: (intensity, dir) => {
                this.hitEffectManager?.shakeCamera(intensity, dir ?? new Vec2(1, 0));
            },
            playClipById: (_sfxId, pitch) => {
                SoundManager.instance?.playShot(typeof pitch === 'number' ? pitch : 1);
            },
            getElapsedSeconds: () => Math.floor((Date.now() - this._gameStartTime) / 1000),
            getScore: () => this.score,
            hasBossTagged: () => false,
            applyCoinSkin: (coin, preset, url) => {
                const sync = this.getComponent(AssetSyncManager) ?? AssetSyncManager.instance;
                if (!sync) return;
                sync.applyCoinSkin(coin, {
                    preset: preset || undefined,
                    default: url || undefined,
                    idle: url || undefined,
                });
            },
            applyTableSkin: (felt, wall) => {
                const sync = this.getComponent(AssetSyncManager) ?? AssetSyncManager.instance;
                const table = this.node.scene?.getComponentInChildren(TableController) ?? null;
                sync?.applyTableConfig(table, {
                    felt: felt || undefined,
                    wall: wall || undefined,
                });
            },
        };
        this._mod.bindHost(host);
        if (!this._mod.mod) this._mod.loadCached();
    }

    /** Load a community sandbox share code at runtime (no Canvas HUD change). */
    public loadModShareCode(code: string): boolean {
        this._bindModInterpreter();
        return this._mod?.loadFromShareCode(code) ?? false;
    }

    protected start(): void {
        this._gameStartTime = Date.now();
        this._ensureManagers();
        this._run?.beginRun(this.aimLineFactor);
        this._worldStats?.ensure(this.coinGroup, this.tableHeight);
        const sync = this.getComponent(AssetSyncManager) ?? this.addComponent(AssetSyncManager);
        sync.sync(() => {
            const remoteMod = sync.getMod();
            // Do not apply Scratch level from CDN mods during normal Ladder/campaign play
            if (remoteMod) this._mod?.load(remoteMod, false);
            this._mod?.onGameStart();
        });
        this._mod?.onGameStart();

        // 自动创建拖拽引导线 Graphics 节点（挂在 coinGroup 下，与硬币同坐标系）
        // if (!this.dragGraphics) {
        //     const gNode = new Node('DragLine');
        //     gNode.layer = 1; // WORLD
        //     this.coinGroup.addChild(gNode);
        //     this.dragGraphics = gNode.addComponent(Graphics);
        // }

        // 创建瞄准线圆点共用的白色 spriteFrame
        if (!this._dotFrame) {
            const tex = new Texture2D();
            tex.reset({ width: 1, height: 1, format: Texture2D.PixelFormat.RGBA8888 });
            const colors = new Uint8Array([255, 255, 255, 255]);
            tex.uploadData(colors);
            this._dotFrame = new SpriteFrame();
            this._dotFrame.texture = tex;
        }

        // 获取 MainCamera 并保存原始位置和默认 orthoHeight
        const camNode = this.node.parent?.getChildByName('MainCamera');
        if (camNode) {
            this._mainCameraNode = camNode;
            this._originalCamPos.set(camNode.position);
            this._baseCamPos.set(camNode.position);
            this._mainCameraComp = camNode.getComponent(Camera);
            if (this._mainCameraComp) {
                this._defaultOrthoHeight = this._mainCameraComp.orthoHeight;
            }
            this.fitCameraToTable(this._hudReserve);
        }

        // 注册全局碰撞回调
        if (PhysicsSystem2D.instance) {
            PhysicsSystem2D.instance.on(Contact2DType.BEGIN_CONTACT, this._onBeginContact, this);
        }

        // 收集场景中已放置的道具节点（如 Table/Mud），使其同样生效
        this._collectExistingProps();

        // 测试钩子：点击桌面空白处播放龙卷风
        //input.on(Input.EventType.MOUSE_DOWN, this._onTestClick, this);
    }

    protected onDestroy(): void {
        this._disarmTapRestart();
        this._failHints?.clear();
        this.unscheduleAllCallbacks();
        this.clearAimLine();
        this._aimDots.length = 0;
        if (this._dotFrame) {
            this._dotFrame.texture?.destroy();
            this._dotFrame.destroy();
            this._dotFrame = null;
        }
        this._ghostCoin = null;
        this._ghostCoinGfx = null;
        JuiceKit.clearFx();
        this._roundEpoch++;
        const physics = PhysicsSystem2D.instance;
        if (physics) {
            physics.off(Contact2DType.BEGIN_CONTACT, this._onBeginContact, this);
            // PhysicsSystem2D is a global singleton: a scene change during rewind,
            // hit-pause (speed 0) or Perfect slow-mo would otherwise leak into the next mode.
            physics.enable = true;
            physics.fixedTimeStep = 1 / 60;
            physics.resetAccumulator(0);
        }
        this._isSlowMotion = false;
        this._rewindFrom = [];
        this._shotSnapshot = [];
        //input.off(Input.EventType.MOUSE_DOWN, this._onTestClick, this);
    }

    /** PhysicsSystem2D 全局碰撞回调：活跃弹射硬币撞到其他硬币时计数 */
    private _onBeginContact(a: Collider2D, b: Collider2D): void {
        const nodeA = a.node;
        const nodeB = b.node;

        // 天梯：仅在物理发射飞行阶段记录硬币接触（避免待机时 DVD 轻推误记为犯规接触）
        if (this.currentPhase === GamePhase.ANIMATING
            && this.ladder?.onCoinContact
            && nodeA.getComponent(CoinController)
            && nodeB.getComponent(CoinController)) {
            this.ladder.onCoinContact(nodeA, nodeB);
        }

        // 非发射飞行期间（例如 DVD 屏保把静止硬币推开换位）：不触发炸弹/技能/犯规判定
        if (!this._activeShotCoin) return;

        // 任意硬币碰撞：检查是否有炸弹硬币被撞击并激活
        const markerA = nodeA.getComponent(BombCoinMarker);
        const markerB = nodeB.getComponent(BombCoinMarker);
        if (markerA && !markerA.activated) markerA.activated = true;
        if (markerB && !markerB.activated) markerB.activated = true;

        const behaviorConsumed = BehaviorResolver.resolveContact(nodeA, nodeB, this);

        // 连锁碰撞（B 撞到 C，发射币 A 未直接接触 C）：也计入本发触碰硬币数，避免「打飞 B 撞到 C」漏判犯规
        if (nodeA !== this._activeShotCoin && nodeB !== this._activeShotCoin) {
            const aCoin = nodeA.getComponent(CoinController) || nodeA.getComponent(BombCoinMarker);
            const bCoin = nodeB.getComponent(CoinController) || nodeB.getComponent(BombCoinMarker);
            if (aCoin && bCoin) {
                const prevSize = this._touchedCoinsThisShot.size;
                this._touchedCoinsThisShot.add(nodeA);
                this._touchedCoinsThisShot.add(nodeB);
                if (this._touchedCoinsThisShot.size > prevSize) {
                    this.coinHitCount = this._touchedCoinsThisShot.size;
                    if (this.coinHitCount >= 2 && !this._foulCoin) {
                        this._foulCoin = this._hitCoinsThisShot.has(nodeA) ? nodeB : nodeA;
                        SoundManager.instance?.playSecondaryCollision(this._rhythmPitch);
                    }
                    if (this.coinHitCount >= 2) {
                        HitboxIndicator.instance?.flashFoulHitboxes(this, Array.from(this._touchedCoinsThisShot));
                    }
                }
            }
            return;
        }

        // 只处理硬币-硬币碰撞，跳过围墙碰撞
        const otherNode = nodeA === this._activeShotCoin ? nodeB : nodeA;
        if (this._hitCoinsThisShot.has(otherNode)) return;

        // 假幣誘餌：高速穿過 + 紙屑，不算命中
        const decoy = otherNode.getComponent(FakeCoinDecoy);
        if (decoy?.tryGhost(this._activeShotCoin, this.coinGroup)) return;

        // 主動行為已消費碰撞：仍算一次命中，並保留打擊感/終結技/語音與 mod 事件（炸彈行為自行處理爆炸）。
        if (behaviorConsumed) {
            const hitCtrl = otherNode.getComponent(CoinController);
            const hitBomb = otherNode.getComponent(BombCoinMarker);
            if (hitCtrl || hitBomb) {
                const isBombBeh = !!otherNode.getComponent('BombBehavior');
                if (hitCtrl && !isBombBeh) {
                    const hitPos = new Vec3(
                        (nodeA.position.x + nodeB.position.x) / 2,
                        (nodeA.position.y + nodeB.position.y) / 2,
                        0,
                    );
                    const strength = this._impactStrength(this._activeShotCoin, otherNode);
                    const isFinisher = this.coinHitCount === 0 && (
                        this.ladder
                            ? (this.ladder.isLastCoinFinisher?.(otherNode) ?? false)
                            : this.countCoins() === 2
                    );
                    if (this.coinHitCount === 0) {
                        this.hitEffectManager?.onHit(hitPos, otherNode, this._activeShotCoin, this, strength, isFinisher);
                        this.onShotFirstHit?.(otherNode, hitPos);
                    } else {
                        this._restoreSpeed();
                    }
                    this._impactJuice(otherNode, this._activeShotCoin, hitPos, strength, isFinisher);
                    hitCtrl.showHit();
                    this._playChainHitSfx(hitCtrl.hittedSfxClip);
                    this._mod?.onCoinHit({
                        coin: otherNode,
                        other: this._activeShotCoin,
                        velocity: this._activeShotCoin?.getComponent(RigidBody2D)?.linearVelocity.length() ?? 0,
                        x: hitPos.x,
                        y: hitPos.y,
                    });
                }
                this._hitCoinsThisShot.add(otherNode);
                this._touchedCoinsThisShot.add(otherNode);
                this.coinHitCount = this._touchedCoinsThisShot.size;
                if (this.coinHitCount >= 2 && !this._foulCoin) this._foulCoin = otherNode;
                if (this.coinHitCount >= 2) {
                    HitboxIndicator.instance?.flashFoulHitboxes(this, Array.from(this._touchedCoinsThisShot));
                }
                this.resetIdleTimer();
                this.onCoinHitByActiveShot(otherNode);
                this.tutorialManager?.onCoinHit(otherNode);
            }
            return;
        }

        // 撞到炸弹硬币：仅计数，不触发打击特效
        const hitBomb = otherNode.getComponent(BombCoinMarker);
        if (hitBomb) {
            this._hitCoinsThisShot.add(otherNode);
            this._touchedCoinsThisShot.add(otherNode);
            this.coinHitCount = this._touchedCoinsThisShot.size;
            if (this.coinHitCount >= 2) {
                if (!this._foulCoin) this._foulCoin = otherNode;
                SoundManager.instance?.playSecondaryCollision(this._rhythmPitch);
                HitboxIndicator.instance?.flashFoulHitboxes(this, Array.from(this._touchedCoinsThisShot));
            }
            this.resetIdleTimer();
            this.tutorialManager?.onCoinHit(otherNode);
            return;
        }

        const hitCtrl = otherNode.getComponent(CoinController);
        if (!hitCtrl) return;

        // 首次碰撞：委托给 HitEffectManager 处理特效
        const hitPos = new Vec3(
            (nodeA.position.x + nodeB.position.x) / 2,
            (nodeA.position.y + nodeB.position.y) / 2,
            0,
        );
        const strength = this._impactStrength(this._activeShotCoin, otherNode);
        const isFinisher = this.coinHitCount === 0 && (
            this.ladder
                ? (this.ladder.isLastCoinFinisher?.(otherNode) ?? false)
                : this.countCoins() === 2
        );
        if (this.coinHitCount === 0) {
            this.hitEffectManager?.onHit(hitPos, otherNode, this._activeShotCoin, this, strength, isFinisher);
            this.onShotFirstHit?.(otherNode, hitPos);
        } else {
            this._restoreSpeed();
        }
        this._impactJuice(otherNode, this._activeShotCoin, hitPos, strength, isFinisher);

        // 被打击硬币切换被打击贴图 + 連鎖節奏音（每下 +0.08）
        hitCtrl.showHit();
        this._playChainHitSfx(hitCtrl.hittedSfxClip);

        this._hitCoinsThisShot.add(otherNode);
        this._touchedCoinsThisShot.add(otherNode);
        this.coinHitCount = this._touchedCoinsThisShot.size;
        if (this.coinHitCount >= 2 && !this._foulCoin) {
            this._foulCoin = otherNode;
            SoundManager.instance?.playSecondaryCollision(this._rhythmPitch);
        }
        if (this.coinHitCount >= 2) {
            HitboxIndicator.instance?.flashFoulHitboxes(this, Array.from(this._touchedCoinsThisShot));
        }

        this.onCoinHitByActiveShot(otherNode);
        this.tutorialManager?.onCoinHit(otherNode);
        this._mod?.onCoinHit({
            coin: otherNode,
            other: this._activeShotCoin,
            velocity: this._activeShotCoin?.getComponent(RigidBody2D)?.linearVelocity.length() ?? 0,
            x: hitPos.x,
            y: hitPos.y,
        });
    }

    // ── 供 HitEffectManager 调用的公开桥接方法 ──

    /**
     * 公開：在指定位置觸發爆炸（徑向推力 + 洗牌）。
     *
     * Behavior 層（Behaviors/BombBehavior）與 meme ability 需要這個入口，
     * 而 _explode / Bomb.applyExplosionAt 都是私有實作。
     */
    public explodeAt(pos: Vec3, radius: number, force: number): void {
        const r = radius > 0 ? radius : this.bombPushRadius;
        const f = force > 0 ? force : this.bombPushForce;
        Bomb.applyExplosionAt(pos, {
            pushRadius: r,
            pushForce: f,
            coinGroup: this.coinGroup,
            props: this._props,
            muds: this._muds,
            mudPushFactor: this.bombMudPushFactor,
            tableWidth: this.tableWidth,
            tableHeight: this.tableHeight,
            wallThickness: this.wallThickness,
        });
        SoundManager.instance?.playExplosion();
        // Big boom: heavy camera kick + punch-zoom + anime smash + strong rumble.
        this.hitEffectManager?.shakeCamera(0.5, new Vec2(1, 0.4), 36);
        this.hitEffectManager?.punchZoom(1);
        JuiceKit.animeSmash(this.coinGroup, pos, 1, 0.3, 1);
        Haptics.explode();
    }

    /** 公開：延遲若干秒後判定失敗（BombBehavior 爆炸後的懲罰）。 */
    public requestGameOver(delaySeconds: number): void {
        const delay = Math.max(0, delaySeconds);
        if (delay <= 0) {
            this._handleGameOver();
            return;
        }
        const epoch = this._roundEpoch;
        this.scheduleOnce(() => {
            if (epoch === this._roundEpoch) this._handleGameOver();
        }, delay);
    }

    /** 设置物理速度（公开桥接） */
    public setGameSpeed(speed: number): void {
        this._setGameSpeed(speed);
    }

    /** 恢复物理速度（公开桥接） */
    public restoreSpeed(): void {
        this._restoreSpeed();
    }

    /** 向世界根节点添加子节点（公开桥接，用于特效） */
    public addChildToWorld(node: Node): void {
        this.node.parent?.addChild(node);
    }

    // ── 道具：障碍物（Blocker）与陷阱（Mud） ──

    /** 在指定位置放置障碍物（关卡配置用，无飞入动画），radius 缺省时使用 prefab 默认尺寸 */
    public spawnBlockerAt(x: number, y: number, radius?: number): void {
        if (!this.blockerPrefab) return;
        const node = instantiate(this.blockerPrefab);
        this.addChildToWorld(node);
        node.setPosition(x, y, 0);
        let r = 36;
        if (radius && radius > 0) {
            r = radius;
            const ut = node.getComponent(UITransform);
            if (ut) ut.setContentSize(radius * 2, radius * 2);
            const cc = node.getComponent(CircleCollider2D);
            if (cc) { cc.radius = radius; cc.apply(); }
        } else {
            const ut = node.getComponent(UITransform);
            if (ut && ut.width > 0) r = Math.min(ut.width, ut.height) / 2;
        }

        // 2.5D stone pillar base + ground shadow placed right behind the blocker node.
        const parent = node.parent;
        if (parent) {
            const base = new Node('BlockerBase25D');
            base.layer = node.layer;
            parent.addChild(base);
            base.setSiblingIndex(Math.max(0, node.getSiblingIndex() - 1));
            base.setPosition(x, y, 0);
            base.addComponent(UITransform).setContentSize(r * 2.8, r * 2.8);
            const g = base.addComponent(Graphics);
            const depth = Math.max(8, Math.round(r * 0.28));
            // Ground drop shadow
            g.fillColor = new Color(3, 9, 7, 55);
            g.ellipse(6, -depth - 6, r * 1.16, r * 1.0);
            g.fill();
            g.fillColor = new Color(2, 7, 5, 90);
            g.ellipse(4, -depth - 4, r * 1.0, r * 0.88);
            g.fill();
            // Extruded dark stone cylinder side
            g.fillColor = new Color(58, 62, 72, 255);
            g.circle(0, -depth, r * 0.98);
            g.fill();
            g.strokeColor = new Color(22, 25, 32, 235);
            g.lineWidth = 2.5;
            g.circle(0, -depth, r * 0.98);
            g.stroke();
            this._props.push(base);
        }

        this._props.push(node);
    }

    /** 在指定位置放置陷阱（关卡配置用，无飞入动画），radius 缺省时使用 prefab 默认尺寸 */
    public spawnMudAt(x: number, y: number, radius?: number): void {
        if (!this.mudPrefab) return;
        const node = instantiate(this.mudPrefab);
        this.addChildToWorld(node);
        node.setPosition(x, y, 0);
        let mudRadius = 64;
        if (radius && radius > 0) {
            const ut = node.getComponent(UITransform);
            if (ut) { ut.setContentSize(radius * 2, radius * 2); mudRadius = radius; }
        }
        // 添加物理组件：Kinematic 刚体 + 传感器碰撞体（不与硬币产生物理碰撞）
        const rb = node.addComponent(RigidBody2D);
        rb.type = ERigidBody2DType.Kinematic;
        rb.enabledContactListener = true;
        const cc = node.addComponent(CircleCollider2D);
        cc.sensor = true;
        cc.radius = mudRadius;
        // MudController 管理速度和墙壁碰撞
        const mc = node.addComponent(MudController);
        mc.tableWidth = this.tableWidth;
        mc.tableHeight = this.tableHeight;
        mc.wallThickness = this.wallThickness;
        mc.mudRadius = mudRadius;
        this._props.push(node);
        this._muds.push(node);
    }

    /** 在指定位置生成普通硬币（关卡配置用），radius 缺省时使用 coinRadius */
    public spawnCoinAt(prefab: Prefab, x: number, y: number, radius?: number, behaviorId?: string): Node {
        const node = instantiate(prefab);
        this.coinGroup.addChild(node);
        node.setPosition(x, y, 0);
        node.setScale(1, 1, 1);
        const r = radius ?? this.coinRadius;
        const ut = node.getComponent(UITransform);
        if (ut) ut.setContentSize(r * 2, r * 2);
        const sprChild = node.getChildByName('Sprite');
        const sprUt = sprChild?.getComponent(UITransform);
        if (sprUt) sprUt.setContentSize(r * 2, r * 2);
        const cc = node.getComponent(CircleCollider2D);
        if (cc) { cc.radius = r; cc.apply(); }
        const ctrl = node.addComponent(CoinController);
        ctrl.setGameLogic(this);
        if (behaviorId) this.attachCoinBehavior(node, behaviorId);
        return node;
    }

    /**
     * 依註冊 id 把行為掛到硬幣上。
     * 例：this.attachCoinBehavior(coin, 'FreezeBehavior')
     */
    public attachCoinBehavior(coin: Node, behaviorId: string): void {
        BehaviorRegistry.attach(coin, behaviorId);
    }

    /**
     * 用已下載的 Meme 生成硬幣。
     * 找不到資料或圖片解不開時，仍生成一枚預設外觀的硬幣。
     */
    public spawnMemeCoinAt(memeId: string, x: number, y: number): Node | null {
        if (!this.coinPrefab) {
            console.warn('[Meme] 尚未設定 coinPrefab');
            return null;
        }
        const sync = this.getComponent(AssetSyncManager) ?? AssetSyncManager.instance;
        const meme = sync?.getMeme(memeId) ?? null;
        if (!meme) {
            console.warn('[Meme] 找不到，改用預設硬幣:', memeId);
            return this.spawnCoinAt(this.coinPrefab, x, y);
        }
        const primary = meme.behaviors?.[0] || meme.behavior || undefined;
        const node = this.spawnCoinAt(
            this.coinPrefab,
            x,
            y,
            meme.radius && meme.radius > 0 ? meme.radius : undefined,
            primary,
        );
        for (const id of meme.behaviors ?? []) {
            if (id && id !== primary) this.attachCoinBehavior(node, id);
        }
        sync?.applyMemeToCoin(node, memeId);
        return node;
    }

    /** 在指定位置生成炸弹硬币（关卡配置用），被撞击静止后触发爆炸 */
    public spawnBombCoinAt(prefab: Prefab, x: number, y: number, radius?: number): void {
        const node = instantiate(prefab);
        this.coinGroup.addChild(node);
        node.setPosition(x, y, 0);
        node.setScale(1, 1, 1);
        const r = radius ?? this.coinRadius;
        const ut = node.getComponent(UITransform);
        if (ut) ut.setContentSize(r * 2, r * 2);
        const sprChild = node.getChildByName('Sprite');
        const sprUt = sprChild?.getComponent(UITransform);
        if (sprUt) sprUt.setContentSize(r * 2, r * 2);
        const cc = node.getComponent(CircleCollider2D);
        if (cc) { cc.radius = r; cc.apply(); }
        this.markBombCoin(node);
    }

    /** 为泥潭节点添加物理组件（Kinematic 刚体 + 传感器碰撞体 + MudController） */
    private _addMudPhysics(node: Node): void {
        const ut = node.getComponent(UITransform);
        const mudRadius = ut ? ut.width / 2 : 64;
        if (!node.getComponent(RigidBody2D)) {
            const rb = node.addComponent(RigidBody2D);
            rb.type = ERigidBody2DType.Kinematic;
            rb.enabledContactListener = true;
        }
        if (!node.getComponent(CircleCollider2D)) {
            const cc = node.addComponent(CircleCollider2D);
            cc.sensor = true;
            cc.radius = mudRadius;
        }
        if (!node.getComponent(MudController)) {
            const mc = node.addComponent(MudController);
            mc.tableWidth = this.tableWidth;
            mc.tableHeight = this.tableHeight;
            mc.wallThickness = this.wallThickness;
            mc.mudRadius = mudRadius;
        }
    }

    /** 收集场景中已放置的道具节点（如 Table/Mud 占位），使其同样生效 */
    private _collectExistingProps(): void {
        const world = this.node.parent;
        if (!world) return;
        const stack: Node[] = [world];
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (n !== world && n.isValid && (n.name === 'Mud' || n.name === 'Blocker')) {
                if (!this._props.includes(n)) {
                    this._props.push(n);
                    if (n.name === 'Mud') {
                        this._muds.push(n);
                        this._addMudPhysics(n);
                    }
                }
            }
            for (const c of n.children) stack.push(c);
        }
    }

    /** 关卡开始时清理场上所有道具（障碍物与陷阱），并重置追踪列表 */
    public clearProps(): void {
        this.clearAimLine();
        HitboxIndicator.instance?.clearAll();
        // 兜底收集（避免与 GameLogic.start 的执行顺序无关地漏掉场景预放的道具）
        this._collectExistingProps();
        for (const p of this._props) {
            if (p && p.isValid) p.destroy();
        }
        this._props.length = 0;
        this._muds.length = 0;
        this._bombCoins.length = 0;
    }

    /** 泥潭摩擦：硬币中心在泥潭区域内时提高线性阻尼，离开后恢复 */
    private _applyMudFriction(): void {
        if (this._muds.length === 0) return;
        for (const coin of this.coinGroup.children) {
            const rb = coin.getComponent(RigidBody2D);
            if (!rb) continue;
            const pos = coin.worldPosition;
            let inMud = false;
            for (const mud of this._muds) {
                if (!mud.isValid) continue;
                const ut = mud.getComponent(UITransform);
                const radius = (ut ? ut.width / 2 : 64) * mud.worldScale.x;
                const mpos = mud.worldPosition;
                const dx = pos.x - mpos.x;
                const dy = pos.y - mpos.y;
                if (dx * dx + dy * dy <= radius * radius) {
                    inMud = true;
                    break;
                }
            }
            const target = inMud ? this.mudDamping : this.coinDamping;
            if (rb.linearDamping !== target) rb.linearDamping = target;
        }
    }

    // ── 测试辅助：点击桌面空白处播放龙卷风 ──

    /** 点击空白处（不在任何硬币上）时，在该处播放龙卷风，方便测试 */
    private _onTestClick(event: EventMouse | EventTouch): void {
        if (!this.hitEffectManager) return;

        const wp = this._screenToTablePos(event.getLocation());
        if (!wp) return;

        // 点击到硬币上（会触发拖拽），不触发测试龙卷风
        if (this._hitTestCoin(wp)) return;

        this.hitEffectManager.playTestTornado(Vec3.ZERO, 5);
    }

    /** 屏幕坐标 → 桌面平面（z=0）上的世界坐标 */
    private _screenToTablePos(loc: Vec2): Vec3 | null {
        const camNode = this._mainCameraNode;
        const cam = this._mainCameraComp;
        if (!camNode || !cam) return null;
        // screenToWorld 的 z 参数为沿相机前方向的距离；相机在 z=1000，桌面在 z=0
        const wp = cam.screenToWorld(new Vec3(loc.x, loc.y, camNode.position.z));
        return new Vec3(wp.x, wp.y, 0);
    }

    /** 点击位置是否落在某枚硬币上 */
    private _hitTestCoin(worldPos: Vec3): boolean {
        if (!this.coinGroup) return false;
        const r = this.coinRadius;
        for (const coin of this.coinGroup.children) {
            const dx = coin.position.x - worldPos.x;
            const dy = coin.position.y - worldPos.y;
            if (dx * dx + dy * dy <= r * r) {
                return true;
            }
        }
        return false;
    }

    update(deltaTime: number) {
        if (this.currentPhase === GamePhase.REVERSING) {
            this._tickTimeReverse(deltaTime);
            return;
        }

        // 天梯 是内置模式：不运行社区 Mod 的 tick，避免第三方规则误判胜负。
        if (!this.ladder) this._mod?.tick(deltaTime);

        // 1. 防重叠位置修正：仅在静止等待阶段执行（先分离再夹回墙内），绝不干扰飞行中的 Box2D 碰撞检测！
        if (this.currentPhase === GamePhase.WAITING_PLAYER) {
            this._resolveCoinOverlaps();
        }

        // 1.5 桌面边界反弹（含缺口侧边）
        // 必须先夹回墙内再判定坠落：墙本身没有物理碰撞体，全靠这里做位置约束。
        this._applyWallBounce();

        // 2. 仅在物理模拟飞行阶段监测坠落（避免待机阶段 DVD 推动把硬币挤出缺口导致死锁）
        if (this.currentPhase === GamePhase.ANIMATING) {
            this.checkCoinFalls();
        }

        // 2.5 泥潭摩擦：硬币中心在泥潭区域内时提高阻尼
        this._applyMudFriction();

        // 2.6 被動行為（磁鐵、持續減速等）
        BehaviorResolver.tick(deltaTime, this);

        // 3. 慢动作超时保护：3秒后自动恢复
        if (this._isSlowMotion && Date.now() - this._slowMotionStartTime >= this._slowMotionMaxDuration) {
            this._restoreSpeed();
        }

        // 4. 摄像机跟踪：发射中跟随硬币，否则平滑回到原始位置
        this._updateCamera(deltaTime);

        // 5. 空闲提示：由 TutorialManager 处理

        // 5. 摄像机还原后，只启用被击中的那一枚硬币作为下一发起手
        if (this._pendingLockedCoin && (this.hitEffectManager?.isCameraAtRest ?? true)) {
            const next = this._pendingLockedCoin;
            this._pendingLockedCoin = null;
            if (next.isValid) {
                console.log('[Game] enabling pending locked coin:', next.name);
                for (const coin of this.coinGroup.children) {
                    const ctrl = coin.getComponent(CoinController);
                    if (!ctrl) continue;
                    const allowed = coin === next;
                    ctrl.allowedOperation = allowed;
                    ctrl.showIndicator(allowed);
                }
                this._run?.attachAura(this.coinGroup, next);
                this._captureShot();
            }
        }

        const shooter = this._run?.findShooter(this.coinGroup) ?? null;
        this._run?.followShooter(shooter);

        const coinsLeft = this.countCoins();
        if (coinsLeft !== this._coinsLeftShown) {
            this._coinsLeftShown = coinsLeft;
            this.onCoinsLeft?.(coinsLeft);
            this._worldStats?.sync(this._combo, coinsLeft);
        }

        // 6. 物理模拟中：检查是否静止
        if (this.currentPhase === GamePhase.ANIMATING) {
            if (this.isAllCoinsStopped()) {
                // 先检查是否有已激活的炸弹硬币需要爆炸
                const activatedBomb = this._findActivatedBombCoin();
                if (activatedBomb) {
                    this.triggerBombCoinExplosion(activatedBomb);
                    // 爆炸后硬币继续运动，保持 ANIMATING 状态等待再次静止
                } else {
                    this.currentPhase = GamePhase.SETTLING;
                    this.processResult();
                }
            }
        }
    }

    /** Camera position before the HUD offset; fitCameraToTable offsets from this. */
    private _baseCamPos: Vec3 = new Vec3();
    /** Fraction of screen height covered by the top HUD (set by GameScene). */
    private _hudReserve = 0;
    /** Fraction of screen height covered by bottom UI (tutorial Skip button). */
    private _hudReserveBottom = 0;

    /** World camera, for mapping board positions into UI space (tutorial hand, indicators). */
    public get mainCamera(): Camera | null {
        return this._mainCameraComp;
    }

    /**
     * Fit the whole table (walls + gaps included) for the current aspect ratio.
     *
     * The rest zoom used to be whatever orthoHeight the world Canvas had when the
     * scene loaded, so it depended on the window shape: wide phones cropped the top
     * and bottom walls (coins and gaps off-screen), narrow windows cropped the sides,
     * and rotating/resizing never refit. The camera is also lifted just enough that
     * no coin sits under the top HUD buttons, which swallow touches.
     *
     * @param hudReserve fraction (0..0.3) of the screen height covered by the top HUD
     * @param bottomReserve fraction (0..0.3) covered by bottom UI
     * @param snap jump there now (level start); otherwise the idle camera eases over
     */
    public fitCameraToTable(hudReserve = this._hudReserve, bottomReserve = this._hudReserveBottom, snap = true): void {
        const cam = this._mainCameraComp;
        const camNode = this._mainCameraNode;
        if (!cam || !camNode) return;
        const ft = this._hudReserve = Math.min(0.3, Math.max(0, hudReserve));
        const fb = this._hudReserveBottom = Math.min(0.3, Math.max(0, bottomReserve));
        const size = view.getVisibleSize();
        const aspect = size.width / Math.max(1, size.height);
        const margin = 6;
        const halfH = this.tableHeight / 2 + margin;
        const halfW = this.tableWidth / 2 + margin;
        const innerHalf = this.tableHeight / 2 - this.wallThickness;

        // Smallest zoom where the table edges are on screen and the coin area (inside
        // the walls) clears both HUD bands; walls may sit under the HUD, coins may not.
        let ortho = Math.max(halfH, halfW / aspect, innerHalf / Math.max(0.2, 1 - ft - fb));
        let lift = 0;
        for (let i = 0; i < 200; i++) {
            const lo = Math.max(innerHalf - ortho * (1 - 2 * ft), halfH - ortho);
            const hi = Math.min(ortho * (1 - 2 * fb) - innerHalf, ortho - halfH);
            if (lo <= hi) {
                lift = Math.max(lo, Math.min(hi, 0));
                break;
            }
            ortho *= 1.005;
        }

        this._defaultOrthoHeight = ortho;
        this._originalCamPos.set(this._baseCamPos.x, this._baseCamPos.y + lift, this._baseCamPos.z);
        const idle = this._currentPhase === GamePhase.WAITING_PLAYER
            && (this.hitEffectManager?.isCameraAtRest ?? true);
        if (snap && idle) {
            cam.orthoHeight = ortho;
            camNode.setPosition(this._originalCamPos);
        }
    }

    /** 摄像机跟随逻辑，委托给 HitEffectManager */
    private _updateCamera(dt: number): void {
        if (!this._mainCameraNode || !this._mainCameraComp) return;
        this.hitEffectManager?.updateCamera(
            dt,
            this._mainCameraNode,
            this._mainCameraComp,
            this._originalCamPos,
            this._defaultOrthoHeight,
            this._isSlowMotion,
        );
    }

    // 检查所有硬币是否都停下了
    private isAllCoinsStopped(): boolean {
        // 炸彈洗牌 / 連鎖等待 / 擊中停頓（Hit-Stop）中：即使速度為 0 也不能結算
        if (this._shufflePending || this._bombChainHold || this.hitEffectManager?.isHitPausing) return false;
        for (let coin of this.coinGroup.children) {
            // 掉落后被隐藏的硬币刚体会被禁用，速度永远不会再衰减；
            // 如果继续参与判定，游戏会永远停在“未静止”而无法操作。
            if (!coin.active) continue;
            let rb = coin.getComponent(RigidBody2D);
            if (rb && rb.linearVelocity.length() > this.speedThreshold) {
                return false; // 只要有一个还在动，就不算静止
            }
        }
        return true;
    }

    /** 硬币在桌面边界反弹（考虑围墙厚度与所有缺口） */
    private _applyWallBounce(): void {
        const halfW = this.tableWidth / 2 - this.wallThickness - this.coinRadius;
        const halfH = this.tableHeight / 2 - this.wallThickness - this.coinRadius;
        const hw = this.tableWidth / 2;
        const hh = this.tableHeight / 2;
        const hg = this.gapWidth / 2;

        for (const coin of this.coinGroup.children) {
            const rb = coin.getComponent(RigidBody2D);
            if (!rb) continue;
            // 掉落后已隐藏的硬币不再参与墙壁约束
            if (!coin.active) continue;

            // 正在被打飞出场外的硬币由特效接管位置，别把它拉回桌内。
            const knockCtrl = coin.getComponent(CoinController);
            if (knockCtrl && knockCtrl.isKnockingOut) continue;

            const pos = coin.position;
            const vel = rb.linearVelocity;
            let newX = pos.x;
            let newY = pos.y;
            let newVx = vel.x;
            let newVy = vel.y;
            /** 速度被反弹（播放音效 / 通知 mod） */
            let bounced = false;
            /** 只是位置被夹回墙内：硬币已越界但速度朝内，不该每次都没收速度 */
            let clamped = false;

            // 检查硬币当前是否处于某面墙的缺口范围内
            const inGap = (wallSide: number, alongPos: number): boolean =>
                this.gaps.some(g => g.side === wallSide && Math.abs(alongPos - g.center) < hg);

            // 注意：墙本身只有 Sprite，没有物理碰撞体，位置约束全靠这里完成。
            // 所以位置夹回必须是「无条件的」——只要越界就拉回，不能等速度朝外才处理。
            // 否则硬币被别的硬币挤到墙外、速度又被解算器改成朝内时，
            // 它会一直留在墙外（墙上看不到缺口），直到被判成掉落。
            //
            // 例外：已经穿过缺口、飞离桌面外沿的硬币不能再被拉回来（那等于反悔一次合法掉落）。
            // 封闭桌面（没有缺口）则不受此限，任何距离都夹回墙内。
            const closedTable = this.gaps.length === 0;
            const withinWallBand = (v: number) => Math.abs(v) <= hw + this.coinRadius;

            const wallRest = GameLogic.WALL_BOUNCE_RESTITUTION;
            if (pos.x > halfW && (closedTable || withinWallBand(pos.x))) {
                if (!inGap(1, pos.y)) {
                    newX = halfW;
                    clamped = true;
                    if (vel.x > 0) { newVx = -vel.x * wallRest; bounced = true; }
                }
            } else if (pos.x < -halfW && (closedTable || withinWallBand(pos.x))) {
                if (!inGap(3, pos.y)) {
                    newX = -halfW;
                    clamped = true;
                    if (vel.x < 0) { newVx = -vel.x * wallRest; bounced = true; }
                }
            }

            if (pos.y > halfH && (closedTable || withinWallBand(pos.y))) {
                if (!inGap(0, pos.x)) {
                    newY = halfH;
                    clamped = true;
                    if (vel.y > 0) { newVy = -vel.y * wallRest; bounced = true; }
                }
            } else if (pos.y < -halfH && (closedTable || withinWallBand(pos.y))) {
                if (!inGap(2, pos.x)) {
                    newY = -halfH;
                    clamped = true;
                    if (vel.y < 0) { newVy = -vel.y * wallRest; bounced = true; }
                }
            }

            // 缺口侧边反弹（遍历所有缺口）
            if (this.gaps.length > 0) {
                const out = { x: newX, y: newY, vx: newVx, vy: newVy };
                if (this._checkGapSideBounce(pos, vel, hw, hh, hg, out)) {
                    newX = out.x; newY = out.y;
                    newVx = out.vx; newVy = out.vy;
                    clamped = true;
                    bounced = true;
                }
            }

            if (clamped) {
                coin.setPosition(newX, newY, 0);
                rb.linearVelocity = new Vec2(newVx, newVy);
            }

            if (bounced) {
                if (coin === this._activeShotCoin && this._hitCoinsThisShot.size === 0) {
                    this._preHitWallBounces++;
                }
                // 撞到墙 → 恢复速度（但保留最后一击终结慢动作）
                if (!this.hitEffectManager?.isFinisherSlowMo) this._restoreSpeed();
                // 硬币与墙碰撞音效
                SoundManager.instance?.playCollisionWall();
                // Cushion thud scales with impact speed (bounce keeps 70%, so undo that to get the hit speed).
                const impact = Math.hypot(newVx, newVy) / 0.7 / Math.max(1, this.velocityFactor * 400);
                Haptics.wall(impact);
                if (impact > 0.35) {
                    this.hitEffectManager?.shakeCamera(0.12, new Vec2(newVx, newVy), 4 + Math.min(1, impact) * 8);
                }
                this._mod?.onCushionBounce({
                    coin,
                    velocity: Math.hypot(newVx, newVy),
                    x: newX,
                    y: newY,
                });
            }
        }
    }

    /** 缺口侧边反弹检测（遍历所有缺口） */
    private _checkGapSideBounce(
        pos: Vec3, vel: Vec2,
        hw: number, hh: number, hg: number,
        out: { x: number; y: number; vx: number; vy: number },
    ): boolean {
        const cr = this.coinRadius;
        for (const gap of this.gaps) {
            if (gap.side === 0 || gap.side === 2) {
                // 上/下墙缺口：侧边为竖直面
                const wallBot = gap.side === 0 ? hh - this.wallThickness : -(hh - this.wallThickness);
                const wallTop = gap.side === 0 ? hh : -hh;
                const overlapsY = pos.y + cr > Math.min(wallBot, wallTop) && pos.y - cr < Math.max(wallBot, wallTop);
                if (!overlapsY) continue;

                const rEdge = gap.center + hg;
                if (pos.x + cr > rEdge && pos.x < rEdge + cr && vel.x >= 0) {
                    out.x = rEdge - cr; out.vx = -vel.x * 0.7; return true;
                }
                const lEdge = gap.center - hg;
                if (pos.x - cr < lEdge && pos.x > lEdge - cr && vel.x <= 0) {
                    out.x = lEdge + cr; out.vx = -vel.x * 0.7; return true;
                }
            } else {
                // 左/右墙缺口：侧边为水平面
                const wallL = gap.side === 3 ? -(hw - this.wallThickness) : hw - this.wallThickness;
                const wallR = gap.side === 3 ? -hw : hw;
                const overlapsX = pos.x + cr > Math.min(wallL, wallR) && pos.x - cr < Math.max(wallL, wallR);
                if (!overlapsX) continue;

                const tEdge = gap.center + hg;
                if (pos.y + cr > tEdge && pos.y < tEdge + cr && vel.y >= 0) {
                    out.y = tEdge - cr; out.vy = -vel.y * 0.7; return true;
                }
                const bEdge = gap.center - hg;
                if (pos.y - cr < bEdge && pos.y > bEdge - cr && vel.y <= 0) {
                    out.y = bEdge + cr; out.vy = -vel.y * 0.7; return true;
                }
            }
        }
        return false;
    }

    private checkCoinFalls() {
        const hw = this.tableWidth / 2;
        const hh = this.tableHeight / 2;

        // 桌上没有缺口就没有可以掉下去的洞：这种情况下硬币绝不应该被判为掉落。
        // 新手教程的关卡（1~4 关）都是 gaps=[] 的封闭桌面，
        // 以前这里只要硬币越过桌面外沿就判定掉落，于是被挤到墙外的硬币
        // 会报「硬币掉出桌面了」，而玩家看到的墙上根本没有洞。
        const canFall = this.gaps.length > 0;

        for (let i = this.coinGroup.children.length - 1; i >= 0; i--) {
            const coin = this.coinGroup.children[i];

            // 只有真正能掉落的实体才参与判定。coinGroup 里还挂着
            // RunAura / DragArrow / WorldStats 等装饰节点，它们没有刚体，
            // 不该被当成硬币计数或算成掉落。
            if (!coin.getComponent(RigidBody2D)) continue;

            // 已因掉落而隐藏的硬币不再重复判定
            if (!coin.active) continue;

            // 正在被打飞出界的硬币不判为掉落（由打飞特效自行处理）
            const ctrl = coin.getComponent(CoinController);
            if (ctrl && ctrl.isKnockingOut) continue;

            if (!canFall) continue;

            // 硬币中点越过桌面外沿 → 掉落。
            // _applyWallBounce 已在前面把「撞墙但没缺口」的硬币夹回墙内，
            // 所以走到这里还在墙外的，一定是真的从缺口飞出去了。
            const pos = coin.position;
            if (Math.abs(pos.x) > hw || Math.abs(pos.y) > hh) {
                this.onCoinFall(coin);
            }
        }
    }

    private onCoinFall(coin: Node) {
        if (this._fallen.has(coin)) return;
        this._fallen.add(coin);
        this._restoreSpeed();
        SoundManager.instance?.playCoinFall();
        Haptics.foul();
        this.hitEffectManager?.shakeCamera(0.3, new Vec2(coin.position.x, coin.position.y), 16);
        this.coinFallCount++;
        const body = coin.getComponent(RigidBody2D);
        if (body) {
            body.linearVelocity = new Vec2(0, 0);
            body.angularVelocity = 0;
        }
        const x = coin.position.x;
        const y = coin.position.y;
        // 立刻移出画面，避免硬币停在缺口/墙外看起来像卡住。
        // 不直接 destroy：倒流/教程重试需要按快照把它恢复回来。
        coin.active = false;
        this._mod?.onCoinFall({ coin, x, y });
    }

    /** 被 CoinController 调用：记录当前弹射的硬币 */
    public setActiveShotCoin(coin: Node): void {
        this._activeShotCoin = coin;
    }

    /** 活跃弹射的硬币撞到了另一枚 */
    public onCoinHitByActiveShot(hitCoin: Node): void {
        if (!this._activeShotCoin) return;
        if (hitCoin === this._activeShotCoin) return;


        // 记录第一枚被撞的硬币（case 1 时锁定为下一发起手子弹）
        if (!this._lastHitCoin) {
            this._lastHitCoin = hitCoin;
        }
    }

    /** 标记一个硬币为炸弹硬币（由 GameScene._initFromLevel 调用） */
    public markBombCoin(node: Node): void {
        if (!node.getComponent(BombCoinMarker)) {
            node.addComponent(BombCoinMarker);
        }
        this._bombCoins.push(node);
    }

    /** 查找已激活（被撞击过）的炸弹硬币 */
    private _findActivatedBombCoin(): Node | null {
        for (const coin of this._bombCoins) {
            if (!coin || !coin.isValid || !coin.active) continue;
            const marker = coin.getComponent(BombCoinMarker);
            if (marker && marker.activated) return coin;
        }
        return null;
    }

    /** 触发炸弹硬币爆炸：动画覆盖全桌面，并在遮盖期间完成硬币洗牌 */
    public triggerBombCoinExplosion(bombCoin: Node): void {
        const pos = bombCoin.worldPosition;

        // 連鎖：把場上其餘炸彈標記為待引爆。
        // 爆炸已改為洗牌、不再靠衝擊推撞，必須主動標記才能保持連環爆炸。
        for (const other of this._bombCoins) {
            if (!other || !other.isValid || other === bombCoin || !other.active) continue;
            const marker = other.getComponent(BombCoinMarker);
            if (marker) marker.activated = true;
        }
        const hasNextBomb = this._bombCoins.some((coin) =>
            !!coin && coin.isValid && coin !== bombCoin && coin.active
            && !!coin.getComponent(BombCoinMarker)?.activated,
        );

        const token = ++this._shuffleToken;
        let chainReleased = false;
        // 爆炸動畫播完後再等 0.2 秒，才允許下一顆炸彈爆炸
        const releaseChain = () => {
            if (chainReleased) return;
            chainReleased = true;
            this.scheduleOnce(() => {
                if (token === this._shuffleToken) this._bombChainHold = false;
            }, GameLogic._BOMB_CHAIN_DELAY);
        };

        // 爆炸动画以炸弹为中心，半径动态计算到最远桌角，保证覆盖整个桌面
        if (this.explosionPrefab) {
            const fxNode = instantiate(this.explosionPrefab);
            this.addChildToWorld(fxNode);

            const groupWorld = this.coinGroup?.worldPosition;
            const localX = pos.x - (groupWorld?.x ?? 0);
            const localY = pos.y - (groupWorld?.y ?? 0);
            const halfW = this.tableWidth / 2;
            const halfH = this.tableHeight / 2;

            // 从炸弹位置到四个桌角的最远距离
            let blastRadius = 0;
            for (const cornerX of [-halfW, halfW]) {
                for (const cornerY of [-halfH, halfH]) {
                    blastRadius = Math.max(
                        blastRadius,
                        Math.hypot(cornerX - localX, cornerY - localY),
                    );
                }
            }
            if (blastRadius <= 0) {
                blastRadius = Math.hypot(halfW, halfH);
            }

            // Explosion.prefab 基础 128px，动画环最大放大 4 倍；
            // 圆环最大半径 = 128 * 4 * scale / 2。
            const baseSize = 128;
            const peakChildScale = 4;
            const coverScale = (blastRadius * 1.15 * 2) / (baseSize * peakChildScale);

            fxNode.setScale(coverScale, coverScale, 1);
            // 爆炸中心保持在炸弹位置
            fxNode.setWorldPosition(pos);

            const bombComp = fxNode.getComponent(Bomb);
            if (bombComp) bombComp.enabled = false; // 禁用逻辑，仅播放动画

            const anim = fxNode.getComponent(AnimationComponent);
            if (anim) {
                anim.on(AnimationComponent.EventType.FINISHED, () => {
                    if (fxNode.isValid) fxNode.destroy();
                    releaseChain();
                });
                anim.play();
            }
        }

        // 沒有動畫可等待時按固定時長兜底，避免連鎖永遠卡住
        if (hasNextBomb) {
            this.scheduleOnce(releaseChain, GameLogic._BOMB_FX_DURATION);
        }

        // 音效立即播放
        SoundManager.instance?.playExplosion();

        // 洗牌延迟到爆炸环覆盖桌面时执行，避免看到硬币瞬移。
        // _shufflePending 会让 isAllCoinsStopped() 暂时返回 false，阻止提前结算。
        this._shufflePending = true;
        this._bombChainHold = hasNextBomb;
        this.scheduleOnce(() => {
            if (token !== this._shuffleToken) return;
            Bomb.applyExplosionAt(pos, {
                pushRadius: this.bombPushRadius,
                pushForce: this.bombPushForce,
                coinGroup: this.coinGroup,
                props: this._props,
                muds: this._muds,
                mudPushFactor: this.bombMudPushFactor,
                tableWidth: this.tableWidth,
                tableHeight: this.tableHeight,
                wallThickness: this.wallThickness,
                exclude: bombCoin,
            });
            this._shufflePending = false;
        }, GameLogic._BOMB_SHUFFLE_DELAY);

        // 移除炸弹硬币。若下一發鎖的就是這顆炸彈，先解開，避免鎖到已銷毀的節點。
        const idx = this._bombCoins.indexOf(bombCoin);
        if (idx >= 0) this._bombCoins.splice(idx, 1);
        const lastHitWasBomb = this._lastHitCoin === bombCoin;
        bombCoin.removeFromParent();
        bombCoin.destroy();

        // 保留這次合法命中，回到 ANIMATING 等洗牌與其它炸彈連鎖完成。
        this.coinFallCount = 0;
        this._activeShotCoin = null;
        if (lastHitWasBomb) this._lastHitCoin = null;
        this.currentPhase = GamePhase.ANIMATING;

        this.resetIdleTimer();
    }

    private processResult() {
        console.log(">>> 物理静止，开始结算逻辑 <<<");

        // ── 天梯 模式：交给模式控制器结算（公共硬币移除 / 计分 / 换人） ──
        if (this.ladder) {
            this.ladder.onShotSettled();
            return;
        }

        // ── 教程模式 ──
        if (this.tutorialManager?.isActive()) {
            if (!this.tutorialManager.onTurnSettled()) {
                // 教程已处理失败：位置已还原，操作权由 TutorialManager 还回（waitingPlayerOperation）
                return;
            }
            // 教程成功 → 播放打飞特效，跳过游戏结束/胜利判定
            this._awardSuccess();

            const afterKnockOut = () => {
                this._activeShotCoin = null;

                // 教程最后一步完成 → 结束教程，弹出胜利窗口
                if (this.tutorialManager?.wasLastStep()) {
                    this.tutorialManager.skipTutorial();
                    this._handleGameWin();
                    return;
                }

                // 锁定被撞硬币为下一发起手子弹
                if (this._lastHitCoin) {
                    this._lockedCoin = this._lastHitCoin;
                    this._continueWithLockedCoin();
                } else {
                    // 炸彈連鎖等沒有「被撞中的硬幣」：回到可自由選擇的等待狀態
                    console.log('[Game] no hit coin after explosion; unlocking all coins');
                    this.waitingPlayerOperation();
                }
            };

            const shotCoin = this._activeShotCoin;
            const hitCoin = this._lastHitCoin;
            const tutChain = MemeChainLink.instance;
            if (tutChain && hitCoin?.isValid && hitCoin.active && tutChain.hasChain(hitCoin, shotCoin)) {
                this._activeShotCoin = null;
                let chainBonus = 0;
                tutChain.resolveFromAnchor(hitCoin, {
                    onCoinEliminated: (_coin, stepIndex) => {
                        chainBonus += 120 * stepIndex;
                        this._run?.onCoinCleared();
                    },
                    onComplete: (eliminated) => {
                        if (eliminated > 0) {
                            this._lastHitCoin = null;
                            if (chainBonus > 0) {
                                this.score += chainBonus;
                                this.onScoreUpdate?.(this.score, eliminated);
                            }
                        }
                        let coinCount = 0;
                        for (const child of this.coinGroup.children) {
                            if (child.active && child.getComponent(CoinController)) coinCount++;
                        }
                        if (this.tutorialManager?.wasLastStep() || coinCount <= 1) {
                            this.tutorialManager?.skipTutorial();
                            this._handleGameWin();
                            return;
                        }
                        // Chain Strike already cleared the struck coin; end scripted tutorial cleanly so hand never points at a destroyed coin.
                        this.tutorialManager?.skipTutorial();
                        this.waitingPlayerOperation();
                    },
                }, shotCoin);
                return;
            }
            if (shotCoin && hitCoin && this.hitEffectManager) {
                this.hitEffectManager.playKnockOut(shotCoin, hitCoin, afterKnockOut);
            } else {
                if (shotCoin) {
                    shotCoin.removeFromParent();
                    shotCoin.destroy();
                }
                afterKnockOut();
            }
            return;
        }

        // ── 正常模式 ──
        const modResult = this._mod?.evaluateAfterSettle({
            fallenStriker: this.coinFallCount > 0 && !!this._activeShotCoin && this._fallen.has(this._activeShotCoin),
            coinsLeft: this.countCoins(),
        });
        if (modResult === 'win' || modResult === 'lose') return;

        // 失敗不開結算面板：點一下就把這一拍還原。
        if (this.coinFallCount > 0) {
            const fallen = this._foulCoin ?? this._activeShotCoin;
            this._failHints?.explainFall(
                this.coinGroup,
                fallen?.position.x ?? 0,
                fallen?.position.y ?? 0,
            );
            if (this.coinHitCount >= 2) this._mod?.onFoul({ coin: fallen });
            this._armTapRestart();
            return;
        }

        switch (this.coinHitCount) {
            case 0: {
                const shot = this._activeShotCoin;
                this._failHints?.explain(this.coinGroup, shot?.position.x ?? 0, shot?.position.y ?? 0, 0, null, shot);
                this._armTapRestart();
                return;
            }

            case 1: {
                this._awardSuccess();

                const afterKnockOut = () => {
                    this._activeShotCoin = null;
                    this._run?.onCoinCleared();

                    let coinCount = 0;
                    for (const child of this.coinGroup.children) {
                        if (child.active && child.getComponent(CoinController)) coinCount++;
                    }
                    if (coinCount <= 1) {
                        this._handleGameWin();
                        return;
                    }

                    if (this._lastHitCoin?.isValid && this._lastHitCoin.active) {
                        this._lockedCoin = this._lastHitCoin;
                        this._continueWithLockedCoin();
                    } else {
                        // 炸彈連鎖等沒有「被撞中的硬幣」：回到可自由選擇的等待狀態
                        console.log('[Game] no hit coin after explosion; unlocking all coins');
                        this.waitingPlayerOperation();
                    }
                };

                const shotCoin = this._activeShotCoin;
                const hitCoin = this._lastHitCoin;
                const chain = MemeChainLink.instance;
                if (chain && hitCoin?.isValid && hitCoin.active && chain.hasChain(hitCoin, shotCoin)) {
                    // Instant Bubble-Storm shatter: striker + hit coin + all chained coins pop together at once!
                    this._activeShotCoin = null;
                    this._run?.onCoinCleared();
                    let chainBonus = 0;
                    chain.resolveFromAnchor(hitCoin, {
                        onCoinEliminated: (_coin, stepIndex) => {
                            chainBonus += 120 * stepIndex;
                            this._run?.onCoinCleared();
                        },
                        onComplete: (eliminated) => {
                            if (eliminated > 0) {
                                this._lastHitCoin = null;
                                if (chainBonus > 0) {
                                    this.score += chainBonus;
                                    this.onScoreUpdate?.(this.score, eliminated);
                                }
                            }
                            let coinCount = 0;
                            for (const child of this.coinGroup.children) {
                                if (child.active && child.getComponent(CoinController)) coinCount++;
                            }
                            if (coinCount <= 1) {
                                this._handleGameWin();
                                return;
                            }
                            this.waitingPlayerOperation();
                        },
                    }, shotCoin);
                    return;
                }
                if (shotCoin && hitCoin && this.hitEffectManager) {
                    this.hitEffectManager.playKnockOut(shotCoin, hitCoin, afterKnockOut);
                } else {
                    if (shotCoin) {
                        shotCoin.removeFromParent();
                        shotCoin.destroy();
                    }
                    afterKnockOut();
                }
                return;
            }

            default: {
                const hem = this.hitEffectManager;
                const coin = this._foulCoin;
                const shot = this._activeShotCoin;
                this._failHints?.explain(
                    this.coinGroup,
                    coin?.position.x ?? shot?.position.x ?? 0,
                    coin?.position.y ?? shot?.position.y ?? 0,
                    this.coinHitCount,
                    coin,
                    shot,
                );
                if (hem) hem.playFoulReplay(coin, () => {});
                this._armTapRestart();
                return;
            }
        }
    }

    /**
     * Hit SFX at the clean-shot ladder pitch. `_rhythmPitch` is set from the combo
     * in _awardSuccess (one major-scale step per consecutive clean shot) and
     * dropped to the root on any miss/foul in _armTapRestart.
     */
    private _playChainHitSfx(clip: AudioClip | null): void {
        const pitch = this._rhythmPitch;
        if (clip) SoundManager.instance?.playClip(clip, pitch);
        else SoundManager.instance?.playCollisionCoin(pitch);
    }

    /**
     * 0..1: closing speed of the two coins vs. a full-power shot. Relative
     * velocity (not shot speed alone) so a coin rolling into a moving coin is soft.
     */
    private _impactStrength(shot: Node | null, hit: Node): number {
        const a = shot?.getComponent(RigidBody2D)?.linearVelocity;
        if (!a) return 0;
        const b = hit.getComponent(RigidBody2D)?.linearVelocity;
        const rvx = a.x - (b?.x ?? 0);
        const rvy = a.y - (b?.y ?? 0);
        const full = Math.max(1, this.velocityFactor * 400);
        return Math.max(0, Math.min(1, Math.sqrt(rvx * rvx + rvy * rvy) / full));
    }

    /** Anime smash impact: punch-zoom, directional shake, starburst/flash, and dual-coin squash. */
    private _impactJuice(hit: Node, shot: Node | null, at?: Vec3, strength = 0, isFinisher = false): void {
        const dx = hit.position.x - (shot?.position.x ?? hit.position.x);
        const dy = hit.position.y - (shot?.position.y ?? hit.position.y);
        const dir = new Vec2(dx, dy);
        if (dir.length() > 0.001) dir.normalize();
        else dir.set(1, 0);

        if (isFinisher) {
            // Last-coin K.O. finisher: max shake, deep punch-zoom, lightning + focus lines + slow-mo!
            this.hitEffectManager?.shakeCamera(0.65, dir, 44);
            this.hitEffectManager?.punchZoom(1.6);
            Haptics.finisher();
            if (at) JuiceKit.lastCoinFinisher(this.coinGroup, at, dir.x, dir.y);
            SoundManager.instance?.playSecondaryCollision(1.45);
        } else {
            const hard = strength >= (this.hitEffectManager?.hardHitThreshold ?? 0.34);
            // Stronger directional shake + camera punch-zoom so hits slam hard.
            this.hitEffectManager?.shakeCamera(hard ? 0.3 : 0.16, dir, 12 + strength * 32);
            if (hard) this.hitEffectManager?.punchZoom(Math.min(1.5, Math.max(0.55, strength * 1.25)));
            Haptics.hit(Math.min(1, strength * 1.2));
            if (at) {
                if (strength >= 0.28) JuiceKit.animeSmash(this.coinGroup, at, dir.x, dir.y, Math.min(1, strength * 1.15));
                else JuiceKit.impactRing(this.coinGroup, at, dir.x, dir.y, Math.max(0.45, strength));
            }
        }

        // Aggressive squash-and-stretch on the struck coin, scaled by impact force.
        const eff = isFinisher ? 1 : strength;
        const sx = 1.3 + eff * 0.35;
        const sy = Math.max(0.42, 0.72 - eff * 0.28);
        const visual = hit.getChildByName('Sprite') ?? hit;
        Tween.stopAllByTarget(visual);
        visual.setScale(1, 1, 1);
        tween(visual)
            .to(0.045, { scale: new Vec3(sx, sy, 1) })
            .to(0.075, { scale: new Vec3(0.76, 1.28, 1) })
            .to(0.11, { scale: new Vec3(1, 1, 1) })
            .start();

        // Recoil squash on the striker coin too on hard hits / finisher.
        if ((isFinisher || strength >= (this.hitEffectManager?.hardHitThreshold ?? 0.38)) && shot?.isValid) {
            const shotVis = shot.getChildByName('Sprite') ?? shot;
            Tween.stopAllByTarget(shotVis);
            shotVis.setScale(1, 1, 1);
            tween(shotVis)
                .to(0.04, { scale: new Vec3(0.72, 1.3, 1) })
                .to(0.09, { scale: new Vec3(1, 1, 1) })
                .start();
        }
    }

    /** 失敗後等玩家點一下倒流。有 mulligan 時自動倒流。 */
    private _armTapRestart(): void {
        this._combo = 0;
        // Miss / foul / fall: warning buzz (a fall already buzzed when the coin dropped).
        if (this.coinFallCount === 0) {
            Haptics.foul();
            this.hitEffectManager?.shakeCamera(0.22, new Vec2(1, 0), 10);
        }
        // Any miss or foul drops the clean-shot ladder back to the root note.
        this._rhythmPitch = 1;
        this._freezeAllCoins();
        this._restoreSpeed();
        this.hitEffectManager?.stopTracking();
        this._pendingLockedCoin = null;
        this._setCoinsInteraction(false);
        this.currentPhase = GamePhase.TAP_RESTART;
        this._worldStats?.sync(0, this.countCoins());
        if (this._run?.trySpendMulligan()) {
            const epoch = this._roundEpoch;
            this.scheduleOnce(() => {
                if (epoch === this._roundEpoch) this.startTimeReverse();
            }, 0.08);
            return;
        }
        this._awaitingTapRestart = true;
        this._tapArmedAt = Date.now();
        this._failHints?.attachRewindPrompt(this.coinGroup);
        input.on(Input.EventType.TOUCH_END, this._onTapRestart, this);
        input.on(Input.EventType.MOUSE_UP, this._onTapRestart, this);
    }

    private _disarmTapRestart(): void {
        input.off(Input.EventType.TOUCH_END, this._onTapRestart, this);
        input.off(Input.EventType.MOUSE_UP, this._onTapRestart, this);
        this._awaitingTapRestart = false;
    }

    /**
     * True when a screen point is on HUD UI (back / music button). The tap-to-rewind
     * listener is global, so without this a tap on Back also rewound the board.
     */
    public uiTapBlocker: ((screenPoint: Vec2) => boolean) | null = null;

    /** True while a Stage failure waits for the player's tap / click to rewind (read-only). */
    public get isAwaitingTapRewind(): boolean {
        return this._awaitingTapRestart;
    }

    /** Board-space rect of the failure card while waiting for tap-to-rewind (anchors the tap hand). */
    public getRewindCardRect(): FailCardRect | null {
        if (!this._awaitingTapRestart) return null;
        return this._failHints?.getRewindCardRect() ?? null;
    }

    private _onTapRestart = (e?: EventTouch | EventMouse): void => {
        if (!this._awaitingTapRestart) return;
        if (Date.now() - this._tapArmedAt < 80) return;
        if (e && this.uiTapBlocker?.(e.getLocation())) return;
        this.startTimeReverse();
    };

    private _freezeAllCoins(): void {
        if (!this.coinGroup) return;
        for (const coin of this.coinGroup.children) {
            const body = coin.getComponent(RigidBody2D);
            if (!body) continue;
            body.linearVelocity = new Vec2(0, 0);
            body.angularVelocity = 0;
        }
    }

    /** 相容舊呼叫：改走時光倒流。 */
    public instantRestart(): void {
        this.startTimeReverse();
    }

    /**
     * 時光倒流：停 tween、凍結物理，0.3 秒 lerp 回出手前位置，然後可射。
     */
    public startTimeReverse(): void {
        if (this.currentPhase === GamePhase.REVERSING) return;
        // 取消尚未執行的炸彈洗牌 / 連鎖，避免倒流過程中硬幣又被重排
        this._shuffleToken++;
        this._shufflePending = false;
        this._bombChainHold = false;
        this._roundEpoch++;
        // 失誤提示的淡出 tween 會被停掉，必須先主動清除，否則提示會殘留在畫面上。
        this._failHints?.clear();
        // The tap-to-rewind hand must disappear the moment rewind begins.
        this.tutorialManager?.hideRewindTapHint();
        JuiceKit.clearFx();
        HitboxIndicator.instance?.clearAll();
        this._rewindsUsed++;
        this.hitEffectManager?.cancelHitStop();
        this.onShotRewind?.();
        this._stopBoardTweens();
        this.hitEffectManager?.cancelFoulReplay();
        this._disarmTapRestart();
        this._restoreSpeed();
        this._freezeAllCoins();
        if (PhysicsSystem2D.instance) PhysicsSystem2D.instance.enable = false;

        this._rewindFrom = [];
        for (const snap of this._shotSnapshot) {
            if (!snap.node.isValid) continue;
            // 掉落后被隐藏的硬币在倒流开始时重新显示，随插值一起飞回原位
            snap.node.active = true;
            this._rewindFrom.push({
                node: snap.node,
                x: snap.node.position.x,
                y: snap.node.position.y,
                toX: snap.x,
                toY: snap.y,
                shooter: snap.shooter,
            });
        }
        this._rewindElapsed = 0;
        this.currentPhase = GamePhase.REVERSING;
        this.hitEffectManager?.stopTracking();
    }

    /**
     * Stop tweens on board coins only (squash, foul flash, knock-out fade).
     * Never Tween.stopAll(): that also kills HUD/popup tweens whose completion
     * callbacks destroy nodes (score floaters, VFX), leaving them stuck on screen.
     */
    private _stopBoardTweens(): void {
        if (!this.coinGroup) return;
        const stack: Node[] = [];
        for (const child of this.coinGroup.children) {
            if (child.getComponent(RigidBody2D)) stack.push(child);
        }
        while (stack.length) {
            const n = stack.pop()!;
            Tween.stopAllByTarget(n);
            const sprite = n.getComponent(Sprite);
            if (sprite) Tween.stopAllByTarget(sprite);
            for (const c of n.children) stack.push(c);
        }
    }

    private _tickTimeReverse(dt: number): void {
        this._rewindElapsed += dt;
        const t = Math.min(1, this._rewindElapsed / this._rewindDuration);
        const e = t * t * (3 - 2 * t);
        for (const item of this._rewindFrom) {
            if (!item.node.isValid) continue;
            item.node.setPosition(
                item.x + (item.toX - item.x) * e,
                item.y + (item.toY - item.y) * e,
                0,
            );
        }
        if (t < 1) return;
        this._finishTimeReverse();
    }

    private _finishTimeReverse(): void {
        if (PhysicsSystem2D.instance) PhysicsSystem2D.instance.enable = true;
        for (const item of this._rewindFrom) {
            if (!item.node.isValid) continue;
            item.node.active = true;
            item.node.setPosition(item.toX, item.toY, 0);
            const body = item.node.getComponent(RigidBody2D);
            if (body) {
                if (body.type !== ERigidBody2DType.Dynamic) body.type = ERigidBody2DType.Dynamic;
                body.linearVelocity = new Vec2(0, 0);
                body.angularVelocity = 0;
                body.linearDamping = this.coinDamping;
            }
            const ctrl = item.node.getComponent(CoinController);
            if (!ctrl) continue;
            ctrl.isKnockingOut = false;
            ctrl.allowedOperation = item.shooter;
            ctrl.showIndicator(item.shooter);
            ctrl.showIdle();
            const visual = item.node.getChildByName('Sprite') ?? item.node;
            visual.setScale(1, 1, 1);
        }
        this._rewindFrom = [];
        this._fallen.clear();
        this._activeShotCoin = null;
        this._pendingLockedCoin = null;
        this._lastHitCoin = null;
        this._foulCoin = null;
        this.coinHitCount = 0;
        this.coinFallCount = 0;
        this._hitCoinsThisShot.clear();
        this._touchedCoinsThisShot.clear();
        this.currentPhase = GamePhase.WAITING_PLAYER;
        this.tutorialManager?.resetIdleTimer();
        const shooter = this._run?.findShooter(this.coinGroup) ?? null;
        this._run?.attachAura(this.coinGroup, shooter);
        this._worldStats?.sync(this._combo, this.countCoins());
    }

    private _captureShot(): void {
        this._shotSnapshot = [];
        if (!this.coinGroup) return;
        for (const coin of this.coinGroup.children) {
            const ctrl = coin.getComponent(CoinController);
            if (!ctrl) continue;
            const body = coin.getComponent(RigidBody2D);
            this._shotSnapshot.push({
                node: coin,
                x: coin.position.x,
                y: coin.position.y,
                vx: body?.linearVelocity.x ?? 0,
                vy: body?.linearVelocity.y ?? 0,
                shooter: ctrl.allowedOperation,
            });
        }
    }

    /** 游戏结束处理（整關放棄才走這裡；一般失誤改走 instantRestart） */
    private _handleGameOver(): void {
        if (this._roundEnded) return;
        this._roundEnded = true;
        this._roundEpoch++;
        console.log(">>> 游戏结束 <<<");
        this._shuffleToken++;
        this._shufflePending = false;
        this._bombChainHold = false;
        this._disarmTapRestart();
        this._combo = 0;
        this.hitEffectManager?.cancelHitStop();
        this._restoreSpeed();
        this.hitEffectManager?.stopTracking();
        this._pendingLockedCoin = null;
        this.tutorialManager && (this.tutorialManager.gameOver = true);
        SoundManager.instance?.stopDragDirectionLoop();
        SoundManager.instance?.playGameOver();
        Haptics.foul();
        const duration = Math.floor((Date.now() - this._gameStartTime) / 1000);
        if (this.score > 0 && !this.ladder) {
            Leaderboard.addEntry(this.score, duration);
        }
        this._setCoinsInteraction(false);
        this.onGameOver?.(duration);
    }

    /** 游戏胜利（桌面仅剩 1 枚硬币） */
    private _handleGameWin(): void {
        if (this._roundEnded) return;
        this._roundEnded = true;
        this._roundEpoch++;
        console.log(">>> 游戏胜利 <<<");
        this._shuffleToken++;
        this._shufflePending = false;
        this._bombChainHold = false;
        this._disarmTapRestart();
        this._failHints?.clear();
        this.hitEffectManager?.cancelHitStop();
        this._restoreSpeed();
        this.hitEffectManager?.stopTracking();
        this._pendingLockedCoin = null;
        this.tutorialManager && (this.tutorialManager.gameOver = true);
        SoundManager.instance?.stopDragDirectionLoop();
        this._setCoinsInteraction(false);
        Haptics.win();
        const duration = Math.floor((Date.now() - this._gameStartTime) / 1000);
        if (this.score > 0 && !this.ladder) {
            Leaderboard.addEntry(this.score, duration);
        }
        this.onGameWin?.(duration);
    }

    /** 命中 1 枚硬币后的连击延续流程（立即启用下一发锁定硬币，不再因摄像机微小漂移卡死拖拽） */
    private _continueWithLockedCoin(): void {
        this._restoreSpeed();
        // The opening is over: authored start locks no longer apply.
        for (const coin of this.coinGroup.children) {
            const c = coin.getComponent(CoinController);
            if (c) c.openingLocked = false;
        }

        const next = this._lockedCoin;
        this._pendingLockedCoin = null;
        this.currentPhase = GamePhase.WAITING_PLAYER;

        if (next?.isValid && next.active) {
            this.setOnlyCoinInteractive(next);
            this._run?.attachAura(this.coinGroup, next);
            this._captureShot();
        } else {
            this.waitingPlayerOperation();
        }
    }

    /** 待摄像机还原后启用的锁定硬币 */
    private _pendingLockedCoin: Node | null = null;

    /** 发射硬币：委托 HitEffectManager 处理发射特效，然后进入物理模拟 */
    public launchCoin(coin: Node, velocity: Vec2): void {
        MemeChainLink.setFacing(coin, velocity.x, velocity.y);
        this.setActiveShotCoin(coin);
        this._doLaunch(coin, velocity);
    }

    /** 實際發射：出手前再快取一次，用衝量推出，再進物理模擬。 */
    private _doLaunch(coin: Node, velocity: Vec2): void {
        const rb = coin.getComponent(RigidBody2D);
        if (!rb) return;

        this._captureShot();
        rb.linearVelocity = new Vec2(0, 0);
        rb.angularVelocity = 0;
        // impulse = mass × Δv，出手前速度為 0，等價於設成目標初速
        const mass = Math.max(0.01, rb.getMass());
        rb.applyLinearImpulseToCenter(new Vec2(velocity.x * mass, velocity.y * mass), true);

        // 連擊 0 = 原調，每多一次連擊高 0.1，最高 1.5。
        const pitch = Math.min(1.5, 1 + this._combo * 0.1);
        // Release kick: vibration and a small recoil opposite the flick, both scaled by power.
        const power = Math.min(1, velocity.length() / Math.max(1, this.velocityFactor * 400));
        // In Ladder, only the player's own flicks buzz (the AI sets its state to 'resolving' before launching).
        if (!this.ladder || this.ladder.canPlayerLaunch?.(coin) !== false) Haptics.launch(power);
        if (power > 0.5) this.hitEffectManager?.shakeCamera(0.1, new Vec2(-velocity.x, -velocity.y), 3 + power * 5);
        this._dragTier = null;
        const ctrl = coin.getComponent(CoinController);
        if (ctrl) {
            ctrl.showShot();
            if (ctrl.shotSfxClip) {
                SoundManager.instance?.playClip(ctrl.shotSfxClip, pitch);
            } else {
                SoundManager.instance?.playShot(pitch);
            }
        } else {
            SoundManager.instance?.playShot(pitch);
        }

        this.hitEffectManager?.onLaunch(coin, this);
        this.lastLaunchVelocity.set(velocity.x, velocity.y);
        this.onShotLaunch?.(coin);
        this.ladder?.onShotLaunched?.(coin);
        this._shotsFired++;
        this._modShotCount++;
        this._mod?.onShotFired({
            coin,
            velocity: velocity.length(),
            powerPercent: Math.min(100, (velocity.length() / Math.max(1, this.velocityFactor * 400)) * 100),
            x: coin.position.x,
            y: coin.position.y,
        });
        if (velocity.length() > 0) {
            const pct = Math.min(100, (velocity.length() / Math.max(1, this.velocityFactor * 400)) * 100);
            this._mod?.onPowerCharged(pct, { coin });
        }
        this.startSimulation();
    }

    /**
     * 關卡用：生成假幣誘餌。高速會穿過並噴紙屑。
     */
    public spawnDecoyCoinAt(prefab: Prefab, x: number, y: number, radius?: number): Node {
        const node = this.spawnCoinAt(prefab, x, y, radius);
        if (!node.getComponent(FakeCoinDecoy)) node.addComponent(FakeCoinDecoy);
        const sprite = CoinController.getCoinSprite(node);
        if (sprite) sprite.color = new Color(200, 200, 220, 200);
        return node;
    }

    /** 进入物理模拟阶段 */
    public startSimulation() {
        this._shuffleToken++;
        this._shufflePending = false;
        this._bombChainHold = false;
        this.currentPhase = GamePhase.ANIMATING;
        this.coinHitCount = 0;
        this.coinFallCount = 0;
        this._lastHitCoin = null;
        this._foulCoin = null;
        this._fallen.clear();
        this._hitCoinsThisShot.clear();
        this._touchedCoinsThisShot.clear();
        this._preHitWallBounces = 0;
        HitboxIndicator.instance?.clearAll();
        this._run?.hideAura();
        this._setCoinsInteraction(false);
        // 游戏速度由 HitEffectManager.onLaunch 控制
    }

    // 允许用户操作状态
    public waitingPlayerOperation(){
        this._shuffleToken++;
        this._shufflePending = false;
        this._bombChainHold = false;
        this._disarmTapRestart();
        this._failHints?.clear();
        this.hitEffectManager?.cancelHitStop();
        this._restoreSpeed();
        this.hitEffectManager?.stopTracking();
        this._pendingLockedCoin = null;
        if (this.tutorialManager) this.tutorialManager.gameOver = false;
        this.currentPhase = GamePhase.WAITING_PLAYER;
        this._activeShotCoin = null;
        this._lockedCoin = null;
        this._lastHitCoin = null;
        this.coinHitCount = 0;
        this.coinFallCount = 0;
        this._fallen.clear();
        this._hitCoinsThisShot.clear();
        this._touchedCoinsThisShot.clear();
        this._preHitWallBounces = 0;
        DvdBackdrop.setGameLogic(this);
        HitboxIndicator.attach(this);
        MemeChainLink.attach(this);
        if (this.ladder) {
            // 天梯 由模式控制器只解锁当前出手的那一枚硬币；
            // 不要全员解锁，也不要给「第一枚硬币」套上局内光环。
            this._captureShot();
        } else {
            this._setCoinsInteraction(true);
            const shooter = this._run?.findShooter(this.coinGroup) ?? null;
            if (shooter) {
                // Match Ladder Mode: lock interaction strictly to the single coin marked "YOU".
                this._lockedCoin = shooter;
                this.setOnlyCoinInteractive(shooter);
            }
            this._captureShot();
            this._run?.attachAura(this.coinGroup, shooter);
            this._worldStats?.ensure(this.coinGroup, this.tableHeight);
            this._worldStats?.sync(this._combo, this.countCoins());
        }
        this.tutorialManager?.resetIdleTimer();
    }

    /** 重置空闲计时器（由 TutorialManager 代理） */
    public resetIdleTimer(): void {
        this.tutorialManager?.resetIdleTimer();
    }

    /** 天梯：这一发发射硬币直接碰到的硬币（按接触顺序，结算前读取）。 */
    public get ladderHitCoins(): Node[] {
        return Array.from(this._hitCoinsThisShot).filter((node) => node?.isValid);
    }

    /** 天梯：这一发直接或连锁碰到的所有非发射硬币（用于 2+ 犯规判定）。 */
    public get ladderTouchedCoins(): Node[] {
        return Array.from(this._touchedCoinsThisShot).filter((node) => node?.isValid);
    }

    /** 天梯：玩家是否能直接拖动这枚硬币（AI 回合 / AI 硬币均为 false）。 */
    public ladderCanPlayerLaunch(coin: Node): boolean {
        if (!this.ladder) return true;
        return this.ladder.canPlayerLaunch ? this.ladder.canPlayerLaunch(coin) : true;
    }

    /** 天梯：只允许指定硬币被拖动（传 null 全部禁用）。 */
    public setOnlyCoinInteractive(coin: Node | null): void {
        if (!this.coinGroup) return;
        for (const child of this.coinGroup.children) {
            const ctrl = child.getComponent(CoinController);
            if (!ctrl) continue;
            const allowed = child === coin;
            ctrl.allowedOperation = allowed;
            ctrl.showIndicator(allowed);
            const rb = child.getComponent(RigidBody2D);
            if (rb) rb.linearDamping = this.coinDamping;
        }
    }

    /** 天梯：交出本局结果。玩家胜走胜利面板，AI 胜走失败面板。 */
    public endLadderRound(playerWon: boolean): void {
        if (playerWon) this._handleGameWin();
        else this._handleGameOver();
    }

    /** 启用/禁用所有硬币的交互 */
    private _setCoinsInteraction(allowed: boolean): void {
        // Level `canshot: false` used to be wiped here on every round start, so
        // authored openings were never enforced. Honour it — unless that would leave
        // no shooter at all (then everyone may shoot rather than soft-lock).
        let honourLocks = false;
        if (allowed) {
            for (const coin of this.coinGroup.children) {
                const c = coin.active ? coin.getComponent(CoinController) : null;
                if (c && !c.openingLocked) { honourLocks = true; break; }
            }
        }
        for (const coin of this.coinGroup.children) {
            const ctrl = coin.getComponent(CoinController);
            if (ctrl) {
                const ok = allowed && !(honourLocks && ctrl.openingLocked);
                ctrl.allowedOperation = ok;
                ctrl.showIndicator(ok);
            }
            for (const behavior of coin.getComponents(BehaviorBase)) {
                behavior.showIdleVisual();
            }

            // 每次启用时同步滑动阻力（持久设置，设一次即可）
            if (allowed) {
                const rb = coin.getComponent(RigidBody2D);
                if (rb) {
                    rb.linearDamping = this.coinDamping;
                }
            }
        }
    }

    /** 将当前 coinRadius 同步到所有已有硬币（尺寸 + 碰撞器） */
    public syncCoinRadius(): void {
        const r = this.coinRadius;
        for (const coin of this.coinGroup.children) {
            coin.setScale(1, 1, 1);
            const ut = coin.getComponent(UITransform);
            if (ut) ut.setContentSize(r * 2, r * 2);
            const sprChild = coin.getChildByName('Sprite');
            const sprUt = sprChild?.getComponent(UITransform);
            if (sprUt) sprUt.setContentSize(r * 2, r * 2);
            const cc = coin.getComponent(CircleCollider2D);
            if (cc) { cc.radius = r; cc.apply(); }
        }
    }

    /**
     * Exact circle-circle depenetration pass so coins never stay overlapped after
     * high-speed collisions, wall pinches, or spawns.
     */
    private _resolveCoinOverlaps(): void {
        if (!this.coinGroup?.isValid) return;
        const coins: { node: Node; r: number; isStatic: boolean }[] = [];
        for (const child of this.coinGroup.children) {
            if (!child?.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl || ctrl.isKnockingOut) continue;
            const rb = child.getComponent(RigidBody2D);
            const ut = child.getComponent(UITransform);
            const r = ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : this.coinRadius;
            coins.push({ node: child, r, isStatic: !rb || rb.type === ERigidBody2DType.Static });
        }
        if (coins.length < 2) return;

        const innerHalfW = this.tableWidth / 2 - this.wallThickness;
        const innerHalfH = this.tableHeight / 2 - this.wallThickness;
        const blockers = this.getBlockerCircles();

        for (let iter = 0; iter < 2; iter++) {
            let moved = false;
            // Coin vs Coin
            for (let i = 0; i < coins.length; i++) {
                const a = coins[i];
                for (let j = i + 1; j < coins.length; j++) {
                    const b = coins[j];
                    if (a.isStatic && b.isStatic) continue;
                    const ax = a.node.position.x;
                    const ay = a.node.position.y;
                    const bx = b.node.position.x;
                    const by = b.node.position.y;
                    let dx = bx - ax;
                    let dy = by - ay;
                    let dist = Math.hypot(dx, dy);
                    const minDist = a.r + b.r + 2.0;
                    if (dist >= minDist) continue;
                    if (dist < 0.001) { dx = 1; dy = 0; dist = 1; }
                    const nx = dx / dist;
                    const ny = dy / dist;
                    const overlap = minDist - dist;

                    if (a.isStatic) {
                        b.node.setPosition(bx + nx * overlap, by + ny * overlap, 0);
                    } else if (b.isStatic) {
                        a.node.setPosition(ax - nx * overlap, ay - ny * overlap, 0);
                    } else {
                        const half = overlap * 0.5;
                        a.node.setPosition(ax - nx * half, ay - ny * half, 0);
                        b.node.setPosition(bx + nx * half, by + ny * half, 0);
                    }
                    moved = true;
                }
            }
            // Coin vs Blocker + unconditional table clamp while waiting for player
            for (const c of coins) {
                if (c.isStatic) continue;
                let cx = c.node.position.x;
                let cy = c.node.position.y;
                for (const blk of blockers) {
                    let dx = cx - blk.x;
                    let dy = cy - blk.y;
                    let dist = Math.hypot(dx, dy);
                    const minDist = c.r + blk.r + 0.5;
                    if (dist < minDist) {
                        if (dist < 0.001) { dx = 1; dy = 0; dist = 1; }
                        cx = blk.x + (dx / dist) * minDist;
                        cy = blk.y + (dy / dist) * minDist;
                        moved = true;
                    }
                }
                const maxX = Math.max(0, innerHalfW - c.r);
                const maxY = Math.max(0, innerHalfH - c.r);
                const clampedX = Math.max(-maxX, Math.min(maxX, cx));
                const clampedY = Math.max(-maxY, Math.min(maxY, cy));
                if (clampedX !== cx || clampedY !== cy) {
                    cx = clampedX;
                    cy = clampedY;
                    moved = true;
                }
                c.node.setPosition(cx, cy, 0);
            }
            if (!moved) break;
        }
    }
}