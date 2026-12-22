/**
 * Meme Dictionary / Codex — a two-page collector's book.
 *
 * Layout
 * ------
 *   ┌───────────────────────────────┬───────────────────────────────┐
 *   │ MEME DICTIONARY        14/30  │  [ art + tape + NEW ]         │
 *   │ [ALL] [COMMON] [RARE] [MYTHIC]│  NAME              [MYTHIC]   │
 *   │   ◉     ◉     ◉               │  subtitle                     │
 *   │   ?     ◉     ◉               │  ( Power: Freeze )            │
 *   │   ?     ◉     ◉               │  [ ▶ PLAY SOUND      0:03 ]   │
 *   │   ?     ◉     ?               │  ┌ ORIGIN ─────────────────┐  │
 *   │  14 collected              12 │  └ lore                    ┘  │
 *   └───────────────────────────────┴───────────────────────────────┘
 *   [ ▶ BACK ]                              [ ‹ PREV ]  [ NEXT › ]
 *
 * Every uncollected slot is drawn as a pressed hole with a "?" and its number.
 * The holes are the point of a codex — they are what the player is filling in.
 *
 * Rendering rule learned the hard way: **a Sprite with no spriteFrame renders
 * nothing in Cocos.** Every solid shape here is drawn with Graphics. Sprites
 * exist only for decoded meme artwork.
 */
import {
    _decorator, Button, Color, Component, Graphics, Label, Node, Sprite, SpriteFrame,
    Tween, UITransform, Vec3, tween, view,
} from 'cc';
import { AssetSyncManager } from './AssetSyncManager';
import { IMemeCoinData, MemeRarity, readUnlockCondition } from './MemeCoinData';
import { MemeCollectionManager } from './MemeCollectionManager';
import { JuiceFeedbackController } from './JuiceFeedbackController';
import { SoundManager } from '../SoundManager';
import { I18n } from '../I18n';
import { UITweens } from '../UI/UITweens';
import { JuiceKit } from '../UI/JuiceKit';
import { SketchDraw, SKETCH_INK, SKETCH_PAPER } from '../UI/SketchDraw';

const { ccclass, property } = _decorator;

/**
 * Handwriting font stack.
 *
 * Cocos maps `label.fontFamily` straight to CSS `font-family` on web, so the
 * browser picks the first face the OS actually has. These cover every target
 * without shipping a font file — Comic Sans is the most reliably present
 * "kid handwriting" face, Chalkboard and Segoe Print look better where they
 * exist.
 */
const HAND_FONT = '"Chalkboard SE", "Comic Sans MS", "Segoe Print", "Bradley Hand", cursive';

// ---------------------------------------------------------------- palette
const PAPER = new Color(243, 237, 226, 255);
const PAPER_EDGE = new Color(216, 203, 178, 255);
/** Darker than the page: an unfilled socket recedes into the paper. */
const HOLE_FILL = new Color(201, 185, 155, 255);
const HOLE_SHADOW = new Color(168, 151, 120, 255);
const INK = new Color(42, 47, 61, 255);
const INK_SOFT = new Color(139, 127, 102, 255);
const GOLD = new Color(232, 178, 60, 255);
const GOLD_PALE = new Color(255, 240, 196, 255);
const RED_TAG = new Color(217, 86, 79, 255);
const SLATE = new Color(21, 24, 33, 255);
const BEVEL = new Color(38, 43, 56, 255);

const RARITY_COLOR: Record<MemeRarity, Color> = {
    Common: new Color(150, 158, 176, 255),
    Rare: new Color(90, 170, 255, 255),
    Epic: new Color(190, 120, 255, 255),
    Mythic: new Color(255, 176, 60, 255),
};

/** Bare "?" holes shown for memes the player has never met (never the real count). */
const MYSTERY_TEASERS = 3;

/** Locked-slot silhouette: flat ink at ~60% so the shape reads but nothing else does. */
const SILHOUETTE_INK = new Color(42, 47, 61, 150);

const COLUMNS = 3;
const ROWS_PER_PAGE = 4;
const PER_PAGE = COLUMNS * ROWS_PER_PAGE;

/** Player-facing unlock goal (was the raw code, e.g. "Unlock: gacha_pool"). */
function unlockGoalText(cond: string): string {
    const c = readUnlockCondition(cond as never);
    if (c.kind === 'streak') return I18n.t('unlock_streak', { n: c.streak });
    if (c.kind === 'stage') return I18n.t('unlock_stage', { n: c.stage });
    if (cond === 'starter') return I18n.t('unlock_starter');
    if (cond === 'always_locked') return I18n.t('unlock_soon');
    return I18n.t('unlock_gacha');
}

// --------------------------------------------------------------------- draw
function gfx(node: Node): Graphics {
    return node.getComponent(Graphics) ?? node.addComponent(Graphics);
}

function nameSeed(node: Node, salt = 0): number {
    let h = 131 + salt;
    const s = node.name || 'sketch';
    for (let i = 0; i < s.length; i++) {
        h = (h * 33 + s.charCodeAt(i)) & 0x7fffffff;
    }
    return h % 9973;
}

