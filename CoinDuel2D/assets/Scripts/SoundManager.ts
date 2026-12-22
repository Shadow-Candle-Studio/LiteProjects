import { _decorator, AudioClip, AudioSource, Component, director, Game, game, resources, sys } from 'cc';
const { ccclass, property } = _decorator;

const PREF_MUSIC = 'coinduel_music_on';
const PREF_SFX = 'coinduel_sfx_on';

function readPref(key: string, fallback: boolean): boolean {
    try {
        const raw = sys.localStorage.getItem(key);
        return raw == null ? fallback : raw === '1';
    } catch {
        return fallback;
    }
}

function writePref(key: string, on: boolean): void {
    try {
        sys.localStorage.setItem(key, on ? '1' : '0');
    } catch {
        // Private browsing: the toggle still works for this session.
    }
}

@ccclass('SoundManager')
export class SoundManager extends Component {
    public static instance: SoundManager = null;

    @property(AudioClip)
    public collisionWall: AudioClip = null;

    @property(AudioClip)
    public collisionCoin: AudioClip = null;

    @property(AudioClip)
    public shot: AudioClip = null;

    @property(AudioClip)
    public coinfall: AudioClip = null;

    @property(AudioClip)
    public coindrag: AudioClip = null;

    @property(AudioClip)
    public negative: AudioClip = null;

    @property(AudioClip)
    public dragIncrease: AudioClip = null;

    @property(AudioClip)
    public dragDecrease: AudioClip = null;

    @property(AudioClip)
    public dragRelease: AudioClip = null;

    @property(AudioClip)
    public explosion: AudioClip = null;
    @property(AudioClip)
    public secondaryCollision: AudioClip = null;

    @property({ tooltip: 'BGM 淡入淡出时长（秒）' })
    public bgmFadeDuration: number = 0.5;

    @property({ tooltip: 'BGM 目标音量 (0~1)', range: [0, 1, 0.01] })
    public bgmTargetVolume: number = 0.7;

    @property({ tooltip: '同一音效最短重播间隔（毫秒），防止连锁碰撞叠音爆音' })
    public minRepeatMs: number = 40;

    @property({ tooltip: '变调音效同时发声上限' })
    public maxPitchedVoices: number = 8;

    private audioSource: AudioSource = null;
    /** 专门用于拖拽方向循环音效的独立 AudioSource（避免与主音效冲突） */
    private _dirLoopSource: AudioSource = null;
    /** 当前循环播放的方向音效 clip */
    private _dirLoopClip: AudioClip = null;

    private _bgmSource: AudioSource = null;
    private _pitchCtx: any = null;
    private readonly _pitchBuffers = new Map<string, any>();
    private readonly _pitchLoading = new Map<string, Promise<any | null>>();
    private _pitchVoices = 0;
    private readonly _lastPlayAt = new Map<AudioClip, number>();
    private _gameOverClip: AudioClip | null = null;
    private _unlockHandler: (() => void) | null = null;
    private _currentBgmId: number = -1;
    /** 最近一次请求播放的 BGM id，关闭音乐后重新打开时恢复 */
    private _lastBgmId: number = 1;
    /** 音乐开关（持久化到 localStorage，刷新后保留） */
    private _musicEnabled: boolean = true;
    /** 音效开关（持久化到 localStorage，刷新后保留） */
    private _sfxEnabled: boolean = true;
    private _bgmFadeTimer: number = 0;
    private _bgmFadingIn: boolean = false;
    private _bgmFadingOut: boolean = false;
    private _bgmFadeOutCallback: (() => void) | null = null;

    protected onLoad(): void {
        SoundManager.instance = this;
        // 跨场景持久化
        director.addPersistRootNode(this.node);
        this.audioSource = this.getComponent(AudioSource);
        // 动态创建独立的方向循环音源
        const node = this.node;
        let src = node.getComponent(AudioSource);
        if (src && src !== this.audioSource) {
            this._dirLoopSource = src;
        } else {
            this._dirLoopSource = node.addComponent(AudioSource);
        }
        // BGM 专用音源
        this._bgmSource = node.addComponent(AudioSource);

        this._musicEnabled = readPref(PREF_MUSIC, true);
        this._sfxEnabled = readPref(PREF_SFX, true);
        this._bindAudioUnlock();
        game.on(Game.EVENT_HIDE, this._onHide, this);
        game.on(Game.EVENT_SHOW, this._onShow, this);
    }

    protected onDestroy(): void {
        game.off(Game.EVENT_HIDE, this._onHide, this);
        game.off(Game.EVENT_SHOW, this._onShow, this);
        this._unbindAudioUnlock();
        if (SoundManager.instance === this) SoundManager.instance = null;
    }

