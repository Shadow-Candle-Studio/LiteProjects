import {
    _decorator, Color, Component, Graphics, Label, Node, RigidBody2D, Tween, tween, UIOpacity, UITransform, Vec2, Vec3,
} from 'cc';
import type { GameLogic } from '../GameLogic';
import { CoinController } from '../CoinController';
import { BombCoinMarker } from '../BombCoinMarker';
import { FakeCoinDecoy } from '../FakeCoinDecoy';
import { SoundManager } from '../SoundManager';
import { UITweens } from '../UI/UITweens';
import { Haptics } from '../UI/Haptics';
import { SketchDraw, SKETCH_INK, SKETCH_PAPER, SKETCH_RED, SKETCH_YELLOW } from '../UI/SketchDraw';
import {
    ChainStep, findLinkChain, getMemeLinkProfile, isCoinInLinkCone, LinkableCoin, MemeLinkProfile,
} from './MemeLinkConfig';

const { ccclass } = _decorator;

interface CoinLinkMeta {
    facingRad: number;
    memeId: string | null;
    colorIdx: number;
    profile: MemeLinkProfile;
}

type CoinWithLink = Node & {
    __memeLink?: CoinLinkMeta;
    __dvdColorIndex?: number;
    __memeId?: string;
};

export interface ChainResolveCallbacks {
    /** Called for each chained coin popped (stepIndex starts at 1 for the 1st linked coin). */
    onCoinEliminated?: (coin: Node, stepIndex: number, totalSteps: number) => void;
    /** Called once all chained coins have popped (or immediately if no chain formed). */
    onComplete: (eliminatedCount: number) => void;
}

/**
 * Hand-drawn "消消乐" Meme Chain-Link visual & cascade controller.
 *
 * - Draws a kid-crayon facing arrow (`▸` / `◂▸` / `+`) on every live coin so players
 *   can read each coin's direction & reach at a glance.
 * - Updates a coin's facing angle smoothly to its travel direction when shot/bumped,
 *   letting skilled players steer arrows to line up massive 3×–20× chains!
 * - Previews pulsing dashed crayon links whenever matching coins are aligned.
 * - After a clean 1-coin hit settles, fires a cascading chain-elimination sequence
 *   with rising-pitch chimes, hand-drawn lightning links, burst VFX, and `CHAIN ×N!` callouts.
 */
@ccclass('MemeChainLink')
export class MemeChainLink extends Component {
    private static _instance: MemeChainLink | null = null;
    private static _visible: boolean = true;

    private _gl: GameLogic | null = null;
    private _overlayGfx: Graphics | null = null;
    private _beamGfx: Graphics | null = null;
    private _pulseTime = 0;
    private _activeBeams: { x0: number; y0: number; x1: number; y1: number; color: Color; ttl: number; maxTtl: number }[] = [];
    private _starbursts: { x: number; y: number; r: number; color: Color; seed: number; ttl: number; maxTtl: number }[] = [];
    private _confetti: { x: number; y: number; vx: number; vy: number; ang: number; vAng: number; len: number; color: Color; ttl: number; maxTtl: number }[] = [];
    private _cascadeToken = 0;
    private _isCascading = false;

    public static get instance(): MemeChainLink | null {
        return MemeChainLink._instance?.isValid ? MemeChainLink._instance : null;
    }

    public get isCascading(): boolean {
        return this._isCascading;
    }

    /** Toggle arrow & link preview visibility (e.g. hidden during Ladder tutorial demos). */
    public static setVisible(visible: boolean): void {
        MemeChainLink._visible = visible;
        const inst = MemeChainLink._instance;
        if (inst?.isValid && !visible) {
            inst._overlayGfx?.clear();
        }
    }

