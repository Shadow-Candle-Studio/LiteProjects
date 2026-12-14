/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/geom.ts
 * 同步命令：node tools/sync-core.mjs
 */
/** 2D 凸包（Andrew monotone chain），用于把粒子云画成一坨有轮廓的屎 */
export function convexHull(pts: ReadonlyArray<readonly [number, number]>): [number, number][] {
  const n = pts.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]] as [number, number]);
  const sorted = pts
    .map((p) => [p[0], p[1]] as [number, number])
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));

  const cross = (
    o: [number, number],
    a: [number, number],
    b: [number, number],
  ): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** 把凸包向外偏移 r（简单做法：沿每个顶点与质心的方向外推） */
export function inflateHull(
  hull: ReadonlyArray<readonly [number, number]>,
  r: number,
): [number, number][] {
  const n = hull.length;
  if (n === 0) return [];
  let cx = 0;
  let cy = 0;
  for (const p of hull) {
    cx += p[0];
    cy += p[1];
  }
  cx /= n;
  cy /= n;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = hull[(i - 1 + n) % n]!;
    const b = hull[i]!;
    const c = hull[(i + 1) % n]!;
    // 用相邻边法线求真实偏移方向，避免锐角被推爆
    let nx = 0;
    let ny = 0;
    for (const [p, q] of [
      [a, b],
      [b, c],
    ] as const) {
      let ex = q[0] - p[0];
      let ey = q[1] - p[1];
      const l = Math.hypot(ex, ey) || 1e-9;
      ex /= l;
      ey /= l;
      nx += -ey;
      ny += ex;
    }
    const nl = Math.hypot(nx, ny) || 1e-9;
    nx /= nl;
    ny /= nl;
    const dot = (b[0] - cx) * nx + (b[1] - cy) * ny;
    const s = dot < 0 ? -1 : 1;
    out.push([b[0] + nx * r * s, b[1] + ny * r * s]);
  }
  return out;
}