    protected update(dt: number): void {
        this._updateBGMFade(dt);
    }

    // ── gating ──

    /** Mute + per-clip repeat guard. Rapid chain hits / wall bounces otherwise stack into clipping. */
    private _gate(clip: AudioClip): boolean {
        if (!this._sfxEnabled) return false;
        const now = Date.now();
        const last = this._lastPlayAt.get(clip) ?? 0;
        if (now - last < this.minRepeatMs) return false;
        this._lastPlayAt.set(clip, now);
        return true;
    }

    private _oneShot(clip: AudioClip | null): void {
        if (!clip || !this.audioSource || !this._gate(clip)) return;
        this.audioSource.playOneShot(clip);
    }

    /** 硬币与硬币碰撞 */
    public playCollisionWall() {
        this._oneShot(this.collisionWall);
    }

    /**
     * 硬幣互撞。pitchMultiplier 依連鎖升高：
     * 1.0 → 1.08 → 1.16 → 1.24…
     */
    public playCollisionCoin(pitchMultiplier = 1): void {
        this._playPitched(this.collisionCoin, pitchMultiplier);
    }

    public playSecondaryCollision(pitchMultiplier = 1): void {
        this._playPitched(this.secondaryCollision, pitchMultiplier, 0.35);
    }

    /** 硬币发射 */
    public playShot(pitchMultiplier = 1): void {
        this._playPitched(this.shot, pitchMultiplier);
    }

    /** 爆炸音效 */
    public playExplosion() {
        this._oneShot(this.explosion);
    }

    public playCoinFall() {
        this._oneShot(this.coinfall);
    }

    /** 播放任意 AudioClip。第二個參數只在發射音要升調時使用。 */
    public playClip(clip: AudioClip, pitchMultiplier = 1): void {
        this._playPitched(clip, pitchMultiplier);
    }

    /** 原調走原來的一次性播放。升調時用 Web Audio 改 playbackRate。 */
    private _playPitched(clip: AudioClip | null, pitchMultiplier: number, volumeScale = 1): void {
        if (!clip || !this.audioSource || !this._gate(clip)) return;
        const pitch = Math.min(2.4, Math.max(0.5, pitchMultiplier));
        const vol = Math.min(1, Math.max(0, volumeScale));
        if (Math.abs(pitch - 1) <= 0.001) {
            this.audioSource.playOneShot(clip, vol);
            return;
        }
        const cached = this._cachedPitchBuffer(clip);
        if (cached) {
            this._startPitched(cached, pitch, vol);
            return;
        }
        if (!this._pitchContext()) {
            this.audioSource.playOneShot(clip, vol);
            return;
        }
        this._decodeForPitch(clip).then((decoded) => {
            if (!this.isValid) return;
            if (decoded) this._startPitched(decoded, pitch, vol);
            else this.audioSource?.playOneShot(clip, vol);
        });
    }

    /** One fetch+decode per clip even when many pitched plays race on first use. */
    private _decodeForPitch(clip: AudioClip): Promise<any | null> {
        const url = clip.nativeUrl;
        const ctx = this._pitchContext();
        if (!url || !ctx) return Promise.resolve(null);
        const cached = this._pitchBuffers.get(url);
        if (cached) return Promise.resolve(cached);
        const inflight = this._pitchLoading.get(url);
        if (inflight) return inflight;
        const job = fetch(url)
            .then((res) => res.arrayBuffer())
            .then((data) => ctx.decodeAudioData(data))
            .then((decoded: any) => {
                this._pitchBuffers.set(url, decoded);
                return decoded;
            })
            .catch(() => null)
            .then((result: any) => {
                this._pitchLoading.delete(url);
                return result;
            });
        this._pitchLoading.set(url, job);
        return job;
    }

    private _pitchContext(): any | null {
        const host: any = typeof window !== 'undefined' ? window : null;
        const Ctor = host?.AudioContext || host?.webkitAudioContext;
        if (!Ctor) return null;
        if (!this._pitchCtx) this._pitchCtx = new Ctor();
        if (this._pitchCtx.state === 'suspended' && !game.isPaused()) {
            // Old webkitAudioContext returns undefined; rejection means "needs a gesture" (unlock retries).
            Promise.resolve(this._pitchCtx.resume()).catch(() => null);
        }
        return this._pitchCtx;
    }

    private _cachedPitchBuffer(clip: AudioClip): any | null {
        const url = clip.nativeUrl;
        if (url && this._pitchBuffers.has(url)) return this._pitchBuffers.get(url);
        const embedded = (clip as any)?._nativeAsset?.player?._buffer;
        if (embedded && url) this._pitchBuffers.set(url, embedded);
        return embedded ?? null;
    }

