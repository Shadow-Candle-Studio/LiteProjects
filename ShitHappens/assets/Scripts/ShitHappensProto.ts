import {
    _decorator,
    Camera,
    Canvas,
    Color,
    Component,
    Director,
    director,
    EventMouse,
    EventTouch,
    Graphics,
    Input,
    input,
    Label,
    Layers,
    Node,
    UITransform,
    view,
} from 'cc';

import type { Pool } from './core/pool';
import type { Intestine } from './core/tube';
import { World, PROFILES, spineAt, makeWorld } from './core/world';
import { buildChunk } from './core/chunk';
import { convexHull, inflateHull } from './core/geom';

const { ccclass } = _decorator;

/* ------------------------------------------------------------------ */
/* 配色（锈湖风：复古纸张 + 低饱和）                                    */
/* ------------------------------------------------------------------ */
const PAPER = new Color(242, 232, 213, 255);
const TUBE_FILL = new Color(216, 200, 170, 255);
const TUBE_EDGE = new Color(122, 106, 82, 255);
const WATER_FILL = new Color(120, 175, 195, 96);
const HULL_EDGE = new Color(48, 34, 22, 255);
const INK = new Color(70, 58, 42, 255);
const EDGE_LINE = new Color(84, 64, 44, 150);
const EDGE_HOT = new Color(200, 60, 40, 255);
const BTN_IDLE = new Color(206, 190, 160, 255);
const BTN_HOT = new Color(198, 118, 92, 255);
const BTN_EDGE = new Color(122, 106, 82, 255);
const HAND_UP = new Color(214, 182, 158, 255);
const HAND_DOWN = new Color(198, 118, 92, 255);
const HAND_EDGE = new Color(120, 72, 52, 255);
const HAND_RING = new Color(160, 110, 80, 90);
const STATE_COLOR: Record<string, Color> = {
    SOLID: new Color(107, 75, 42, 255),
    SEMI: new Color(150, 110, 62, 255),
    LIQUID: new Color(176, 150, 96, 255),
};
const WET_TINT = new Color(96, 128, 148, 255);
const BELLY_FILL = new Color(233, 221, 200, 255);
const BELLY_WALL = new Color(150, 128, 100, 255);
const OPENING_MARK = new Color(120, 150, 110, 255);

/** 固定步长：和原型验证过的一致 */
const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 3;
/** 世界纵向跨度（肚子 y ∈ [-8.0, 9.2]，留余量） */
const WORLD_SPAN_Y = 18.4;
const WORLD_CENTER_Y = 0.25;

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mixColor(out: Color, a: Color, b: Color, t: number): Color {
    const k = clamp01(t);
    out.r = Math.round(a.r + (b.r - a.r) * k);
    out.g = Math.round(a.g + (b.g - a.g) * k);
    out.b = Math.round(a.b + (b.b - a.b) * k);
    out.a = Math.round(a.a + (b.a - a.a) * k);
    return out;
}

/**
 * 《Help! Shit Happens!》2D 软体物理白盒原型。
 *
 * 肠道是一条受重力的物理链（会自己下垂），手形光标可以抓住内壁/外壁
 * 朝任意方向施力 —— 整根管子跟着形变。
 *
 *   core/   纯 TS 物理核心（零 cc 依赖，权威实现在 proto-core/src）
 *   this    视图层：Canvas + 正交相机 + Graphics 白盒绘制 + 鼠标/触摸输入
 */
@ccclass('ShitHappensProto')
export class ShitHappensProto extends Component {
    /* ---------------- 渲染节点（运行时创建） ---------------- */
    private canvasNode: Node | null = null;
    private bellyG: Graphics | null = null;
    private waterG: Graphics | null = null;
    private tubeG: Graphics | null = null;
    private bodyG: Graphics | null = null;
    private handG: Graphics | null = null;
    private btnG: Graphics | null = null;
    private hudLabel: Label | null = null;
    private btnLabel: Label | null = null;

    /* ---------------- 模拟 ---------------- */
    private world: World | null = null;
    private pool: Pool | null = null;
    private tube: Intestine | null = null;

