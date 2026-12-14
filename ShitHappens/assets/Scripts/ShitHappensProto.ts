import {
    _decorator,
    Camera,
    Canvas,
    Color,
    Component,
    Director,
    director,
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
const STATE_COLOR: Record<string, Color> = {
    SOLID: new Color(107, 75, 42, 255),
    SEMI: new Color(150, 110, 62, 255),
    LIQUID: new Color(176, 150, 96, 255),
};
const WET_TINT = new Color(96, 128, 148, 255);

/** 固定步长：和原型验证过的一致 */
const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 3;
/** 世界纵向跨度（入口 9.5 → 肛门 -7，留余量） */
const WORLD_SPAN_Y = 18.0;
const WORLD_CENTER_Y = 1.25;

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
 * 全部节点在运行时构建，场景里只需要挂这一个组件 —— 不用任何美术资源、
 * 不用材质、不用贴图，所以在微信小游戏那种 4MB 首包下也不占体积。
 *
 *   core/   纯 TS 物理核心（零 cc 依赖，权威实现在 proto-core/src）
 *   this    视图层：Canvas + 正交相机 + Graphics 白盒绘制 + 触摸输入
 */
@ccclass('ShitHappensProto')
export class ShitHappensProto extends Component {
    /* ---------------- 渲染节点（运行时创建） ---------------- */
    private canvasNode: Node | null = null;
    private waterG: Graphics | null = null;
    private tubeG: Graphics | null = null;
    private bodyG: Graphics | null = null;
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
    /** 姿势弯曲度：0 = 挺直（通畅），0.55 = 严重前屈 */
    private bend = 0.55;
    private pushing = false;
    private dragging = false;
    private dragStartY = 0;
    private dragStartBend = 0.55;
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

        // 全部接好之后再入场景
        scene.addChild(canvasNode);

        /* --- 绘制层（兄弟顺序 = 绘制顺序） --- */
        this.waterG = this.makeGfxLayer(canvasNode, 'Water');
        this.tubeG = this.makeGfxLayer(canvasNode, 'Tube');
        this.bodyG = this.makeGfxLayer(canvasNode, 'Body');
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

        /* --- 触摸：用全局输入，不依赖 UI 命中测试 --- */
        input.on(Input.EventType.TOUCH_START, this.onTouchStart, this);
        input.on(Input.EventType.TOUCH_MOVE, this.onTouchMove, this);
        input.on(Input.EventType.TOUCH_END, this.onTouchEnd, this);
        input.on(Input.EventType.TOUCH_CANCEL, this.onTouchEnd, this);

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
        // 极端情况下（刚启动/窗口最小化）可能拿到非正数，忽略这一次
        if (!(size.width > 0) || !(size.height > 0)) return false;

        const changed = size.width !== this.viewW || size.height !== this.viewH;
        this.viewW = size.width;
        this.viewH = size.height;

        const scaleFromHeight = (this.viewH * 0.92) / WORLD_SPAN_Y;
        const scaleFromWidth = (this.viewW * 0.72) / 6.0;
        this.scale = Math.min(scaleFromHeight, scaleFromWidth);

        if (changed) this.layoutHud();
        return true;
    }

    /** 把 HUD / 按钮贴回屏幕边缘（尺寸变化时调用） */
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

        this.bend = 0.55;
        this.stamina = 1;
        this.sphincter = 0;
        this.needsReset = false;
        this.resetTimer = 0;

        this.world = world;
        this.pool = pool;
        this.tube = tube;

        // 先按当前姿势摆好管道，再沿中心线放便便
        this.applyPoseToWorld(0);
        tube.applyPose(pool, world.pose);

        const layout: Array<{ t: number; key: 'SOLID' | 'SEMI' }> = [
            { t: 0.15, key: 'SOLID' },
            { t: 0.36, key: 'SEMI' },
            { t: 0.57, key: 'SOLID' },
            { t: 0.76, key: 'SEMI' },
        ];
        for (const item of layout) {
            const at = spineAt(pool, tube, item.t);
            world.addChunk(
                buildChunk(pool, world.cons, {
                    cx: at[0],
                    cy: at[1],
                    cols: 3,
                    rows: 3,
                    spacing: 0.85,
                    particleRadius: 0.3,
                    profile: PROFILES[item.key],
                }),
            );
        }

        // 水洼：泡住靠下那一段，用来演示「遇水变软 → 断开」
        const waterAt = spineAt(pool, tube, 0.72);
        world.water = { x: waterAt[0], y: waterAt[1], rx: 2.1, ry: 2.2, rate: 0.5 };
    }

    /* ================================================================ */
    /* 输入                                                              */
    /* ================================================================ */

    private onTouchStart(e: EventTouch): void {
        const ui = e.getUILocation();
        const localY = ui.y - this.viewH * 0.5;
        if (localY < -this.viewH * 0.5 + this.viewH * 0.22) {
            this.pushing = true;
        } else {
            this.dragging = true;
            this.dragStartY = ui.y;
            this.dragStartBend = this.bend;
        }
    }

    private onTouchMove(e: EventTouch): void {
        if (!this.dragging) return;
        const ui = e.getUILocation();
        // 往上拖 = 挺直腰（bend 变小）。0.32 屏高拖满整个行程
        const dy = ui.y - this.dragStartY;
        this.bend = Math.max(
            0,
            Math.min(0.55, this.dragStartBend - (dy / (this.viewH * 0.32)) * 0.55),
        );
    }

    private onTouchEnd(): void {
        this.pushing = false;
        this.dragging = false;
    }

    /* ================================================================ */
    /* 主循环                                                            */
    /* ================================================================ */

    update(dt: number): void {
        if (!this.world) return;

        this.acc += dt;
        let steps = 0;
        while (this.acc >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
            this.applyPoseToWorld(FIXED_DT);
            this.world.step(FIXED_DT);
            this.tickStamina(FIXED_DT);
            this.acc -= FIXED_DT;
            steps++;
        }
        if (steps >= MAX_STEPS_PER_FRAME) this.acc = 0;

        this.tickWave(dt);
        this.draw();
    }

    private applyPoseToWorld(dt: number): void {
        const world = this.world;
        const tube = this.tube;
        if (!world || !tube) return;

        // 姿势 → 直肠夹角 → 耻骨直肠肌放松程度
        const relaxed = clamp01((0.60 - this.bend) / 0.50);
        tube.pinchOpen = 0.15 + 0.85 * relaxed;

        // 括约肌：姿势到位 + 持续用力 才会松
        const wantSphincter = relaxed > 0.65 && this.pushing ? 1 : 0;
        const k = dt > 0 ? 1 - Math.exp(-6 * dt) : 1;
        this.sphincter += (wantSphincter - this.sphincter) * k;
        tube.sphincterOpen = this.sphincter;

        // 弯腰时上端前倾，视觉上能看出姿势在变
        const lean = this.bend / 0.55;
        world.pose.bend = this.bend;
        world.pose.entryX = -2.6 * lean;
        world.pose.entryY = 9.5 - 1.2 * lean;

        world.push = this.pushing ? 1 : 0;
    }

    private tickStamina(dt: number): void {
        const relaxed = clamp01((0.60 - this.bend) / 0.50);
        if (this.pushing) {
            // 姿势不对还硬顶 → 体力飞掉（这是「找对角度」的压力来源）
            this.stamina -= (0.015 + 0.22 * (1 - relaxed)) * dt;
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
        // 全部排出 → 下一波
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
        this.drawWater();
        this.drawTube();
        this.drawBodies();
        this.drawButton();
        this.drawHud();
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

        // 管腔填充
        g.fillColor = TUBE_FILL;
        g.moveTo(L[0]!, L[1]!);
        for (let i = 1; i < n; i++) g.lineTo(L[i * 2]!, L[i * 2 + 1]!);
        for (let i = n - 1; i >= 0; i--) g.lineTo(R[i * 2]!, R[i * 2 + 1]!);
        g.close();
        g.fill();

        // 两侧肠壁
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

        // --- 第一遍：块体填充 ---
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

        // --- 第二遍：内部结构线（正常） ---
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

        // --- 第三遍：高应力约束（受拉接近折断） ---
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
        const relaxed = clamp01((0.60 - this.bend) / 0.50);

        label.string =
            `第 ${this.wave} 位病患\n` +
            `直肠夹角  ${angle.toFixed(0)}°   ${relaxed > 0.65 ? '（通畅）' : '（憋住）'}\n` +
            `体内粪便  ${held} 块   断裂 ${world.events.length} 次   已排出 ${world.passed}\n` +
            `体力      ${bar} ${(this.stamina * 100).toFixed(0)}%\n` +
            `\n` +
            `· 在画面上竖着拖动 = 调整姿势\n` +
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
