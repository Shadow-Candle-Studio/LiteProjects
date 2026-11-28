/**
 * Shared arcade-style UI motion + UI sound helpers.
 *
 * One import for every "juice" behaviour so buttons, popups and the codex all
 * move the same way instead of each inventing its own tween.
 *
 * Rules baked in here:
 *   - Every helper calls `Tween.stopAllByTarget` on its node first, so a
 *     re-trigger never stacks tweens (double-tap, quick close/re-open).
 *   - Every `.call(...)` guards `node.isValid`, so a tween that outlives a
 *     scene switch or a destroyed node cannot throw.
 *   - Timings follow the house style: entrances 0.25s backOut, exits 0.15s
 *     quadIn, taps squash 0.9 → 1.05 → 1.0.
 */
import {
    AudioClip, Button, Color, Director, director, Graphics, Label, Node, resources, tween, Tween,
    UITransform, UIOpacity, Vec3, view,
} from 'cc';
import { SoundManager } from '../SoundManager';
import { JuiceKit, TapFeedback } from './JuiceKit';

/** UI sound kinds. Each maps to a bundled clip + a pitch bend. */
export type UiSfxKind = 'tick' | 'clink' | 'thud';

const SFX_DEF: Record<UiSfxKind, { clip: string; pitch: number }> = {
    /** Short bright tick — tab snaps, filter changes. */
    tick: { clip: 'sounds/collision_coin', pitch: 1.9 },
    /** Coin clink — screen wipe, big reveals. */
    clink: { clip: 'sounds/collision_coin', pitch: 1.25 },
    /** Dull low thud — locked slot rejection. */
    thud: { clip: 'sounds/shot', pitch: 0.55 },
};

export class UITweens {
    private static _sfxCache = new Map<string, AudioClip | null>();

    /**
     * Play a UI one-shot. Loads once, then cached. Safe when nothing loads.
     * `pitchMul` scales the kind's base pitch (ascending star / streak ticks).
     */
    public static sfx(kind: UiSfxKind, pitchMul = 1): void {
        const def = SFX_DEF[kind];
        const play = (clip: AudioClip | null) => {
            if (!clip) return;
            const sm = SoundManager.instance;
            if (sm?.isValid) sm.playClip(clip, def.pitch * pitchMul);
        };
        if (this._sfxCache.has(def.clip)) {
            play(this._sfxCache.get(def.clip)!);
            return;
        }
        resources.load(def.clip, AudioClip, (err: any, clip: AudioClip) => {
            const resolved = err ? null : clip;
            this._sfxCache.set(def.clip, resolved);
            play(resolved);
        });
    }

