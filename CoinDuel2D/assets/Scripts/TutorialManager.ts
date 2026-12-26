import { _decorator, Animation, Component, Node, Vec2, Vec3, tween, Tween, Button, RigidBody2D, CircleCollider2D, Label, Camera, Canvas, UITransform } from 'cc';
import { GameLogic } from './GameLogic';
import { UIManager } from './UIManager';
import { CoinController } from './CoinController';
import { I18n } from './I18n';
import { SketchDraw, SKETCH_BLUE } from './UI/SketchDraw';
import { UITips } from './UI/UITips';
const { ccclass, property } = _decorator;

// ── 统一教程步骤定义 ──

/** 道具介绍步骤（展示指示器 + 文字，无需玩家操作） */
export interface IntroTutorialStep {
    type: 'intro';
    /** 提示文字的 i18n key */
    hintKey: string;
    /** 指示器目标位置 */
    x: number;
    y: number;
    /** 指示器半径（对应目标大小） */
    radius: number;
}

/** 硬币拖拽步骤（要求玩家拖动指定硬币击打目标） */
export interface DragTutorialStep {
    type: 'drag';
    /** 提示文字的 i18n key */
    hintKey: string;
    /** 要求拖动的硬币索引（coinGroup 中带刚体的硬币节点序号） */
    sourceCoinIndex: number;
    /** 要求击打的目标硬币索引 */
    targetCoinIndex: number;
    /** 是否为最后一步（完成后结束教程） */
    isFinal?: boolean;
    /** Enable interactive power-tier banner feedback while dragging. */
    powerFeedback?: boolean;
}

/** 统一教程步骤：介绍或拖拽，可顺序混排 */
export type TutorialStep = IntroTutorialStep | DragTutorialStep;

/** 拖拽步骤（已解析为 Node 引用） */
interface ResolvedDragStep {
    type: 'drag';
    hintKey: string;
    sourceCoin: Node;
    targetCoin: Node;
    isFinal: boolean;
    powerFeedback: boolean;
}

/** 介绍步骤（无需解析，直接使用坐标） */
interface IntroStep {
    type: 'intro';
    hintKey: string;
    x: number;
    y: number;
    radius: number;
}

/** 内部统一为解析后的步骤 */
type ResolvedStep = IntroStep | ResolvedDragStep;

@ccclass('TutorialManager')
export class TutorialManager extends Component {
    @property(UITips)
    public uiTips:UITips = null;
    @property(Button)
    public btnSkip:Button = null;

    // ── 引用（由 GameScene 注入）──
    public gameLogic: GameLogic | null = null;
    public uiManager: UIManager | null = null;

    // ── 教程状态 ──
    private _active: boolean = false;
    private _steps: ResolvedStep[] = [];
    private _currentStepIndex: number = 0;
    private _coinSnapshots: { node: Node; x: number; y: number; active: boolean }[] = [];
    private _hitTargetThisTurn: boolean = false;
    private _foulCount: number = 0;
    private _wasLastStep: boolean = false;
    /** 本次拖拽实际使用的硬币（可能不是教程指定的那枚）。 */
    private _draggedCoin: Node | null = null;
    private _activePowerTier: 'soft' | 'medium' | 'strong' | null = null;
    private _skipBound: boolean = false;
    private _tipsBound: boolean = false;
    private _indicatorTarget:
        | { kind: 'coin'; coin: Node }
        | { kind: 'point'; x: number; y: number; radius: number }
        | null = null;

    private static readonly _POWER_HINT_KEYS: Record<'soft' | 'medium' | 'strong', string> = {
        soft: 'tutorial_power_soft',
        medium: 'tutorial_power_medium',
        strong: 'tutorial_power_strong',
    };

    // ── 介绍步骤自动推进延迟 ──
    private _introAutoDelay: number = 4;

    // ── 手势提示 ──
    private static readonly _tagGesture = 100;
    /** Tween tag for the stationary tap-to-rewind press animation. */
    private static readonly _tagRewindTap = 101;
    /** Board-unit gap between the failure card and the tap hand. */
    private static readonly _rewindHandGap = 10;
    /** The shared Click hand is currently in stationary tap-to-rewind mode. */
    private _rewindTapShowing = false;

    // ── 闲置提示（从 GameLogic 移入）──
    public idleShowDelay: number = 5;
    private _idleTimer: number = 0;
    private _isClickNodeShowing: boolean = false;
    public isDragging: boolean = false;
    /** 游戏已结束（失败/胜利弹窗显示中），抑制闲置提示 */
    public get gameOver(): boolean {
        return this._gameOver;
    }
    /** Ending the round also hides a hint already on screen (it used to linger over the result panel). */
    public set gameOver(value: boolean) {
        this._gameOver = value;
        if (value) this._hideClickNode();
    }
    private _gameOver = false;

