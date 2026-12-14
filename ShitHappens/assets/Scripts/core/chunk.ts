/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/chunk.ts
 * 同步命令：node tools/sync-core.mjs
 */
import type { Pool } from './pool';
import { Constraints, KIND_CHUNK } from './constraints';

export type PoopState = 'SOLID' | 'SEMI' | 'LIQUID';

/** 与策划案 3.1 节对齐的物理参数，只是换成了可直接驱动的形式 */
export interface PoopPhysicsProfile {
  state: PoopState;
  /** 硬度 0..1：决定形状恢复强度 */
  hardness: number;
  /** 折断阈值（应变），越小越脆 */
  brittleThreshold: number;
  /** 与肠壁的摩擦系数 */
  viscosity: number;
  /** 弹性：变形后恢复原形的倾向 */
  elasticity: number;
  /** 可塑形度：变形后「记住」新形状的倾向 */
  deformability: number;
}

export interface ChunkSpec {
  cx: number;
  cy: number;
  cols: number;
  rows: number;
  spacing: number;
  particleRadius: number;
  profile: PoopPhysicsProfile;
}

export class Chunk {
  id: number;
  parts: number[];
  /** 形状匹配用的静止形状（相对静止质心的偏移） */
  restX: Float32Array;
  restY: Float32Array;
  cons: number[];
  profile: PoopPhysicsProfile;
  wet: Float32Array;
  alive = true;
  generation = 0;
  /** 湿润后的有效硬度（0..1） */
  effHardness: number;
  /** 平均湿润度 */
  avgWet = 0;
  /** 最近一帧的最大拉应变，调试用 */
  maxStrain = 0;

  constructor(
    id: number,
    parts: number[],
    restX: Float32Array,
    restY: Float32Array,
    cons: number[],
    profile: PoopPhysicsProfile,
  ) {
    this.id = id;
    this.parts = parts;
    this.restX = restX;
    this.restY = restY;
    this.cons = cons;
    this.profile = profile;
    this.wet = new Float32Array(parts.length);
    this.effHardness = profile.hardness;
  }

  /** 刚性恢复强度（每次迭代施加的比例）：硬度越高，回弹越强 */
  get rigidStiffness(): number {
    return 0.05 + 0.5 * this.effHardness;
  }

  /** 塑性流动（每帧）：越软越容易把变形「固化」下来 */
  get plasticity(): number {
    const base = 1 - this.effHardness;
    return 0.002 + 0.05 * base * (0.35 + 0.65 * this.profile.deformability);
  }

  get brittle(): number {
    // 越湿越脆：干的时候能扛，泡软之后一碰就散
    const wetFactor = 1 - 0.72 * this.avgWet;
    return this.profile.brittleThreshold * (0.25 + 0.75 * this.effHardness) * wetFactor;
  }

  centroid(pool: Pool): [number, number] {
    let cx = 0;
    let cy = 0;
    const p = this.parts;
    for (let k = 0; k < p.length; k++) {
      cx += pool.px[p[k]!]!;
      cy += pool.py[p[k]!]!;
    }
    const inv = 1 / p.length;
    return [cx * inv, cy * inv];
  }