    /** Ensure a MemeChainLink overlay is attached to `gl.coinGroup`. */
    public static attach(gl: GameLogic): MemeChainLink | null {
        const group = gl?.coinGroup;
        if (!group?.isValid) return null;

        let host = group.getChildByName('MemeChainLinkLayer');
        if (!host) {
            host = new Node('MemeChainLinkLayer');
            host.layer = group.layer;
            group.addChild(host);
            host.addComponent(UITransform).setContentSize(gl.tableWidth || 1280, gl.tableHeight || 720);
        }
        const comp = host.getComponent(MemeChainLink) ?? host.addComponent(MemeChainLink);
        comp._gl = gl;
        return comp;
    }

    /** Tag a coin with its memeId and/or colorIdx so chain-link matching & reach know its identity. */
    public static tagCoin(coin: Node | null | undefined, memeId?: string | null, colorIdx?: number, facingRad?: number): void {
        if (!coin?.isValid) return;
        const c = coin as CoinWithLink;
        if (memeId !== undefined) c.__memeId = memeId || undefined;
        const resolvedMeme = c.__memeId ?? null;
        const resolvedColor = typeof colorIdx === 'number'
            ? colorIdx
            : (typeof c.__dvdColorIndex === 'number' ? c.__dvdColorIndex : 0);
        const prevFacing = c.__memeLink?.facingRad;
        const initFacing = typeof facingRad === 'number'
            ? facingRad
            : (typeof prevFacing === 'number' ? prevFacing : Math.atan2(-coin.position.y, -coin.position.x));
        c.__memeLink = {
            facingRad: initFacing,
            memeId: resolvedMeme,
            colorIdx: resolvedColor,
            profile: getMemeLinkProfile(resolvedMeme, resolvedColor),
        };
    }

    /** Update a coin's facing angle explicitly (e.g. along its launch direction). */
    public static setFacing(coin: Node | null | undefined, vx: number, vy: number): void {
        if (!coin?.isValid) return;
        if (Math.hypot(vx, vy) < 15) return;
        const c = coin as CoinWithLink;
        if (!c.__memeLink) MemeChainLink.tagCoin(coin);
        if (c.__memeLink) c.__memeLink.facingRad = Math.atan2(vy, vx);
    }

    protected onLoad(): void {
        MemeChainLink._instance = this;
        const arrowNode = new Node('ChainArrows');
        arrowNode.layer = this.node.layer;
        this.node.addChild(arrowNode);
        this._overlayGfx = arrowNode.addComponent(Graphics);

        const beamNode = new Node('ChainBeams');
        beamNode.layer = this.node.layer;
        this.node.addChild(beamNode);
        this._beamGfx = beamNode.addComponent(Graphics);
    }

    protected onDestroy(): void {
        if (MemeChainLink._instance === this) MemeChainLink._instance = null;
        this._cascadeToken++;
        this._isCascading = false;
        this._activeBeams.length = 0;
        this._starbursts.length = 0;
        this._confetti.length = 0;
        this._gl = null;
    }

    /** Cancel any in-flight cascade (e.g. on level reset / retry). */
    public cancelCascade(): void {
        this._cascadeToken++;
        this._isCascading = false;
        this.unscheduleAllCallbacks();
        this._activeBeams.length = 0;
        this._starbursts.length = 0;
        this._confetti.length = 0;
        this._beamGfx?.clear();
    }

