import { Color, Graphics, Label, Node, Sprite, UITransform, Widget } from 'cc';

/** Warm sketchbook paper & colored-pencil palette inspired by kid's crayon drawings. */
export const SKETCH_PAPER = new Color(250, 246, 232, 248);
export const SKETCH_INK = new Color(46, 40, 34, 238);
export const SKETCH_RED = new Color(204, 88, 72, 220);
export const SKETCH_BLUE = new Color(84, 138, 198, 220);
export const SKETCH_GREEN = new Color(108, 174, 78, 225);
export const SKETCH_YELLOW = new Color(238, 206, 92, 230);
export const SKETCH_BROWN = new Color(148, 98, 66, 220);

/** Deterministic tiny PRNG so wobbly hand-drawn lines stay stable without flickering. */
function rng(seed: number): () => number {
    let s = (seed * 9301 + 49297) % 233280;
    if (s < 0) s += 233280;
    return () => {
        s = (s * 9301 + 49297) % 233280;
        return s / 233280;
    };
}

/**
 * Kid-style colored-pencil & crayon drawing primitives for Cocos Graphics.
 * Deliberately imperfect: wobbly hand-traced lines, overshot corners, and
 * diagonal crayon scribble hatch fills.
 */
export class SketchDraw {
    /** Draw one slightly wobbly hand-drawn pencil segment with optional overshoot. */
    public static line(
        g: Graphics,
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        rand: () => number,
        wobble = 2.4,
        overshoot = 3.5,
    ): void {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.max(1, Math.hypot(dx, dy));
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy;
        const ny = ux;

        const sx = x0 - ux * (rand() * overshoot);
        const sy = y0 - uy * (rand() * overshoot);
        const ex = x1 + ux * (rand() * overshoot);
        const ey = y1 + uy * (rand() * overshoot);

        const steps = Math.max(2, Math.min(8, Math.round(len / 55)));
        g.moveTo(sx, sy);
        for (let i = 1; i < steps; i++) {
            const t = i / steps;
            const j = (rand() - 0.5) * 2 * wobble;
            g.lineTo(sx + (ex - sx) * t + nx * j, sy + (ey - sy) * t + ny * j);
        }
        g.lineTo(ex, ey);
    }

