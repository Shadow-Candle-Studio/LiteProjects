/**
 * 场景结构静态校验
 *
 * 不能跑 Creator 命令行构建的情况下，至少把最容易出错的地方机械校验一遍：
 *  1) 所有 {"__id__": n} 引用都在数组范围内
 *  2) 每个 __type__ 要么是引擎内置（cc.*），要么能解码回某个脚本的 uuid
 *  3) Scene._globals 指向 cc.SceneGlobals
 *  4) 组件的 node 反向引用成立，且节点 _components 里确实包含它
 *
 * 用法：node tools/validate-scene.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCENE = join(ROOT, 'assets', 'scene', 'main.scene');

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
        out += hex[lhs >> 2];
        out += hex[((lhs & 3) << 2) | (rhs >> 4)];
        out += hex[rhs & 0xf];
    }
    return out;
}

/* 收集所有脚本 uuid（去掉短横线，便于比较） */
function collectScriptUuids(dir, acc = []) {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
            collectScriptUuids(full, acc);
        } else if (name.endsWith('.ts.meta')) {
            const meta = JSON.parse(readFileSync(full, 'utf8'));
            acc.push({ uuid: meta.uuid.replace(/-/g, ''), file: full });
        }
    }
    return acc;
}

const scripts = collectScriptUuids(join(ROOT, 'assets', 'Scripts'));
const scriptHex = new Set(scripts.map((s) => s.uuid));

const data = JSON.parse(readFileSync(SCENE, 'utf8'));
const errors = [];
const notes = [];

if (!Array.isArray(data)) errors.push('场景根不是数组');

/* 1) __id__ 完整性 */
const walk = (o, path) => {
    if (Array.isArray(o)) {
        o.forEach((v, i) => walk(v, `${path}[${i}]`));
        return;
    }
    if (o && typeof o === 'object') {
        if ('__id__' in o) {
            const id = o.__id__;
            if (!Number.isInteger(id) || id < 0 || id >= data.length) {
                errors.push(`${path}: __id__=${id} 越界 (长度 ${data.length})`);
            }
            return;
        }
        for (const k of Object.keys(o)) walk(o[k], `${path}.${k}`);
    }
};
walk(data, 'scene');

/* 2) __type__ 可解析 */
let custom = 0;
data.forEach((obj, i) => {
    const t = obj.__type__;
    if (typeof t !== 'string') {
        errors.push(`[${i}] 缺少 __type__`);
        return;
    }
    if (t.startsWith('cc.')) return;
    const hex = decodeUuid(t);
    if (hex === null) {
        errors.push(`[${i}] __type__ "${t}" 既不是 cc.* 也不是 22 位压缩 uuid`);
        return;
    }
    if (!scriptHex.has(hex)) {
        errors.push(`[${i}] __type__ "${t}" 解码后 ${hex} 找不到对应脚本`);
        return;
    }
    const hit = scripts.find((s) => s.uuid === hex);
    custom++;
    notes.push(`[${i}] 自定义组件 -> ${hit.file.replace(ROOT + '\\', '')}`);
});

/* 3) Scene 与 _globals */
const sceneObj = data[1];
if (!sceneObj || sceneObj.__type__ !== 'cc.Scene') {
    errors.push('索引 1 不是 cc.Scene');
} else {
    const g = sceneObj._globals && data[sceneObj._globals.__id__];
    if (!g || g.__type__ !== 'cc.SceneGlobals') {
        errors.push('Scene._globals 未指向 cc.SceneGlobals');
    } else {
        const missing = ['ambient', 'shadows', '_skybox', 'fog'].filter((k) => {
            const ref = g[k];
            return !ref || data[ref.__id__] === undefined;
        });
        if (missing.length) errors.push(`SceneGlobals 子项缺失: ${missing.join(',')}`);
        else notes.push('SceneGlobals 子项齐全 (ambient/shadows/skybox/fog)');
    }
}

/* 4) 组件与节点的双向引用 */
data.forEach((obj, i) => {
    if (obj.__type__ && !obj.__type__.startsWith('cc.') && obj.node) {
        const nodeObj = data[obj.node.__id__];
        if (!nodeObj || nodeObj.__type__ !== 'cc.Node') {
            errors.push(`[${i}] 组件的 node 引用不是 cc.Node`);
            return;
        }
        const back = (nodeObj._components || []).some((c) => c.__id__ === i);
        if (!back) errors.push(`[${i}] 所属节点 ${nodeObj._name} 的 _components 没有反过来包含它`);
        else notes.push(`组件挂在节点 "${nodeObj._name}" 上，双向引用成立`);
    }
});

console.log(`场景对象数 : ${data.length}`);
console.log(`脚本 meta  : ${scripts.length} 个`);
console.log(`自定义组件 : ${custom} 个`);
for (const n of notes) console.log('  ✓ ' + n);

if (errors.length) {
    console.error('\n校验失败:');
    for (const e of errors) console.error('  ✗ ' + e);
    process.exit(1);
}
console.log('\n场景校验通过');