    /**
     * Resolve chain-link elimination starting from `anchor` (the coin just hit).
     * Pops every chained matching coin sequentially with VFX/SFX, keeping `anchor` alive
     * as the next shooter (unless clearing the chain wins the round).
     */
    public resolveFromAnchor(anchor: Node | null | undefined, cb: ChainResolveCallbacks): void {
        const gl = this._gl;
        if (!gl?.isValid || !gl.coinGroup?.isValid || !anchor?.isValid || !anchor.active) {
            cb.onComplete(0);
            return;
        }

        const { list, nodeById, anchorId } = this._collectLinkables(anchor);
        if (anchorId < 0 || list.length < 2) {
            cb.onComplete(0);
            return;
        }

        const steps = findLinkChain(list, anchorId);
        if (steps.length === 0) {
            cb.onComplete(0);
            return;
        }

        const token = ++this._cascadeToken;
        this._isCascading = true;
        const total = steps.length;
        const anchorMeta = (anchor as CoinWithLink).__memeLink;
        const beamColor = anchorMeta?.profile.accent ?? SKETCH_YELLOW;

        // 1. Anticipation lock-on beat: draw the entire chain path in bold pencil + punch the anchor coin!
        for (const st of steps) {
            this._activeBeams.push({
                x0: st.fromX, y0: st.fromY, x1: st.toX, y1: st.toY,
                color: beamColor,
                ttl: 0.42 + st.stepIndex * 0.08,
                maxTtl: 0.42 + st.stepIndex * 0.08,
            });
        }
        UITweens.punch(anchor, 1.32, 0.14);
        UITweens.sfx('tick', 1.2);
        Haptics.tap();

        let lastPopX = anchor.position.x;
        let lastPopY = anchor.position.y;

        // 2. Sequential comic-book domino pop (accelerating on big chains!)
        const popStep = (idx: number) => {
            if (token !== this._cascadeToken || !this.isValid || !gl.isValid) {
                this._isCascading = false;
                return;
            }
            if (idx >= steps.length) {
                // Guarantee every popped coin is deactivated before victory / turn-end counts run.
                for (const st of steps) {
                    const n = nodeById.get(st.toId);
                    if (n?.isValid && n.active) {
                        Tween.stopAllByTarget(n);
                        n.active = false;
                        n.removeFromParent();
                        n.destroy();
                    }
                }
                // Finale payoff stamp for multi-coin chains (2+ popped = 3×+ total chain)
                if (total >= 2 && gl.coinGroup?.isValid) {
                    this._spawnComicStamp(
                        gl.coinGroup,
                        lastPopX,
                        lastPopY + 48,
                        `×${total + 1} CHAIN CLEAR!`,
                        SKETCH_YELLOW,
                        true,
                    );
                    gl.hitEffectManager?.shakeCamera(0.22, new Vec2(0, 1), Math.min(24, 12 + total * 1.5));
                    Haptics.combo(Math.min(6, total + 2));
                }
                this._isCascading = false;
                cb.onComplete(total);
                return;
            }

            const step = steps[idx];
            const target = nodeById.get(step.toId);
            const fromNode = nodeById.get(step.fromId);
            const fx = fromNode?.isValid ? fromNode.position.x : step.fromX;
            const fy = fromNode?.isValid ? fromNode.position.y : step.fromY;
            const tx = target?.isValid ? target.position.x : step.toX;
            const ty = target?.isValid ? target.position.y : step.toY;
            lastPopX = tx;
            lastPopY = ty;

            // Thick hand-drawn lightning crayon bolt connecting from -> to
            this._activeBeams.push({
                x0: fx, y0: fy, x1: tx, y1: ty,
                color: step.stepIndex >= 4 ? SKETCH_RED : beamColor,
                ttl: 0.62,
                maxTtl: 0.62,
            });

            if (target?.isValid && target.active) {
                // Musical rising-pitch pop + extra heavy punch every 3rd step
                const pitch = Math.min(2.2, 1.0 + step.stepIndex * 0.11);
                SoundManager.instance?.playCollisionCoin(pitch);
                if (step.stepIndex >= 3 && step.stepIndex % 2 === 1) {
                    UITweens.sfx('clink', Math.min(2.0, 1.1 + step.stepIndex * 0.08));
                }
                Haptics.combo(Math.min(6, step.stepIndex + 1));
                gl.hitEffectManager?.shakeCamera(
                    0.13,
                    new Vec2(tx - fx, ty - fy),
                    Math.min(22, 8 + step.stepIndex * 2.0),
                );

                // Hand-drawn comic starburst + flying crayon scribble confetti
                const burstCol = step.stepIndex >= 5 ? SKETCH_RED : (step.stepIndex >= 2 ? SKETCH_YELLOW : beamColor);
                this._starbursts.push({
                    x: tx, y: ty,
                    r: 36 + Math.min(34, step.stepIndex * 5),
                    color: burstCol,
                    seed: step.stepIndex * 37 + Math.round(Math.abs(tx + ty)),
                    ttl: 0.30,
                    maxTtl: 0.30,
                });
                this._spawnCrayonConfetti(tx, ty, burstCol, 8 + Math.min(10, step.stepIndex * 2));

                // Crooked hand-drawn comic callout sticker
                const label = step.stepIndex >= 9
                    ? `UNSTOPPABLE ×${step.stepIndex + 1}!!`
                    : step.stepIndex >= 5
                        ? `CRAZY ×${step.stepIndex + 1}!`
                        : step.stepIndex >= 2
                            ? `CHAIN ×${step.stepIndex + 1}!`
                            : `POP ×2!`;
                this._spawnComicStamp(gl.coinGroup, tx, ty + 30, label, burstCol, step.stepIndex >= 4);

                // Notify game logic immediately so score & win counts stay 100% in sync,
                // then do a 45ms inflate-pop before removing the coin node!
                cb.onCoinEliminated?.(target, step.stepIndex, total);

                if (target.isValid) {
                    const ctrl = target.getComponent(CoinController);
                    if (ctrl) ctrl.isKnockingOut = true;
                    const rb = target.getComponent(RigidBody2D);
                    if (rb) rb.linearVelocity = new Vec2(0, 0);
                    Tween.stopAllByTarget(target);
                    const s0 = target.scale.x || 1;
                    tween(target)
                        .to(0.045, { scale: new Vec3(s0 * 1.42, s0 * 1.42, 1) }, { easing: 'quadOut' })
                        .call(() => {
                            if (target.isValid) {
                                target.active = false;
                                target.removeFromParent();
                                target.destroy();
                            }
                        })
                        .start();
                }
            }

            const delay = Math.max(0.06, 0.125 - idx * 0.006);
            this.scheduleOnce(() => popStep(idx + 1), delay);
        };

        this.scheduleOnce(() => popStep(0), 0.13);
    }