    // ── board -> UI mapping ──
    // The hand and target arrows live on the UI canvas but point at coins on the
    // world canvas. Copying coin.position across only lined up when the world camera
    // showed exactly 1280x720 at rest; any other zoom or aspect put the hand off target.

    /** coinGroup-local point -> local point in `uiNode`'s parent space. */
    private _boardToUI(local: Vec3, uiNode: Node): Vec3 {
        const cam = this.gameLogic?.mainCamera;
        const group = this.gameLogic?.coinGroup;
        const parent = uiNode.parent;
        const uiCam = this._uiCamera(uiNode);
        if (!cam || !group?.isValid || !parent || !uiCam) return new Vec3(local.x, local.y, 0);
        const world = new Vec3();
        Vec3.transformMat4(world, local, group.worldMatrix);
        const screenPt = cam.worldToScreen(world, new Vec3());
        const uiWorld = uiCam.screenToWorld(screenPt, new Vec3());
        const out = parent.getComponent(UITransform)?.convertToNodeSpaceAR(uiWorld) ?? uiWorld;
        out.z = 0;
        return out;
    }

    /** UI units per board unit (board radius -> arrow radius). */
    private _boardScaleToUI(uiNode: Node): number {
        const cam = this.gameLogic?.mainCamera;
        const uiCam = this._uiCamera(uiNode);
        if (!cam || !uiCam || cam.orthoHeight <= 0) return 1;
        return uiCam.orthoHeight / cam.orthoHeight;
    }

    private _uiCamera(node: Node): Camera | null {
        for (let p: Node | null = node.parent; p; p = p.parent) {
            const canvas = p.getComponent(Canvas);
            if (canvas) return canvas.cameraComponent;
        }
        return null;
    }

    /** Ensure UI overlay indicators match their UICanvas render layer so UICamera draws them accurately. */
    private _syncNodeLayerToParent(node: Node | null | undefined): void {
        if (!node || !node.isValid) return;
        const targetLayer = node.parent?.layer;
        if (!targetLayer || targetLayer <= 1) return;
        const apply = (n: Node) => {
            n.layer = targetLayer;
            for (const ch of n.children ?? []) {
                if (ch && ch.isValid) apply(ch);
            }
        };
        apply(node);
    }

    /** Keep the tutorial hand rendered above the tutorial banner so upward drags stay visible. */
    private _ensureClickAboveTips(clickNode: Node): void {
        const parent = clickNode.parent;
        const tipsNode = this.uiTips?.node;
        if (!parent || !tipsNode || tipsNode.parent !== parent) return;
        const siblings = parent.children;
        const tipsIdx = siblings.indexOf(tipsNode);
        const clickIdx = siblings.indexOf(clickNode);
        if (tipsIdx >= 0 && clickIdx >= 0 && clickIdx < tipsIdx && typeof clickNode.setSiblingIndex === 'function') {
            clickNode.setSiblingIndex(tipsIdx);
        }
    }

    /** Resolve target coin radius in coinGroup-local space for different coin sizes. */
    private _resolveTargetRadius(coin: Node): number {
        const group = this.gameLogic?.coinGroup;
        const baseScaleX = (group && Math.abs(group.worldScale?.x ?? 1) > 1e-4)
            ? Math.abs(group.worldScale.x)
            : 1;
        const coinScaleX = Math.abs(coin.worldScale?.x ?? 1) / baseScaleX;
        const cc = coin.getComponent(CircleCollider2D);
        if (cc && cc.enabled && cc.radius > 0) {
            return cc.radius * coinScaleX;
        }
        const ut = coin.getComponent(UITransform);
        if (ut && ut.width > 0 && ut.height > 0) {
            return Math.min(ut.width, ut.height) * 0.5 * coinScaleX;
        }
        return (this.gameLogic?.coinRadius ?? 32) * coinScaleX;
    }

    /** Continuously keep TargetIndicator aligned with world camera zoom / aspect changes. */
    private _syncTargetIndicatorTransform(isInitialOpen: boolean): void {
        const indicator = this.uiManager?.targetIndicator;
        const target = this._indicatorTarget;
        if (!indicator || !indicator.node?.isValid || !target) return;

        this._syncNodeLayerToParent(indicator.node);
        let boardPos: Vec3;
        let boardRadius: number;
        if (target.kind === 'coin') {
            if (!target.coin || !target.coin.isValid || !target.coin.active) return;
            boardPos = target.coin.position;
            boardRadius = this._resolveTargetRadius(target.coin);
        } else {
            boardPos = new Vec3(target.x, target.y, 0);
            boardRadius = target.radius;
        }

        const uiPos = this._boardToUI(boardPos, indicator.node);
        const uiRadius = boardRadius * this._boardScaleToUI(indicator.node);
        indicator.node.setPosition(uiPos);
        if (isInitialOpen || typeof indicator.setRadius !== 'function') {
            indicator.open(uiRadius);
        } else if (indicator.node.active) {
            indicator.setRadius(uiRadius);
        }
    }

