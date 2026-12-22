/**
 * Sound-first, 3-beat unlock reveal (~1.2s, tap to skip).
 *
 * Built entirely at runtime so no prefab is required: a dimmed backdrop and a
 * card that drops in as a silhouette. Beat 1 plays the meme's own sound (with a
 * mute-safe caption), beat 2 floods the rarity colour, beat 3 snaps in the name
 * and art. The sound lands before the picture, so the player guesses the meme
 * by ear for a split second — that guess is the hook.
 */
import {
    _decorator, Button, Color, Component, Graphics, Label, Node, Sprite, SpriteFrame,
    Tween, UITransform, Vec3, tween, view, BlockInputEvents, Widget,
} from 'cc';
import { I18n } from '../I18n';
import { AssetSyncManager } from '../Meme/AssetSyncManager';
import { IGachaReward, IMemeCoinData, MemeRarity, sfxCaptionFor } from '../Meme/MemeCoinData';
import { JuiceFeedbackController } from '../Meme/JuiceFeedbackController';
import { UITweens } from './UITweens';
import { JuiceKit } from './JuiceKit';

const { ccclass, property } = _decorator;

const RARITY_COLOR: Record<MemeRarity, Color> = {
    Common: new Color(150, 158, 176, 255),
    Rare: new Color(90, 170, 255, 255),
    Epic: new Color(190, 120, 255, 255),
    Mythic: new Color(255, 176, 60, 255),
};

const CARD_W = 300;
const CARD_H = 400;
const ART_SIZE = 220;
const ART_Y = 20;
/** Fixed rest position; re-reading the live position mid-drop made queued cards drift up. */
const CARD_HOME = new Vec3(0, 60, 0);
const TITLE_ROLLING = new Color(235, 238, 248, 255);
const TITLE_SETTLED = new Color(255, 255, 255, 255);

/**
 * 3-beat reveal, ~1.2s, sound first:
 *   beat 1 (0.00s)  SOUND — the meme's own sting + its comic caption; card drops as a silhouette
 *   beat 2 (0.40s)  RARITY — card floods with the rarity colour, one rising tick per tier
 *   beat 3 (0.80s)  NAME — art + name snap in with 0.92 -> 1.05 -> 1.0, clink + burst
 * Any tap jumps straight to beat 3. Queued follow-ups run at half length.
 */
const BEAT_RARITY = 0.40;
const BEAT_NAME = 0.80;
const QUEUED_SPEED = 0.5;
const SILHOUETTE = new Color(36, 40, 54, 255);
const RARITY_TIER: Record<MemeRarity, number> = { Common: 1, Rare: 2, Epic: 3, Mythic: 4 };
/** After the reveal, ignore dismiss taps this long so a skip double-tap can't hide the card unseen. */
const SETTLE_DWELL_MS = 300;

@ccclass('MemeRewardPopup')
export class MemeRewardPopup extends Component {
    public static instance: MemeRewardPopup | null = null;

    @property({ tooltip: '開啟除錯記錄' })
    public debugLog: boolean = false;

    private _backdrop: Node | null = null;
    private _card: Node | null = null;
    private _cardSprite: Sprite | null = null;
    private _title: Label | null = null;
    private _rarityLabel: Label | null = null;
    private _lore: Label | null = null;
    private _cta: Label | null = null;
    /** True between beat 1 and beat 3; a tap then skips to the name. */
    private _rolling = false;
    private _onDone: (() => void) | null = null;
    private _rollMeme: IMemeCoinData | null = null;
    /** Pending beat callbacks, so skip / hide can cancel exactly these. */
    private _beats: (() => void)[] = [];
    private _settledAt = 0;

    onLoad(): void {
        MemeRewardPopup.instance = this;
        this._build();
        this.node.active = false;
    }

    onDestroy(): void {
        this.unscheduleAllCallbacks();
        if (this._card?.isValid) Tween.stopAllByTarget(this._card);
        this._setBackdropAlpha(0);
        if (MemeRewardPopup.instance === this) MemeRewardPopup.instance = null;
    }

