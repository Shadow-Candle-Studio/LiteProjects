import { _decorator, assetManager, AudioSource, Component, Graphics, instantiate, Node, Prefab, Input, input, KeyCode, EventKeyboard, UITransform, CircleCollider2D, resources, SpriteFrame, AudioClip, Color, director, Label, RigidBody2D, Tween, screen, view, Widget, Vec2, Vec3 } from 'cc';
import { BombCoinMarker } from '../BombCoinMarker';
import { I18n } from '../I18n';
import { RoundManager } from '../RoundManager';
import { GameLogic } from '../GameLogic';
import { UIManager } from '../UIManager';
import { TableController } from '../TableController';
import { MemeBackdrop } from '../UI/MemeBackdrop';
import { DvdBackdrop } from '../UI/DvdBackdrop';
import { LevelGuideHUD } from '../UI/LevelGuideHUD';
import { SketchDraw, SKETCH_BLUE, SKETCH_INK, SKETCH_YELLOW } from '../UI/SketchDraw';
import { CoinController } from '../CoinController';
import { SoundManager } from '../SoundManager';
import { LevelManager } from '../LevelManager';
import { LevelData } from '../LevelData';
import { ConfigManager } from '../ConfigManager';
import { DataProvider } from '../DataProvider';
import { HitEffectManager } from '../HitEffectManager';
import { Leaderboard } from '../Leaderboard';
import { TutorialManager, TutorialStep } from '../TutorialManager';
import { abilityOfLevelItem, getStage, isTutorialStage } from '../Campaign/CampaignConfig';
import { CampaignProgress } from '../Campaign/CampaignProgress';
import { StageWinReplay, WinReplayShot } from '../Campaign/StageWinReplay';
import { CdnLevelSource } from '../Campaign/CdnLevelSource';
import { AssetSyncManager } from '../Meme/AssetSyncManager';
import { ModAutoBoot } from '../Mod/ModAutoBoot';
import { DEFAULT_CDN_MANIFEST_URL } from '../Meme/CdnConfig';
import { MemeCollectionManager } from '../Meme/MemeCollectionManager';
import { JuiceFeedbackController } from '../Meme/JuiceFeedbackController';
import { UITweens } from '../UI/UITweens';
import { IMemeCoinData, IGachaReward } from '../Meme/MemeCoinData';
import { MemeAbilityBridge } from '../Meme/MemeAbilityBridge';
import { MemeCoinTag } from '../Meme/MemeCoinTag';
import { MemeChainLink } from '../Meme/MemeChainLink';
import { MemeRewardPopup } from '../UI/MemeRewardPopup';
import type { IWinPayoff } from '../UI/UIWin';
import { ScreenFit } from '../UI/ScreenFit';
import { JuiceKit } from '../UI/JuiceKit';
import { HudSafeArea } from '../UI/HudSafeArea';
import { LadderManager } from '../Ladder/LadderManager';
import { AndroidBack } from '../UI/AndroidBack';
import { LadderContent } from '../Ladder/LadderContent';
import { isMilestone, winEarnsPull } from '../Ladder/LadderContentSchema';

const { ccclass, property } = _decorator;

export enum GameMode{
    Level = 0,
    Ladder, // 天梯模式（玩家 vs AI，轮流弹射公共硬币）
}

/** Beginner tutorial for the first 4 campaign stages now lives in Campaign/CampaignConfig.ts. */

@ccclass('GameScene')
export class GameScene extends Component {
    @property(TableController)
    public tableController:TableController = null;
    @property(RoundManager)
    public roundManager:RoundManager = null;
    @property(GameLogic)
    public gameLogic:GameLogic = null;
    @property(Prefab)
    public coinPrefab:Prefab = null;
    @property({ type: Prefab, tooltip: "炸弹硬币 prefab（被撞击静止后触发爆炸）" })
    public bomberPrefab: Prefab = null;
    @property({ type: Prefab, tooltip: "障碍物 prefab（静态圆盘，硬币碰到会反弹）" })
    public blockerPrefab: Prefab = null;
    @property({ type: Prefab, tooltip: "陷阱 prefab（泥潭区域，硬币中心进入后改变摩擦力）" })
    public mudPrefab: Prefab = null;
    @property({ type: Prefab, tooltip: "爆炸特效 prefab（播放爆炸动画后自动销毁）" })
    public explosionPrefab: Prefab = null;
    @property(UIManager)
    public uiManager:UIManager = null;
    @property({ tooltip: "开局使用的硬币 id（memes.json 中 coins 的 key，默认为 1）" })
    public coinId: string = "1";
    @property(TutorialManager)
    public tutorialManager: TutorialManager = null;

    public static mode:GameMode = GameMode.Level;
    /** When true, GameScene auto-plays a live in-engine winning example of the stage with a "Play Now" button. */
    public static exampleStageMode: boolean = false;

    private _debugPanel: Node | null = null;
    /** 缺口宽度基数（从 TableController 面板值快照） */
    private _baseGapWidth: number = 80;
    /** 缓存的 config.json 数据（全局颜色/拖拽音效） */
    private _config: any = null;
    /** 缓存的 memes.json 数据（硬币外形/音效） */
    private _memesConfig: any = null;

    private level:number = 1;

    /** 当前关卡索引（配置模式），-1 表示随机模式 */
    private _levelIndex: number = -1;
    /** levels.json 中的关卡文件列表 */
    private _levelFiles: string[] = [];
    /** Stars / streak / pity computed at win time, shown under the win board. */
    private _winPayoff: IWinPayoff | null = null;
    private _exampleBanner: Node | null = null;
    private _examplePlayBtn: Node | null = null;
    private _exampleToken: number = 0;
    private _exampleBusy: boolean = false;
    private _exampleCoins: Node[] = [];
    private _exampleSavedShots: WinReplayShot[] | null = null;
    private _exampleShotIdx: number = 0;
    private _exampleTipLbl: Label | null = null;
    /** 天梯模式控制器（仅 GameMode.Ladder 时存在） */
    private _ladder: LadderManager | null = null;

    protected onLoad(): void {
        ScreenFit.install();
        AndroidBack.setHandler(this._onAndroidBack);
        this._hideRewardPopup();
        // Q 键开关 DebugPanel（提前注册，即使面板初始 inactive 也能生效）
        input.on(Input.EventType.KEY_DOWN, this._onKeyDown, this);
        screen.on('window-resize', this._fitCameraSoon, this);
        view.on('design-resolution-changed', this._fitCameraSoon, this);
    }

    /** After Canvas/Widget react to a resize or tutorial chrome changes, refit with easing. */
    private _fitCameraSoon(): void {
        this.unschedule(this._fitCameraSmooth);
        this.scheduleOnce(this._fitCameraSmooth, 0);
    }

    private _fitCameraSmooth = (): void => this._fitCamera(false);

    private _fitCamera(snap = true): void {
        if (!this.gameLogic?.isValid) return;
        const { top, bottom } = this._measureHudReserve();
        this.gameLogic.fitCameraToTable(top, bottom, snap);
    }

    /**
     * Fractions of the screen height taken by UI bands at the top (HUD, tutorial hint)
     * and bottom (tutorial Skip). Read from Widget offsets so nodes that are hidden
     * between tutorial steps still reserve their space and the camera doesn't jump.
     */
    private _measureHudReserve(): { top: number; bottom: number } {
        const ui = this.uiManager;
        const canvasT = ui?.node?.parent?.getComponent(UITransform);
        if (!ui || !canvasT || canvasT.height <= 0) return { top: 0, bottom: 0 };
        const H = canvasT.height;
        const tutorial = this.tutorialManager?.layoutNodes;
        const topNodes = [ui.buttonBack?.node, ui.buttonMusicSwith?.node, ui.uiLevelPanel, ui.uiScorePanel, ui.labelCoinsLeft?.node, this._ladder?.hudNode, tutorial?.top];
        const bottomNodes = [tutorial?.bottom];
        const extent = (n: Node | null | undefined, edge: 'top' | 'bottom'): number => {
            if (!n?.isValid) return 0;
            const t = n.getComponent(UITransform);
            const w = n.getComponent(Widget);
            if (!t || !w) return 0;
            const h = t.height * Math.abs(n.scale.y);
            if (edge === 'top' && w.isAlignTop) return (w.isAbsoluteTop ? w.top : w.top * H) + h;
            if (edge === 'bottom' && w.isAlignBottom) return (w.isAbsoluteBottom ? w.bottom : w.bottom * H) + h;
            return 0;
        };
        let top = 0;
        for (const n of topNodes) {
            if (n === tutorial?.top || n?.activeInHierarchy) top = Math.max(top, extent(n, 'top'));
        }
        let bottom = 0;
        for (const n of bottomNodes) bottom = Math.max(bottom, extent(n, 'bottom'));
        // Notch / home-indicator insets: HUD bands sit inside the safe area, so the
        // table must clear the band *plus* the inset or rails slide under the Skip button.
        const inset = HudSafeArea.insets();
        return { top: (top + inset.top) / H, bottom: (bottom + inset.bottom) / H };
    }

    /** HUD buttons the global tap-to-rewind listener must not react to. */
    private _isOnHudButton(screenPoint: Vec2): boolean {
        const ui = this.uiManager;
        for (const n of [ui?.buttonBack?.node, ui?.buttonMusicSwith?.node, ui?.vibeNode]) {
            if (n?.activeInHierarchy && n.getComponent(UITransform)?.hitTest(screenPoint)) return true;
        }
        return false;
    }