    // ── 教程生命周期 ──

    /**
     * 只取真正的硬币节点：coinGroup 下带 RigidBody2D 的子节点。
     * 这样会过滤掉光环、拖拽线等纯装饰节点。
     */
    private _getRealCoins(): Node[] {
        const all = this.gameLogic?.coinGroup?.children ?? [];
        return all.filter((node) => !!node && node.isValid && !!node.getComponent(RigidBody2D));
    }

    /** 统一教程入口：按顺序执行介绍/拖拽步骤，可混排 */
    public startTutorial(steps: TutorialStep[]): void {
        this._active = true;
        this._currentStepIndex = 0;
        this._activePowerTier = null;

        // 解析拖拽步骤索引为 Node 引用（硬币销毁后索引会变，必须用引用）
        const coins = this._getRealCoins();
        const lastIndex = Math.max(0, coins.length - 1);
        const resolved: ResolvedStep[] = [];
        for (const s of steps) {
            if (s.type === 'intro') {
                resolved.push({ type: 'intro', hintKey: s.hintKey, x: s.x, y: s.y, radius: s.radius });
                continue;
            }
            // 关卡硬币数量与配置不一致时，夹紧索引而不是让教程卡死
            const source = coins[Math.min(Math.max(0, s.sourceCoinIndex), lastIndex)];
            const target = coins[Math.min(Math.max(0, s.targetCoinIndex), lastIndex)];
            if (!source || !target || source === target) continue;
            resolved.push({
                type: 'drag',
                hintKey: s.hintKey,
                sourceCoin: source,
                targetCoin: target,
                isFinal: s.isFinal ?? false,
                powerFeedback: s.powerFeedback ?? false,
            });
        }
        this._steps = resolved;

        if (this._steps.length === 0) {
            this.skipTutorial();
            return;
        }

        this._bindSkipButton();
        this._bindTipsEvents();
        this._showSkipButton();
        this._snapshotPositions();
        this._beginCurrentStep();
        this.onLayoutChanged?.();
    }

    /** 跳过教程 */
    public skipTutorial(): void {
        const wasActive = this._active;
        this._active = false;
        this.isDragging = false;
        this._activePowerTier = null;
        this.unscheduleAllCallbacks();
        this._hideGestureHint();
        this._hideTargetIndicator();
        this._hideHint();
        this._hideSkipButton();
        this._clearCoinHighlight();
        if (wasActive) this.onLayoutChanged?.();
    }

    protected onDestroy(): void {
        this.unscheduleAllCallbacks();
        if (this._tipsBound && this.uiTips?.node?.isValid) {
            this.uiTips.node.off(Node.EventType.TOUCH_END, this.onIntroClick, this);
        }
        if (this.uiTips) {
            this.uiTips.onLayoutChanged = null;
        }
        this._tipsBound = false;
        if (this._skipBound && this.btnSkip?.node?.isValid) {
            this.btnSkip.node.off(Button.EventType.CLICK, this.skipTutorial, this);
        }
        this._skipBound = false;
    }

    /** Tutorial chrome (hint banner, Skip button) appeared/disappeared; GameScene refits the camera. */
    public onLayoutChanged: (() => void) | null = null;

    /** Tutorial-only UI the board must stay clear of while the tutorial runs. */
    public get layoutNodes(): { top: Node | null; bottom: Node | null } {
        return {
            top: this._active ? this.uiTips?.node ?? null : null,
            bottom: this._active ? this.btnSkip?.node ?? null : null,
        };
    }

    /** 教程是否激活 */
    public isActive(): boolean {
        return this._active;
    }

    /** 当前步骤是否为最后一步 */
    public isFinalStep(): boolean {
        const step = this._steps[this._currentStepIndex];
        return step && step.type === 'drag' ? step.isFinal : false;
    }

    /** 上一次成功命中时是否为最后一步（在 onTurnSettled 中推进索引前记录） */
    public wasLastStep(): boolean {
        return this._wasLastStep;
    }

    /** 点击屏幕推进介绍步骤 */
    public onIntroClick(): void {
        if (!this._active) return;
        const step = this._steps[this._currentStepIndex];
        if (!step || step.type !== 'intro') return;
        this.unscheduleAllCallbacks();
        this._advanceStep();
    }

    // ── 玩家操作钩子 ──

    /**
     * 玩家开始拖动硬币时调用。
     * 返回 false 表示不允许拖动这枚硬币（CoinController 不响应操作）。
     */
    public onCoinDragStart(coin: Node): boolean {
        if (!this._active) return true;

        const step = this._steps[this._currentStepIndex];

        // 介紹步驟尚未指定可操作的硬幣
        if (!step || step.type !== 'drag') {
            console.log('[Tutorial] drag blocked during intro step');
            return false;
        }

        // 拖拽步驟：允許玩家自由拖拽任一可操作硬幣（保留教學提示與箭頭，不鎖死順序）。
        this._draggedCoin = coin;
        this._activePowerTier = null;
        this._hideGestureHint();
        this._hitTargetThisTurn = false;
        this._snapshotPositions();
        return true;
    }