    /* ---------------- 视图参数 ---------------- */
    private scale = 60;
    private viewW = 750;
    private viewH = 1334;

    /* ---------------- 玩法状态 ---------------- */
    private pushing = false;
    private grabbing = false;
    /** 指针的世界坐标 */
    private pointerX = 0;
    private pointerY = 0;
    private pointerOnScreen = false;
    private stamina = 1;
    private sphincter = 0;
    private acc = 0;
    private wave = 1;
    private needsReset = false;
    private resetTimer = 0;

    /* ---------------- 复用的绘制缓冲（避免每帧分配） ---------------- */
    private wallL: number[] = [];
    private wallR: number[] = [];
    private hullPts: Array<[number, number]> = [];
    private tmpColor = new Color();

    /* ================================================================ */
    /* 生命周期                                                          */
    /* ================================================================ */

    onLoad(): void {
        this.buildView();
    }

    start(): void {
        this.buildSim();
    }

    onDestroy(): void {
        input.off(Input.EventType.TOUCH_START, this.onTouchStart, this);
        input.off(Input.EventType.TOUCH_MOVE, this.onTouchMove, this);
        input.off(Input.EventType.TOUCH_END, this.onTouchEnd, this);
        input.off(Input.EventType.TOUCH_CANCEL, this.onTouchEnd, this);
        input.off(Input.EventType.MOUSE_DOWN, this.onMouseDown, this);
        input.off(Input.EventType.MOUSE_MOVE, this.onMouseMove, this);
        input.off(Input.EventType.MOUSE_UP, this.onMouseUp, this);
        if (this.canvasNode && this.canvasNode.isValid) {
            this.canvasNode.destroy();
        }
    }

    /* ================================================================ */
    /* 视图构建                                                          */
    /* ================================================================ */

    private buildView(): void {
        const scene = this.node.scene;
        if (!scene) {
            console.error('[ShitHappens] 组件所在节点不在场景里');
            return;
        }

        const size = view.getVisibleSize();
        this.viewW = size.width;
        this.viewH = size.height;

        /* --- Canvas（先建好相机再入场景，避免 Canvas.onEnable 时还没有相机） --- */
        const canvasNode = new Node('Canvas');
        canvasNode.layer = Layers.Enum.UI_2D;
        canvasNode.addComponent(UITransform);
        const canvasComp = canvasNode.addComponent(Canvas);
        this.canvasNode = canvasNode;

        /* --- 正交 UI 相机 --- */
        const camNode = new Node('UICamera');
        camNode.layer = Layers.Enum.UI_2D;
        camNode.setPosition(0, 0, 1000);
        canvasNode.addChild(camNode);
        const cam = camNode.addComponent(Camera);
        cam.projection = Camera.ProjectionType.ORTHO;
        cam.orthoHeight = this.viewH * 0.5;
        cam.near = 1;
        cam.far = 2000;
        cam.clearFlags = Camera.ClearFlag.SOLID_COLOR;
        cam.clearColor = PAPER;
        cam.visibility = Layers.Enum.UI_2D;
        cam.priority = 0;
        canvasComp.cameraComponent = cam;

        scene.addChild(canvasNode);

        /* --- 绘制层（兄弟顺序 = 绘制顺序） --- */
        this.bellyG = this.makeGfxLayer(canvasNode, 'Belly');
        this.waterG = this.makeGfxLayer(canvasNode, 'Water');
        this.tubeG = this.makeGfxLayer(canvasNode, 'Tube');
        this.bodyG = this.makeGfxLayer(canvasNode, 'Body');
        this.handG = this.makeGfxLayer(canvasNode, 'Hand');
        this.btnG = this.makeGfxLayer(canvasNode, 'PushButton');

        /* --- HUD 文本 --- */
        this.hudLabel = this.makeLabel(canvasNode, 'HudText', 20, 27);
        this.hudLabel.node
            .getComponent(UITransform)!
            .setAnchorPoint(0, 1);
        this.hudLabel.node.setPosition(-this.viewW * 0.5 + 22, this.viewH * 0.5 - 20, 0);

        this.btnLabel = this.makeLabel(canvasNode, 'PushText', 24, 30);
        this.btnLabel.node.setPosition(0, this.buttonCenterY(), 0);
        this.btnLabel.horizontalAlign = Label.HorizontalAlign.CENTER;
        this.btnLabel.string = '按 住 用 力';

        /* --- 输入：触摸 + 鼠标都接 --- */
        input.on(Input.EventType.TOUCH_START, this.onTouchStart, this);
        input.on(Input.EventType.TOUCH_MOVE, this.onTouchMove, this);
        input.on(Input.EventType.TOUCH_END, this.onTouchEnd, this);
        input.on(Input.EventType.TOUCH_CANCEL, this.onTouchEnd, this);
        input.on(Input.EventType.MOUSE_DOWN, this.onMouseDown, this);
        input.on(Input.EventType.MOUSE_MOVE, this.onMouseMove, this);
        input.on(Input.EventType.MOUSE_UP, this.onMouseUp, this);

        this.updateViewScale();
    }

