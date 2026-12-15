/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/container.ts
 * 同步命令：node tools/sync-core.mjs
 */
/**
 * 肚子（容器）：一个圆角矩形的封闭腔体，腔体壁上开 A、B 两个口子。
 *
 * 肠道整条放在里面，两头钉在 A（入口）和 B（肛门）上，
 * 中间在腔体内按蛇形盘绕。容器壁负责把肠道挡在腔内。
 */
export interface BellyOpening {
  x: number;
  y: number;
  /** 开口半径：管节点在这个圆内时不受容器壁约束 */
  radius: number;
}

export interface BellySpec {
  cx: number;
  cy: number;
  /** 半宽 / 半高（到圆角之前的矩形） */
  hw: number;
  hh: number;
  corner: number;
  openings: BellyOpening[];
}

export class Belly {
  readonly cx: number;
  readonly cy: number;
  readonly hw: number;
  readonly hh: number;
  readonly corner: number;
  readonly openings: BellyOpening[];

  constructor(spec: BellySpec) {
    this.cx = spec.cx;
    this.cy = spec.cy;
    this.hw = spec.hw;
    this.hh = spec.hh;
    this.corner = spec.corner;
    this.openings = spec.openings;
  }

  /** 有符号深度：> 0 在腔体内部，< 0 在外面 */
  depth(x: number, y: number): number {
    const qx = Math.abs(x - this.cx) - (this.hw - this.corner);
    const qy = Math.abs(y - this.cy) - (this.hh - this.corner);
    const ax = Math.max(qx, 0);
    const ay = Math.max(qy, 0);
    const outside = Math.hypot(ax, ay);
    const inside = Math.min(Math.max(qx, qy), 0);
    return -(outside + inside - this.corner);
  }

  /** 指向腔体内部的单位法线 */
  inwardNormal(x: number, y: number): [number, number] {
    const sx = x >= this.cx ? 1 : -1;
    const sy = y >= this.cy ? 1 : -1;
    const qx = Math.abs(x - this.cx) - (this.hw - this.corner);
    const qy = Math.abs(y - this.cy) - (this.hh - this.corner);
    if (qx > 0 && qy > 0) {
      const l = Math.hypot(qx, qy) || 1;
      return [-(sx * qx) / l, -(sy * qy) / l];
    }
    if (qx > qy) return [-sx, 0];
    return [0, -sy];
  }

  inOpening(x: number, y: number): boolean {
    for (const o of this.openings) {
      const dx = x - o.x;
      const dy = y - o.y;
      if (dx * dx + dy * dy <= o.radius * o.radius) return true;
    }
    return false;
  }

  /**
   * 供渲染用的边界折线：沿圆角矩形走一圈，遇到开口就断开。
   * 返回若干条折线（每条是 [x0,y0,x1,y1,...] 的扁平数组）。
   */
  outline(step = 0.25): number[][] {
    const pts: Array<[number, number]> = [];
    const { cx, cy, hw, hh, corner: r } = this;
    const pushArc = (ox: number, oy: number, a0: number, a1: number): void => {
      const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / step));
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((a1 - a0) * i) / n;
        pts.push([ox + Math.cos(a) * r, oy + Math.sin(a) * r]);
      }
    };
    const pushLine = (x0: number, y0: number, x1: number, y1: number): void => {
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
      for (let i = 0; i <= n; i++) {
        pts.push([x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
      }
    };

    // 从顶部左端开始，顺时针
    pushLine(cx - hw + r, cy + hh, cx + hw - r, cy + hh);
    pushArc(cx + hw - r, cy + hh - r, Math.PI / 2, 0);
    pushLine(cx + hw, cy + hh - r, cx + hw, cy - hh + r);
    pushArc(cx + hw - r, cy - hh + r, 0, -Math.PI / 2);
    pushLine(cx + hw - r, cy - hh, cx - hw + r, cy - hh);
    pushArc(cx - hw + r, cy - hh + r, -Math.PI / 2, -Math.PI);
    pushLine(cx - hw, cy - hh + r, cx - hw, cy + hh - r);
    pushArc(cx - hw + r, cy + hh - r, Math.PI, Math.PI / 2);

    // 按开口断开
    const runs: number[][] = [];
    let cur: number[] = [];
    const flush = (): void => {
      if (cur.length >= 6) runs.push(cur);
      cur = [];
    };
    for (const p of pts) {
      if (this.inOpening(p[0], p[1])) {
        flush();
      } else {
        cur.push(p[0], p[1]);
      }
    }
    flush();
    return runs;
  }
}