    /** 硬币发射前调用，记录快照 */
    public onCoinLaunched(coin: Node): void {
        // 快照已在 onCoinDragStart 中记录
    }

    /** 隐藏目标指示箭头（CoinController 拖拽开始时调用，避免干扰瞄准）。 */
    public hideTargetGuide(): void {
        this._hideTargetIndicator();
    }

    /** Live-update the Force tutorial banner as drag length crosses Cyan / Yellow / Orange bands. */
    public onDragPowerChanged(dragDistance: number, velocityFactor: number): void {
        if (!this._active || !this.isDragging) return;
        const step = this._steps[this._currentStepIndex];
        if (!step || step.type !== 'drag' || !step.powerFeedback) return;

        if (!Number.isFinite(dragDistance) || dragDistance < 5) {
            if (this._activePowerTier !== null) {
                this._activePowerTier = null;
                this._showHint(step.hintKey);
            }
            return;
        }

        const tier = GameLogic.computeLaunchPowerProfile(dragDistance, velocityFactor).tier;
        if (tier === this._activePowerTier) return;
        this._activePowerTier = tier;
        this._showHint(TutorialManager._POWER_HINT_KEYS[tier]);
    }

    /** Restore the step prompt if a drag finishes below the launch threshold. */
    public onDragCancelled(): void {
        this._activePowerTier = null;
        if (!this._active) return;
        const step = this._steps[this._currentStepIndex];
        if (!step || step.type !== 'drag' || !step.powerFeedback) return;
        this._showHint(step.hintKey);
    }

    /** 硬币碰撞时调用：新手教程放宽规则，击中任意硬币均算有效命中。 */
    public onCoinHit(hitCoin: Node): void {
        if (!this._active) return;
        const step = this._steps[this._currentStepIndex];
        if (!step || step.type !== 'drag') return;

        this._hitTargetThisTurn = true;
        console.log('[Tutorial] coin hit:', hitCoin.name);
    }

    /**
     * 回合结束时调用，验证结果。
     * 返回 true 表示继续执行正常结算（硬币被打飞消失），false 表示教程已处理（重置位置）。
     */
    public onTurnSettled(): boolean {
        if (!this._active) return true;
        this._activePowerTier = null;
        const step = this._steps[this._currentStepIndex];
        if (!step || step.type !== 'drag') return true;

        const hitCount = this.gameLogic?.coinHitCount ?? 0;
        const fallCount = this.gameLogic?.coinFallCount ?? 0;
        const coinsBeforeClear = this.gameLogic?.countCoins() ?? 0;

        // 放宽规则：新手教程可以打场上任意「1 枚」硬币（不强制固定顺序），
        // 但撞到 2 枚及以上或掉出桌面仍按核心规则判犯规。
        const cleanSingleHit = hitCount === 1;

        if (cleanSingleHit && fallCount === 0) {
            // ✅ 撞到了任意硬币 → 继续正常结算（出手硬币被打飞消失）
            this._foulCount = 0;
            // 若本发清完只剩最后 1 枚，或已到教程最后一步，即结束教程并判胜
            this._wasLastStep = step.isFinal || coinsBeforeClear <= 2;
            if (this._wasLastStep) {
                this._showHint('tutorial_complete');
            } else {
                this._currentStepIndex++;
                // 延迟到打飞动画结束后按场上剩余硬币动态更新提示
                this.scheduleOnce(() => {
                    if (this._active) {
                        this._beginCurrentStep();
                    }
                }, 1.0);
            }
            return true;
        } else {
            // ❌ 失败 → 判断失败原因，提示用户，重置位置
            this._restorePositions();
            this._foulCount++;

            // 关键：出手时 GameLogic 已把所有硬币锁住（_setCoinsInteraction(false)）。
            // 教程接管了本回合的结算，必须自己把操作权还回去，否则玩家再也拖不动任何硬币。
            this.gameLogic?.waitingPlayerOperation();

            if (fallCount > 0) {
                this._showHint('tutorial_foul_fall');
            } else if (hitCount >= 2) {
                this._showHint('tutorial_foul_multi_hit');
            } else {
                // 没撞到任何硬币（空挥）
                this._showHint('tutorial_miss');
            }

            // 失败后立刻把箭头指回目标，别让玩家在 2 秒空窗里看不到该打哪儿
            if (step.targetCoin?.isValid) {
                this._showTargetIndicator(step.targetCoin);
            }

            // 2秒后重新显示原始提示和手势
            this.scheduleOnce(() => {
                if (this._active) {
                    this._beginCurrentStep();
                }
            }, 2.0);
            return false;
        }
    }