    start() {
        // UI 在场景根级 UICanvas 下（不在 World 内），用场景根查找
        const uiRoot = director.getScene()?.getChildByName('UICanvas');
        const uiManager = uiRoot?.getChildByName('UIManager');
        if (uiManager) {
            this._debugPanel = uiManager.getChildByName('DebugPanel');
            // HUD (Back, music, tutorial Skip) inside the notch-safe rect.
            HudSafeArea.apply(uiManager);
        }
        // Release builds: no FPS/profiler stats, no DebugPanel, no debug hotkeys.
        if (JuiceKit.isRelease) {
            JuiceKit.stripDebugOverlays(director.getScene());
            this._debugPanel = null;
        }

        this.level = 1;
        this.uiManager.setLevel(this.level);
        this.gameLogic.coinPrefab = this.coinPrefab;
        this.gameLogic.ladder = null;
        this.gameLogic.uiTapBlocker = (pt) => this._isOnHudButton(pt);
        this.gameLogic.onShotLaunch = this._onShotLaunch;
        UITweens.tuneButtons(this.uiManager.node);
        this.gameLogic.enablePowerAimFeedback = false;
        this.gameLogic.enableObstacleAimLine = false;
        this.gameLogic.score = 0;
        this.uiManager.setScore(0);

        // 同步围墙厚度到 GameLogic（反弹边界用）
        this.gameLogic.wallThickness = this.tableController.wallThickness;

        // Subtle floating meme coins peeking around the outer green border behind the table.
        const worldParent = this.tableController?.node?.parent ?? this.gameLogic?.node?.parent ?? null;
        if (worldParent) {
            const apron = worldParent.getChildByName('TableApron') ?? worldParent.getChildByName('TableGreen');
            const idx = apron ? Math.max(1, apron.getSiblingIndex()) : 1;
            MemeBackdrop.attach(worldParent, 'game', idx);
        }

        // 快照缺口宽度基数
        this._baseGapWidth = this.tableController.gapWidth;

        // 启动时读取全局 config.json 与硬币外形 config（memes.json）
        this._loadConfig();
        this._loadMemesConfig();

        // Meme 圖鑑：非阻塞同步遠端 codex；失敗時管理器自動退回本地存檔。
        void MemeCollectionManager.ensureLoaded();
        this._ensureJuice();

        // 本輪使用哪個 meme：優先玩家選定的，否則用 starter。
        this._applyActiveMeme();
        // 注入 TutorialManager 到 GameLogic（闲置提示需要）
        if (this.tutorialManager) {
            this.tutorialManager.gameLogic = this.gameLogic;
            this.tutorialManager.uiManager = this.uiManager;
            this.gameLogic.tutorialManager = this.tutorialManager;
            this.tutorialManager.onLayoutChanged = () => this._fitCameraSoon();
        }

        // 加载多语言翻译，完成后翻译场景 Label 并加载游戏配置
        I18n.init(() => {
            this._translateLabels();
            ConfigManager.load((err) => {
                if (!err) {
                    this._applyGameConfig();
                }

                // Ensure AssetSync exists early for ModAutoBoot CDN sync
                const sync = this.gameLogic.getComponent(AssetSyncManager)
                    ?? this.gameLogic.addComponent(AssetSyncManager);
                // Absolute CDN only — never leave relative/empty for itch builds.
                sync.manifestUrl = DEFAULT_CDN_MANIFEST_URL;

                // CDN sync + optional Scratch from explicit ?mod= / ?modUrl= only
                ModAutoBoot.prepare(sync, (_bootErr, mod) => {
                    // 天梯：固定桌面 + 公共硬币，不使用关卡 / Scratch / 教程
                    if (GameScene.mode === GameMode.Ladder) {
                        LevelManager.clear();
                        // ladder.json (CDN cache → bundled → defaults) decides this match's tier.
                        LadderContent.load(() => {
                            if (this.node?.isValid) this._startLadder();
                        });
                        return;
                    }

                    let levelData = LevelManager.getCurrent();
                    const explicitMod = ModAutoBoot.hasExplicitModQuery();
                    if (!levelData && explicitMod && mod?.level && Array.isArray(mod.level.coins)) {
                        LevelManager.setScratchLevel(mod.level as never);
                        levelData = LevelManager.getCurrent();
                    }
                    const enableStageAim = GameLogic.shouldEnableStageAimFeedback(
                        GameScene.mode === GameMode.Level,
                        !!levelData,
                        LevelManager.isScratchPack(),
                        explicitMod,
                    );
                    if (this.gameLogic) {
                        this.gameLogic.enablePowerAimFeedback = enableStageAim;
                        this.gameLogic.enableObstacleAimLine = enableStageAim;
                    }
                    if (levelData) {
                        this._levelFiles = LevelManager.getLevelFiles();
                        this._levelIndex = LevelManager.getLevelIndex();
                        this._initFromLevel(levelData);
                    } else {
                        LevelManager.clear();
                        this.startNewRound();
                    }
                });
            });
        });

        // this.uiManager.onRetry = ()=>{
        //     this.uiManager.showGameOver(false);
        //     this.uiManager.showVictory(false);
        //     this.gameLogic.score = 0;
        //     this.uiManager.setScore(0);
        //     if (this._levelIndex >= 0) {
        //         // 关卡模式：回到关卡选择
        //         LevelManager.clear();
        //         director.loadScene('levels');
        //     } else {
        //         this.level = 1;
        //         this.uiManager.setLevel(this.level);
        //         this.startNewRound();
        //     }
        // };

        // 绑定 Win 面板回调
        if (this.uiManager.uiWin) {
            // 下一关
            this.uiManager.uiWin.onBtnNextClick = () => {
                // 天梯：下一场（连胜继续，按新连胜选难度档）。
                if (GameScene.mode === GameMode.Ladder) {
                    this._restartLadder();
                    return;
                }
                this._hideRewardPopup();
                this.uiManager.closeAllOverlays();
                this.uiManager.showPlayingHUD();
                if (GameScene.mode === GameMode.Level) {
                    // 关卡模式：加载下一关
                    this._loadNextLevel();
                }
            };
            // 返回：关卡模式→选关；天梯→主菜单（与 Fail 一致）
            this.uiManager.uiWin.onBtnHomeClick = () => {
                this.uiManager.closeAllOverlays();
                UITweens.coinWipe(this.node, () => {
                    if (GameScene.mode === GameMode.Ladder) {
                        LevelManager.clear();
                        director.loadScene('main');
                    } else {
                        LevelManager.clear();
                        director.loadScene('levels');
                    }
                });
            };
        }

        // 绑定 Fail 面板回调
        if (this.uiManager.uiFail) {
            // 返回关卡选择 / 主菜单
            this.uiManager.uiFail.onBtnHomeClick = () => {
                this.uiManager.closeAllOverlays();
                UITweens.coinWipe(this.node, () => {
                    if (GameScene.mode === GameMode.Ladder) {
                        LevelManager.clear();
                        director.loadScene('main');
                    } else {
                        LevelManager.clear();
                        director.loadScene('levels');
                    }
                });
            };
            // 显示排行榜
            this.uiManager.uiFail.onBtnRankClick = () => {
                if (this.uiManager.uiRank) {
                    const entries = Leaderboard.getEntries();
                    this.uiManager.uiRank.show(entries);
                }
            };
            // 重试
            this.uiManager.uiFail.onBtnRetryClick = () => {
                // 天梯：再来一局（输了从第 1 档重新开始；平局保留连胜）。
                if (GameScene.mode === GameMode.Ladder) {
                    this._restartLadder();
                    return;
                }
                const t0 = Date.now();
                // Dev-only budget check: tap Retry -> playable board must stay under 1s.
                if (!JuiceKit.isRelease) {
                    this.scheduleOnce(() => console.log(`[Retry] board playable in ${Date.now() - t0}ms (budget 1000)`), 0);
                }
                this.uiManager.closeAllOverlays();
                this.uiManager.showPlayingHUD();
                const levelData = LevelManager.getCurrent();
                if (levelData) {
                    this._initFromLevel(levelData);
                    return;
                }
                this.uiManager.setScore(0);
                this.startNewRound();
            };
        }

        // 绑定 Rank 面板回调
        if (this.uiManager.uiRank) {
            this.uiManager.uiRank.onCloseClick = () => {
                // 关闭后回到 Fail 面板（Fail 面板仍然显示）
            };
        }

        this.uiManager.onBack = () => {
            // 天梯的回合倒计时与 AI 出手在退出确认弹窗期间暂停。
            this._ladder?.setPaused(true);
            this.uiManager.uiConfirm.open(I18n.t('confirm_quit'), (yes)=>{
                if (!yes) {
                    this._ladder?.setPaused(false);
                    return;
                }
                if (yes){
                    UITweens.coinWipe(this.node, () => {
                        if (GameScene.mode === GameMode.Ladder) {
                            // 天梯：退出后回到首页
                            LevelManager.clear();
                            director.loadScene('main');
                        }else if (GameScene.mode === GameMode.Level){
                            // 如果是关卡模式，退出后回到关卡选择
                            LevelManager.clear();
                            director.loadScene('levels');
                        }
                    });
                }
            });
        };

        // this.gameLogic.onGameStart = () => {
        //     this.uiManager.uiItemsPanel.active = true;
        //     this.uiManager.uiLevelPanel.active = true;
        //     this.uiManager.uiScorePanel.active = true;
        // }

        this.gameLogic.onGameOver = (duration: number) => {
            if (GameScene.exampleStageMode) {
                const token = ++this._exampleToken;
                this.scheduleOnce(() => {
                    if (token !== this._exampleToken || !this.node?.isValid || !GameScene.exampleStageMode) return;
                    const cur = LevelManager.getCurrent();
                    if (cur) this._initFromLevel(cur);
                }, 0.9);
                return;
            }
            if (GameScene.mode === GameMode.Ladder) {
                this._presentLadderEndOverlay(false, duration);
                return;
            }
            this.uiManager.prepareEndGameOverlay('fail');
            const uiFail = this.uiManager.uiFail;
            const currentLevel = this._levelIndex >= 0 ? this._levelIndex + 1 : this.level;
            if (uiFail) {
                uiFail.show(
                    currentLevel,
                    this.gameLogic.score,
                    duration,
                    I18n.t('fail_retry_level'),
                );
            }
        };

        this.gameLogic.onScoreUpdate = (score: number, multiplier: number) => {
            this.uiManager.setScore(score, multiplier);
        };
        this.gameLogic.onCoinsLeft = (count: number) => {
            this.uiManager.setCoinsLeft(count);
        };

        this.gameLogic.onGameWin = (duration: number) => {
            if (GameScene.exampleStageMode) {
                const token = ++this._exampleToken;
                const stageNum = Math.max(1, this._levelIndex + 1);
                if (this.gameLogic?.coinGroup?.isValid) {
                    JuiceKit.caption(this.gameLogic.coinGroup, new Vec3(0, 20, 0), `STAGE ${stageNum} WIN!`, new Color(255, 224, 90, 255), 42, true);
                }
                this.scheduleOnce(() => {
                    if (token !== this._exampleToken || !this.node?.isValid || !GameScene.exampleStageMode) return;
                    const cur = LevelManager.getCurrent();
                    if (cur) this._initFromLevel(cur);
                }, 1.5);
                return;
            }
            if (GameScene.mode === GameMode.Ladder) {
                this._presentLadderEndOverlay(true, duration);
                return;
            }
            const pending: IGachaReward[] = [];
            this._winPayoff = null;
            let finished = false;
            const finish = () => {
                if (finished || !this.node?.isValid) return;
                finished = true;
                this._presentWinOverlay(duration);
            };

            // Progress is saved first; a bad codex entry or popup error must never
            // swallow the win screen and leave the player on a frozen board.
            try {
                if (GameScene.mode == GameMode.Level && this._levelIndex >= 0) {
                    const stageId = this._levelIndex + 1;
                    StageWinReplay.save(stageId, this._exampleCoins.length);
                    const earned = CampaignProgress.recordClear(stageId, this.gameLogic.score);
                    this._winPayoff = {
                        stars: earned,
                        summary: this.gameLogic.getRoundSummary(duration),
                    };
                    if (!LevelManager.isScratchPack()) {
                        CampaignProgress.applyToLevelManager();
                    }
                    console.log('[Campaign] stage', stageId, 'cleared, stars=', earned);

                    const stageMemes = MemeCollectionManager.unlockFromStage(stageId);
                    for (const m of stageMemes) {
                        pending.push({ meme: m, isNew: true, fromPity: false, streak: 0 });
                    }
                }

                const afterRewards = () => finish();
                const rewards = pending.filter((r) => !!r?.meme);
                if (rewards.length) {
                    const popup = MemeRewardPopup.instance ?? this._ensureRewardPopup();
                    if (popup?.isValid) {
                        popup.showQueue(rewards, afterRewards);
                        return;
                    }
                }
                afterRewards();
                return;
            } catch (err) {
                console.error('[GameScene] reward step failed, showing win screen anyway:', err);
                this._hideRewardPopup();
            }
            finish();
        };

        this._ensureSoundManager(() => {
            SoundManager.instance?.playBGM(1);
        });
    }

