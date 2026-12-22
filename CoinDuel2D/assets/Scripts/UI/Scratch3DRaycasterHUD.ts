import {
    Color,
    Component,
    director,
    EventTouch,
    Graphics,
    Label,
    Node,
    resources,
    RigidBody2D,
    Sprite,
    SpriteFrame,
    UITransform,
    Vec2,
    view,
    Widget,
    _decorator,
} from 'cc';
import type { GameLogic } from '../GameLogic';
import { CoinController } from '../CoinController';
import { HudSafeArea } from './HudSafeArea';
import { Haptics } from './Haptics';
import { UITweens } from './UITweens';
import { SoundManager } from '../SoundManager';

const { ccclass } = _decorator;

const PREF_KEY = 'coinduel_raycast_3d_mode_v2';
type ViewMode = 'full' | 'pip' | 'off';

interface Blocker2D {
    x: number;
    y: number;
    r: number;
}

interface WallHit {
    dist: number;
    kind: 'wallNS' | 'wallEW' | 'blocker';
    shade: number;
}

/**
 * Full-Screen 2.5D/3D Scratch Raycaster with the normal green 2D tabletop
 * embedded inside the top-right raycasting box!
 *
 * - `3D FULL` (default): Full-screen riding-jet 3D raycast view with real viral meme
 *   billboards, shaded walls & pillars, and the normal green tabletop inside the
 *   top-right corner box. Drag left/right to steer your jet aim, pull down to set
 *   power, and release to launch!
 * - `3D PIP`: Classic big 2D green tabletop with a 3D raycaster window in the corner.
 * - `3D OFF`: Pure 2D green tabletop.
 */
@ccclass('Scratch3DRaycasterHUD')
export class Scratch3DRaycasterHUD extends Component {
    private static _instance: Scratch3DRaycasterHUD | null = null;
    private static _mode: ViewMode = 'full';
    private static _loadedPref: boolean = false;

    private static readonly PIP_W = 340;
    private static readonly PIP_H = 208;
    private static readonly COLS = 88;
    private static readonly FOV_DEG = 60;

    private _gl: GameLogic | null = null;
    private _viewNode: Node | null = null;
    private _viewGfx: Graphics | null = null;
    private _viewWidget: Widget | null = null;
    private _overlayGfx: Graphics | null = null;
    private _minimapSprite: Sprite | null = null;
    private _billboardRoot: Node | null = null;
    private _billboards: Sprite[] = [];
    private _fovLbl: Label | null = null;
    private _angLbl: Label | null = null;
    private _hintLbl: Label | null = null;

    private _toggleNode: Node | null = null;
    private _toggleBg: Graphics | null = null;
    private _toggleLbl: Label | null = null;

    private _camAngle: number = Math.PI / 2;
    private _prevVelAngle: number = Math.PI / 2;
    private _jetBank: number = 0;
    private _jetSpeed: number = 0;
    private _jetTime: number = 0;
    private _zBuf = new Float32Array(Scratch3DRaycasterHUD.COLS);

    // Full-screen 3D drag-to-aim state
    private _is3DDragging: boolean = false;
    private _dragStart = new Vec2();
    private _dragStartAngle: number = Math.PI / 2;
    private _dragPullDist: number = 180;
    private _dragShooter: Node | null = null;

    public static get viewMode(): ViewMode {
        if (!Scratch3DRaycasterHUD._loadedPref) {
            Scratch3DRaycasterHUD._loadedPref = true;
            try {
                if (typeof localStorage !== 'undefined') {
                    const saved = localStorage.getItem(PREF_KEY);
                    if (saved === 'full' || saved === 'pip' || saved === 'off') {
                        Scratch3DRaycasterHUD._mode = saved;
                    }
                }
            } catch { /* ignore */ }
        }
        return Scratch3DRaycasterHUD._mode;
    }

