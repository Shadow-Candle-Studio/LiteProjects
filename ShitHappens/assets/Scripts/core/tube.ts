/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/tube.ts
 * 同步命令：node tools/sync-core.mjs
 */
import type { Pool } from './pool';
import { Constraints, KIND_TUBE, KIND_BEND, KIND_BEND_MIN } from './constraints';

/** 单个粒子相对管道的投影缓存，每个子步重算一次 */
export interface TubeProbe {
  inside: boolean;
  seg: number;
  t: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  nx: number;
  ny: number;
  radius: number;
  lateral: number;
  /** 本子步内累计的法向修正量（法向冲量代理，用于库仑摩擦） */
  contact: number;
  overrunEnd: number;
  overrunStart: number;
}

/** 手与管道的最近点信息 */
export interface HandProbe {
  seg: number;
  t: number;
  dist: number;
  radius: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  nx: number;
  ny: number;
  lateral: number;
}

export interface TubeSpec {
  /** 静止形态的折线（会被 Chaikin 平滑 + 弧长等距重采样成 n 个节点） */
  restPath: ReadonlyArray<readonly [number, number]>;
  /** 节点数 */
  n: number;
  /** 入口半径 */
  r0: number;
  /** 肛门半径 */
  r1: number;
}

/**
 * 肠道 —— 一条受约束的柔性管。
 *
 * 中心线是一串粒子：
 *   · 相邻节点距离约束（肠壁不可伸缩）
 *   · 隔一个节点的距离约束（形状记忆 / 抗弯）
 *   · 最大偏转角约束（防止单节点折死、管壁自相交）
 *   · 两端钉在入口 A 和肛门 B
 *
 * 重力默认关掉（由 World 的 gravity 配置决定）；形变主要来自手形光标的力。
 */
export class Intestine {
  readonly n: number;
  readonly spine: number[] = [];
  readonly radiusRest: Float32Array;
  readonly radius: Float32Array;
  readonly radiusBias: Float32Array;
  readonly cons: number[] = [];
  readonly probes: TubeProbe[];

  pinA: number;
  pinB: number;

  pinchSeg: number;
  pinchOpen = 0.15;
  sphincterSeg: number;
  sphincterOpen = 0;

  pinchMinScale = 0.22;
  sphincterMinScale = 0.1;
  maxCorrection = 0.5;
  restLength = 0;
  radiusBiasDecay = 1.2;
  radiusResponse = 14;
  /** 最大偏转角（弧度） */
  maxTurn = (34 * Math.PI) / 180;

  constructor(pool: Pool, consSet: Constraints, spec: TubeSpec, probeCap: number) {
    this.n = spec.n;

    // 先平滑拐角，再按弧长等距重采样
    const smooth = chaikin(spec.restPath, 3);
    const pts = resampleByArcLength(smooth, spec.n);

    this.radiusRest = new Float32Array(spec.n);
    this.radius = new Float32Array(spec.n);
    this.radiusBias = new Float32Array(spec.n);

    for (let i = 0; i < spec.n; i++) {
      const t = i / (spec.n - 1);
      const p = pts[i]!;
      this.spine.push(pool.add(p[0], p[1], 1, 0.5, -1));
      this.radiusRest[i] = spec.r0 + (spec.r1 - spec.r0) * t;
      this.radius[i] = this.radiusRest[i]!;
    }
    this.pinA = this.spine[0]!;
    this.pinB = this.spine[spec.n - 1]!;
    pool.pin(this.pinA);
    pool.pin(this.pinB);

    /* --- 距离约束（不可伸缩） --- */
    this.restLength = 0;
    const segLen: number[] = [];
    for (let i = 0; i < spec.n - 1; i++) {
      const a = this.spine[i]!;
      const b = this.spine[i + 1]!;
      const d = Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
      segLen.push(d);
      this.restLength += d;
      this.cons.push(consSet.add(a, b, d, KIND_TUBE, 0));
    }

    /* --- 抗弯：隔一个节点的距离约束（形状记忆） --- */
    for (let i = 0; i < spec.n - 2; i++) {
      const a = this.spine[i]!;
      const b = this.spine[i + 2]!;
      const d = Math.hypot(pts[i + 2]![0] - pts[i]![0], pts[i + 2]![1] - pts[i]![1]);
      this.cons.push(consSet.add(a, b, d, KIND_BEND, 2e-5));
    }

    /* --- 最大偏转角：弦长 < sqrt(a²+b²+2ab·cosθmax) 时把弦撑开 --- */
    const cosMaxTurn = Math.cos(this.maxTurn);
    for (let i = 1; i < spec.n - 1; i++) {
      const a = this.spine[i - 1]!;
      const b = this.spine[i + 1]!;
      const la = segLen[i - 1]!;
      const lb = segLen[i]!;
      const chordMin = Math.sqrt(la * la + lb * lb + 2 * la * lb * cosMaxTurn);
      this.cons.push(consSet.add(a, b, chordMin, KIND_BEND_MIN, 0));
    }

    this.probes = new Array<TubeProbe>(probeCap);
    for (let i = 0; i < probeCap; i++) {
      this.probes[i] = {
        inside: false,
        seg: 0,
        t: 0,
        cx: 0,
        cy: 0,
        tx: 1,
        ty: 0,
        nx: 0,
        ny: 1,
        radius: 0,
        lateral: 0,
        contact: 0,
        overrunEnd: 0,
        overrunStart: 0,
      };
    }

    this.pinchSeg = Math.max(1, Math.floor(spec.n * 0.68));
    this.sphincterSeg = spec.n - 2;
  }

