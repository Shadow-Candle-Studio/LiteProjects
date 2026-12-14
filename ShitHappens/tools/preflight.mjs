/**
 * 上传前体检：检查「即将提交的文件集合」是否足以让工程在别的机器上 clone 后正常打开。
 *
 * 检查的是 git 提交集合，不是工作区 —— 因为只有提交了的才会上传。
 *
 * 用法：
 *   node tools/preflight.mjs
 *   node tools/preflight.mjs <filelist.json>     # 无 git 环境时，传入路径清单
 *
 * 路径清单格式：["ShitHappens/package.json", ...]，相对仓库根目录。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = resolve(HERE, '..');
const PROJECT_NAME = 'ShitHappens';

function git(args, cwd) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 拿到「如果现在提交，会包含的文件」清单 */
function collectCommitted() {
    const explicit = process.argv[2];
    if (explicit) {
        // PowerShell 的 Set-Content -Encoding utf8 会带 BOM，这里去掉
        const raw = readFileSync(resolve(process.cwd(), explicit), 'utf8').replace(/^\uFEFF/, '');
        const list = JSON.parse(raw);
        return { repoRoot: resolve(PROJECT, '..'), paths: list };
    }

    let repoRoot;
    try {
        repoRoot = git(['rev-parse', '--show-toplevel'], PROJECT).trim();
    } catch (e) {
        console.error('无法调用 git 获取提交集合：' + e.message);
        console.error('请改用：node tools/preflight.mjs <filelist.json>');
        process.exit(1);
    }

    const tracked = git(['ls-files', '--', PROJECT_NAME], repoRoot)
        .split(/\r?\n/)
        .filter(Boolean);

    const status = git(
        ['status', '--porcelain=v1', '--untracked-files=all', '--', PROJECT_NAME],
        repoRoot,
    )
        .split(/\r?\n/)
        .filter(Boolean);

    const untracked = status
        .filter((l) => l.startsWith('?? '))
        .map((l) => l.slice(3).replace(/^"|"$/g, ''));

    return { repoRoot, paths: [...tracked, ...untracked] };
}

const { repoRoot, paths: committedPaths } = collectCommitted();
const committed = new Set(committedPaths);
const rel = (p) => p.slice(PROJECT_NAME.length + 1).replace(/\\/g, '/');

const files = [...committed].filter((p) => {
    const full = join(repoRoot, p);
    return existsSync(full) && statSync(full).isFile();
});
const set = new Set(files.map(rel));

const errors = [];
const warns = [];
const ok = [];

/* ---------- 1. 工程必需文件 ---------- */
for (const need of ['package.json', 'tsconfig.json', 'assets', 'settings']) {
    const hit = [...set].some((f) => f === need || f.startsWith(need + '/'));
    if (!hit) errors.push(`缺少工程必需项: ${need}`);
}
if (set.has('package.json')) {
    const pkg = JSON.parse(readFileSync(join(PROJECT, 'package.json'), 'utf8'));
    if (!pkg.uuid) errors.push('package.json 里没有 uuid —— Cocos 认不出这是工程');
    if (!pkg.creator || !pkg.creator.version) errors.push('package.json 里没有 creator.version');
    else ok.push(`package.json: uuid + creator ${pkg.creator.version}`);
}

/* ---------- 2. assets 下每个文件/目录都必须有 .meta ---------- */
const assetFiles = [...set].filter((f) => f.startsWith('assets/') && !f.endsWith('.meta'));
const assetMetas = new Set([...set].filter((f) => f.startsWith('assets/') && f.endsWith('.meta')));
let missingMeta = 0;
for (const f of assetFiles) {
    if (!assetMetas.has(f + '.meta')) {
        errors.push(`资源缺少 .meta: ${f}`);
        missingMeta++;
    }
}
/* 目录也要有 meta（assets 根目录除外） */
const dirs = new Set();
for (const f of [...assetFiles, ...[...assetMetas].map((m) => m.slice(0, -5))]) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
}
for (const d of dirs) {
    if (d === 'assets' || d === 'assets/') continue;
    if (!assetMetas.has(d + '.meta')) errors.push(`目录缺少 .meta: ${d}`);
}
if (missingMeta === 0) ok.push(`assets 下 ${assetFiles.length} 个资源 + ${dirs.size - 1} 个目录都有 .meta`);