    private makeGfxLayer(parent: Node, name: string): Graphics {
        const n = new Node(name);
        n.layer = Layers.Enum.UI_2D;
        parent.addChild(n);
        n.addComponent(UITransform);
        return n.addComponent(Graphics);
    }

    private makeLabel(parent: Node, name: string, fontSize: number, lineHeight: number): Label {
        const n = new Node(name);
        n.layer = Layers.Enum.UI_2D;
        parent.addChild(n);
        n.addComponent(UITransform);
        const label = n.addComponent(Label);
        label.fontSize = fontSize;
        label.lineHeight = lineHeight;
        label.color = INK;
        label.horizontalAlign = Label.HorizontalAlign.LEFT;
        label.verticalAlign = Label.VerticalAlign.TOP;
        return label;
    }

    /** 世界单位 → 屏幕像素的比例因子；顺带处理窗口尺寸变化 */
    private updateViewScale(): boolean {
        const size = view.getVisibleSize();
        if (!(size.width > 0) || !(size.height > 0)) return false;

        const changed = size.width !== this.viewW || size.height !== this.viewH;
        this.viewW = size.width;
        this.viewH = size.height;

        const scaleFromHeight = (this.viewH * 0.72) / WORLD_SPAN_Y;
        const scaleFromWidth = (this.viewW * 0.84) / 12.6;
        this.scale = Math.min(scaleFromHeight, scaleFromWidth);

        if (changed) this.layoutHud();
        return true;
    }

    private layoutHud(): void {
        if (this.hudLabel && this.hudLabel.node.isValid) {
            this.hudLabel.node.setPosition(-this.viewW * 0.5 + 22, this.viewH * 0.5 - 20, 0);
        }
        if (this.btnLabel && this.btnLabel.node.isValid) {
            this.btnLabel.node.setPosition(0, this.buttonCenterY(), 0);
        }
    }

    private buttonCenterY(): number {
        return -this.viewH * 0.5 + this.viewH * 0.1;
    }

    private buttonRect(): { x: number; y: number; w: number; h: number } {
        const w = this.viewW * 0.62;
        const h = this.viewH * 0.13;
        return { x: -w * 0.5, y: this.buttonCenterY() - h * 0.5, w, h };
    }

    /* ================================================================ */
    /* 模拟构建                                                          */
    /* ================================================================ */