  get segmentCount(): number {
    return this.n - 1;
  }

  currentLength(pool: Pool): number {
    let len = 0;
    for (let i = 0; i < this.n - 1; i++) {
      const a = this.spine[i]!;
      const b = this.spine[i + 1]!;
      len += Math.hypot(pool.px[b]! - pool.px[a]!, pool.py[b]! - pool.py[a]!);
    }
    return len;
  }

  naturalRadius(i: number): number {
    let r = this.radiusRest[i]!;
    r *= pinchScaleAt(i, this.pinchSeg, this.pinchOpen, this.pinchMinScale);
    r *= pinchScaleAt(i, this.sphincterSeg, this.sphincterOpen, this.sphincterMinScale);
    return r;
  }

  radiusAtRadiusIndex(i: number): number {
    return this.radius[i]!;
  }

  rectalAngleDeg(pool: Pool): number {
    const a0 = this.spine[0]!;
    const a1 = this.spine[1]!;
    const b0 = this.spine[this.n - 2]!;
    const b1 = this.spine[this.n - 1]!;
    const ax = pool.px[a0]! - pool.px[a1]!;
    const ay = pool.py[a0]! - pool.py[a1]!;
    const bx = pool.px[b1]! - pool.px[b0]!;
    const by = pool.py[b1]! - pool.py[b0]!;
    const la = Math.hypot(ax, ay) || 1e-9;
    const lb = Math.hypot(bx, by) || 1e-9;
    let c = (ax * bx + ay * by) / (la * lb);
    c = Math.max(-1, Math.min(1, c));
    return (Math.acos(c) * 180) / Math.PI;
  }

  updateRadius(dt: number): void {
    const k = 1 - Math.exp(-this.radiusResponse * dt);
    const decay = Math.exp(-this.radiusBiasDecay * dt);
    for (let i = 0; i < this.n; i++) {
      const target = this.naturalRadius(i) + this.radiusBias[i]!;
      const cur = this.radius[i]!;
      this.radius[i] = cur + (Math.max(0.06, target) - cur) * k;
      this.radiusBias[i] = this.radiusBias[i]! * decay;
    }
  }

  /** 局部曲率限制管径，避免急弯处内壁自相交 */
  clampRadiusByCurvature(pool: Pool): void {
    for (let i = 1; i < this.n - 1; i++) {
      const a = this.spine[i - 1]!;
      const b = this.spine[i]!;
      const c = this.spine[i + 1]!;
      const ax = pool.px[b]! - pool.px[a]!;
      const ay = pool.py[b]! - pool.py[a]!;
      const bx = pool.px[c]! - pool.px[b]!;
      const by = pool.py[c]! - pool.py[b]!;
      const la = Math.hypot(ax, ay) || 1e-9;
      const lb = Math.hypot(bx, by) || 1e-9;
      let cos = (ax * bx + ay * by) / (la * lb);
      cos = Math.max(-1, Math.min(1, cos));
      const turn = Math.acos(cos);
      if (turn < 0.05) continue;
      const R = (la + lb) * 0.5 / turn;
      const cap = R * 0.95;
      if (this.radius[i]! > cap) this.radius[i] = cap;
      const capBias = cap - this.naturalRadius(i);
      if (this.radiusBias[i]! > capBias) this.radiusBias[i] = capBias;
    }
  }

