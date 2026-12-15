/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/world.ts
 * 同步命令：node tools/sync-core.mjs
 */
import { Pool } from './pool';
import { Constraints } from './constraints';
import { Intestine } from './tube';
import { Belly } from './container';
import { Chunk, buildChunk, splitChunk } from './chunk';
import type { PoopPhysicsProfile, PoopState } from './chunk';

/** 手（手形状的鼠标）状态 */
export interface HandState {
  active: boolean;
  x: number;
  y: number;
  /** 抓取半径（世界单位） */
  radius: number;
  /** 弹簧刚度 */
  stiffness: number;
  /** 阻尼 */
  damping: number;
  /** 按下瞬间手在肠腔内侧还是外侧：1 = 内壁，0 = 外壁 */
  side: number;
  /** 力的分布宽度（以节点数计，高斯 sigma） */
  arcSigma: number;
}

export const PROFILES: Record<PoopState, PoopPhysicsProfile> = {
  SOLID: {
    state: 'SOLID',
    hardness: 0.95,
    brittleThreshold: 0.11,
    viscosity: 0.6,
    elasticity: 0.85,
    deformability: 0.15,
  },
  SEMI: {
    state: 'SEMI',
    hardness: 0.5,
    brittleThreshold: 0.26,
    viscosity: 0.38,
    elasticity: 0.45,
    deformability: 0.6,
  },
  LIQUID: {
    state: 'LIQUID',
    hardness: 0.1,
    brittleThreshold: 0.9,
    viscosity: 0.14,
    elasticity: 0.06,
    deformability: 1.0,
  },
};

export interface WaterRegion {
  x: number;
  y: number;
  rx: number;
  ry: number;
  /** 每秒提升的湿润度 */
  rate: number;
}

export interface WorldConfig {
  gravity: number;
  substeps: number;
  iterations: number;
  /** 0 = 硬管壁，1 = 很软 */
  wallSoftness: number;
  /** 玩家按住 PUSH 时沿肠道切线施加的加速度 */
  pushAccel: number;
  frictionGain: number;
  linearDamping: number;
  /** 速度上限，防止约束修正把速度推爆 */
  maxSpeed: number;
}

export const DEFAULT_CFG: WorldConfig = {
  // 重力全部关掉：肠道不再自己下垂，形变完全来自手和推力
  gravity: 0,
  substeps: 4,
  // 肠道现在是长链，约束收敛需要更多迭代
  iterations: 8,
  wallSoftness: 0.55,
  pushAccel: 26,
  frictionGain: 1.6,
  linearDamping: 0.4,
  maxSpeed: 22,
};

export interface StepStats {
  particleCount: number;
  constraintCount: number;
  chunkCount: number;
  splits: number;
}

export class World {
  pool: Pool;
  cons: Constraints;
  tube: Intestine;
  chunks: Chunk[] = [];
  water: WaterRegion | null = null;
  cfg: WorldConfig;
  time = 0;
  frame = 0;
  push = 0; // 0..1
  /** 肚子（容器）：肠子被它挡在腔内 */
  belly: Belly | null = null;
  /** 手：给肠壁施加各个方向的力 */
  hand: HandState = {
    active: false,
    x: 0,
    y: 0,
    radius: 1.6,
    stiffness: 240,
    damping: 43,
    side: 0,
    arcSigma: 2.5,
  };
  events: string[] = [];
  active: number[] = [];
  probeOf: Int32Array;
  private byId = new Map<number, Chunk>();
  private splits = 0;
  /** 已成功排出的块数 */
  passed = 0;
  /** 是否把越过肛门的块移出模拟（基准测试里关掉，保证计数恒定） */
  reapEnabled = true;

  constructor(
    pool: Pool,
    cons: Constraints,
    tube: Intestine,
    cfg: WorldConfig,
  ) {
    this.pool = pool;
    this.cons = cons;
    this.tube = tube;
    this.cfg = cfg;
    this.probeOf = new Int32Array(pool.cap).fill(-1);
  }

