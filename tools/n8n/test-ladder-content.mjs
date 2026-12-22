// Offline tests for ladder.json validation (no Cocos, no n8n).
//
//   node tools/n8n/test-ladder-content.mjs
//
// Imports the real game module (CoinDuel2D/assets/Scripts/Ladder/LadderContentSchema.ts)
// via Node's built-in TypeScript type stripping (Node >= 22.18 / 23.6), and the
// n8n Code-node validator (tools/n8n/publish-ladder-code-node.js), and checks both
// agree on the same inputs, so the pipeline can never publish something the game rejects.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const schemaUrl = pathToFileURL(path.join(root, 'CoinDuel2D/assets/Scripts/Ladder/LadderContentSchema.ts')).href;
const S = await import(schemaUrl);

let passed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('  ok  ', name); }
    catch (e) { console.error('  FAIL', name, '\n', e); process.exitCode = 1; }
}

console.log('LadderContentSchema');

test('null input -> defaults, no crash', () => {
    const { data } = S.parseLadderContent(null);
    assert.equal(data.tiers.length, S.DEFAULT_LADDER_CONTENT.tiers.length);
    assert.equal(data.tiers[0].fromStreak, 0);
});

test('garbage input -> defaults + warning', () => {
    const { data, warnings } = S.parseLadderContent('not json at all');
    assert.equal(data.tiers[0].name, 'Bronze');
    assert.ok(warnings.length > 0);
});

test('values are clamped', () => {
    const { data } = S.parseLadderContent({ tiers: [{ aiAccuracy: 5, turnSeconds: 0.1, coins: 99, colors: 9, walls: -2, passes: 50, maxShots: 1, aiDelay: -3 }] });
    const t = data.tiers[0];
    assert.equal(t.aiAccuracy, 1);
    assert.equal(t.turnSeconds, 3);
    assert.equal(t.coins, 16);
    assert.equal(t.colors, 4);
    assert.equal(t.walls, 0);
    assert.equal(t.passes, 5);
    assert.equal(t.maxShots, 10);
    assert.equal(t.aiDelay, 0.15);
});

test('v1 files still load: coinsPerColor -> coins, suddenDeath ignored', () => {
    const { data } = S.parseLadderContent({ schemaVersion: 1, suddenDeath: { enabled: true }, tiers: [{ fromStreak: 0, coinsPerColor: 4 }] });
    assert.equal(data.tiers[0].coins, 8);
    assert.equal(data.schemaVersion, 2);
    assert.equal('suddenDeath' in data, false);
});

test('memePool cleaned; tiers asking for more memes than the pool are capped', () => {
    const { data, warnings } = S.parseLadderContent({ memePool: ['1', 2, 'doge', 'bad id!', '1'], tiers: [{ memes: 4 }] });
    assert.deepEqual(data.memePool, ['1', '2', 'doge']);
    assert.equal(data.tiers[0].memes, 3);
    assert.ok(warnings.some((w) => /capped/.test(w)));
});

test('tiers sorted, first forced to 0, rows inherit previous row', () => {
    const { data, warnings } = S.parseLadderContent({
        tiers: [
            { fromStreak: 6, name: 'Gold', aiAccuracy: 0.9 },
            { fromStreak: 1, name: 'Iron', aiAccuracy: 0.6, turnSeconds: 11 },
        ],
    });
    assert.deepEqual(data.tiers.map((t) => t.name), ['Gold', 'Iron'].reverse());
    assert.equal(data.tiers[0].fromStreak, 0);
    assert.ok(warnings.some((w) => /forced to 0/.test(w)));
    // Gold came after Iron in the input, so it inherited Iron's turnSeconds.
    assert.equal(data.tiers.find((t) => t.name === 'Gold').turnSeconds, 11);
});

test('numeric strings from Google Sheets are accepted', () => {
    const { data } = S.parseLadderContent({ tiers: [{ fromStreak: '0', aiAccuracy: '0.65', coins: '7.6' }] });
    assert.equal(data.tiers[0].aiAccuracy, 0.65);
    assert.equal(data.tiers[0].coins, 8);
});

