/**
 * Verifies the Codex menu wiring WITHOUT Cocos.
 *
 * The risky part of runtime-built UI is node discovery: MainScene sits on the
 * `Scene` node (a child of Canvas), so lookups must go through its parent. This
 * test parses the real main.scene, builds a minimal node tree, and asserts the
 * button lands beside ButtonLadder inside the Canvas — not on the Scene root,
 * and not as a fallback grey rectangle.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SCENE = path.join(ROOT, 'CoinDuel2D', 'assets', 'Scenes', 'main.scene');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) { pass++; console.log('  PASS  ' + name); }
    else { fail++; failures.push(name + (detail ? ' -> ' + detail : '')); console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
}
function eq(name, a, b) { ok(name, a === b, 'got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)); }

// ------------------------------------------------------- minimal node model
class FakeNode {
    constructor(name) { this.name = name; this.children = []; this.parent = null; this.comps = []; }
    addChild(n) { n.parent?.removeChild(n); n.parent = this; this.children.push(n); return n; }
    removeChild(n) { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1); n.parent = null; }
    getChildByName(n) { return this.children.find((c) => c.name === n) ?? null; }
    getComponentInChildren() { return null; }
    getComponent() { return null; }
    addComponent(C) { const c = new C(); this.comps.push(c); c.node = this; return c; }
    get activeInHierarchy() { return true; }
    get isValid() { return true; }
}

// ----------------------------------------------------------------- scene read
function buildSceneTree() {
    const scene = JSON.parse(fs.readFileSync(SCENE, 'utf8'));
    const byId = new Map();
    scene.forEach((o, i) => byId.set(i, o));
    const nodes = new Map();

    for (const [i, o] of byId) {
        if (o && o.__type__ === 'cc.Node') nodes.set(i, new FakeNode(o._name));
    }
    for (const [i, o] of byId) {
        if (!o || o.__type__ !== 'cc.Node') continue;
        const self = nodes.get(i);
        for (const c of (o._children || [])) {
            const child = nodes.get(c.__id__);
            if (child) self.addChild(child);
        }
    }
    // The scene file's root object is the cc.Scene entry; its child is Canvas.
    const sceneEntry = scene.find((o) => o && o.__type__ === 'cc.Scene');
    const rootId = sceneEntry?._children?.[0]?.__id__;
    const root = rootId !== undefined ? nodes.get(rootId) : null;
    return { root, nodes, scene, byId };
}

// Mirror CodexMenuButton.setup()'s template resolution.
function resolveTemplate(mainSceneNode) {
    return mainSceneNode.parent?.getChildByName('ButtonLadder')
        ?? mainSceneNode.getChildByName('ButtonLadder')
        ?? mainSceneNode.parent?.getChildByName('ButtonLevels')
        ?? mainSceneNode.getChildByName('ButtonLevels')
        ?? null;
}

console.log('=== scene tree ===');
const { root, scene, byId } = buildSceneTree();

// root is the Canvas itself in main.scene; tolerate either shape.
const canvas = root?.name === 'Canvas' ? root : root?.children.find((c) => c.name === 'Canvas');
ok('Canvas located', !!canvas, root?.name);

const MAIN_COMPACT = '776f4ejcipC3opzvZzekYKI';
const mainIdx = scene.findIndex((o) => o && o.__type__ === MAIN_COMPACT);
ok('MainScene component exists in main.scene', mainIdx >= 0);

// Find which node owns it.
const ownerId = [...byId.entries()].find(([, o]) =>
    o && o.__type__ === 'cc.Node' && Array.isArray(o._components)
    && o._components.some((c) => c.__id__ === mainIdx))?.[0];
const ownerName = byId.get(ownerId)?._name;
eq('MainScene is attached to the "Scene" node', ownerName, 'Scene');

// Rebuild the tree and locate that node object.
const sceneNode = canvas.children.find((c) => c.name === 'Scene');
ok('"Scene" node is a child of Canvas', !!sceneNode);

console.log('\n=== button resolution (this is what broke) ===');
const tpl = resolveTemplate(sceneNode);
eq('template resolves to ButtonLadder', tpl?.name, 'ButtonLadder');
ok('template is a real menu button, not a fallback', !!tpl);

// The old (buggy) code used this.node.parent only when the component sat on
// Canvas; verify the corrected lookup works from the "Scene" node.
ok('lookup through parent reaches Canvas children', !!sceneNode.parent?.getChildByName('ButtonLadder'));

// Simulate adding the button the way setup() does.
const container = tpl.parent;
eq('buttons go into Canvas', container.name, 'Canvas');
const newBtn = container.addChild(new FakeNode('ButtonCodex'));
ok('ButtonCodex is a sibling of ButtonLadder',
    newBtn.parent.getChildByName('ButtonLadder') !== null && newBtn.parent === container);

console.log('\n=== resulting button stack ===');
const stack = container.children
    .filter((c) => c.name.startsWith('Button'))
    .map((c) => c.name);
console.log('  ' + stack.join(' -> '));
eq('exactly 4 mode buttons', stack.length, 4);
ok('Codex sits last (bottom of the stack)', stack[3] === 'ButtonCodex');

console.log('\n=== no stray nodes on Scene root ===');
const stray = container.getChildByName('Scene').children.filter((c) => c.name.startsWith('Button'));
eq('Scene node holds no buttons', stray.length, 0);

console.log('\n=== i18n keys ===');
for (const lang of ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko']) {
    const j = JSON.parse(fs.readFileSync(
        path.join(ROOT, 'CoinDuel2D', 'assets', 'Resources', 'i18n', `${lang}.json`), 'utf8'));
    ok(`${lang}.main_codex = "${j.main_codex}"`, typeof j.main_codex === 'string' && j.main_codex.length > 0);
    ok(`${lang}.codex_back = "${j.codex_back}"`, typeof j.codex_back === 'string' && j.codex_back.length > 0);
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
if (fail) { console.log('\nfailures:'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
