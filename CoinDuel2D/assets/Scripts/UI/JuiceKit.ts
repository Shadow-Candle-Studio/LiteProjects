/**
 * JuiceKit — the "tactile" layer: tap squash, impact rings, comic captions,
 * the clean-shot pitch ladder, and release-build hygiene.
 *
 * Rules (same house rules as UITweens):
 *   - Every helper stops existing tweens on its target before starting, so a
 *     re-trigger never stacks.
 *   - Every spawned FX node is tracked; `clearFx()` kills them all (call it on
 *     round reset / rewind / scene leave) so nothing leaks between modes.
 *   - Graphics-only drawing: no prefabs or art required, cheap on mobile
 *     (one Graphics per FX, redrawn for ~0.2s, then destroyed).
 */
import {
    _decorator, Button, Color, Component, EventTouch, Graphics, Label, Node, profiler,
    Tween, tween, UIOpacity, UITransform, Vec3,
} from 'cc';
import { DEBUG } from 'cc/env';

const { ccclass } = _decorator;

// ---------------------------------------------------------------- tuning
/** Squash-and-stretch keyframes: 0.92 -> 1.05 -> 1.0, 160ms total. */
export const TAP_SQUASH = { down: 0.92, over: 1.05, tDown: 0.05, tOver: 0.06, tSettle: 0.05 };
/** Press-and-hold sink, applied on TOUCH_START. */
const PRESS_SCALE = 0.92;
const PRESS_TIME = 0.05;

/**
 * Clean-shot pitch ladder in semitones (major scale). Each consecutive clean
 * shot climbs one step; any miss/foul drops back to the root. Musical steps
 * read as "getting better" where a linear +0.08 sounds like a detuning bug.
 */
const PITCH_STEPS = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];

/** Minimum gap between two comic captions, so a chain does not spam text. */
const CAPTION_GAP_MS = 220;

export class JuiceKit {
    private static _fx = new Set<Node>();
    private static _lastCaptionAt = 0;

    /** True in release builds (Cocos strips DEBUG to false there). */
    public static get isRelease(): boolean {
        return !DEBUG;
    }

    // ------------------------------------------------------------ pitch
    /** Pitch multiplier for the Nth consecutive clean shot (0 = root). */
    public static comboPitch(cleanStreak: number): number {
        const i = Math.max(0, Math.min(PITCH_STEPS.length - 1, cleanStreak));
        return Math.pow(2, PITCH_STEPS[i] / 12);
    }

    // ------------------------------------------------------------ squash
    /**
     * 0.92 -> 1.05 -> 1.0 around the node's *own* rest scale. Use for coin pickups,
     * card reveals and any node a Button does not own. Restores to `rest` even if
     * re-triggered mid-animation (rest is passed in or cached, never re-read).
     */
    public static squash(node: Node | null, rest?: Vec3): void {
        if (!node?.isValid) return;
        const base = rest ?? JuiceKit._restOf(node);
        Tween.stopAllByTarget(node);
        node.setScale(base.x * TAP_SQUASH.down, base.y * TAP_SQUASH.down, base.z);
        tween(node)
            .to(TAP_SQUASH.tOver, { scale: new Vec3(base.x * TAP_SQUASH.over, base.y * TAP_SQUASH.over, base.z) }, { easing: 'quadOut' })
            .to(TAP_SQUASH.tSettle, { scale: base.clone() }, { easing: 'quadIn' })
            .start();
    }

    private static _rest = new WeakMap<Node, Vec3>();
    private static _restOf(node: Node): Vec3 {
        let r = JuiceKit._rest.get(node);
        if (!r) {
            r = node.scale.clone();
            JuiceKit._rest.set(node, r);
        }
        return r;
    }

    /**
     * Give every Button under `root` the press/release feel. Idempotent: buttons
     * that already have TapFeedback are skipped. TapFeedback removes its own
     * listeners in onDestroy, so no manual cleanup is needed.
     */
    public static installTapFeedback(root: Node | null): void {
        if (!root?.isValid) return;
        for (const btn of root.getComponentsInChildren(Button)) {
            if (btn.node.getComponent(TapFeedback)) continue;
            btn.node.addComponent(TapFeedback);
        }
    }