    private _startPitched(buffer: any, pitch: number, volumeScale = 1): void {
        const ctx = this._pitchContext();
        if (!ctx || !this._sfxEnabled) return;
        if (this._pitchVoices >= this.maxPitchedVoices) return;
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = pitch;
        const gain = ctx.createGain();
        gain.gain.value = (this.audioSource?.volume ?? 1) * volumeScale;
        source.connect(gain);
        gain.connect(ctx.destination);
        this._pitchVoices++;
        source.onended = () => {
            this._pitchVoices = Math.max(0, this._pitchVoices - 1);
            source.disconnect();
            gain.disconnect();
        };
        source.start();
    }

    // ── web-mobile audio unlock ──

    /**
     * iOS Safari / Android Chrome only let an AudioContext start inside a real user
     * gesture. Pitched SFX use our own context, so resume it (and play one silent
     * sample) on the first tap, then pre-decode the hot clips so the first combo
     * hit is not delayed by a fetch.
     */
    private _bindAudioUnlock(): void {
        if (typeof window === 'undefined' || this._unlockHandler) return;
        const handler = () => {
            const ctx = this._pitchContext();
            if (!ctx) {
                this._unbindAudioUnlock();
                return;
            }
            try {
                const src = ctx.createBufferSource();
                src.buffer = ctx.createBuffer(1, 1, 22050);
                src.connect(ctx.destination);
                src.start(0);
            } catch {
                // Some browsers reject a 1-sample buffer; resume() alone is enough there.
            }
            Promise.resolve(ctx.resume?.()).catch(() => null).then(() => {
                if (ctx.state !== 'running') return;
                this._unbindAudioUnlock();
                for (const clip of [this.collisionCoin, this.secondaryCollision, this.shot]) {
                    if (clip) void this._decodeForPitch(clip);
                }
            });
        };
        this._unlockHandler = handler;
        for (const type of ['touchend', 'pointerup', 'mousedown', 'keydown']) {
            window.addEventListener(type, handler, true);
        }
    }

    private _unbindAudioUnlock(): void {
        const handler = this._unlockHandler;
        if (!handler || typeof window === 'undefined') return;
        for (const type of ['touchend', 'pointerup', 'mousedown', 'keydown']) {
            window.removeEventListener(type, handler, true);
        }
        this._unlockHandler = null;
    }

    private _onHide(): void {
        if (this._pitchCtx?.state === 'running') Promise.resolve(this._pitchCtx.suspend()).catch(() => null);
    }

    private _onShow(): void {
        if (this._pitchCtx?.state === 'suspended') Promise.resolve(this._pitchCtx.resume()).catch(() => null);
    }

    /** 游戏结束音效 */
    public playGameOver(): void {
        if (this._gameOverClip) {
            this._oneShot(this._gameOverClip);
            return;
        }
        resources.load('sounds/gameover', AudioClip, (err: any, clip: AudioClip) => {
            if (err || !clip || !this.isValid) return;
            this._gameOverClip = clip;
            this._oneShot(clip);
        });
    }

    /** 播放一次拖拽音效（若已在播放则跳过） */
    public startCoinDrag(): void {
        if (!this._sfxEnabled || !this.coindrag || !this.audioSource) return;
        if (this.audioSource.playing) return;
        this.audioSource.clip = this.coindrag;
        this.audioSource.play();
    }

    /** 播放一次拒绝音效（one-shot，可与拖拽音效叠加） */
    public startNegative(): void {
        this._oneShot(this.negative);
    }

    /** 开始循环播放拖拽增加音效（若已在循环则跳过，不刷屏） */
    public startDragIncreaseLoop(): void {
        this._startDirLoop(this.dragIncrease);
    }

    /** 开始循环播放拖拽减少音效（若已在循环则跳过，不刷屏） */
    public startDragDecreaseLoop(): void {
        this._startDirLoop(this.dragDecrease);
    }

    private _startDirLoop(clip: AudioClip | null): void {
        if (!this._sfxEnabled || !clip || !this._dirLoopSource) return;
        if (this._dirLoopClip === clip && this._dirLoopSource.playing) return;
        this._dirLoopSource.stop();
        this._dirLoopSource.clip = clip;
        this._dirLoopSource.loop = true;
        this._dirLoopSource.play();
        this._dirLoopClip = clip;
    }

    /** 停止拖拽方向循环音效 */
    public stopDragDirectionLoop(): void {
        if (this._dirLoopSource && this._dirLoopClip) {
            this._dirLoopSource.stop();
            this._dirLoopSource.clip = null;
            this._dirLoopClip = null;
        }
    }

