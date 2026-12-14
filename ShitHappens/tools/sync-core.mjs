/**
 * 把 proto-core/src/*.ts 同步到 assets/Scripts/core/*.ts
 *
 * 为什么要这一步：
 *  - proto-core 是 Node 直接跑的（需要 import 里带 .ts 扩展名）
 *  - Cocos Creator 的 TS 工程要求 import 不带扩展名
 *  - 所以权威实现在 proto-core/src，Cocos 侧是生成副本
 *
 * 用法：node tools/sync-core.mjs
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SRC = join(ROOT, 'proto-core', 'src');
const DST = join(ROOT, 'assets', 'Scripts', 'core');

mkdirSync(DST, { recursive: true });

const BANNER = `/* 自动生成，请勿手改。
 * 权威实现：proto-core/src/%NAME%
 * 同步命令：node tools/sync-core.mjs
 */
`;

let count = 0;
for (const file of readdirSync(SRC).filter((f) => f.endsWith('.ts'))) {
  const raw = readFileSync(join(SRC, file), 'utf8');
  // './pool.ts' -> './pool'
  const out = raw.replace(/(from\s+['"]\.\/[A-Za-z0-9_-]+)\.ts(['"])/g, '$1$2');
  writeFileSync(join(DST, file), BANNER.replace('%NAME%', file) + out, 'utf8');
  count++;
}

console.log(`synced ${count} file(s) -> ${DST}`);