    // ------------------------------------------------------------ impact ring
    /**
     * Radial ring at a hard collision. `strength` 0..1 scales radius/alpha.
     * The ring is squashed along `dir` so it reads directional. ~180ms.
     */
    public static impactRing(parent: Node | null, at: Vec3, dirX: number, dirY: number, strength = 1): void {
        if (!parent?.isValid) return;
        const k = Math.max(0.2, Math.min(1, strength));
        const node = JuiceKit._spawn(parent, 'Fx_ImpactRing', at);
        node.angle = Math.atan2(dirY, dirX) * 180 / Math.PI;
        const g = node.addComponent(Graphics);
        const state = { t: 0 };
        const draw = () => {
            if (!g.isValid) return;
            const t = state.t;
            g.clear();
            const a = Math.round(255 * (1 - t) * (0.55 + 0.45 * k));
            const r = (14 + 70 * k * t);
            // Core flash for the first ~30% of the ring.
            if (t < 0.3) {
                g.fillColor = new Color(255, 250, 230, Math.round(a * (1 - t / 0.3)));
                g.circle(0, 0, 10 + 14 * k);
                g.fill();
            }
            g.strokeColor = new Color(255, 255, 255, a);
            g.lineWidth = Math.max(1.5, (7 - 5 * t) * k + 1);
            g.ellipse(0, 0, r * 1.18, r * 0.86);
            g.stroke();
        };
        draw();
        tween(state)
            .to(0.18, { t: 1 }, { easing: 'quadOut', onUpdate: draw })
            .call(() => JuiceKit._kill(node))
            .start();
    }