    protected update(dt: number): void {
        const gl = this._gl;
        if (!gl?.isValid || !gl.coinGroup?.isValid) return;
        const safeDt = Math.min(dt, 0.05);
        this._pulseTime += safeDt;

        // Keep overlay above coins
        const group = gl.coinGroup;
        if (this.node.parent === group) {
            const topIdx = group.children.length - 1;
            if (this.node.getSiblingIndex() !== topIdx) {
                this.node.setSiblingIndex(topIdx);
            }
        }

        // Update facing angles from moving coins so players steer arrows with their shots
        for (const child of group.children) {
            if (!child?.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl || ctrl.isKnockingOut) continue;
            if (child.getComponent(BombCoinMarker) || child.getComponent(FakeCoinDecoy)) continue;
            const c = child as CoinWithLink;
            if (!c.__memeLink) MemeChainLink.tagCoin(child);
            const rb = child.getComponent(RigidBody2D);
            if (rb) {
                const v = rb.linearVelocity;
                if (Math.hypot(v.x, v.y) > 1.2) {
                    c.__memeLink!.facingRad = Math.atan2(v.y, v.x);
                }
            }
        }

        if (MemeChainLink._visible) {
            this._drawArrowsAndPreviews();
        } else {
            this._overlayGfx?.clear();
        }
        this._drawActiveBeams(safeDt);
    }