    private buildSim(): void {
        const built = makeWorld(4096, 16384);
        const world = built.world;
        const pool = built.pool;
        const tube = built.tube;

        this.stamina = 1;
        this.sphincter = 0;
        this.needsReset = false;
        this.resetTimer = 0;
        this.grabbing = false;
        this.pushing = false;

        this.world = world;
        this.pool = pool;
        this.tube = tube;

        // 两处收窄：耻骨直肠肌一直开着；括约肌只在「用力」时松开
        tube.pinchOpen = 1;
        tube.sphincterOpen = 0;

        // 沿管道中心线摆 4 块便便（管径只有 0.8，块也跟着缩小）
        const layout: Array<{ t: number; key: 'SOLID' | 'SEMI' }> = [
            { t: 0.12, key: 'SOLID' },
            { t: 0.33, key: 'SEMI' },
            { t: 0.54, key: 'SOLID' },
            { t: 0.74, key: 'SEMI' },
        ];
        for (const item of layout) {
            const at = spineAt(pool, tube, item.t);
            world.addChunk(
                buildChunk(pool, world.cons, {
                    cx: at[0],
                    cy: at[1],
                    cols: 3,
                    rows: 3,
                    spacing: 0.42,
                    particleRadius: 0.21,
                    profile: PROFILES[item.key],
                }),
            );
        }

        // 水洼：放在最下面，只泡到出口那一段
        world.water = { x: 0, y: -5.8, rx: 2.8, ry: 1.4, rate: 0.5 };
    }

    /* ================================================================ */
    /* 输入                                                              */
    /* ================================================================ */

    /** 屏幕 UI 坐标 → 世界坐标 */
    private toWorld(uiX: number, uiY: number): { x: number; y: number } {
        const sx = uiX - this.viewW * 0.5;
        const sy = uiY - this.viewH * 0.5;
        return {
            x: sx / this.scale,
            y: sy / this.scale + WORLD_CENTER_Y,
        };
    }

    private inPushZone(uiY: number): boolean {
        return uiY < this.viewH * 0.22;
    }

    private onPointerDown(uiX: number, uiY: number): void {
        if (this.inPushZone(uiY)) {
            this.pushing = true;
            return;
        }
        const w = this.toWorld(uiX, uiY);
        this.pointerX = w.x;
        this.pointerY = w.y;
        this.pointerOnScreen = true;
        if (this.world) {
            this.world.grabAt(w.x, w.y);
            this.grabbing = true;
        }
    }

    private onPointerMove(uiX: number, uiY: number): void {
        const w = this.toWorld(uiX, uiY);
        this.pointerX = w.x;
        this.pointerY = w.y;
        this.pointerOnScreen = true;
        if (this.grabbing && this.world) {
            this.world.hand.x = w.x;
            this.world.hand.y = w.y;
        }
    }

    private onPointerUp(): void {
        if (this.grabbing && this.world) {
            this.world.releaseHand();
        }
        this.grabbing = false;
        this.pushing = false;
    }

    private onTouchStart(e: EventTouch): void {
        const ui = e.getUILocation();
        this.onPointerDown(ui.x, ui.y);
    }

    private onTouchMove(e: EventTouch): void {
        const ui = e.getUILocation();
        this.onPointerMove(ui.x, ui.y);
    }

    private onTouchEnd(): void {
        this.onPointerUp();
    }

    private onMouseDown(e: EventMouse): void {
        const ui = e.getUILocation();
        this.onPointerDown(ui.x, ui.y);
    }

    private onMouseMove(e: EventMouse): void {
        const ui = e.getUILocation();
        this.onPointerMove(ui.x, ui.y);
    }

    private onMouseUp(): void {
        this.onPointerUp();
    }

    /* ================================================================ */
    /* 主循环                                                            */
    /* ================================================================ */

    update(dt: number): void {
        if (!this.world) return;

        this.acc += dt;
        let steps = 0;
        while (this.acc >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
            this.applyGameplayFraming(FIXED_DT);
            this.world.step(FIXED_DT);
            this.tickStamina(FIXED_DT);
            this.acc -= FIXED_DT;
            steps++;
        }
        if (steps >= MAX_STEPS_PER_FRAME) this.acc = 0;

        this.tickWave(dt);
        this.draw();
    }

    /** 把玩法状态（括约肌开合等）同步给模拟 */
    private applyGameplayFraming(dt: number): void {
        const tube = this.tube;
        const world = this.world;
        if (!tube || !world) return;

        // 括约肌：用力时松开
        const want = this.pushing ? 1 : 0;
        const k = dt > 0 ? 1 - Math.exp(-6 * dt) : 1;
        this.sphincter += (want - this.sphincter) * k;
        tube.sphincterOpen = this.sphincter;
        tube.pinchOpen = 1;

        world.push = this.pushing ? 1 : 0;
    }