    // ── 步骤管理 ──

    /** 推进到下一步 */
    private _advanceStep(): void {
        this._currentStepIndex++;
        if (this._currentStepIndex >= this._steps.length) {
            this.skipTutorial();
        } else {
            this._beginCurrentStep();
        }
    }

    /** 开始当前步骤：根据类型展示介绍或拖拽 */
    private _beginCurrentStep(): void {
        const step = this._steps[this._currentStepIndex];
        if (!step) return;

        if (step.type === 'intro') {
            this._beginIntroStep(step);
        } else {
            this._beginDragStep(step);
        }
    }

    /** 开始介绍步骤：显示指示器 + 文字，自动/点击推进 */
    private _beginIntroStep(step: IntroStep): void {
        // 显示目标指示器（radius <= 0 表示纯文字目标说明，不显示指示器）
        const indicator = this.uiManager?.targetIndicator;
        if (indicator) {
            if (step.radius > 0) {
                this._indicatorTarget = { kind: 'point', x: step.x, y: step.y, radius: step.radius };
                this._syncTargetIndicatorTransform(true);
            } else {
                this._indicatorTarget = null;
                indicator.close();
            }
        }

        // 显示提示文字
        this._showHint(step.hintKey);

        // 自动推进到下一步
        this.scheduleOnce(() => {
            if (this._active) {
                this._advanceStep();
            }
        }, this._introAutoDelay);
    }

    /** 开始拖拽步骤：高亮建议硬币 + 显示手势提示 + 目标指示器（若玩家自由选了其他路线则自动适配场上剩余硬币） */
    private _beginDragStep(step: ResolvedDragStep): void {
        this._activePowerTier = null;
        const liveCoins = (this.gameLogic?.coinGroup?.children ?? []).filter(
            (c) => c.isValid && c.active && !!c.getComponent(CoinController),
        );
        if (liveCoins.length < 2) {
            this.skipTutorial();
            return;
        }

        // 优先用当前被锁定的接力币作为起手提示；否则沿用步骤预设；再否则取场上第一枚
        const locked = liveCoins.find((c) => c.getComponent(CoinController)?.allowedOperation);
        const sourceCoin = (locked && locked.isValid)
            ? locked
            : (step.sourceCoin?.isValid && step.sourceCoin.active ? step.sourceCoin : liveCoins[0]);

        // 优先用步骤预设目标（若仍存活且不是起手币）；否则取离起手币最近的另一枚
        let targetCoin: Node | null = (step.targetCoin?.isValid && step.targetCoin.active && step.targetCoin !== sourceCoin)
            ? step.targetCoin
            : null;
        if (!targetCoin) {
            let bestDist = Number.POSITIVE_INFINITY;
            for (const c of liveCoins) {
                if (c === sourceCoin) continue;
                const d = Math.hypot(c.position.x - sourceCoin.position.x, c.position.y - sourceCoin.position.y);
                if (d < bestDist) { bestDist = d; targetCoin = c; }
            }
        }
        if (!targetCoin) {
            this.skipTutorial();
            return;
        }

        // 高亮建议源硬币
        this._clearCoinHighlight();
        this._highlightCoin(sourceCoin);

        // 显示手势提示
        this._showGestureHint(sourceCoin, targetCoin);

        // 显示目标指示器
        this._showTargetIndicator(targetCoin);

        // 显示提示文字
        this._showHint(step.hintKey);
    }

    // ── 手势提示 ──

    /** 显示手指手势提示：从源硬币指向目标反方向，循环动画 */
    private _showGestureHint(sourceCoin: Node, targetCoin: Node): void {
        const clickNode = this.uiManager?.clickNode;
        if (!clickNode || !clickNode.isValid) return;

        // 计算拖拽方向（远离目标硬币）
        const dir = new Vec3();
        Vec3.subtract(dir, sourceCoin.position, targetCoin.position);
        dir.normalize();

        const boardStart = new Vec3(sourceCoin.position.x, sourceCoin.position.y, 0);
        const boardEnd = new Vec3(boardStart.x + dir.x * 80, boardStart.y + dir.y * 80, 0);
        const startPos = this._boardToUI(boardStart, clickNode);
        const endPos = this._boardToUI(boardEnd, clickNode);

        clickNode.setPosition(startPos);
        this._ensureClickAboveTips(clickNode);
        clickNode.active = true;

        Tween.stopAllByTag(TutorialManager._tagGesture);
        tween(clickNode)
            .tag(TutorialManager._tagGesture)
            .call(() => {
                clickNode.setPosition(startPos);
            })
            .to(0.5, { position: endPos }, { easing: 'linear' })
            .delay(0.5)
            .union()
            .repeatForever()
            .start();
    }