    private _collectLinkables(anchor?: Node | null): {
        list: LinkableCoin[];
        nodeById: Map<number, Node>;
        anchorId: number;
    } {
        const list: LinkableCoin[] = [];
        const nodeById = new Map<number, Node>();
        let anchorId = -1;
        const group = this._gl?.coinGroup;
        if (!group?.isValid) return { list, nodeById, anchorId };

        let nextId = 0;
        for (const child of group.children) {
            if (!child?.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl || ctrl.isKnockingOut) continue;
            if (child.getComponent(BombCoinMarker) || child.getComponent(FakeCoinDecoy)) continue;
            const c = child as CoinWithLink;
            if (!c.__memeLink) MemeChainLink.tagCoin(child);
            const meta = c.__memeLink!;
            const matchKey = meta.memeId ? `m:${meta.memeId}` : `c:${meta.colorIdx}`;
            const id = nextId++;
            if (anchor && child === anchor) anchorId = id;
            nodeById.set(id, child);
            list.push({
                id,
                x: child.position.x,
                y: child.position.y,
                facingRad: meta.facingRad,
                matchKey,
                profile: meta.profile,
            });
        }
        return { list, nodeById, anchorId };
    }

    /** Draw bold hand-drawn crayon directional arrows, reach ticks, highlighter rings, & marching chain connectors. */
    private _drawArrowsAndPreviews(): void {
        const g = this._overlayGfx;
        if (!g?.isValid) return;
        g.clear();

        const { list, nodeById } = this._collectLinkables();
        if (list.length === 0) return;

        const pulse = 0.5 + 0.5 * Math.sin(this._pulseTime * 6.5);
        const linkedIds = new Set<number>();
        const drawnPairs = new Set<string>();

        // 1. Marching hand-drawn crayon connectors between currently aligned matching coins
        for (const a of list) {
            for (const b of list) {
                if (!isCoinInLinkCone(a, b, null)) continue;
                linkedIds.add(a.id);
                linkedIds.add(b.id);
                const pairKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
                if (drawnPairs.has(pairKey)) continue;
                drawnPairs.add(pairKey);

                const col = a.profile.accent;
                const marchOffset = (this._pulseTime * 48) % 24;

                // Graphite pencil under-stroke so it pops on both white paper and photo table
                g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, Math.round(135 + pulse * 70));
                g.lineWidth = 6.2;
                this._drawDashedLine(g, a.x, a.y, b.x, b.y, 13, 11, marchOffset);
                g.stroke();

                // Bright crayon top-stroke
                g.strokeColor = new Color(col.r, col.g, col.b, Math.round(210 + pulse * 45));
                g.lineWidth = 3.6;
                this._drawDashedLine(g, a.x, a.y, b.x, b.y, 13, 11, marchOffset);
                g.stroke();

                // Midpoint directional arrow chevron showing link flow
                const mx = (a.x + b.x) * 0.5;
                const my = (a.y + b.y) * 0.5;
                const ang = Math.atan2(b.y - a.y, b.x - a.x);
                const ca = Math.cos(ang);
                const sa = Math.sin(ang);
                g.fillColor = SKETCH_YELLOW;
                g.moveTo(mx + ca * 9, my + sa * 9);
                g.lineTo(mx - ca * 5 - sa * 6, my - sa * 5 + ca * 6);
                g.lineTo(mx - ca * 5 + sa * 6, my - sa * 5 - ca * 6);
                g.close();
                g.fill();
                g.strokeColor = SKETCH_INK;
                g.lineWidth = 2.0;
                g.moveTo(mx + ca * 9, my + sa * 9);
                g.lineTo(mx - ca * 5 - sa * 6, my - sa * 5 + ca * 6);
                g.lineTo(mx - ca * 5 + sa * 6, my - sa * 5 - ca * 6);
                g.close();
                g.stroke();
            }
        }