    private tickStamina(dt: number): void {
        if (this.pushing) {
            this.stamina -= 0.14 * dt;
        } else {
            this.stamina += 0.06 * dt;
        }
        if (this.stamina <= 0) {
            this.stamina = 0;
            this.needsReset = true;
        } else if (this.stamina > 1) {
            this.stamina = 1;
        }
    }

    private tickWave(dt: number): void {
        if (this.needsReset) {
            this.resetTimer += dt;
            if (this.resetTimer > 0.7) this.buildSim();
            return;
        }
        const world = this.world;
        if (!world) return;
        if (world.aliveChunks.length === 0) {
            this.resetTimer += dt;
            if (this.resetTimer > 0.9) {
                this.wave++;
                this.buildSim();
            }
        } else {
            this.resetTimer = 0;
        }
    }

    /* ================================================================ */
    /* 绘制                                                              */
    /* ================================================================ */

    private wx(x: number): number {
        return x * this.scale;
    }

    private wy(y: number): number {
        return (y - WORLD_CENTER_Y) * this.scale;
    }

    private draw(): void {
        this.updateViewScale();
        this.drawBelly();
        this.drawWater();
        this.drawTube();
        this.drawBodies();
        this.drawHand();
        this.drawButton();
        this.drawHud();
    }

    /** 肚子（容器）：内部填色 + 圆角矩形墙（A/B 开口处断开）+ 开口标记 */
    private drawBelly(): void {
        const g = this.bellyG;
        const world = this.world;
        if (!g || !world || !world.belly) return;
        const belly = world.belly;

        g.clear();

        const x0 = this.wx(belly.cx - belly.hw);
        const x1 = this.wx(belly.cx + belly.hw);
        const yBottom = this.wy(belly.cy - belly.hh);
        const yTop = this.wy(belly.cy + belly.hh);

        g.fillColor = BELLY_FILL;
        g.roundRect(x0, yBottom, x1 - x0, yTop - yBottom, belly.corner * this.scale);
        g.fill();

        g.strokeColor = BELLY_WALL;
        g.lineWidth = 6;
        const runs = belly.outline(0.25);
        for (const run of runs) {
            if (run.length < 4) continue;
            g.moveTo(this.wx(run[0]!), this.wy(run[1]!));
            for (let i = 2; i < run.length; i += 2) {
                g.lineTo(this.wx(run[i]!), this.wy(run[i + 1]!));
            }
            g.stroke();
        }

        g.fillColor = OPENING_MARK;
        for (const o of belly.openings) {
            g.circle(this.wx(o.x), this.wy(o.y), 0.16 * this.scale);
            g.fill();
        }
    }

    private drawWater(): void {
        const g = this.waterG;
        const world = this.world;
        if (!g || !world || !world.water) return;
        const w = world.water;
        g.clear();
        g.fillColor = WATER_FILL;
        g.ellipse(this.wx(w.x), this.wy(w.y), w.rx * this.scale, w.ry * this.scale);
        g.fill();
    }