    /**
     * Drawer/panel snap: short backOut pop + tick SFX (never block input on it).
     * For dialog panels that appear with `node.active = true`.
     */
    public static panelIn(node: Node, dur = 0.22): void {
        if (!node?.isValid) return;
        Tween.stopAllByTarget(node);
        node.setScale(0.82, 0.82, 1);
        tween(node)
            .to(dur, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
            .start();
        this.sfx('tick');
    }

    /** Entrance: pop in with a spring overshoot. */
    public static popIn(node: Node, dur = 0.25, onDone?: () => void): void {
        if (!node?.isValid) { onDone?.(); return; }
        Tween.stopAllByTarget(node);
        node.setScale(0.6, 0.6, 1);
        tween(node)
            .to(dur, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
            .call(() => { if (node.isValid) onDone?.(); })
            .start();
    }

    /** Exit: shrink out fast, then run the callback (usually deactivate). */
    public static popOut(node: Node, onDone: () => void, dur = 0.15): void {
        if (!node?.isValid) { onDone(); return; }
        Tween.stopAllByTarget(node);
        tween(node)
            .to(dur, { scale: new Vec3(0.7, 0.7, 1) }, { easing: 'quadIn' })
            .call(() => { if (node.isValid) onDone(); })
            .start();
    }

    private static _squashBase = new WeakMap<Node, Vec3>();

    /**
     * Tap feel for non-Button nodes: squash and stretch back to the node's own scale.
     * Skipped when a Button with SCALE transition owns the node: both writing scale
     * in the same frames made presses jitter, and Button re-captures its "original"
     * scale from whatever the tween left behind.
     */
    public static squashStretch(node: Node): void {
        if (!node?.isValid) return;
        const btn = node.getComponent(Button);
        if (btn && btn.transition === Button.Transition.SCALE) return;
        // TapFeedback already squashes this node on release; a second tween would fight it.
        if (node.getComponent(TapFeedback)) return;
        const base = this._squashBase.get(node) ?? node.scale.clone();
        this._squashBase.set(node, base);
        // 0.92 -> 1.05 -> 1.0 in 160ms (JuiceKit.TAP_SQUASH), same curve as every button.
        JuiceKit.squash(node, base);
    }

    /**
     * Press feel for every Button under `root`: sink to 0.92 while held, then
     * 0.92 -> 1.05 -> 1.0 on release (TapFeedback). Replaces Button's SCALE
     * transition, which only shrinks and has no overshoot. Idempotent.
     */
    public static tuneButtons(root: Node | null): void {
        if (!root?.isValid) return;
        JuiceKit.installTapFeedback(root);
    }

    /**
     * Fade a full-screen Graphics backdrop. Graphics bakes vertex colours at draw
     * time and ignores UIOpacity, so the fade redraws with the tweened alpha.
     * Oversized so it covers any aspect ratio without a resize hook.
     */
    public static fadeBackdrop(g: Graphics | null, to: number, dur = 0.15, rgb = new Color(8, 10, 16, 255)): void {
        if (!g?.isValid) return;
        const state = (g as unknown as { __dimState?: { a: number } }).__dimState
            ?? ((g as unknown as { __dimState?: { a: number } }).__dimState = { a: 0 });
        const draw = () => {
            if (!g.isValid) return;
            g.clear();
            if (state.a <= 0.5) return;
            g.fillColor = new Color(rgb.r, rgb.g, rgb.b, Math.round(state.a));
            g.rect(-4000, -4000, 8000, 8000);
            g.fill();
        };
        Tween.stopAllByTarget(state);
        if (dur <= 0) {
            state.a = to;
            draw();
            return;
        }
        tween(state).to(dur, { a: to }, { onUpdate: draw }).call(draw).start();
    }

    /** Full-screen dim behind a modal (fades in over 0.15s). */
    public static showDim(host: Node, alpha = 150): void {
        if (!host?.isValid) return;
        let dim = host.getChildByName('ModalDim');
        if (!dim) {
            dim = new Node('ModalDim');
            dim.layer = host.layer;
            host.addChild(dim);
            dim.addComponent(UITransform).setContentSize(8000, 8000);
            dim.addComponent(Graphics);
        }
        dim.setSiblingIndex(0);
        dim.active = true;
        const g = dim.getComponent(Graphics)!;
        this.fadeBackdrop(g, 0, 0);
        this.fadeBackdrop(g, alpha);
    }

    private static _counters = new WeakMap<Label, { v: number }>();

    /**
     * Roll a label from `from` to `to` (streaks, totals). Each new integer pops the
     * label and calls `onStep`, so the count reads as a sequence of small wins.
     * Re-triggering on the same label cancels the previous roll.
     */
    public static countUp(
        label: Label, from: number, to: number, format: (n: number) => string,
        dur = 0.3, onStep?: (n: number) => void,
    ): void {
        if (!label?.isValid) return;
        const prev = this._counters.get(label);
        if (prev) Tween.stopAllByTarget(prev);
        const proxy = { v: from };
        this._counters.set(label, proxy);
        let shown = Math.round(from);
        label.string = format(shown);
        if (from === to) return;
        tween(proxy)
            .to(dur, { v: to }, {
                easing: 'quadOut',
                onUpdate: () => {
                    if (!label.isValid) return;
                    const n = Math.round(proxy.v);
                    if (n === shown) return;
                    shown = n;
                    label.string = format(n);
                    this.punch(label.node, 1.18);
                    onStep?.(n);
                },
            })
            .call(() => {
                if (label.isValid && shown !== Math.round(to)) label.string = format(Math.round(to));
            })
            .start();
    }

    /** Quick scale punch that always lands on exactly 1. */
    public static punch(node: Node, peak = 1.15, dur = 0.16): void {
        if (!node?.isValid) return;
        Tween.stopAllByTarget(node);
        node.setScale(peak, peak, 1);
        tween(node).to(dur, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' }).start();
    }

    /**
     * Rounded progress bar drawn with Graphics (no art needed). Animates the fill
     * from `from` to `to` (0..1) and returns the bar node. Reuses `name` under parent.
     */
    public static progressBar(
        parent: Node, name: string, width: number, height: number,
        from: number, to: number, fill: Color, dur = 0.35, delay = 0,
    ): Node {
        let bar = parent.getChildByName(name);
        if (!bar) {
            bar = new Node(name);
            bar.layer = parent.layer;
            parent.addChild(bar);
            bar.addComponent(UITransform).setContentSize(width, height);
            bar.addComponent(Graphics);
        }
        const g = bar.getComponent(Graphics)!;
        const r = height / 2;
        const draw = (t: number) => {
            if (!g.isValid) return;
            const k = Math.max(0, Math.min(1, t));
            g.clear();
            g.fillColor = new Color(30, 34, 46, 200);
            g.roundRect(-width / 2, -height / 2, width, height, r);
            g.fill();
            if (k > 0) {
                g.fillColor = fill;
                g.roundRect(-width / 2, -height / 2, Math.max(height, width * k), height, r);
                g.fill();
            }
            g.strokeColor = new Color(255, 255, 255, 90);
            g.lineWidth = 2;
            g.roundRect(-width / 2, -height / 2, width, height, r);
            g.stroke();
        };
        const holder = g as unknown as { __barState?: { t: number } };
        if (holder.__barState) Tween.stopAllByTarget(holder.__barState);
        const proxy = { t: from };
        holder.__barState = proxy;
        Tween.stopAllByTarget(g);
        draw(from);
        tween(g)
            .delay(delay)
            .call(() => {
                tween(proxy)
                    .to(dur, { t: to }, { easing: 'quadOut', onUpdate: () => draw(proxy.t) })
                    .call(() => draw(to))
                    .start();
            })
            .start();
        return bar;
    }

    /**
     * One-shot VFX drawn with Graphics, so it works with no particle prefabs or art.
     * Fades by redrawing (Graphics ignores UIOpacity). `at` is in `parent` space.
     * Self-destructs; safe if the parent dies mid-flight.
     */
    public static burst(parent: Node | null, preset: string, at: Vec3, scale = 1): void {
        if (!parent?.isValid || !preset || preset === 'none') return;
        const node = new Node('Vfx_' + preset);
        node.layer = parent.layer;
        parent.addChild(node);
        node.setPosition(at.x, at.y, 0);
        node.addComponent(UITransform).setContentSize(8, 8);
        const g = node.addComponent(Graphics);

        const dur = preset === 'confetti' ? 0.7 : preset === 'shockwave' ? 0.35 : preset === 'burst' ? 0.3 : 0.25;
        const palette = [
            new Color(255, 214, 90), new Color(255, 120, 120), new Color(110, 200, 255),
            new Color(140, 235, 150), new Color(220, 150, 255),
        ];
        const pieces = preset === 'confetti'
            ? Array.from({ length: 18 }, (_, i) => {
                const a = (Math.PI * 2 * i) / 18 + Math.random() * 0.35;
                const speed = (180 + Math.random() * 160) * scale;
                return {
                    vx: Math.cos(a) * speed, vy: Math.sin(a) * speed + 120 * scale,
                    c: palette[i % palette.length], w: 6 + Math.random() * 6, h: 4 + Math.random() * 4,
                };
            })
            : [];

        const draw = (t: number) => {
            if (!g.isValid) return;
            g.clear();
            const fade = Math.round(255 * (1 - Math.max(0, (t - 0.55) / 0.45)));
            if (preset === 'spark') {
                g.strokeColor = new Color(255, 230, 120, fade);
                g.lineWidth = 4 * scale;
                const r0 = (6 + 20 * t) * scale;
                const r1 = (14 + 46 * t) * scale;
                for (let i = 0; i < 8; i++) {
                    const a = (Math.PI * i) / 4;
                    g.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
                    g.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
                }
                g.stroke();
            } else if (preset === 'burst') {
                g.fillColor = new Color(255, 236, 160, Math.round(fade * 0.7));
                g.circle(0, 0, (10 + 60 * t) * scale);
                g.fill();
                g.strokeColor = new Color(255, 255, 255, fade);
                g.lineWidth = 3 * scale;
                g.circle(0, 0, (14 + 70 * t) * scale);
                g.stroke();
            } else if (preset === 'shockwave') {
                g.strokeColor = new Color(255, 255, 255, fade);
                g.lineWidth = Math.max(1, (10 - 8 * t) * scale);
                g.circle(0, 0, (12 + 150 * t) * scale);
                g.stroke();
            } else {
                for (const p of pieces) {
                    const x = p.vx * t;
                    const y = p.vy * t - 420 * scale * t * t;
                    g.fillColor = new Color(p.c.r, p.c.g, p.c.b, fade);
                    g.rect(x - p.w / 2, y - p.h / 2, p.w, p.h);
                    g.fill();
                }
            }
        };

        const state = { t: 0 };
        draw(0);
        tween(state)
            .to(dur, { t: 1 }, { easing: 'quadOut', onUpdate: () => draw(state.t) })
            .call(() => { if (node.isValid) node.destroy(); })
            .start();
    }

    /** Slide a node up from below the screen with a spring settle. */
    public static slideUpIn(node: Node, travel: number, dur = 0.32, onDone?: () => void): void {
        if (!node?.isValid) { onDone?.(); return; }
        Tween.stopAllByTarget(node);
        const home = node.position.clone();
        node.setPosition(home.x, home.y - travel, home.z);
        tween(node)
            .to(dur, { position: home }, { easing: 'backOut' })
            .call(() => { if (node.isValid) onDone?.(); })
            .start();
    }

    /** Locked-slot rejection: brief horizontal shake ±6px, returns to rest. */
    public static shakeX(node: Node, amplitude = 6, dur = 0.3): void {
        if (!node?.isValid) return;
        Tween.stopAllByTarget(node);
        const home = node.position.clone();
        const step = dur / 6;
        const t = tween(node);
        // Decaying zig-zag: 6, -5, 4, -3, 2, 0.
        const amps = [amplitude, -amplitude * 0.83, amplitude * 0.66,
            -amplitude * 0.5, amplitude * 0.33, 0];
        for (const a of amps) {
            t.to(step, { position: new Vec3(home.x + a, home.y, home.z) });
        }
        t.start();
    }

    /**
     * Medallium page flip: squash the container horizontally (1 → 0.05),
     * swap contents mid-flip, then spring back open (0.05 → 1).
     *
     * The restore scale is FIXED, never captured from the node: re-triggering
     * mid-flip would otherwise save the half-squashed scale as the target and
     * the container would stay squashed forever.
     */
    public static pageFlip(node: Node, swap: () => void): void {
        if (!node?.isValid) { swap(); return; }
        Tween.stopAllByTarget(node);
        const restore = new Vec3(1, 1, 1);
        tween(node)
            .to(0.12, { scale: new Vec3(0.05, 1, 1) }, { easing: 'quadIn' })
            .call(() => {
                if (!node.isValid) return;
                swap();
            })
            .to(0.16, { scale: restore }, { easing: 'backOut' })
            .start();
    }

    /**
     * Unfold a card vertically (scaleY 0.05 → 1) — the ORIGIN lore reveal.
     *
     * Target scale is hard-coded to (1,1,1): select() fires twice on open
     * (immediate + after the catalogue resolves), and capturing the node's
     * scale mid-animation made the second call tween back to ~0.05, leaving
     * the lore box squashed flat and unreadable.
     */
    public static unfoldY(node: Node, dur = 0.22): void {
        if (!node?.isValid) return;
        Tween.stopAllByTarget(node);
        node.setScale(1, 0.05, 1);
        tween(node)
            .to(dur, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
            .start();
    }

    /**
     * Screen wipe: a large coin spins across the screen in 0.4s while a clink
     * plays, then `onDone` runs (usually `director.loadScene`). The caller's
     * node is going away anyway; all callbacks guard validity.
     *
     * The coin is drawn with Graphics — no art dependency, always available
     * even before the CDN syncs.
     */
    /** True from the first wipe until the next scene launches. Check before mutating mode state. */
    public static get isNavigating(): boolean {
        return this._navigating;
    }
    private static _navigating = false;

    private static _navToken = 0;

    private static _lockNavigation(): void {
        this._navigating = true;
        const token = ++this._navToken;
        const release = () => {
            if (token === this._navToken) this._navigating = false;
        };
        director.once(Director.EVENT_AFTER_SCENE_LAUNCH, release);
        // A failed loadScene never launches; don't leave every menu dead.
        setTimeout(release, 8000);
    }

    public static coinWipe(host: Node, onDone: () => void, dur = 0.4): void {
        // A second tap during the wipe would queue a second loadScene (and flip GameScene.mode).
        if (this._navigating) return;
        this._lockNavigation();
        if (!host?.isValid) { onDone(); return; }
        // Navigation must happen even if the tween chain dies (scene teardown,
        // exception while drawing). The timeout is the hard fallback.
        let fired = false;
        const fire = () => {
            if (fired) return;
            fired = true;
            onDone();
        };
        setTimeout(fire, dur * 1000 + 350);
        let size: { width: number; height: number };
        try {
            size = view.getVisibleSize();
        } catch (e) {
            console.warn('[UITweens] coinWipe aborted, navigating directly', e);
            fire();
            return;
        }
        const d = Math.min(size.width, size.height) * 0.34;

        const coin = new Node('CoinWipe');
        coin.layer = host.layer;
        host.addChild(coin);
        const ct = coin.addComponent(UITransform);
        ct.setContentSize(d, d);

        const g = coin.addComponent(Graphics);
        g.fillColor = new Color(232, 178, 60, 255);
        g.circle(0, 0, d / 2);
        g.fill();
        g.strokeColor = new Color(58, 36, 8, 255);
        g.lineWidth = Math.max(3, d * 0.035);
        g.circle(0, 0, d / 2 - g.lineWidth);
        g.stroke();
        g.fillColor = new Color(255, 240, 196, 255);
        g.circle(0, 0, d * 0.30);
        g.fill();

        // Opaque shield right behind the coin so the hand-off reads as a wipe.
        const shield = new Node('WipeShield');
        shield.layer = host.layer;
        host.addChild(shield);
        shield.setSiblingIndex(coin.getSiblingIndex());
        const st = shield.addComponent(UITransform);
        st.setContentSize(size.width * 2.2, size.height * 2.2);
        // Graphics ignores UIOpacity, so a UIOpacity fade showed the shield fully
        // opaque on frame one (screen went dark before the coin crossed). Redraw-fade.
        const sg = shield.addComponent(Graphics);

        this.sfx('clink');

        const startX = -size.width / 2 - d;
        const endX = size.width / 2 + d;
        coin.setPosition(startX, 0, 0);

        // Fly across, spinning (scaleX flip), shield fades in behind it so by
        // the time the coin exits the screen is covered and the swap is safe.
        tween(coin)
            .to(dur, { position: new Vec3(endX, 0, 0) }, { easing: 'sineIn' })
            .start();
        // Spin: continuous X flip illusion, 4 flips across the flight.
        const flip = tween(coin)
            .to(dur / 8, { scale: new Vec3(0.06, 1, 1) })
            .to(dur / 8, { scale: new Vec3(1, 1, 1) });
        tween(coin).repeat(4, flip).start();
        tween(shield)
            .delay(dur * 0.35)
            .call(() => this.fadeBackdrop(sg, 255, dur * 0.45, new Color(21, 24, 33, 255)))
            .delay(dur * 0.45)
            .call(() => fire())
            .start();
    }
}