    /** 隐藏手势提示 */
    private _hideGestureHint(): void {
        const clickNode = this.uiManager?.clickNode;
        if (clickNode && clickNode.isValid) {
            Tween.stopAllByTag(TutorialManager._tagGesture);
            clickNode.active = false;
        }
    }

    // ── 目标指示器 ──

    /** 显示目标指示器，对准目标 */
    private _showTargetIndicator(targetCoin: Node): void {
        const indicator = this.uiManager?.targetIndicator;
        if (!indicator) {
            console.warn('[Tutorial] targetIndicator 未绑定，无法显示箭头');
            return;
        }
        this._indicatorTarget = { kind: 'coin', coin: targetCoin };
        this._syncTargetIndicatorTransform(true);
        console.log('[Tutorial] indicator ->', targetCoin.name, '@', targetCoin.position.x, targetCoin.position.y);
    }

    /** 隐藏目标指示器 */
    private _hideTargetIndicator(): void {
        this._indicatorTarget = null;
        this.uiManager?.targetIndicator?.close();
    }

    // ── 硬币高亮 ──

    /** 高亮指定硬币（脉冲绿色） */
    private _highlightCoin(coin: Node): void {
        const ctrl = coin.getComponent(CoinController);
        if (ctrl) {
            ctrl.showIndicator(true);
        }
    }

    /** 清除所有硬币高亮 */
    private _clearCoinHighlight(): void {
        const coins = this._getRealCoins();
        for (const coin of coins) {
            const ctrl = coin.getComponent(CoinController);
            if (ctrl) {
                ctrl.showIndicator(false);
            }
        }
    }

    // ── 位置快照与重置 ──

    /** 记录所有硬币位置快照 */
    private _snapshotPositions(): void {
        this._coinSnapshots = [];
        // 只记录真正的硬币：coinGroup 下还有 RunAura / DragArrow / WorldStats 等装饰节点，
        // 把它们一起快照并在失败时还原，会让光效/拖拽箭头被拖回旧位置。
        for (const coin of this._getRealCoins()) {
            this._coinSnapshots.push({
                node: coin,
                x: coin.position.x,
                y: coin.position.y,
                active: coin.active,
            });
        }
    }

    /** 恢复硬币位置到快照 */
    private _restorePositions(): void {
        for (const snap of this._coinSnapshots) {
            if (snap.node && snap.node.isValid) {
                // 掉落时被隐藏的硬币在重试时恢复显示
                snap.node.active = snap.active;
                snap.node.setPosition(snap.x, snap.y, 0);
                // 清除速度
                const rb = snap.node.getComponent(RigidBody2D);
                if (rb) {
                    rb.linearVelocity = new Vec2(0, 0);
                    rb.angularVelocity = 0;
                }
            }
        }
        // 重置游戏状态
        this.gameLogic?.waitingPlayerOperation();
    }

    // ── UI 管理 ──

    /** 绑定跳过按钮点击事件 */
    private _bindSkipButton(): void {
        if (this.btnSkip && !this._skipBound) {
            this._skipBound = true;
            this.btnSkip.node.on(Button.EventType.CLICK, this.skipTutorial, this);
        }
    }

    private _bindTipsEvents(): void {
        if (!this.uiTips) return;
        this.uiTips.onLayoutChanged = () => this.onLayoutChanged?.();
        if (!this._tipsBound && this.uiTips.node?.isValid) {
            this._tipsBound = true;
            this.uiTips.node.on(Node.EventType.TOUCH_END, this.onIntroClick, this);
        }
    }

    /** 显示提示文字（传入 i18n key） */
    private _showHint(key: string): void {
        const text = I18n.t(key);
        this.uiTips?.open(text);
    }

    /** 隐藏提示文字 */
    private _hideHint(): void {
        this.uiTips?.close();
    }

    /** 显示跳过按钮 */
    private _showSkipButton(): void {
        if (!this.btnSkip) return;
        // The label text was baked into game.scene as 「跳过教程」, so it stayed
        // Chinese in every language. Set it from i18n each time the button is
        // shown, which also picks up a runtime language switch.
        const label = this.btnSkip.node.getComponentInChildren(Label);
        if (label) label.string = I18n.t('tutorial_skip');
        SketchDraw.sketchifyNode(this.btnSkip.node, SKETCH_BLUE, 902, { tilt: 1.8, paperBase: false, scribbleDensity: 8 });
        this.btnSkip.node.active = true;
        // Skip sits on the bottom wall, right where the Streak/Best strip is drawn.
        this._setBoardStatsVisible(false);
    }

    /** 隐藏跳过按钮 */
    private _hideSkipButton(): void {
        if (this.btnSkip) {
            this.btnSkip.node.active = false;
        }
        this._setBoardStatsVisible(true);
    }