  addChunk(c: Chunk): void {
    this.chunks.push(c);
    this.byId.set(c.id, c);
  }

  private refreshActive(): void {
    this.active.length = 0;
    this.probeOf.fill(-1, 0, this.pool.n);
    for (const c of this.chunks) {
      if (!c.alive) continue;
      for (const pi of c.parts) {
        this.probeOf[pi] = this.active.length;
        this.active.push(pi);
      }
    }
  }

  chunkOf(pi: number): Chunk | null {
    const id = this.pool.owner[pi]!;
    const c = this.byId.get(id);
    return c !== undefined && c.alive ? c : null;
  }

  /** 按下手：记录手在肠腔内侧还是外侧，决定它是顶内壁还是按外壁 */
  grabAt(x: number, y: number): void {
    this.hand.x = x;
    this.hand.y = y;
    this.hand.active = true;
    const probe = this.tube.handProbe(this.pool, x, y);
    this.hand.side = probe.dist < probe.radius ? 1 : 0;
  }

  releaseHand(): void {
    this.hand.active = false;
  }

  /**
   * 手施加的弹簧力：沿「弧长」用高斯权重把力摊到一片连续节点上。
   *
   * 为什么不按欧氏距离取邻域：肠子盘成 5 层，层与层之间只隔一条缝，
   * 按距离取会把相邻两层一起吸过来、两处一起鼓，看起来就像"蹦出一个折角"。
   * 按弧长取则永远只拉起同一段管子，且力的过渡是平滑的。
   */
  private applyHandForces(dt: number): void {
    const h = this.hand;
    if (!h.active) return;
    const { pool, tube } = this;
    const probe = tube.handProbe(pool, h.x, h.y);
    const center = probe.seg + probe.t; // 最近点在线段上的连续位置
    const sigma = Math.max(0.6, h.arcSigma);
    const cutoff = Math.ceil(sigma * 2.5);

    // 归一化用的权重和（保证总刚度不随窗口大小飘）
    let wsum = 0;
    for (let k = -cutoff; k <= cutoff; k++) wsum += Math.exp(-(k * k) / (2 * sigma * sigma));
    wsum = Math.max(1e-6, wsum);

    const i0 = Math.max(0, Math.floor(center - cutoff));
    const i1 = Math.min(tube.n - 1, Math.ceil(center + cutoff));
    for (let i = i0; i <= i1; i++) {
      const d = i - center;
      const w = Math.exp(-(d * d) / (2 * sigma * sigma)) / wsum;
      const si = tube.spine[i]!;
      const dx = h.x - pool.px[si]!;
      const dy = h.y - pool.py[si]!;
      pool.vx[si] = pool.vx[si]! + (h.stiffness * w * dx - h.damping * w * pool.vx[si]!) * dt;
      pool.vy[si] = pool.vy[si]! + (h.stiffness * w * dy - h.damping * w * pool.vy[si]!) * dt;
    }
  }

  /** 把肠道的中心线节点压在肚子里，管壁不许穿出容器壁（开口处除外） */
  private confineToBelly(): void {
    const belly = this.belly;
    if (!belly) return;
    const { pool, tube } = this;
    for (let i = 0; i < tube.n; i++) {
      const si = tube.spine[i]!;
      if (pool.im[si]! === 0) continue;
      const x = pool.px[si]!;
      const y = pool.py[si]!;
      if (belly.inOpening(x, y)) continue;
      const depth = belly.depth(x, y);
      const minDepth = tube.radius[i]! + 0.04;
      if (depth >= minDepth) continue;
      const nrm = belly.inwardNormal(x, y);
      const push = Math.min(minDepth - depth, 0.5);
      pool.px[si] = x + nrm[0] * push;
      pool.py[si] = y + nrm[1] * push;
    }
  }

