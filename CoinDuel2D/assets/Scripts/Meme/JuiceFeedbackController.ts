/**
 * Central "juice" dispatcher for meme coins.
 *
 * GameLogic already owns physics, the combo counter and camera shake. This
 * controller does not duplicate any of that: it listens on additive GameLogic
 * hooks and layers per-meme audio/VFX on top.
 *
 * Why not wrap GameLogic.onGameWin?
 *   GameScene assigns that callback in onGameStart, which runs AFTER component
 *   onLoad. A wrapper installed in onLoad would be silently overwritten. So the
 *   hooks used here are separate fields that nothing else writes, and GameScene
 *   calls `notifyWin` from its own handler instead.
 *
 * Everything is fail-safe: with no memo coin resolved, or if a remote clip
 * fails to load, each call falls through to the existing SoundManager clip. The
 * game therefore sounds exactly as it did before if the codex never loads.
 */
import { _decorator, AudioClip, Color, Component, Node, Vec2, Vec3, math } from 'cc';
import { I18n } from '../I18n';
import { MemeCoinTag } from './MemeCoinTag';
import { SoundManager } from '../SoundManager';
import { GameLogic } from '../GameLogic';
import { UITweens } from '../UI/UITweens';
import { AssetSyncManager } from './AssetSyncManager';
import { IMemeCoinData, IMemeSfx, MemeRarity, MemeVfxPreset, sfxCaptionFor } from './MemeCoinData';
import { JuiceKit } from '../UI/JuiceKit';
import { MemeCollectionManager } from './MemeCollectionManager';
import { isPerfectScore, IPerfectScoreContext } from './MemeJuiceRules';
const { ccclass, property } = _decorator;

/**
 * Perfect-score rule — see MemeJuiceRules.ts for the definition and rationale.
 * Re-exported so callers only need this module.
 */
export { isPerfectScore, perfectGrade, TOP_COMBO_TIER } from './MemeJuiceRules';
export type { IPerfectScoreContext } from './MemeJuiceRules';

/** Perfect arpeggio (pitch multipliers) per rarity: higher tier, longer climb. */
export function perfectJingle(rarity: MemeRarity): number[] {
    switch (rarity) {
        case 'Mythic': return [1.0, 1.26, 1.5, 2.0, 2.52, 3.0];
        case 'Epic': return [1.0, 1.26, 1.5, 1.89, 2.0];
        case 'Rare': return [1.0, 1.26, 1.5, 2.0];
        default: return [1.0, 1.26, 1.5];
    }
}

/** Resolved audio handles for one meme, cached by id. */
interface IMemeSfxPack {
    onLaunch: AudioClip | null;
    onHit: AudioClip | null;
    onAbility: AudioClip | null;
    onPerfect: AudioClip | null;
    onUnlock: AudioClip | null;
    /** Slots still in flight, so a hot loop cannot queue duplicates. */
    pending: Set<keyof IMemeSfx>;
}

@ccclass('JuiceFeedbackController')
export class JuiceFeedbackController extends Component {
    /** Set by the first instance that loads; other systems call through this. */
    public static instance: JuiceFeedbackController | null = null;

    @property({ type: GameLogic, tooltip: '留空會自動從場景尋找' })
    public gameLogic: GameLogic | null = null;

    @property({ tooltip: '完美通關時的音高倍率（1 = 原音）' })
    public perfectVolumeScale: number = 1.25;

    @property({ tooltip: '開啟除錯記錄' })
    public debugLog: boolean = false;

    private _meme: IMemeCoinData | null = null;
    private _packs = new Map<string, IMemeSfxPack>();
    private _bound = false;
    private _lastSfxAt = new Map<keyof IMemeSfx, number>();
    private static readonly SFX_GAP_MS = 150;
    private static readonly JUICE_GAP_MS = 200;

    // ------------------------------------------------------------------ life
    onLoad(): void {
        JuiceFeedbackController.instance = this;
    }

    start(): void {
        // start() runs after every component's onLoad in the scene, which is
        // late enough for GameLogic to exist.
        this._bind();
    }

    onDestroy(): void {
        this._unbind();
        if (JuiceFeedbackController.instance === this) {
            JuiceFeedbackController.instance = null;
        }
    }