    /** 直接 Play game 場景時主選單不會建立 SoundManager，這裡補上。 */
    private _ensureSoundManager(onReady: () => void): void {
        if (SoundManager.instance?.isValid) {
            onReady();
            return;
        }
        const scene = director.getScene();
        if (!scene) return;

        const SOUND_MANAGER_PREFAB = '332b809b-073c-41f2-9935-3e8c002012fe';
        assetManager.loadAny({ uuid: SOUND_MANAGER_PREFAB }, (err: Error | null, asset: Prefab) => {
            if (!scene.isValid || SoundManager.instance?.isValid) {
                onReady();
                return;
            }
            if (!err && asset) {
                scene.addChild(instantiate(asset));
            } else {
                const node = new Node('SoundManager');
                node.addComponent(AudioSource);
                scene.addChild(node);
                node.addComponent(SoundManager);
            }
            onReady();
        });
    }

    private onGameStart(){
        this._hideRewardPopup();
        this.uiManager.showPlayingHUD();
        if (this.tutorialManager) {
            this.tutorialManager.gameOver = false;
        }
        // Table size can change per level; measure the HUD only once it is visible again.
        this._fitCamera();
    }

    // ── 關卡模式勝利面板 ─────────────────────────────────────────────────
    private _presentWinOverlay(duration: number): void {
        const perfect = JuiceFeedbackController.notifyWin(duration);
        this.uiManager.prepareEndGameOverlay('win');
        const uiWin = this.uiManager.uiWin;
        const currentLevel = this._levelIndex >= 0 ? this._levelIndex + 1 : this.level;
        if (uiWin) {
            uiWin.show(currentLevel, this.gameLogic.score, duration, {
                perfect,
                combo: this.gameLogic.comboCount,
                nextLabelKey: 'game_next_level',
                payoff: this._winPayoff,
                perfectVfx: JuiceFeedbackController.instance?.perfectVfxPreset,
            });
            if (LevelManager.isScratchPack()) {
                uiWin.setNextEnabled(false);
            } else {
                uiWin.setNextEnabled(LevelManager.hasNextLevel());
            }
        }
    }

    private _hideRewardPopup(): void {
        const scene = this.node?.scene ?? director.getScene();
        if (!scene?.isValid) return;
        for (const popup of scene.getComponentsInChildren(MemeRewardPopup)) {
            popup.hideImmediately();
        }
    }

    /** Last-resort popup creation so campaign rewards are never silent. */
    private _ensureRewardPopup(): MemeRewardPopup | null {
        const existing = this.node.scene?.getComponentInChildren(MemeRewardPopup);
        if (existing) return existing;
        const uiCanvas = director.getScene()?.getChildByName('UICanvas');
        const canvas = uiCanvas ?? this.uiManager?.node ?? this.node;
        if (!canvas?.isValid) return null;
        const node = new Node('MemeRewardPopup');
        node.layer = canvas.layer;
        canvas.addChild(node);
        node.setSiblingIndex(canvas.children.length - 1);
        return node.addComponent(MemeRewardPopup);
    }

    // ── Meme 系統啟動 ─────────────────────────────────────────────────────
    /** 確保場景中有 JuiceFeedbackController（沒有就掛在 GameLogic 上）。 */
    private _ensureJuice(): void {
        if (JuiceFeedbackController.instance?.isValid) return;
        if (!this.gameLogic?.isValid) return;
        const juice = this.gameLogic.getComponent(JuiceFeedbackController)
            ?? this.gameLogic.addComponent(JuiceFeedbackController);
        juice.gameLogic = this.gameLogic;
    }

    /**
     * 決定本輪顯示／發聲的 meme。
     *
     * 目前用第一個「已解鎖的 starter」當預設；玩家選擇功能之後只需在這裡改
     * 讀取來源（例如 collection 的 lastSelectedMemeId），其餘系統不用動。
     */
    private _applyActiveMeme(): void {
        const pick = this._resolvePlayerMeme();
        const juice = JuiceFeedbackController.instance;
        if (pick && juice) {
            juice.setActiveMeme(pick);
            console.log('[Meme] active:', pick.id, pick.rarity);
        }
    }

    /**
     * The player's meme: the one they equipped in the Dictionary, else the starter.
     * Its voice, caption and Perfect jingle play in every mode.
     */
    private _resolvePlayerMeme(): IMemeCoinData | null {
        const equipped = MemeCollectionManager.equippedId;
        const chosen = equipped ? MemeCollectionManager.getMeme(equipped) : null;
        if (chosen) return chosen;
        const owned = MemeCollectionManager.catalogue.filter(
            (m) => MemeCollectionManager.isUnlocked(m.id),
        );
        if (!owned.length) return null;
        // Starter memes first: they are the "onboarding" coin and always owned.
        return owned.find((m) => m.unlockCondition === 'starter') ?? owned[0];
    }

    /**
     * 關卡模式：發射時清除所有 coin 的 meme 能力。
     *
     * 關卡謎題只使用作者配置的硬幣（behaviors），不套用玩家裝備的 meme 能力
     * —— 稀有 meme 絕不能 trivialise 或搞壞關卡；它只被「聽見」（語音/字幕），
     * 不被「玩到」。Punisher meme（Bomb）僅為裝飾。
     */
    private _onShotLaunch = (coin: Node): void => {
        const gl = this.gameLogic;
        if (!gl?.coinGroup?.isValid) return;
        for (const c of gl.coinGroup.children) MemeAbilityBridge.clear(c);
    };

    /** 關卡模式的隨機 fallback 桌面（無 levelData 時）。 */
    private startNewRound(){
        this._hideRewardPopup();
        if (this.gameLogic?.isValid) this.gameLogic.enabled = true;
        if (this.gameLogic) {
            this.gameLogic.enablePowerAimFeedback = false;
            this.gameLogic.enableObstacleAimLine = false;
        }
        // 删除现存硬币与场上道具（障碍物/陷阱）
        this.clearCoins();
        this.gameLogic.clearProps();

        // 注入 prefab 到 GameLogic
        this.gameLogic.blockerPrefab = this.blockerPrefab;
        this.gameLogic.mudPrefab = this.mudPrefab;
        this.gameLogic.explosionPrefab = this.explosionPrefab;

        const tier = this.level;
        const inc = this.tableController.gapWidthIncrement;
        this.tableController.gapWidth = this._baseGapWidth + tier * inc;
        const gapCount = ((tier - 1) % 4) + 1;
        this.tableController.generateRandomGaps(gapCount);
        // 同步缺口数据到 GameLogic（反弹跳过 + 侧边反弹用）
        this.gameLogic.gaps = this.tableController.gaps.slice();
        this.gameLogic.gapWidth = this.tableController.gapWidth;

        // 绘制绿色桌面 + 围墙（含缺口）
        this.tableController.drawTable();
        const coinCount = 6;
        let coinPositions = this.roundManager.newRound(
            this.tableController.tableWidth,
            this.tableController.tableHeight,
            this.gameLogic.coinRadius,
            coinCount,
            this.gameLogic.wallThickness,
        );

        // 根据coin数量和位置生成coin
        const radius = this.gameLogic.coinRadius;
        for (let i=0; i<coinCount; i++){
            let coin = instantiate(this.coinPrefab);
            this.gameLogic.coinGroup.addChild(coin);
            coin.setPosition(coinPositions[i]);
            // 按 coinRadius 设置外观尺寸和碰撞器
            coin.setScale(1, 1, 1);
            const ut = coin.getComponent(UITransform);
            if (ut) ut.setContentSize(radius * 2, radius * 2);
            const cc = coin.getComponent(CircleCollider2D);
            if (cc) cc.radius = radius;
            // 注入 GameLogic 引用，用于弹射后通知状态切换
            let ctrl = coin.addComponent(CoinController);
            ctrl.setGameLogic(this.gameLogic);
        }

        // 生成随机道具
        const props = this.roundManager.generateRandomProps(
            this.tableController.tableWidth,
            this.tableController.tableHeight,
            this.gameLogic.wallThickness,
            this.gameLogic.coinRadius,
            coinPositions,
            this.level,
        );
        for (const prop of props) {
            if (prop.type === 'blocker') {
                this.gameLogic.spawnBlockerAt(prop.x, prop.y, prop.radius);
            } else if (prop.type === 'mud') {
                this.gameLogic.spawnMudAt(prop.x, prop.y, prop.radius);
            } else if (prop.type === 'bomb') {
                this.gameLogic.spawnBombCoinAt(this.bomberPrefab, prop.x, prop.y, prop.radius);
            }
        }

        this.gameLogic.beginLevel();
        this.uiManager.setScore(0);
        this.gameLogic.waitingPlayerOperation();
        this._applyActiveMeme();

        if (this._memesConfig) {
            this._applyCoinConfig(this.coinId);
        }
        this.onGameStart();
        this.tutorialManager?.skipTutorial();
    }