  /** 手贴壁时改变管径：手在内壁往外顶 = 鼓起；手在外壁往里按 = 瘪下 */
  private updateHandRadius(dt: number): void {
    const h = this.hand;
    if (!h.active) return;
    const { pool, tube } = this;
    const probe = tube.handProbe(pool, h.x, h.y);
    const r = probe.radius;
    const d = probe.dist;
    if (h.side === 1) {
      // 内壁：手越过壁面（更靠外）才说明顶到了
      if (d > r + 0.02) {
        tube.pushRadius(pool, probe.seg, probe.t, Math.min(d, 2.4), 1);
      }
    } else {
      // 外壁：手越过壁面（更靠内）才说明按到了
      if (d < r - 0.02) {
        tube.pushRadius(pool, probe.seg, probe.t, Math.max(d, 0.06), 1);
      }
    }
  }

  step(dt: number): StepStats {
    const { pool, cons, tube, cfg } = this;
    const steps = cfg.substeps;
    const h = dt / steps;
    this.refreshActive();

    // 手贴壁：每帧判定一次内壁/外壁接触，改该处管径
    this.updateHandRadius(dt);
    tube.updateRadius(dt);
    tube.clampRadiusByCurvature(pool);

    for (let s = 0; s < steps; s++) {
      tube.updateProbes(pool, this.active);

      // 手施加的弹簧力（在预测之前改速度，让约束去收敛）
      this.applyHandForces(h);

      // --- 预测 ---
      for (let i = 0; i < pool.n; i++) {
        const im = pool.im[i]!;
        if (im === 0) continue;
        let vx = pool.vx[i]!;
        let vy = pool.vy[i]!;
        vy += cfg.gravity * h;
        if (this.push > 0) {
          const k = this.probeOf[i]!;
          if (k >= 0) {
            const pr = tube.probes[k]!;
            const a = cfg.pushAccel * this.push * h;
            vx += pr.tx * a;
            vy += pr.ty * a;
          }
        }
        pool.vx[i] = vx;
        pool.vy[i] = vy;
        pool.pxPrev[i] = pool.px[i]!;
        pool.pyPrev[i] = pool.py[i]!;
        pool.px[i] = pool.px[i]! + vx * h;
        pool.py[i] = pool.py[i]! + vy * h;
      }

      // --- 约束求解：距离 + 形状匹配 + 管壁，三者一起迭代 ---
      cons.resetLambda();
      for (let it = 0; it < cfg.iterations; it++) {
        cons.solve(pool, h);
        const ks = 1 / cfg.iterations;
        for (const c of this.chunks) {
          if (!c.alive) continue;
          c.shapeMatch(pool, c.rigidStiffness * ks);
        }
        for (let k = 0; k < this.active.length; k++) {
          const pi = this.active[k]!;
          const c = this.chunkOf(pi);
          const e = c ? 1 - c.effHardness : 0.5;
          tube.confine(pool, k, pi, e, cfg.wallSoftness);
        }
        // 肠壁不出肚子
        this.confineToBelly();
      }

      // --- 速度回写 + 各向异性摩擦 ---
      const invH = 1 / h;
      for (let i = 0; i < pool.n; i++) {
        const im = pool.im[i]!;
        if (im === 0) continue;
        let vx = (pool.px[i]! - pool.pxPrev[i]!) * invH;
        let vy = (pool.py[i]! - pool.pyPrev[i]!) * invH;
        const k = this.probeOf[i]!;
        if (k >= 0) {
          const pr = tube.probes[k]!;
          if (pr.inside) {
            const vt = vx * pr.tx + vy * pr.ty;
            // contact 是本子步内累计的法向修正量，作为法向冲量代理
            const squeeze = Math.min(1, pr.contact);
            const ch = this.chunkOf(i);
            const mu = ch ? ch.profile.viscosity : 0.3;
            const damp = Math.min(0.95, mu * squeeze * cfg.frictionGain);
            vx -= pr.tx * vt * damp;
            vy -= pr.ty * vt * damp;
          }
        }
        const d = 1 - cfg.linearDamping * h;
        vx *= d;
        vy *= d;
        // 限速：约束修正在极端挤压下会注入速度，必须夹住否则数值发散
        const v2 = vx * vx + vy * vy;
        const vmax = cfg.maxSpeed;
        if (v2 > vmax * vmax) {
          const k = vmax / Math.sqrt(v2);
          vx *= k;
          vy *= k;
        }
        pool.vx[i] = vx;
        pool.vy[i] = vy;
      }
    }

    // --- 每帧一次：塑性 / 湿润 / 折断 ---
    for (const c of this.chunks) {
      if (!c.alive) continue;
      c.relaxRest(pool, c.plasticity);
    }
    this.updateWater(dt);
    const splitEvents = this.updateSplits();
    this.reapPassed();

    this.time += dt;
    this.frame++;
    return {
      particleCount: pool.n,
      constraintCount: cons.count,
      chunkCount: this.chunks.filter((c) => c.alive).length,
      splits: splitEvents,
    };
  }