    private _bind(): void {
        if (this._bound) return;
        const gl = this.gameLogic ?? this._findGameLogic();
        if (!gl) {
            if (this.debugLog) console.warn('[Juice] no GameLogic found');
            return;
        }
        this.gameLogic = gl;
        this._bound = true;

        // IMPORTANT — division of labour.
        // GameLogic._doLaunch already plays `CoinController.shotSfxClip` (falling
        // back to SoundManager.playShot), and _playChainHitSfx already plays
        // `hittedSfxClip`. Those come from the existing skin pipeline (memes.json
        // → shotSfx / hittedSfx), so this controller deliberately does NOT hook
        // launch or hit: doing so would play the meme twice at once.
        //
        // What the codex adds that nothing else covers is the ABILITY sting. The
        // ability fires on the shot's first collision, so that is the hook.
        gl.onShotFirstHit = (coin, pos) => {
            // A meme coin on the table answers in ITS voice; plain coins in yours.
            const tagged = coin?.getComponent(MemeCoinTag)?.memeId;
            const meme = tagged ? MemeCollectionManager.getMeme(tagged) : null;
            if (meme) this.playMemeVoice(meme, pos);
            else this.playAbility(pos);
        };
        if (this.debugLog) console.log('[Juice] bound to GameLogic (ability + perfect only)');
    }

    private _unbind(): void {
        const gl = this.gameLogic;
        if (gl && gl.isValid) {
            gl.onShotFirstHit = null;
        }
        this._bound = false;
        this._packs.clear();
    }

    private _findGameLogic(): GameLogic | null {
        for (let n: Node | null = this.node; n; n = n.parent) {
            const gl = n.getComponent(GameLogic);
            if (gl) return gl;
        }
        return this.node.scene?.getComponentInChildren(GameLogic) ?? null;
    }

    // ------------------------------------------------------------------- api
    /** Choose which meme's SFX plays this round. */
    public setActiveMeme(meme: IMemeCoinData | null): void {
        this._meme = meme;
        if (!meme) return;
        this._ensurePack(meme);
        if (this.debugLog) console.log('[Juice] active meme:', meme.id);
    }

    public setActiveMemeById(memeId: string): void {
        this.setActiveMeme(MemeCollectionManager.getMeme(memeId));
    }

    /** Shot left the launcher. */
    public playLaunch(): void {
        this._play('onLaunch', () => SoundManager.instance?.playShot());
    }

    /** First collision of the shot. */
    public playHit(pos?: Vec3): void {
        this._play('onHit', () => SoundManager.instance?.playCollisionCoin(1));
    }

    /** The meme's ability fired; adds its VFX preset and shake. */
    public playAbility(pos?: Vec3): void {
        this._play('onAbility', () => SoundManager.instance?.playExplosion());
        this._spawnVfx(this._meme?.vfx?.onAbility ?? null, pos);
        this._shake(this._meme?.vfx?.shake ?? 0.2, pos);
        // Mute-safe: the sound's joke as on-screen text, sound on or off.
        const parent = this.gameLogic?.coinGroup ?? null;
        const at = pos ?? this.gameLogic?.activeShotCoin?.position ?? Vec3.ZERO;
        JuiceKit.caption(parent, new Vec3(at.x, at.y + 34, 0), sfxCaptionFor(this._meme));
    }

    /**
     * A table meme coin was hit: its own sting, caption and VFX. First contact with
     * a meme the player does not own also flags it as "spotted" for the Dictionary
     * and says so on screen — a live tease of something still to collect.
     */
    public playMemeVoice(meme: IMemeCoinData, pos?: Vec3): void {
        const pack = this._ensurePack(meme);
        const now = Date.now();
        if (now - (this._lastSfxAt.get('onAbility') ?? 0) >= JuiceFeedbackController.JUICE_GAP_MS) {
            this._lastSfxAt.set('onAbility', now);
            if (pack.onAbility) SoundManager.instance?.playClip(pack.onAbility, meme.sfxPitch ?? 1);
            else SoundManager.instance?.playCollisionCoin(meme.sfxPitch ?? 1);
        }
        this._spawnVfx(meme.vfx?.onAbility ?? null, pos);
        this._shake(meme.vfx?.shake ?? 0.2, pos);
        const parent = this.gameLogic?.coinGroup ?? null;
        const at = pos ?? Vec3.ZERO;
        const fresh = !MemeCollectionManager.isUnlocked(meme.id) && MemeCollectionManager.markSpotted(meme.id);
        JuiceKit.caption(parent, new Vec3(at.x, at.y + 34, 0), sfxCaptionFor(meme), undefined, 30, true);
        if (fresh) {
            JuiceKit.caption(parent, new Vec3(at.x, at.y + 78, 0), I18n.t('meme_spotted'),
                new Color(200, 160, 255, 255), 22, true);
        }
    }