    // ── 天梯模式 ────────────────────────────────────────────────────────

    /**
     * 建立天梯桌面：两枚持久发射硬币 + 固定数量的公共硬币。
     * 不使用关卡 / Scratch / 教程；超时、轮流出手和胜负由 LadderManager 处理。
     */
    private _startLadder(): void {
        const gl = this.gameLogic;
        if (!gl?.isValid) return;

        this._hideRewardPopup();
        this.clearCoins();
        gl.clearProps();
        gl.enabled = true;
        // 与闯关一致的通用瞄准处理：射线接近目标硬币（判定会碰撞）时显示碰撞位置。
        gl.enableObstacleAimLine = true;
        gl.enablePowerAimFeedback = true;

        // 封闭桌面：天梯硬币只在桌内运动，不会掉出缺口。
        this.tableController.tableWidth = 1280;
        this.tableController.tableHeight = 720;
        this.tableController.gaps = [];
        this.tableController.gapWidth = 0;
        gl.tableWidth = this.tableController.tableWidth;
        gl.tableHeight = this.tableController.tableHeight;
        gl.wallThickness = this.tableController.wallThickness;
        gl.gaps = [];
        gl.gapWidth = 0;
        this.tableController.drawTable();

        // 天梯不需要新手教程或闲置手势提示。
        if (this.tutorialManager) {
            this.tutorialManager.skipTutorial();
            this.tutorialManager.enabled = false;
            gl.tutorialManager = null;
        }

        this._ladder = gl.getComponent(LadderManager) ?? gl.addComponent(LadderManager);
        // Walls and mud traps reuse the campaign prefabs.
        gl.blockerPrefab = this.blockerPrefab;
        gl.mudPrefab = this.mudPrefab;
        // Meme faces: memes.json skin keys ("1", "2", ...) or codex meme ids.
        const sync = gl.getComponent(AssetSyncManager) ?? gl.addComponent(AssetSyncManager);
        this._ladder.skinApplier = (coin, memeKey) => {
            // Tagged so the equipped-skin pass (_applyCoinConfig) never repaints a ladder face.
            MemeCoinTag.tag(coin, memeKey);
            const codex = MemeCollectionManager.getMeme(memeKey);
            const url = codex?.coinTextureUrl;
            if (url) sync.applyCoinSkin(coin, { default: url, idle: url, aim: url, shot: url, hitted: url });
            else CoinController.applyMemeAppearance(coin, memeKey);
        };
        // Difficulty, board size, obstacles and passes follow the saved win streak (ladder.json, n8n-publishable).
        const streak = MemeCollectionManager.streak;
        this._ladder.applyTier(
            LadderContent.tierFor(streak),
            LadderContent.tierIndex(streak),
            streak,
            LadderContent.data.memePool,
        );
        if (!this._ladder.setup(gl)) {
            console.error('[Ladder] 桌面初始化失败');
            return;
        }
        gl.ladder = this._ladder;
        gl.beginLevel();

        this.uiManager.setScore(0);
        this.uiManager.setLevel(1);

        this._ladder.startGame();
        DvdBackdrop.setActive(true);
        LevelGuideHUD.hide();
        this.onGameStart();

        // 天梯的比分、回合、剩余公共硬币都集中显示在顶部天梯 HUD，
        // 隐藏原有的关卡 / 得分 / 剩余标签，避免和它重叠。
        if (this.uiManager.uiLevelPanel) this.uiManager.uiLevelPanel.active = false;
        if (this.uiManager.uiScorePanel) this.uiManager.uiScorePanel.active = false;
        if (this.uiManager.labelCoinsLeft?.node) this.uiManager.labelCoinsLeft.node.active = false;
        const stats = gl.coinGroup.getChildByName('WorldStats');
        if (stats) stats.active = false;

        this._ladder.setHudVisible(true);
        this._fitCamera();
    }

    /**
     * 天梯结算：记录连胜 / 抽奖 → 奖励弹窗 → 结算面板（下一场 / 再来一局 / 退出）。
     *
     * Progress is committed before any UI, and every UI step is wrapped so a bad
     * codex entry or popup can never leave the player on a frozen board.
     */
    private _presentLadderEndOverlay(playerWon: boolean, duration: number): void {
        const result = this._ladder?.result ?? (playerWon ? 'win' : 'lose');
        this._ladder?.setPaused(false);
        this._ladder?.setHudVisible(false);
        this.uiManager.uiConfirm?.close();
        // 结果面板之上会露出音乐按钮的渲染顺序，结算时隐藏。
        if (this.uiManager.buttonMusicSwith?.node) this.uiManager.buttonMusicSwith.node.active = false;

        if (result === 'win') {
            const rewards: IGachaReward[] = [];
            let payoff: IWinPayoff | null = null;
            let tierUp: string | null = null;
            let milestone = 0;
            try {
                const streakFrom = MemeCollectionManager.streak;
                const bestBefore = MemeCollectionManager.bestStreak;
                const pityBefore = MemeCollectionManager.pityStatus;
                const tierBefore = LadderContent.tierIndex(streakFrom);

                const streakTo = MemeCollectionManager.recordLadderWin();
                for (const m of MemeCollectionManager.collectProgressionUnlocks()) {
                    rewards.push({ meme: m, isNew: true, fromPity: false, streak: streakTo });
                }
                if (winEarnsPull(LadderContent.data, streakTo)) {
                    const pull = MemeCollectionManager.pullLadderReward();
                    if (pull) rewards.push(pull);
                }
                const pityAfter = MemeCollectionManager.pityStatus;
                payoff = {
                    streakFrom,
                    streakTo,
                    bestBefore,
                    pity: pityAfter
                        ? { progressFrom: pityBefore?.progress ?? 0, progress: pityAfter.progress, winsLeft: pityAfter.winsLeft }
                        : null,
                };
                const tierAfter = LadderContent.tierIndex(streakTo);
                if (tierAfter > tierBefore) tierUp = LadderContent.tierFor(streakTo).name;
                if (isMilestone(LadderContent.data, streakTo)) milestone = streakTo;
                console.log('[Ladder] win, streak', streakFrom, '->', streakTo, 'rewards', rewards.length);
            } catch (err) {
                console.error('[Ladder] recording win failed, showing panel anyway:', err);
            }

            const showPanel = () => {
                if (!this.node?.isValid) return;
                this._showLadderWinPanel(duration, payoff, tierUp, milestone);
            };
            const queue = rewards.filter((r) => !!r?.meme);
            if (queue.length) {
                try {
                    const popup = MemeRewardPopup.instance ?? this._ensureRewardPopup();
                    if (popup?.isValid) {
                        popup.showQueue(queue, showPanel);
                        return;
                    }
                } catch (err) {
                    console.error('[Ladder] reward popup failed:', err);
                    this._hideRewardPopup();
                }
            }
            showPanel();
            return;
        }

        let streakLost = 0;
        if (result === 'lose') {
            try {
                streakLost = MemeCollectionManager.recordLadderLoss();
            } catch (err) {
                console.error('[Ladder] recording loss failed:', err);
            }
        }
        const pity = MemeCollectionManager.pityStatus;

        this.uiManager.prepareEndGameOverlay('fail');
        const uiFail = this.uiManager.uiFail;
        if (!uiFail) return;
        const playerScore = this._ladder?.playerScore ?? this.gameLogic.score;
        const aiScore = this._ladder?.aiScore ?? 0;
        const isDraw = result === 'draw';
        uiFail.show(
            playerScore,
            aiScore,
            duration,
            LadderContent.t(isDraw ? 'ladder_next_match' : 'ladder_try_again'),
            { streakLost, pityWinsLeft: pity?.winsLeft ?? 0 },
        );
        this._setPanelKey(uiFail.level, 'LevelKey', 'ladder_your_score');
        this._setPanelKey(uiFail.score, 'ScoreKey', 'ladder_ai_score');
        this._setPanelHead(uiFail.node, isDraw ? 'ladder_draw_title' : 'ladder_lose_title');
        if (uiFail.btnRetry) uiFail.btnRetry.active = true;
        if (uiFail.btnRank) uiFail.btnRank.active = false;
        if (uiFail.btnHome) uiFail.btnHome.active = true;
        if (isDraw && MemeCollectionManager.streak > 0) {
            this._panelCaption(uiFail.node, LadderContent.t('ladder_streak_kept', { n: MemeCollectionManager.streak }), new Color(255, 214, 90, 255));
        }
    }