  private updateWater(dt: number): void {
    const w = this.water;
    if (!w) return;
    for (const c of this.chunks) {
      if (!c.alive) continue;
      let touched = false;
      for (let k = 0; k < c.parts.length; k++) {
        const pi = c.parts[k]!;
        const dx = (this.pool.px[pi]! - w.x) / w.rx;
        const dy = (this.pool.py[pi]! - w.y) / w.ry;
        if (dx * dx + dy * dy <= 1) {
          c.wet[k] = Math.min(1, c.wet[k]! + w.rate * dt);
          touched = true;
        }
      }
      if (!touched) {
        c.refreshWetness();
        continue;
      }
      // 湿润度沿块内约束图扩散：外层先软，内层后软
      for (let pass = 0; pass < 2; pass++) {
        for (const ci of c.cons) {
          if (this.cons.alive[ci] === 0) continue;
          const a = this.cons.a[ci]!;
          const b = this.cons.b[ci]!;
          const ka = c.parts.indexOf(a);
          const kb = c.parts.indexOf(b);
          if (ka < 0 || kb < 0) continue;
          const avg = (c.wet[ka]! + c.wet[kb]!) * 0.5;
          c.wet[ka] = c.wet[ka]! + (avg - c.wet[ka]!) * 0.35;
          c.wet[kb] = c.wet[kb]! + (avg - c.wet[kb]!) * 0.35;
        }
      }
      c.refreshWetness();
    }
  }

  private updateSplits(): number {
    let n = 0;
    const snapshot = this.chunks.slice();
    for (const c of snapshot) {
      if (!c.alive) continue;
      const s = c.updateMaxStrain(this.cons);
      if (s <= c.brittle) continue;
      const kids = splitChunk(this.pool, this.cons, c);
      if (kids && kids.length > 1) {
        for (const k of kids) this.byId.set(k.id, k);
        this.chunks.push(...kids);
        this.splits++;
        n++;
        this.events.push(
          `f${this.frame} 断裂 chunk#${c.id} → [${kids.map((k) => k.id).join(',')}] 应变=${s.toFixed(3)} 阈值=${c.brittle.toFixed(3)}`,
        );
      }
    }
    if (n > 0) this.refreshActive();
    return n;
  }

  /** 已经通过肛门的块移出模拟并计分（游戏里就是「排出一块 +1」） */
  private reapPassed(): void {
    if (!this.reapEnabled) return;
    const anus = this.pool.py[this.tube.pinB]!;
    const limit = anus - 2.5;
    for (const c of this.chunks) {
      if (!c.alive) continue;
      const [, cy] = c.centroid(this.pool);
      if (cy < limit) {
        c.alive = false;
        for (const ci of c.cons) this.cons.kill(ci);
        this.passed++;
      }
    }
  }

