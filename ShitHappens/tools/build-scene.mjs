/**
 * 生成 assets/scene/main.scene
 *
 * 场景刻意做到最小：只有场景根 + 一个挂着 ShitHappensProto 的空节点。
 * Canvas / 正交相机 / 所有绘制层都在组件 onLoad 里运行时创建 ——
 * 这样不依赖任何美术资源、材质或手搭的节点树，换引擎版本也不会因为
 * 序列化格式变动而炸。
 *
 * 用法：node tools/build-scene.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

/* Cocos 的 uuid 压缩：36 位 uuid -> 22 位 base64 串（scene 里 __type__ 用这个） */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function compressUuid(uuid) {
    const hex = uuid.replace(/-/g, '');
    if (hex.length !== 32) throw new Error(`bad uuid: ${uuid}`);
    let out = hex.slice(0, 2);
    for (let i = 2; i < 32; i += 3) {
        const v = parseInt(hex.slice(i, i + 3), 16);
        out += B64[v >> 6] + B64[v & 63];
    }
    return out;
}

/* 用固定 uuid 派生节点 _id，保证每次生成结果一致 */
const NODE_ID_SEED = '9f1c2b70-4a55-4d3e-8b21-77c0e5d94a10';

const SCRIPT_META = join(ROOT, 'assets', 'Scripts', 'ShitHappensProto.ts.meta');
const GLOBALS_JSON = join(HERE, 'scene-globals.json');
const OUT = join(ROOT, 'assets', 'scene', 'main.scene');

const scriptUuid = JSON.parse(readFileSync(SCRIPT_META, 'utf8')).uuid;
const globals = JSON.parse(readFileSync(GLOBALS_JSON, 'utf8'));

const GLOBALS_BASE = 4; // 前 4 个对象是 SceneAsset / Scene / Node / Component

const scene = [
    {
        __type__: 'cc.SceneAsset',
        _name: 'main',
        _objFlags: 0,
        _native: '',
        scene: { __id__: 1 },
        asyncLoadAssets: false,
    },
    {
        __type__: 'cc.Scene',
        _name: 'main',
        _objFlags: 0,
        _parent: null,
        _children: [{ __id__: 2 }],
        _active: true,
        _components: [],
        _prefab: null,
        autoReleaseAssets: false,
        _globals: { __id__: GLOBALS_BASE },
        _id: '7c3e7fab-7b1e-4865-ba84-3cf81b48b9fb',
    },
    {
        __type__: 'cc.Node',
        _name: 'Game',
        _objFlags: 0,
        _parent: { __id__: 1 },
        _children: [],
        _active: true,
        _components: [{ __id__: 3 }],
        _prefab: null,
        _lpos: { __type__: 'cc.Vec3', x: 0, y: 0, z: 0 },
        _lrot: { __type__: 'cc.Quat', x: 0, y: 0, z: 0, w: 1 },
        _lscale: { __type__: 'cc.Vec3', x: 1, y: 1, z: 1 },
        _layer: 1073741824, // Layers.Enum.DEFAULT
        _euler: { __type__: 'cc.Vec3', x: 0, y: 0, z: 0 },
        _id: compressUuid(NODE_ID_SEED),
    },
    {
        __type__: compressUuid(scriptUuid),
        _name: '',
        _objFlags: 0,
        node: { __id__: 2 },
        _enabled: true,
        __prefab: null,
        _id: '',
    },
];

/* 追加 SceneGlobals 子图，并把内部 __id__ 整体平移 */
for (const obj of globals) {
    scene.push(
        JSON.parse(JSON.stringify(obj), (k, v) => (k === '__id__' ? v + GLOBALS_BASE : v)),
    );
}

writeFileSync(OUT, JSON.stringify(scene, null, 2), 'utf8');

console.log(`script uuid   : ${scriptUuid}`);
console.log(`__type__      : ${compressUuid(scriptUuid)}`);
console.log(`objects       : ${scene.length}`);
console.log(`written       : ${OUT}`);

/* 自检：把压缩结果解回去，确认和原 uuid 一致（照抄引擎 decode-uuid.ts 的逻辑） */
const BASE64_VALUES = new Array(128).fill(255);
for (let i = 0; i < B64.length; i++) BASE64_VALUES[B64.charCodeAt(i)] = i;
function decodeUuid(base64) {
    if (base64.length !== 22) return base64;
    const hex = '0123456789abcdef';
    let out = base64[0] + base64[1];
    for (let i = 2; i < 22; i += 2) {
        const lhs = BASE64_VALUES[base64.charCodeAt(i)];
        const rhs = BASE64_VALUES[base64.charCodeAt(i + 1)];
        out += hex[lhs >> 2];
        out += hex[((lhs & 3) << 2) | (rhs >> 4)];
        out += hex[rhs & 0xf];
    }
    return out;
}
const roundTrip = decodeUuid(compressUuid(scriptUuid));
const expect = scriptUuid.replace(/-/g, '');
if (roundTrip !== expect) {
    throw new Error(`uuid 压缩/解压自检失败: ${roundTrip} != ${expect}`);
}
console.log('uuid 压缩往返自检: OK');
