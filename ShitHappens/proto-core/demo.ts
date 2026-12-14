import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, PROFILES, spineAt } from './src/world.ts';
import { buildChunk } from './src/chunk.ts';
import type { Chunk } from './src/chunk.ts';
import { convexHull, inflateHull } from './src/geom.ts';
import type { Pool } from './src/pool.ts';

const OUT = join(import.meta.dirname, 'out');
mkdirSync(OUT, { recursive: true });

const DIAG = process.env.DIAG === '1';

/* ------------------------------------------------------------------ */
/* 0) 自检：2D 极分解求出的旋转角是否等于真实旋转角                     */
/* ------------------------------------------------------------------ */
function selfTestRotation(): number {
  const { world, pool } = makeWorld(512, 4096);
  const c = buildChunk(pool, world.cons, {
    cx: 0,
    cy: 0,
    cols: 3,
    rows: 3,
    spacing: 0.8,
    particleRadius: 0.3,
    profile: PROFILES.SEMI,
  });
  const thetaTrue = 0.7231;
  const cs = Math.cos(thetaTrue);
  const sn = Math.sin(thetaTrue);
  for (const pi of c.parts) {
    const qx = pool.px[pi]!;
    const qy = pool.py[pi]!;
    pool.px[pi] = cs * qx - sn * qy + 3.5;
    pool.py[pi] = sn * qx + cs * qy - 1.25;
  }
  const [theta, det] = c.shapeMatch(pool, 0);
  if (det <= 0) return 1e9;
  return Math.abs(theta - thetaTrue);
}

const err = selfTestRotation();
console.log(`[自检] 极分解旋转角误差 = ${err.toExponential(3)} rad`);

/* ------------------------------------------------------------------ */
/* 1) 搭建场景                                                         */
/* ------------------------------------------------------------------ */
const { world, pool, tube } = makeWorld(4096, 16384);
tube.applyPose(pool, world.pose);

const layout: Array<{ t: number; cols: number; rows: number; key: 'SOLID' | 'SEMI' }> = [
  { t: 0.15, cols: 3, rows: 3, key: 'SOLID' },
  { t: 0.36, cols: 3, rows: 3, key: 'SEMI' },
  { t: 0.57, cols: 3, rows: 3, key: 'SOLID' },
  { t: 0.76, cols: 3, rows: 3, key: 'SEMI' },
];

const initialChunks: Chunk[] = [];
for (const L of layout) {
  const [x, y] = spineAt(pool, tube, L.t);
  const c = buildChunk(pool, world.cons, {
    cx: x,
    cy: y,
    cols: L.cols,
    rows: L.rows,
    spacing: 0.85,
    particleRadius: 0.3,
    profile: PROFILES[L.key],
  });
  world.addChunk(c);
  initialChunks.push(c);
}

// 水洼：泡住靠下那一段（演示「遇水变软 → 断开」）
const [wx, wy] = spineAt(pool, tube, 0.72);
world.water = { x: wx, y: wy, rx: 2.1, ry: 2.2, rate: 0.5 };

/* ------------------------------------------------------------------ */
/* 2) 跑帧                                                             */
/* ------------------------------------------------------------------ */
const DT = 1 / 60;
const FRAMES = 360;
const REC = 12;

function smooth(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}
function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

interface FrameRec {
  f: number;
  angle: number;
  push: number;
  pinch: number;
  bend: number;
  tube: { x: number[]; y: number[]; r: number[] };
  water: number[];
  chunks: {
    id: number;
    hull: number[][];
    state: string;
    hard: number;
    wet: number;
    gen: number;
    strain: number;
    cons: number[][];
  }[];
}

const frames: FrameRec[] = [];
const t0 = performance.now();