    public static cycleMode(): void {
        const cur = Scratch3DRaycasterHUD.viewMode;
        const next: ViewMode = cur === 'full' ? 'pip' : cur === 'pip' ? 'off' : 'full';
        Scratch3DRaycasterHUD._mode = next;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(PREF_KEY, next);
            }
        } catch { /* ignore */ }
        Scratch3DRaycasterHUD._instance?._syncVisibility();
    }

    public static ensure(gl: GameLogic): Scratch3DRaycasterHUD | null {
        const scene = director.getScene() ?? gl.node.scene;
        const uiCanvas = scene?.getChildByName('UICanvas') ?? scene?.getChildByName('Canvas') ?? null;
        if (!uiCanvas) return null;
        let comp = uiCanvas.getComponent(Scratch3DRaycasterHUD);
        if (!comp) comp = uiCanvas.addComponent(Scratch3DRaycasterHUD);
        comp._gl = gl;
        Scratch3DRaycasterHUD._instance = comp;
        comp._syncVisibility();
        return comp;
    }

    protected onLoad(): void {
        Scratch3DRaycasterHUD._instance = this;
        this._buildViewport();
        this._buildToggle();
        this._syncVisibility();
    }

    protected onDestroy(): void {
        if (Scratch3DRaycasterHUD._instance === this) Scratch3DRaycasterHUD._instance = null;
        if (this._viewNode?.isValid) this._viewNode.destroy();
        if (this._toggleNode?.isValid) this._toggleNode.destroy();
        this._viewNode = null;
        this._toggleNode = null;
        this._overlayGfx = null;
        this._minimapSprite = null;
        this._billboardRoot = null;
        this._billboards.length = 0;
        this._gl = null;
    }

    private _viewDims(): { w: number; h: number } {
        if (Scratch3DRaycasterHUD.viewMode === 'full') {
            const ut = this.node.getComponent(UITransform);
            const vs = view.getVisibleSize();
            return {
                w: Math.max(640, Math.round(ut?.width || vs.width || 1280)),
                h: Math.max(360, Math.round(ut?.height || vs.height || 720)),
            };
        }
        return { w: Scratch3DRaycasterHUD.PIP_W, h: Scratch3DRaycasterHUD.PIP_H };
    }

    private _buildViewport(): void {
        const { w, h } = this._viewDims();
        const root = new Node('Scratch3DView');
        root.layer = this.node.layer;
        this.node.addChild(root);
        // Sit at index 0 of UICanvas so all HUD buttons, Ladder score, Pass, and popups render cleanly on top!
        root.setSiblingIndex(0);
        root.addComponent(UITransform).setContentSize(w, h);
        const widget = root.addComponent(Widget);
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        this._viewWidget = widget;

        this._viewGfx = root.addComponent(Graphics);

        // Real 3D-scaled viral meme billboard sprites (rendered above raycasted walls)
        const bbRoot = new Node('MemeBillboards3D');
        bbRoot.layer = root.layer;
        root.addChild(bbRoot);
        this._billboardRoot = bbRoot;

        // Shanghai Google Map Sprite backing the top-right raycasting minimap box
        const mapNode = new Node('ShanghaiMiniMapSprite');
        mapNode.layer = root.layer;
        root.addChild(mapNode);
        mapNode.addComponent(UITransform).setContentSize(200, 112);
        const mapSp = mapNode.addComponent(Sprite);
        mapSp.sizeMode = Sprite.SizeMode.CUSTOM;
        mapSp.type = Sprite.Type.SIMPLE;
        resources.load('textures/table_1/spriteFrame', SpriteFrame, (err, sf) => {
            if (!err && sf && mapSp.isValid) mapSp.spriteFrame = sf;
        });
        this._minimapSprite = mapSp;

        // Top overlay layer (map border, live rays, coins, jet reticle, Scratch orange badges)
        const hudLayer = new Node('RayHudOverlay');
        hudLayer.layer = root.layer;
        root.addChild(hudLayer);
        hudLayer.addComponent(UITransform).setContentSize(w, h);
        this._overlayGfx = hudLayer.addComponent(Graphics);

        this._fovLbl = this._makeScratchLbl(hudLayer, 'WALL 0', 13);
        this._angLbl = this._makeScratchLbl(hudLayer, '90°', 13);
        this._hintLbl = this._makeScratchLbl(hudLayer, 'DRAG ◄► AIM · ▼ POWER · RELEASE TO FIRE', 14);
        this._hintLbl.node.getComponent(UITransform)?.setContentSize(420, 24);
        this._hintLbl.color = new Color(255, 248, 210, 215);

        // Full-screen 3D jet drag-to-aim touch controls
        root.on(Node.EventType.TOUCH_START, this._on3DTouchStart, this);
        root.on(Node.EventType.TOUCH_MOVE, this._on3DTouchMove, this);
        root.on(Node.EventType.TOUCH_END, this._on3DTouchEnd, this);
        root.on(Node.EventType.TOUCH_CANCEL, this._on3DTouchCancel, this);

        this._viewNode = root;
    }

    private _on3DTouchStart(e: EventTouch): void {
        if (Scratch3DRaycasterHUD.viewMode !== 'full') return;
        const gl = this._gl;
        if (!gl?.isValid || !gl.isWaitingPlayer) return;
        const shooter = this._findInteractiveShooter(gl);
        if (!shooter) return;

        this._is3DDragging = true;
        this._dragShooter = shooter;
        e.getLocation(this._dragStart);
        this._dragStartAngle = this._camAngle;
        this._dragPullDist = 180;
        SoundManager.instance?.startCoinDrag();
        this._syncDragAim();
    }

    private _on3DTouchMove(e: EventTouch): void {
        if (!this._is3DDragging || !this._dragShooter?.isValid) return;
        const cur = e.getLocation();
        const dx = cur.x - this._dragStart.x;
        const dy = cur.y - this._dragStart.y;
        // Drag right = turn right (CW), drag left = turn left (CCW)
        this._camAngle = this._wrapAngle(this._dragStartAngle - dx * 0.0055);
        // Drag down = pull back throttle (higher power), drag up = softer shot
        this._dragPullDist = Math.max(30, Math.min(400, Math.round(180 - dy * 1.5)));
        this._syncDragAim();
    }

    private _on3DTouchEnd(_e: EventTouch): void {
        if (!this._is3DDragging) return;
        this._is3DDragging = false;
        SoundManager.instance?.stopDragDirectionLoop();
        const gl = this._gl;
        const shooter = this._dragShooter;
        this._dragShooter = null;
        if (!gl?.isValid || !shooter?.isValid) return;

        gl.clearAimLine();
        gl.setDragDistance(0);
        if (!gl.isWaitingPlayer) return;
        const ctrl = shooter.getComponent(CoinController);
        if (!ctrl?.allowedOperation || !gl.ladderCanPlayerLaunch(shooter)) return;

        SoundManager.instance?.playDragRelease();
        const speed = this._dragPullDist * gl.velocityFactor;
        const vx = Math.cos(this._camAngle) * speed;
        const vy = Math.sin(this._camAngle) * speed;
        gl.launchCoin(shooter, new Vec2(vx, vy));
    }

    private _on3DTouchCancel(_e: EventTouch): void {
        if (!this._is3DDragging) return;
        this._is3DDragging = false;
        this._dragShooter = null;
        SoundManager.instance?.stopDragDirectionLoop();
        this._gl?.clearAimLine();
        this._gl?.setDragDistance(0);
    }

    private _syncDragAim(): void {
        const gl = this._gl;
        const shooter = this._dragShooter;
        if (!gl?.isValid || !shooter?.isValid) return;
        const ax = Math.cos(this._camAngle) * this._dragPullDist;
        const ay = Math.sin(this._camAngle) * this._dragPullDist;
        gl.setDragDistance(this._dragPullDist);
        gl.drawAimLine(shooter.position.x, shooter.position.y, ax, ay, shooter);
    }

    private _getBillboard(idx: number): Sprite | null {
        if (!this._billboardRoot?.isValid) return null;
        while (this._billboards.length <= idx) {
            const n = new Node(`MemeBB_${this._billboards.length}`);
            n.layer = this._billboardRoot.layer;
            this._billboardRoot.addChild(n);
            n.addComponent(UITransform).setContentSize(32, 32);
            const sp = n.addComponent(Sprite);
            sp.sizeMode = Sprite.SizeMode.CUSTOM;
            n.active = false;
            this._billboards.push(sp);
        }
        return this._billboards[idx];
    }

    private _hideUnusedBillboards(used: number): void {
        for (let i = used; i < this._billboards.length; i++) {
            const sp = this._billboards[i];
            if (sp?.node?.isValid) sp.node.active = false;
        }
    }

    private _makeScratchLbl(parent: Node, text: string, size: number): Label {
        const n = new Node('ScratchBadgeLbl');
        n.layer = parent.layer;
        parent.addChild(n);
        n.addComponent(UITransform).setContentSize(110, 22);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 3;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = Color.WHITE;
        lbl.string = text;
        return lbl;
    }

    private _buildToggle(): void {
        const btn = new Node('Raycast3DToggle');
        btn.layer = this.node.layer;
        this.node.addChild(btn);
        const w = 90;
        const h = 42;
        btn.addComponent(UITransform).setContentSize(w, h);
        const widget = btn.addComponent(Widget);
        widget.isAlignBottom = true;
        widget.isAbsoluteBottom = true;
        widget.bottom = 18 + HudSafeArea.insets().bottom;
        widget.isAlignRight = true;
        widget.isAbsoluteRight = true;
        widget.right = 18 + HudSafeArea.insets().right;
        widget.alignMode = Widget.AlignMode.ON_WINDOW_RESIZE;
        widget.updateAlignment();

        this._toggleBg = btn.addComponent(Graphics);
        const lblNode = new Node('Lbl');
        lblNode.layer = btn.layer;
        btn.addChild(lblNode);
        lblNode.addComponent(UITransform).setContentSize(w - 6, 24);
        const lbl = lblNode.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = 15;
        lbl.lineHeight = 19;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        this._toggleLbl = lbl;

        btn.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
            e.propagationStopped = true;
            Scratch3DRaycasterHUD.cycleMode();
            Haptics.tap();
            UITweens.punch(btn, 1.08, 0.1);
        }, this);

        this._toggleNode = btn;
    }

    private _syncVisibility(): void {
        const mode = Scratch3DRaycasterHUD.viewMode;
        const on = mode !== 'off';
        if (this._viewNode?.isValid) {
            this._viewNode.active = on;
            this._viewNode.setSiblingIndex(0);
            const { w, h } = this._viewDims();
            this._viewNode.getComponent(UITransform)?.setContentSize(w, h);
            this._overlayGfx?.node?.getComponent(UITransform)?.setContentSize(w, h);

            const widget = this._viewWidget;
            if (widget) {
                if (mode === 'full') {
                    widget.isAlignTop = true;
                    widget.isAlignBottom = true;
                    widget.isAlignLeft = true;
                    widget.isAlignRight = true;
                    widget.top = 0;
                    widget.bottom = 0;
                    widget.left = 0;
                    widget.right = 0;
                } else {
                    widget.isAlignTop = true;
                    widget.isAlignBottom = false;
                    widget.isAlignLeft = false;
                    widget.isAlignRight = true;
                    widget.top = 96 + HudSafeArea.insets().top;
                    widget.right = 16 + HudSafeArea.insets().right;
                }
                widget.updateAlignment();
            }

            if (!on) {
                this._is3DDragging = false;
                this._hideUnusedBillboards(0);
            }

            const topPad = mode === 'full' ? 92 + HudSafeArea.insets().top : 14;
            const leftPad = mode === 'full' ? 20 + HudSafeArea.insets().left : 6;
            if (this._fovLbl?.isValid) {
                this._fovLbl.node.setPosition(-w / 2 + leftPad + 52, h / 2 - topPad, 0);
            }
            if (this._angLbl?.isValid) {
                this._angLbl.node.setPosition(-w / 2 + leftPad + 138, h / 2 - topPad, 0);
            }
            if (this._hintLbl?.isValid) {
                this._hintLbl.node.active = mode === 'full';
                this._hintLbl.node.setPosition(0, -h / 2 + 88 + HudSafeArea.insets().bottom, 0);
            }
        }

        const g = this._toggleBg;
        const lbl = this._toggleLbl;
        if (!g?.isValid || !lbl?.isValid) return;
        const w = 90;
        const h = 42;
        g.clear();
        g.fillColor = mode === 'full'
            ? new Color(255, 140, 26, 250)
            : mode === 'pip'
                ? new Color(72, 164, 255, 245)
                : new Color(22, 32, 48, 232);
        g.roundRect(-w / 2, -h / 2, w, h, 11);
        g.fill();
        g.strokeColor = on ? new Color(255, 255, 255, 230) : new Color(12, 16, 24, 240);
        g.lineWidth = 2.5;
        g.roundRect(-w / 2, -h / 2, w, h, 11);
        g.stroke();
        lbl.string = mode === 'full' ? '3D FULL' : mode === 'pip' ? '3D PIP' : '3D OFF';
        lbl.color = on ? new Color(18, 20, 26, 255) : new Color(225, 232, 245, 235);
    }

    protected update(dt: number): void {
        if (Scratch3DRaycasterHUD.viewMode === 'off') return;
        const gl = this._gl;
        const g = this._viewGfx;
        if (!gl?.isValid || !g?.isValid || !gl.coinGroup?.isValid) return;

        const shooter = this._findShooter(gl);
        if (!shooter) {
            g.clear();
            this._overlayGfx?.clear();
            this._hideUnusedBillboards(0);
            return;
        }

        const ox = shooter.position.x;
        const oy = shooter.position.y;
        const aim = gl.getAimVector();
        const rb = shooter.getComponent(RigidBody2D);
        const speed = rb ? rb.linearVelocity.length() : 0;
        const fullSpeed = Math.max(1, gl.velocityFactor * 400);
        const speedRatio = Math.min(1, speed / fullSpeed);
        this._jetSpeed += (speedRatio - this._jetSpeed) * Math.min(1, dt * 14);
        this._jetTime += dt;

        // Camera facing: 3D drag > 2D aim vector > live jet flight velocity > nearest coin
        let targetBank = 0;
        if (this._is3DDragging) {
            this._prevVelAngle = this._camAngle;
        } else if (aim.active) {
            this._camAngle = Math.atan2(aim.dirY, aim.dirX);
            this._prevVelAngle = this._camAngle;
        } else if (rb && speed > 15) {
            const velAngle = Math.atan2(rb.linearVelocity.y, rb.linearVelocity.x);
            const turnDelta = this._wrapAngle(velAngle - this._prevVelAngle);
            this._prevVelAngle = velAngle;
            targetBank = Math.max(-22, Math.min(22, turnDelta * 28));
            this._camAngle = this._lerpAngle(this._camAngle, velAngle, Math.min(1, dt * 16));
        } else {
            const nearest = this._nearestCoin(gl, shooter);
            if (nearest) {
                const toNearest = Math.atan2(nearest.position.y - oy, nearest.position.x - ox);
                this._camAngle = this._lerpAngle(this._camAngle, toNearest, Math.min(1, dt * 4));
            }
        }
        this._jetBank += (targetBank - this._jetBank) * Math.min(1, dt * 10);

        const innerW = Math.max(80, gl.tableWidth - gl.wallThickness * 2);
        const innerH = Math.max(80, gl.tableHeight - gl.wallThickness * 2);
        const hw = innerW / 2;
        const hh = innerH / 2;
        const blockers = gl.getBlockerCircles();

        this._renderScratch3D(g, ox, oy, this._camAngle, hw, hh, blockers, gl, shooter, aim.active || this._is3DDragging);
    }

    private _renderScratch3D(
        g: Graphics,
        ox: number,
        oy: number,
        camAngle: number,
        hw: number,
        hh: number,
        blockers: Blocker2D[],
        gl: GameLogic,
        shooter: Node,
        isAiming: boolean,
    ): void {
        const mode = Scratch3DRaycasterHUD.viewMode;
        const { w: W, h: H } = this._viewDims();
        const COLS = Scratch3DRaycasterHUD.COLS;
        const jet = this._jetSpeed;
        const dynamicFovDeg = Scratch3DRaycasterHUD.FOV_DEG + jet * 24;
        const FOV = (dynamicFovDeg * Math.PI) / 180;
        const colW = W / COLS;
        const leftX = -W / 2;
        const halfH = H / 2;
        const projScale = (W * 0.5) / Math.tan(FOV * 0.5);
        const rumbleY = jet > 0.08 ? Math.sin(this._jetTime * 58) * jet * 4 : 0;
        const pitchShift = -jet * 14 + rumbleY;

        const og = this._overlayGfx;
        g.clear();
        og?.clear();

        if (mode === 'pip') {
            g.fillColor = new Color(18, 24, 34, 245);
            g.roundRect(-W / 2 - 3, -H / 2 - 3, W + 6, H + 6, 8);
            g.fill();
        }

        // 1. Shanghai Daylight Sky + 360° Lujiazui / Bund Skyline Panorama + Shanghai Avenue Floor
        const horizonY = Math.max(-halfH * 0.3, Math.min(halfH * 0.3, pitchShift));
        // Clean Shanghai sky gradient (crisp sky blue fading to soft haze at the horizon)
        g.fillColor = new Color(68, 152, 240, 255);
        g.rect(leftX, horizonY, W, halfH - horizonY);
        g.fill();
        g.fillColor = new Color(148, 206, 252, 180);
        g.rect(leftX, horizonY, W, (halfH - horizonY) * 0.38);
        g.fill();

        // Iconic Shanghai 360° skyline silhouette behind the walls (Oriental Pearl, Shanghai Tower, SWFC, Bund)
        this._drawShanghaiSkyline(g, camAngle, FOV, W, H, horizonY);

        // Shanghai city avenue asphalt floor + subtle center lane band
        g.fillColor = new Color(72, 78, 88, 255);
        g.rect(leftX, -halfH, W, horizonY + halfH);
        g.fill();
        g.fillColor = new Color(56, 62, 72, 255);
        g.rect(leftX, horizonY - (horizonY + halfH) * 0.36, W, (horizonY + halfH) * 0.36);
        g.fill();
        // Subtle Bund waterfront curb highlight along the horizon
        g.fillColor = new Color(188, 194, 202, 75);
        g.rect(leftX, horizonY - 2, W, 3);
        g.fill();

        // 3rd-Person Chase Camera: pull back behind the shooter coin along -camAngle (clamped inside walls)
        const desiredChase = 92 + jet * 26;
        const backHit = this._castWallAndBlockers(ox, oy, -Math.cos(camAngle), -Math.sin(camAngle), hw - 10, hh - 10, []);
        const chaseDist = Math.max(26, Math.min(desiredChase, backHit.dist - 8));
        const camX = ox - Math.cos(camAngle) * chaseDist;
        const camY = oy - Math.sin(camAngle) * chaseDist;

        // 2. 88-Ray 2.5D Scratch Raycasted Walls & Stone Pillars (cast from 3rd-person camera)
        const wallWorldH = 118;
        const blockerWorldH = 136;
        const maxDist = Math.hypot(hw * 2, hh * 2);
        const rayEndX = new Float32Array(COLS);
        const rayEndY = new Float32Array(COLS);
        let centerDist = 0;
        let centerKind: 'WALL' | 'PILLAR' = 'WALL';
        const midCol = Math.floor(COLS / 2);

        for (let i = 0; i < COLS; i++) {
            const screenT = (i + 0.5) / COLS - 0.5;
            const relAngle = -screenT * FOV;
            const rayAngle = camAngle + relAngle;
            const dx = Math.cos(rayAngle);
            const dy = Math.sin(rayAngle);

            const hit = this._castWallAndBlockers(camX, camY, dx, dy, hw, hh, blockers);
            const perpDist = Math.max(10, hit.dist * Math.cos(relAngle));
            this._zBuf[i] = perpDist;
            rayEndX[i] = camX + dx * hit.dist;
            rayEndY[i] = camY + dy * hit.dist;

            if (i === midCol) {
                centerDist = Math.max(0, Math.round(hit.dist - chaseDist));
                centerKind = hit.kind === 'blocker' ? 'PILLAR' : 'WALL';
            }

            const worldH = hit.kind === 'blocker' ? blockerWorldH : wallWorldH;
            const sliceH = Math.min(H - 4, (worldH / perpDist) * projScale);
            const distFade = Math.max(0.28, Math.min(1.0, 1 - (perpDist / (maxDist * 0.9)) * 0.72));
            const k = distFade * hit.shade;

            if (hit.kind === 'blocker') {
                // Shanghai Lujiazui glass skyscraper tower (cool cyan-steel curtain wall)
                g.fillColor = new Color(Math.round(112 * k), Math.round(176 * k), Math.round(218 * k), 255);
            } else {
                // Shanghai Bund limestone / glass city facade with architectural vertical window bays
                const hitCoord = hit.kind === 'wallNS' ? rayEndX[i] + hw : rayEndY[i] + hh;
                const baySpan = 48;
                const bayFrac = Math.abs(((hitCoord / baySpan) % 1 + 1) % 1 - 0.5);
                const isWindow = bayFrac < 0.24;
                if (isWindow) {
                    g.fillColor = new Color(Math.round(122 * k), Math.round(168 * k), Math.round(206 * k), 255);
                } else {
                    g.fillColor = new Color(Math.round(216 * k), Math.round(208 * k), Math.round(194 * k), 255);
                }
            }

            const cx = leftX + i * colW;
            const cy = horizonY + screenT * this._jetBank;
            const topY = Math.min(halfH - 2, cy + sliceH / 2);
            const botY = Math.max(-halfH + 2, cy - sliceH / 2);
            const clampedH = Math.max(2, topY - botY);
            const capR = Math.min(colW * 0.42, clampedH * 0.5);
            g.roundRect(cx, botY, colW + 0.6, clampedH, capR);
            g.fill();
        }

        // 3. Depth-sorted 3D Viral Meme Billboard Coins (including your shooter coin in 3rd-person foreground!)
        const sprites: { node: Node; perpDist: number; relAngle: number; radius: number; isShooter: boolean }[] = [];
        for (const child of gl.coinGroup.children) {
            if (!child.isValid || !child.active) continue;
            if (!child.getComponent(CoinController)) continue;
            const isShooter = child === shooter;
            const dx = child.position.x - camX;
            const dy = child.position.y - camY;
            const dist = Math.hypot(dx, dy);
            if (dist < 4) continue;
            const ang = Math.atan2(dy, dx);
            const rel = this._wrapAngle(ang - camAngle);
            if (!isShooter && Math.abs(rel) > FOV * 0.62) continue;
            const perp = dist * Math.cos(rel);
            if (perp <= 6) continue;
            const ut = child.getComponent(UITransform);
            const radius = ut && ut.width > 0 ? Math.min(ut.width, ut.height) / 2 : gl.coinRadius;
            sprites.push({ node: child, perpDist: perp, relAngle: rel, radius, isShooter });
        }
        sprites.sort((a, b) => b.perpDist - a.perpDist);

        let lockedTarget: { sx: number; sy: number; size: number } | null = null;
        let usedBillboards = 0;

        for (const s of sprites) {
            const screenX = s.isShooter
                ? 0
                : -(Math.tan(s.relAngle) / Math.tan(FOV * 0.5)) * (W * 0.5);
            const baseCoinH = s.isShooter
                ? Math.min(H * 0.28, Math.max(54, ((s.radius * 2.2) / Math.max(55, s.perpDist)) * projScale * 0.65))
                : Math.min(H * 0.72, ((s.radius * 2.4) / s.perpDist) * projScale);
            // Subtle squash & pull-back on your shooter coin when charging throttle in 3rd person
            const chargePull = s.isShooter && this._is3DDragging ? (this._dragPullDist / 400) * 14 : 0;
            const coinH = baseCoinH * (s.isShooter && this._is3DDragging ? 0.92 : 1);
            const coinW = baseCoinH * (s.isShooter && this._is3DDragging ? 1.08 : 1);
            const screenT = screenX / W;
            const cy = horizonY + screenT * this._jetBank;
            const floorY = s.isShooter
                ? -halfH + (mode === 'full' ? 128 + HudSafeArea.insets().bottom : 22) - chargePull
                : cy - Math.min(halfH - 4, ((wallWorldH * 0.5) / s.perpDist) * projScale);
            const bottomY = Math.max(-halfH + 6, floorY);
            const midY = Math.min(halfH - coinH * 0.5 - 4, bottomY + coinH * 0.5);

            const centerCol = Math.max(0, Math.min(COLS - 1, Math.floor((screenX - leftX) / colW)));
            if (!s.isShooter && s.perpDist >= this._zBuf[centerCol]) continue;
            if (!s.isShooter && (screenX - coinW * 0.45 < leftX || screenX + coinW * 0.45 > leftX + W)) continue;

            const fog = s.isShooter ? 1 : Math.max(0.55, 1 - (s.perpDist / maxDist) * 0.45);
            const ringCol = s.isShooter ? new Color(255, 214, 58, 255) : this._detectCoinTint(s.node);

            // 2.5D ground contact shadow
            g.fillColor = new Color(4, 16, 10, s.isShooter ? 145 : 120);
            g.ellipse(screenX, bottomY + 2, coinW * 0.48, Math.max(3, coinH * 0.14));
            g.fill();

            // 3rd-person jet afterburner thrust glow behind your shooter coin while flying!
            if (s.isShooter && jet > 0.12) {
                const flameR = coinW * (0.28 + jet * 0.25);
                g.fillColor = new Color(64, 218, 255, Math.round(130 + jet * 100));
                g.ellipse(screenX, midY - coinH * 0.36, flameR, flameR * 0.55);
                g.fill();
                g.fillColor = new Color(255, 248, 190, Math.round(170 + jet * 80));
                g.ellipse(screenX, midY - coinH * 0.34, flameR * 0.52, flameR * 0.3);
                g.fill();
            }

            // Colored coin rim
            g.fillColor = new Color(
                Math.round(ringCol.r * fog),
                Math.round(ringCol.g * fog),
                Math.round(ringCol.b * fog),
                255,
            );
            g.circle(screenX, midY, Math.max(coinW, coinH) * 0.54);
            g.fill();
            g.strokeColor = new Color(18, 22, 28, 235);
            g.lineWidth = Math.max(1.4, coinW * 0.05);
            g.circle(screenX, midY, Math.max(coinW, coinH) * 0.54);
            g.stroke();

            const srcSprite = CoinController.getCoinSprite(s.node);
            const bb = this._getBillboard(usedBillboards);
            if (bb && srcSprite?.spriteFrame) {
                usedBillboards++;
                bb.node.active = true;
                bb.node.setPosition(screenX, midY, 0);
                bb.node.getComponent(UITransform)?.setContentSize(coinW * 0.9, coinH * 0.9);
                bb.spriteFrame = srcSprite.spriteFrame;
                const tint = Math.round(255 * fog);
                bb.color = new Color(tint, tint, tint, 255);
            }

            if (!s.isShooter && Math.abs(screenX) < Math.max(24, coinW * 0.7)) {
                lockedTarget = { sx: screenX, sy: midY, size: Math.max(12, Math.min(36, coinH * 0.62)) };
            }
        }
        this._hideUnusedBillboards(usedBillboards);

        const hg = og ?? g;

        // 4. Subtle Jet Speed Streaks on High Speed
        if (jet > 0.35) {
            const streakCount = 10;
            hg.strokeColor = new Color(235, 252, 255, Math.round(55 + jet * 95));
            hg.lineWidth = 1.4;
            for (let i = 0; i < streakCount; i++) {
                const a = (i / streakCount) * Math.PI * 2;
                const phase = (this._jetTime * (4 + jet * 4) + i * 0.41) % 1;
                const r0 = (0.42 + phase * 0.32) * Math.min(W, H) * 0.58;
                const r1 = r0 + (14 + jet * 24);
                const x0 = Math.cos(a) * r0;
                const y0 = horizonY + Math.sin(a) * r0 * 0.65;
                const x1 = Math.cos(a) * r1;
                const y1 = horizonY + Math.sin(a) * r1 * 0.65;
                if (Math.abs(x1) <= W * 0.5 && Math.abs(y1) <= halfH) {
                    hg.moveTo(x0, y0);
                    hg.lineTo(x1, y1);
                }
            }
            hg.stroke();
        }

        // 5. Scratch Orange Telemetry Pills (Ray Hit Distance & Heading)
        const topPad = mode === 'full' ? 92 + HudSafeArea.insets().top : 14;
        const leftPad = mode === 'full' ? 20 + HudSafeArea.insets().left : 6;
        hg.fillColor = new Color(255, 140, 26, 245);
        hg.roundRect(leftX + leftPad, halfH - topPad - 11, 104, 22, 5);
        hg.roundRect(leftX + leftPad + 110, halfH - topPad - 11, 56, 22, 5);
        hg.fill();
        hg.strokeColor = new Color(210, 104, 12, 255);
        hg.lineWidth = 1.2;
        hg.roundRect(leftX + leftPad, halfH - topPad - 11, 104, 22, 5);
        hg.roundRect(leftX + leftPad + 110, halfH - topPad - 11, 56, 22, 5);
        hg.stroke();

        // 6. SHANGHAI GOOGLE MAP INSIDE THE TOP-RIGHT RAYCASTING BOX!
        const mapW = mode === 'full' ? Math.round(Math.min(340, W * 0.27)) : Math.round(W * 0.28);
        const mapH = Math.round(mapW * (hh / Math.max(1, hw)));
        const mapX = W / 2 - mapW - (mode === 'full' ? 18 + HudSafeArea.insets().right : 4);
        const mapY = halfH - mapH - (mode === 'full' ? 92 + HudSafeArea.insets().top : 4);
        const railPad = mode === 'full' ? 5 : 3;

        // Position the actual Shanghai Map Sprite cleanly inside the top-right box
        if (this._minimapSprite?.node?.isValid) {
            this._minimapSprite.node.active = true;
            this._minimapSprite.node.setPosition(mapX + mapW / 2, mapY + mapH / 2, 0);
            this._minimapSprite.node.getComponent(UITransform)?.setContentSize(mapW, mapH);
        }

        // Crisp Google Maps–style white card frame around the Shanghai map box
        hg.strokeColor = new Color(255, 255, 255, 245);
        hg.lineWidth = railPad * 1.4;
        hg.roundRect(mapX - railPad * 0.5, mapY - railPad * 0.5, mapW + railPad, mapH + railPad, 6);
        hg.stroke();
        hg.strokeColor = new Color(24, 32, 44, 220);
        hg.lineWidth = 1.8;
        hg.roundRect(mapX - railPad, mapY - railPad, mapW + railPad * 2, mapH + railPad * 2, 7);
        hg.stroke();

        // Subtle 8×5 coordinate grid over the Shanghai map
        hg.strokeColor = new Color(32, 48, 72, 36);
        hg.lineWidth = 0.8;
        for (let c = 1; c < 8; c++) {
            const gx = mapX + (c / 8) * mapW;
            hg.moveTo(gx, mapY);
            hg.lineTo(gx, mapY + mapH);
        }
        for (let r = 1; r < 5; r++) {
            const gy = mapY + (r / 5) * mapH;
            hg.moveTo(mapX, gy);
            hg.lineTo(mapX + mapW, gy);
        }
        hg.stroke();

        const toMapX = (wx: number) => mapX + ((wx + hw) / (hw * 2)) * mapW;
        const toMapY = (wy: number) => mapY + ((wy + hh) / (hh * 2)) * mapH;
        const scaleR = mapW / (hw * 2);
        const sx = toMapX(ox);
        const sy = toMapY(oy);

        // Live 2D raycast fan inside the green tabletop box (1-to-1 with 3D columns!)
        hg.strokeColor = new Color(255, 224, 110, 120);
        hg.lineWidth = 1;
        for (let i = 0; i < COLS; i += 4) {
            hg.moveTo(sx, sy);
            hg.lineTo(toMapX(rayEndX[i]), toMapY(rayEndY[i]));
        }
        hg.stroke();

        // Center aim ray highlighted bright red/gold
        hg.strokeColor = isAiming ? new Color(255, 80, 80, 240) : new Color(255, 240, 150, 200);
        hg.lineWidth = 1.6;
        hg.moveTo(sx, sy);
        hg.lineTo(toMapX(rayEndX[midCol]), toMapY(rayEndY[midCol]));
        hg.stroke();

        // Mud patches on the green mini-table
        hg.fillColor = new Color(82, 54, 34, 185);
        for (const m of gl.muds) {
            if (!m?.isValid || !m.active) continue;
            const ut = m.getComponent(UITransform);
            const mr = ut && ut.width > 0 ? ut.width / 2 : 68;
            hg.circle(toMapX(m.position.x), toMapY(m.position.y), Math.max(3, mr * scaleR));
        }
        hg.fill();

        // Stone pillar blockers on the green mini-table
        hg.fillColor = new Color(74, 82, 96, 255);
        hg.strokeColor = new Color(22, 26, 34, 240);
        hg.lineWidth = 1.2;
        for (const b of blockers) {
            const br = Math.max(3, b.r * scaleR);
            hg.circle(toMapX(b.x), toMapY(b.y), br);
            hg.fill();
            hg.stroke();
        }

        // All target coins on the green mini-table (showing their real Ladder color rings!)
        for (const child of gl.coinGroup.children) {
            if (child === shooter || !child.isValid || !child.active) continue;
            if (!child.getComponent(CoinController)) continue;
            const cr = Math.max(3.2, gl.coinRadius * scaleR);
            const cx = toMapX(child.position.x);
            const cy = toMapY(child.position.y);
            const col = this._detectCoinTint(child);
            hg.fillColor = col;
            hg.circle(cx, cy, cr);
            hg.fill();
            hg.fillColor = new Color(255, 250, 232, 255);
            hg.circle(cx, cy, cr * 0.56);
            hg.fill();
        }

        // Shooter coin on the green mini-table (bright gold + dark rim)
        const sr = Math.max(3.8, gl.coinRadius * scaleR);
        hg.fillColor = new Color(255, 224, 66, 255);
        hg.circle(sx, sy, sr);
        hg.fill();
        hg.strokeColor = new Color(18, 22, 30, 255);
        hg.lineWidth = 1.4;
        hg.circle(sx, sy, sr);
        hg.stroke();

        // 7. Jet Power Throttle Bar (visible while dragging in 3D FULL mode)
        if (this._is3DDragging && mode === 'full') {
            const pct = Math.min(1, Math.max(0.05, this._dragPullDist / 400));
            const barW = 220;
            const barH = 14;
            const barY = -halfH + 112 + HudSafeArea.insets().bottom;
            hg.fillColor = new Color(16, 22, 32, 220);
            hg.roundRect(-barW / 2, barY, barW, barH, 6);
            hg.fill();
            hg.fillColor = pct > 0.72
                ? new Color(255, 86, 62, 255)
                : pct > 0.35
                    ? new Color(255, 206, 56, 255)
                    : new Color(76, 214, 255, 255);
            hg.roundRect(-barW / 2 + 2, barY + 2, (barW - 4) * pct, barH - 4, 4);
            hg.fill();
            hg.strokeColor = new Color(255, 255, 255, 200);
            hg.lineWidth = 1.5;
            hg.roundRect(-barW / 2, barY, barW, barH, 6);
            hg.stroke();
        }

        // 8. Fighter-Jet Cockpit HUD: horizon pitch brackets, boresight reticle & target lock-on diamond
        const hudCol = lockedTarget
            ? new Color(255, 68, 68, 235)
            : isAiming || jet > 0.1
                ? new Color(38, 255, 130, 225)
                : new Color(255, 255, 255, 175);
        hg.strokeColor = hudCol;
        hg.lineWidth = mode === 'full' ? 2.0 : 1.5;
        const brkX = mode === 'full' ? 42 : 26;
        const brkH = mode === 'full' ? 18 : 12;
        hg.moveTo(-brkX, horizonY - brkH); hg.lineTo(-brkX + 10, horizonY - brkH);
        hg.moveTo(-brkX, horizonY + brkH); hg.lineTo(-brkX + 10, horizonY + brkH);
        hg.moveTo(-brkX, horizonY - brkH); hg.lineTo(-brkX, horizonY + brkH);
        hg.moveTo(brkX, horizonY - brkH); hg.lineTo(brkX - 10, horizonY - brkH);
        hg.moveTo(brkX, horizonY + brkH); hg.lineTo(brkX - 10, horizonY + brkH);
        hg.moveTo(brkX, horizonY - brkH); hg.lineTo(brkX, horizonY + brkH);
        hg.moveTo(-12, horizonY); hg.lineTo(-4, horizonY);
        hg.moveTo(4, horizonY); hg.lineTo(12, horizonY);
        hg.moveTo(0, horizonY - 9); hg.lineTo(0, horizonY - 3);
        hg.moveTo(0, horizonY + 3); hg.lineTo(0, horizonY + 9);
        hg.stroke();

        if (lockedTarget) {
            const { sx: lx, sy: ly, size: ls } = lockedTarget;
            hg.strokeColor = new Color(255, 58, 58, 240);
            hg.lineWidth = 2;
            hg.moveTo(lx, ly + ls);
            hg.lineTo(lx + ls, ly);
            hg.lineTo(lx, ly - ls);
            hg.lineTo(lx - ls, ly);
            hg.close();
            hg.stroke();
        }

        if (mode === 'pip') {
            hg.strokeColor = new Color(36, 44, 56, 240);
            hg.lineWidth = 2.2;
            hg.roundRect(-W / 2 - 2, -H / 2 - 2, W + 4, H + 4, 7);
            hg.stroke();
        }

        if (this._fovLbl?.isValid) {
            this._fovLbl.string = lockedTarget ? `LOCK · ${centerDist}m` : `SHANGHAI ${centerDist}m`;
        }
        if (this._angLbl?.isValid) {
            const deg = ((camAngle * 180) / Math.PI + 360) % 360;
            const dirs = ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'];
            const compass = dirs[Math.round(deg / 45) % 8];
            this._angLbl.string = `${compass} ${deg.toFixed(0)}°`;
        }
    }

    /**
     * 360° Shanghai skyline panorama behind the raycasted street walls:
     *  - East (0°): Lujiazui (Oriental Pearl Tower, Shanghai Tower, SWFC, Jin Mao)
     *  - West (180°): The Bund historic waterfront & Customs House clock tower
     */
    private _drawShanghaiSkyline(
        g: Graphics,
        camAngle: number,
        fov: number,
        W: number,
        H: number,
        horizonY: number,
    ): void {
        const halfW = W * 0.5;
        const scaleH = H * 0.44;
        const projectX = (worldAng: number): number | null => {
            const rel = this._wrapAngle(worldAng - camAngle);
            if (Math.abs(rel) > fov * 0.72) return null;
            return -(rel / (fov * 0.5)) * halfW;
        };

        // Soft distant Pudong / Puxi city blocks all around the horizon
        g.fillColor = new Color(108, 142, 178, 175);
        for (let i = 0; i < 24; i++) {
            const a = (i / 24) * Math.PI * 2;
            const sx = projectX(a);
            if (sx === null) continue;
            const bw = W * 0.045;
            const bh = scaleH * (0.22 + ((i * 7) % 5) * 0.08);
            g.rect(sx - bw / 2, horizonY, bw, bh);
        }
        g.fill();

        // Oriental Pearl Tower (East, ~10°)
        const pearlX = projectX(0.18);
        if (pearlX !== null) {
            const towerH = scaleH * 0.88;
            g.fillColor = new Color(94, 126, 166, 230);
            // Tripod legs & central shaft
            g.rect(pearlX - 3, horizonY, 6, towerH * 0.76);
            g.moveTo(pearlX - 16, horizonY);
            g.lineTo(pearlX - 4, horizonY + towerH * 0.25);
            g.lineTo(pearlX + 4, horizonY + towerH * 0.25);
            g.lineTo(pearlX + 16, horizonY);
            g.close();
            g.fill();
            // Tall needle spire
            g.rect(pearlX - 1.2, horizonY + towerH * 0.74, 2.4, towerH * 0.28);
            g.fill();
            // Iconic twin pink/pearl spheres
            g.fillColor = new Color(214, 118, 152, 235);
            g.circle(pearlX, horizonY + towerH * 0.28, Math.max(7, W * 0.015));
            g.circle(pearlX, horizonY + towerH * 0.62, Math.max(5, W * 0.011));
            g.circle(pearlX, horizonY + towerH * 0.78, Math.max(2.5, W * 0.005));
            g.fill();
        }

        // Shanghai Tower (East-Southeast, ~-8°)
        const shX = projectX(-0.14);
        if (shX !== null) {
            const h = scaleH * 0.96;
            const bw = Math.max(12, W * 0.028);
            g.fillColor = new Color(86, 124, 168, 225);
            g.moveTo(shX - bw * 0.55, horizonY);
            g.lineTo(shX - bw * 0.3, horizonY + h);
            g.lineTo(shX + bw * 0.35, horizonY + h * 0.94);
            g.lineTo(shX + bw * 0.55, horizonY);
            g.close();
            g.fill();
        }

        // Shanghai World Financial Center ("Bottle Opener", ~-20°)
        const swfcX = projectX(-0.35);
        if (swfcX !== null) {
            const h = scaleH * 0.84;
            const bw = Math.max(11, W * 0.025);
            g.fillColor = new Color(78, 112, 154, 225);
            g.moveTo(swfcX - bw * 0.52, horizonY);
            g.lineTo(swfcX - bw * 0.36, horizonY + h);
            g.lineTo(swfcX + bw * 0.36, horizonY + h);
            g.lineTo(swfcX + bw * 0.52, horizonY);
            g.close();
            g.fill();
            // Iconic sky cutout window at the top
            g.fillColor = new Color(116, 180, 244, 240);
            g.rect(swfcX - bw * 0.2, horizonY + h * 0.82, bw * 0.4, h * 0.1);
            g.fill();
        }

        // The Bund Customs House Clock Tower (West, ~180°)
        const bundX = projectX(Math.PI);
        if (bundX !== null) {
            const h = scaleH * 0.62;
            const bw = Math.max(18, W * 0.042);
            g.fillColor = new Color(138, 134, 126, 220);
            g.rect(bundX - bw * 0.5, horizonY, bw, h * 0.58);
            g.rect(bundX - bw * 0.22, horizonY + h * 0.58, bw * 0.44, h * 0.32);
            g.moveTo(bundX - bw * 0.24, horizonY + h * 0.9);
            g.lineTo(bundX, horizonY + h);
            g.lineTo(bundX + bw * 0.24, horizonY + h * 0.9);
            g.close();
            g.fill();
            // Lit clock face
            g.fillColor = new Color(255, 236, 168, 230);
            g.circle(bundX, horizonY + h * 0.76, Math.max(3, bw * 0.13));
            g.fill();
        }
    }

    private _detectCoinTint(coin: Node): Color {
        const ring = coin.getChildByName('LadderRing');
        if (ring) {
            const g = ring.getComponent(Graphics);
            if (g) return g.strokeColor;
        }
        return new Color(235, 42, 42, 255);
    }

    private _castWallAndBlockers(
        ox: number,
        oy: number,
        dx: number,
        dy: number,
        hw: number,
        hh: number,
        blockers: Blocker2D[],
    ): WallHit {
        let bestDist = 1e9;
        let kind: 'wallNS' | 'wallEW' | 'blocker' = 'wallNS';
        let shade = 1.0;

        if (Math.abs(dx) > 1e-6) {
            const tx = ((dx > 0 ? hw : -hw) - ox) / dx;
            if (tx >= 0 && tx < bestDist) {
                bestDist = tx;
                kind = 'wallEW';
                shade = 0.82;
            }
        }
        if (Math.abs(dy) > 1e-6) {
            const ty = ((dy > 0 ? hh : -hh) - oy) / dy;
            if (ty >= 0 && ty < bestDist) {
                bestDist = ty;
                kind = 'wallNS';
                shade = 1.0;
            }
        }

        for (let i = 0; i < blockers.length; i++) {
            const b = blockers[i];
            const fx = ox - b.x;
            const fy = oy - b.y;
            const proj = fx * dx + fy * dy;
            if (proj > 0) continue;
            const disc = proj * proj - (fx * fx + fy * fy - b.r * b.r);
            if (disc < 0) continue;
            const t = -proj - Math.sqrt(disc);
            if (t > 0.5 && t < bestDist) {
                bestDist = t;
                kind = 'blocker';
                const hx = ox + dx * t - b.x;
                const hy = oy + dy * t - b.y;
                const nDot = Math.abs((hx * dx + hy * dy) / Math.max(1, b.r));
                shade = 0.62 + 0.38 * Math.min(1, nDot);
            }
        }

        return { dist: bestDist, kind, shade };
    }

    private _findInteractiveShooter(gl: GameLogic): Node | null {
        for (const child of gl.coinGroup.children) {
            if (!child.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl || !ctrl.allowedOperation) continue;
            if (!gl.ladderCanPlayerLaunch(child)) continue;
            return child;
        }
        return null;
    }

    private _findShooter(gl: GameLogic): Node | null {
        if (gl.activeShotCoin?.isValid && gl.activeShotCoin.active) return gl.activeShotCoin;
        let fallback: Node | null = null;
        for (const child of gl.coinGroup.children) {
            if (!child.isValid || !child.active) continue;
            const ctrl = child.getComponent(CoinController);
            if (!ctrl) continue;
            if (ctrl.isDragging) return child;
            if (ctrl.allowedOperation) return child;
            if (!fallback) fallback = child;
        }
        return fallback;
    }

    private _nearestCoin(gl: GameLogic, shooter: Node): Node | null {
        let best: Node | null = null;
        let bestD = Infinity;
        for (const child of gl.coinGroup.children) {
            if (child === shooter || !child.isValid || !child.active) continue;
            if (!child.getComponent(CoinController)) continue;
            const d = Math.hypot(child.position.x - shooter.position.x, child.position.y - shooter.position.y);
            if (d < bestD) { bestD = d; best = child; }
        }
        return best;
    }

    private _wrapAngle(a: number): number {
        while (a > Math.PI) a -= Math.PI * 2;
        while (a < -Math.PI) a += Math.PI * 2;
        return a;
    }

    private _lerpAngle(a: number, b: number, t: number): number {
        return a + this._wrapAngle(b - a) * t;
    }
}