    private _showLadderWinPanel(duration: number, payoff: IWinPayoff | null, tierUp: string | null, milestone: number): void {
        const playerScore = this._ladder?.playerScore ?? this.gameLogic.score;
        const aiScore = this._ladder?.aiScore ?? 0;
        this.uiManager.prepareEndGameOverlay('win');
        const uiWin = this.uiManager.uiWin;
        if (!uiWin) return;
        uiWin.show(playerScore, aiScore, duration, { nextLabelKey: 'ladder_next_match', payoff });
        this._setPanelKey(uiWin.level, 'LevelKey', 'ladder_your_score');
        this._setPanelKey(uiWin.score, 'ScoreKey', 'ladder_ai_score');
        this._setPanelHead(uiWin.node, 'ladder_win_title');
        uiWin.setNextEnabled(true);
        if (uiWin.btnNext) uiWin.btnNext.active = true;
        if (uiWin.btnHome) uiWin.btnHome.active = true;

        // Rank-up beats milestone beats nothing; both are rare, so they get the big caption.
        const gold = new Color(255, 214, 90, 255);
        if (tierUp) {
            this._panelCaption(uiWin.node, LadderContent.t('ladder_rank_up', { tier: tierUp }), gold);
            SoundManager.instance?.playCollisionCoin(1.5);
        } else if (milestone > 0) {
            this._panelCaption(uiWin.node, LadderContent.t('ladder_milestone', { n: milestone }), gold);
        }
    }

    /** Big caption above a result panel's board, after the panel has popped in. */
    private _panelCaption(panel: Node | null, text: string, color: Color): void {
        if (!panel?.isValid || !text) return;
        const host = panel.getChildByName('Board') ?? panel;
        const h = host.getComponent(UITransform)?.height ?? 300;
        this.scheduleOnce(() => {
            if (!host.isValid || !panel.activeInHierarchy) return;
            JuiceKit.caption(host, new Vec3(0, h / 2 + 36, 0), text, color, 34, true);
            UITweens.burst(host, 'confetti', new Vec3(0, h / 2 + 20, 0), 1);
        }, 0.35);
    }

    /** Next match / try again: reload the game scene in Ladder mode (tier re-picked from the new streak). */
    private _restartLadder(): void {
        this.uiManager.closeAllOverlays();
        this._hideRewardPopup();
        UITweens.coinWipe(this.node, () => director.loadScene('game'));
    }

    /** UIWin / UIFail 的 Value 与同级的 LevelKey / ScoreKey 是兄弟节点。 */
    private _setPanelKey(value: Label | null, keyNodeName: string, textKey: string): void {
        const keyNode = value?.node?.parent?.getChildByName(keyNodeName);
        const label = keyNode?.getComponent(Label);
        if (label) {
            label.string = I18n.t(textKey);
            // The key box is sized for "Level"/"Score"; longer ladder keys were clipped ("Your sc").
            label.overflow = Label.Overflow.SHRINK;
            label.enableWrapText = false;
        }
    }

    private _setPanelHead(panel: Node | null, textKey: string): void {
        const head = panel?.getChildByName('Board')?.getChildByName('head');
        if (!head) return;
        const label = head.getComponent(Label) ?? head.getComponentInChildren(Label);
        if (label) label.string = I18n.t(textKey);
    }

    /** 构建当前关卡的统一教程步骤：数据驱动（CampaignConfig）+ 动态道具介绍 */
    private _buildTutorialSteps(data: LevelData): TutorialStep[] {
        const steps: TutorialStep[] = [];

        const stage = getStage(this._levelIndex + 1);

        // Ability chapters: one callout on the first coin of each new ability.
        for (const kind of stage?.introduces ?? []) {
            const item = data.coins.find((c) => abilityOfLevelItem(c as never) === kind) as { x: number; y: number } | undefined;
            if (!item) continue;
            steps.push({ type: 'intro', hintKey: `tutorial_${kind}_intro`, x: item.x, y: item.y, radius: 44 });
        }
        if (!stage?.tutorial) return steps;

        // Goal banner first: "这里要做什么"
        steps.push({ type: 'intro', hintKey: stage.tutorial.introKey, x: 0, y: 0, radius: 0 });

        // 动态生成 block/mud 介绍步骤（从关卡数据提取位置和大小）
        for (const item of data.coins) {
            if (item.type === 'block') {
                steps.push({ type: 'intro', hintKey: 'tutorial_block_intro', x: item.x, y: item.y, radius: item.radius });
            } else if (item.type === 'mud') {
                steps.push({ type: 'intro', hintKey: 'tutorial_mud_intro', x: item.x, y: item.y, radius: item.radius });
            }
        }

        // 数据驱动拖拽步骤
        for (const drag of stage.tutorial.drags) {
            steps.push({
                type: 'drag',
                hintKey: drag.hintKey,
                sourceCoinIndex: drag.source,
                targetCoinIndex: drag.target,
                isFinal: drag.final === true,
                powerFeedback: drag.powerFeedback === true,
            });
        }

        return steps;
    }

    /** 按关卡 JSON 配置初始化桌面、硬币、障碍物、陷阱 */
    private _initFromLevel(data: LevelData | null): void {
        if (!data) {
            this.startNewRound();
            return;
        }
        const enableStageAim = GameLogic.shouldEnableStageAimFeedback(
            GameScene.mode === GameMode.Level,
            true,
            LevelManager.isScratchPack(),
            ModAutoBoot.hasExplicitModQuery(),
        );
        if (this.gameLogic) {
            this.gameLogic.enablePowerAimFeedback = enableStageAim;
            this.gameLogic.enableObstacleAimLine = enableStageAim;
        }
        this._hideRewardPopup();
        this.clearCoins();
        this.gameLogic.clearProps();

        // 注入 prefab 到 GameLogic
        this.gameLogic.blockerPrefab = this.blockerPrefab;
        this.gameLogic.mudPrefab = this.mudPrefab;
        this.gameLogic.explosionPrefab = this.explosionPrefab;

        // 桌面尺寸
        this.tableController.tableWidth = data.width;
        this.tableController.tableHeight = data.height;
        this.gameLogic.tableWidth = data.width;
        this.gameLogic.tableHeight = data.height;

        // 围墙厚度
        const wallThickness = data.wall.thickness;
        this.tableController.wallThickness = wallThickness;
        this.gameLogic.wallThickness = wallThickness;
        this.tableController.gaps = [];
        this.tableController.gapWidth = 0;
        this.gameLogic.gaps = [];
        this.gameLogic.gapWidth = 0;

        this.tableController.drawTable();

        const sync = this.gameLogic.getComponent(AssetSyncManager)
            ?? this.gameLogic.addComponent(AssetSyncManager);
        // 桌面熱換皮（felt / wall URL、preset、Base64）
        if (data.table) sync.applyTableConfig(this.tableController, data.table);

        // 条目：按 type 字段区分硬币/障碍物/陷阱/炸弹硬币
        const spawnedCoins: Node[] = [];
        for (const item of data.coins) {
            if (item.type === 'block') {
                this.gameLogic.spawnBlockerAt(item.x, item.y, item.radius);
            } else if (item.type === 'mud') {
                this.gameLogic.spawnMudAt(item.x, item.y, item.radius);
            } else if (item.type === 'bomb') {
                this.gameLogic.spawnBombCoinAt(this.bomberPrefab, item.x, item.y, item.radius);
            } else if (item.type === 'coin') {
                const node = sync.spawnConfiguredCoin(this.gameLogic, this.coinPrefab, {
                    type: 'coin',
                    x: item.x,
                    y: item.y,
                    class: item.class,
                    canshot: item.canshot,
                    behaviors: item.behaviors,
                    memeId: item.memeId,
                    skin: item.skin,
                    skinKey: item.skinKey,
                    radius: item.radius,
                });
                spawnedCoins.push(node ?? this.gameLogic.spawnCoinAt(this.coinPrefab, item.x, item.y));
                const coin = spawnedCoins[spawnedCoins.length - 1];
                // Codex meme on the table: hitting it plays its voice and spots it.
                const codexMeme = item.memeId ? MemeCollectionManager.getMeme(item.memeId) : null;
                if (codexMeme) {
                    MemeCoinTag.tag(coin, codexMeme.id);
                    // Codex art too, so memes missing from the skin index still show their face.
                    const u = codexMeme.coinTextureUrl;
                    if (u) sync.applyCoinSkin(coin, { default: u, idle: u, aim: u, shot: u, hitted: u });
                }
                MemeChainLink.tagCoin(coin, codexMeme?.id ?? item.memeId ?? null, (spawnedCoins.length - 1) % 2);
            } else if (item.type === 'decoy') {
                // Fake coin: a hard shot ghosts through it, a soft one hits it.
                const decoy = this.gameLogic.spawnDecoyCoinAt(this.coinPrefab, item.x, item.y, item.radius);
                // A fake coin never takes the opening shot (it can still become the shooter once hit).
                const dc = decoy.getComponent(CoinController);
                if (dc) dc.openingLocked = true;
                spawnedCoins.push(decoy);
            }
        }
        this.gameLogic.beginLevel();
        this.gameLogic.waitingPlayerOperation();
        this._applyActiveMeme();

        // 更新 UI 关卡显示 + 恢复游玩 HUD（避免 Win/Fail 残留）
        this.uiManager.setLevel(this._levelIndex + 1);
        this.uiManager.setScore(0);
        this.onGameStart();

        // Disable Tornado effect in Level Mode so hits and Chain Strikes stay crisp & clean.
        if (GameScene.mode === GameMode.Level && this.gameLogic?.hitEffectManager) {
            this.gameLogic.hitEffectManager.enableTornado = false;
        }
        // Mutually-exclusive table hazard: Edge Holes and Bounce DVD NEVER appear at the same time!
        const hasAuthoredHoles = (this.tableController?.gaps?.length ?? 0) > 0;
        if (hasAuthoredHoles) {
            DvdBackdrop.setActive(false);
        } else if (GameScene.exampleStageMode || this._levelIndex + 1 <= 2) {
            DvdBackdrop.setActive(false);
        } else if (data.dvd) {
            DvdBackdrop.setActive(true);
        } else {
            const roll = Math.random();
            if (roll < 0.35 && this.tableController) {
                const holes = TableController.randomEdgeHoles(this.tableController.tableWidth, this.tableController.tableHeight, 2);
                const holeW = 108;
                this.tableController.gaps = holes;
                this.tableController.gapWidth = holeW;
                this.gameLogic.gaps = holes;
                this.gameLogic.gapWidth = holeW;
                this.tableController.drawTable();
                DvdBackdrop.setActive(false);
            } else if (roll < 0.70) {
                DvdBackdrop.setActive(true);
            } else {
                DvdBackdrop.setActive(false);
            }
        }
        this.gameLogic.inputLocked = GameScene.exampleStageMode;
        this._exampleCoins = spawnedCoins.slice();
        if (GameScene.exampleStageMode) {
            LevelGuideHUD.hide();
            this.tutorialManager?.skipTutorial();
            this._exampleSavedShots = StageWinReplay.load(this._levelIndex + 1, spawnedCoins.length);
            this._exampleShotIdx = 0;
            this._startStageExampleAutoPlay();
            return;
        }
        // Real play: record clean winning shots so future "▶" replays the exact winning clear!
        if (GameScene.mode === GameMode.Level) {
            StageWinReplay.beginAttempt();
            this.gameLogic.onShotLaunch = (coin: Node) => {
                this._onShotLaunch(coin);
                if (GameScene.exampleStageMode) return;
                const idx = this._exampleCoins.indexOf(coin);
                const v = this.gameLogic.lastLaunchVelocity;
                if (idx >= 0) StageWinReplay.pushShot(idx, v.x, v.y);
            };
            this.gameLogic.onShotRewind = () => {
                if (!GameScene.exampleStageMode) StageWinReplay.popRewoundShot();
            };
        }
        this._destroyExampleHud();
        if (GameScene.mode === GameMode.Level) LevelGuideHUD.ensure();
        else LevelGuideHUD.hide();

        // Campaign only: guided tutorial on stages 1–4 (+ block/mud intro). Never in Ladder.
        const stageCfg = getStage(this._levelIndex + 1);
        if (GameScene.mode === GameMode.Level && this._levelIndex >= 0 && this.tutorialManager
            && (isTutorialStage(this._levelIndex + 1) || !!stageCfg?.introduces?.length)) {
            this.tutorialManager.skipTutorial();
            this.tutorialManager.gameLogic = this.gameLogic;
            this.tutorialManager.uiManager = this.uiManager;
            this.gameLogic.tutorialManager = this.tutorialManager;

            const steps = this._buildTutorialSteps(data);
            if (steps.length > 0) {
                this.tutorialManager.startTutorial(steps);
                // Same frame as the level appears: snap, don't visibly zoom into the tutorial framing.
                this._fitCamera();
            }
        }
    }