for (let f = 0; f < FRAMES; f++) {
  const t = f * DT;

  // 姿势：玩家在 0.4s~1.6s 之间把姿势调正（弯腰 → 挺直）
  const poseT = smooth((t - 0.4) / 1.2);
  world.pose.bend = 0.55 * (1 - poseT);
  world.pose.entryX = -2.6 * (1 - poseT);
  world.pose.entryY = 9.5 - 1.2 * (1 - poseT);
  tube.pinchOpen = 0.15 + 0.85 * poseT;

  // 肛门括约肌：姿势调正 + 持续用力 才会松开
  tube.sphincterOpen = smooth((t - 2.0) / 0.6);

  world.push = t > 0.2 && t < 3.4 ? 1 : 0;

  world.step(DT);

  if (DIAG && f % 15 === 0) {
    const parts = world.aliveChunks.map((c) => {
      const [, cy] = c.centroid(pool);
      return `#${c.id} y=${cy.toFixed(2)} 应=${c.maxStrain.toFixed(3)}/${c.brittle.toFixed(3)} 湿=${c.avgWet.toFixed(2)}`;
    });
    console.log(
      `f=${String(f).padStart(3)} 角=${tube.rectalAngleDeg(pool).toFixed(0)}° 推=${world.push} 狭=${tube.pinchOpen.toFixed(2)} 括=${tube.sphincterOpen.toFixed(2)} | ${parts.join(' | ')}`,
    );
  }

  if (f % REC === 0) frames.push(capture(f, world, pool, tube));
}

function capture(
  f: number,
  w: typeof world,
  p: Pool,
  tu: typeof tube,
): FrameRec {
  const rec: FrameRec = {
    f,
    angle: tu.rectalAngleDeg(p),
    push: w.push,
    pinch: tu.pinchOpen,
    bend: w.pose.bend,
    tube: { x: [], y: [], r: [] },
    water: w.water ? [w.water.x, w.water.y, w.water.rx, w.water.ry] : [],
    chunks: [],
  };
  for (let i = 0; i < tu.spine.length; i++) {
    const pi = tu.spine[i]!;
    rec.tube.x.push(round(p.px[pi]!));
    rec.tube.y.push(round(p.py[pi]!));
    rec.tube.r.push(round(tu.radiusAtRadiusIndex(i)));
  }
  for (const c of w.aliveChunks) {
    const pts = c.parts.map((pi) => [p.px[pi]!, p.py[pi]!] as [number, number]);
    const hull = inflateHull(convexHull(pts), 0.3);
    const consLines: number[][] = [];
    for (const ci of c.cons) {
      if (w.cons.alive[ci] === 0) continue;
      const a = w.cons.a[ci]!;
      const b = w.cons.b[ci]!;
      consLines.push([
        round(p.px[a]!),
        round(p.py[a]!),
        round(p.px[b]!),
        round(p.py[b]!),
        round(w.cons.strain[ci]!),
      ]);
    }
    rec.chunks.push({
      id: c.id,
      hull: hull.map((q) => [round(q[0]), round(q[1])]),
      state: c.profile.state,
      hard: round(c.effHardness),
      wet: round(c.avgWet),
      gen: c.generation,
      strain: round(c.maxStrain),
      cons: consLines,
    });
  }
  return rec;
}

const elapsed = performance.now() - t0;
const summary = world.aliveChunks.map(
  (c) =>
    `chunk#${c.id} gen${c.generation} ${c.profile.state} h=${c.effHardness.toFixed(2)} wet=${c.avgWet.toFixed(2)} 粒子=${c.parts.length}`,
);

writeFileSync(join(OUT, 'frames.json'), JSON.stringify({ frames }));
writeFileSync(
  join(OUT, 'report.txt'),
  [
    `极分解自检误差: ${err.toExponential(3)} rad`,
    `模拟 ${FRAMES} 帧，用时 ${elapsed.toFixed(1)} ms → ${(elapsed / FRAMES).toFixed(3)} ms/帧`,
    `粒子=${pool.n} 约束=${world.cons.count} 块数 ${initialChunks.length} → ${world.aliveChunks.length}`,
    `断裂 ${world.events.length} 次，成功排出 ${world.passed} 块` +
      (initialChunks.length > 0
        ? `（平均每块分裂成 ${(world.passed / initialChunks.length).toFixed(2)} 块后排出）`
        : ''),
    '',
    '断裂事件:',
    ...(world.events.length ? world.events : ['（无）']),
    '',
    '最终状态:',
    ...summary,
  ].join('\n'),
);

console.log(
  `\n模拟 ${FRAMES} 帧用时 ${elapsed.toFixed(1)} ms → ${(elapsed / FRAMES).toFixed(3)} ms/帧`,
);
console.log(
  `粒子 ${pool.n}，约束 ${world.cons.count}，块数 ${initialChunks.length} → ${world.aliveChunks.length}`,
);
console.log('\n断裂事件:');
for (const e of world.events) console.log('  ' + e);
console.log('\n最终状态:');
for (const s of summary) console.log('  ' + s);