    private _setBoardStatsVisible(visible: boolean): void {
        const stats = this.gameLogic?.coinGroup?.getChildByName('WorldStats');
        if (stats?.isValid) stats.active = visible;
    }

    // ── 闲置提示（从 GameLogic 移入）──

    /** 重置空闲计时器（玩家有任何操作时调用） */
    public resetIdleTimer(): void {
        this._idleTimer = 0;
        this._hideClickNode();
    }

    /** 获取手势提示方向（闲置时自动查找最近目标） */
    private _getGestureHint(): { source: Node; direction: Vec3 } | null {
        const coins = this._getRealCoins();
        if (coins.length < 2) return null;

        // 優先以目前唯一可操作的硬幣（被撞中的下一枚）作為提示來源
        const source = coins.find((coin) => {
            const ctrl = coin.getComponent(CoinController);
            return ctrl?.allowedOperation === true;
        }) ?? coins[0];
        if (!source || !source.isValid) return null;

        let closestTarget: Node | null = null;
        let minDist = Infinity;
        for (const coin of coins) {
            if (!coin || !coin.isValid || coin === source) continue;
            const dist = Vec3.distance(source.position, coin.position);
            if (dist < minDist) {
                minDist = dist;
                closestTarget = coin;
            }
        }
        if (!closestTarget) return null;

        const dir = new Vec3();
        Vec3.subtract(dir, source.position, closestTarget.position);
        dir.normalize();
        return { source, direction: dir };
    }

    /** 显示闲置手势提示 */
    private _showClickNode(): void {
        const clickNode = this.uiManager?.clickNode;
        if (!clickNode || !clickNode.isValid) return;

        const hint = this._getGestureHint();
        if (!hint) {
            clickNode.active = false;
            return;
        }

        const { source, direction } = hint;
        const boardStart = new Vec3(source.position.x, source.position.y, 0);
        const boardEnd = new Vec3(boardStart.x + direction.x * 80, boardStart.y + direction.y * 80, 0);
        const startPos = this._boardToUI(boardStart, clickNode);
        const endPos = this._boardToUI(boardEnd, clickNode);

        clickNode.setPosition(startPos);
        this._ensureClickAboveTips(clickNode);
        clickNode.active = true;
        this._isClickNodeShowing = true;

        Tween.stopAllByTag(TutorialManager._tagGesture);
        tween(clickNode)
            .tag(TutorialManager._tagGesture)
            .call(() => {
                clickNode.setPosition(startPos);
            })
            .to(0.5, { position: endPos }, { easing: 'linear' })
            .delay(0.5)
            .union()
            .repeatForever()
            .start();
    }

    /** 隐藏闲置手势提示 */
    private _hideClickNode(): void {
        if (this._rewindTapShowing) this.hideRewindTapHint();
        const clickNode = this.uiManager?.clickNode;
        if (clickNode && clickNode.isValid) {
            Tween.stopAllByTag(TutorialManager._tagGesture);
            clickNode.active = false;
        }
        this._isClickNodeShowing = false;
        this._hideTargetIndicator();
    }

    // ── Tap-to-rewind hand (Stage failure) ──
    // Rewind is armed by GameLogic._armTapRestart and fires on a single TOUCH_END / MOUSE_UP
    // anywhere on screen, so the hint is a stationary press-and-release, never a drag path.

    /** Show the shared Click hand as a stationary tap beside / below the failure card. */
    private _showRewindTapHint(): void {
        const clickNode = this.uiManager?.clickNode;
        if (!clickNode || !clickNode.isValid) return;
        if (!this._placeRewindTapHint(clickNode)) return;

        Tween.stopAllByTag(TutorialManager._tagGesture);
        this._ensureClickAboveTips(clickNode);
        clickNode.active = true;
        this._rewindTapShowing = true;

        // Freeze the drag clip (it slides the sprite sideways) on its first, un-pressed frame.
        const state = this._clickClipState(clickNode);
        this._sampleClickClip(state, 0);
        state?.pause?.();

        const hand = clickNode.children[0] ?? clickNode;
        Tween.stopAllByTag(TutorialManager._tagRewindTap);
        hand.setScale(1, 1, 1);
        tween(hand)
            .tag(TutorialManager._tagRewindTap)
            .delay(0.35)
            .call(() => this._sampleClickClip(state, 0.1))
            .to(0.12, { scale: new Vec3(0.86, 0.86, 1) }, { easing: 'quadOut' })
            .delay(0.08)
            .call(() => this._sampleClickClip(state, 0))
            .to(0.18, { scale: new Vec3(1, 1, 1) }, { easing: 'quadOut' })
            .delay(0.35)
            .union()
            .repeatForever()
            .start();
    }