    /**
     * Destroy only physics coins. coinGroup also hosts WorldStats / RunAura / DragArrow,
     * which their owners cache by reference; detaching them made those overlays vanish
     * after the first retry while the orphaned coins kept their tweens alive.
     */
    private clearCoins(){
        const group = this.gameLogic.coinGroup;
        for (const child of group.children.slice()) {
            if (!child.getComponent(RigidBody2D)) continue;
            Tween.stopAllByTarget(child);
            child.removeFromParent();
            child.destroy();
        }
    }

    /** 加载下一关，或显示最终胜利 */
    private _loadNextLevel(): void {
        // Scratch solo pack has no next file level
        if (LevelManager.isScratchPack()) {
            this.gameLogic.enabled = false;
            this.uiManager.prepareEndGameOverlay('win');
            this.uiManager.uiWin?.show(this.level, this.gameLogic.score, 0);
            this.uiManager.uiWin?.setNextEnabled(false);
            return;
        }
        this._levelIndex++;
        if (this._levelIndex < this._levelFiles.length) {
            const levelFile = this._levelFiles[this._levelIndex];
            const stageId = this._levelIndex + 1;

            const go = (levelData: LevelData) => {
                LevelManager.setCurrent(levelData);
                this._initFromLevel(levelData);
            };

            // CDN-first so Next Stage picks up editor saves without a rebuild.
            CdnLevelSource.load(stageId, (remote) => {
                if (remote) {
                    go(remote);
                    return;
                }
                const path = LevelManager.toDataPath(levelFile);
                DataProvider.loadJson(path, (err, data) => {
                    if (err) {
                        console.error(`Failed to load next level ${path}:`, err);
                        return;
                    }
                    go(data as LevelData);
                });
            });
        } else {
            // 最后一关通关，显示最终胜利
            this.gameLogic.enabled = false;
            this.uiManager.prepareEndGameOverlay('win');
            this.uiManager.uiWin?.show(this.level, this.gameLogic.score, 0);
            this.uiManager.uiWin?.setNextEnabled(false);
        }
    }

    onDestroy() {
        this._exampleToken++;
        this.unschedule(this._onExampleTick);
        GameScene.exampleStageMode = false;
        this._destroyExampleHud();
        AndroidBack.clearHandler(this._onAndroidBack);
        input.off(Input.EventType.KEY_DOWN, this._onKeyDown, this);
        screen.off('window-resize', this._fitCameraSoon, this);
        view.off('design-resolution-changed', this._fitCameraSoon, this);
        if (this.gameLogic?.isValid) {
            this.gameLogic.uiTapBlocker = null;
            this.gameLogic.onShotLaunch = null;
            this.gameLogic.onShotRewind = null;
            this.gameLogic.ladder = null;
        }
        if (this.tutorialManager?.isValid) this.tutorialManager.onLayoutChanged = null;
    }

    /**
     * Android Back in a match, most-specific first:
     * open dialog → Cancel; reward popup → skip; result panel → its home button;
     * playing → the same quit-confirm as the on-screen back arrow.
     */
    private _onAndroidBack = (): boolean => {
        if (UITweens.isNavigating) return true;
        if (LevelGuideHUD.closeIfOpen()) return true;
        const ui = this.uiManager;
        if (!ui) return false;
        if (ui.uiConfirm?.isOpen) {
            ui.uiConfirm.cancel();
            return true;
        }
        const popup = MemeRewardPopup.instance;
        if (popup?.isValid && popup.node.activeInHierarchy) {
            popup.dismiss();
            return true;
        }
        if (ui.uiWin?.node.activeInHierarchy) {
            ui.uiWin.onBtnHomeClick?.();
            return true;
        }
        if (ui.uiRank?.node.activeInHierarchy) {
            ui.uiRank.close();
            return true;
        }
        if (ui.uiFail?.node.activeInHierarchy) {
            ui.uiFail.close();
            ui.uiFail.onBtnHomeClick?.();
            return true;
        }
        ui.onBack?.();
        return true;
    };

    // ── Live In-Engine Stage Example Auto-Play (matches Ladder Example UX) ──

    private _startStageExampleAutoPlay(): void {
        this._exampleToken++;
        this._exampleBusy = false;
        this._buildExampleHud();
        this.unschedule(this._onExampleTick);
        this.schedule(this._onExampleTick, 0.25, undefined, 0.45);
    }

    private _onExampleTick = (): void => {
        if (!this.node?.isValid || !GameScene.exampleStageMode) {
            this.unschedule(this._onExampleTick);
            return;
        }
        this.gameLogic?.resetIdleTimer();
        this._stepStageExample(this._exampleToken);
    };