  get aliveChunks(): Chunk[] {
    return this.chunks.filter((c) => c.alive);
  }
}

/* ------------------------------------------------------------------ */
/* 场景布局                                                            */
/* ------------------------------------------------------------------ */

/** 肚子（容器）—— 一个圆角矩形，A/B 是两个开口 */
export const BELLY_SPEC = {
  cx: 0,
  cy: 0.6,
  hw: 5.4,
  hh: 8.6,
  corner: 2.0,
  openings: [
    { x: -2.6, y: 9.2, radius: 1.35 }, // A 入口（顶边）
    { x: 2.0, y: -8.0, radius: 1.35 }, // B 肛门（底边）
  ],
};

/** 肠道盘绕的横向范围与 5 层的 y 坐标 */
export const TUBE_ROWS = [8.0, 5.2, 2.4, -0.4, -3.2];
export const TUBE_XA = -2.6;
export const TUBE_XB = 2.6;
export const TUBE_RADIUS = 0.8;
export const TUBE_NODES = 96;

/**
 * 蛇形盘绕的静止中心线：A(顶) → 5 层来回 → 底部弯到 B。
 * 通道宽度按「行距 2.8 / 管径 1.6」留出空隙，手能伸进层间。
 */
export function makeCoiledRestPath(): Array<[number, number]> {
  const rows = TUBE_ROWS;
  const sp = rows[0]! - rows[1]!;
  const tr = sp / 2;
  const pts: Array<[number, number]> = [];
  const A = BELLY_SPEC.openings[0]!;
  const B = BELLY_SPEC.openings[1]!;

  pts.push([A.x, A.y]);
  pts.push([TUBE_XA, rows[0]!]);
  for (let k = 0; k < rows.length; k++) {
    const y = rows[k]!;
    const xEnd = k % 2 === 0 ? TUBE_XB : TUBE_XA;
    pts.push([xEnd, y]);
    if (k < rows.length - 1) {
      const cy = y - sp / 2;
      const sgn = k % 2 === 0 ? 1 : -1;
      const N = 16;
      for (let t = 1; t <= N; t++) {
        const a = (Math.PI * t) / N;
        pts.push([xEnd + sgn * Math.sin(a) * tr, cy + Math.cos(a) * tr]);
      }
    }
  }
  // 出口：最后一行在 (2.6, -3.2) → 弯到底边开口 B
  pts.push([TUBE_XB, -4.6]);
  pts.push([B.x, -5.8]);
  pts.push([B.x, B.y]);
  return pts;
}

export function makeWorld(poolCap = 2048, consCap = 8192): {
  world: World;
  pool: Pool;
  cons: Constraints;
  tube: Intestine;
  belly: Belly;
} {
  const pool = new Pool(poolCap);
  const cons = new Constraints(consCap);

  const belly = new Belly(BELLY_SPEC);

  const tube = new Intestine(
    pool,
    cons,
    {
      restPath: makeCoiledRestPath(),
      n: TUBE_NODES,
      r0: TUBE_RADIUS,
      r1: TUBE_RADIUS,
    },
    poolCap,
  );

  const world = new World(pool, cons, tube, { ...DEFAULT_CFG });
  world.belly = belly;
  return { world, pool, cons, tube, belly };
}

/** 沿管道中心线取样，用于把便便摆到管内 */
export function spineAt(
  pool: Pool,
  tube: Intestine,
  t: number,
): [number, number] {
  const S = tube.spine.length - 1;
  const u = Math.min(S - 1e-6, Math.max(0, t * S));
  const i = Math.floor(u);
  const f = u - i;
  const a = tube.spine[i]!;
  const b = tube.spine[Math.min(S, i + 1)]!;
  return [
    pool.px[a]! + (pool.px[b]! - pool.px[a]!) * f,
    pool.py[a]! + (pool.py[b]! - pool.py[a]!) * f,
  ];
}