    /**
     * Anime-style heavy smash impact:
     *  - high-contrast impact-frame flash (white-gold core + dark ink flash on heavy hits)
     *  - jagged manga starburst spikes
     *  - double directional shockwave rings
     *  - forward cone of glowing speed-sparks
     *  - bold comic word ("SMASH!", "POW!", "BAM!", "WHAM!") on big hits
     */
    public static animeSmash(parent: Node | null, at: Vec3, dirX: number, dirY: number, strength = 0.8): void {
        if (!parent?.isValid) return;
        const k = Math.max(0.3, Math.min(1, strength));
        const heavy = k >= 0.65;

        // 1. Brief anime impact-frame flash across the board on heavy smashes (~55ms).
        if (heavy) {
            const flash = JuiceKit._spawn(parent, 'Fx_ImpactFrame', new Vec3(0, 0, 0));
            const fg = flash.addComponent(Graphics);
            const fState = { t: 0 };
            const drawFlash = () => {
                if (!fg.isValid) return;
                const t = fState.t;
                fg.clear();
                // First half: crisp white flash; second half: fast fade.
                const alpha = Math.round((t < 0.35 ? 115 : 115 * (1 - (t - 0.35) / 0.65)) * k);
                if (alpha <= 0) return;
                fg.fillColor = new Color(255, 252, 235, alpha);
                fg.rect(-1200, -900, 2400, 1800);
                fg.fill();
            };
            drawFlash();
            tween(fState)
                .to(0.085, { t: 1 }, { onUpdate: drawFlash })
                .call(() => JuiceKit._kill(flash))
                .start();
        }

        // 2. Manga starburst spikes + double shockwave + directional speed-sparks.
        const node = JuiceKit._spawn(parent, 'Fx_AnimeSmash', at);
        const baseAngle = Math.atan2(dirY, dirX);
        const g = node.addComponent(Graphics);

        const spikeCount = heavy ? 12 : 8;
        const spikes = Array.from({ length: spikeCount }, (_, i) => {
            const a = (Math.PI * 2 * i) / spikeCount + (Math.random() - 0.5) * 0.25;
            // Stretch spikes further along the punch axis so the blow feels directional.
            const align = Math.abs(Math.cos(a - baseAngle));
            const len = (55 + Math.random() * 55 + align * 45) * (0.65 + 0.55 * k);
            const halfW = (0.09 + Math.random() * 0.06) * (heavy ? 1.15 : 0.9);
            return { a, len, halfW };
        });

        const sparkCount = heavy ? 12 : 7;
        const sparks = Array.from({ length: sparkCount }, () => {
            // Mostly forward cone along the impact direction, with a few stray back-sparks.
            const spread = (Math.random() < 0.8 ? 1.35 : Math.PI) * (Math.random() * 2 - 1);
            const a = baseAngle + spread;
            const dist = (90 + Math.random() * 110) * (0.6 + 0.6 * k);
            const tail = 18 + Math.random() * 24 * k;
            return { a, dist, tail };
        });

        const state = { t: 0 };
        const draw = () => {
            if (!g.isValid) return;
            const t = state.t;
            g.clear();

            const fade = Math.max(0, 1 - t);
            const sharpFade = Math.max(0, 1 - t * 1.45);

            // Outer golden-orange shockwave ring (trails slightly behind the white ring)
            if (t > 0.06) {
                const rt = Math.min(1, (t - 0.06) / 0.94);
                const rOut = (22 + 125 * k * rt);
                const aOut = Math.round(235 * (1 - rt));
                g.strokeColor = new Color(255, 165, 40, aOut);
                g.lineWidth = Math.max(2, (11 - 9 * rt) * k);
                g.circle(0, 0, rOut);
                g.stroke();
            }

            // Inner white directional shockwave ring
            const rIn = (16 + 98 * k * t);
            g.strokeColor = new Color(255, 255, 255, Math.round(255 * fade));
            g.lineWidth = Math.max(2, (10 - 8 * t) * k + 1);
            g.circle(0, 0, rIn);
            g.stroke();

            // Manga jagged starburst (snaps out fast, shrinks/fades quickly)
            if (sharpFade > 0.02) {
                const grow = Math.min(1, t * 5.5);
                const alpha = Math.round(255 * sharpFade);
                // Dark ink backing for anime contrast
                g.fillColor = new Color(24, 16, 12, Math.round(alpha * 0.85));
                for (const s of spikes) {
                    const tip = s.len * (0.45 + 0.65 * grow);
                    const inner = 12 * (1 - t * 0.5);
                    g.moveTo(Math.cos(s.a - s.halfW * 1.35) * inner, Math.sin(s.a - s.halfW * 1.35) * inner);
                    g.lineTo(Math.cos(s.a) * (tip + 7), Math.sin(s.a) * (tip + 7));
                    g.lineTo(Math.cos(s.a + s.halfW * 1.35) * inner, Math.sin(s.a + s.halfW * 1.35) * inner);
                    g.close();
                }
                g.fill();

                // Bright gold-white inner spikes
                g.fillColor = new Color(255, 238, 120, alpha);
                for (const s of spikes) {
                    const tip = s.len * (0.45 + 0.65 * grow);
                    const inner = 8 * (1 - t * 0.5);
                    g.moveTo(Math.cos(s.a - s.halfW) * inner, Math.sin(s.a - s.halfW) * inner);
                    g.lineTo(Math.cos(s.a) * tip, Math.sin(s.a) * tip);
                    g.lineTo(Math.cos(s.a + s.halfW) * inner, Math.sin(s.a + s.halfW) * inner);
                    g.close();
                }
                g.fill();

                // Hot white core flash
                g.fillColor = new Color(255, 255, 255, alpha);
                g.circle(0, 0, (18 + 20 * k) * sharpFade);
                g.fill();
            }

            // Flying speed-spark streaks along impact cone
            const sparkAlpha = Math.round(255 * fade);
            g.strokeColor = new Color(255, 245, 160, sparkAlpha);
            g.lineWidth = Math.max(1.5, 4.5 * k * fade);
            for (const sp of sparks) {
                const head = 14 + sp.dist * t;
                const back = Math.max(6, head - sp.tail * (1 - t * 0.6));
                const c = Math.cos(sp.a);
                const s = Math.sin(sp.a);
                g.moveTo(c * back, s * back);
                g.lineTo(c * head, s * head);
            }
            g.stroke();
        };

        draw();
        tween(state)
            .to(heavy ? 0.28 : 0.2, { t: 1 }, { easing: 'quadOut', onUpdate: draw })
            .call(() => JuiceKit._kill(node))
            .start();

        // 3. Comic punch word on heavy hits.
        if (heavy) {
            const words = ['SMASH!', 'POW!', 'BAM!', 'WHAM!'];
            const word = words[Math.floor(Math.random() * words.length)];
            const pos = new Vec3(at.x + dirX * 18, at.y + dirY * 18 + 22, at.z);
            JuiceKit.caption(parent, pos, word, new Color(255, 225, 65, 255), Math.round(34 + 10 * k), false);
        }
    }

