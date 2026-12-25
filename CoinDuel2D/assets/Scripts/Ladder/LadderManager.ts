import {
    _decorator,
    Color,
    Component,
    director,
    ERigidBody2DType,
    Game,
    game,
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
import { Haptics } from '../UI/Haptics';
import { DvdBackdrop } from '../UI/DvdBackdrop';
import { TableController, GapInfo } from '../TableController';
import { SoundManager } from '../SoundManager';
import { SketchDraw, SKETCH_BLUE, SKETCH_GREEN, SKETCH_INK, SKETCH_PAPER, SKETCH_RED, SKETCH_YELLOW } from '../UI/SketchDraw';
import { MemeChainLink } from '../Meme/MemeChainLink';
import { LadderContent } from './LadderContent';
import { dealFaces, facesMatch, legalTargets, MatchFace } from './LadderContentSchema';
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
const DEMO_SEEN_KEY = 'coinduel_ladder_demo_seen';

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
    /** 退出确认弹窗打开时暂停计时与 AI。 */
    private _paused = false;
    /** App 切到后台时自动暂停计时与 AI（独立于弹窗暂停）。 */
    private _bgPaused = false;
    private _result: LadderResult | null = null;
    private _hintShown = false;
    private _finishing = false;
    /** Side that made the previous legal shot (used to award Trap bonus if opponent fouls next). */
    private _lastLegalSide: LadderSide | null = null;
    /** Last side to legally score a coin in this match (wins if the final coin cannot match). */
    private _lastScorerSide: LadderSide | null = null;

    private _tierIndex = 0;
    private _tierName = '';
    private _streak = 0;

    private _hudRoot: Node | null = null;
    private _cornerBadge: Node | null = null;
    private _cornerMetaLabel: Label | null = null;
    private _scoreLabel: Label | null = null;
    private _statusLabel: Label | null = null;
    private _tierLabel: Label | null = null;
    private _progressGfx: Graphics | null = null;
    private _progressLbl: Label | null = null;
    private _progressShown: number = 0;
    private _totalTargets: number = 6;
    private _selfMarker: Node | null = null;
    private _selfMarkerBg: Graphics | null = null;
    private _selfMarkerLbl: Label | null = null;
    private _selfBobTime: number = 0;
    private _passBtn: Node | null = null;
    private _passLabel: Label | null = null;
    private _demoBtn: Node | null = null;
    /** 0 = real match; 1..3 = watchable example rounds before play. */
    private _demoStep = 0;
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
        game.on(Game.EVENT_HIDE, this._onAppHide, this);
        game.on(Game.EVENT_SHOW, this._onAppShow, this);
        this._buildHud();
        return true;
    }

    public startGame(): void {
        if (!this._gl || this._result) return;
        // First time in Ladder: show 2 quick watchable example rounds (skippable anytime).
        if (!this._hasSeenDemo()) {
            this._startDemo(1);
            return;
        }
        this._startRealMatch();
    }

    private _startRealMatch(): void {
        if (!this._gl || this._result) return;
        this._demoStep = 0;
        this._turnToken++;
        this.unscheduleAllCallbacks();
        this._clearBoard();
        this._playerScore = 0;
        this._aiScore = 0;
        this._playerMult = 1;
        this._aiMult = 1;
        this._shots = 0;
        this._passesLeft = this._tier?.passes ?? 2;
        this._hintShown = false;
        this._finishing = false;
        MemeChainLink.setVisible(true);
        this._spawnObstacles();
        this._spawnBoard();
        // _state starts as 'ended' (nothing to update before setup); _beginTurn ignores ended matches.
        this._state = 'resolving';
        this._beginTurn('player');
    }

    /** Replay the 2 example rounds (from the "?" HUD button). */
    public watchExampleRounds(): void {
        if (this._state === 'ended' || this._finishing || this._paused || !this._gl || this._demoStep > 0 || MemeChainLink.instance?.isCascading) return;
        this._shooter?.getComponent(CoinController)?.cancelDrag();
        this._startDemo(1);
    }

    /** Skip the example rounds and jump straight into the real match. */
    public skipDemo(): void {
        if (this._demoStep === 0) return;
        this._markDemoSeen();
        UITweens.sfx('clink', 1.15);
        this._startRealMatch();
    }

    public setHudVisible(visible: boolean): void {
        if (this._hudRoot?.isValid) this._hudRoot.active = visible;
        if (this._cornerBadge?.isValid) this._cornerBadge.active = visible;
        if (this._passBtn?.isValid) this._passBtn.active = visible;
        if (this._demoBtn?.isValid) this._demoBtn.active = visible;
    }

    public setPaused(paused: boolean): void {
        this._paused = paused;
    }

    private _onAppHide(): void {
        this._bgPaused = true;
        this._shooter?.getComponent(CoinController)?.cancelDrag();
    }

    private _onAppShow(): void {
        this._bgPaused = false;
    }

    // ── GameLogic ladder runtime ─────────────────────────────────────────

    public canPlayerLaunch(coin: Node): boolean {
        return this._demoStep === 0 && coin === this._shooter && this._state === 'player';
    }

    public onShotLaunched(_coin: Node): void {
        if (this._state !== 'player' && this._state !== 'ai') return;
        this._state = 'resolving';
        this._showLegal(false);
        this._refreshHud();
    }

    /** Chain contacts are not used by the match rule (only the shooter's direct hits count). */
    public onCoinContact(_a: Node, _b: Node): void { /* intentionally empty */ }

    /** True when hitting `hitCoin` legally clears the very last target and wins the match. */
    public isLastCoinFinisher(hitCoin: Node): boolean {
        if (this._liveCoins().length !== 2 || !this._legal.has(hitCoin)) return false;
        const sf = this._shooter ? this._faces.get(this._shooter) : null;
        const hf = this._faces.get(hitCoin);
        return !!sf && !!hf && facesMatch(sf, hf);
    }

    public onShotSettled(): void {
        if (this._state === 'ended' || !this._gl) return;
        if (this._demoStep > 0) {
            this._onDemoShotSettled();
            return;
        }
        const side = this._currentSide;
        const shooter = this._shooter;
        const mult = side === 'player' ? this._playerMult : this._aiMult;
        const fxAt = shooter?.isValid ? shooter.position.clone() : new Vec3();

        const direct = this._gl.ladderHitCoins.filter((c) => this._isLive(c) && c !== shooter && this._faces.has(c));
        const allTouched = this._gl.ladderTouchedCoins.filter((c) => this._isLive(c) && c !== shooter && this._faces.has(c));

        // Edge-hole fall check: prune any coins that fell out of table holes and treat as a foul.
        if (this._gl.coinFallCount > 0) {
            for (let i = this._coins.length - 1; i >= 0; i--) {
                const c = this._coins[i];
                if (!c?.isValid || !c.active) {
                    this._faces.delete(c);
                    this._coins.splice(i, 1);
                }
            }
            this._resetMult(side);
            this._lastLegalSide = null;
            SoundManager.instance?.playSecondaryCollision(0.8);
            this._fxCaption(fxAt, 'HOLE FOUL!', FOUL_RED, 30);
            if (side === 'player') Haptics.foul();

            const live = this._liveCoins();
            if (live.length <= 1) {
                const winner = side === 'player' ? 'ai' : 'player';
                this._refreshHud();
                this._finishing = true;
                this._state = 'resolving';
                this._refreshPassButton();
                this.scheduleOnce(() => this._finish(winner === 'player' ? 'win' : 'lose'), 0.6);
                return;
            }
            if (!this._shooter?.isValid || !this._shooter.active) {
                this._shooter = live[0];
            }
            this._shots++;
            this._refreshHud();
            this._afterTurn(side);
            return;
        }

        if (direct.length === 0) {
            this._resetMult(side);
            this._lastLegalSide = null;
            this._fxCaption(fxAt, LadderContent.t('ladder_miss'), new Color(220, 220, 230, 255), 26);
        } else if (allTouched.length >= 2 || allTouched.some((c) => !this._legal.has(c))) {
            // Core CoinDuel rule: hitting 2+ coins (direct or chain) OR touching a non-matching coin is a foul.
            this._resetMult(side);
            SoundManager.instance?.playSecondaryCollision(0.8);
            this._fxCaption(fxAt, LadderContent.t('ladder_foul'), FOUL_RED, 30);
            if (this._scoreLabel) UITweens.shakeX(this._scoreLabel.node, 8, 0.3);
            if (side === 'player') Haptics.foul();

            // Final-coin mismatch rule: if only the last coin remains and it doesn't match color or meme,
            // the side that landed the previous round's coin wins.
            if (this._liveCoins().length === 2 && direct.length === 1) {
                const sf = shooter ? this._faces.get(shooter) : null;
                const df = this._faces.get(direct[0]);
                if (sf && df && !facesMatch(sf, df)) {
                    const winner = this._lastScorerSide ?? (side === 'player' ? 'ai' : 'player');
                    this._fxCaption(direct[0].position.clone(), 'NO MATCH · LAST HIT WINS', SCORE_GOLD, 30);
                    this._refreshHud();
                    this._finishing = true;
                    this._state = 'resolving';
                    this._refreshPassButton();
                    this.scheduleOnce(() => this._finish(winner === 'player' ? 'win' : 'lose'), 0.65);
                    return;
                }
            }

            // Trap / Snooker bonus: forcing the opponent into a foul after your legal shot rewards +2 (+1 Pass for player).
            if (this._lastLegalSide && this._lastLegalSide !== side) {
                const trapper = this._lastLegalSide;
                let refundedPass = false;
                if (trapper === 'player') {
                    this._playerScore += 2;
                    if (this._tier && this._passesLeft < this._tier.passes) {
                        this._passesLeft++;
                        refundedPass = true;
                        this._refreshPassButton();
                    }
                    Haptics.tap();
                } else {
                    this._aiScore += 2;
                }
                const trapLabel = refundedPass ? 'TRAP! +2 · +1 PASS' : 'TRAP! +2';
                this._fxCaption(new Vec3(fxAt.x, fxAt.y + 42, 0), trapLabel, trapper === 'player' ? SCORE_GOLD : PASS_CYAN, 24);
            }
            this._lastLegalSide = null;
        } else {
            const first = direct[0];
            const banks = this._gl.preHitWallBounces;
            const bankMult = banks >= 2 ? 3 : banks === 1 ? 2 : 1;
            const gained = mult * bankMult;
            if (side === 'player') { this._playerScore += gained; this._playerMult = mult + 1; }
            else { this._aiScore += gained; this._aiMult = mult + 1; }
            const chainCheck = MemeChainLink.instance;
            const willChain = Boolean(chainCheck && first?.isValid && first.active && this._demoStep === 0 && chainCheck.hasChain(first, shooter));
            if (shooter) this._removeCoin(shooter);
            this._shooter = first;
            this._lastLegalSide = side;
            this._lastScorerSide = side;

            let refundedPass = false;
            if (banks >= 1 && side === 'player' && this._tier && this._passesLeft < this._tier.passes) {
                this._passesLeft++;
                refundedPass = true;
                this._refreshPassButton();
            }

            SoundManager.instance?.playCollisionCoin(JuiceKit.comboPitch(mult + (banks > 0 ? 1 : 0)));
            this._fxCaption(fxAt, `+${gained}`, side === 'player' ? SCORE_GOLD : PASS_CYAN, 26 + Math.min(14, mult * 3));
            if (banks >= 1) {
                const bankTag = banks >= 2 ? '2-RAIL BANK! ×3' : '1-RAIL BANK! ×2';
                const tag = refundedPass ? `${bankTag} · +1 PASS` : bankTag;
                this._fxCaption(new Vec3(first.position.x, first.position.y + 46, 0), tag, SCORE_GOLD, 25);
            }
            UITweens.burst(this._gl.coinGroup, mult >= 3 || banks >= 1 ? 'burst' : 'spark', first.position.clone(), 0.8 + Math.min(0.6, mult * 0.1));
            if (this._scoreLabel) UITweens.punch(this._scoreLabel.node, 1.1 + Math.min(0.15, mult * 0.03));
            if (side === 'player') Haptics.combo(mult + (banks > 0 ? 1 : 0));

            // Resolve Meme Chain-Link ("消消乐"连线消除) before checking victory / next turn.
            const finishLegalHit = () => {
                if (this._state === 'ended' || this._finishing || !this._gl?.isValid) return;
                const live = this._liveCoins();
                // 0 or 1 coin left → that side wins outright!
                if (live.length <= 1) {
                    const winPos = live[0]?.isValid ? live[0].position.clone() : fxAt.clone();
                    this._fxCaption(winPos, LadderContent.t('ladder_last_coin'), SCORE_GOLD, 40);
                    this._gl.hitEffectManager?.shakeCamera(0.4, new Vec2(0, 1), 24);
                    this._refreshHud();
                    this._finishing = true;
                    this._state = 'resolving';
                    this._refreshPassButton();
                    this.scheduleOnce(() => this._finish(side === 'player' ? 'win' : 'lose'), 0.6);
                    return;
                }

                // If the struck anchor coin also popped in the chain, pick a surviving coin as next shooter.
                if (!this._shooter?.isValid || !this._shooter.active) {
                    this._shooter = live[0];
                }
                const nextShooter = this._shooter;
                const remaining = live.filter((c) => c !== nextShooter);

                // Final-coin checkmate: if only 1 target coin remains and it shares neither color nor meme
                // with the new shooter, the last round's hitter (this side) wins immediately.
                if (remaining.length === 1 && nextShooter) {
                    const ff = this._faces.get(nextShooter);
                    const rf = this._faces.get(remaining[0]);
                    if (ff && rf && !facesMatch(ff, rf)) {
                        this._fxCaption(remaining[0].position.clone(), 'NO MATCH · LAST HIT WINS', SCORE_GOLD, 32);
                        this._gl.hitEffectManager?.shakeCamera(0.35, new Vec2(0, 1), 20);
                        this._refreshHud();
                        this._finishing = true;
                        this._state = 'resolving';
                        this._refreshPassButton();
                        this.scheduleOnce(() => this._finish(side === 'player' ? 'win' : 'lose'), 0.75);
                        return;
                    }
                }

                this._shots++;
                this._refreshHud();
                this._afterTurn(side);
            };

            const chain = MemeChainLink.instance;
            if (willChain && chain && first?.isValid && first.active) {
                this._state = 'resolving';
                chain.resolveFromAnchor(first, {
                    onCoinEliminated: (popped, stepIndex) => {
                        const bonus = stepIndex;
                        if (side === 'player') this._playerScore += bonus;
                        else this._aiScore += bonus;
                        this._faces.delete(popped);
                        const idx = this._coins.indexOf(popped);
                        if (idx >= 0) this._coins.splice(idx, 1);
                        this._refreshHud();
                    },
                    onComplete: () => finishLegalHit(),
                });
                return;
            }
            finishLegalHit();
            return;
        }

        this._shots++;
        this._refreshHud();
        this._afterTurn(side);
    }

    // ── turns ────────────────────────────────────────────────────────────

    update(deltaTime: number): void {
        if (this._demoStep > 0) return;
        if (this._state !== 'player' && this._state !== 'ai') return;
        if (!this._gl || this._paused || this._bgPaused) return;

        // Clamp huge resume/lag frames so returning from background never instantly times out.
        const dt = Math.min(deltaTime, 0.1);
        this._timeLeft -= dt;
        this._selfBobTime += dt;
        this._updateSelfMarker();
        this._updateProgressBar(dt);
        this._tickLowTime();
        this._refreshHud();
        if (this._timeLeft > 0) return;

        // Time up = a miss: shooter stays, multiplier resets, turn passes.
        const side = this._currentSide;
        if (side === 'player') {
            this._shooter?.getComponent(CoinController)?.cancelDrag();
            SoundManager.instance?.playSecondaryCollision(0.8);
            Haptics.foul();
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
        this._gl?.setOnlyCoinInteractive(null);
        UITweens.sfx('clink', 1.1);
        Haptics.tap();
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
        // Safety guard: if a turn ever starts with only 1 unmatchable last coin, the previous scorer wins.
        const others = this._liveCoins().filter((c) => c !== this._shooter);
        if (others.length === 1 && this._legal.size === 0) {
            const winner = this._lastScorerSide ?? (side === 'player' ? 'ai' : 'player');
            this._fxCaption(others[0].position.clone(), 'NO MATCH · LAST HIT WINS', SCORE_GOLD, 30);
            this._finishing = true;
            this._state = 'resolving';
            this._refreshPassButton();
            this.scheduleOnce(() => this._finish(winner === 'player' ? 'win' : 'lose'), 0.65);
            return;
        }
        gl.waitingPlayerOperation();
        gl.setOnlyCoinInteractive(this._shooter);
        if (side === 'player') this._showLegal(true);
        this._refreshHud();
        this._refreshPassButton();
        if (changed && this._statusLabel) UITweens.punch(this._statusLabel.node, 1.12);
        // "Your turn" nudge so a player looking away feels it.
        if (changed && side === 'player') Haptics.tap();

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
        Haptics.tap();
        if (this._statusLabel) UITweens.punch(this._statusLabel.node, 1.08, 0.12);
    }

    private _computeLegal(): void {
        this._legal.clear();
        const shooter = this._shooter;
        const face = shooter ? this._faces.get(shooter) : null;
        const others = this._liveCoins().filter((c) => c !== shooter);
        if (!face) { others.forEach((c) => this._legal.add(c)); this._wild = true; return; }
        const withFaces = others.map((n) => ({ n, ...this._faces.get(n)! }));
        // Never allow WILD escape on the final remaining coin: it must match color or meme.
        if (withFaces.length === 1) {
            this._wild = false;
            if (facesMatch(face, withFaces[0])) this._legal.add(withFaces[0].n);
            return;
        }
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
        if (this._paused || this._bgPaused) {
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
        const speed = Math.min(1350, Math.max(720, dist * 5.4)) * Math.max(0.2, this.aiShotPower);

        // Leave _state as 'ai' so onShotLaunched() runs and refreshes the HUD; fallback ensures resolving.
        gl.launchCoin(shooter, new Vec2(Math.cos(angle) * speed, Math.sin(angle) * speed));
        this._state = 'resolving';
    }

    private _finish(result: LadderResult): void {
        if (this._state === 'ended') return;
        this._state = 'ended';
        this._result = result;
        this._turnToken++;
        this._showLegal(false);
        this._hideSelfMarker();
        this.setHudVisible(false);
        this._gl?.endLadderRound(result === 'win');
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

    // ── watchable example rounds ─────────────────────────────────────────

    private _hasSeenDemo(): boolean {
        try {
            return typeof localStorage !== 'undefined' && localStorage.getItem(DEMO_SEEN_KEY) === '1';
        } catch {
            return false;
        }
    }

    private _markDemoSeen(): void {
        try {
            if (typeof localStorage !== 'undefined') localStorage.setItem(DEMO_SEEN_KEY, '1');
        } catch { /* ignore */ }
    }

    private _clearBoard(): void {
        const gl = this._gl;
        if (!gl) return;
        MemeChainLink.instance?.cancelCascade();
        gl.hitEffectManager?.cancelHitStop();
        JuiceKit.clearFx();
        for (const c of this._coins) {
            if (c?.isValid) {
                Tween.stopAllByTarget(c);
                c.removeFromParent();
                c.destroy();
            }
        }
        this._coins.length = 0;
        this._faces.clear();
        this._legal.clear();
        this._obstacles.length = 0;
        this._lastLegalSide = null;
        this._lastScorerSide = null;
        this._shooter = null;
        gl.clearProps();
    }

    private _spawnDemoCoin(x: number, y: number, color: number, meme: string): Node {
        const gl = this._gl!;
        const r = gl.coinRadius;
        const coin = gl.spawnCoinAt(gl.coinPrefab!, x, y, r);
        this._coins.push(coin);
        this._faces.set(coin, { color, meme });
        this._addColorRing(coin, color % RING_COLORS.length);
        this.skinApplier?.(coin, meme);
        const rb = coin.getComponent(RigidBody2D);
        if (rb) rb.linearDamping = gl.coinDamping;
        return coin;
    }

    private _startDemo(step: 1 | 2 | 3): void {
        const gl = this._gl;
        if (!gl?.coinPrefab) return;
        this._demoStep = step;
        this._state = 'resolving';
        this._applyTableHazard('none');
        MemeChainLink.setVisible(false);
        this._hideSelfMarker();
        const token = ++this._turnToken;
        this.unscheduleAllCallbacks();
        this._clearBoard();

        const m0 = this._memes[0] ?? '1';
        const m1 = this._memes[1] ?? m0;
        let aimX = 0;
        let aimY = 0;

        if (step === 1) {
            // Example 1/3: hit a coin sharing your COLOR (or MEME); ignore the non-matching coin.
            this._shooter = this._spawnDemoCoin(-190, -110, 0, m0);
            const t = this._spawnDemoCoin(10, 20, 0, m1);      // same color -> legal
            this._spawnDemoCoin(210, -40, 1, m1);              // different color & meme -> illegal
            aimX = t.position.x;
            aimY = t.position.y;
        } else if (step === 2) {
            // Example 2/3: hitting 2+ coins in one shot is a FOUL!
            // Two matching coins sit 70px apart (> 64px diameter, no overlap); shooting the seam hits both.
            this._shooter = this._spawnDemoCoin(-190, 0, 0, m0);
            this._spawnDemoCoin(60, 35, 0, m1);
            this._spawnDemoCoin(60, -35, 0, m0);
            aimX = 60;
            aimY = 0;
        } else {
            // Example 3/3: last coin on the board (with a wall obstacle) -> K.O. finisher!
            if (gl.blockerPrefab) {
                const wallR = 38;
                gl.spawnBlockerAt(30, -115, wallR);
                this._obstacles.push({ x: 30, y: -115, r: wallR });
            }
            this._shooter = this._spawnDemoCoin(-190, -70, 1, m0);
            const t = this._spawnDemoCoin(150, 70, 1, m1);
            aimX = t.position.x;
            aimY = t.position.y;
        }

        this._computeLegal();
        gl.waitingPlayerOperation();
        gl.setOnlyCoinInteractive(null);
        this._showLegal(true);
        this._refreshHud();
        this._refreshPassButton();

        // Pause briefly so the player can read the board, then fire the clean example shot.
        this.scheduleOnce(() => {
            if (token !== this._turnToken || this._demoStep !== step || !this._isLive(this._shooter)) return;
            const dx = aimX - this._shooter.position.x;
            const dy = aimY - this._shooter.position.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            const speed = step === 3 ? 1080 : 920;
            this._showLegal(false);
            gl.launchCoin(this._shooter, new Vec2((dx / len) * speed, (dy / len) * speed));
        }, 1.05);
    }

    private _onDemoShotSettled(): void {
        const gl = this._gl;
        if (!gl) return;
        const step = this._demoStep;
        const token = ++this._turnToken;
        const shooter = this._shooter;
        const direct = gl.ladderHitCoins.filter((c) => this._isLive(c) && c !== shooter && this._faces.has(c));
        const first = direct[0] ?? null;

        if (step === 2) {
            // Foul demo: 2+ coins hit -> shooter stays, show FOUL!
            const at = shooter?.isValid ? shooter.position.clone() : new Vec3();
            SoundManager.instance?.playSecondaryCollision(0.8);
            this._fxCaption(at, LadderContent.t('ladder_foul'), FOUL_RED, 34);
            if (this._scoreLabel) UITweens.shakeX(this._scoreLabel.node, 8, 0.3);
        } else if (first && shooter) {
            this._removeCoin(shooter);
            this._shooter = first;
            SoundManager.instance?.playCollisionCoin(step === 3 ? 1.35 : 1.15);
            this._fxCaption(
                first.position.clone(),
                step === 3 ? LadderContent.t('ladder_last_coin') : '+1',
                SCORE_GOLD,
                step === 3 ? 36 : 30,
            );
        }

        this.scheduleOnce(() => {
            if (token !== this._turnToken || this._demoStep !== step) return;
            if (step === 1) {
                this._startDemo(2);
            } else if (step === 2) {
                this._startDemo(3);
            } else {
                this._markDemoSeen();
                this._startRealMatch();
            }
        }, step === 3 ? 1.3 : 1.15);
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

        const wallR = 38;
        for (let i = 0; i < tier.walls && gl.blockerPrefab; i++) {
            const p = this._freeSpot(placed(), wallR + r * 2.4, maxX * 0.9, maxY * 0.85);
            if (!p) break;
            gl.spawnBlockerAt(p.x, p.y, wallR);
            this._obstacles.push({ x: p.x, y: p.y, r: wallR });
        }

        const mudR = 68;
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
                pos = this._freeSpot(taken, r * 3.8 + 24, maxX, maxY)
                    ?? this._freeSpot(taken, r * 2.8 + 16, maxX, maxY)
                    ?? new Vec3(((i % 6) - 2.5) * (r * 3.2 + 24), (Math.floor(i / 6) - 1) * (r * 3.2 + 24), 0);
                taken.push({ x: pos.x, y: pos.y, r: r });
            }
            const coin = gl.spawnCoinAt(prefab, pos.x, pos.y, r);
            const face = faces[i];
            this._coins.push(coin);
            this._faces.set(coin, face);
            this._addColorRing(coin, face.color % RING_COLORS.length);
            this.skinApplier?.(coin, face.meme);
            MemeChainLink.tagCoin(coin, face.meme, face.color % RING_COLORS.length);
            const rb = coin.getComponent(RigidBody2D);
            if (rb) rb.linearDamping = gl.coinDamping;
        }
        this._shooter = this._coins[0] ?? null;
        this._totalTargets = Math.max(1, this._coins.length - 1);
        this._progressShown = 0;
        // Random mutually-exclusive table hazard: EITHER Bounce DVD OR Edge Holes (never both!).
        if (this._tier?.dvd) {
            this._applyTableHazard('dvd');
        } else {
            const roll = Math.random();
            if (roll < 0.35) this._applyTableHazard('holes');
            else if (roll < 0.70) this._applyTableHazard('dvd');
            else this._applyTableHazard('none');
        }
    }

    /** Apply mutually-exclusive table edge holes or bouncing DVD (guaranteed never active together). */
    private _applyTableHazard(mode: 'none' | 'dvd' | 'holes'): void {
        const gl = this._gl;
        if (!gl?.isValid) return;
        const table = gl.node.scene?.getComponentInChildren(TableController) ?? null;
        if (mode === 'holes' && table) {
            const count = Math.random() < 0.5 ? 2 : 3;
            const holeW = 108;
            const holes: GapInfo[] = TableController.randomEdgeHoles(table.tableWidth, table.tableHeight, count);
            table.gaps = holes;
            table.gapWidth = holeW;
            gl.gaps = holes;
            gl.gapWidth = holeW;
            table.drawTable();
            DvdBackdrop.setActive(false);
        } else {
            if (table) {
                table.gaps = [];
                table.gapWidth = 0;
                gl.gaps = [];
                gl.gapWidth = 0;
                table.drawTable();
            } else {
                gl.gaps = [];
                gl.gapWidth = 0;
            }
            DvdBackdrop.setActive(mode === 'dvd');
        }
    }

    /** Beveled enamel color ring: dark outer bezel + vibrant color band + top-left specular highlight. */
    private _addColorRing(coin: Node, colorIdx: number): void {
        const color = RING_COLORS[colorIdx % RING_COLORS.length];
        (coin as unknown as { __dvdColorIndex?: number }).__dvdColorIndex = colorIdx % RING_COLORS.length;
        const ring = new Node('ColorRing');
        ring.layer = coin.layer;
        coin.addChild(ring);
        ring.setPosition(0, 0, 0);
        const r0 = this._gl?.coinRadius ?? 32;
        ring.addComponent(UITransform).setContentSize(r0 * 2.2, r0 * 2.2);
        const g = ring.addComponent(Graphics);
        const r = r0 * 0.94;
        // Dark outer bezel for crisp separation against green felt
        g.strokeColor = new Color(14, 18, 26, 225);
        g.lineWidth = 9;
        g.circle(0, 0, r);
        g.stroke();
        // Saturated team color enamel ring
        g.strokeColor = color;
        g.lineWidth = 5.5;
        g.circle(0, 0, r);
        g.stroke();
        // Subtle top-left specular arc
        g.strokeColor = new Color(255, 255, 255, 130);
        g.lineWidth = 2;
        g.arc(0, 0, r + 1, Math.PI * 0.58, Math.PI * 1.05, false);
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
        const hudW = 348;
        const hudH = 82;
        root.addComponent(UITransform).setContentSize(hudW, hudH);
        const widget = root.addComponent(Widget);
        widget.isAlignTop = true;
        widget.isAbsoluteTop = true;
        widget.top = 14 + HudSafeArea.insets().top;
        widget.isAlignHorizontalCenter = true;
        widget.horizontalCenter = 0;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        // Clean airy top-center banner: BIG Score + BIG Turn Timer + Progress Bar
        root.angle = -0.8;
        const bg = root.addComponent(Graphics);
        SketchDraw.box(bg, -hudW / 2, -hudH / 2, hudW, hudH, SKETCH_YELLOW, 31, {
            paperBase: true,
            scribbleDensity: 13,
            inkWidth: 2.8,
            wobble: 2.4,
        });

        // Duolingo-style horizontal progress bar drawn in crayon
        const barNode = new Node('DuoProgressBar');
        barNode.layer = root.layer;
        root.addChild(barNode);
        barNode.setPosition(0, -27, 0);
        barNode.angle = 0.5;
        barNode.addComponent(UITransform).setContentSize(296, 18);
        this._progressGfx = barNode.addComponent(Graphics);
        this._progressLbl = this._makeLabel(barNode, 0, 0, 150, 12, SKETCH_INK);

        this._hudRoot = root;
        this._scoreLabel = this._makeLabel(root, 0, 20, hudW - 22, 24, SKETCH_INK);
        this._statusLabel = this._makeLabel(root, 0, -4, hudW - 22, 17, SKETCH_INK);

        // Tuck secondary stats (Rank / Tier / Coins Left) into a compact top-left corner badge next to "?"
        const corner = new Node('Ladder_CornerMeta');
        corner.layer = uiCanvas.layer;
        uiCanvas.addChild(corner);
        corner.setSiblingIndex(below);
        const cw = 196;
        const ch = 48;
        corner.addComponent(UITransform).setContentSize(cw, ch);
        const cWgt = corner.addComponent(Widget);
        cWgt.isAlignTop = true;
        cWgt.isAbsoluteTop = true;
        cWgt.top = 16 + HudSafeArea.insets().top;
        cWgt.isAlignLeft = true;
        cWgt.isAbsoluteLeft = true;
        cWgt.left = 78 + HudSafeArea.insets().left;
        cWgt.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        cWgt.updateAlignment();
        corner.angle = 1.4;
        const cg = corner.addComponent(Graphics);
        SketchDraw.box(cg, -cw / 2, -ch / 2, cw, ch, SKETCH_PAPER, 39, {
            paperBase: true,
            scribbleDensity: 16,
            inkWidth: 2.2,
            wobble: 1.8,
        });
        this._tierLabel = this._makeLabel(corner, 0, 9, cw - 14, 13, SKETCH_INK);
        this._cornerMetaLabel = this._makeLabel(corner, 0, -10, cw - 14, 12, new Color(72, 62, 54, 240));
        this._cornerBadge = corner;

        this._buildPassButton(uiCanvas, below);
        this._buildDemoButton(uiCanvas, below);
        this._refreshHud();
        this._updateProgressBar(1);
    }

    /** Duolingo-style chunky rounded progress bar showing how close the match is to the Final Coin. */
    private _updateProgressBar(dt: number): void {
        const g = this._progressGfx;
        if (!g?.isValid) return;

        const barW = 288;
        const barH = 15;
        const total = Math.max(1, this._totalTargets);
        const remainingTargets = Math.max(0, this._liveCoins().length - 1);
        const cleared = Math.max(0, total - remainingTargets);
        const targetRatio = this._demoStep > 0 ? this._demoStep / 3 : Math.min(1, cleared / total);

        this._progressShown += (targetRatio - this._progressShown) * Math.min(1, dt * 8);
        const fillRatio = Math.max(0.06, Math.min(1, this._progressShown));
        const isFinal = this._demoStep === 0 && remainingTargets <= 1;

        g.clear();
        // Hand-sketched paper track
        SketchDraw.box(g, -barW / 2, -barH / 2, barW, barH, SKETCH_PAPER, 55, {
            paperBase: true,
            scribbleDensity: 18,
            inkWidth: 2.0,
            wobble: 1.6,
        });

        // Crayon-scribbled Duolingo green fill (turns sunny yellow on Final Coin!)
        const fillW = Math.max(barH, Math.round(barW * fillRatio));
        SketchDraw.box(g, -barW / 2 + 1, -barH / 2 + 1, fillW - 2, barH - 2, isFinal ? SKETCH_YELLOW : SKETCH_GREEN, 56, {
            paperBase: false,
            scribbleDensity: 6,
            inkWidth: 1.8,
            wobble: 1.4,
        });

        if (this._progressLbl?.isValid) {
            this._progressLbl.string = this._demoStep > 0
                ? `DEMO ${this._demoStep} / 3`
                : isFinal
                    ? 'FINAL COIN!'
                    : `${cleared} / ${total}`;
        }
    }

    /** Crisp bobbing "YOU ▼" / "AI ▼" indicator directly above the active shooter coin. */
    private _updateSelfMarker(): void {
        const gl = this._gl;
        const shooter = this._shooter;
        if (!gl?.coinGroup?.isValid || !this._isLive(shooter) || this._demoStep > 0 || this._state === 'ended') {
            this._hideSelfMarker();
            return;
        }
        const ctrl = shooter.getComponent(CoinController);
        if (ctrl?.isDragging || this._state === 'resolving') {
            this._hideSelfMarker();
            return;
        }

        if (!this._selfMarker?.isValid) {
            const m = new Node('LadderSelfMarker');
            m.layer = gl.coinGroup.layer;
            gl.coinGroup.addChild(m);
            m.addComponent(UITransform).setContentSize(88, 30);
            this._selfMarkerBg = m.addComponent(Graphics);
            this._selfMarkerLbl = this._makeLabel(m, 0, 2, 80, 15, Color.WHITE);
            this._selfMarker = m;
        }

        const isYou = this._state === 'player';
        const r = gl.coinRadius;
        const bob = Math.sin(this._selfBobTime * 7) * 5;
        const nearTop = shooter.position.y > (gl.tableHeight / 2 - gl.wallThickness - 82);
        this._selfMarker.active = true;
        this._selfMarker.setSiblingIndex(gl.coinGroup.children.length - 1);
        this._selfMarker.setPosition(
            shooter.position.x,
            nearTop ? shooter.position.y - r - 26 - bob : shooter.position.y + r + 26 + bob,
            0,
        );

        if (this._selfMarkerBg?.isValid) {
            const g = this._selfMarkerBg;
            const w = isYou ? 78 : 58;
            const h = 26;
            g.clear();
            this._selfMarker.angle = isYou ? 2.0 : -2.0;
            SketchDraw.box(g, -w / 2, -h / 2 + 2, w, h, isYou ? SKETCH_GREEN : SKETCH_RED, isYou ? 71 : 72, {
                paperBase: false,
                scribbleDensity: 6,
                inkWidth: 2.0,
                wobble: 1.8,
            });
            // Hand-drawn pointer triangle (points down normally, or up when flipped below top-edge coins)
            g.fillColor = isYou ? SKETCH_GREEN : SKETCH_RED;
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
        if (this._selfMarkerLbl?.isValid) {
            this._selfMarkerLbl.string = isYou ? 'YOU' : 'AI';
        }
    }

    private _hideSelfMarker(): void {
        if (this._selfMarker?.isValid) this._selfMarker.active = false;
    }

    private _buildPassButton(uiCanvas: Node, siblingIndex: number): void {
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

        btn.angle = 1.6;
        const g = btn.addComponent(Graphics);
        SketchDraw.box(g, -w / 2, -h / 2, w, h, SKETCH_BLUE, 83, {
            paperBase: false,
            scribbleDensity: 8,
            inkWidth: 2.8,
            wobble: 2.6,
        });

        this._passLabel = this._makeLabel(btn, 0, 0, w - 16, 24, SKETCH_INK);
        btn.on(Node.EventType.TOUCH_END, () => {
            if (this._demoStep > 0) this.skipDemo();
            else this.passTurn();
        }, this);
        this._passBtn = btn;
        this._refreshPassButton();
    }

    /** Small "?" button in the top-left so players can re-watch the example rounds anytime. */
    private _buildDemoButton(uiCanvas: Node, siblingIndex: number): void {
        const btn = new Node('Ladder_DemoBtn');
        btn.layer = uiCanvas.layer;
        uiCanvas.addChild(btn);
        btn.setSiblingIndex(siblingIndex);
        const s = 48;
        btn.addComponent(UITransform).setContentSize(s, s);
        const widget = btn.addComponent(Widget);
        widget.isAlignTop = true;
        widget.isAbsoluteTop = true;
        widget.top = 18 + HudSafeArea.insets().top;
        widget.isAlignLeft = true;
        widget.isAbsoluteLeft = true;
        widget.left = 20 + HudSafeArea.insets().left;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        btn.angle = -3.2;
        const g = btn.addComponent(Graphics);
        SketchDraw.box(g, -s / 2, -s / 2, s, s, SKETCH_YELLOW, 91, {
            paperBase: false,
            scribbleDensity: 7,
            inkWidth: 2.4,
            wobble: 2.2,
        });

        const lbl = this._makeLabel(btn, 0, 0, s, 26, SKETCH_INK);
        lbl.string = '?';
        btn.on(Node.EventType.TOUCH_END, () => this.watchExampleRounds(), this);
        this._demoBtn = btn;
    }

    private _refreshPassButton(): void {
        if (!this._passBtn?.isValid || !this._passLabel) return;
        if (this._demoStep > 0) {
            this._passBtn.active = true;
            this._passLabel.string = LadderContent.t('ladder_demo_skip');
            const op = this._passBtn.getComponent(UIOpacity);
            if (op) op.opacity = 255;
            if (this._demoBtn?.isValid) this._demoBtn.active = false;
            return;
        }
        if (this._demoBtn?.isValid) this._demoBtn.active = this._state !== 'ended' && !this._finishing;
        if (!this._tier || this._tier.passes <= 0) {
            this._passBtn.active = false;
            return;
        }
        this._passBtn.active = true;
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
        lbl.fontFamily = 'Comic Sans MS, Chalkboard SE, Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 6;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.overflow = Label.Overflow.SHRINK;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(255, 252, 240, 210);
        lbl.outlineWidth = 2;
        return lbl;
    }

    private _refreshHud(): void {
        if (!this._scoreLabel || !this._statusLabel) return;

        if (this._demoStep > 0) {
            if (this._tierLabel) this._tierLabel.string = LadderContent.t('ladder_demo_tag', { n: this._demoStep, total: 3 });
            if (this._cornerMetaLabel) this._cornerMetaLabel.string = 'EXAMPLE';
            const key = this._demoStep === 1 ? 'ladder_demo_1' : this._demoStep === 2 ? 'ladder_demo_foul' : 'ladder_demo_2';
            const title = LadderContent.t(key);
            if (title !== this._lastScoreText) {
                this._lastScoreText = title;
                this._scoreLabel.string = title;
            }
            const sub = LadderContent.t('ladder_demo_watch');
            if (sub !== this._lastStatusText) {
                this._lastStatusText = sub;
                this._statusLabel.string = sub;
                this._statusLabel.color = SKETCH_INK;
                this._lastLowTime = false;
            }
            return;
        }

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
        const coinsText = LadderContent.t('ladder_coins_left', { n: this._liveCoins().length });
        const shots = left <= 10 ? ` · ${LadderContent.t('ladder_shots_left', { n: left })}` : '';
        if (this._cornerMetaLabel) {
            const metaText = `${coinsText}${shots}`;
            if (this._cornerMetaLabel.string !== metaText) this._cornerMetaLabel.string = metaText;
        }
        // Keep center status line crisp & scannable mid-shot: Turn + Timer only!
        const statusText = `${turn} · ${time.toFixed(1)}s`;
        if (statusText !== this._lastStatusText) {
            this._lastStatusText = statusText;
            this._statusLabel.string = statusText;
        }
        const low = time <= 3;
        if (low !== this._lastLowTime) {
            this._lastLowTime = low;
            this._statusLabel.color = low ? new Color(204, 44, 38, 255) : SKETCH_INK;
        }
    }

    protected onDestroy(): void {
        game.off(Game.EVENT_HIDE, this._onAppHide, this);
        game.off(Game.EVENT_SHOW, this._onAppShow, this);
        this.unscheduleAllCallbacks();
        if (this._hudRoot?.isValid) this._hudRoot.destroy();
        if (this._cornerBadge?.isValid) this._cornerBadge.destroy();
        if (this._passBtn?.isValid) this._passBtn.destroy();
        if (this._demoBtn?.isValid) this._demoBtn.destroy();
        if (this._selfMarker?.isValid) this._selfMarker.destroy();
        this._coins.length = 0;
        this._faces.clear();
        this._legal.clear();
        this._gl = null;
        this._hudRoot = null;
        this._passBtn = null;
        this._demoBtn = null;
        this._selfMarker = null;
    }
}
