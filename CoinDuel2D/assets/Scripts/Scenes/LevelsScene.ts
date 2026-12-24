import { _decorator, BlockInputEvents, Color, Component, Graphics, Node, instantiate, Prefab, Label, Button, director, UITransform, Widget } from 'cc';
import { LevelManager } from '../LevelManager';
import { LevelData, LevelState } from '../LevelData';
import { DataProvider } from '../DataProvider';
import { UIStageItem } from '../UI/UIStageItem';
import { SoundManager } from '../SoundManager';
import { CampaignProgress } from '../Campaign/CampaignProgress';
import { CdnLevelSource } from '../Campaign/CdnLevelSource';
import { AssetSyncManager } from '../Meme/AssetSyncManager';
import { UITweens } from '../UI/UITweens';
import { GameMode, GameScene } from './GameScene';
import { ScreenFit } from '../UI/ScreenFit';
import { AndroidBack } from '../UI/AndroidBack';
import { HudSafeArea } from '../UI/HudSafeArea';
import { Haptics } from '../UI/Haptics';
import { StageExamplePlayer } from '../UI/StageExamplePlayer';
import { SketchDraw, SKETCH_BLUE, SKETCH_GREEN, SKETCH_INK, SKETCH_RED, SKETCH_YELLOW } from '../UI/SketchDraw';
const { ccclass, property } = _decorator;

/**
 * Stage select (闖關模式).
 *
 * Responsibilities:
 *  - build the grid from `levels.json`
 *  - translate campaign progress (stars / best score) into lock states
 *  - reload states every time the scene is re-enabled (after a win / retry)
 *
 * Uses `UIStageItem` when present on the prefab, otherwise falls back to the
 * legacy `UILevelItem` / plain Label so old prefabs keep working.
 */
@ccclass('LevelsScene')
export class LevelsScene extends Component {
    @property(Prefab)
    levelButtonPrefab: Prefab = null!;

    @property(Button)
    backButton: Button = null!;

    @property(Node)
    levelsContainer: Node = null!;

    /**
     * Columns in the grid. The scroll content is 640px wide and each cell is
     * 160px, so 4 columns fill it exactly without horizontal scrolling.
     */
    @property
    public columns: number = 4;

    /** Horizontal / vertical spacing between stage buttons (prefab is 128x128). */
    @property
    public cellSpacingX: number = 160;
    @property
    public cellSpacingY: number = 168;

    private _levelFiles: string[] = [];
    private _items: Node[] = [];
    private _built = false;
    private _sync: AssetSyncManager | null = null;

    /** A stage fetch is in flight; extra taps must not start a second load. */
    private _loadingStage = false;
    private _guideBtn: Node | null = null;
    private _guideModal: Node | null = null;

    private _loadLevelAndGo(levelFile: string, index: number): void {
        if (this._loadingStage || UITweens.isNavigating) return;
        // Campaign stages: unlock rule comes from saved stars, not raw index.
        const stageId = index + 1;
        if (!CampaignProgress.isUnlocked(stageId)) {
            return;
        }
        this._loadingStage = true;
        UITweens.squashStretch(this._items[index]);

        const go = (levelData: LevelData) => {
            if (!this.node?.isValid) return;
            LevelManager.setLevelList(this._levelFiles, index);
            LevelManager.setCurrent(levelData);
            GameScene.mode = GameMode.Level;
            GameScene.exampleStageMode = false;
            UITweens.coinWipe(this.node, () => director.loadScene('game'));
        };

        // CDN wins when the web editor has saved this stage (no rebuild needed).
        CdnLevelSource.load(stageId, (remote) => {
            if (remote) {
                go(remote);
                return;
            }
            const path = LevelManager.toDataPath(levelFile);
            DataProvider.loadJson(path, (err, data) => {
                if (err || !data) {
                    console.error(`Failed to load ${path}:`, err);
                    this._loadingStage = false;
                    return;
                }
                go(data as LevelData);
            });
        });
    }