    /**
     * Clean, high-contrast last-coin finisher (no visual clutter):
     *  - brief crisp white impact flash (~70ms)
     *  - single razor crescent arc perpendicular to the hit
     *  - crisp white shockwave ring with dark contrast rim
     *  - 8 tight directional spark streaks along the hit axis
     *  - clean bold "K.O." stamp (sans-serif, no wobble)
     */
    public static lastCoinFinisher(parent: Node | null, at: Vec3, dirX: number, dirY: number): void {
        if (!parent?.isValid) return;

        // 1. Subtle, crisp single impact flash (~75ms).
        const flash = JuiceKit._spawn(parent, 'Fx_FinisherFrame', new Vec3(0, 0, 0));
        const fg = flash.addComponent(Graphics);
        const fState = { t: 0 };
        const drawFlash = () => {
            if (!fg.isValid) return;
            const t = fState.t;
            fg.clear();
            const alpha = Math.round(125 * Math.pow(1 - t, 2));
            if (alpha <= 0) return;
            fg.fillColor = new Color(255, 255, 255, alpha);
            fg.rect(-1400, -1000, 2800, 2000);
            fg.fill();
        };
        drawFlash();
        tween(fState)
            .to(0.08, { t: 1 }, { onUpdate: drawFlash })
            .call(() => JuiceKit._kill(flash))
            .start();

        // 2. Crisp directional shockwave + razor arc + 8 clean forward streaks.
        const node = JuiceKit._spawn(parent, 'Fx_LastCoinFinisher', at);
        const baseAngle = Math.atan2(dirY, dirX);
        const g = node.addComponent(Graphics);

        const streaks = Array.from({ length: 8 }, (_, i) => {
            const spread = ((i / 7) - 0.5) * 1.15 + (Math.random() - 0.5) * 0.08;
            return {
                a: baseAngle + spread,
                dist: 135 + Math.random() * 95,
                tail: 24 + Math.random() * 18,
            };
        });

        const state = { t: 0 };
        const draw = () => {
            if (!g.isValid) return;
            const t = state.t;
            g.clear();

            const fade = Math.max(0, 1 - t);
            const easeOut = 1 - Math.pow(1 - t, 3);

            // Crisp expanding ring with subtle dark rim so it reads sharply on green felt
            const r = 18 + 185 * easeOut;
            const ringA = Math.round(240 * Math.pow(fade, 1.2));
            if (ringA > 4) {
                g.strokeColor = new Color(18, 22, 28, Math.round(ringA * 0.55));
                g.lineWidth = Math.max(2, 11 * (1 - t * 0.75));
                g.circle(0, 0, r);
                g.stroke();

                g.strokeColor = new Color(255, 255, 255, ringA);
                g.lineWidth = Math.max(1.5, 6 * (1 - t * 0.75));
                g.circle(0, 0, r);
                g.stroke();
            }

            // Razor crescent slash perpendicular to impact vector (fast snap, ~180ms)
            if (t < 0.45) {
                const st = t / 0.45;
                const sa = Math.round(255 * (1 - st));
                const perp = baseAngle + Math.PI / 2;
                const halfSpan = (55 + 95 * (1 - Math.pow(1 - st, 2)));
                const thickness = Math.max(1.5, 10 * (1 - st));
                const c = Math.cos(perp);
                const s = Math.sin(perp);
                const fwdX = Math.cos(baseAngle) * (8 * st);
                const fwdY = Math.sin(baseAngle) * (8 * st);

                g.strokeColor = new Color(255, 245, 200, sa);
                g.lineWidth = thickness;
                g.moveTo(fwdX - c * halfSpan, fwdY - s * halfSpan);
                g.lineTo(fwdX + c * halfSpan, fwdY + s * halfSpan);
                g.stroke();

                // Clean hot core dot
                g.fillColor = new Color(255, 255, 255, sa);
                g.circle(0, 0, 22 * (1 - st));
                g.fill();
            }

            // 8 tight directional spark streaks
            const sparkA = Math.round(235 * fade);
            if (sparkA > 4) {
                g.strokeColor = new Color(255, 248, 220, sparkA);
                g.lineWidth = Math.max(1.5, 3.8 * fade);
                for (const sp of streaks) {
                    const head = 22 + sp.dist * easeOut;
                    const back = Math.max(10, head - sp.tail * (1 - t * 0.55));
                    g.moveTo(Math.cos(sp.a) * back, Math.sin(sp.a) * back);
                    g.lineTo(Math.cos(sp.a) * head, Math.sin(sp.a) * head);
                }
                g.stroke();
            }
        };

        draw();
        tween(state)
            .to(0.42, { t: 1 }, { onUpdate: draw })
            .call(() => JuiceKit._kill(node))
            .start();

        // 3. Clean bold sans-serif "K.O." stamp (no wobble, no Comic Sans).
        const stamp = JuiceKit._spawn(parent, 'Fx_FinisherStamp', new Vec3(at.x, at.y + 42, at.z));
        stamp.getComponent(UITransform)!.setContentSize(220, 64);
        const lbl = stamp.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.isBold = true;
        lbl.fontSize = 42;
        lbl.lineHeight = 50;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = new Color(255, 255, 255, 255);
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(18, 22, 30, 245);
        lbl.outlineWidth = 5;
        lbl.string = 'K.O.';
        const op = stamp.addComponent(UIOpacity);
        stamp.setScale(0.55, 0.55, 1);
        tween(stamp)
            .to(0.08, { scale: new Vec3(1.12, 1.12, 1) }, { easing: 'quadOut' })
            .to(0.08, { scale: new Vec3(1, 1, 1) })
            .to(0.45, { position: new Vec3(at.x, at.y + 62, at.z) }, { easing: 'sineOut' })
            .start();
        tween(op)
            .delay(0.38)
            .to(0.24, { opacity: 0 })
            .call(() => JuiceKit._kill(stamp))
            .start();
    }