  /**
   * 形状匹配：把粒子拉向「最佳拟合刚体变换」。
   * 一步同时产生平移 + 旋转 + 抗压，比自己写弹簧稳定得多。
   * 返回 (θ, det)，det<0 说明形状翻转，用于自检。
   */
  shapeMatch(pool: Pool, stiffness: number): [number, number] {
    const p = this.parts;
    const n = p.length;
    if (n < 3) return [0, 1];
    let cx = 0;
    let cy = 0;
    for (let k = 0; k < n; k++) {
      cx += pool.px[p[k]!]!;
      cy += pool.py[p[k]!]!;
    }
    cx /= n;
    cy /= n;

    let a00 = 0;
    let a01 = 0;
    let a10 = 0;
    let a11 = 0;
    for (let k = 0; k < n; k++) {
      const dx = pool.px[p[k]!]! - cx;
      const dy = pool.py[p[k]!]! - cy;
      const qx = this.restX[k]!;
      const qy = this.restY[k]!;
      a00 += dx * qx;
      a01 += dx * qy;
      a10 += dy * qx;
      a11 += dy * qy;
    }
    // 2D 极分解极值解：θ = atan2(A10 - A01, A00 + A11)
    const theta = Math.atan2(a10 - a01, a00 + a11);
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const det = a00 * a11 - a01 * a10;

    for (let k = 0; k < n; k++) {
      const qx = this.restX[k]!;
      const qy = this.restY[k]!;
      const gx = cx + cs * qx - sn * qy;
      const gy = cy + sn * qx + cs * qy;
      const i = p[k]!;
      pool.px[i]! += (gx - pool.px[i]!) * stiffness;
      pool.py[i]! += (gy - pool.py[i]!) * stiffness;
    }
    return [theta, det];
  }

  /** 塑性：把静止形状向当前（去旋转后）的形状靠拢 —— 这就是「被挤成什么样就记住什么样」 */
  relaxRest(pool: Pool, amount: number): void {
    const p = this.parts;
    const n = p.length;
    if (n < 3) return;
    let cx = 0;
    let cy = 0;
    for (let k = 0; k < n; k++) {
      cx += pool.px[p[k]!]!;
      cy += pool.py[p[k]!]!;
    }
    cx /= n;
    cy /= n;
    let a00 = 0;
    let a01 = 0;
    let a10 = 0;
    let a11 = 0;
    for (let k = 0; k < n; k++) {
      const dx = pool.px[p[k]!]! - cx;
      const dy = pool.py[p[k]!]! - cy;
      a00 += dx * this.restX[k]!;
      a01 += dx * this.restY[k]!;
      a10 += dy * this.restX[k]!;
      a11 += dy * this.restY[k]!;
    }
    const theta = Math.atan2(a10 - a01, a00 + a11);
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    for (let k = 0; k < n; k++) {
      const dx = pool.px[p[k]!]! - cx;
      const dy = pool.py[p[k]!]! - cy;
      // R^T d
      const lx = dx * cs + dy * sn;
      const ly = -dx * sn + dy * cs;
      this.restX[k]! += (lx - this.restX[k]!) * amount;
      this.restY[k]! += (ly - this.restY[k]!) * amount;
    }
  }

  updateMaxStrain(cons: Constraints): number {
    let mx = 0;
    for (let k = 0; k < this.cons.length; k++) {
      const ci = this.cons[k]!;
      if (cons.alive[ci] === 0) continue;
      const s = cons.strain[ci]!;
      // 只统计受拉，受压不会折断
      if (s > mx) mx = s;
    }
    this.maxStrain = mx;
    return mx;
  }

  /** 平均湿润度 → 有效硬度 */
  refreshWetness(): void {
    let w = 0;
    for (let k = 0; k < this.wet.length; k++) w += this.wet[k]!;
    w /= this.wet.length;
    this.avgWet = w;
    const base = this.profile.hardness;
    this.effHardness = base * (1 - 0.85 * w);
  }
}

/** 圆角格子形状（drop 四角），比纯矩形更像一坨 */
function latticeMask(cols: number, rows: number): boolean[] {
  const m: boolean[] = new Array<boolean>(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ok = true;
      if (cols >= 4 && rows >= 3) {
        const cornerCol = c === 0 || c === cols - 1;
        const cornerRow = r === 0 || r === rows - 1;
        if (cornerCol && cornerRow) ok = false;
      }
      m[r * cols + c] = ok;
    }
  }
  return m;
}

let nextChunkId = 1;