    onLoad(): void {
        ScreenFit.install();
        AndroidBack.setHandler(this._onBack);
        if (this.backButton?.node) {
            this.backButton.node.on(Button.EventType.CLICK, () => {
                if (UITweens.isNavigating) return;
                UITweens.squashStretch(this.backButton.node);
                UITweens.coinWipe(this.node, () => director.loadScene('main'));
            });
        }
    }

    start(): void {
        const host = this._uiRoot();
        if (host) {
            const bg = host.getChildByName('Background');
            SketchDraw.attachPaperBackdrop(host, bg ? bg.getSiblingIndex() + 1 : 1);
        }
        SketchDraw.sketchifyNode(this.backButton?.node, SKETCH_RED, 211, { tilt: -3.0, keepSprite: true, scribbleDensity: 7 });
        this.loadLevels();
        this._buildGuideButton();
        SoundManager.instance?.stopBGM();
    }

    /** Android Back on stage select: close example player / guide popup first if open, otherwise return to main menu. */
    private _onBack = (): boolean => {
        if (StageExamplePlayer.closeIfOpen()) return true;
        if (this._guideModal?.isValid && this._guideModal.active) {
            this._guideModal.active = false;
            return true;
        }
        if (!UITweens.isNavigating) UITweens.coinWipe(this.node, () => director.loadScene('main'));
        return true;
    };

    protected onDestroy(): void {
        AndroidBack.clearHandler(this._onBack);
        if (this._guideBtn?.isValid) this._guideBtn.destroy();
        if (this._guideModal?.isValid) this._guideModal.destroy();
        this._guideBtn = null;
        this._guideModal = null;
    }

    /** Resolve the rendered UI Canvas in LevelsScene (never a 0×0 non-Canvas root). */
    private _uiRoot(): Node {
        const scene = director.getScene();
        return scene?.getChildByName('Canvas')
            ?? scene?.getChildByName('UICanvas')
            ?? this.backButton?.node?.parent
            ?? this.node;
    }

