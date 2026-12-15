import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, spineAt, BELLY_SPEC } from './src/world.ts';

const OUT = join(import.meta.dirname, 'out');
mkdirSync(OUT, { recursive: true });

const DIAG = process.env.DIAG === '1';

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/* ------------------------------------------------------------------ */
/* 场景：肚子里的蛇形肠道（无重力），用手去拉其中一层                  */
/* ------------------------------------------------------------------ */
const { world, pool, tube, belly } = makeWorld(4096, 16384);
tube.pinchOpen = 1;
tube.sphincterOpen = 1;

const DT = 1 / 60;
const SETTLE = 60;
const PULL_END = 200;
const FRAMES = 360;
const REC = 10;

interface FrameRec {
  f: number;
  hand: number[];
  tube: { x: number[]; y: number[]; r: number[] };
}

const frames: FrameRec[] = [];

function capture(f: number): FrameRec {
  const rec: FrameRec = {
    f,
    hand: world.hand.active ? [round(world.hand.x), round(world.hand.y)] : [],
    tube: { x: [], y: [], r: [] },
  };
  for (let i = 0; i < tube.spine.length; i++) {
    const pi = tube.spine[i]!;
    rec.tube.x.push(round(pool.px[pi]!));
    rec.tube.y.push(round(pool.py[pi]!));
    rec.tube.r.push(round(tube.radiusAtRadiusIndex(i)));
  }
  return rec;
}

/** 最大单节点偏转角（度），用来检查「有没有蹦出折角」 */
function maxTurnDeg(): number {
  let mx = 0;
  for (let i = 1; i < tube.n - 1; i++) {
    const a = tube.spine[i - 1]!;
    const b = tube.spine[i]!;
    const c = tube.spine[i + 1]!;
    const ax = pool.px[b]! - pool.px[a]!;
    const ay = pool.py[b]! - pool.py[a]!;
    const bx = pool.px[c]! - pool.px[b]!;
    const by = pool.py[c]! - pool.py[b]!;
    const la = Math.hypot(ax, ay) || 1e-9;
    const lb = Math.hypot(bx, by) || 1e-9;
    const cs = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
    const deg = (Math.acos(cs) * 180) / Math.PI;
    if (deg > mx) mx = deg;
  }
  return mx;
}

let grabX = 0;
let grabY = 0;
let released = false;

for (let f = 0; f < FRAMES; f++) {
  if (f === SETTLE) {
    const p = spineAt(pool, tube, 0.85);
    grabX = p[0];
    grabY = p[1];
    world.grabAt(grabX, grabY);
  } else if (f > SETTLE && f < PULL_END) {
    const k = (f - SETTLE) / (PULL_END - SETTLE);
    const ease = k * k * (3 - 2 * k);
    world.hand.x = grabX;
    world.hand.y = grabY - 1.6 * ease;
  } else if (f === PULL_END && !released) {
    world.releaseHand();
    released = true;
  }

  world.step(DT);

  if (DIAG && f % 20 === 0) {
    const len = tube.currentLength(pool) / tube.restLength;
    console.log(
      `f=${String(f).padStart(3)} 手=${world.hand.active ? '按' : '松'} ` +
        `拉伸=${((len - 1) * 100).toFixed(2)}% 最大转角=${maxTurnDeg().toFixed(1)}°` +
        ` 在肚子里=${belly.depth(grabX, grabY - 1.6).toFixed(2)}`,
    );
  }

  if (f % REC === 0) frames.push(capture(f));
}

const bellyData = {
  cx: BELLY_SPEC.cx,
  cy: BELLY_SPEC.cy,
  hw: BELLY_SPEC.hw,
  hh: BELLY_SPEC.hh,
  corner: BELLY_SPEC.corner,
  openings: BELLY_SPEC.openings,
  outline: belly.outline(0.25),
};

writeFileSync(join(OUT, 'frames.json'), JSON.stringify({ belly: bellyData, frames }));

const len = tube.currentLength(pool) / tube.restLength;
console.log(`\n静止长度=${tube.restLength.toFixed(2)} 当前=${tube.currentLength(pool).toFixed(2)} 拉伸=${((len - 1) * 100).toFixed(2)}%`);
console.log(`最大单节点偏转角=${maxTurnDeg().toFixed(1)}°（限制 34°）`);
console.log(`节点数=${tube.n} 约束=${world.cons.count}`);