    // ------------------------------------------------------------ public api
    /**
     * Show the reveal for a gacha reward.
     * @param reward  the pull result
     * @param onDone  called when the player dismisses the card
     */
    /** Force-hide so reward text never bleeds into the next round (no onDone). */
    public hideImmediately(): void {
        this.unscheduleAllCallbacks();
        this._rolling = false;
        this._beats = [];
        this._onDone = null;
        if (this._card?.isValid) Tween.stopAllByTarget(this._card);
        this._applyHiddenState();
    }

    public show(reward: IGachaReward, onDone?: () => void, quick = false): void {
        this.unscheduleAllCallbacks();
        this._rolling = false;
        this._beats = [];
        this._settledAt = 0;
        this._onDone = onDone ?? null;
        if (!reward?.meme) {
            // A malformed reward (missing codex entry) must never stall the win screen.
            this._applyHiddenState();
            this._onDone = null;
            onDone?.();
            return;
        }
        this.node.active = true;
        const parent = this.node.parent;
        if (parent?.isValid) {
            this.node.setSiblingIndex(parent.children.length - 1);
        }

        const meme = reward.meme;
        const tint = RARITY_COLOR[meme.rarity] ?? RARITY_COLOR.Common;

        this._setBackdropAlpha(0);
        UITweens.fadeBackdrop(this._backdropGraphics(), 200, 0.18);

        // Entrance: the mystery coin drops from above with a bounce, then
        // wobbles in place while the reel spins.
        if (this._card?.isValid) {
            Tween.stopAllByTarget(this._card);
            this._card.active = true;
            this._card.setScale(0.6, 0.6, 1);
            this._card.angle = 0;
            // New memes drop as a silhouette; rarity is beat 2's job. Duplicates show it at once.
            this._paintCard(reward.isNew ? SILHOUETTE : tint);
            if (this._cardSprite) this._cardSprite.spriteFrame = null;
            this._artUrl = '';
            const home = CARD_HOME.clone();
            this._card.setPosition(home.x, home.y + 220, home.z);
            tween(this._card)
                .to(0.26, { position: home }, { easing: 'backOut' })
                .call(() => {
                    if (!this._card?.isValid) return;
                    // Wobble: ±4°, decaying, about half a second.
                    tween(this._card!)
                        .to(0.07, { angle: 4 })
                        .to(0.10, { angle: -3 })
                        .to(0.09, { angle: 2 })
                        .to(0.08, { angle: -1 })
                        .to(0.06, { angle: 0 })
                        .start();
                })
                .start();
            tween(this._card)
                .to(0.25, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
                .start();
        }

        if (this._rarityLabel) {
            this._rarityLabel.node.active = true;
            this._rarityLabel.string = reward.isNew ? '' : I18n.t('rarity_' + meme.rarity).toUpperCase();
        }
        if (this._title) this._title.node.active = true;

        this._resetSecondaryLabels();

        if (reward.isNew) {
            this._startBeats(meme, reward.fromPity, quick ? QUEUED_SPEED : 1);
        } else {
            const bonus = reward.duplicateBonus ?? 0;
            const title = bonus > 0
                ? I18n.t('reward_duplicate_bonus', { name: meme.name, bonus })
                : I18n.t('reward_duplicate', { name: meme.name });
            this._settle(meme, title);
        }
    }

    /** Convenience: show the first reward, queue the rest. */
    public showQueue(rewards: IGachaReward[], onDone?: () => void, quick = false): void {
        if (!rewards.length) {
            onDone?.();
            return;
        }
        const [head, ...rest] = rewards;
        this.show(head, () => {
            if (rest.length) this.showQueue(rest, onDone, true);
            else onDone?.();
        }, quick);
    }

    public dismiss = (): void => {
        if (this._rolling && this._rollMeme) {
            // First tap jumps straight to beat 3 (name), skipping the remaining beats.
            this._skipToName(this._rollMeme);
            return;
        }
        if (Date.now() - this._settledAt < SETTLE_DWELL_MS) return;
        const cb = this._onDone;
        this._onDone = null;
        this.unscheduleAllCallbacks();

        // Clear text immediately so the next round never shows stale meme names.
        this._applyHiddenState();
        cb?.();
    };

    private _applyHiddenState(): void {
        if (!this.node?.isValid) return;
        this.unscheduleAllCallbacks();
        this._rolling = false;
        this._beats = [];
        this._rollMeme = null;
        this._resetSecondaryLabels();
        if (this._title) {
            this._title.string = '';
            this._title.node.active = false;
        }
        if (this._rarityLabel) {
            this._rarityLabel.string = '';
            this._rarityLabel.node.active = false;
        }
        if (this._card?.isValid) {
            Tween.stopAllByTarget(this._card);
            this._card.active = false;
        }
        this._setBackdropAlpha(0);
        this.node.active = false;
    }

    // -------------------------------------------------------------- 3-beat reveal
    private _startBeats(meme: IMemeCoinData, fromPity: boolean, speed: number): void {
        this._rolling = true;
        this._rollMeme = meme;
        if (this._title) {
            this._title.string = '?';
            this._title.color = TITLE_ROLLING;
        }

        // Beat 1 — SOUND FIRST. The meme's own sting before any visual reveal,
        // with its caption so muted players still get the joke.
        JuiceFeedbackController.playReward(meme);
        if (this._card?.isValid) {
            JuiceKit.caption(this.node, new Vec3(0, CARD_HOME.y + CARD_H / 2 + 34, 0),
                sfxCaptionFor(meme), new Color(255, 236, 120, 255), 34, true);
        }

        this._queueBeat(BEAT_RARITY * speed, () => this._beatRarity(meme));
        this._queueBeat(BEAT_NAME * speed, () => this._beatName(meme));

        if (fromPity && this.debugLog) {
            console.log('[Reward] pity pull forced a new meme:', meme.id);
        }
    }

    private _queueBeat(delay: number, fn: () => void): void {
        const beat = () => {
            const i = this._beats.indexOf(beat);
            if (i >= 0) this._beats.splice(i, 1);
            if (this.node?.isValid) fn();
        };
        this._beats.push(beat);
        this.scheduleOnce(beat, delay);
    }

    /** Beat 2 — rarity: colour flood, label slam, one rising tick per tier. */
    private _beatRarity(meme: IMemeCoinData, silent = false): void {
        const tint = RARITY_COLOR[meme.rarity] ?? RARITY_COLOR.Common;
        this._paintCard(tint);
        if (this._rarityLabel) {
            this._rarityLabel.string = I18n.t('rarity_' + meme.rarity).toUpperCase();
            JuiceKit.squash(this._rarityLabel.node, new Vec3(1, 1, 1));
        }
        if (silent) return;
        const tier = RARITY_TIER[meme.rarity] ?? 1;
        for (let i = 0; i < tier; i++) {
            this.scheduleOnce(() => UITweens.sfx('tick', 1 + i * 0.25), i * 0.06);
        }
        if (this._card?.isValid) {
            // Queued reveals reach beat 2 mid-drop: land the card fully before the wobble.
            Tween.stopAllByTarget(this._card);
            this._card.setPosition(CARD_HOME);
            this._card.setScale(1, 1, 1);
            tween(this._card)
                .to(0.05, { angle: 3 }).to(0.07, { angle: -2 }).to(0.06, { angle: 0 })
                .start();
        }
    }

    /** Beat 3 — name + art (also the skip target). */
    private _beatName(meme: IMemeCoinData): void {
        this._rolling = false;
        this._rollMeme = null;
        this._settle(meme, undefined, false);
        const preset = meme.rarity === 'Epic' || meme.rarity === 'Mythic' ? 'confetti'
            : meme.rarity === 'Rare' ? 'burst' : 'spark';
        UITweens.burst(this.node, preset, CARD_HOME, meme.rarity === 'Mythic' ? 1.4 : 1);
    }

    /** Tap during beats 1–2: cancel the rest and land on the name, quietly. */
    private _skipToName(meme: IMemeCoinData): void {
        for (const b of this._beats) this.unschedule(b);
        this._beats = [];
        this._beatRarity(meme, true);
        this._beatName(meme);
    }

    /** Hide lore / CTA so Creator’s default “label” text never leaks through. */
    private _resetSecondaryLabels(): void {
        if (this._lore) {
            this._lore.string = '';
            this._lore.node.active = false;
        }
        if (this._cta) {
            this._cta.string = '';
            this._cta.node.active = false;
        }
    }

    /**
     * Reveal the real meme with a squash + clink. `withSting` = also play the meme's
     * unlock sound (duplicates); new memes already played it on beat 1.
     */
    private _settle(meme: IMemeCoinData, titleOverride?: string, withSting = true): void {
        this._settledAt = Date.now();
        const tint = RARITY_COLOR[meme.rarity] ?? RARITY_COLOR.Common;

        if (this._title) {
            this._title.string = titleOverride ?? meme.name;
            this._title.color = TITLE_SETTLED;
        }
        if (this._lore) {
            this._lore.node.active = true;
            const body = (meme.loreDescription || meme.hint || '').trim();
            this._lore.string = body || I18n.t('reward_no_lore');
        }
        if (this._cta) {
            this._cta.node.active = true;
            this._cta.string = I18n.t('reward_tap_continue');
        }

        this._loadArt(meme, tint);
        if (withSting) JuiceFeedbackController.playReward(meme);
        UITweens.sfx('clink');

        // Card snaps 0.92 -> 1.05 -> 1.0 as the meme lands. Stopping the entrance
        // tween here (duplicates settle instantly) used to freeze the card
        // mid-drop above the screen centre, so snap it home first.
        if (this._card?.isValid) {
            Tween.stopAllByTarget(this._card);
            this._card.setPosition(CARD_HOME);
            this._card.angle = 0;
            JuiceKit.squash(this._card, new Vec3(1, 1, 1));
        }
    }

    private _artUrl = '';

    private _loadArt(meme: IMemeCoinData, tint: Color): void {
        this._paintCard(tint);
        const art = this._cardSprite;
        if (!art) return;
        art.spriteFrame = null;
        const url = meme.fullMemeArtUrl || meme.coinTextureUrl;
        this._artUrl = url || '';
        if (!url) return;
        AssetSyncManager.instance?.loadSpriteHot(url, (frame: SpriteFrame | null) => {
            // A queued reward may have replaced this one while the art was in flight.
            if (this._artUrl !== url || !art.isValid) return;
            if (frame) {
                art.spriteFrame = frame;
            } else if (this.debugLog) {
                console.warn('[Reward] art failed, keeping rarity card:', url);
            }
        });
    }

    // -------------------------------------------------------------- scaffolding
    /**
     * Backdrop Graphics, or null once destroyed. During scene teardown children are
     * destroyed before the parent's onDestroy runs, and getComponent on a dead node
     * crashes the engine (_components is null), so always check isValid first.
     */
    private _backdropGraphics(): Graphics | null {
        const bd = this._backdrop;
        return bd?.isValid ? bd.getComponent(Graphics) : null;
    }

    private _setBackdropAlpha(a: number): void {
        UITweens.fadeBackdrop(this._backdropGraphics(), a, 0);
    }

    /** Rarity-tinted card face. Graphics, so it renders even when no art ever loads. */
    private _paintCard(tint: Color): void {
        const g = this._card?.getComponent(Graphics);
        if (!g) return;
        g.clear();
        g.fillColor = new Color(30, 33, 46, 255);
        g.roundRect(-CARD_W / 2, -CARD_H / 2 - 6, CARD_W, CARD_H, 18);
        g.fill();
        g.fillColor = tint;
        g.roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, 18);
        g.fill();
        g.fillColor = new Color(250, 246, 236, 255);
        g.roundRect(-ART_SIZE / 2 - 8, ART_Y - ART_SIZE / 2 - 8, ART_SIZE + 16, ART_SIZE + 16, 12);
        g.fill();
        g.strokeColor = new Color(42, 47, 61, 255);
        g.lineWidth = 3;
        g.roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, 18);
        g.stroke();
    }

    /**
     * Built at runtime, laid out inside the 1280x720 safe box (ScreenFit keeps it
     * fully visible). The backdrop and card used to be Sprites with no spriteFrame,
     * which render nothing: no dim and no card, only floating text.
     */
    private _build(): void {
        const size = view.getVisibleSize();
        const t = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform);
        t.setContentSize(size.width, size.height);
        this.node.setPosition(0, 0, 0);
        this.node.addComponent(BlockInputEvents);
        const rootWidget = this.node.addComponent(Widget);
        rootWidget.isAlignTop = rootWidget.isAlignBottom = rootWidget.isAlignLeft = rootWidget.isAlignRight = true;
        rootWidget.top = rootWidget.bottom = rootWidget.left = rootWidget.right = 0;

        // Dim backdrop, oversized so any aspect ratio is covered; tapping it dismisses.
        this._backdrop = new Node('Backdrop');
        this._backdrop.layer = this.node.layer;
        this.node.addChild(this._backdrop);
        this._backdrop.addComponent(UITransform).setContentSize(8000, 8000);
        this._backdrop.addComponent(Graphics);

        // Card: Graphics face + a square art child (art used to stretch to 300x400).
        this._card = new Node('Card');
        this._card.layer = this.node.layer;
        this.node.addChild(this._card);
        this._card.addComponent(UITransform).setContentSize(CARD_W, CARD_H);
        this._card.addComponent(Graphics);
        this._card.setPosition(CARD_HOME);

        const artNode = new Node('Art');
        artNode.layer = this.node.layer;
        this._card.addChild(artNode);
        artNode.addComponent(UITransform).setContentSize(ART_SIZE, ART_SIZE);
        artNode.setPosition(0, ART_Y, 0);
        this._cardSprite = artNode.addComponent(Sprite);
        this._cardSprite.sizeMode = Sprite.SizeMode.CUSTOM;
        this._cardSprite.type = Sprite.Type.SIMPLE;

        this._rarityLabel = this._makeLabel(this._card, 'Rarity', 18, new Vec3(0, CARD_H / 2 - 22, 0), CARD_W - 32, 28);
        this._rarityLabel.color = new Color(30, 33, 46, 255);
        this._title = this._makeLabel(this._card, 'Title', 26, new Vec3(0, -CARD_H / 2 + 44, 0), CARD_W - 28, 56);
        this._title.enableOutline = true;
        this._title.outlineColor = new Color(30, 33, 46, 255);
        this._title.outlineWidth = 2;

        // Lore and CTA stack under the card (they overlapped when the CTA was
        // pinned to the screen bottom with a Widget).
        const cardBottom = CARD_HOME.y - CARD_H / 2;
        this._lore = this._makeLabel(this.node, 'Lore', 17, new Vec3(0, cardBottom - 16 - 36, 0), 460, 72);
        this._lore.enableWrapText = true;
        this._cta = this._makeLabel(this.node, 'Cta', 16, new Vec3(0, cardBottom - 16 - 72 - 22, 0), 300, 26);
        this._cta.color = new Color(170, 176, 196, 255);

        // Any tap on the popup advances it.
        const btn = this.node.addComponent(Button);
        btn.transition = Button.Transition.NONE;
        this.node.on(Button.EventType.CLICK, this.dismiss, this);
    }

    private _makeLabel(parent: Node, name: string, size: number, pos: Vec3, w: number, h: number): Label {
        const n = new Node(name);
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(pos);
        n.addComponent(UITransform).setContentSize(w, h);
        const label = n.addComponent(Label);
        label.useSystemFont = true;
        label.fontFamily = 'Arial';
        label.fontSize = size;
        label.lineHeight = Math.round(size * 1.3);
        label.horizontalAlign = Label.HorizontalAlign.CENTER;
        label.verticalAlign = Label.VerticalAlign.CENTER;
        label.overflow = Label.Overflow.SHRINK;
        label.enableWrapText = false;
        label.color = new Color(240, 242, 250, 255);
        label.string = '';
        return label;
    }
}