    /**
     * Draw a hand-sketched rectangular panel or button with:
     *  - Warm sketchbook paper fill
     *  - Uneven diagonal colored-pencil scribble hatch fill
     *  - Double-traced wobbly graphite pencil outline with slightly overshot corners
     */
    public static box(
        g: Graphics,
        x: number,
        y: number,
        w: number,
        h: number,
        crayonColor: Color,
        seed: number,
        opts?: { paperBase?: boolean; scribbleDensity?: number; inkWidth?: number; wobble?: number },
    ): void {
        const rand = rng(seed);
        const wobble = opts?.wobble ?? 2.4;
        const inkW = opts?.inkWidth ?? 2.4;
        const paper = opts?.paperBase !== false;

        // Slightly crooked 4 corners
        const tl = { x: x + (rand() - 0.5) * wobble * 1.4, y: y + h + (rand() - 0.5) * wobble * 1.4 };
        const tr = { x: x + w + (rand() - 0.5) * wobble * 1.4, y: y + h + (rand() - 0.5) * wobble * 1.4 };
        const br = { x: x + w + (rand() - 0.5) * wobble * 1.4, y: y + (rand() - 0.5) * wobble * 1.4 };
        const bl = { x: x + (rand() - 0.5) * wobble * 1.4, y: y + (rand() - 0.5) * wobble * 1.4 };

        // 1. Paper / base fill
        g.fillColor = paper ? SKETCH_PAPER : new Color(crayonColor.r, crayonColor.g, crayonColor.b, 215);
        g.moveTo(tl.x, tl.y);
        g.lineTo(tr.x, tr.y);
        g.lineTo(br.x, br.y);
        g.lineTo(bl.x, bl.y);
        g.close();
        g.fill();

        // 2. Soft crayon wash + diagonal hand-scribbled pencil strokes
        g.fillColor = new Color(crayonColor.r, crayonColor.g, crayonColor.b, paper ? 52 : 115);
        g.moveTo(tl.x + 2, tl.y - 2);
        g.lineTo(tr.x - 2, tr.y - 2);
        g.lineTo(br.x - 2, br.y + 2);
        g.lineTo(bl.x + 2, bl.y + 2);
        g.close();
        g.fill();

        const rawSpacing = Math.max(5, opts?.scribbleDensity ?? 10);
        g.strokeColor = new Color(crayonColor.r, crayonColor.g, crayonColor.b, paper ? 140 : 185);
        g.lineWidth = 2.6;
        const span = w + h;
        // Cap total diagonal hatch strokes so large panels never overflow WebGL Graphics buffers.
        const spacing = Math.max(rawSpacing, span / 110);
        for (let d = 5; d < span - 4; d += spacing + rand() * 3.5) {
            const xA = x + Math.max(2, d - h + 3) + (rand() - 0.5) * 3;
            const yA = y + Math.min(h - 2, d + 2) + (rand() - 0.5) * 3;
            const xB = x + Math.min(w - 2, d + 2) + (rand() - 0.5) * 3;
            const yB = y + Math.max(2, d - w + 3) + (rand() - 0.5) * 3;
            if (Math.hypot(xB - xA, yB - yA) > 4) {
                g.moveTo(xA, yA);
                g.lineTo(xB, yB);
            }
        }
        g.stroke();

        // 3. Double-traced wobbly graphite pencil outline (like a kid going over the box twice)
        g.strokeColor = SKETCH_INK;
        g.lineWidth = inkW;
        for (let pass = 0; pass < 2; pass++) {
            const wPass = pass === 0 ? wobble : wobble * 1.35;
            const ov = pass === 0 ? 4 : 2.5;
            if (pass === 1) {
                g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, 145);
                g.lineWidth = inkW * 0.72;
            }
            SketchDraw.line(g, tl.x, tl.y, tr.x, tr.y, rand, wPass, ov);
            SketchDraw.line(g, tr.x, tr.y, br.x, br.y, rand, wPass, ov);
            SketchDraw.line(g, br.x, br.y, bl.x, bl.y, rand, wPass, ov);
            SketchDraw.line(g, bl.x, bl.y, tl.x, tl.y, rand, wPass, ov);
            g.stroke();
        }
    }

    /** Hand-sketched wobbly circle (for sun, play badges, round buttons). */
    public static circle(
        g: Graphics,
        cx: number,
        cy: number,
        r: number,
        crayonColor: Color,
        seed: number,
    ): void {
        const rand = rng(seed);
        const segs = 18;

        // Crayon fill polygon
        g.fillColor = new Color(crayonColor.r, crayonColor.g, crayonColor.b, 195);
        for (let i = 0; i < segs; i++) {
            const a = (i / segs) * Math.PI * 2;
            const rr = r * (0.94 + rand() * 0.12);
            const px = cx + Math.cos(a) * rr;
            const py = cy + Math.sin(a) * rr;
            if (i === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
        }
        g.close();
        g.fill();

        // Diagonal crayon scribble hatch inside the circle
        g.strokeColor = new Color(crayonColor.r, crayonColor.g, crayonColor.b, 225);
        g.lineWidth = 2.4;
        for (let off = -r * 0.75; off <= r * 0.75; off += 6.5) {
            const half = Math.sqrt(Math.max(0, r * r * 0.85 - off * off));
            const ca = Math.cos(0.75);
            const sa = Math.sin(0.75);
            const mx = cx - sa * off;
            const my = cy + ca * off;
            g.moveTo(mx - ca * half, my - sa * half);
            g.lineTo(mx + ca * half, my + sa * half);
        }
        g.stroke();

        // Wobbly double-traced pencil loop
        g.strokeColor = SKETCH_INK;
        g.lineWidth = 2.2;
        for (let pass = 0; pass < 2; pass++) {
            if (pass === 1) {
                g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, 135);
                g.lineWidth = 1.4;
            }
            for (let i = 0; i <= segs + 1; i++) {
                const a = (i / segs) * Math.PI * 2;
                const rr = r * (0.95 + rand() * 0.11);
                const px = cx + Math.cos(a) * rr;
                const py = cy + Math.sin(a) * rr;
                if (i === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.stroke();
        }
    }

    /** Style a Label with warm hand-drawn sketchbook marker/pencil ink. */
    public static styleLabel(lbl: Label, darkInk: boolean = true): void {
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Comic Sans MS, Chalkboard SE, Marker Felt, Arial';
        lbl.isBold = true;
        if (darkInk) {
            lbl.color = SKETCH_INK;
            lbl.enableOutline = true;
            lbl.outlineColor = new Color(255, 252, 240, 210);
            lbl.outlineWidth = 2;
        } else {
            lbl.color = new Color(255, 252, 240, 255);
            lbl.enableOutline = true;
            lbl.outlineColor = SKETCH_INK;
            lbl.outlineWidth = 3;
        }
    }

    /**
     * Attach the shared kid's crayon sketchbook paper backdrop (cream paper,
     * yellow sun, wobbly blue clouds, brown ground line, green grass, graphite border)
     * to any scene Canvas so Main Menu, Level Select, and Gameplay share one cohesive style.
     */
    public static attachPaperBackdrop(canvas: Node, siblingIdx = 1): void {
        if (!canvas?.isValid || canvas.getChildByName('SketchPaperBackdrop')) return;
        const n = new Node('SketchPaperBackdrop');
        n.layer = canvas.layer;
        canvas.addChild(n);
        n.setSiblingIndex(Math.max(0, Math.min(siblingIdx, canvas.children.length - 1)));
        const ut = canvas.getComponent(UITransform);
        const w = ut?.width || 1280;
        const h = ut?.height || 720;
        n.addComponent(UITransform).setContentSize(w, h);
        const wgt = n.addComponent(Widget);
        wgt.isAlignTop = wgt.isAlignBottom = wgt.isAlignLeft = wgt.isAlignRight = true;
        wgt.top = wgt.bottom = wgt.left = wgt.right = 0;
        wgt.updateAlignment();

        const g = n.addComponent(Graphics);
        g.fillColor = new Color(248, 244, 232, 248);
        g.rect(-w / 2 - 240, -h / 2 - 240, w + 480, h + 480);
        g.fill();

        // Yellow crayon sun (top-right)
        SketchDraw.circle(g, w / 2 - 110, h / 2 - 96, 52, SKETCH_YELLOW, 501);

        // Wobbly light-blue crayon clouds
        g.strokeColor = new Color(112, 160, 206, 175);
        g.lineWidth = 2.4;
        const drawCloud = (cx: number, cy: number, sc: number) => {
            g.moveTo(cx - 50 * sc, cy);
            g.lineTo(cx - 26 * sc, cy + 16 * sc);
            g.lineTo(cx - 4 * sc, cy + 26 * sc);
            g.lineTo(cx + 22 * sc, cy + 14 * sc);
            g.lineTo(cx + 48 * sc, cy + 2 * sc);
            g.lineTo(cx + 24 * sc, cy - 8 * sc);
            g.lineTo(cx - 18 * sc, cy - 10 * sc);
            g.close();
            g.stroke();
        };
        drawCloud(-w * 0.22, h * 0.34, 1.12);
        drawCloud(w * 0.14, h * 0.36, 0.88);

        // Wobbly brown crayon ground line + green grass tufts
        const rand = rng(77);
        g.strokeColor = SKETCH_BROWN;
        g.lineWidth = 3;
        SketchDraw.line(g, -w / 2 + 24, -h / 2 + 52, w / 2 - 24, -h / 2 + 56, rand, 4.2, 4);
        g.stroke();

        g.strokeColor = SKETCH_GREEN;
        g.lineWidth = 2.4;
        for (let gx = -w / 2 + 60; gx < w / 2 - 60; gx += 120) {
            const gy = -h / 2 + 53;
            for (let k = 0; k < 5; k++) {
                const bx = gx + k * 7;
                g.moveTo(bx, gy);
                g.lineTo(bx + (rand() - 0.5) * 14, gy + 16 + rand() * 20);
            }
        }
        g.stroke();

        // Wobbly graphite sketchbook border around the screen
        g.strokeColor = new Color(SKETCH_INK.r, SKETCH_INK.g, SKETCH_INK.b, 155);
        g.lineWidth = 2.6;
        SketchDraw.line(g, -w / 2 + 16, h / 2 - 16, w / 2 - 16, h / 2 - 16, rand, 3, 6);
        SketchDraw.line(g, w / 2 - 16, h / 2 - 16, w / 2 - 16, -h / 2 + 16, rand, 3, 6);
        SketchDraw.line(g, w / 2 - 16, -h / 2 + 16, -w / 2 + 16, -h / 2 + 16, rand, 3, 6);
        SketchDraw.line(g, -w / 2 + 16, -h / 2 + 16, -w / 2 + 16, h / 2 - 16, rand, 3, 6);
        g.stroke();
    }

    /**
     * Restyle an existing scene Button or Panel node into a consistent hand-drawn
     * crayon box while preserving its Sprite icon (when `keepSprite` is true) and Labels.
     */
    public static sketchifyNode(
        node: Node | null | undefined,
        crayonColor: Color,
        seed: number,
        opts?: { tilt?: number; paperBase?: boolean; keepSprite?: boolean; scribbleDensity?: number; styleLabels?: boolean },
    ): void {
        if (!node?.isValid) return;
        const ut = node.getComponent(UITransform);
        const w = ut?.width || 120;
        const h = ut?.height || 56;
        const rootSprite = node.getComponent(Sprite);
        if (rootSprite) {
            if (opts?.keepSprite) {
                // In Cocos Creator a node's own Sprite renders BEFORE all children, so a child
                // SketchBg would cover it. Mirror the icon Sprite onto a child above SketchBg.
                let iconNode = node.getChildByName('SketchIconOverlay');
                if (!iconNode) {
                    iconNode = new Node('SketchIconOverlay');
                    iconNode.layer = node.layer;
                    node.addChild(iconNode);
                    iconNode.addComponent(UITransform).setContentSize(w * 0.72, h * 0.72);
                }
                const iconSp = iconNode.getComponent(Sprite) ?? iconNode.addComponent(Sprite);
                iconSp.sizeMode = Sprite.SizeMode.CUSTOM;
                iconSp.type = Sprite.Type.SIMPLE;
                if (rootSprite.spriteFrame) iconSp.spriteFrame = rootSprite.spriteFrame;
                iconSp.color = rootSprite.color;
            }
            rootSprite.enabled = false;
        }
        if (opts?.tilt !== undefined) node.angle = opts.tilt;

        let bg = node.getChildByName('SketchBg');
        if (!bg) {
            bg = new Node('SketchBg');
            bg.layer = node.layer;
            node.addChild(bg);
            bg.setSiblingIndex(0);
            bg.addComponent(UITransform).setContentSize(w, h);
        } else {
            bg.setSiblingIndex(0);
        }
        const g = bg.getComponent(Graphics) ?? bg.addComponent(Graphics);
        g.clear();
        SketchDraw.box(g, -w / 2, -h / 2, w, h, crayonColor, seed, {
            paperBase: opts?.paperBase ?? false,
            scribbleDensity: opts?.scribbleDensity ?? 9,
            inkWidth: 2.6,
            wobble: Math.min(2.8, Math.max(1.6, Math.min(w, h) * 0.04)),
        });

        const iconOverlay = node.getChildByName('SketchIconOverlay');
        if (iconOverlay?.isValid) iconOverlay.setSiblingIndex(node.children.length - 1);

        if (opts?.styleLabels !== false) {
            const labels = node.getComponentsInChildren(Label);
            for (const lbl of labels) {
                SketchDraw.styleLabel(lbl, true);
            }
        }
    }
}
