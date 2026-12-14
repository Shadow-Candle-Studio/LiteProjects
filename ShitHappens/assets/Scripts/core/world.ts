/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/world.ts
 * 同步命令：node tools/sync-core.mjs
 */
import { Pool } from './pool';
import { Constraints } from './constraints';
import { Intestine } from './tube';
import type { TubePose } from './tube';
import { Chunk, buildChunk, splitChunk } from './chunk';
import type { PoopPhysicsProfile, PoopState } from './chunk';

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
  gravity: -14,
  substeps: 4,
  iterations: 3,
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
  /** 姿势：驱动肠道中心线 */
  pose: TubePose = {
    entryX: 0,
    entryY: 9.5,
    anusX: -0.4,
    anusY: -7,
    bend: 0.55,
    bendDir: 0,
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

  step(dt: number): StepStats {
    const { pool, cons, tube, cfg } = this;
    const steps = cfg.substeps;
    const h = dt / steps;
    this.refreshActive();

    // 肠道是运动学的：每帧由姿势刷新中心线
    tube.applyPose(pool, this.pose);

    for (let s = 0; s < steps; s++) {
      tube.updateProbes(pool, this.active);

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
/* 场景构造                                                            */
/* ------------------------------------------------------------------ */

export function makeWorld(poolCap = 2048, consCap = 8192): {
  world: World;
  pool: Pool;
  cons: Constraints;
  tube: Intestine;
} {
  const pool = new Pool(poolCap);
  const cons = new Constraints(consCap);

  // 管径分布：入口粗、靠近肛门细
  const N = 28;
  const radii: number[] = [];
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    radii.push(1.55 - 0.5 * t);
  }
  const tube = new Intestine(pool, N, radii, poolCap);
  const world = new World(pool, cons, tube, { ...DEFAULT_CFG });
  return { world, pool, cons, tube };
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
