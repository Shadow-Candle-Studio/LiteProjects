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
