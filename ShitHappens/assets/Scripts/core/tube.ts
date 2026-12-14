/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/tube.ts
 * 同步命令：node tools/sync-core.mjs
 */
import type { Pool } from './pool';

/** 单个粒子相对管道的投影缓存，每个子步重算一次 */
export interface TubeProbe {
  /** 轴向是否落在管道两端之间 */
  inside: boolean;
  seg: number;
  t: number;
  cx: number;
  cy: number;
  /** 切线（指向肛门方向） */
  tx: number;
  ty: number;
  nx: number;
  ny: number;
  radius: number;
  lateral: number;
  /** 本子步内累计的法向修正量（法向冲量代理，用于库仑摩擦） */
  contact: number;
  /** 超出肛门端的轴向距离，>0 表示已经探出管外 */
  overrunEnd: number;
  /** 超出入口端的轴向距离，<0 表示已跑到入口之上 */
  overrunStart: number;
}

/** 姿势：决定肠道中心线的形状 */
export interface TubePose {
  entryX: number;
  entryY: number;
  anusX: number;
  anusY: number;
  /** 弯曲程度 0=笔直通畅，1=严重折角 */
  bend: number;
  /** 弯曲朝向（弧度） */
  bendDir: number;
}

/**
 * 肠道 —— 关键设计决策：**运动学管，不是自由软体链**。
 *
 * 中心线由姿势参数直接生成（贝塞尔），管径由半径场生成。
 * 理由：
 *  1. 玩法要的是「姿势 → 直肠夹角 → 阻力」的**可控映射**，自由软体链会自己下垂、拉长、
 *     抖动，设计师无法调；而且 26 段链条在 3 次 PBD 迭代下会明显被拉长。
 *  2. 管道运动学之后，模拟里只剩「便便」一个动力学系统，稳定性和性能都好一个数量级。
 *  3. 阻力不需要公式硬算：管壁收窄 + 容腔弯曲 → 法向挤压力 → 库仑摩擦，自然涌现。
 */
export class Intestine {
  readonly spine: number[] = [];
  readonly radiusRest: Float32Array;
  readonly probes: TubeProbe[];
  readonly n: number;
  pinA = 0;
  pinB = 0;

  /** 耻骨直肠肌所在的段索引 */
  pinchSeg: number;
  /** 0 = 完全夹紧，1 = 完全放开 */
  pinchOpen = 0.15;
  /** 肛门括约肌 */
  sphincterSeg: number;
  /** 0 = 完全闭合，1 = 完全放开 */
  sphincterOpen = 0;
  pinchMinScale = 0.22;
  sphincterMinScale = 0.1;
  /** 单次迭代允许的最大位置修正量 */
  maxCorrection = 0.5;

  constructor(
    pool: Pool,
    n: number,
    radii: ReadonlyArray<number>,
    probeCap: number,
  ) {
    this.n = n;
    this.radiusRest = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // 管壁粒子固定不参与动力学（im = 0）
      this.spine.push(pool.add(0, 0, 0, 0.5, -1));
      this.radiusRest[i] = radii[Math.min(radii.length - 1, i)]!;
    }
    this.pinA = this.spine[0]!;
    this.pinB = this.spine[n - 1]!;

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
    this.pinchSeg = Math.max(1, Math.floor(n * 0.68));
    this.sphincterSeg = n - 2;
  }

  get segmentCount(): number {
    return this.n - 1;
  }

  /** 用具塞尔中心线刷出管道形状（运动学，无动力学） */
  applyPose(pool: Pool, pose: TubePose): void {
    const n = this.n;
    const p0x = pose.entryX;
    const p0y = pose.entryY;
    const p3x = pose.anusX;
    const p3y = pose.anusY;
    let dx = p3x - p0x;
    let dy = p3y - p0y;
    const L = Math.hypot(dx, dy) || 1e-6;
    dx /= L;
    dy /= L;
    // 法向：弯曲朝向
    const bx = Math.cos(pose.bendDir);
    const by = Math.sin(pose.bendDir);
    const bow = pose.bend * L * 0.62;

    const p1x = p0x + dx * L * 0.33 + bx * bow;
    const p1y = p0y + dy * L * 0.33 + by * bow;
    const p2x = p0x + dx * L * 0.66 - bx * bow * 0.35;
    const p2y = p0y + dy * L * 0.66 - by * bow * 0.35;

    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const mt = 1 - t;
      const a = mt * mt * mt;
      const b = 3 * mt * mt * t;
      const c = 3 * mt * t * t;
      const d = t * t * t;
      pool.px[this.spine[i]!] = a * p0x + b * p1x + c * p2x + d * p3x;
      pool.py[this.spine[i]!] = a * p0y + b * p1y + c * p2y + d * p3y;
    }
  }

  /** 实时管腔半径：耻骨直肠肌 + 肛门括约肌两处收窄 */
  radiusAtRadiusIndex(i: number): number {
    let r = this.radiusRest[i]!;
    r *= pinchScaleAt(i, this.pinchSeg, this.pinchOpen, this.pinchMinScale);
    r *= pinchScaleAt(i, this.sphincterSeg, this.sphincterOpen, this.sphincterMinScale);
    return r;
  }

  /** 直肠夹角（度）：入口端切线与肛门端切线夹角，180° = 通畅直线 */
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

      // 只有夹在两端轴向之间才施加横向约束：
      // 否则跑到管外的粒子会被「最近点」错当成管壁、吃到巨大修正量而炸掉。
      probe.overrunEnd = (x - pool.px[eB]!) * etdx + (y - pool.py[eB]!) * etdy;
      probe.overrunStart = (x - pool.px[sA]!) * stdx + (y - pool.py[sA]!) * stdy;
      probe.inside = probe.overrunStart > 0 && probe.overrunEnd < 0;
    }
  }

  /** 把探针 k 对应的粒子约束在管腔内部；返回本子步累计法向修正量 */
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

    // 肛门端盖
    if (probe.overrunEnd > 0 && this.sphincterOpen < 1) {
      const back = Math.min(probe.overrunEnd, this.maxCorrection) *
        (1 - this.sphincterOpen);
      pool.px[pi] = pool.px[pi]! - probe.tx * back * im;
      pool.py[pi] = pool.py[pi]! - probe.ty * back * im;
      probe.overrunEnd -= back;
      push += back;
    }

    // 入口端盖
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

/** 在 seg 附近 5 段范围内把管径按 open 收窄 */
function pinchScaleAt(i: number, seg: number, open: number, minScale: number): number {
  const d = Math.abs(i - seg);
  if (d > 2.5 || open >= 1) return 1;
  const w = 1 - d / 2.5;
  const scale = minScale + (1 - minScale) * open;
  return 1 - w + w * scale;
}