    private _stepStageExample(token: number): void {
        const gl = this.gameLogic;
        if (!gl?.isValid || !gl.coinGroup?.isValid || this._exampleBusy) return;
        if (gl.isAwaitingTapRewind) {
            this._exampleShotIdx = Math.max(0, this._exampleShotIdx - 1);
            gl.startTimeReverse();
            return;
        }
        if (!gl.isWaitingPlayer) return;

        // Collect all live physics coins
        const coins: Node[] = [];
        let lockedShooter: Node | null = null;
        for (const c of gl.coinGroup.children) {
            if (!c?.isValid || !c.active) continue;
            const ctrl = c.getComponent(CoinController);
            if (!ctrl || ctrl.isKnockingOut) continue;
            coins.push(c);
            if (ctrl.allowedOperation && !lockedShooter) lockedShooter = c;
        }
        if (coins.length < 2) return;
        if (!lockedShooter && gl.hasPendingShooter) return;

        // 0. If we have a saved winning clear for this stage, replay that exact shot directly!
        const saved = this._exampleSavedShots?.[this._exampleShotIdx] ?? null;
        if (saved) {
            const savedShooter = this._exampleCoins[saved.coinIndex];
            if (savedShooter?.isValid && savedShooter.active
                && (!lockedShooter || savedShooter.getComponent(CoinController)?.allowedOperation)) {
                const shotNo = this._exampleShotIdx + 1;
                const isFinalShot = coins.length === 2;
                if (this._exampleTipLbl?.isValid) {
                    const { tip } = this._stageTipsAndTricks(Math.max(1, this._levelIndex + 1));
                    this._exampleTipLbl.string = isFinalShot ? `Final Shot! K.O. · ${tip}` : `Shot ${shotNo} · ${tip}`;
                }
                this._exampleBusy = true;
                const spd = Math.max(1, Math.hypot(saved.vx, saved.vy));
                const pull = Math.min(340, Math.max(120, spd / Math.max(0.5, gl.velocityFactor)));
                gl.drawAimLine(
                    savedShooter.position.x,
                    savedShooter.position.y,
                    (saved.vx / spd) * pull,
                    (saved.vy / spd) * pull,
                    savedShooter,
                );
                this.scheduleOnce(() => {
                    if (token !== this._exampleToken || !this.node?.isValid || !GameScene.exampleStageMode) return;
                    gl.clearAimLine();
                    this._exampleBusy = false;
                    if (!savedShooter?.isValid || !savedShooter.active || !gl.isWaitingPlayer) return;
                    this._exampleShotIdx++;
                    gl.launchCoin(savedShooter, new Vec2(saved.vx, saved.vy));
                }, 0.45);
                return;
            }
            // Saved shot no longer matches the live board; fall back cleanly to the solver.
            this._exampleSavedShots = null;
        }

        // 1. Prefer the exact authored winning route from CampaignConfig (Stages 1–4)
        const stageCfg = getStage(this._levelIndex + 1);
        const drags = stageCfg?.tutorial?.drags ?? [];
        let shooter: Node | null = null;
        let bestTarget: Node | null = null;

        if (drags.length > 0 && this._exampleShotIdx < drags.length) {
            const planned = drags[this._exampleShotIdx];
            const ps = this._exampleCoins[planned.source];
            const pt = this._exampleCoins[planned.target];
            if (ps?.isValid && ps.active && pt?.isValid && pt.active && ps !== pt) {
                // Only use planned source if it's currently allowed (opening shot or matches relay lock)
                if (!lockedShooter || ps.getComponent(CoinController)?.allowedOperation) {
                    shooter = ps;
                    bestTarget = pt;
                }
            }
        }

        // 2. General winning solver (Stages 5+ or fallback): pick cleanest unobstructed shot
        if (!shooter) shooter = lockedShooter ?? coins[0];
        const targets = coins.filter((c) => c !== shooter);
        const blockers = gl.getBlockerCircles();
        const r = gl.coinRadius;

        if (!bestTarget || !bestTarget.isValid || !bestTarget.active || bestTarget === shooter) {
            let bestScore = Infinity;
            bestTarget = targets[0];
            for (const t of targets) {
                const dxT = t.position.x - shooter.position.x;
                const dyT = t.position.y - shooter.position.y;
                const d = Math.hypot(dxT, dyT);
                const clearCoins = targets.every((o) => o === t || this._segPointDist(o.position.x, o.position.y, shooter!.position, t.position) >= r * 2.15);
                const clearBlks = blockers.every((b) => this._segPointDist(b.x, b.y, shooter!.position, t.position) >= b.r + r * 1.1);
                // Penalize shots where another coin sits directly behind `t` (risk of chain foul)
                const uxT = dxT / Math.max(1, d);
                const uyT = dyT / Math.max(1, d);
                const behindEnd = new Vec3(t.position.x + uxT * 180, t.position.y + uyT * 180, 0);
                const clearBehind = targets.every((o) => o === t || this._segPointDist(o.position.x, o.position.y, t.position, behindEnd) >= r * 2.1);

                const penalty = (clearCoins ? 0 : 10000) + (clearBlks ? 0 : 10000) + (clearBehind ? 0 : 600);
                const score = d + penalty;
                if (score < bestScore) {
                    bestScore = score;
                    bestTarget = t;
                }
            }
        }

        // Update top banner with live shot progress + tip
        const shotNo = this._exampleShotIdx + 1;
        const isFinalShot = coins.length === 2;
        if (this._exampleTipLbl?.isValid) {
            const { tip } = this._stageTipsAndTricks(Math.max(1, this._levelIndex + 1));
            this._exampleTipLbl.string = isFinalShot ? `Final Shot! K.O. · ${tip}` : `Shot ${shotNo} · ${tip}`;
        }

        // Show crisp aim line so the player clearly sees the winning shot before launch
        this._exampleBusy = true;
        const dx = bestTarget.position.x - shooter.position.x;
        const dy = bestTarget.position.y - shooter.position.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const ux = dx / dist;
        const uy = dy / dist;
        const pull = Math.min(340, Math.max(140, dist * 0.6));
        gl.drawAimLine(shooter.position.x, shooter.position.y, ux * pull, uy * pull, shooter);

        this.scheduleOnce(() => {
            if (token !== this._exampleToken || !this.node?.isValid || !GameScene.exampleStageMode) return;
            gl.clearAimLine();
            this._exampleBusy = false;
            if (!shooter?.isValid || !shooter.active || !gl.isWaitingPlayer) return;
            // Controlled physics-matched speed: strong enough to hit cleanly, avoids blasting into chain fouls!
            const speed = Math.min(1180, Math.max(480, dist * 3.2 + 160));
            this._exampleShotIdx++;
            gl.launchCoin(shooter, new Vec2(ux * speed, uy * speed));
        }, 0.5);
    }