    /** Crisp "?" button matching Ladder Mode so players can read Level Mode rules anytime. */
    private _buildGuideButton(): void {
        const host = this._uiRoot();
        const btn = new Node('Levels_GuideBtn');
        btn.layer = host.layer;
        host.addChild(btn);
        const s = 52;
        btn.addComponent(UITransform).setContentSize(s, s);

        const widget = btn.addComponent(Widget);
        widget.isAlignTop = true;
        widget.isAbsoluteTop = true;
        widget.top = 18 + HudSafeArea.insets().top;
        // Place opposite the Back button so they never collide.
        const backOnLeft = (this.backButton?.node?.position.x ?? -1) < 0;
        if (backOnLeft) {
            widget.isAlignRight = true;
            widget.isAbsoluteRight = true;
            widget.right = 20 + HudSafeArea.insets().right;
        } else {
            widget.isAlignLeft = true;
            widget.isAbsoluteLeft = true;
            widget.left = 20 + HudSafeArea.insets().left;
        }
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        btn.angle = -3.0;
        const g = btn.addComponent(Graphics);
        SketchDraw.box(g, -s / 2, -s / 2, s, s, SKETCH_YELLOW, 201, {
            paperBase: false,
            scribbleDensity: 7,
            inkWidth: 2.4,
            wobble: 2.2,
        });

        const lbl = this._makeGuideLabel(btn, 0, 0, s, 28, SKETCH_INK);
        lbl.string = '?';

        btn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            Haptics.tap();
            UITweens.punch(btn, 1.1, 0.12);
            this._toggleGuideModal();
        }, this);
        this._guideBtn = btn;
    }

    private _toggleGuideModal(): void {
        if (this._guideModal?.isValid) {
            this._guideModal.active = !this._guideModal.active;
            if (this._guideModal.active) {
                const parent = this._guideModal.parent;
                if (parent) this._guideModal.setSiblingIndex(parent.children.length - 1);
                const card = this._guideModal.getChildByName('Card');
                if (card) UITweens.punch(card, 1.04, 0.14);
            }
            return;
        }

        const host = this._uiRoot();
        const modal = new Node('Levels_GuideModal');
        modal.layer = host.layer;
        host.addChild(modal);
        modal.addComponent(BlockInputEvents);
        const ut = modal.addComponent(UITransform);
        const hostUt = host.getComponent(UITransform);
        ut.setContentSize(hostUt?.width || 1280, hostUt?.height || 720);
        const mw = modal.addComponent(Widget);
        mw.isAlignTop = mw.isAlignBottom = mw.isAlignLeft = mw.isAlignRight = true;
        mw.top = mw.bottom = mw.left = mw.right = 0;
        mw.updateAlignment();

        // Dark dim backdrop (tap outside card to close)
        const dim = modal.addComponent(Graphics);
        dim.fillColor = new Color(6, 10, 16, 185);
        dim.rect(-1200, -1200, 2400, 2400);
        dim.fill();
        modal.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            modal.active = false;
        }, this);

        // Clean flat matte-slate rules summary card
        const w = 560;
        const h = 396;
        const card = new Node('Card');
        card.layer = modal.layer;
        modal.addChild(card);
        card.addComponent(UITransform).setContentSize(w, h);
        card.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
        }, this);

        card.angle = -1.4;
        const cg = card.addComponent(Graphics);
        SketchDraw.box(cg, -w / 2, -h / 2, w, h, SKETCH_BLUE, 202, {
            paperBase: true,
            scribbleDensity: 15,
            inkWidth: 3.0,
            wobble: 3.2,
        });

        const title = this._makeGuideLabel(card, 0, h / 2 - 34, w - 40, 26, SKETCH_INK);
        title.string = 'HOW TO PLAY · LEVEL MODE';

        const rules = this._makeGuideLabel(card, 0, 8, w - 56, 17, SKETCH_INK);
        rules.horizontalAlign = Label.HorizontalAlign.LEFT;
        rules.enableWrapText = true;
        rules.overflow = Label.Overflow.NONE;
        rules.lineHeight = 28;
        rules.node.getComponent(UITransform)?.setContentSize(w - 56, 240);
        rules.string =
            '1. 1-COIN RELAY: Pull back & release to hit ONLY 1 coin.\n' +
            '    The coin you hit becomes your next shooter!\n' +
            '2. NO 2-COIN FOULS: Green ring = clean hit.\n' +
            '    Red hitbox ring = 2+ coins (FOUL!).\n' +
            '3. BANK SHOTS (×2 / ×3): Bounce off a rail first for bonus score.\n' +
            '4. CHAIN STRIKE: Each meme has a shape zone (circle/row/cross) — hit 1 coin to pop all matching coins inside together!\n' +
            '5. TAP TO REWIND: Miss or foul? Tap anywhere to rewind.';

        // "Got it!" button at bottom of card
        const okBtn = new Node('GotItBtn');
        okBtn.layer = card.layer;
        card.addChild(okBtn);
        okBtn.setPosition(0, -h / 2 + 38, 0);
        okBtn.addComponent(UITransform).setContentSize(170, 46);
        okBtn.angle = 2.2;
        const bg = okBtn.addComponent(Graphics);
        SketchDraw.box(bg, -85, -23, 170, 46, SKETCH_GREEN, 203, {
            paperBase: false,
            scribbleDensity: 7,
            inkWidth: 2.6,
            wobble: 2.2,
        });
        this._makeGuideLabel(okBtn, 0, 0, 150, 20, SKETCH_INK).string = 'GOT IT!';
        okBtn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            Haptics.tap();
            modal.active = false;
        }, this);

        this._guideModal = modal;
        UITweens.punch(card, 1.04, 0.14);
    }

    private _makeGuideLabel(parent: Node, x: number, y: number, w: number, size: number, color: Color): Label {
        const n = new Node('Lbl');
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(x, y, 0);
        n.addComponent(UITransform).setContentSize(w, size + 10);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Comic Sans MS, Chalkboard SE, Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 6;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(255, 252, 240, 210);
        lbl.outlineWidth = 2;
        return lbl;
    }

    /** Re-apply lock / star visuals (cheap; no re-instantiation). */
    private _refreshLevelStates(): void {
        for (let i = 0; i < this._items.length; i++) {
            const node = this._items[i];
            if (!node?.isValid) continue;
            const stageId = i + 1;
            const state = CampaignProgress.getStars(stageId) > 0
                ? LevelState.Passed
                : (CampaignProgress.isUnlocked(stageId) ? LevelState.Unlocked : LevelState.Locked);

            const stageItem = node.getComponent(UIStageItem) ?? node.addComponent(UIStageItem);
            stageItem.setStage(stageId, state);
            this._syncExampleBadge(node, stageId, state === LevelState.Passed, i);
        }
    }

    /** Small "▶" replay-example badge on the corner of every completed stage tile. */
    private _syncExampleBadge(tile: Node, stageId: number, completed: boolean, index: number): void {
        let badge = tile.getChildByName('ExamplePlayBadge');
        if (!completed) {
            if (badge?.isValid) badge.active = false;
            return;
        }
        if (!badge?.isValid) {
            badge = new Node('ExamplePlayBadge');
            badge.layer = tile.layer;
            tile.addChild(badge);
            const s = 38;
            badge.addComponent(UITransform).setContentSize(s, s);
            badge.setPosition(44, -44, 0);
            badge.addComponent(BlockInputEvents);

            const g = badge.addComponent(Graphics);
            SketchDraw.circle(g, 0, 0, s / 2, SKETCH_BLUE, 210 + stageId);

            // Crisp hand-drawn play triangle
            g.fillColor = new Color(255, 252, 240, 255);
            g.moveTo(-4, 7);
            g.lineTo(-4, -7);
            g.lineTo(8, 0);
            g.close();
            g.fill();
            g.strokeColor = SKETCH_INK;
            g.lineWidth = 1.6;
            g.stroke();

            const playBtn = badge.addComponent(Button);
            playBtn.transition = Button.Transition.SCALE;
            badge.on(Button.EventType.CLICK, () => {
                Haptics.tap();
                this._openStageExample(stageId, index);
            }, this);
        }
        badge.active = true;
    }

    private _openStageExample(stageId: number, index: number): void {
        if (this._loadingStage || UITweens.isNavigating) return;
        const levelFile = this._levelFiles[index];
        if (!levelFile) return;
        this._loadingStage = true;

        const goExample = (data: LevelData) => {
            if (!this.node?.isValid) return;
            LevelManager.setLevelList(this._levelFiles, index);
            LevelManager.setCurrent(data);
            GameScene.mode = GameMode.Level;
            GameScene.exampleStageMode = true;
            UITweens.coinWipe(this.node, () => director.loadScene('game'));
        };

        // Match _loadLevelAndGo: CDN wins when edited in the web editor, fallback to bundled JSON.
        CdnLevelSource.load(stageId, (remote) => {
            if (remote) { goExample(remote); return; }
            const path = LevelManager.toDataPath(levelFile);
            DataProvider.loadJson(path, (err, data) => {
                if (!err && data) {
                    goExample(data as LevelData);
                } else {
                    this._loadingStage = false;
                }
            });
        });
    }

    loadLevels(): void {
        if (this._built) {
            this._refreshLevelStates();
            return;
        }

        // 關卡列表一律來自 levels.json（DataProvider 優先 serverdata，回退 Resources）
        let manager = AssetSyncManager.instance;
        if (!manager || !manager.isValid) {
            manager = this.node.getComponent(AssetSyncManager)
                ?? this.node.addComponent(AssetSyncManager);
        }
        const sync: AssetSyncManager = manager;
        this._sync = sync;

        // 等本地資產庫還原完成，讓按鈕名稱能使用關卡 JSON 的 id
        sync.whenReady(() => {
            DataProvider.loadJson('levels', (err, data) => {
                if (err) {
                    console.error('Failed to load levels.json:', err);
                    return;
                }
                const list = data as { levels: string[] };
                this._renderLevels(list.levels ?? []);
            });
        });
    }

    private _renderLevels(files: string[]): void {
        this._levelFiles = files;

        // Initialize LevelManager states, then overlay campaign progress.
        LevelManager.setLevelList(this._levelFiles, 0);
        CampaignProgress.applyToLevelManager();

        // Clear any previous instances (scene reload safety).
        this.levelsContainer.removeAllChildren();
        this._items = [];

        const total = files.length;
        const cols = Math.max(1, this.columns);
        const rows = Math.ceil(total / cols);
        const contentHeight = Math.max(0, (rows - 1) * this.cellSpacingY);
        const startY = contentHeight / 2;

        for (let i = 0; i < total; i++) {
            const levelFile = files[i];
            const btn = instantiate(this.levelButtonPrefab);

            // 顯示關卡 JSON 裡的 id；回退 levels.json 時用檔名（去掉路徑與 .json）
            const levelId = this._sync?.getLevelIdForFile(levelFile) ?? null;
            const name = levelId != null
                ? String(levelId)
                : levelFile.replace(/^.*[\\/]/, '').replace(/\.json$/i, '');
            // Node 名稱不能包含 '/'，保險再清理一次
            btn.name = name.replace(/[\\/]/g, '_');
            this.levelsContainer.addChild(btn);

            // Grid placement keeps the scroll content vertically centred.
            const col = i % cols;
            const row = Math.floor(i / cols);
            const rowCount = (row === rows - 1) ? (total - row * cols) : cols;
            const x = (col - (rowCount - 1) / 2) * this.cellSpacingX;
            const y = startY - row * this.cellSpacingY;
            btn.setPosition(x, y, 0);
            // Playful kid-drawing uneven tilt on each stage tile
            btn.angle = ((i * 7) % 5 - 2) * 1.4;

            const stageId = i + 1;
            const state = CampaignProgress.getStars(stageId) > 0
                ? LevelState.Passed
                : (CampaignProgress.isUnlocked(stageId) ? LevelState.Unlocked : LevelState.Locked);

            // Self-attach on the instantiated button: no prefab editing needed.
            const stageItem = btn.getComponent(UIStageItem) ?? btn.addComponent(UIStageItem);
            stageItem.setStage(stageId, state);
            this._syncExampleBadge(btn, stageId, state === LevelState.Passed, i);

            const button = btn.getComponent(Button);
            if (button) {
                const idx = i;
                btn.on(Button.EventType.CLICK, () => {
                    this._loadLevelAndGo(levelFile, idx);
                }, this);
            }

            this._items.push(btn);
        }
        UITweens.tuneButtons(this.levelsContainer);
        if (this.backButton?.node) UITweens.tuneButtons(this.backButton.node);

        // Scroll content must grow to fit the new rows.
        const contentTransform = this.levelsContainer.getComponent(UITransform);
        if (contentTransform) {
            const colsWidth = cols * this.cellSpacingX;
            contentTransform.setContentSize(
                Math.max(contentTransform.width, colsWidth),
                Math.max(contentTransform.height, contentHeight + this.cellSpacingY),
            );
        }

        this._built = true;
    }

    /** Returning from GameScene: refresh locks + stars immediately. */
    onEnable(): void {
        if (this._built) {
            CampaignProgress.applyToLevelManager();
            this._refreshLevelStates();
        }
    }
}