test('duplicate fromStreak keeps the later row', () => {
    const { data } = S.parseLadderContent({ tiers: [{ fromStreak: 0, name: 'A' }, { fromStreak: 0, name: 'B' }] });
    assert.equal(data.tiers.length, 1);
    assert.equal(data.tiers[0].name, 'B');
});

test('legacy config.json ladder block seeds tier 0 when no tiers given', () => {
    const { data } = S.parseLadderContent({}, { aiAccuracy: 0.42, coinsPerColor: 6 });
    assert.equal(data.tiers[0].aiAccuracy, 0.42);
    assert.equal(data.tiers[0].coins, 12);
});

console.log('Match rules');

test('facesMatch: same colour OR same meme', () => {
    const s = { color: 0, meme: '1' };
    assert.equal(S.facesMatch(s, { color: 0, meme: '2' }), true);
    assert.equal(S.facesMatch(s, { color: 3, meme: '1' }), true);
    assert.equal(S.facesMatch(s, { color: 1, meme: '2' }), false);
});

test('legalTargets: only matching coins, wild when nothing matches', () => {
    const s = { color: 0, meme: '1' };
    const a = { id: 'a', color: 0, meme: '2' };
    const b = { id: 'b', color: 1, meme: '2' };
    const r1 = S.legalTargets(s, [a, b]);
    assert.deepEqual(r1.targets.map((t) => t.id), ['a']);
    assert.equal(r1.wild, false);
    const r2 = S.legalTargets(s, [b]);
    assert.deepEqual(r2.targets.map((t) => t.id), ['b']);
    assert.equal(r2.wild, true);
});

test('dealFaces: right count, only allowed colours/memes, evenly spread', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const faces = S.dealFaces(12, 3, ['1', '2'], rand);
    assert.equal(faces.length, 12);
    assert.ok(faces.every((f) => f.color >= 0 && f.color < 3 && ['1', '2'].includes(f.meme)));
    // 6 combos, 12 coins -> every combo exactly twice.
    const counts = {};
    for (const f of faces) counts[f.color + f.meme] = (counts[f.color + f.meme] || 0) + 1;
    assert.deepEqual(Object.values(counts).sort(), [2, 2, 2, 2, 2, 2]);
});

test('every built-in tier deals a board where the opening shooter has a legal target or is wild', () => {
    const { data } = S.parseLadderContent(null);
    for (const t of data.tiers) {
        for (let i = 0; i < 50; i++) {
            const faces = S.dealFaces(t.coins, t.colors, data.memePool.slice(0, t.memes));
            const { targets } = S.legalTargets(faces[0], faces.slice(1));
            assert.ok(targets.length > 0, t.name);
        }
    }
});

test('tierIndexForStreak picks highest matching tier', () => {
    const { data } = S.parseLadderContent(null);
    assert.equal(S.tierIndexForStreak(data, 0), 0);
    assert.equal(S.tierIndexForStreak(data, 2), 1);
    assert.equal(S.tierIndexForStreak(data, 4), 1);
    assert.equal(S.tierIndexForStreak(data, 999), data.tiers.length - 1);
});

test('rewards: pullEveryNWins + milestones', () => {
    const { data } = S.parseLadderContent({ rewards: { pullEveryNWins: 2, milestones: [10, '5', 5, -1, 'x'] } });
    assert.equal(S.winEarnsPull(data, 1), false);
    assert.equal(S.winEarnsPull(data, 2), true);
    assert.deepEqual(data.rewards.milestones, [5, 10]);
    assert.equal(S.isMilestone(data, 5), true);
    const off = S.parseLadderContent({ rewards: { pullEveryNWins: 0 } }).data;
    assert.equal(S.winEarnsPull(off, 4), false);
});