    private drawTube(): void {
        const g = this.tubeG;
        const tube = this.tube;
        const pool = this.pool;
        if (!g || !tube || !pool) return;

        const n = tube.spine.length;
        const L = this.wallL;
        const R = this.wallR;
        L.length = 0;
        R.length = 0;

        for (let i = 0; i < n; i++) {
            const i0 = i > 0 ? i - 1 : 0;
            const i1 = i < n - 1 ? i + 1 : n - 1;
            const a = tube.spine[i0]!;
            const b = tube.spine[i1]!;
            let tx = pool.px[b]! - pool.px[a]!;
            let ty = pool.py[b]! - pool.py[a]!;
            const len = Math.hypot(tx, ty) || 1e-9;
            tx /= len;
            ty /= len;
            const nx = -ty;
            const ny = tx;
            const si = tube.spine[i]!;
            const r = tube.radiusAtRadiusIndex(i);
            const cx = pool.px[si]!;
            const cy = pool.py[si]!;
            L.push(this.wx(cx + nx * r), this.wy(cy + ny * r));
            R.push(this.wx(cx - nx * r), this.wy(cy - ny * r));
        }

        g.clear();

        g.fillColor = TUBE_FILL;
        g.moveTo(L[0]!, L[1]!);
        for (let i = 1; i < n; i++) g.lineTo(L[i * 2]!, L[i * 2 + 1]!);
        for (let i = n - 1; i >= 0; i--) g.lineTo(R[i * 2]!, R[i * 2 + 1]!);
        g.close();
        g.fill();

        g.strokeColor = TUBE_EDGE;
        g.lineWidth = 4;
        this.strokePolyline(g, L, n);
        this.strokePolyline(g, R, n);
    }

    private strokePolyline(g: Graphics, pts: number[], count: number): void {
        if (count < 2) return;
        g.moveTo(pts[0]!, pts[1]!);
        for (let i = 1; i < count; i++) g.lineTo(pts[i * 2]!, pts[i * 2 + 1]!);
        g.stroke();
    }

    private drawBodies(): void {
        const g = this.bodyG;
        const world = this.world;
        const pool = this.pool;
        if (!g || !world || !pool) return;

        g.clear();
        const chunks = world.aliveChunks;
        const hullRadius = 0.30 * this.scale;

        for (const c of chunks) {
            const pts = this.hullPts;
            pts.length = 0;
            for (const pi of c.parts) {
                pts.push([this.wx(pool.px[pi]!), this.wy(pool.py[pi]!)]);
            }
            const hull = inflateHull(convexHull(pts), hullRadius);
            if (hull.length < 3) continue;

            const base = STATE_COLOR[c.profile.state] ?? STATE_COLOR.SEMI!;
            const col = mixColor(this.tmpColor, base, WET_TINT, c.avgWet * 0.85);
            g.fillColor = col;
            g.moveTo(hull[0]![0], hull[0]![1]);
            for (let i = 1; i < hull.length; i++) g.lineTo(hull[i]![0], hull[i]![1]);
            g.close();
            g.fill();

            g.strokeColor = HULL_EDGE;
            g.lineWidth = 2;
            g.moveTo(hull[0]![0], hull[0]![1]);
            for (let i = 1; i < hull.length; i++) g.lineTo(hull[i]![0], hull[i]![1]);
            g.close();
            g.stroke();
        }

        g.strokeColor = EDGE_LINE;
        g.lineWidth = 1;
        let any = false;
        for (const c of chunks) {
            for (const ci of c.cons) {
                if (world.cons.alive[ci] === 0) continue;
                const a = world.cons.a[ci]!;
                const b = world.cons.b[ci]!;
                g.moveTo(this.wx(pool.px[a]!), this.wy(pool.py[a]!));
                g.lineTo(this.wx(pool.px[b]!), this.wy(pool.py[b]!));
                any = true;
            }
        }
        if (any) g.stroke();

        g.strokeColor = EDGE_HOT;
        g.lineWidth = 2;
        any = false;
        for (const c of chunks) {
            const threshold = Math.max(0.02, c.brittle * 0.55);
            for (const ci of c.cons) {
                if (world.cons.alive[ci] === 0) continue;
                if (world.cons.strain[ci]! < threshold) continue;
                const a = world.cons.a[ci]!;
                const b = world.cons.b[ci]!;
                g.moveTo(this.wx(pool.px[a]!), this.wy(pool.py[a]!));
                g.lineTo(this.wx(pool.px[b]!), this.wy(pool.py[b]!));
                any = true;
            }
        }
        if (any) g.stroke();
    }