  /** 手贴在壁上施加管径偏置 */
  pushRadius(pool: Pool, seg: number, t: number, targetRadius: number, amount: number): void {
    const i0 = seg;
    const i1 = Math.min(this.n - 1, seg + 1);
    const w0 = 1 - t;
    const w1 = t;
    const bias0 = (targetRadius - this.naturalRadius(i0)) * amount * w0;
    const bias1 = (targetRadius - this.naturalRadius(i1)) * amount * w1;
    if (Math.abs(bias0) > Math.abs(this.radiusBias[i0]!)) this.radiusBias[i0] = bias0;
    if (Math.abs(bias1) > Math.abs(this.radiusBias[i1]!)) this.radiusBias[i1] = bias1;
  }

  /** 手的位置 → 最近的中心线点 */
  handProbe(pool: Pool, x: number, y: number): HandProbe {
    let bestSeg = 0;
    let bestT = 0;
    let bestD2 = Infinity;
    for (let s = 0; s < this.n - 1; s++) {
      const a = this.spine[s]!;
      const b = this.spine[s + 1]!;
      const ax = pool.px[a]!;
      const ay = pool.py[a]!;
      const ex = pool.px[b]! - ax;
      const ey = pool.py[b]! - ay;
      const len2 = ex * ex + ey * ey || 1e-9;
      let t = ((x - ax) * ex + (y - ay) * ey) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + ex * t;
      const qy = ay + ey * t;
      const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestSeg = s;
        bestT = t;
      }
    }
    const a = this.spine[bestSeg]!;
    const b = this.spine[bestSeg + 1]!;
    const ax = pool.px[a]!;
    const ay = pool.py[a]!;
    let ex = pool.px[b]! - ax;
    let ey = pool.py[b]! - ay;
    const el = Math.hypot(ex, ey) || 1e-9;
    ex /= el;
    ey /= el;
    const cx = ax + ex * el * bestT;
    const cy = ay + ey * el * bestT;
    const nx = -ey;
    const ny = ex;
    const r = this.radius[bestSeg]! * (1 - bestT) + this.radius[bestSeg + 1]! * bestT;
    const lateral = (x - cx) * nx + (y - cy) * ny;
    return {
      seg: bestSeg,
      t: bestT,
      dist: Math.hypot(x - cx, y - cy),
      radius: r,
      cx,
      cy,
      tx: ex,
      ty: ey,
      nx,
      ny,
      lateral,
    };
  }

  /** 每个子步开始时刷新探针缓存 */
  updateProbes(pool: Pool, activeParticles: readonly number[]): void {
    const S = this.n;
    const eA = this.spine[S - 2]!;
    const eB = this.spine[S - 1]!;
    let etdx = pool.px[eB]! - pool.px[eA]!;
    let etdy = pool.py[eB]! - pool.py[eA]!;
    const etl = Math.hypot(etdx, etdy) || 1e-9;
    etdx /= etl;
    etdy /= etl;

    const sA = this.spine[0]!;
    const sB = this.spine[1]!;
    let stdx = pool.px[sB]! - pool.px[sA]!;
    let stdy = pool.py[sB]! - pool.py[sA]!;
    const stl = Math.hypot(stdx, stdy) || 1e-9;
    stdx /= stl;
    stdy /= stl;

    const cap = Math.min(activeParticles.length, this.probes.length);
    for (let k = 0; k < cap; k++) {
      const pi = activeParticles[k]!;
      const probe = this.probes[k]!;
      const x = pool.px[pi]!;
      const y = pool.py[pi]!;

      let bestSeg = 0;
      let bestT = 0;
      let bestD2 = Infinity;
      for (let s = 0; s < S - 1; s++) {
        const a = this.spine[s]!;
        const b = this.spine[s + 1]!;
        const ax = pool.px[a]!;
        const ay = pool.py[a]!;
        const ex = pool.px[b]! - ax;
        const ey = pool.py[b]! - ay;
        const len2 = ex * ex + ey * ey || 1e-9;
        let t = ((x - ax) * ex + (y - ay) * ey) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + ex * t;
        const qy = ay + ey * t;
        const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestSeg = s;
          bestT = t;
        }
      }
      const a = this.spine[bestSeg]!;
      const b = this.spine[bestSeg + 1]!;
      const ax = pool.px[a]!;
      const ay = pool.py[a]!;
      let ex = pool.px[b]! - ax;
      let ey = pool.py[b]! - ay;
      const el = Math.hypot(ex, ey) || 1e-9;
      ex /= el;
      ey /= el;
      const cx = ax + ex * el * bestT;
      const cy = ay + ey * el * bestT;
      const rAt = this.radiusAtRadiusIndex(bestSeg) * (1 - bestT) +
        this.radiusAtRadiusIndex(bestSeg + 1) * bestT;

      probe.seg = bestSeg;
      probe.t = bestT;
      probe.cx = cx;
      probe.cy = cy;
      probe.tx = ex;
      probe.ty = ey;
      probe.nx = -ey;
      probe.ny = ex;
      probe.radius = rAt;
      probe.lateral = (x - cx) * probe.nx + (y - cy) * probe.ny;
      probe.contact = 0;

      probe.overrunEnd = (x - pool.px[eB]!) * etdx + (y - pool.py[eB]!) * etdy;
      probe.overrunStart = (x - pool.px[sA]!) * stdx + (y - pool.py[sA]!) * stdy;
      probe.inside = probe.overrunStart > 0 && probe.overrunEnd < 0;
    }
  }

  /** 把探针 k 对应的粒子约束在管腔内部 */
  confine(
    pool: Pool,
    k: number,
    pi: number,
    elasticity: number,
    restitutionSoftness: number,
  ): number {
    const probe = this.probes[k]!;
    const im = pool.im[pi]!;
    let push = 0;

    if (probe.inside) {
      const limit = probe.radius - pool.rad[pi]!;
      const lat = probe.lateral;
      const absLat = Math.abs(lat);
      if (absLat > limit) {
        const penetration = absLat - limit;
        push = Math.min(penetration, this.maxCorrection) *
          (1 - restitutionSoftness * elasticity);
        const sign = lat >= 0 ? 1 : -1;
        const corr = -sign * push;
        pool.px[pi] = pool.px[pi]! + probe.nx * corr * im;
        pool.py[pi] = pool.py[pi]! + probe.ny * corr * im;
        probe.lateral = (pool.px[pi]! - probe.cx) * probe.nx +
          (pool.py[pi]! - probe.cy) * probe.ny;
      }
    }

    if (probe.overrunEnd > 0 && this.sphincterOpen < 1) {
      const back = Math.min(probe.overrunEnd, this.maxCorrection) *
        (1 - this.sphincterOpen);
      pool.px[pi] = pool.px[pi]! - probe.tx * back * im;
      pool.py[pi] = pool.py[pi]! - probe.ty * back * im;
      probe.overrunEnd -= back;
      push += back;
    }

    if (probe.overrunStart < 0) {
      const fwd = Math.min(-probe.overrunStart, this.maxCorrection);
      pool.px[pi] = pool.px[pi]! + probe.tx * fwd * im;
      pool.py[pi] = pool.py[pi]! + probe.ty * fwd * im;
      probe.overrunStart += fwd;
      push += fwd;
    }

    probe.contact += push;
    return push;
  }
}