    /**
     * Explicit Perfect payoff. `notifyWin` calls this automatically.
     *
     * Layered audio: a 4-note rising coin arpeggio (70ms apart) lands on the meme's
     * own Perfect sting. Nothing here blocks input or touches physics speed — the
     * win panel's buttons work immediately. The confetti is drawn by UIWin on the
     * UI layer (see perfectVfxPreset), where the modal dim cannot hide it.
     */
    public playPerfect(): void {
        // Each meme has its own Perfect jingle: rarity sets how far the arpeggio
        // climbs, the meme's voice pitch sets the key. A Mythic Perfect is a
        // different, bigger sound than a Common one — a reason to chase both.
        const notes = perfectJingle(this._meme?.rarity ?? 'Common');
        const key = Math.sqrt(Math.max(0.6, Math.min(1.6, this._meme?.sfxPitch ?? 1)));
        notes.forEach((pitch, i) => {
            this.scheduleOnce(() => SoundManager.instance?.playCollisionCoin(pitch * key), i * 0.07);
        });
        const end = notes.length * 0.07;
        this.scheduleOnce(() => {
            this._play('onPerfect', () => SoundManager.instance?.playExplosion(), this.perfectVolumeScale);
        }, end);
        // Mythic: a second, higher sting on top.
        if (this._meme?.rarity === 'Mythic') {
            this.scheduleOnce(() => {
                this._lastSfxAt.delete('onPerfect');
                this._play('onPerfect', () => SoundManager.instance?.playCollisionCoin(2.5), this.perfectVolumeScale * 1.5);
            }, end + 0.18);
        }
        this._shake(0.5, null);
        this._perfectZoom();
    }

    /**
     * The ONLY camera zoom in the game: a 7% punch-in on Perfect. GameLogic's
     * camera update eases orthoHeight back to default by itself, so this is a
     * single write with no tween to clean up. Rarity is what makes it land.
     */
    private _perfectZoom(): void {
        const cam = this.gameLogic?.mainCamera;
        if (!cam?.isValid) return;
        cam.orthoHeight *= 0.93;
    }

    /** VFX preset for the Perfect banner (meme override, else confetti). */
    public get perfectVfxPreset(): string {
        const preset = this._meme?.vfx?.onPerfect;
        return preset && preset !== 'none' ? preset : 'confetti';
    }

    /** Unlock sting for a freshly obtained meme (gacha reveal, codex). */
    public playUnlock(meme: IMemeCoinData | null): void {
        const pack = meme ? this._ensurePack(meme) : null;
        const pitch = meme?.sfxPitch ?? 1;
        if (pack?.onUnlock) {
            SoundManager.instance?.playClip(pack.onUnlock, pitch);
            return;
        }
        // Not loaded yet (first open of the reveal / codex): load it and play it
        // the moment it lands, in the meme's own voice — never a generic clip.
        const ref = meme?.sfx?.onUnlock;
        const sync = AssetSyncManager.instance;
        if (ref && sync) {
            sync.loadAudioHot(ref, (clip) => {
                if (clip) SoundManager.instance?.playClip(clip, pitch);
                else SoundManager.instance?.playCollisionCoin(pitch);
            });
            return;
        }
        SoundManager.instance?.playCollisionCoin(pitch);
    }

    /**
     * Call from the game's win handler. Evaluates the Perfect rule and fires
     * the reward burst. Returns whether the run was perfect so the caller can
     * show a "PERFECT" banner.
     */
    public notifyWin(duration: number): boolean {
        const gl = this.gameLogic;
        if (!gl) return false;
        const ctx: IPerfectScoreContext = {
            finalShotHits: gl.coinHitCount,
            combo: gl.comboCount,
            score: gl.score,
            duration,
        };
        const perfect = isPerfectScore(ctx);
        if (this.debugLog) console.log('[Juice] run won', ctx, 'perfect=', perfect);
        if (perfect) this.playPerfect();
        return perfect;
    }