    // ------------------------------------------------------------ captions
    /**
     * Mute-safe comic caption ("BONK!") that pops, wobbles, rises and fades.
     * Always shown, sound on or off, so meme SFX jokes land for muted players.
     * Rate-limited; `force` bypasses the limiter (reveal beats).
     */
    public static caption(
        parent: Node | null, at: Vec3, text: string,
        color = new Color(255, 230, 90, 255), size = 30, force = false,
    ): Node | null {
        if (!parent?.isValid || !text) return null;
        const now = Date.now();
        if (!force && now - JuiceKit._lastCaptionAt < CAPTION_GAP_MS) return null;
        JuiceKit._lastCaptionAt = now;

        const node = JuiceKit._spawn(parent, 'Fx_Caption', at);
        node.getComponent(UITransform)!.setContentSize(260, size * 1.6);
        const lbl = node.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = '"Comic Sans MS", "Chalkboard SE", Arial';
        lbl.isBold = true;
        lbl.fontSize = size;
        lbl.lineHeight = Math.round(size * 1.2);
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.overflow = Label.Overflow.SHRINK;
        lbl.color = color;
        lbl.enableOutline = true;
        lbl.outlineColor = new Color(28, 20, 10, 255);
        lbl.outlineWidth = 4;
        lbl.string = text;
        const op = node.addComponent(UIOpacity);

        node.angle = (Math.random() * 2 - 1) * 8;
        node.setScale(0.4, 0.4, 1);
        const up = new Vec3(at.x, at.y + 46, at.z);
        tween(node)
            .to(0.08, { scale: new Vec3(1.15, 1.15, 1) }, { easing: 'quadOut' })
            .to(0.07, { scale: new Vec3(1, 1, 1) })
            .to(0.42, { position: up }, { easing: 'sineOut' })
            .start();
        tween(op)
            .delay(0.34)
            .to(0.22, { opacity: 0 })
            .call(() => JuiceKit._kill(node))
            .start();
        return node;
    }

    // ------------------------------------------------------------ cleanup
    /** Kill every live FX node (rings, captions). Call between rounds and modes. */
    public static clearFx(): void {
        for (const n of Array.from(JuiceKit._fx)) JuiceKit._kill(n);
        JuiceKit._fx.clear();
    }

    /**
     * Release hygiene: hide the FPS/draw-call profiler and destroy debug-only
     * nodes. No-op in DEBUG builds so you keep your tools while developing.
     */
    private static _consoleQuieted = false;