        // 2. Chunky hand-drawn directional chevron arrow(s) + live-chain highlighter ring on coins
        for (const c of list) {
            const node = nodeById.get(c.id);
            const ctrl = node?.getComponent(CoinController);
            const ut = node?.getComponent(UITransform);
            const r = ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : (this._gl?.coinRadius ?? 24);
            const dirs = c.profile.linkDirs;
            const step = (Math.PI * 2) / dirs;
            const col = c.profile.accent;
            const isLinked = linkedIds.has(c.id);

            // Pulsing wobbly crayon ring around any coin currently ready to chain-link!
            if (isLinked) {
                const ringR = r + 5 + pulse * 3.5;
                g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, 170);
                g.lineWidth = 4.6;
                g.circle(c.x, c.y, ringR);
                g.stroke();

                g.strokeColor = new Color(SKETCH_YELLOW.r, SKETCH_YELLOW.g, SKETCH_YELLOW.b, 245);
                g.lineWidth = 2.8;
                g.circle(c.x, c.y, ringR);
                g.stroke();
            }

            // Subtle pencil reach sight-line on the active shooter coin so players see its link range
            if (ctrl?.allowedOperation && !ctrl.isDragging) {
                for (let k = 0; k < dirs; k++) {
                    const ang = c.facingRad + k * step;
                    const ca = Math.cos(ang);
                    const sa = Math.sin(ang);
                    const x0 = c.x + ca * (r + 16);
                    const y0 = c.y + sa * (r + 16);
                    const x1 = c.x + ca * Math.min(c.profile.linkRange, r + 150);
                    const y1 = c.y + sa * Math.min(c.profile.linkRange, r + 150);
                    g.strokeColor = new Color(col.r, col.g, col.b, 110);
                    g.lineWidth = 2.0;
                    this._drawDashedLine(g, x0, y0, x1, y1, 7, 9, 0);
                    g.stroke();
                }
            }