test('strings: bad language codes and keys dropped', () => {
    const { data } = S.parseLadderContent({ strings: { en: { ladder_foul: 'NOPE!', 'Bad Key': 'x' }, '../evil': { a: 'b' } } });
    assert.deepEqual(Object.keys(data.strings), ['en']);
    assert.deepEqual(data.strings.en, { ladder_foul: 'NOPE!' });
});

test('bundled Resources/ladder.json and cdn/ladder.json parse without warnings', () => {
    for (const rel of ['CoinDuel2D/assets/Resources/ladder.json', 'cdn/ladder.json']) {
        const raw = JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
        const { warnings } = S.parseLadderContent(raw);
        assert.deepEqual(warnings, [], rel);
    }
});

test('cdn/manifest.json lists ladder.json as kind json', () => {
    const man = JSON.parse(readFileSync(path.join(root, 'cdn/manifest.json'), 'utf8'));
    const item = man.items.find((i) => i.filename === 'ladder.json');
    assert.ok(item, 'ladder.json missing from manifest');
    assert.equal(item.kind, 'json');
});

// ── n8n Code node: same inputs must produce the same tiers as the game ──
console.log('n8n publish-ladder Code node');

function runCodeNode(webhookJson, cfg = {}) {
    const src = readFileSync(path.join(here, 'publish-ladder-code-node.js'), 'utf8');
    // "Repo Config" is a Set node with Include Other Input Fields, so config + payload arrive merged.
    const json = { ...webhookJson, ...cfg };
    const ctx = {
        $input: { all: () => [{ json }], first: () => ({ json }) },
        Buffer,
        result: null,
    };
    vm.createContext(ctx);
    vm.runInContext(`result = (function(){ ${src} })();`, ctx);
    // Objects from the vm realm have foreign prototypes; normalise for deepStrictEqual.
    return JSON.parse(JSON.stringify(ctx.result[0].json));
}

test('webhook body: full ladder.json passes and matches game parser', () => {
    const body = {
        memePool: ['1', '2', 'doge'],
        tiers: [
            { fromStreak: 0, name: 'Bronze', aiAccuracy: 0.5, coins: 6, walls: 1 },
            { fromStreak: 3, name: 'Silver', aiAccuracy: 2, memes: 4, passes: 3, coinsPerColor: 5 },
        ],
    };
    const out = runCodeNode({ body });
    assert.equal(out.ok, true, out.error);
    const game = S.parseLadderContent(body).data;
    assert.deepEqual(out.content.tiers, game.tiers);
    assert.deepEqual(out.content.memePool, game.memePool);
    assert.equal(out.content.tiers[1].aiAccuracy, 1);
    assert.equal(out.content.tiers[1].memes, 3);
    assert.equal(out.content.tiers[1].coins, 10);
    assert.ok(Buffer.from(out.contentBase64, 'base64').toString('utf8').includes('"Silver"'));
});

test('sheet rows (flat tier rows) are assembled into tiers', () => {
    const rows = [
        { kind: 'tier', fromStreak: '0', name: 'Bronze', aiAccuracy: '0.5', turnSeconds: '12', coins: '6', walls: '0', passes: '3' },
        { kind: 'tier', fromStreak: '4', name: 'Gold', aiAccuracy: '0.85', walls: '2', mud: '1' },
        { kind: 'setting', key: 'memePool', value: '1, 2, doge' },
        { kind: 'setting', key: 'rewards.pullEveryNWins', value: '3' },
        { kind: 'setting', key: 'rewards.milestones', value: '3,6,9' },
        { kind: 'string', lang: 'en', key: 'ladder_foul', value: 'Oops!' },
        { kind: '', name: '' },
    ];
    const out = runCodeNode({ rows });
    assert.equal(out.ok, true, out.error);
    assert.equal(out.content.tiers.length, 2);
    assert.equal(out.content.tiers[1].turnSeconds, 12);
    assert.equal(out.content.tiers[1].passes, 3);
    assert.equal(out.content.tiers[1].walls, 2);
    assert.equal(out.content.tiers[1].mud, 1);
    assert.deepEqual(out.content.memePool, ['1', '2', 'doge']);
    assert.equal(out.content.rewards.pullEveryNWins, 3);
    assert.deepEqual(out.content.rewards.milestones, [3, 6, 9]);
    assert.equal(out.content.strings.en.ladder_foul, 'Oops!');
});