    private _segPointDist(px: number, py: number, a: Vec3, b: Vec3): number {
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        if (len2 < 1e-6) return Math.hypot(px - a.x, py - a.y);
        const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / len2));
        return Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy));
    }

    private _buildExampleHud(): void {
        this._destroyExampleHud();
        const uiCanvas = director.getScene()?.getChildByName('UICanvas');
        if (!uiCanvas?.isValid) return;

        // Top-center Example banner with stage-specific Tips & Tricks (matches Ladder's EXAMPLE banner)
        const banner = new Node('StageExample_Banner');
        banner.layer = uiCanvas.layer;
        uiCanvas.addChild(banner);
        const bw = 490;
        const bh = 86;
        banner.addComponent(UITransform).setContentSize(bw, bh);
        const bwgt = banner.addComponent(Widget);
        bwgt.isAlignTop = true;
        bwgt.isAbsoluteTop = true;
        bwgt.top = 10 + HudSafeArea.insets().top;
        bwgt.isAlignHorizontalCenter = true;
        bwgt.horizontalCenter = 0;
        bwgt.updateAlignment();

        banner.angle = -1.2;
        const bg = banner.addComponent(Graphics);
        SketchDraw.box(bg, -bw / 2, -bh / 2, bw, bh, SKETCH_YELLOW, 301, {
            paperBase: true,
            scribbleDensity: 13,
            inkWidth: 2.8,
            wobble: 2.8,
        });

        const stageNum = Math.max(1, this._levelIndex + 1);
        const { tip, trick } = this._stageTipsAndTricks(stageNum);
        this._makeExampleLbl(banner, 0, 26, bw - 24, 14, new Color(84, 72, 62, 240), `STAGE ${stageNum} · WIN EXAMPLE`);
        const tipLbl = this._makeExampleLbl(banner, 0, 2, bw - 26, 17, SKETCH_INK, tip);
        tipLbl.overflow = Label.Overflow.SHRINK;
        this._exampleTipLbl = tipLbl;
        const trickLbl = this._makeExampleLbl(banner, 0, -22, bw - 26, 14, new Color(64, 56, 48, 235), trick);
        trickLbl.overflow = Label.Overflow.SHRINK;
        this._exampleBanner = banner;

        // Bottom-center "Play Now" button (exact same style as Ladder's Play Now!)
        const btn = new Node('StageExample_PlayNow');
        btn.layer = uiCanvas.layer;
        uiCanvas.addChild(btn);
        const pw = 196;
        const ph = 58;
        btn.addComponent(UITransform).setContentSize(pw, ph);
        const pwgt = btn.addComponent(Widget);
        pwgt.isAlignBottom = true;
        pwgt.isAbsoluteBottom = true;
        pwgt.bottom = 18 + HudSafeArea.insets().bottom;
        pwgt.isAlignHorizontalCenter = true;
        pwgt.horizontalCenter = 0;
        pwgt.updateAlignment();

        btn.angle = 1.8;
        const pg = btn.addComponent(Graphics);
        SketchDraw.box(pg, -pw / 2, -ph / 2, pw, ph, SKETCH_BLUE, 302, {
            paperBase: false,
            scribbleDensity: 8,
            inkWidth: 2.8,
            wobble: 2.6,
        });

        this._makeExampleLbl(btn, 0, 0, pw - 16, 24, SKETCH_INK, 'Play Now');
        btn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            this._exampleToken++;
            this.unschedule(this._onExampleTick);
            GameScene.exampleStageMode = false;
            this.gameLogic.inputLocked = false;
            this._destroyExampleHud();
            const cur = LevelManager.getCurrent();
            if (cur) this._initFromLevel(cur);
        }, this);
        this._examplePlayBtn = btn;
    }

    private _stageTipsAndTricks(stageNum: number): { tip: string; trick: string } {
        if (stageNum === 1) {
            return {
                tip: 'Tip: Hit ONLY 1 coin — Green ring = clean, Red = 2-coin foul!',
                trick: 'Trick: Use soft power so your next shooter stops in a clear lane.',
            };
        }
        if (stageNum === 2) {
            return {
                tip: 'Tip: Bounce off a rail before hitting for 1-RAIL BANK ×2!',
                trick: 'Trick: Use the rail dots & grid (A–H, 1–5) to line up clean banks.',
            };
        }
        if (stageNum === 3) {
            return {
                tip: 'Tip: Same-color DVD pushes flying coins (safe while aiming)!',
                trick: 'Trick: Release right after the DVD passes your lane for a clean chain.',
            };
        }
        if (stageNum === 4) {
            return {
                tip: 'Tip: Plan your full relay route around mud & pillars first.',
                trick: 'Trick: Avoid mud traps — they kill speed and leave awkward angles.',
            };
        }
        if (stageNum <= 8) {
            return {
                tip: 'Tip: Freeze Cat stops your striker dead on impact!',
                trick: 'Trick: Hit Freeze Cat cleanly so it parks safely away from other coins.',
            };
        }
        if (stageNum <= 12) {
            return {
                tip: 'Tip: FlashStep Uncle dodges sideways twice before you can hit him!',
                trick: 'Trick: Aim slightly off-center or bank off a rail to catch him.',
            };
        }
        if (stageNum <= 16) {
            return {
                tip: 'Tip: Knockback blasts your striker backwards on contact!',
                trick: 'Trick: Make sure no 2nd coin is behind you to avoid a rebound foul.',
            };
        }
        return {
            tip: 'Tip: Magnet bends nearby shots mid-air!',
            trick: 'Trick: Aim wide around blockers and let Magnet curve you into the target.',
        };
    }

    private _destroyExampleHud(): void {
        if (this._exampleBanner?.isValid) this._exampleBanner.destroy();
        if (this._examplePlayBtn?.isValid) this._examplePlayBtn.destroy();
        this._exampleBanner = null;
        this._examplePlayBtn = null;
        this._exampleTipLbl = null;
    }

    private _makeExampleLbl(parent: Node, x: number, y: number, w: number, size: number, color: Color, text: string): Label {
        const n = new Node('Lbl');
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(x, y, 0);
        n.addComponent(UITransform).setContentSize(w, size + 8);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Comic Sans MS, Chalkboard SE, Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 4;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(255, 252, 240, 210);
        lbl.outlineWidth = 2;
        lbl.string = text;
        return lbl;
    }

    private _onKeyDown(event: EventKeyboard) {
        // Debug hotkeys (panel toggle, skin swap) are dev-only.
        if (JuiceKit.isRelease) return;
        if (event.keyCode === KeyCode.KEY_Q && this._debugPanel) {
            this._debugPanel.active = !this._debugPanel.active;
        }

        // 数字键 1-9：读取 memes.json 配置并切换所有硬币贴图/音效
        if (event.keyCode >= KeyCode.DIGIT_1 && event.keyCode <= KeyCode.DIGIT_9) {
            const keyIndex = event.keyCode - KeyCode.DIGIT_1 + 1;
            this._applyCoinConfig(keyIndex.toString());
        }
    }

    /** 启动时读取全局 config.json，缓存数据并应用全局颜色 */
    private _loadConfig(): void {
        DataProvider.loadJson('config', (err, data) => {
            if (err) {
                console.warn('[GameScene] 加载 config.json 失败:', err);
                return;
            }
            this._config = (data as any) ?? {};

            // 应用全局颜色配置
            const parseHex = (hex: string) => new Color(
                parseInt(hex.slice(1, 3), 16),
                parseInt(hex.slice(3, 5), 16),
                parseInt(hex.slice(5, 7), 16), 255,
            );
            const srcHex = this._config.sourceColor as string | undefined;
            if (srcHex?.length >= 7) CoinController.sourceColor = parseHex(srcHex);
            const tgtHex = this._config.targetColor as string | undefined;
            if (tgtHex?.length >= 7) CoinController.targetColor = parseHex(tgtHex);

            // 加载拖拽音效到 SoundManager
            const sm = SoundManager.instance;
            if (sm) {
                const loadSfx = (field: string) => {
                    const base = (this._config[field] as string)?.replace(/\.[^/.]+$/, '');
                    if (!base) return;
                    resources.load(base, AudioClip, (sfxErr: any, clip: AudioClip) => {
                        if (!sfxErr && clip) {
                            if (field === 'dragIncreaseSfx') sm.dragIncrease = clip;
                            else if (field === 'dragDecreaseSfx') sm.dragDecrease = clip;
                            else if (field === 'dragReleaseSfx') sm.dragRelease = clip;
                        }
                    });
                };
                loadSfx('dragIncreaseSfx');
                loadSfx('dragDecreaseSfx');
                loadSfx('dragReleaseSfx');
            }
        });
    }

    /** 启动时读取 memes.json，缓存硬币外形/音效配置并按开局 coinId 应用 */
    private _loadMemesConfig(): void {
        DataProvider.loadJson('memes', (err, data) => {
            if (err) {
                console.warn('[GameScene] 加载 memes.json 失败:', err);
                return;
            }
            this._memesConfig = (data as any) ?? {};
            CoinController.setMemesConfig(this._memesConfig);
            // 关卡模式的硬币在生成时已按 class 应用；无 level（天梯/随机）时统一使用开局 coinId
            if (!LevelManager.getCurrent()) {
                this._applyCoinConfig(this.coinId);
            }
        });
    }

    /**
     * 使用缓存的 memes.json 配置，根据 key 查找并应用到场上所有硬币
     * （天梯模式默认外观 / 调试数字键切换用；关卡模式的硬币按各自 class 应用）
     * @param key memes.json 中的硬币类型标识，如 "1", "2"
     */
    private _applyCoinConfig(key: string): void {
        const asset = this._memesConfig;
        if (!asset) {
            console.warn('[GameScene] memes.json 尚未加载完成');
            return;
        }

        const coinsData = asset.coins;
        if (!coinsData) {
            console.warn('[GameScene] memes.json 格式错误：缺少 coins 字段');
            return;
        }
        if (!coinsData[key]) {
            console.log(`[GameScene] memes.json 中未找到 key "${key}" 的配置，不做处理`);
            return;
        }

        console.log(`[GameScene] 切换硬币为 ${key} 号外观（默认/空闲/拖拽/发射/被打击 贴图 + 发射/被打击 音效）`);
        for (const coin of this.gameLogic.coinGroup.children) {
            // 跳过炸弹硬币（保留 prefab 自带贴图）
            if (coin.getComponent(BombCoinMarker)) continue;
            // Meme coins keep their own face (an async skin load must not repaint them).
            if (coin.getComponent(MemeCoinTag)) continue;
            CoinController.applyMemeAppearance(coin, key);
        }
    }

    /** 从 ConfigManager 读取配置并应用到各组件 */
    private _applyGameConfig(): void {
        const gameConfig = ConfigManager.getGameLogicConfig();
        if (gameConfig && this.gameLogic) {
            this.gameLogic.coinRadius = gameConfig.coinRadius;
            this.gameLogic.speedThreshold = gameConfig.speedThreshold;
            this.gameLogic.velocityFactor = gameConfig.velocityFactor;
            this.gameLogic.coinDamping = gameConfig.coinDamping;
            this.gameLogic.mudDamping = gameConfig.mudDamping;
            this.gameLogic.bombPushRadius = gameConfig.bombPushRadius;
            this.gameLogic.bombPushForce = gameConfig.bombPushForce;
            this.gameLogic.bombMudPushFactor = gameConfig.bombMudPushFactor;
            this.gameLogic.aimLineFactor = gameConfig.aimLineFactor;
            if (this.tutorialManager) {
                this.tutorialManager.idleShowDelay = gameConfig.idleShowDelay;
            }
        }

        const tableConfig = ConfigManager.getTableControllerConfig();
        if (tableConfig && this.tableController) {
            this.tableController.wallThickness = tableConfig.wallThickness;
            this.tableController.gapWidth = tableConfig.gapWidth;
            this.tableController.gapWidthIncrement = tableConfig.gapWidthIncrement;
            this._baseGapWidth = tableConfig.gapWidth;
            this.gameLogic.wallThickness = tableConfig.wallThickness;
        }

        const hitConfig = ConfigManager.getHitEffectManagerConfig();
        const hitEffectManager = this.gameLogic?.hitEffectManager;
        if (hitConfig && hitEffectManager) {
            // Boolean 开关
            hitEffectManager.enableDragZoom = hitConfig.enableDragZoom;
            hitEffectManager.enableDragPrediction = hitConfig.enableDragPrediction;
            hitEffectManager.enableLaunchEffect = hitConfig.enableLaunchEffect;
            hitEffectManager.enableSlowMotion = hitConfig.enableSlowMotion;
            hitEffectManager.enableLaunchTracking = hitConfig.enableLaunchTracking;
            hitEffectManager.enableHitPause = hitConfig.enableHitPause;
            hitEffectManager.enableHitShake = hitConfig.enableHitShake;
            hitEffectManager.enableHitParticle = hitConfig.enableHitParticle;
            hitEffectManager.enableHitSubCamera = hitConfig.enableHitSubCamera;
            hitEffectManager.enableHitTracking = hitConfig.enableHitTracking;
            hitEffectManager.enableKnockOut = hitConfig.enableKnockOut;
            hitEffectManager.enableTornado = GameScene.mode !== GameMode.Level && hitConfig.enableTornado;
            // 数值参数
            hitEffectManager.cameraZoomInDuration = hitConfig.cameraZoomInDuration;
            hitEffectManager.cameraZoomOutDuration = hitConfig.cameraZoomOutDuration;
            hitEffectManager.launchAnimSpeed = hitConfig.launchAnimSpeed;
            hitEffectManager.hitPauseDuration = hitConfig.hitPauseDuration;
            hitEffectManager.cameraTrackDuration = hitConfig.cameraTrackDuration;
            hitEffectManager.subCameraOrthoHeight = hitConfig.subCameraOrthoHeight;
            hitEffectManager.subViewWidth = hitConfig.subViewWidth;
            hitEffectManager.subViewHeight = hitConfig.subViewHeight;
            hitEffectManager.subViewDuration = hitConfig.subViewDuration;
        }

        console.log('[GameScene] 游戏配置已应用');
    }

    /** 翻译场景中所有硬编码中文 Label */
    private _translateLabels(): void {
        const scene = director.getScene();
        if (!scene) return;

        // 中文 → i18n key 的映射表
        const textMap: Record<string, string> = {
            '闯关模式': 'main_level_mode',
            '天梯模式': 'main_ladder_mode',
            '对战模式': 'main_pvp_mode',
            '关卡': 'game_level',
            '得分': 'game_score',
            '耗时': 'game_time',
            '退出': 'game_exit',
            '重试': 'game_retry',
            '下一关': 'game_next_level',
            '恭喜过关！': 'game_level_complete',
            '恭喜过关': 'game_level_complete',
            '排行榜': 'game_leaderboard',
            '排名': 'game_rank',
            '按Q键打开和关闭调试面板': 'game_debug_hint',
            '确定要退出吗？': 'ui_confirm_quit',
            '确定': 'ui_confirm',
            '取消': 'ui_cancel',
            '剩余': 'game_coins_left',
            '剩餘': 'game_coins_left',
            '太棒了': 'tutorial_great',
            '跳过教程': 'tutorial_skip',
            '跳過教程': 'tutorial_skip',
            '开始匹配': 'pvp_start_match',
            '開始匹配': 'pvp_start_match',
            '创建房间': 'pvp_create_room',
            '創建房間': 'pvp_create_room',
            '加入房间': 'pvp_join_room',
            '加入房間': 'pvp_join_room',
            '硬币半径': 'debug_coin_radius',
            '硬幣半徑': 'debug_coin_radius',
            '静止速度': 'debug_speed_threshold',
            '靜止速度': 'debug_speed_threshold',
            '滑动摩檫力': 'debug_coin_damping',
            '滑動摩檫力': 'debug_coin_damping',
            '缺口初始长度': 'debug_gap_width',
            '缺口初始長度': 'debug_gap_width',
            '1分20秒': 'game_time_placeholder',
            '正在更新...pppp': 'main_check_update',
};

        const walk = (node: Node) => {
            const label = node.getComponent(Label);
            if (label) {
                const key = textMap[label.string];
                if (key) {
                    label.string = I18n.t(key);
                }
            }
            for (const child of node.children) {
                walk(child);
            }
        };
        walk(scene);
    }
}