function disc(node: Node, d: number, fill: Color | null, stroke: Color | null, w = 0): Graphics {
    const g = gfx(node);
    g.clear();
    const r = d / 2;
    const seed = nameSeed(node, Math.round(d));
    if (fill) {
        SketchDraw.circle(g, 0, 0, r, fill, seed);
    }
    if (stroke && w > 0) {
        // Wobbly double-traced pencil ring
        const segs = 18;
        let s = (seed * 9301 + 49297) % 233280;
        const rand = () => {
            s = (s * 9301 + 49297) % 233280;
            return s / 233280;
        };
        g.strokeColor = stroke;
        g.lineWidth = Math.max(1.8, w);
        for (let pass = 0; pass < 2; pass++) {
            if (pass === 1) {
                g.strokeColor = new Color(stroke.r, stroke.g, stroke.b, Math.round(stroke.a * 0.55));
                g.lineWidth = Math.max(1.2, w * 0.65);
            }
            for (let i = 0; i <= segs + 1; i++) {
                const a = (i / segs) * Math.PI * 2;
                const rr = r * (0.96 + rand() * 0.08);
                const px = Math.cos(a) * rr;
                const py = Math.sin(a) * rr;
                if (i === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.stroke();
        }
    }
    return g;
}

function panel(
    node: Node, w: number, h: number, r: number,
    fill: Color | null, stroke: Color | null, sw = 0,
): Graphics {
    const g = gfx(node);
    g.clear();
    const x = -w / 2;
    const y = -h / 2;

    // Keep fullscreen translucent dark dimmers plain so they don't scribble over the screen
    const isBackdropDim = !!fill && fill.a < 215 && fill.r < 65 && fill.g < 65 && fill.b < 65 && !stroke;
    if (isBackdropDim || w < 10 || h < 10) {
        if (fill) {
            g.fillColor = fill;
            g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
            g.fill();
        }
        if (stroke && sw > 0) {
            g.strokeColor = stroke;
            g.lineWidth = sw;
            g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
            g.stroke();
        }
        node.getComponent(UITransform)?.setContentSize(w, h);
        return g;
    }

    const seed = nameSeed(node, Math.round(w + h));
    const baseColor = fill ?? SKETCH_PAPER;
    const isLightPaper = baseColor.r > 220 && baseColor.g > 210 && baseColor.b > 190;
    const isDarkSlate = baseColor.r < 55 && baseColor.g < 55 && baseColor.b < 65;

    SketchDraw.box(g, x, y, w, h, baseColor, seed, {
        paperBase: isLightPaper,
        scribbleDensity: isLightPaper ? 24 : (isDarkSlate ? 16 : 10),
        inkWidth: sw > 0 ? Math.max(2.0, sw) : 2.2,
        wobble: Math.min(2.6, Math.max(1.2, Math.min(w, h) * 0.03)),
    });

    node.getComponent(UITransform)?.setContentSize(w, h);
    return g;
}

/** Speaker mark on the PLAY SOUND button. Drawn, not a font glyph. */
function speakerIcon(node: Node, s: number): void {
    const g = gfx(node);
    g.clear();
    g.fillColor = new Color(58, 36, 8, 255);
    g.roundRect(-s * 0.42, -s * 0.18, s * 0.32, s * 0.36, 1);
    g.fill();
    g.moveTo(-s * 0.08, -s * 0.18);
    g.lineTo(s * 0.38, -s * 0.42);
    g.lineTo(s * 0.38, s * 0.42);
    g.lineTo(-s * 0.08, s * 0.18);
    g.close();
    g.fill();
}

@ccclass('MemeDictionaryUI')
export class MemeDictionaryUI extends Component {
    @property({ tooltip: '開啟除錯記錄' })
    public debugLog: boolean = false;

    // --- built once -------------------------------------------------------
    private _backdrop: Node | null = null;
    private _leftPage: Node | null = null;
    private _rightPage: Node | null = null;
    private _grid: Node | null = null;
    private _header: Label | null = null;
    private _counter: Label | null = null;
    private _collectedLabel: Label | null = null;
    private _leftPageNum: Label | null = null;
    private _rightPageNum: Label | null = null;
    private _ring: Node | null = null;
    private _filter: 'all' | MemeRarity = 'all';
    private _filterBtns: { key: 'all' | MemeRarity; node: Node; label: Label }[] = [];

    // --- right page -------------------------------------------------------
    private _artNode: Node | null = null;
    private _artSprite: Sprite | null = null;
    private _nameLabel: Label | null = null;
    private _subLabel: Label | null = null;
    private _rarityLabel: Label | null = null;
    private _rarityTag: Node | null = null;
    private _loreLabel: Label | null = null;
    private _powerLabel: Label | null = null;
    private _unlockLabel: Label | null = null;
    private _playButton: Node | null = null;
    private _playLabel: Label | null = null;
    private _newBadge: Node | null = null;
    private _loreBox: Node | null = null;
    private _equipPill: Node | null = null;
    private _equipLabel: Label | null = null;

    private _cards = new Map<string, {
        node: Node; labelNode: Node; label: Label;
        coin: Node; coinSprite: Sprite | null; coinG: Graphics;
    }>();
    private _selected: IMemeCoinData | null = null;
    private _frames = new Map<string, SpriteFrame>();
    private _page = 0;
    private _warnedOverflow = false;
    /** Set by show() so the next refresh staggers the slots into view. */
    private _staggerOnRefresh = false;
    /** NEW memes shown this session; marked seen when the book closes so the badge is visible once. */
    private readonly _viewedNew = new Set<string>();
    private _lastPreviewAt = 0;

    // ------------------------------------------------------------------ life
    onLoad(): void {
        this._build();
    }

    onEnable(): void {
        // Catalogue is async (CDN). Re-render when it lands.
        void MemeCollectionManager.ensureLoaded().then(() => {
            if (this.node?.isValid && this.node.activeInHierarchy) this.refresh();
        });
        this.refresh();
    }

    /** True during the close animation, while the node is still active. */
    public get isClosing(): boolean {
        return this._closing;
    }
    private _closing = false;

    public show(): void {
        // A close then quick re-open used to vanish: hide()'s delayed deactivate
        // was still queued and switched the freshly opened book off.
        this.unschedule(this._finishHide);
        this._closing = false;
        this.node.active = true;
        // A previous hide() shrank this node to 0.7; without the reset every
        // reopen would render the book small and slightly off-centre. The
        // position reset keeps slideUpIn's "home" honest after an interrupted
        // entrance.
        Tween.stopAllByTarget(this.node);
        this.node.setScale(1, 1, 1);
        this.node.setPosition(0, 0, 0);
        // Binder entrance: the whole book slides up with a spring, then the
        // coin slots pop in one after another (see _staggerSlots).
        const size = view.getVisibleSize();
        UITweens.slideUpIn(this.node, size.height * 0.6, 0.26);
        UITweens.sfx('tick');
        this._staggerOnRefresh = true;
        this.refresh();
    }

    public hide = (): void => {
        const node = this.node;
        if (!node.isValid || !node.active || this._closing) return;
        this._closing = true;
        // The shrink is cosmetic; closing must NOT depend on a tween callback
        // (a re-open or scene change can kill the tween mid-flight). The
        // scheduleOnce fires on the component scheduler no matter what.
        UITweens.popOut(node, () => { this._finishHide(); });
        this.unschedule(this._finishHide);
        this.scheduleOnce(this._finishHide, 0.22);
    };

    private _finishHide(): void {
        this._closing = false;
        const node = this.node;
        if (!node?.isValid) return;
        node.active = false;
        node.setScale(1, 1, 1);          // clean state for the next open
        Tween.stopAllByTarget(node);
    }

    /** Fires on BACK and on scene change, so NEW markers clear even if hide() never ran. */
    onDisable(): void {
        if (!this._viewedNew.size) return;
        MemeCollectionManager.markSeen(this._viewedNew);
        this._viewedNew.clear();
    }

    onDestroy(): void {
        Tween.stopAllByTarget(this.node);
        this._frames.clear();
        this._cards.clear();
        this._artRequest.clear();
    }

    public get grid(): Node | null {
        return this._grid;
    }

    // --------------------------------------------------------------- build
    private _build(): void {
        const size = view.getVisibleSize();
        const root = this.node;
        root.getComponent(UITransform) ?? root.addComponent(UITransform);
        root.getComponent(UITransform)!.setContentSize(size.width, size.height);

        // --- slate background ---------------------------------------------
        if (!this._backdrop) {
            const bg = this._child(root, 'Backdrop');
            panel(bg, size.width * 2, size.height * 2, 0, SLATE, null);
            bg.setSiblingIndex(0);
            this._backdrop = bg;
        }

        // --- the book spread ------------------------------------------------
        // Lay the book out in a 16:9 box centred on screen. Using the raw visible
        // size stretched the pages to full height in tall/narrow windows, which
        // squeezed the filter pills into one another and shrank the grid.
        const layout = {
            width: Math.min(size.width, size.height * (1024 / 576)),
            height: Math.min(size.height, size.width * (576 / 1024)),
        };
        // Fractions measured off the reference screenshot (1024×576):
        // the pages occupy y 40..496, the left page x 89..500, the right
        // page x 523..934. The bottom buttons sit in the band under the book.
        const pageH = Math.round(layout.height * (456 / 576));
        const pageW = Math.round(Math.min(layout.width * (411 / 1024), pageH * (411 / 456)));
        const gutter = Math.max(8, Math.round(layout.width * (23 / 1024)));
        const pageCenterY = Math.round(layout.height * (20 / 576));
        const leftX = -(pageW + gutter) / 2;
        const rightX = (pageW + gutter) / 2;
        const pad = Math.round(pageW * 0.065);

        if (!this._leftPage) {
            const p = this._child(root, 'LeftPage');
            panel(p, pageW, pageH, 8, PAPER, PAPER_EDGE, 2);
            p.setPosition(leftX, pageCenterY, 0);
            this._leftPage = p;

            const seam = this._child(p, 'Stitch');
            panel(seam, pageW - 22, pageH - 22, 6, null, INK_SOFT, 2);
            this._grid = this._child(p, 'Grid');

            const titleSize = Math.max(16, Math.round(Math.min(pageH * 0.042, pageW * 0.046)));
            this._header = this._label(p, 'Header', titleSize, INK, 'left');
            this._header.string = 'MEME DICTIONARY';
            this._header.isBold = true;
            this._header.node.setPosition(-pageW / 2 + pad, pageH / 2 - pageH * 0.068, 0);
            this._header.node.angle = -0.8;

            const chipW = Math.round(pageW * 0.20);
            const chipH = Math.round(pageH * 0.055);
            const chip = this._child(p, 'Counter');
            panel(chip, chipW, chipH, 8, PAPER, INK, 2);
            chip.setPosition(pageW / 2 - pad - chipW / 2, pageH / 2 - pageH * 0.068, 0);
            this._counter = this._label(chip, 'Text', Math.max(12, Math.round(chipH * 0.42)), INK, 'center');
            this._counter.isBold = true;

            this._buildFilters(p, pageW, pageH, pad);

            const footY = -pageH / 2 + pageH * 0.034;
            const footSize = Math.max(11, Math.round(pageH * 0.026));
            this._collectedLabel = this._label(p, 'Collected', footSize, INK_SOFT, 'left');
            this._collectedLabel.node.setPosition(-pageW / 2 + pad, footY, 0);
            this._leftPageNum = this._label(p, 'LeftPageNum', footSize, INK_SOFT, 'center');
            this._leftPageNum.node.getComponent(UITransform)!.setAnchorPoint(1, 0.5);
            this._leftPageNum.horizontalAlign = Label.HorizontalAlign.RIGHT;
            this._leftPageNum.node.setPosition(pageW / 2 - pad, footY, 0);
        }

        if (!this._rightPage) {
            const p = this._child(root, 'RightPage');
            panel(p, pageW, pageH, 8, PAPER, PAPER_EDGE, 2);
            p.setPosition(rightX, pageCenterY, 0);
            this._rightPage = p;
            const seam = this._child(p, 'Stitch');
            panel(seam, pageW - 22, pageH - 22, 6, null, INK_SOFT, 2);
            this._buildRightPage(p, pageW, pageH);
            this._buildIndexTabs(p, pageW, pageH);
        }

        this._buildBottomBar(root, layout);
        this._buildCloseButton(root, layout);
    }

    /**
     * Right page, top to bottom, matching the reference:
     * art (tape + NEW) → name + rarity → subtitle → power pill →
     * PLAY SOUND → ORIGIN box → page number.
     *
     * Left-aligned labels are anchored at (0, 0.5). Bands are a running cursor
     * so a row cannot land on the one above it.
     */
    private _buildRightPage(page: Node, w: number, h: number): void {
        const pad = Math.round(w * 0.07);
        const innerW = w - pad * 2;
        let cursor = h / 2 - Math.round(h * 0.045);

        // --- artwork, upper third of the page ------------------------------
        const artOuter = Math.round(Math.min(w * 0.62, h * 0.34));
        const artSize = artOuter - 16;
        cursor -= artOuter / 2;
        const artFrame = this._child(page, 'ArtFrame');
        panel(artFrame, artOuter, artOuter, 6, new Color(236, 230, 216, 255), INK, 3);
        artFrame.setPosition(0, cursor, 0);
        artFrame.angle = -0.6;

        const tapeW = Math.round(artSize * 0.34);
        const tapeH = Math.round(Math.max(10, artSize * 0.11));
        const tapeA = this._child(artFrame, 'TapeA');
        panel(tapeA, tapeW, tapeH, 2, new Color(232, 224, 200, 235), null);
        tapeA.setPosition(-artSize * 0.42, artSize * 0.46, 0);
        tapeA.angle = -34;
        const tapeB = this._child(artFrame, 'TapeB');
        panel(tapeB, tapeW, tapeH, 2, new Color(232, 224, 200, 235), null);
        tapeB.setPosition(artSize * 0.40, -artSize * 0.46, 0);
        tapeB.angle = 20;

        this._artNode = this._child(artFrame, 'Art');
        this._artNode.getComponent(UITransform)!.setContentSize(artSize, artSize);
        const sp = this._artNode.addComponent(Sprite);
        sp.sizeMode = Sprite.SizeMode.CUSTOM;
        sp.type = Sprite.Type.SIMPLE;
        this._artSprite = sp;

        const badgeD = Math.round(artSize * 0.30);
        const badge = this._child(artFrame, 'NewBadge');
        disc(badge, badgeD, RED_TAG, INK, 2);
        badge.setPosition(artSize * 0.40, artSize * 0.40, 0);
        badge.angle = -8;
        const badgeText = this._label(badge, 'Text', Math.max(10, Math.round(badgeD * 0.28)), PAPER, 'center');
        badgeText.string = 'NEW!';
        badgeText.isBold = true;
        this._newBadge = badge;
        cursor -= artOuter / 2 + Math.round(h * 0.035);

        // --- name (left) + rarity tag (right) ------------------------------
        const rowY = cursor;
        const nameSize = Math.max(16, Math.round(h * 0.040));
        this._nameLabel = this._label(page, 'Name', nameSize, INK, 'left');
        this._nameLabel.isBold = true;
        this._nameLabel.node.setPosition(-w / 2 + pad, rowY, 0);
        this._nameLabel.node.getComponent(UITransform)!.setContentSize(innerW - Math.round(w * 0.28), nameSize + 8);
        this._nameLabel.overflow = Label.Overflow.SHRINK;
        this._nameLabel.node.angle = -0.6;

        const tagW = Math.round(w * 0.20);
        const tagH = Math.round(h * 0.048);
        this._rarityTag = this._child(page, 'RarityTag');
        panel(this._rarityTag, tagW, tagH, 6, RARITY_COLOR.Common, INK, 2);
        this._rarityTag.setPosition(w / 2 - pad - tagW / 2, rowY, 0);
        this._rarityLabel = this._label(this._rarityTag, 'Text', Math.max(11, Math.round(tagH * 0.42)), INK, 'center');
        this._rarityLabel.isBold = true;
        this._rarityLabel.node.setPosition(0, 0, 0);
        cursor = rowY - Math.round(h * 0.042);

        // --- subtitle ------------------------------------------------------
        this._subLabel = this._label(page, 'Subtitle', Math.max(11, Math.round(h * 0.024)), INK_SOFT, 'left');
        this._subLabel.node.setPosition(-w / 2 + pad, cursor, 0);
        this._subLabel.node.getComponent(UITransform)!.setContentSize(innerW, 20);
        this._subLabel.overflow = Label.Overflow.CLAMP;
        cursor -= Math.round(h * 0.040);

        // --- power pill ----------------------------------------------------
        const pillH = Math.max(22, Math.round(h * 0.046));
        const pillW = Math.round(w * 0.40);
        const pill = this._child(page, 'PowerPill');
        panel(pill, pillW, pillH, pillH / 2, new Color(214, 226, 238, 255), INK, 2);
        pill.setPosition(-w / 2 + pad + pillW / 2, cursor - pillH / 2, 0);
        this._powerLabel = this._label(pill, 'Text', Math.max(12, Math.round(pillH * 0.42)), INK, 'center');
        this._powerLabel.node.setPosition(0, 0, 0);
        this._powerLabel.overflow = Label.Overflow.SHRINK;
        this._powerLabel.node.getComponent(UITransform)!.setContentSize(pillW - 16, pillH);

        // --- equip pill (right of the power pill, same row) ---------------
        const equipW = Math.round(w * 0.34);
        const equip = this._child(page, 'EquipPill');
        panel(equip, equipW, pillH, pillH / 2, GOLD, INK, 2);
        equip.setPosition(w / 2 - pad - equipW / 2, cursor - pillH / 2, 0);
        this._equipLabel = this._label(equip, 'Text', Math.max(12, Math.round(pillH * 0.42)), INK, 'center');
        this._equipLabel.isBold = true;
        this._equipLabel.node.setPosition(0, 0, 0);
        this._equipLabel.overflow = Label.Overflow.SHRINK;
        this._equipLabel.node.getComponent(UITransform)!.setContentSize(equipW - 16, pillH);
        const equipBtn = equip.addComponent(Button);
        equipBtn.transition = Button.Transition.NONE;
        equip.on(Button.EventType.CLICK, () => this._onEquipTap(), this);
        equip.active = false;
        this._equipPill = equip;
        cursor = cursor - pillH - Math.round(h * 0.018);

        // --- play sound ----------------------------------------------------
        const playH = Math.max(36, Math.round(h * 0.068));
        const play = this._child(page, 'PlayButton');
        panel(play, innerW, playH, 10, new Color(242, 160, 48, 255), INK, 3);
        play.setPosition(0, cursor - playH / 2, 0);
        this._playButton = play;

        const speaker = this._child(play, 'Speaker');
        speakerIcon(speaker, playH * 0.62);
        speaker.setPosition(-innerW / 2 + playH * 0.55, 0, 0);

        this._playLabel = this._label(play, 'Text', Math.max(14, Math.round(playH * 0.38)), new Color(58, 36, 8, 255), 'center');
        this._playLabel.isBold = true;
        this._playLabel.node.setPosition(0, 0, 0);
        this._playLabel.string = 'PLAY SOUND';

        const chipW = Math.round(playH * 1.35);
        const chipH = Math.round(playH * 0.55);
        const dur = this._child(play, 'Duration');
        panel(dur, chipW, chipH, 6, new Color(255, 244, 214, 255), INK, 2);
        dur.setPosition(innerW / 2 - chipW / 2 - playH * 0.22, 0, 0);
        const durLabel = this._label(dur, 'Text', Math.max(11, Math.round(chipH * 0.46)), INK, 'center');
        durLabel.string = '0:03';
        durLabel.node.setPosition(0, 0, 0);

        const playBtn = play.addComponent(Button);
        playBtn.transition = Button.Transition.SCALE;
        playBtn.zoomScale = 0.95;
        play.on(Button.EventType.CLICK, () => {
            UITweens.squashStretch(play);
            this.previewSelected();
        }, this);
        cursor = cursor - playH - Math.round(h * 0.028);

        // --- origin box, last, content-sized ------------------------------
        // In the reference the ORIGIN box is a small panel directly under
        // PLAY SOUND, with paper space beneath it — not a box stretched to
        // the bottom of the page. ~19% of the page fits the ORIGIN title,
        // two lines of lore and the unlock line.
        const bottom = -h / 2 + Math.round(h * 0.075);
        const loreH = Math.min(Math.max(92, cursor - bottom), Math.round(h * 0.19));
        const loreCy = cursor - loreH / 2;
        const loreBox = this._child(page, 'LoreBox');
        panel(loreBox, innerW, loreH, 8, new Color(235, 225, 206, 255), INK, 2);
        loreBox.setPosition(0, loreCy, 0);
        this._loreBox = loreBox;

        const originTag = this._child(loreBox, 'OriginTag');
        panel(originTag, 86, 18, 4, new Color(235, 225, 206, 255), null);
        originTag.setPosition(0, loreH / 2, 0);
        const loreTitle = this._label(originTag, 'Title', 12, INK_SOFT, 'center');
        loreTitle.string = 'ORIGIN';
        loreTitle.isBold = true;
        loreTitle.node.setPosition(0, 0, 0);

        this._loreLabel = this._label(loreBox, 'Lore', Math.max(13, Math.round(h * 0.026)), INK, 'left');
        this._loreLabel.verticalAlign = Label.VerticalAlign.TOP;
        this._loreLabel.enableWrapText = true;
        this._loreLabel.overflow = Label.Overflow.CLAMP;
        const loreTextW = innerW - 28;
        this._loreLabel.node.getComponent(UITransform)!.setContentSize(loreTextW, Math.max(40, loreH - 58));
        // Anchor top-left so the text grows downward inside the box.
        this._loreLabel.node.getComponent(UITransform)!.setAnchorPoint(0, 1);
        this._loreLabel.node.setPosition(-innerW / 2 + 14, loreH / 2 - 22, 0);

        this._unlockLabel = this._label(loreBox, 'Unlock', Math.max(11, Math.round(h * 0.022)), INK_SOFT, 'left');
        this._unlockLabel.node.setPosition(-innerW / 2 + 14, -loreH / 2 + 16, 0);
        this._unlockLabel.node.getComponent(UITransform)!.setContentSize(loreTextW, 18);
        this._unlockLabel.overflow = Label.Overflow.CLAMP;

        // Page number inside the page, under the origin box.
        const numY = -h / 2 + Math.round(h * 0.032);
        this._rightPageNum = this._label(page, 'RightPageNum', Math.max(11, Math.round(h * 0.024)), INK_SOFT, 'center');
        this._rightPageNum.node.getComponent(UITransform)!.setAnchorPoint(1, 0.5);
        this._rightPageNum.horizontalAlign = Label.HorizontalAlign.RIGHT;
        this._rightPageNum.node.setPosition(w / 2 - pad, numY, 0);
    }

    /** Coloured index tabs sticking out of the right edge, as in the reference. */
    private _buildIndexTabs(page: Node, w: number, h: number): void {
        const colors = [
            new Color(214, 84, 72, 255),
            new Color(232, 150, 64, 255),
            new Color(110, 168, 104, 255),
            new Color(74, 116, 184, 255),
        ];
        const tabW = Math.max(16, Math.round(w * 0.05));
        const tabH = Math.round(h * 0.12);
        const top = h * 0.16;
        colors.forEach((c, i) => {
            const tab = this._child(page, 'Index' + i);
            panel(tab, tabW, tabH, 3, c, INK, 2);
            tab.setPosition(w / 2 + tabW * 0.22, top - i * (tabH + 6), 0);
        });
    }

    /** ALL / COMMON / RARE / MYTHIC, the row under the title. */
    private _buildFilters(page: Node, w: number, h: number, pad: number): void {
        const specs: { key: 'all' | MemeRarity; text: string; frac: number }[] = [
            { key: 'all', text: 'ALL', frac: 0.13 },
            { key: 'Common', text: 'COMMON', frac: 0.20 },
            { key: 'Rare', text: 'RARE', frac: 0.15 },
            { key: 'Mythic', text: 'MYTHIC', frac: 0.18 },
        ];
        const fH = Math.max(22, Math.round(h * 0.046));
        const gap = Math.round(w * 0.018);
        const y = h / 2 - h * 0.145;
        let x = -w / 2 + pad;
        const font = Math.max(11, Math.round(fH * 0.40));
        for (const spec of specs) {
            const fw = Math.round(w * spec.frac);
            const pill = this._child(page, 'Filter_' + spec.key);
            panel(pill, fw, fH, 5, PAPER, INK, 2);
            pill.setPosition(x + fw / 2, y, 0);
            const label = this._label(pill, 'Text', font, INK, 'center');
            label.string = spec.text;
            label.isBold = true;
            label.node.setPosition(0, 0, 0);
            label.node.getComponent(UITransform)!.setContentSize(fw - 4, fH);
            const btn = pill.addComponent(Button);
            btn.transition = Button.Transition.SCALE;
            btn.zoomScale = 0.94;
            pill.on(Button.EventType.CLICK, () => this._setFilter(spec.key), this);
            this._filterBtns.push({ key: spec.key, node: pill, label });
            x += fw + gap;
        }
        this._paintFilters();
    }

    private _setFilter(key: 'all' | MemeRarity): void {
        if (this._filter === key) return;
        this._filter = key;
        this._page = 0;
        // Tab snap: the pressed pill squashes, the grid flips to the new set.
        const btn = this._filterBtns.find((f) => f.key === key);
        if (btn) UITweens.squashStretch(btn.node);
        UITweens.sfx('tick');
        if (this._grid?.isValid) UITweens.pageFlip(this._grid, () => this.refresh());
        else this.refresh();
    }

    private _paintFilters(): void {
        for (const f of this._filterBtns) {
            const t = f.node.getComponent(UITransform)!;
            const on = f.key === this._filter;
            panel(f.node, t.width, t.height, 5, on ? INK : PAPER, INK, 2);
            f.label.color = on ? PAPER : INK;
        }
    }

    /**
     * What the book admits to knowing. Owned and spotted memes get real slots;
     * memes never met are NOT listed — instead a few "?" teaser holes trail the
     * page, so there is always "more out there" and never a total to count down.
     * Rarity filters only see what the player knows the rarity of.
     */
    private _visible(): readonly IMemeCoinData[] {
        const all = MemeCollectionManager.catalogue;
        const known = all.filter((m) => this._knowledge(m) !== 'unknown');
        if (this._filter !== 'all') return known.filter((m) => m.rarity === this._filter);
        const teasers = all.filter((m) => this._knowledge(m) === 'unknown').slice(0, MYSTERY_TEASERS);
        return [...known, ...teasers];
    }

    /** owned > spotted (met on the table, silhouette + clue) > unknown (bare "?"). */
    private _knowledge(m: IMemeCoinData): 'owned' | 'spotted' | 'unknown' {
        if (MemeCollectionManager.isUnlocked(m.id)) return 'owned';
        if (MemeCollectionManager.isSpotted(m.id)) return 'spotted';
        return 'unknown';
    }

    /** BACK on the left, PREV/NEXT on the right, all inside the safe area. */
    private _buildBottomBar(root: Node, size: { width: number; height: number }): void {
        const w = size.width;
        const h = size.height;

        const BTN_W = Math.round(Math.max(108, w * 0.09));
        const BTN_H = Math.max(40, Math.round(h * (32 / 576)));
        const MARGIN = Math.round(w * 0.04);
        const GAP = 16;
        // Button row sits in the slate band under the book (reference y ≈ 544/576).
        const y = -h * ((544 - 288) / 576);

        // A helper so centre-anchored text always sits mid-button.
        const centreLabel = (btn: Node, text: string, size2: number, color: Color) => {
            const lbl = this._label(btn, 'Text', size2, color, 'center');
            lbl.node.setPosition(0, 0, 0);
            lbl.string = text;
            return lbl;
        };
        const mkButton = (
            name: string, x: number, bw: number, face: Color, ink: Color, text: string,
        ) => {
            const btn = this._child(root, name);
            panel(btn, bw, BTN_H, 12, face, INK, 3);
            btn.setPosition(x, y, 0);
            centreLabel(btn, text, 19, ink);
            const b = btn.getComponent(Button) ?? btn.addComponent(Button);
            b.transition = Button.Transition.SCALE;
            b.zoomScale = 0.94;
            return btn;
        };

        // BACK — bottom left.
        if (!root.getChildByName('ButtonBack')) {
            const back = mkButton('ButtonBack', -w / 2 + MARGIN + BTN_W / 2, BTN_W + 12,
                BEVEL, PAPER, '▶  ' + I18n.t('codex_back'));
            back.on(Button.EventType.CLICK, () => {
                UITweens.squashStretch(back);
                this.hide();
            }, this);
        }

        // NEXT sits at the right margin; PREV is one button + gap to its left.
        // Positions are computed from the right edge so they can never overlap.
        const nextX = w / 2 - MARGIN - BTN_W / 2;
        const prevX = nextX - BTN_W - GAP;

        if (!root.getChildByName('ButtonNext')) {
            const next = mkButton('ButtonNext', nextX, BTN_W,
                new Color(92, 158, 106, 255), PAPER, 'NEXT ›');
            next.on(Button.EventType.CLICK, () => {
                UITweens.squashStretch(next);
                this.turnPage(1);
            }, this);
        }
        if (!root.getChildByName('ButtonPrev')) {
            const prev = mkButton('ButtonPrev', prevX, BTN_W, PAPER_EDGE, INK, '‹ PREV');
            prev.on(Button.EventType.CLICK, () => {
                UITweens.squashStretch(prev);
                this.turnPage(-1);
            }, this);
        }
    }

    private _buildCloseButton(root: Node, size: { width: number; height: number }): void {
        // The BACK button in the bottom bar is the single exit; nothing else
        // needs a close affordance.
        if (!root.getChildByName('ButtonBack')) {
            console.warn('[Codex] bottom bar did not create a BACK button');
        }
    }

    // ------------------------------------------------------------- helpers
    private _child(parent: Node, name: string): Node {
        const existing = parent.getChildByName(name);
        if (existing) return existing;
        const n = new Node(name);
        n.layer = parent.layer;
        parent.addChild(n);
        n.addComponent(UITransform);
        return n;
    }

    /**
     * Create a label with a correct anchor for its alignment.
     *
     * THE BUG THIS FIXES: a Label's node anchor defaults to (0.5, 0.5), so
     * `setPosition(-w/2 + 34)` with LEFT alignment puts the text's CENTRE there
     * and it spills off the page edge onto the spine. Left-aligned text must be
     * anchored at (0, 0.5) and positioned at the left edge; centred text stays
     * at (0.5, 0.5).
     */
    private _label(
        parent: Node, name: string, fontSize: number, color: Color,
        align: 'left' | 'center' = 'left',
    ): Label {
        const node = this._child(parent, name);
        const label = node.getComponent(Label) ?? node.addComponent(Label);
        label.useSystemFont = true;
        label.fontFamily = HAND_FONT;
        label.fontSize = fontSize;
        label.lineHeight = Math.round(fontSize * 1.3);
        label.color = color;
        label.overflow = Label.Overflow.NONE;

        const t = node.getComponent(UITransform)!;
        if (align === 'left') {
            label.horizontalAlign = Label.HorizontalAlign.LEFT;
            t.setAnchorPoint(0, 0.5);
        } else {
            label.horizontalAlign = Label.HorizontalAlign.CENTER;
            t.setAnchorPoint(0.5, 0.5);
        }
        return label;
    }

    // ------------------------------------------------------------- refresh
    public refresh(): void {
        if (!this._grid?.isValid) return;
        const visible = this._visible();
        const pages = Math.max(1, Math.ceil(visible.length / PER_PAGE));
        if (this._page >= pages) this._page = 0;

        // Destroy (not just detach) old slots: each holds a Button listener and stagger
        // tweens, and every page flip / filter change used to orphan a full page of them.
        // The selection ring is cached by reference, so keep it alive.
        for (const child of this._grid.children.slice()) {
            child.removeFromParent();
            if (child === this._ring) continue;
            Tween.stopAllByTarget(child);
            child.destroy();
        }
        this._cards.clear();
        this._artRequest.forEach((_url, sprite) => {
            if (!sprite.isValid) this._artRequest.delete(sprite);
        });

        const start = this._page * PER_PAGE;
        const slice = visible.slice(start, start + PER_PAGE);
        const stagger = this._staggerOnRefresh;
        this._staggerOnRefresh = false;
        slice.forEach((meme, i) => {
            const card = this._buildCard(meme, i);
            this._cards.set(meme.id, card);
            this._applyCardState(meme, card);
            // Binder entrance: slots pop in one after another, 25ms apart.
            if (stagger) {
                const target = card.node;
                target.setScale(0.01, 0.01, 1);
                tween(target)
                    .delay(i * 0.025)
                    .to(0.22, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
                    .start();
            }
        });

        // Never print the total: "how many are left?" must stay unanswerable.
        const owned = MemeCollectionManager.unlockedCount;
        if (this._counter) this._counter.string = I18n.t('dict_counter', { n: owned });
        if (this._collectedLabel) this._collectedLabel.string = I18n.t('dict_collected', { n: owned });
        if (this._leftPageNum) {
            const last = slice[slice.length - 1];
            this._leftPageNum.string = last ? String(this._slotNumber(last.id)) : '';
        }
        this._paintFilters();

        // Keep the open entry when it is still in this filter; otherwise show
        // the first slot on the page so the right page is never blank.
        const still = this._selected && visible.some((m) => m.id === this._selected!.id);
        if (still) this.select(this._selected!.id);
        else if (slice.length) this.select(slice[0].id);
        else this._renderEmptyRightPage();

        if (this.debugLog) {
            console.log('[Codex] page', this._page + 1, 'of', pages,
                '| slots', slice.length, '| owned', MemeCollectionManager.unlockedCount);
        }
    }

    /**
     * Build one slot.
     *
     * The node holds BOTH a recessed hole (drawn with Graphics) and, when the
     * meme is owned, a coin sprite on top. Uncollected slots simply never get
     * the sprite — the hole stays visible with a "?" over it.
     */
    private _buildCard(meme: IMemeCoinData, index: number) {
        const col = index % COLUMNS;
        const row = Math.floor(index / COLUMNS);
        const { slot, pitch, topY } = this._gridMetrics(this._grid!.parent!);

        const node = this._child(this._grid!, 'Slot_' + meme.id);
        node.getComponent(UITransform)!.setContentSize(slot, slot);
        node.setPosition(
            (col - (COLUMNS - 1) / 2) * pitch,
            topY - row * pitch,
            0,
        );

        // Hole: outer rim + darker inner disc, so it reads as pressed in.
        const hole = this._child(node, 'Hole');
        disc(hole, slot, HOLE_FILL, INK_SOFT, 2);
        hole.getComponent(UITransform)!.setContentSize(slot, slot);
        const inner = this._child(node, 'HoleInner');
        disc(inner, slot * 0.84, HOLE_SHADOW, null);

        // The "?" and slot number, hidden once the meme is collected.
        // Centred: these sit in the middle of the hole, not at a text margin.
        const q = this._label(node, 'Q', Math.round(slot * 0.40), INK_SOFT, 'center');
        q.string = '?';
        q.node.setPosition(0, slot * 0.04, 0);

        const num = this._label(node, 'Num', Math.max(10, Math.round(slot * 0.11)), INK_SOFT, 'center');
        num.string = '#' + String(this._slotNumber(meme.id)).padStart(3, '0');
        num.node.setPosition(0, -slot / 2 + Math.max(10, slot * 0.13), 0);

        // Coin layer (only filled in when owned).
        const coin = this._child(node, 'Coin');
        coin.getComponent(UITransform)!.setContentSize(slot * 0.82, slot * 0.82);
        const coinSprite = coin.addComponent(Sprite);
        coinSprite.sizeMode = Sprite.SizeMode.CUSTOM;
        coinSprite.type = Sprite.Type.SIMPLE;
        const coinG = gfx(coin);

        // Hand-placed jitter: deterministic from the id, so a card never moves
        // between refreshes but the page is not a perfect lattice.
        const j = this._jitterFor(meme.id);
        coin.angle = j.angle;

        // The reference does not print a name under each hole — the number
        // sits inside the empty socket. A label here would land in the gap
        // and collide with the next row.
        const nameLabel = this._label(
            node, 'Name', Math.max(11, Math.round(slot * 0.14)), INK, 'center',
        );
        nameLabel.node.active = false;

        // Rarity rim sits between the hole and the coin; painted in _applyCardState.
        const rim = this._child(node, 'Rim');
        rim.getComponent(UITransform)!.setContentSize(slot, slot);
        rim.setSiblingIndex(coin.getSiblingIndex());

        // No SCALE transition: squash (owned) and shake (locked) own the feel, and
        // Button's own scale tween fought both.
        const btn = node.addComponent(Button);
        btn.transition = Button.Transition.NONE;
        node.on(Button.EventType.CLICK, () => {
            if (MemeCollectionManager.isUnlocked(meme.id)) {
                // Owned: crisp 0.92 -> 1.05 -> 1.0 + bright tick.
                JuiceKit.squash(node, new Vec3(1, 1, 1));
                UITweens.sfx('tick', 1.15);
            } else {
                // Locked slot: reject the tap with a shake and a dull thud.
                // Still select it so the right page shows the unlock goal.
                UITweens.shakeX(node, 6);
                UITweens.sfx('thud');
            }
            this.select(meme.id);
        }, this);

        return {
            node, labelNode: nameLabel.node, label: nameLabel,
            coin, coinSprite, coinG,
        };
    }

    /**
     * Slot diameter, pitch and first-row Y, measured off the reference image.
     *
     * On the 1024×576 mock the holes are ~74px across and the pitch is ~89px,
     * so the gap is 0.20 of a hole — not half a hole. The 4×3 block starts
     * 22% of the way down the page (under the title and the filter row) and
     * stops above a footer strip.
     */
    private _gridMetrics(page: Node): { slot: number; pitch: number; topY: number } {
        const t = page.getComponent(UITransform);
        const pageW = t?.width ?? 600;
        const pageH = t?.height ?? 640;

        /** Gap between holes, as a fraction of the hole diameter (measured 15/74). */
        const GAP_RATIO = 0.20;
        /** The measured block is ~61% of the page; this stops a wide page growing past it. */
        const WIDTH_RATIO = 0.64;

        const headerBand = pageH * 0.22;   // title + filter row
        const footerBand = pageH * 0.06;   // "N collected" + page number

        const maxBlockW = Math.min(pageW * WIDTH_RATIO, pageW - 52);
        const widthSpanFactor = COLUMNS + (COLUMNS - 1) * GAP_RATIO;
        const dByWidth = maxBlockW / widthSpanFactor;

        // Footer comes out of the usable height BEFORE the block is sized,
        // so the last hole cannot cover the page number.
        const usableH = Math.max(120, pageH - headerBand - footerBand);
        const heightSpanFactor = ROWS_PER_PAGE + (ROWS_PER_PAGE - 1) * GAP_RATIO;
        const dByHeight = usableH / heightSpanFactor;

        // Take the tighter of the two constraints. Height is almost always the
        // binding one on a near-square page, which is correct: overflowing the
        // page is worse than a slightly smaller hole.
        const slot = Math.max(24, Math.min(dByWidth, dByHeight));
        const pitch = slot * (1 + GAP_RATIO);

        // Centre the block vertically in the band between header and page bottom.
        const blockH = slot * heightSpanFactor;
        const bandTop = pageH / 2 - headerBand;
        const blockTop = bandTop - (usableH - blockH) / 2;
        const topY = blockTop - slot / 2;

        return { slot, pitch, topY };
    }

    /** Stable 1-based slot number, independent of paging. */
    private _slotNumber(id: string): number {
        const i = MemeCollectionManager.catalogue.findIndex((m) => m.id === id);
        return i < 0 ? 0 : i + 1;
    }

    /** Deterministic per-id tilt and scale, ±5deg / 0.96–1.04. */
    private _jitterFor(id: string): { angle: number; scale: number } {
        let h = 0;
        for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
        const a = ((h % 1000) / 1000) * 2 - 1;
        const b = (((h >>> 10) % 1000) / 1000) * 2 - 1;
        return { angle: a * 5, scale: 0.96 + ((b + 1) / 2) * 0.08 };
    }

    /** Toggle a slot between collected and empty. */
    private _applyCardState(meme: IMemeCoinData, card: {
        node: Node; labelNode: Node; label: Label;
        coin: Node; coinSprite: Sprite | null; coinG: Graphics;
    }): void {
        const owned = MemeCollectionManager.isUnlocked(meme.id);
        const q = card.node.getChildByName('Q');
        const num = card.node.getChildByName('Num');

        const knowledge = this._knowledge(meme);
        if (q) q.active = !owned;
        // Slot numbers would leak how big the book is: only met memes get one.
        if (num) num.active = knowledge === 'spotted';
        this._paintRim(card.node, owned ? meme.rarity : null);

        // Small red dot on every unseen slot, so the player knows where to tap.
        const isNew = MemeCollectionManager.isNew(meme.id);
        const existingDot = card.node.getChildByName('NewDot');
        if (isNew) {
            const slot = card.node.getComponent(UITransform)?.width ?? 64;
            const dotD = Math.max(10, Math.round(slot * 0.18));
            const dot = existingDot ?? this._child(card.node, 'NewDot');
            disc(dot, dotD, RED_TAG, PAPER, 2);
            dot.setPosition(slot * 0.34, slot * 0.34, 0);
            dot.active = true;
            dot.setSiblingIndex(card.node.children.length - 1);
        } else if (existingDot) {
            existingDot.active = false;
        }

        if (!card.coinSprite) {
            card.coin.active = false;
            return;
        }

        if (owned) {
            card.coin.active = true;
            const j = this._jitterFor(meme.id);
            card.coin.setScale(j.scale, j.scale, 1);
            card.coin.angle = j.angle;
            card.label.string = '';
            card.labelNode.active = false;

            // Placeholder disc in the rarity colour; cleared when art arrives.
            const d = card.coin.getComponent(UITransform)!.width;
            disc(card.coin, d, RARITY_COLOR[meme.rarity] ?? RARITY_COLOR.Common, INK, 2);
            card.coinSprite.color = new Color(255, 255, 255, 255);

            this._loadArt(meme.coinTextureUrl, card.coinSprite, () => {
                if (card.coinG.isValid) card.coinG.clear();
            });
        } else {
            // Spotted: silhouette unlock goal — the coin's real shape in flat ink,
            // "?" on top. Never met: a bare "?" hole, no shape, no clue.
            // Hidden until the art arrives so a slow CDN never shows a blank disc.
            card.coin.active = false;
            card.label.string = '';
            card.labelNode.active = false;
            card.coinG.clear();
            if (knowledge !== 'spotted') return;
            card.coinSprite.color = SILHOUETTE_INK;
            card.coin.setScale(0.86, 0.86, 1);
            card.coin.angle = 0;
            this._loadArt(meme.coinTextureUrl, card.coinSprite, () => {
                if (!card.coin.isValid || MemeCollectionManager.isUnlocked(meme.id)) return;
                card.coin.active = true;
                if (q?.isValid) q.setSiblingIndex(card.node.children.length - 1);
            });
        }
    }

    /**
     * Crisp rarity ring around a collected slot: 3px rarity stroke over a 1px ink
     * keyline. Mythic adds a second outer ring so the top tier reads at a glance.
     */
    private _paintRim(slotNode: Node, rarity: MemeRarity | null): void {
        const rim = slotNode.getChildByName('Rim');
        if (!rim) return;
        const g = gfx(rim);
        g.clear();
        if (!rarity) return;
        const d = slotNode.getComponent(UITransform)?.width ?? 64;
        const c = RARITY_COLOR[rarity] ?? RARITY_COLOR.Common;
        g.strokeColor = INK;
        g.lineWidth = 1;
        g.circle(0, 0, d / 2 + 1);
        g.stroke();
        g.strokeColor = c;
        g.lineWidth = 3.5;
        g.circle(0, 0, d / 2 - 2);
        g.stroke();
        if (rarity === 'Mythic' || rarity === 'Epic') {
            g.strokeColor = new Color(c.r, c.g, c.b, rarity === 'Mythic' ? 170 : 90);
            g.lineWidth = 2;
            g.circle(0, 0, d / 2 + 5);
            g.stroke();
        }
    }

    // --------------------------------------------------------------- select
    public select(memeId: string): void {
        const meme = MemeCollectionManager.getMeme(memeId);
        if (!meme) return;
        this._selected = meme;
        const owned = MemeCollectionManager.isUnlocked(meme.id);
        const tint = RARITY_COLOR[meme.rarity] ?? RARITY_COLOR.Common;

        this._highlightCard(memeId);

        const slotNo = this._slotNumber(meme.id);
        const knowledge = this._knowledge(meme);
        const unknown = knowledge === 'unknown';
        if (this._nameLabel) {
            this._nameLabel.string = owned ? meme.name : '???';
            this._nameLabel.color = INK;
        }
        if (this._subLabel) {
            const pretty = meme.id.replace(/[_-]+/g, ' ').replace(/\s+\d+$/, '').trim().toUpperCase();
            const no = ('00' + slotNo).slice(-3);
            this._subLabel.string = owned
                ? `${pretty}   ·   NO. ${no}`
                : unknown ? 'NO. ???' : `NO. ${no}`;
        }

        // Rarity is only known once the meme has been met.
        if (this._rarityTag) {
            this._rarityTag.active = true;
            const t = this._rarityTag.getComponent(UITransform)!;
            panel(this._rarityTag, t.width, t.height, 6, unknown ? PAPER_EDGE : tint, INK, 2);
        }
        if (this._rarityLabel) {
            this._rarityLabel.string = unknown ? '???' : meme.rarity.toUpperCase();
            this._rarityLabel.color = INK;
        }

        if (this._loreLabel) {
            this._loreLabel.string = owned
                ? meme.loreDescription
                : unknown
                    ? I18n.t('dict_unknown_lore')
                    : (meme.hint ? I18n.t('dict_clue', { hint: meme.hint }) : I18n.t('dict_spotted_lore'));
            this._loreLabel.color = owned ? INK : INK_SOFT;
        }

        if (this._unlockLabel) {
            this._unlockLabel.string = owned || unknown ? '' : unlockGoalText(meme.unlockCondition);
        }

        if (this._powerLabel) {
            // The power is part of the surprise: you learn it by meeting the meme.
            this._powerLabel.string = unknown ? I18n.t('dict_power_unknown') : I18n.t('dict_power', { power: this._powerText(meme) });
        }
        this._refreshEquip(meme, owned);

        const isNew = MemeCollectionManager.isNew(meme.id);
        if (isNew) this._viewedNew.add(meme.id);
        if (this._newBadge) this._newBadge.active = isNew;
        if (this._rightPageNum) {
            this._rightPageNum.string = unknown ? '' : `PAGE ${slotNo}`;
        }

        // Artwork, or an empty frame for a locked meme.
        if (this._artSprite) {
            const art = this._artSprite;
            if (owned) {
                // Clear first: the previous meme's picture stayed up until the new one loaded.
                const url = meme.fullMemeArtUrl || meme.coinTextureUrl;
                if (!this._frames.has(url)) art.spriteFrame = null;
                art.color = new Color(255, 255, 255, 255);
                this._setArtFallback(meme);
                this._loadArt(url, art,
                    () => { if (this._selected === meme) this._setArtFallback(null); },
                    () => { if (this._selected === meme) this._setArtFallback(meme); });
            } else {
                this._artRequest.delete(art);
                art.spriteFrame = null;
                art.color = new Color(0, 0, 0, 0);
                this._setArtFallback(null);
            }
        }

        if (this._playButton) {
            const btn = this._playButton.getComponent(Button);
            if (btn) btn.interactable = owned;
        }
        if (this._playLabel) {
            this._playLabel.color = owned
                ? new Color(58, 36, 8, 255)
                : new Color(140, 120, 96, 255);
        }

        // ORIGIN card unfolds vertically every time a coin is selected.
        if (this._loreBox?.isValid) UITweens.unfoldY(this._loreBox);
    }

    private _powerText(meme: IMemeCoinData): string {
        switch (meme.ability.type) {
            case 'freeze': return I18n.t('power_freeze');
            case 'flash': return I18n.t('power_flash');
            case 'custom': {
                const id = String(meme.ability.params?.behaviorId ?? '');
                if (id === 'KnockbackBehavior') return I18n.t('power_knockback');
                if (id === 'MagnetBehavior') return I18n.t('power_magnet');
                if (id === 'BombBehavior') return I18n.t('power_bomb');
                return I18n.t('power_special');
            }
            default: return I18n.t('power_striker');
        }
    }

    // ---------------------------------------------------------------- equip
    /** "USE" pill beside the power pill: owned memes only; shows ✓ on the equipped one. */
    private _refreshEquip(meme: IMemeCoinData, owned: boolean): void {
        const pill = this._equipPill;
        if (!pill?.isValid) return;
        pill.active = owned;
        if (!owned || !this._equipLabel) return;
        const on = MemeCollectionManager.equippedId === meme.id
            || (!MemeCollectionManager.equippedId && meme.unlockCondition === 'starter');
        const t = pill.getComponent(UITransform)!;
        panel(pill, t.width, t.height, t.height / 2, on ? new Color(110, 168, 104, 255) : GOLD, INK, 2);
        this._equipLabel.string = on ? I18n.t('dict_equipped') : I18n.t('dict_equip');
        this._equipLabel.color = on ? PAPER : new Color(58, 36, 8, 255);
    }

    private _onEquipTap(): void {
        const meme = this._selected;
        if (!meme || !MemeCollectionManager.isUnlocked(meme.id)) return;
        if (!MemeCollectionManager.equip(meme.id)) return;
        // Sound first: you hear your new partner before anything else.
        JuiceFeedbackController.instance?.setActiveMeme(meme);
        JuiceFeedbackController.instance?.playUnlock(meme);
        UITweens.sfx('clink', 1.3);
        if (this._equipPill) JuiceKit.squash(this._equipPill, new Vec3(1, 1, 1));
        this._refreshEquip(meme, true);
    }

    /** Empty right page when the catalogue or active filter has no matching memes. */
    private _renderEmptyRightPage(): void {
        if (this._nameLabel) this._nameLabel.string = '—';
        if (this._subLabel) this._subLabel.string = '';
        if (this._powerLabel) this._powerLabel.string = '';
        if (this._unlockLabel) this._unlockLabel.string = '';
        if (this._rightPageNum) this._rightPageNum.string = '';
        if (this._newBadge) this._newBadge.active = false;
        if (this._equipPill) this._equipPill.active = false;
        if (this._rarityTag) this._rarityTag.active = false;
        if (this._artSprite) this._artSprite.spriteFrame = null;
        const playBtn = this._playButton?.getComponent(Button);
        if (playBtn) playBtn.interactable = false;
        if (this._loreLabel) {
            this._loreLabel.string = 'No memes unlocked in this filter yet.';
            this._loreLabel.color = INK_SOFT;
        }
    }

    /** Move the single gold ring to sit behind one slot. */
    private _highlightCard(memeId: string): void {
        const card = this._cards.get(memeId);
        if (!card?.node?.isValid) {
            if (this._ring) this._ring.active = false;
            const stale = this._grid?.getChildByName('GridNew');
            if (stale) stale.active = false;
            return;
        }
        if (!this._ring?.isValid) {
            const ring = this._child(this._grid!, 'SelectionRing');
            this._ring = ring;
        }
        const ring = this._ring!;
        const size = card.node.getComponent(UITransform)!.width + 14;
        ring.getComponent(UITransform)!.setContentSize(size, size);
        disc(ring, size, null, GOLD, 6);
        const inner = this._child(ring, 'Inner');
        disc(inner, size - 10, null, GOLD_PALE, 2);

        // Sit just behind the slot, not over it.
        const parent = card.node.parent!;
        const targetIdx = Math.max(0, parent.children.indexOf(card.node));
        if (ring.parent === parent) {
            ring.setSiblingIndex(targetIdx);
        } else {
            parent.insertChild(ring, targetIdx);
        }
        ring.setPosition(card.node.position.x, card.node.position.y, 0);
        ring.active = true;

        // One NEW sticker, on the selected collected coin, matching the mock.
        const tag = this._child(this._grid!, 'GridNew');
        const tw = Math.round(size * 0.38);
        const th = Math.round(size * 0.16);
        panel(tag, tw, th, 4, RED_TAG, INK, 2);
        tag.setPosition(
            card.node.position.x + size * 0.22,
            card.node.position.y + size * 0.30,
            0,
        );
        tag.angle = -12;
        const tagText = this._label(tag, 'Text', Math.max(9, Math.round(th * 0.52)), PAPER, 'center');
        tagText.string = 'NEW';
        tagText.isBold = true;
        tagText.node.setPosition(0, 0, 0);
        tag.active = MemeCollectionManager.isNew(memeId);
        tag.setSiblingIndex(parent.children.length - 1);
    }

    /** Page through the catalogue with the horizontal card flip. */
    public turnPage(delta: number): void {
        const total = this._visible().length || 1;
        const pages = Math.max(1, Math.ceil(total / PER_PAGE));
        const next = Math.min(pages - 1, Math.max(0, this._page + delta));
        if (next === this._page) return;
        this._page = next;
        UITweens.sfx('tick');
        if (this._grid?.isValid) UITweens.pageFlip(this._grid, () => this.refresh());
        else this.refresh();
    }

    /** Replay the selected meme's SFX. */
    public previewSelected(): void {
        const meme = this._selected;
        if (!meme) return;
        if (!MemeCollectionManager.isUnlocked(meme.id)) return;
        // Mashing PLAY should restart the gag, not stack five copies into clipping.
        const now = Date.now();
        if (now - this._lastPreviewAt < 250) return;
        this._lastPreviewAt = now;

        const juice = JuiceFeedbackController.instance;
        if (juice) {
            juice.playUnlock(meme);
            return;
        }
        const ref = meme.sfx.onUnlock || meme.sfx.onHit || meme.sfx.onAbility;
        if (!ref) return;
        AssetSyncManager.instance?.loadAudioHot(ref, (clip) => {
            if (!clip) return;
            const sm = SoundManager.instance;
            if (sm?.isValid) sm.playClip(clip, 1);
        });
    }

    public closeDetail(): void {
        this._selected = null;
        this._renderEmptyRightPage();
    }

    /** Refresh one slot after an unlock elsewhere (e.g. the gacha popup). */
    public markUnlocked(memeId: string): void {
        const meme = MemeCollectionManager.getMeme(memeId);
        const card = this._cards.get(memeId);
        if (!meme || !card) return;
        this._applyCardState(meme, card);
        card.node.setScale(0.85, 0.85, 1);
        tween(card.node)
            .to(0.16, { scale: new Vec3(1.1, 1.1, 1) })
            .to(0.12, { scale: new Vec3(1, 1, 1) })
            .start();
    }

    // ------------------------------------------------------------------ art
    /** Last URL asked for per sprite; a slow load must not overwrite a newer selection. */
    private readonly _artRequest = new Map<Sprite, string>();

    private _loadArt(url: string, sprite: Sprite, onDone?: () => void, onFail?: () => void): void {
        if (!url) {
            onFail?.();
            return;
        }
        this._artRequest.set(sprite, url);
        const cached = this._frames.get(url);
        if (cached) {
            sprite.spriteFrame = cached;
            onDone?.();
            return;
        }
        const sync = AssetSyncManager.instance;
        if (!sync?.isValid) {
            onFail?.();
            return;
        }
        sync.loadSpriteHot(url, (frame) => {
            if (this._artRequest.get(sprite) !== url) return;
            if (!frame) {
                if (this.debugLog) console.warn('[Codex] art failed:', url);
                onFail?.();
                return;
            }
            this._frames.set(url, frame);
            if (sprite.isValid) sprite.spriteFrame = frame;
            onDone?.();
        });
    }

    /** Rarity disc shown in the art frame while art loads or when it failed. */
    private _setArtFallback(meme: IMemeCoinData | null): void {
        const frame = this._artNode?.parent;
        if (!frame?.isValid || !this._artNode) return;
        let fb = frame.getChildByName('ArtFallback');
        if (!meme) {
            if (fb) fb.active = false;
            return;
        }
        if (!fb) {
            fb = this._child(frame, 'ArtFallback');
            fb.setSiblingIndex(this._artNode.getSiblingIndex());
        }
        const d = Math.round(this._artNode.getComponent(UITransform)!.width * 0.8);
        disc(fb, d, RARITY_COLOR[meme.rarity] ?? RARITY_COLOR.Common, INK, 3);
        fb.active = true;
    }
}
