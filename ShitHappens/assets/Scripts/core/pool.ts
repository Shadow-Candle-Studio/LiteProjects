/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/pool.ts
 * 同步命令：node tools/sync-core.mjs
 */
/**
 * 粒子池 —— 结构体数组(SoA)布局。
 * 迷你游戏里 GC 抖动是头号性能杀手，所以全局只分配一次 TypedArray，永不 new Vec2。
 */
export class Pool {
  readonly cap: number;
  n = 0;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pxPrev: Float32Array;
  readonly pyPrev: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** 逆质量，0 表示固定不动 */
  readonly im: Float32Array;
  /** 该粒子属于哪个 chunk（-1 = 肠壁/无归属） */
  readonly owner: Int32Array;
  /** 粒子横向半径（用于管壁限位） */
  readonly rad: Float32Array;

  constructor(cap: number) {
    this.cap = cap;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pxPrev = new Float32Array(cap);
    this.pyPrev = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.im = new Float32Array(cap);
    this.owner = new Int32Array(cap);
    this.rad = new Float32Array(cap);
  }

  add(x: number, y: number, invMass: number, radius = 0.5, ownerId = -1): number {
    if (this.n >= this.cap) throw new Error('Pool full: 调大 cap');
    const i = this.n++;
    this.px[i] = x;
    this.py[i] = y;
    this.pxPrev[i] = x;
    this.pyPrev[i] = y;
    this.vx[i] = 0;
    this.vy[i] = 0;
    this.im[i] = invMass;
    this.rad[i] = radius;
    this.owner[i] = ownerId;
    return i;
  }

  pin(i: number): void {
    this.im[i] = 0;
    this.vx[i] = 0;
    this.vy[i] = 0;
  }

  setPos(i: number, x: number, y: number): void {
    this.px[i] = x;
    this.py[i] = y;
    this.pxPrev[i] = x;
    this.pyPrev[i] = y;
  }
}