    /**
     * Release builds: silence console.log / console.debug / console.info (the code
     * has ~90 dev logs, several per frame-ish event; on Android they go to logcat
     * and cost real time). warn / error stay on for crash reports.
     */
    public static quietConsole(): void {
        if (DEBUG || JuiceKit._consoleQuieted) return;
        JuiceKit._consoleQuieted = true;
        try {
            const noop = (): void => { /* stripped in release */ };
            console.log = noop;
            console.debug = noop;
            console.info = noop;
        } catch { /* read-only console on some runtimes */ }
    }

    public static stripDebugOverlays(root: Node | null, names = ['DebugPanel', 'UIDebugPanel', 'TestPanel']): void {
        if (DEBUG) return;
        try { profiler?.hideStats(); } catch { /* profiler absent in some builds */ }
        if (!root?.isValid) return;
        const stack: Node[] = [root];
        while (stack.length) {
            const n = stack.pop()!;
            if (names.indexOf(n.name) >= 0) {
                n.active = false;
                n.destroy();
                continue;
            }
            for (const c of n.children) stack.push(c);
        }
    }

    // ------------------------------------------------------------ internals
    private static _spawn(parent: Node, name: string, at: Vec3): Node {
        const node = new Node(name);
        node.layer = parent.layer;
        parent.addChild(node);
        node.setPosition(at.x, at.y, 0);
        node.addComponent(UITransform).setContentSize(8, 8);
        JuiceKit._fx.add(node);
        return node;
    }

    private static _kill(node: Node): void {
        JuiceKit._fx.delete(node);
        if (!node.isValid) return;
        Tween.stopAllByTarget(node);
        const op = node.getComponent(UIOpacity);
        if (op) Tween.stopAllByTarget(op);
        node.destroy();
    }
}

/**
 * Press: sink to 0.92 while held. Release inside: 0.92 -> 1.05 -> 1.0.
 * Cancel (drag off): ease back to rest, no overshoot.
 *
 * Takes over from Button's own SCALE transition (both writing scale in the same
 * frames made presses jitter). Rest scale is captured once on load, so a
 * re-trigger mid-tween can never "learn" a squashed scale.
 */
@ccclass('TapFeedback')
export class TapFeedback extends Component {
    private _rest = new Vec3(1, 1, 1);
    private _btn: Button | null = null;

    onLoad(): void {
        this._btn = this.getComponent(Button);
        if (this._btn && this._btn.transition === Button.Transition.SCALE) {
            this._btn.transition = Button.Transition.NONE;
        }
        this._rest = this.node.scale.clone();
        this.node.on(Node.EventType.TOUCH_START, this._down, this);
        this.node.on(Node.EventType.TOUCH_END, this._up, this);
        this.node.on(Node.EventType.TOUCH_CANCEL, this._cancel, this);
    }

    onDisable(): void {
        // Panel closed mid-press: never leave a button shrunk for next open.
        Tween.stopAllByTarget(this.node);
        if (this.node.isValid) this.node.setScale(this._rest);
    }

    onDestroy(): void {
        if (!this.node?.isValid) return;
        this.node.off(Node.EventType.TOUCH_START, this._down, this);
        this.node.off(Node.EventType.TOUCH_END, this._up, this);
        this.node.off(Node.EventType.TOUCH_CANCEL, this._cancel, this);
        Tween.stopAllByTarget(this.node);
    }

    private _live(): boolean {
        return !this._btn || this._btn.interactable;
    }

    private _down(_e: EventTouch): void {
        if (!this._live()) return;
        Tween.stopAllByTarget(this.node);
        const r = this._rest;
        tween(this.node)
            .to(PRESS_TIME, { scale: new Vec3(r.x * PRESS_SCALE, r.y * PRESS_SCALE, r.z) }, { easing: 'quadOut' })
            .start();
    }

    private _up(_e: EventTouch): void {
        if (!this._live()) return;
        JuiceKit.squash(this.node, this._rest);
    }

    private _cancel(_e: EventTouch): void {
        Tween.stopAllByTarget(this.node);
        tween(this.node).to(0.08, { scale: this._rest.clone() }, { easing: 'quadOut' }).start();
    }
}