test('rejects empty payload', () => {
    const out = runCodeNode({ body: {} });
    assert.equal(out.ok, false);
    assert.equal(out.statusCode, 400);
});

test('rejects bad secret when one is configured', () => {
    const out = runCodeNode({ body: { tiers: [{}] }, headers: {} }, { webhookSecret: 's3cret' });
    assert.equal(out.ok, false);
    assert.equal(out.statusCode, 401);
});

// ── commit node against a fake GitHub ──
console.log('n8n commit node (mock GitHub)');

async function runCommitNode(validated, files) {
    const src = readFileSync(path.join(here, 'publish-ladder-commit.js'), 'utf8');
    const calls = [];
    const helpers = {
        async httpRequest(opts) {
            calls.push(opts.method + ' ' + opts.url.replace(/\?.*$/, ''));
            const m = opts.url.match(/\/contents\/(.+?)(\?|$)/);
            if (opts.url.startsWith('https://purge.jsdelivr.net/')) return { status: 'ok' };
            const p = m ? decodeURIComponent(m[1]) : '';
            if (opts.method === 'GET') {
                if (!files[p]) { const e = new Error('404'); e.statusCode = 404; throw e; }
                return { sha: 'sha-' + p, content: Buffer.from(files[p]).toString('base64') };
            }
            if (opts.method === 'PUT') {
                files[p] = Buffer.from(opts.body.content, 'base64').toString('utf8');
                return { commit: { sha: 'abcdef1234' } };
            }
            throw new Error('unexpected ' + opts.method);
        },
    };
    const json = validated;
    const ctx = { $input: { first: () => ({ json }) }, $vars: {}, Buffer, helpers, result: null, Date, JSON };
    vm.createContext(ctx);
    const items = await vm.runInContext(`(async function(){ ${src} }).call({ helpers })`, ctx);
    return { out: JSON.parse(JSON.stringify(items[0].json)), calls, files };
}

const validated = runCodeNode({ body: { tiers: [{ fromStreak: 0, name: 'Bronze' }] } }, { githubToken: 't', owner: 'o', repo: 'r', branch: 'main' });
const baseManifest = JSON.stringify({ version: 7, items: [{ filename: 'memes/index.json', hash: 'x', kind: 'meme' }] });

await (async () => {
    try {
        const { out, files, calls } = await runCommitNode(validated, { 'cdn/manifest.json': baseManifest });
        assert.equal(out.ok, true, out.error);
        assert.ok(files['cdn/ladder.json'].includes('"Bronze"'));
        const man = JSON.parse(files['cdn/manifest.json']);
        assert.equal(man.version, 8);
        const item = man.items.find((i) => i.filename === 'ladder.json');
        assert.equal(item.kind, 'json');
        assert.match(item.hash, /^n8n-ladder-/);
        assert.equal(man.items.length, 2, 'existing items kept');
        assert.ok(calls.some((c) => c.startsWith('GET https://purge.jsdelivr.net/gh/o/r@main/cdn/manifest.json')));
        passed++; console.log('  ok   first publish writes ladder.json + manifest hash, purges jsDelivr');

        const again = await runCommitNode(validated, files);
        assert.equal(again.out.ok, true);
        assert.equal(again.out.skipped, true);
        assert.equal(JSON.parse(again.files['cdn/manifest.json']).version, 8, 'no manifest bump when unchanged');
        passed++; console.log('  ok   unchanged content is skipped (no commit spam from the schedule)');

        const noTok = await runCommitNode({ ...validated, githubToken: '' }, {});
        assert.equal(noTok.out.ok, false);
        assert.equal(noTok.out.statusCode, 500);
        passed++; console.log('  ok   missing token -> clear 500 error');
    } catch (e) {
        console.error('  FAIL commit node\n', e); process.exitCode = 1;
    }
})();

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