    /** Stop and hide the tap-to-rewind hand immediately and restore the drag clip for tutorial hints. */
    public hideRewindTapHint(): void {
        if (!this._rewindTapShowing) return;
        this._rewindTapShowing = false;
        Tween.stopAllByTag(TutorialManager._tagRewindTap);
        const clickNode = this.uiManager?.clickNode;
        if (!clickNode || !clickNode.isValid) return;
        clickNode.active = false;
        const hand = clickNode.children[0] ?? clickNode;
        hand.setScale(1, 1, 1);
        const anim = clickNode.getComponent(Animation);
        const clipName = anim?.defaultClip?.name;
        if (anim && clipName) anim.play(clipName);
    }

    /**
     * Anchor the hand next to the failure card in board space, then map to the UI canvas.
     * Prefers below the card, then right, left and above, so the hand never covers card text.
     */
    private _placeRewindTapHint(clickNode: Node): boolean {
        const rect = this.gameLogic?.getRewindCardRect?.();
        if (!rect) return false;
        const k = Math.max(1e-4, this._boardScaleToUI(clickNode));
        const fp = this._handFootprint(clickNode);
        // Hand extents relative to the fingertip (node origin), in board units.
        const L = fp.left / k;
        const R = fp.right / k;
        const T = fp.top / k;
        const B = fp.bottom / k;
        const gap = TutorialManager._rewindHandGap;
        const hw = rect.halfW;
        const hh = rect.halfH;
        const cardL = rect.x - rect.width / 2;
        const cardR = rect.x + rect.width / 2;
        const cardT = rect.y + rect.height / 2;
        const cardB = rect.y - rect.height / 2;
        const clampX = (x: number) => Math.max(-hw - L, Math.min(hw - R, x));
        const clampY = (y: number) => Math.max(-hh - B, Math.min(hh - T, y));
        const fitsX = (x: number) => x + L >= -hw && x + R <= hw;
        const fitsY = (y: number) => y + B >= -hh && y + T <= hh;

        const candidates: { x: number; y: number }[] = [
            { x: clampX(rect.x), y: cardB - gap - T },
            { x: cardR + gap - L, y: clampY(rect.y) },
            { x: cardL - gap - R, y: clampY(rect.y) },
            { x: clampX(rect.x), y: cardT + gap - B },
        ];
        const pick = candidates.find((c) => fitsX(c.x) && fitsY(c.y)) ?? candidates[0];
        clickNode.setPosition(this._boardToUI(new Vec3(pick.x, pick.y, 0), clickNode));
        return true;
    }

    /** Hand sprite extents around the Click node origin (fingertip), in UI units. */
    private _handFootprint(clickNode: Node): { left: number; right: number; top: number; bottom: number } {
        const hand = clickNode.children[0];
        const ut = hand?.getComponent(UITransform);
        if (!hand || !ut || !(ut.width > 0) || !(ut.height > 0)) {
            return { left: -30, right: 96, top: 22, bottom: -136 };
        }
        // Base pose = first key of the click clip; ignore any sideways drag offset in flight.
        const baseX = 33.46;
        const baseY = hand.position.y;
        const ax = ut.anchorX ?? 0.5;
        const ay = ut.anchorY ?? 0.5;
        return {
            left: baseX - ut.width * ax,
            right: baseX + ut.width * (1 - ax),
            top: baseY + ut.height * (1 - ay),
            bottom: baseY - ut.height * ay,
        };
    }

    private _clickClipState(clickNode: Node): any {
        const anim = clickNode.getComponent(Animation);
        const clipName = anim?.defaultClip?.name;
        if (!anim || !clipName || typeof anim.getState !== 'function') return null;
        return anim.getState(clipName) ?? null;
    }

    /** Sample the existing click clip: t=0 is the open hand, t≈0.1 the pressed frame (same sprite pose). */
    private _sampleClickClip(state: any, time: number): void {
        if (!state || typeof state.setTime !== 'function') return;
        state.setTime(time);
        if (typeof state.sample === 'function') state.sample();
    }

    // ── 帧更新 ──

    update(deltaTime: number) {
        if (this._active) {
            if (this._indicatorTarget && this.uiManager?.targetIndicator?.node?.active) {
                this._syncTargetIndicatorTransform(false);
            }
            return;
        }
        if (this.gameOver) return;
        const awaitingRewind = this.gameLogic?.isAwaitingTapRewind === true;
        if (this._rewindTapShowing) {
            const clickNode = this.uiManager?.clickNode;
            if (!awaitingRewind || !clickNode?.isValid || !this._placeRewindTapHint(clickNode)) {
                this.hideRewindTapHint();
            }
            return;
        }
        if (this.isDragging || this._isClickNodeShowing) return;

        // 只在等待操作阶段显示闲置提示
        this._idleTimer += deltaTime;
        if (this._idleTimer >= this.idleShowDelay) {
            // A failed shot waits for a single tap, so show a tap (not the drag gesture).
            if (awaitingRewind) this._showRewindTapHint();
            else this._showClickNode();
        }
    }
}
