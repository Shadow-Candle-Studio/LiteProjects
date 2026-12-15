/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/constraints.ts
 * 同步命令：node tools/sync-core.mjs
 */
import type { Pool } from './pool';

export const KIND_TUBE = 0;
export const KIND_BEND = 1;
export const KIND_CHUNK = 2;
/** 只有「弦被压得太短」才生效的弯曲约束：限制单节点最大转角 */
export const KIND_BEND_MIN = 3;

/**
 * XPBD 距离约束集合。
 * 断裂 = 把 alive 置 0，零分配。
 */
export class Constraints {
  readonly cap: number;
  count = 0;
  readonly a: Int32Array;
  readonly b: Int32Array;
  readonly rest: Float32Array;
  readonly kind: Uint8Array;
  readonly alive: Uint8Array;
  readonly lambda: Float32Array;
  /** 柔度，越大越软（XPBD 的 compliance，单位 m/N） */
  readonly compliance: Float32Array;
  /** 平滑后的应变 |C|/rest，用于折断判定 */
  readonly strain: Float32Array;
  /** 归属的 chunk id，-1 表示肠壁 */
  readonly owner: Int32Array;

  constructor(cap: number) {
    this.cap = cap;
    this.a = new Int32Array(cap);
    this.b = new Int32Array(cap);
    this.rest = new Float32Array(cap);
    this.kind = new Uint8Array(cap);
    this.alive = new Uint8Array(cap);
    this.lambda = new Float32Array(cap);
    this.compliance = new Float32Array(cap);
    this.strain = new Float32Array(cap);
    this.owner = new Int32Array(cap);
  }

  add(
    a: number,
    b: number,
    rest: number,
    kind: number,
    compliance: number,
    owner = -1,
  ): number {
    if (this.count >= this.cap) throw new Error('Constraints full: 调大 cap');
    const i = this.count++;
    this.a[i] = a;
    this.b[i] = b;
    this.rest[i] = rest > 1e-6 ? rest : 1e-6;
    this.kind[i] = kind;
    this.alive[i] = 1;
    this.lambda[i] = 0;
    this.compliance[i] = compliance;
    this.strain[i] = 0;
    this.owner[i] = owner;
    return i;
  }

  kill(i: number): void {
    this.alive[i] = 0;
  }

  resetLambda(): void {
    for (let i = 0; i < this.count; i++) this.lambda[i] = 0;
  }

  /** 单次迭代。h = 子步长 */
  solve(pool: Pool, h: number): void {
    const { px, py, im } = pool;
    const aa = this.a;
    const bb = this.b;
    const invH2 = 1 / (h * h);
    for (let i = 0; i < this.count; i++) {
      if (this.alive[i] === 0) continue;
      const ia = aa[i];
      const ib = bb[i];
      const wa = im[ia];
      const wb = im[ib];
      const w = wa + wb;
      if (w === 0) continue;
      const dx = px[ib] - px[ia];
      const dy = py[ib] - py[ia];
      let len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-9) len = 1e-9;
      const kind = this.kind[i]!;
      let c = len - this.rest[i];
      if (kind === KIND_BEND_MIN) {
        // 只允许把弦拉长到 rest，不允许压得更短（即限制折角）
        if (c >= 0) continue;
      }
      const alpha = this.compliance[i] * invH2;
      const dLambda = (-c - alpha * this.lambda[i]) / (w + alpha);
      this.lambda[i] += dLambda;
      const k = dLambda / len;
      px[ia] -= dx * k * wa;
      py[ia] -= dy * k * wa;
      px[ib] += dx * k * wb;
      py[ib] += dy * k * wb;

      // 应变平滑（保留符号：正 = 受拉，负 = 受压）。
      // 只有受拉才会折断，受压只是被挤扁。
      const s = c / this.rest[i];
      this.strain[i] += (s - this.strain[i]) * 0.25;
    }
  }
}