export function buildChunk(
  pool: Pool,
  cons: Constraints,
  spec: ChunkSpec,
): Chunk {
  const cols = spec.cols;
  const rows = spec.rows;
  const mask = latticeMask(cols, rows);
  const w = (cols - 1) * spec.spacing;
  const h = (rows - 1) * spec.spacing;
  const ox = spec.cx - w / 2;
  const oy = spec.cy - h / 2;

  const grid: number[][] = [];
  const parts: number[] = [];
  for (let r = 0; r < rows; r++) {
    grid.push(new Array<number>(cols).fill(-1));
    for (let c = 0; c < cols; c++) {
      if (!mask[r * cols + c]) continue;
      const idx = pool.add(
        ox + c * spec.spacing,
        oy + r * spec.spacing,
        1,
        spec.particleRadius,
        0,
      );
      grid[r]![c] = idx;
      parts.push(idx);
    }
  }

  const id = nextChunkId++;
  for (const pi of parts) pool.owner[pi] = id;

  // 静止形状（相对质心）
  let cx = 0;
  let cy = 0;
  for (const pi of parts) {
    cx += pool.px[pi]!;
    cy += pool.py[pi]!;
  }
  cx /= parts.length;
  cy /= parts.length;
  const restX = new Float32Array(parts.length);
  const restY = new Float32Array(parts.length);
  for (let k = 0; k < parts.length; k++) {
    restX[k] = pool.px[parts[k]!]! - cx;
    restY[k] = pool.py[parts[k]!]! - cy;
  }

  // 结构约束：4 邻接 + 2 对角（形成可剪切的三角化实体）
  const chunkCons: number[] = [];
  const addEdge = (a: number, b: number): void => {
    const d = Math.hypot(pool.px[b]! - pool.px[a]!, pool.py[b]! - pool.py[a]!);
    chunkCons.push(cons.add(a, b, d, KIND_CHUNK, 0, id));
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = grid[r]![c]!;
      if (a < 0) continue;
      const right = c + 1 < cols ? grid[r]![c + 1]! : -1;
      const down = r + 1 < rows ? grid[r + 1]![c]! : -1;
      const dr = r + 1 < rows && c + 1 < cols ? grid[r + 1]![c + 1]! : -1;
      const dl = r + 1 < rows && c - 1 >= 0 ? grid[r + 1]![c - 1]! : -1;
      if (right >= 0) addEdge(a, right);
      if (down >= 0) addEdge(a, down);
      if (dr >= 0) addEdge(a, dr);
      if (dl >= 0) addEdge(a, dl);
    }
  }

  const chunk = new Chunk(id, parts, restX, restY, chunkCons, spec.profile);
  return chunk;
}

/**
 * 沿「拉应力方向」的垂直平面切断，再按连通分量拆成多块。
 * 这是整份原型里最关键的一段：一块变两块就靠它。
 */