function pinchScaleAt(i: number, seg: number, open: number, minScale: number): number {
  const d = Math.abs(i - seg);
  if (d > 2.5 || open >= 1) return 1;
  const w = 1 - d / 2.5;
  const scale = minScale + (1 - minScale) * open;
  return 1 - w + w * scale;
}

/** Chaikin 角切：把折线的拐角磨圆 */
function chaikin(
  pts: ReadonlyArray<readonly [number, number]>,
  iterations: number,
): Array<[number, number]> {
  let cur: Array<[number, number]> = pts.map((p) => [p[0], p[1]]);
  for (let it = 0; it < iterations; it++) {
    const out: Array<[number, number]> = [cur[0]!];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i]!;
      const b = cur[i + 1]!;
      out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
      out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    out.push(cur[cur.length - 1]!);
    cur = out;
  }
  return cur;
}

/** 按弧长等距重采样成 n 个点 */
function resampleByArcLength(
  pts: ReadonlyArray<readonly [number, number]>,
  n: number,
): Array<[number, number]> {
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(
      cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]),
    );
  }
  const total = cum[cum.length - 1]!;
  const out: Array<[number, number]> = [];
  let cursor = 0;
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    while (cursor < pts.length - 2 && cum[cursor + 1]! < target) cursor++;
    const l0 = cum[cursor]!;
    const l1 = cum[cursor + 1]!;
    const f = l1 > l0 ? (target - l0) / (l1 - l0) : 0;
    const a = pts[cursor]!;
    const b = pts[cursor + 1]!;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}