    /** 松开音效 */
    public playDragRelease(): void {
        this._oneShot(this.dragRelease);
    }

    /** 音效开关是否开启 */
    public get sfxEnabled(): boolean {
        return this._sfxEnabled;
    }

    /** 设置音效开关并持久化；关闭时立即停掉正在响的拖拽音 */
    public setSfxEnabled(enabled: boolean): boolean {
        this._sfxEnabled = enabled;
        writePref(PREF_SFX, enabled);
        if (!enabled) {
            this.stopDragDirectionLoop();
            if (this.audioSource?.playing) this.audioSource.stop();
        }
        return this._sfxEnabled;
    }

    public toggleSfx(): boolean {
        return this.setSfxEnabled(!this._sfxEnabled);
    }

    /** 音乐开关是否开启 */
    public get musicEnabled(): boolean {
        return this._musicEnabled;
    }

    /** 设置音乐开关并持久化；开启时恢复最近一首 BGM */
    public setMusicEnabled(enabled: boolean): boolean {
        this._musicEnabled = enabled;
        writePref(PREF_MUSIC, enabled);
        if (enabled) {
            this.playBGM(this._lastBgmId);
        } else {
            this.stopBGM();
        }
        return this._musicEnabled;
    }

    /** 切换音乐开关，返回切换后的状态 */
    public toggleMusic(): boolean {
        return this.setMusicEnabled(!this._musicEnabled);
    }

    public playBGM(id: number): void {
        this._lastBgmId = id;
        // 用户关闭了音乐：只记录 id，不实际播放
        if (!this._musicEnabled) return;

        // 同一首 BGM 正在播放且未在淡出，跳过
        if (id === this._currentBgmId && this._bgmSource && this._bgmSource.playing && !this._bgmFadingOut) {
            return;
        }
        // 取消正在进行的淡入淡出
        this._bgmFadingIn = false;
        this._bgmFadingOut = false;
        this._bgmFadeOutCallback = null;

        const doLoad = () => { this._loadAndPlayBGM(id); };

        // 当前有 BGM 在播，先淡出再切换
        if (this._bgmSource && this._bgmSource.playing) {
            this._startFadeOut(doLoad);
        } else {
            doLoad();
        }
    }

    public stopBGM(): void {
        if (!this._bgmSource || !this._bgmSource.playing) return;
        this._startFadeOut(() => {
            if (this._bgmSource) {
                this._bgmSource.stop();
                this._bgmSource.clip = null;
            }
            this._currentBgmId = -1;
        });
    }

    private _loadAndPlayBGM(id: number): void {
        resources.load(`bgm/${id}`, AudioClip, (err: any, clip: AudioClip) => {
            if (err || !clip) {
                console.warn(`[SoundManager] 加载 BGM 失败: bgm/${id}`, err);
                return;
            }
            if (!this._bgmSource) return;
            // 加载期间用户可能已关闭音乐，或已请求了另一首
            if (!this._musicEnabled || id !== this._lastBgmId) return;
            this._bgmSource.stop();
            this._bgmSource.clip = clip;
            this._bgmSource.loop = true;
            this._bgmSource.volume = 0;
            this._bgmSource.play();
            this._currentBgmId = id;
            this._startFadeIn();
        });
    }

    private _startFadeIn(): void {
        this._bgmFadingIn = true;
        this._bgmFadingOut = false;
        this._bgmFadeTimer = 0;
    }

    private _startFadeOut(callback: (() => void) | null = null): void {
        this._bgmFadingIn = false;
        this._bgmFadingOut = true;
        this._bgmFadeTimer = 0;
        this._bgmFadeOutCallback = callback;
    }

    private _updateBGMFade(dt: number): void {
        if (!this._bgmSource) return;
        if (this._bgmFadingIn) {
            this._bgmFadeTimer += dt;
            const t = Math.min(this._bgmFadeTimer / this.bgmFadeDuration, 1);
            this._bgmSource.volume = t * this.bgmTargetVolume;
            if (t >= 1) this._bgmFadingIn = false;
        } else if (this._bgmFadingOut) {
            this._bgmFadeTimer += dt;
            const t = Math.min(this._bgmFadeTimer / this.bgmFadeDuration, 1);
            this._bgmSource.volume = (1 - t) * this.bgmTargetVolume;
            if (t >= 1) {
                this._bgmFadingOut = false;
                const cb = this._bgmFadeOutCallback;
                this._bgmFadeOutCallback = null;
                if (cb) cb();
            }
        }
    }
}