/* ---------- 3. 不能被提交的生成物 ---------- */
const BAD = ['library/', 'temp/', 'profiles/', 'build/', 'local/', 'native/', 'node_modules/'];
for (const b of BAD) {
    const hit = [...set].filter((f) => f.startsWith(b) || f.includes('/' + b));
    for (const h of hit) errors.push(`生成物被纳入了提交: ${h}`);
}
if (![...set].some((f) => BAD.some((b) => f.startsWith(b)))) ok.push('生成物 (library/temp/... ) 未被纳入提交');

/* ---------- 4. 场景 <-> 脚本 uuid 能对上 ---------- */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64V = new Array(128).fill(64);
for (let i = 0; i < 64; i++) B64V[B64.charCodeAt(i)] = i;
function decodeUuid(s) {
    if (s.length !== 22) return null;
    const hex = '0123456789abcdef';
    let out = s[0] + s[1];
    for (let i = 2; i < 22; i += 2) {
        const lhs = B64V[s.charCodeAt(i)];
        const rhs = B64V[s.charCodeAt(i + 1)];
        if (lhs === 64 || rhs === 64) return null;
        out += hex[lhs >> 2] + hex[((lhs & 3) << 2) | (rhs >> 4)] + hex[rhs & 0xf];
    }
    return out;
}
const scriptUuids = new Set(
    [...set]
        .filter((f) => f.startsWith('assets/') && f.endsWith('.ts.meta'))
        .map((f) => JSON.parse(readFileSync(join(PROJECT, f), 'utf8')).uuid.replace(/-/g, '')),
);
for (const scene of [...set].filter((f) => f.endsWith('.scene'))) {
    const data = JSON.parse(readFileSync(join(PROJECT, scene), 'utf8'));
    if (!Array.isArray(data)) {
        errors.push(`${scene} 不是数组`);
        continue;
    }
    let custom = 0;
    for (const obj of data) {
        const t = obj.__type__;
        if (typeof t !== 'string' || t.startsWith('cc.')) continue;
        const hex = decodeUuid(t);
        custom++;
        if (!hex) errors.push(`${scene}: 组件 __type__ "${t}" 不是合法压缩 uuid`);
        else if (!scriptUuids.has(hex)) errors.push(`${scene}: 组件 ${t} 找不到对应的已提交脚本 .meta`);
    }
    ok.push(`${scene}: ${data.length} 个对象，${custom} 个自定义组件引用均能对上脚本`);
}

/* ---------- 5. settings 里的场景指向 ---------- */
const sceneJson = 'settings/v2/packages/scene.json';
if (set.has(sceneJson)) {
    const cur = JSON.parse(readFileSync(join(PROJECT, sceneJson), 'utf8'))['current-scene'];
    const sceneMetas = [...assetMetas].filter((m) => m.endsWith('.scene.meta'));
    const uuids = sceneMetas.map((m) => JSON.parse(readFileSync(join(PROJECT, m), 'utf8')).uuid);
    if (!uuids.includes(cur)) {
        warns.push(`scene.json 的 current-scene (${cur}) 对不上任何已提交场景，打开时不会自动定位到 main.scene`);
    } else {
        ok.push('settings/v2/packages/scene.json 的 current-scene 能对上已提交的 main.scene');
    }
} else {
    warns.push('没有提交 settings/v2/packages/scene.json（clone 后不会自动打开 main.scene，需要手动双击）');
}

/* ---------- 6. 文本文件里的本机绝对路径 ---------- */
const TEXT = /\.(ts|js|mjs|json|md|txt|gitignore|scene|meta)$/;
const ABS = /(?:[A-Za-z]:\\[^\s"'`)\]]+|\/(?:Users|home)\/[^\s"'`)\]]+)/;
for (const f of set) {
    if (!TEXT.test(f) && !f.endsWith('.gitignore')) continue;
    const text = readFileSync(join(PROJECT, f), 'utf8');
    const m = text.match(ABS);
    if (m) errors.push(`${f}: 出现本机绝对路径 "${m[0]}"`);
}
if (!errors.some((e) => e.includes('绝对路径'))) ok.push('提交内容里没有本机绝对路径');

/* ---------- 输出 ---------- */
console.log(`提交集合: ${set.size} 个文件`);
for (const o of ok) console.log('  ✓ ' + o);
for (const w of warns) console.log('  ! ' + w);
if (errors.length) {
    console.error('\n体检失败:');
    for (const e of errors) console.error('  ✗ ' + e);
    process.exit(1);
}
console.log('\n体检通过 —— 这份提交集合在别的机器 clone 后可以正常打开');
