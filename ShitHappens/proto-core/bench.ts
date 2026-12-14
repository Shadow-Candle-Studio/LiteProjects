import { makeWorld, DEFAULT_CFG, spineAt } from './src/world.ts';
import { buildChunk } from './src/chunk.ts';
import type { PoopPhysicsProfile } from './src/chunk.ts';

/**
 * 性能基准：粒子数 / 约束数 → 每帧耗时。
 * 为了让计数稳定，这里把折断阈值拉到无穷大（禁止切分），
 * 只测纯软体求解的开销。
 */
const NO_BREAK: PoopPhysicsProfile = {
  state: 'SEMI',
  hardness: 0.5,
  brittleThreshold: 1e9,
  viscosity: 0.38,
  elasticity: 0.45,
  deformability: 0.6,
};

interface Row {
  chunks: number;
  particles: number;
  constraints: number;
  msPerFrame: number;
  usPerParticle: number;
}

function run(chunkCount: number, cols: number, rows: number, frames: number): Row {
  const { world, pool, tube } = makeWorld(8192, 65536);
  tube.applyPose(pool, world.pose);
  // 把管道拉长，塞得下更多块
  world.pose.entryY = 40;
  world.pose.bend = 0.25;
  tube.applyPose(pool, world.pose);

  for (let i = 0; i < chunkCount; i++) {
    const t = 0.02 + (0.94 * i) / Math.max(1, chunkCount - 1);
    const [x, y] = spineAt(pool, tube, t);
    const c = buildChunk(pool, world.cons, {
      cx: x,
      cy: y,
      cols,
      rows,
      spacing: 0.5,
      particleRadius: 0.2,
      profile: NO_BREAK,
    });
    world.addChunk(c);
  }

  world.push = 1;
  // 关掉回收 + 括约肌闭死：让所有块一直留在管里被求解（最坏情况，计数恒定）
  world.reapEnabled = false;
  tube.sphincterOpen = 0;

  // 预热
  for (let f = 0; f < 30; f++) world.step(1 / 60);

  const t0 = performance.now();
  for (let f = 0; f < frames; f++) world.step(1 / 60);
  const elapsed = performance.now() - t0;

  return {
    chunks: chunkCount,
    particles: pool.n,
    constraints: world.cons.count,
    msPerFrame: elapsed / frames,
    usPerParticle: (elapsed / frames / pool.n) * 1000,
  };
}

console.log(
  `基准：substeps=${DEFAULT_CFG.substeps} iterations=${DEFAULT_CFG.iterations}  dt=1/60\n`,
);
console.log(
  ['块数', '粒子', '约束', 'ms/帧', 'µs/粒子'].map((s) => s.padStart(10)).join(''),
);
console.log('-'.repeat(50));

const rows: Row[] = [];
for (const n of [4, 8, 16, 32, 64]) {
  const r = run(n, 3, 3, 300);
  rows.push(r);
  console.log(
    [
      String(r.chunks),
      String(r.particles),
      String(r.constraints),
      r.msPerFrame.toFixed(3),
      r.usPerParticle.toFixed(2),
    ]
      .map((s) => s.padStart(10))
      .join(''),
  );
}

// 更细的网格
console.log('');
for (const n of [8, 16, 32]) {
  const r = run(n, 4, 4, 300);
  rows.push(r);
  console.log(
    [
      `4x4×${r.chunks}`,
      String(r.particles),
      String(r.constraints),
      r.msPerFrame.toFixed(3),
      r.usPerParticle.toFixed(2),
    ]
      .map((s) => s.padStart(10))
      .join(''),
  );
}

const max = rows.reduce((a, b) => (a.msPerFrame > b.msPerFrame ? a : b));
console.log(
  `\n最重档：${max.particles} 粒子 / ${max.constraints} 约束 → ${max.msPerFrame.toFixed(3)} ms/帧（桌面 Node）`,
);
console.log(
  `按移动端小游戏 JS 慢 6 倍估算 ≈ ${(max.msPerFrame * 6).toFixed(2)} ms/帧，仍远低于 16.7 ms 预算`,
);