            // Bold hand-drawn crayon chevron pointer(s) on the coin rim
            for (let k = 0; k < dirs; k++) {
                const ang = c.facingRad + k * step;
                const ca = Math.cos(ang);
                const sa = Math.sin(ang);
                const tipDist = r + (isLinked ? 17 : 14);
                const baseDist = r + 2;
                const wing = isLinked ? 8.5 : 7.0;

                const tipX = c.x + ca * tipDist;
                const tipY = c.y + sa * tipDist;
                const bx = c.x + ca * baseDist;
                const by = c.y + sa * baseDist;
                const wx = -sa * wing;
                const wy = ca * wing;

                g.fillColor = isLinked ? SKETCH_YELLOW : new Color(col.r, col.g, col.b, 245);
                g.moveTo(tipX, tipY);
                g.lineTo(bx + wx, by + wy);
                g.lineTo(bx - wx, by - wy);
                g.close();
                g.fill();

                g.strokeColor = SKETCH_INK;
                g.lineWidth = 2.4;
                g.moveTo(tipX, tipY);
                g.lineTo(bx + wx, by + wy);
                g.lineTo(bx - wx, by - wy);
                g.close();
                g.stroke();
            }
        }
    }

    private _drawActiveBeams(dt: number): void {
        const g = this._beamGfx;
        if (!g?.isValid) return;
        g.clear();
        if (this._activeBeams.length === 0 && this._starbursts.length === 0 && this._confetti.length === 0) return;

        // 1. Thick jagged comic-book pencil & crayon lightning beams
        for (let i = this._activeBeams.length - 1; i >= 0; i--) {
            const b = this._activeBeams[i];
            b.ttl -= dt;
            if (b.ttl <= 0) {
                this._activeBeams.splice(i, 1);
                continue;
            }
            const t = b.ttl / b.maxTtl;
            const dx = b.x1 - b.x0;
            const dy = b.y1 - b.y0;
            const len = Math.max(1, Math.hypot(dx, dy));
            const nx = -dy / len;
            const ny = dx / len;
            const segs = Math.max(3, Math.min(9, Math.round(len / 40)));

            // Graphite comic ink outer stroke
            g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, Math.round(230 * t));
            g.lineWidth = 10 * t + 3;
            g.moveTo(b.x0, b.y0);
            for (let s = 1; s < segs; s++) {
                const f = s / segs;
                const zig = ((s % 2 === 0 ? 1 : -1) * (10 + Math.sin(this._pulseTime * 34 + s) * 4));
                g.lineTo(b.x0 + dx * f + nx * zig, b.y0 + dy * f + ny * zig);
            }
            g.lineTo(b.x1, b.y1);
            g.stroke();

            // Vibrant crayon fill bolt
            g.strokeColor = new Color(b.color.r, b.color.g, b.color.b, Math.round(255 * t));
            g.lineWidth = 6 * t + 1.5;
            g.moveTo(b.x0, b.y0);
            for (let s = 1; s < segs; s++) {
                const f = s / segs;
                const zig = ((s % 2 === 0 ? 1 : -1) * (10 + Math.sin(this._pulseTime * 34 + s) * 4));
                g.lineTo(b.x0 + dx * f + nx * zig, b.y0 + dy * f + ny * zig);
            }
            g.lineTo(b.x1, b.y1);
            g.stroke();

            // Sketchbook cream center highlight
            g.strokeColor = new Color(255, 252, 236, Math.round(240 * t));
            g.lineWidth = 2.2 * t + 0.8;
            g.moveTo(b.x0, b.y0);
            for (let s = 1; s < segs; s++) {
                const f = s / segs;
                const zig = ((s % 2 === 0 ? 1 : -1) * 5);
                g.lineTo(b.x0 + dx * f + nx * zig, b.y0 + dy * f + ny * zig);
            }
            g.lineTo(b.x1, b.y1);
            g.stroke();
        }

        // 2. Hand-drawn spiky comic starbursts ("BAM!" / "POP!")
        for (let i = this._starbursts.length - 1; i >= 0; i--) {
            const sb = this._starbursts[i];
            sb.ttl -= dt;
            if (sb.ttl <= 0) {
                this._starbursts.splice(i, 1);
                continue;
            }
            const progress = 1 - sb.ttl / sb.maxTtl;
            const alpha = Math.round(255 * (1 - progress * progress));
            const scale = 0.55 + progress * 0.95;
            const spikes = 10;

            g.fillColor = new Color(sb.color.r, sb.color.g, sb.color.b, alpha);
            for (let k = 0; k < spikes * 2; k++) {
                const a = (k / (spikes * 2)) * Math.PI * 2 + sb.seed * 0.17;
                const rad = (k % 2 === 0 ? sb.r : sb.r * 0.46) * scale * (0.9 + ((sb.seed + k * 13) % 7) * 0.03);
                const px = sb.x + Math.cos(a) * rad;
                const py = sb.y + Math.sin(a) * rad;
                if (k === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.close();
            g.fill();

            g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, alpha);
            g.lineWidth = 2.6;
            for (let k = 0; k < spikes * 2; k++) {
                const a = (k / (spikes * 2)) * Math.PI * 2 + sb.seed * 0.17;
                const rad = (k % 2 === 0 ? sb.r : sb.r * 0.46) * scale * (0.9 + ((sb.seed + k * 13) % 7) * 0.03);
                const px = sb.x + Math.cos(a) * rad;
                const py = sb.y + Math.sin(a) * rad;
                if (k === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.close();
            g.stroke();
        }

        // 3. Flying hand-drawn crayon confetti strokes
        for (let i = this._confetti.length - 1; i >= 0; i--) {
            const p = this._confetti[i];
            p.ttl -= dt;
            if (p.ttl <= 0) {
                this._confetti.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vx *= 0.93;
            p.vy *= 0.93;
            p.ang += p.vAng * dt;
            const alpha = Math.round(255 * (p.ttl / p.maxTtl));
            const ca = Math.cos(p.ang);
            const sa = Math.sin(p.ang);

            g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, alpha);
            g.lineWidth = 5.4;
            g.moveTo(p.x - ca * p.len, p.y - sa * p.len);
            g.lineTo(p.x + ca * p.len, p.y + sa * p.len);
            g.stroke();

            g.strokeColor = new Color(p.color.r, p.color.g, p.color.b, alpha);
            g.lineWidth = 3.2;
            g.moveTo(p.x - ca * p.len, p.y - sa * p.len);
            g.lineTo(p.x + ca * p.len, p.y + sa * p.len);
            g.stroke();
        }
    }

    private _spawnCrayonConfetti(x: number, y: number, primary: Color, count: number): void {
        const palette = [primary, SKETCH_YELLOW, SKETCH_RED, SKETCH_PAPER];
        for (let i = 0; i < count; i++) {
            const ang = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
            const spd = 160 + Math.random() * 260;
            this._confetti.push({
                x, y,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd,
                ang: Math.random() * Math.PI * 2,
                vAng: (Math.random() - 0.5) * 14,
                len: 6 + Math.random() * 7,
                color: palette[i % palette.length],
                ttl: 0.42 + Math.random() * 0.22,
                maxTtl: 0.64,
            });
        }
    }

    /** Crooked hand-drawn comic paper stamp ("POP ×2!", "CRAZY ×5!") — pure sketchbook style, zero neon slop. */
    private _spawnComicStamp(
        parent: Node,
        x: number,
        y: number,
        text: string,
        crayonColor: Color,
        big: boolean,
    ): void {
        if (!parent?.isValid) return;
        const stamp = new Node('ChainComicStamp');
        stamp.layer = parent.layer;
        parent.addChild(stamp);
        const w = Math.max(big ? 210 : 144, text.length * (big ? 15 : 12) + 28);
        const h = big ? 48 : 38;
        stamp.addComponent(UITransform).setContentSize(w, h);
        stamp.setPosition(x, y, 0);
        stamp.angle = (Math.random() - 0.5) * 12;

        const g = stamp.addComponent(Graphics);
        SketchDraw.box(g, -w / 2, -h / 2, w, h, crayonColor, Math.round(Math.abs(x + y) + text.length * 19), {
            paperBase: false,
            scribbleDensity: 8,
            inkWidth: 2.6,
            wobble: 2.4,
        });

        const ln = new Node('Txt');
        ln.layer = stamp.layer;
        stamp.addChild(ln);
        ln.addComponent(UITransform).setContentSize(w - 10, h);
        const lbl = ln.addComponent(Label);
        lbl.fontSize = big ? 24 : 19;
        lbl.lineHeight = h;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.overflow = Label.Overflow.SHRINK;
        SketchDraw.styleLabel(lbl, true);
        lbl.string = text;

        const op = stamp.addComponent(UIOpacity);
        op.opacity = 255;
        stamp.setScale(0.35, 0.35, 1);

        tween(stamp)
            .to(0.10, { scale: new Vec3(1.18, 1.18, 1) }, { easing: 'backOut' })
            .to(0.08, { scale: new Vec3(1.0, 1.0, 1) })
            .to(big ? 0.65 : 0.45, { position: new Vec3(x, y + (big ? 44 : 32), 0) }, { easing: 'quadOut' })
            .call(() => {
                if (stamp.isValid) stamp.destroy();
            })
            .start();
        tween(op)
            .delay(big ? 0.48 : 0.32)
            .to(0.24, { opacity: 0 })
            .start();
    }

    private _drawDashedLine(
        g: Graphics,
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        dash: number,
        gap: number,
        offset = 0,
    ): void {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 1) return;
        const ux = dx / len;
        const uy = dy / len;
        const period = dash + gap;
        let d = (offset % period) - period;
        while (d < len) {
            const start = Math.max(0, d);
            const end = Math.min(len, d + dash);
            if (end > start) {
                g.moveTo(x0 + ux * start, y0 + uy * start);
                g.lineTo(x0 + ux * end, y0 + uy * end);
            }
            d += period;
        }
    }
}