export function splitChunk(
  pool: Pool,
  cons: Constraints,
  chunk: Chunk,
): Chunk[] | null {
  // 1) 找应变最大的那条约束 —— 断裂从这里发生
  let worst = -1;
  let worstStrain = 0;
  for (let k = 0; k < chunk.cons.length; k++) {
    const ci = chunk.cons[k]!;
    if (cons.alive[ci] === 0) continue;
    const s = cons.strain[ci]!;
    if (s > worstStrain) {
      worstStrain = s;
      worst = ci;
    }
  }
  if (worst < 0 || worstStrain <= chunk.brittle) return null;

  const ia = cons.a[worst]!;
  const ib = cons.b[worst]!;
  let nx = pool.px[ib]! - pool.px[ia]!;
  let ny = pool.py[ib]! - pool.py[ia]!;
  const nl = Math.hypot(nx, ny) || 1e-9;
  nx /= nl;
  ny /= nl;
  // 切平面：过最危险约束的中点，法线 = 受拉方向 → 得到一道横向裂口
  const mx = (pool.px[ia]! + pool.px[ib]!) * 0.5;
  const my = (pool.py[ia]! + pool.py[ib]!) * 0.5;

  // 2) 切断所有跨越该平面的约束
  let cut = 0;
  const local: number[] = [];
  for (let k = 0; k < chunk.cons.length; k++) {
    const ci = chunk.cons[k]!;
    if (cons.alive[ci] === 0) continue;
    const pa = cons.a[ci]!;
    const pb = cons.b[ci]!;
    const sa = (pool.px[pa]! - mx) * nx + (pool.py[pa]! - my) * ny;
    const sb = (pool.px[pb]! - mx) * nx + (pool.py[pb]! - my) * ny;
    if (sa * sb <= 0) {
      cons.kill(ci);
      cut++;
    } else {
      local.push(ci);
    }
  }
  if (cut === 0) return null;

  // 3) 连通分量
  const indexOf = new Map<number, number>();
  for (let k = 0; k < chunk.parts.length; k++) indexOf.set(chunk.parts[k]!, k);
  const adj: number[][] = chunk.parts.map(() => []);
  for (const ci of local) {
    const a = indexOf.get(cons.a[ci]!);
    const b = indexOf.get(cons.b[ci]!);
    if (a === undefined || b === undefined) continue;
    adj[a]!.push(b);
    adj[b]!.push(a);
  }
  const group = new Int32Array(chunk.parts.length).fill(-1);
  let ng = 0;
  for (let s = 0; s < chunk.parts.length; s++) {
    if (group[s] !== -1) continue;
    const stack = [s];
    group[s] = ng;
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const nb of adj[cur]!) {
        if (group[nb] === -1) {
          group[nb] = ng;
          stack.push(nb);
        }
      }
    }
    ng++;
  }
  if (ng < 2) return null;

  const groupsParts: number[][] = [];
  for (let g = 0; g < ng; g++) groupsParts.push([]);
  for (let k = 0; k < chunk.parts.length; k++) groupsParts[group[k]!]!.push(chunk.parts[k]!);
  // 碎块太小就丢弃（避免出现 1 个粒子的「尘」）
  const usable = groupsParts.filter((g) => g.length >= 3);
  if (usable.length < 2) return null;

  // 4) 生成新块：静止形状 = 当前形状
  const out: Chunk[] = [];
  const kept = new Set<number>();
  for (const gp of usable) {
    const id = nextChunkId++;
    for (const pi of gp) pool.owner[pi] = id;
    let cx = 0;
    let cy = 0;
    for (const pi of gp) {
      cx += pool.px[pi]!;
      cy += pool.py[pi]!;
    }
    cx /= gp.length;
    cy /= gp.length;
    const rx = new Float32Array(gp.length);
    const ry = new Float32Array(gp.length);
    for (let k = 0; k < gp.length; k++) {
      rx[k] = pool.px[gp[k]!]! - cx;
      ry[k] = pool.py[gp[k]!]! - cy;
    }
    const keep: number[] = [];
    for (const ci of local) {
      const a = cons.a[ci]!;
      const b = cons.b[ci]!;
      // 用 indexOf 而不是 includes：Cocos 工程 tsconfig 的 lib 是 ES2015，没有 includes
      if (gp.indexOf(a) >= 0 && gp.indexOf(b) >= 0) {
        keep.push(ci);
        kept.add(ci);
        cons.owner[ci] = id;
      }
    }
    const c = new Chunk(id, gp, rx, ry, keep, chunk.profile);
    c.generation = chunk.generation + 1;
    c.effHardness = chunk.effHardness;
    // 继承湿润度：断开后两块都是软的
    for (let k = 0; k < gp.length; k++) {
      const src = chunk.parts.indexOf(gp[k]!);
      if (src >= 0) c.wet[k] = chunk.wet[src]!;
    }
    c.refreshWetness();
    out.push(c);
  }
  chunk.alive = false;
  // 只回收没有被任何子块继承的约束，否则会把子块也一起「断」掉
  for (const ci of chunk.cons) {
    if (!kept.has(ci)) cons.kill(ci);
  }
  return out;
}