    /** Static convenience so GameScene needs no component reference. */
    public static notifyWin(duration: number): boolean {
        return JuiceFeedbackController.instance?.notifyWin(duration) ?? false;
    }

    public static playReward(meme: IMemeCoinData | null): void {
        JuiceFeedbackController.instance?.playUnlock(meme);
    }

    public clear(): void {
        this._meme = null;
    }

    // ------------------------------------------------------------------ core
    private _play(slot: keyof IMemeSfx, fallback: () => void, pitch = 1): void {
        const gap = slot === 'onAbility' || slot === 'onPerfect'
            ? JuiceFeedbackController.JUICE_GAP_MS
            : JuiceFeedbackController.SFX_GAP_MS;
        const now = Date.now();
        if (now - (this._lastSfxAt.get(slot) ?? 0) < gap) return;
        this._lastSfxAt.set(slot, now);

        const pack = this._meme ? this._ensurePack(this._meme) : null;
        const clip = pack ? (pack[slot] as AudioClip | null) : null;
        if (clip) SoundManager.instance?.playClip(clip, pitch * (this._meme?.sfxPitch ?? 1));
        else fallback();
    }

    // ------------------------------------------------------------- sfx cache
    private _ensurePack(meme: IMemeCoinData): IMemeSfxPack {
        const cached = this._packs.get(meme.id);
        if (cached) return cached;

        const pack: IMemeSfxPack = {
            onLaunch: null, onHit: null, onAbility: null, onPerfect: null, onUnlock: null,
            pending: new Set(),
        };
        this._packs.set(meme.id, pack);

        const sync = AssetSyncManager.instance;
        if (!sync) {
            // No asset layer: every slot falls back to the global clips.
            if (this.debugLog) console.warn('[Juice] AssetSyncManager missing; using fallbacks');
            return pack;
        }

        const slots: (keyof IMemeSfx)[] = ['onLaunch', 'onHit', 'onAbility', 'onPerfect', 'onUnlock'];
        for (const slot of slots) {
            const ref = meme.sfx?.[slot];
            if (!ref) continue;
            pack.pending.add(slot);
            sync.loadAudioHot(ref, (clip) => {
                pack.pending.delete(slot);
                if (clip) {
                    pack[slot] = clip;
                    if (this.debugLog) console.log('[Juice] loaded', meme.id, slot);
                } else if (this.debugLog) {
                    // Graceful degradation: this slot keeps its global fallback.
                    console.warn('[Juice] load failed', meme.id, slot, ref);
                }
            });
        }
        return pack;
    }

    private _firstLoadedSlot(slot: keyof IMemeSfx): AudioClip | null {
        for (const pack of this._packs.values()) {
            const clip = pack[slot] as AudioClip | null;
            if (clip) return clip;
        }
        return null;
    }

    // ------------------------------------------------------------------- vfx
    /**
     * Presets are drawn with Graphics (UITweens.burst) so they are visible before
     * any particle prefabs exist. `pos` is coinGroup-local (hit midpoint), not world.
     */
    private _spawnVfx(preset: MemeVfxPreset | null, pos?: Vec3 | null): void {
        if (!preset || preset === 'none') return;
        const parent = this.gameLogic?.coinGroup ?? this.node;
        if (!parent?.isValid) return;
        const at = pos ?? this.gameLogic?.activeShotCoin?.position ?? Vec3.ZERO;
        UITweens.burst(parent, preset, at);
    }

    private _shake(intensity: number, pos?: Vec3 | null): void {
        if (intensity <= 0) return;
        const gl = this.gameLogic;
        const dir = new Vec2(1, 0);
        const shot = gl?.activeShotCoin;
        if (shot && pos) {
            dir.set(pos.x - shot.position.x, pos.y - shot.position.y);
            if (dir.length() > 0.001) dir.normalize();
            else dir.set(1, 0);
        }
        gl?.hitEffectManager?.shakeCamera(math.clamp(intensity, 0, 1.5), dir);
    }
}