    /** 手形光标：手掌 + 四指 + 拇指；按下时变色并显示抓取范围 */
    private drawHand(): void {
        const g = this.handG;
        if (!g) return;
        g.clear();
        if (!this.pointerOnScreen) return;

        const x = this.wx(this.pointerX);
        const y = this.wy(this.pointerY);
        const down = this.grabbing;
        const body = down ? HAND_DOWN : HAND_UP;

        if (down && this.world) {
            g.strokeColor = HAND_RING;
            g.lineWidth = 2;
            g.circle(x, y, this.world.hand.radius * this.scale);
            g.stroke();
        }

        // 手指（先画，压在手掌下面）
        g.strokeColor = body;
        g.lineWidth = 9;
        g.lineCap = Graphics.LineCap.ROUND;
        const fingers: Array<[number, number, number, number]> = [
            [-13, 6, -17, 30],
            [-4, 9, -5, 38],
            [5, 9, 6, 38],
            [13, 6, 18, 30],
        ];
        for (const [x0, y0, x1, y1] of fingers) {
            g.moveTo(x + x0, y + y0);
            g.lineTo(x + x1, y + y1);
            g.stroke();
        }
        // 拇指
        g.moveTo(x - 15, y - 4);
        g.lineTo(x - 28, y + 12);
        g.stroke();

        // 手掌
        g.fillColor = body;
        g.circle(x, y, 16);
        g.fill();
        g.strokeColor = HAND_EDGE;
        g.lineWidth = 2;
        g.circle(x, y, 16);
        g.stroke();
    }

    private drawButton(): void {
        const g = this.btnG;
        if (!g) return;
        const r = this.buttonRect();
        g.clear();
        g.fillColor = this.pushing ? BTN_HOT : BTN_IDLE;
        g.roundRect(r.x, r.y, r.w, r.h, 18);
        g.fill();
        g.strokeColor = BTN_EDGE;
        g.lineWidth = 3;
        g.roundRect(r.x, r.y, r.w, r.h, 18);
        g.stroke();
    }

    private drawHud(): void {
        const label = this.hudLabel;
        const world = this.world;
        const tube = this.tube;
        const pool = this.pool;
        if (!label || !world || !tube || !pool) return;

        const angle = tube.rectalAngleDeg(pool);
        const held = world.aliveChunks.length;
        const filled = Math.round(this.stamina * 10);
        const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);

        label.string =
            `第 ${this.wave} 位病患\n` +
            `直肠夹角  ${angle.toFixed(0)}°\n` +
            `体内粪便  ${held} 块   断裂 ${world.events.length} 次   已排出 ${world.passed}\n` +
            `体力      ${bar} ${(this.stamina * 100).toFixed(0)}%\n` +
            `\n` +
            `· 按住肠壁或肠腔里拖动 = 拉肠子\n` +
            `· 按住下方按钮 = 用力`;

        if (this.btnLabel) {
            this.btnLabel.string = this.pushing ? '用 力 中 …' : '按 住 用 力';
        }
    }
}

/* ------------------------------------------------------------------ */
/* 兜底自引导                                                          */
/* ------------------------------------------------------------------ */
/**
 * 如果场景里没有挂这个组件（比如场景文件被重建、或者你新建了空场景来试），
 * 这里会在场景启动后自动补一个，保证原型总能跑起来。
 *
 * 判定条件刻意做得保守：
 *  - 场景里已经有这个组件  → 说明正常挂载了，什么都不做
 *  - 场景里已经有 Canvas   → 说明这已经是别的游戏场景，不插手
 *
 * 也就是说只有「光秃秃的场景」才会被自动接管。它只是保险，不是主路径。
 */
director.on(Director.EVENT_AFTER_SCENE_LAUNCH, () => {
    const scene = director.getScene();
    if (!scene) return;
    if (scene.getComponentsInChildren(ShitHappensProto).length > 0) return;
    if (scene.getComponentsInChildren(Canvas).length > 0) return;

    console.warn('[ShitHappens] 场景里没有挂 ShitHappensProto，已自动补一个');
    const bootNode = new Node('ShitHappensProto (auto)');
    scene.addChild(bootNode);
    bootNode.addComponent(ShitHappensProto);
});
