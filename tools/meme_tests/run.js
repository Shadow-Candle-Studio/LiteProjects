/**
 * Gacha + codex verification. Runs the REAL scripts (copied byte-identical at
 * test time) against a `cc` stub, in plain Node.
 *
 *   node tools/meme_tests/run.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'CoinDuel2D', 'assets', 'Scripts', 'Meme');
const BUILD = path.join(__dirname, 'build_out');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail) {
    if (cond) {
        pass++;
        console.log('  PASS  ' + name);
    } else {
        fail++;
        failures.push(name + (detail ? '  -> ' + detail : ''));
        console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : ''));
    }
}

function eq(name, actual, expected) {
    ok(name, actual === expected, 'got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected));
}

function near(name, actual, expected, tol) {
    ok(name, Math.abs(actual - expected) <= tol,
        'got ' + actual.toFixed(4) + ' want ' + expected + ' +-' + tol);
}

// ---------------------------------------------------------------- build step
function sha(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function build() {
    fs.rmSync(BUILD, { recursive: true, force: true });
    fs.mkdirSync(path.join(BUILD, 'src'), { recursive: true });

    const files = [
        'MemeCoinData.ts',
        'CdnConfig.ts',
        'MemeCollectionManager.ts',
        'MemeJuiceRules.ts',
        'BundledCodex.ts',
        'MemeAbilityResolve.ts',
    ];
    const sums = {};
    for (const f of files) {
        const from = path.join(SRC, f);
        const to = path.join(BUILD, 'src', f);
        fs.copyFileSync(from, to);
        sums[f] = { src: sha(from), copy: sha(to) };
    }
    fs.copyFileSync(path.join(__dirname, 'cc-stub.ts'), path.join(BUILD, 'src', 'cc.ts'));

    // Reject the test if a copy drifted from the source it claims to test.
    for (const f of files) {
        if (sums[f].src !== sums[f].copy) throw new Error('copy mismatch for ' + f);
    }
    console.log('  sources verified byte-identical:', files.join(', '));

    const tsconfig = {
        compilerOptions: {
            target: 'ES2020',
            module: 'commonjs',
            moduleResolution: 'node',
            strict: false,
            skipLibCheck: true,
            esModuleInterop: true,
            outDir: path.join(BUILD, 'dist'),
            rootDir: path.join(BUILD, 'src'),
            baseUrl: path.join(BUILD, 'src'),
            paths: { cc: ['./cc.ts'] },
            lib: ['ES2020', 'DOM'],
            types: ['node'],
            typeRoots: [path.join(__dirname, 'node_modules', '@types')],
        },
        include: [path.join(BUILD, 'src', '*.ts')],
    };
    fs.writeFileSync(path.join(BUILD, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2));

    const tscJs = path.join(ROOT, 'CoinDuel2D', 'node_modules', 'typescript', 'bin', 'tsc');
    execFileSync(process.execPath, [tscJs, '-p', path.join(BUILD, 'tsconfig.json')], { stdio: 'inherit' });

    // `cc` resolves at runtime through a tiny shim package inside the build dir.
    const ccDir = path.join(BUILD, 'node_modules', 'cc');
    fs.mkdirSync(ccDir, { recursive: true });
    fs.writeFileSync(path.join(ccDir, 'package.json'), JSON.stringify({ name: 'cc', main: 'index.js' }));
    fs.writeFileSync(path.join(ccDir, 'index.js'), "module.exports = require('../../dist/cc.js');\n");
    console.log('  compiled -> tools/meme_tests/build_out\n');
}

// ------------------------------------------------------------------ fixture
function loadModules() {
    const data = require(path.join(BUILD, 'dist', 'MemeCoinData.js'));
    const mgr = require(path.join(BUILD, 'dist', 'MemeCollectionManager.js'));
    const rules = require(path.join(BUILD, 'dist', 'MemeJuiceRules.js'));
    const ability = require(path.join(BUILD, 'dist', 'MemeAbilityResolve.js'));
    const ccstub = require(path.join(BUILD, 'dist', 'cc.js'));
    return { data, Mgr: mgr.MemeCollectionManager, rules, ability, ccstub };
}

/** Deterministic PRNG so a failure is reproducible. */
function makeRng(seed) {
    let s = seed >>> 0;
    return function () {
        s |= 0;
        s = (s + 0x6D2B79F5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Minimal gacha-pool meme for synthetic catalogues. */
function meme(id, rarity) {
    return {
        id,
        name: id,
        rarity,
        coinTextureUrl: 'textures/' + id + '.png',
        fullMemeArtUrl: 'memes/art/' + id + '.png',
        sfx: {},
        vfx: { onAbility: 'spark', onPerfect: 'none', shake: 0 },
        ability: { type: 'striker', params: {} },
        loreDescription: 'synthetic',
        unlockCondition: 'gacha_pool',
    };
}

// -------------------------------------------------------------------- tests
async function main() {
    console.log('=== build ===');
    build();

    const { data, Mgr, rules, ability, ccstub } = loadModules();
    const codexPath = path.join(ROOT, 'cdn', 'memes', 'codex.json');
    const codexRaw = JSON.parse(fs.readFileSync(codexPath, 'utf8'));

    // ---- 1. shipping codex parses cleanly -------------------------------
    console.log('=== codex.json ===');
    const parsed = data.parseMemeCodex(codexRaw);
    eq('codex entry count', parsed.length, 3);
    eq('ids preserved', parsed.map((m) => m.id).join(','), 'maodie_cat_01,meme_02,bomb');
    ok('all rarities valid', parsed.every((m) => data.MEME_RARITIES.indexOf(m.rarity) >= 0));
    ok('all have lore', parsed.every((m) => m.loreDescription.length > 20));
    ok('all abilities parsed', parsed.every((m) => m.ability.type));
    const frozen = parsed.find((m) => m.id === 'maodie_cat_01');
    eq('freeze param survives', frozen.ability.params.freezeMs, 1200);
    eq('starter condition read', data.readUnlockCondition(frozen.unlockCondition).kind, 'starter');
    const bomb = parsed.find((m) => m.id === 'bomb');
    eq('custom behaviorId survives', bomb.ability.params.behaviorId, 'BombBehavior');
    eq('every sfx slot filled', parsed.filter((m) =>
        Object.keys(m.sfx).length === 5).length, 3);
    eq('gacha-eligible count', parsed.filter(data.isGachaEligible).length, 1);
    eq('bomb excluded from gacha pool', data.isGachaEligible(bomb), false);
    eq('freeze -> FreezeBehavior', ability.behaviorIdForAbility(frozen.ability), 'FreezeBehavior');
    eq('bomb behavior id', ability.behaviorIdForMeme(bomb), 'BombBehavior');

    // Every asset reference must point at something that actually exists.
    const fs2 = fs;
    for (const m of parsed) {
        for (const key of ['coinTextureUrl', 'fullMemeArtUrl']) {
            const rel = m[key];
            const disk = path.join(ROOT, 'cdn', rel);
            ok(`${m.id}.${key} exists in /cdn (${rel})`, fs2.existsSync(disk));
        }
    }
    // SFX must resolve the way DynamicAssetLoader actually resolves them:
    //   1. a CDN path with an audio extension, or
    //   2. a PRESET_SFX key, or
    //   3. a Resources path (no extension) that exists on disk.
    // The third case is what `resources.load()` needs: bare `sounds/x` works,
    // but a bare `x` only works if it is a preset key.
    const audioExt = /\.(mp3|wav|ogg|m4a|aac|webm)$/i;
    const PRESET_KEYS = ['shot', 'coinfall', 'collision'];
    const resourcesDir = path.join(ROOT, 'CoinDuel2D', 'assets', 'Resources');
    const resourcesHas = (rel) =>
        ['mp3', 'wav', 'ogg'].some((e) => fs2.existsSync(path.join(resourcesDir, `${rel}.${e}`)));
    // Presets must point at a file that exists, otherwise the key is a trap.
    // Scope the regex to the PRESET_SFX block: PRESET_COIN_SKINS also has a
    // `shot:` key and would shadow it.
    const loaderSrc = fs2.readFileSync(
        path.join(ROOT, 'CoinDuel2D', 'assets', 'Scripts', 'Meme', 'DynamicAssetLoader.ts'), 'utf8');
    const sfxBlock = /PRESET_SFX:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*?)\};/.exec(loaderSrc);
    ok('PRESET_SFX block found', !!sfxBlock);
    for (const key of PRESET_KEYS) {
        const m2 = sfxBlock ? new RegExp(`\\b${key}:\\s*'([^']+)'`).exec(sfxBlock[1]) : null;
        ok(`PRESET_SFX.${key} -> ${m2 ? m2[1] : '?'} exists`,
            !!m2 && resourcesHas(m2[1]));
    }
    for (const m of parsed) {
        for (const [slot, ref] of Object.entries(m.sfx)) {
            const isCdnPath = audioExt.test(ref);
            const isPreset = PRESET_KEYS.includes(ref);
            const isResourcesPath = resourcesHas(ref);
            ok(`${m.id}.sfx.${slot} resolves (${ref})`,
                isCdnPath || isPreset || isResourcesPath,
                isPreset ? '' : 'not a preset, not on CDN, not under Resources/');
        }
    }

    // Ability types must map to behaviors that are actually registered, or the
    // coin silently behaves like a plain coin.
    const behaviorSrc = fs2.readdirSync(path.join(ROOT, 'CoinDuel2D', 'assets', 'Scripts', 'Behaviors'))
        .filter((f) => f.endsWith('.ts'))
        .map((f) => fs2.readFileSync(path.join(ROOT, 'CoinDuel2D', 'assets', 'Scripts', 'Behaviors', f), 'utf8'))
        .join('\n');
    const registered = new Set(
        [...behaviorSrc.matchAll(/BehaviorRegistry\.register\('([^']+)'/g)].map((m) => m[1]));
    ok('behavior registry has entries', registered.size >= 5, [...registered].join(','));
    const TYPE_TO_BEHAVIOR = { freeze: 'FreezeBehavior', flash: 'FlashStepBehavior', striker: 'NoneBehavior' };
    for (const m of parsed) {
        const t = m.ability.type;
        if (t === 'custom') {
            const id = m.ability.params.behaviorId;
            ok(`${m.id} custom behavior '${id}' is registered`, registered.has(String(id)));
        } else {
            const impl = TYPE_TO_BEHAVIOR[t];
            ok(`${m.id} ability '${t}' -> ${impl} is registered`,
                !!impl && registered.has(impl));
        }
    }

    // ---- 2. hostile input is dropped, not thrown -------------------------
    console.log('\n=== defensive parsing ===');
    const dirty = data.parseMemeCodex({
        memes: [
            { id: 'good_one', name: 'A', rarity: 'Epic' },
            { id: 'bad id!', name: 'B' },
            { id: '', name: 'C' },
            null,
            { id: 'good_one', name: 'dupe' },
            { id: 'rarity_x', rarity: 'Legendary', ability: { type: 'nope' } },
        ],
    });
    eq('bad ids dropped + dupe collapsed', dirty.length, 2);
    eq('unknown rarity -> Common', dirty[1].rarity, 'Common');
    eq('unknown ability -> striker', dirty[1].ability.type, 'striker');
    eq('garbage input safe', data.parseMemeCodex('nonsense').length, 0);
    eq('null input safe', data.parseMemeCodex(null).length, 0);

    // ---- 3. remote sync: cache-buster + local server ----------------------
    console.log('\n=== remote sync ===');
    let seenUrl = null;
    const seenQuery = [];
    const server = http.createServer((req, res) => {
        seenUrl = req.url;
        seenQuery.push(req.url);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(codexRaw));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const url = 'http://127.0.0.1:' + port + '/codex.json';

    ccstub.__resetStorage();
    const loaded = await Mgr.ensureLoaded(url);
    eq('ensureLoaded resolved true', loaded, true);
    ok('request carried a cache-buster', /\?t=\d{10,}/.test(seenUrl || ''), 'saw ' + seenUrl);
    eq('catalogue filled from network', Mgr.totalCount, 3);
    eq('starter granted on load', Mgr.isUnlocked('maodie_cat_01'), true);
    eq('gacha-eligible not granted free', Mgr.isUnlocked('meme_02'), false);
    eq('unlocked count after load', Mgr.unlockedCount, 1);

    // save actually persisted
    const rawSave = ccstub.__dumpStorage();
    ok('save written under coinduel_collection_v2', !!rawSave['coinduel_collection_v2']);
    const persisted = JSON.parse(rawSave['coinduel_collection_v2']);
    eq('persisted version', persisted.version, 2);
    eq('persisted starter record', persisted.unlocked.maodie_cat_01.source, 'starter');

    // ---- 4. failed sync degrades, never rejects -------------------------
    console.log('\n=== offline degradation ===');
    const deadUrl = 'http://127.0.0.1:' + port + '/does-not-exist.json';
    server.close();
    await new Promise((r) => setTimeout(r, 50));
    const offlineOk = await Mgr.ensureLoaded(deadUrl);
    ok('offline load did not throw', true);
    ok('offline load returns boolean', typeof offlineOk === 'boolean');
    ok('offline keeps previously unlocked meme', Mgr.isUnlocked('maodie_cat_01'));

    // ---- 5. gacha distribution ------------------------------------------
    console.log('\n=== gacha distribution (5000 pulls) ===');
    // Fresh state, catalogue already in memory from the network load.
    Mgr.reset();
    eq('reset re-grants starter', Mgr.isUnlocked('maodie_cat_01'), true);

    const rng = makeRng(20261122);
    const counts = {};
    let newCount = 0;
    for (let i = 0; i < 5000; i++) {
        const r = Mgr.pullLadderReward(rng);
        if (!r) break;
        counts[r.meme.id] = (counts[r.meme.id] || 0) + 1;
        if (r.isNew) newCount++;
    }
    console.log('  pulls by id:', JSON.stringify(counts));
    console.log('  new unlocks:', newCount);
    ok('gacha never returned null while pool had items', Object.keys(counts).length > 0);
    eq('only gacha-eligible memes awarded',
        Object.keys(counts).every((id) => id === 'meme_02'), true);
    ok('starter never duplicated via gacha', Mgr.isUnlocked('maodie_cat_01'));
    eq('gacha meme eventually collected', Mgr.unlockedCount, 2);
    ok('every pull counted', Mgr.save.gachaPulls === 5000, 'pulls=' + Mgr.save.gachaPulls);

    // ---- 5b. pity rule --------------------------------------------------
    console.log('\n=== pity rule ===');
    // One owned Common (60) vs one unowned Mythic (6*3=18): ~23% per pull, so
    // dry spells happen. Pity must cap them at 9.
    const pityMemes = [meme('pity_common', 'Common'), meme('pity_mythic', 'Mythic')];
    let pityCount = 0;
    let pityAlwaysNew = true;
    let worstDrySpell = 0;
    let trialsWithPity = 0;

    for (let t = 0; t < 60; t++) {
        Mgr.reset();
        Mgr.injectCatalogue(pityMemes);
        Mgr.save.unlocked.pity_common = { id: 'pity_common', unlockedAt: 1, source: 'gacha' };

        let dry = 0;
        let firedThisTrial = false;
        for (let i = 0; i < 40; i++) {
            const r = Mgr.pullLadderReward(makeRng(900 + t * 41 + i));
            if (r.fromPity) {
                pityCount++;
                firedThisTrial = true;
                if (!r.isNew) pityAlwaysNew = false;
            }
            if (r.isNew) break;
            worstDrySpell = Math.max(worstDrySpell, ++dry);
        }
        if (firedThisTrial) trialsWithPity++;
    }
    console.log('  pity-forced pulls:', pityCount, ' trials that needed pity:', trialsWithPity,
        ' worst dry spell:', worstDrySpell);
    ok('pity fired at least once', pityCount >= 1, 'pity=' + pityCount);
    ok('pity always yielded a new meme', pityAlwaysNew);
    ok('dry spell never exceeded the threshold', worstDrySpell <= 9, 'max=' + worstDrySpell);

    // ---- 5c. maxed codex still respects rarity --------------------------
    console.log('\n=== maxed codex: duplicates weighted by rarity ===');
    const dupMemes = [meme('dup_common', 'Common'), meme('dup_epic', 'Epic'), meme('dup_mythic', 'Mythic')];
    Mgr.reset();
    Mgr.injectCatalogue(dupMemes);
    for (const m of dupMemes) {
        Mgr.save.unlocked[m.id] = { id: m.id, unlockedAt: 1, source: 'gacha' };
    }
    const dupCounts = {};
    for (let i = 0; i < 6000; i++) {
        const r = Mgr.pullLadderReward(makeRng(4000 + i));
        dupCounts[r.meme.id] = (dupCounts[r.meme.id] || 0) + 1;
    }
    const commonShare = dupCounts.dup_common / 6000;
    console.log('  shares:', JSON.stringify(Object.fromEntries(
        Object.entries(dupCounts).map(([k, v]) => [k, (v / 6000).toFixed(3)]))));
    // 60 / (60+10+2) = 0.833
    near('Common dominates duplicates', commonShare, 60 / 72, 0.03);
    ok('Mythic is rarest', dupCounts.dup_mythic < dupCounts.dup_epic &&
        dupCounts.dup_epic < dupCounts.dup_common);


    // ---- 6. duplicate compensation ----------------------------------------
    console.log('\n=== duplicate shard bonus ===');
    Mgr.injectCatalogue(parsed);
    Mgr.reset();
    Mgr.save.unlocked.meme_02 = { id: 'meme_02', unlockedAt: 1, source: 'gacha' };
    Mgr.recordLadderWin();
    Mgr.recordLadderWin();
    const dupPull = Mgr.pullLadderReward(makeRng(4242));
    ok('duplicate pull awards shards', (dupPull.duplicateBonus ?? 0) >= 5);
    ok('tokens persisted', Mgr.save.duplicateTokens >= dupPull.duplicateBonus);

    // ---- 7. streak raises high-rarity share ------------------------------
    console.log('\n=== streak shifts rarity weights ===');
    // One meme per rarity, all owned, so the streak boost is the only variable.
    const streakMemes = [
        meme('s_common', 'Common'), meme('s_rare', 'Rare'),
        meme('s_epic', 'Epic'), meme('s_mythic', 'Mythic'),
    ];
    function epicShare(streak) {
        Mgr.reset();
        Mgr.injectCatalogue(streakMemes);
        for (const m of streakMemes) {
            Mgr.save.unlocked[m.id] = { id: m.id, unlockedAt: 1, source: 'gacha' };
        }
        for (let i = 0; i < streak; i++) Mgr.recordLadderWin();
        let epic = 0;
        const N = 6000;
        for (let i = 0; i < N; i++) {
            if (Mgr.pullLadderReward(makeRng(50 + i)).meme.id === 's_epic') epic++;
        }
        return epic / N;
    }
    const share0 = epicShare(0);
    const share10 = epicShare(10);
    // streak 0: 10/100 = 0.100   streak 10: 20/(36+30+20+5.2) = 0.219
    console.log('  Epic share streak0:', share0.toFixed(3), ' streak10:', share10.toFixed(3));
    near('Epic share at streak 0', share0, 0.100, 0.02);
    near('Epic share at streak 10', share10, 20 / 91.2, 0.03);
    ok('higher streak increases Epic share', share10 > share0 + 0.05,
        share0.toFixed(3) + ' -> ' + share10.toFixed(3));

    // ---- 8. streak bookkeeping -------------------------------------------
    console.log('\n=== ladder bookkeeping ===');
    Mgr.reset();
    eq('streak starts 0', Mgr.streak, 0);
    Mgr.recordLadderWin(); Mgr.recordLadderWin(); Mgr.recordLadderWin();
    eq('streak after 3 wins', Mgr.streak, 3);
    eq('best streak tracked', Mgr.bestStreak, 3);
    const lost = Mgr.recordLadderLoss();
    eq('loss returns lost streak', lost, 3);
    eq('streak reset on loss', Mgr.streak, 0);
    eq('best streak survives loss', Mgr.bestStreak, 3);
    eq('stage reset on loss', Mgr.save.ladderStage, 1);

    // ---- 9. streak-gated free unlocks ------------------------------------
    console.log('\n=== progression unlocks ===');
    Mgr.reset();
    // Shipping codex gates nothing on streaks yet, so this must be a no-op.
    const none = Mgr.collectProgressionUnlocks();
    eq('no streak-gated memes in shipping codex -> empty', none.length, 0);
    const stageNone = Mgr.unlockFromStage(99);
    eq('no stage-gated memes in shipping codex -> empty', stageNone.length, 0);

    // Synthetic streak-3 gate.
    Mgr.reset();
    Mgr.injectCatalogue([
        meme('gate_3', 'Rare'),
        Object.assign(meme('gate_5', 'Epic'), { unlockCondition: 'ladder_streak_5' }),
        Object.assign(meme('gate_stage_2', 'Epic'), { unlockCondition: 'stage_2_clear' }),
        Object.assign(meme('never', 'Mythic'), { unlockCondition: 'always_locked' }),
    ]);
    Mgr.save.unlocked.gate_3 = { id: 'gate_3', unlockedAt: 1, source: 'gacha' };

    Mgr.recordLadderWin(); Mgr.recordLadderWin();
    eq('streak 2 does not grant gate_5', Mgr.collectProgressionUnlocks().length, 0);
    for (let i = 0; i < 3; i++) Mgr.recordLadderWin();
    const gateGranted = Mgr.collectProgressionUnlocks();
    eq('streak 5 grants exactly one', gateGranted.length, 1);
    eq('granted the right meme', gateGranted[0].id, 'gate_5');
    eq('recorded as streak source', Mgr.save.unlocked.gate_5.source, 'streak');
    eq('streak snapshot stored', Mgr.save.unlocked.gate_5.streak, 5);
    eq('not granted twice', Mgr.collectProgressionUnlocks().length, 0);

    eq('stage 1 does not grant stage_2', Mgr.unlockFromStage(1).length, 0);
    eq('stage 2 grants it', Mgr.unlockFromStage(2).length, 1);
    eq('stage unlock source', Mgr.save.unlocked.gate_stage_2.source, 'stage');
    eq('always_locked never granted', Mgr.isUnlocked('never'), false);
    eq('always_locked never in gacha pool',
        (function () {
            for (let i = 0; i < 500; i++) {
                if (Mgr.pullLadderReward(makeRng(i)).meme.id === 'never') return false;
            }
            return true;
        })(), true);

    // ---- 10. save round-trip through a fresh process ---------------------
    console.log('\n=== save round-trip ===');
    Mgr.injectCatalogue(parsed);
    Mgr.reset();
    Mgr.recordLadderWin(); Mgr.recordLadderWin();
    const saved = Mgr.pullLadderReward(makeRng(7));
    ok('pull returned a meme', !!saved);
    const snapshot = JSON.parse(ccstub.__dumpStorage()['coinduel_collection_v2']);
    ok('streak persisted', snapshot.ladderStreak === 2, 'streak=' + snapshot.ladderStreak);
    ok('gacha pull persisted', snapshot.gachaPulls === 1);
    ok('the pulled meme persisted', !!snapshot.unlocked[saved.meme.id],
        'id=' + saved.meme.id + ' keys=' + Object.keys(snapshot.unlocked).join(','));
    eq('persisted unlock count', Object.keys(snapshot.unlocked).length, 2);

    // Corrupt-save tolerance: truncate to invalid JSON, must not throw.
    ccstub.sys.localStorage.setItem('coinduel_collection_v2', '{ broken');
    // Force a fresh read by evicting the module cache.
    const mgrPath = require.resolve(path.join(BUILD, 'dist', 'MemeCollectionManager.js'));
    delete require.cache[mgrPath];
    const { MemeCollectionManager: Fresh } = require(mgrPath);
    let threw = false;
    try {
        Fresh.save;
    } catch (e) {
        threw = true;
    }
    ok('corrupt save does not throw', !threw);
    eq('corrupt save falls back to 0 streak', Fresh.streak, 0);

    // ---- 11. Perfect Score rule ----------------------------------------
    console.log('\n=== perfect score rule ===');
    const P = rules.isPerfectScore;
    const base = { finalShotHits: 1, combo: 3, score: 12, duration: 40 };
    ok('clean finish + top combo = perfect', P(base));
    eq('grade is perfect', rules.perfectGrade(base), 'perfect');
    ok('multi-coin final shot is not perfect',
        !P(Object.assign({}, base, { finalShotHits: 2 })));
    ok('combo 1 is not perfect', !P(Object.assign({}, base, { combo: 1 })));
    ok('top combo but 2 hits is not perfect',
        !P(Object.assign({}, base, { combo: 9, finalShotHits: 3 })));
    ok('zero score is not perfect', !P(Object.assign({}, base, { score: 0 })));
    ok('combo 2 exactly is perfect', P(Object.assign({}, base, { combo: 2 })));
    eq('high combo but messy = clean', rules.perfectGrade(
        Object.assign({}, base, { combo: 5, finalShotHits: 4 })), 'clean');
    eq('low combo = normal', rules.perfectGrade(
        Object.assign({}, base, { combo: 0, finalShotHits: 1 })), 'normal');
    eq('top tier constant', rules.TOP_COMBO_TIER, 2);

    // ---- 12. end-to-end ladder reward flow ------------------------------
    console.log('\n=== e2e: ladder win -> streak -> unlock -> persist ===');
    Mgr.injectCatalogue(parsed);
    Mgr.reset();
    eq('profile starts with only the starter', Mgr.unlockedCount, 1);

    // Simulate five Ladder wins exactly as GameScene._onLadderWin does.
    const seen = [];
    for (let win = 1; win <= 5; win++) {
        const streak = Mgr.recordLadderWin();
        const free = Mgr.collectProgressionUnlocks();
        const pull = Mgr.pullLadderReward(makeRng(300 + win));
        seen.push({ win, streak, free: free.length, pull: pull && pull.meme.id, isNew: pull && pull.isNew });
        for (const m of free) {
            ok('streak-granted meme is owned: ' + m.id, Mgr.isUnlocked(m.id));
        }
        if (pull) {
            ok('pulled meme is owned: ' + pull.meme.id, Mgr.isUnlocked(pull.meme.id));
        }
    }
    console.log('  5 wins:', JSON.stringify(seen));
    eq('streak after 5 wins', Mgr.streak, 5);
    eq('best streak', Mgr.bestStreak, 5);
    eq('gacha pulls recorded', Mgr.save.gachaPulls, 5);
    eq('gacha memes collected via ladder', Mgr.unlockedCount, 2);

    // A loss resets the streak but must not lose collected memes.
    const beforeLoss = Mgr.unlockedCount;
    Mgr.recordLadderLoss();
    eq('loss resets streak', Mgr.streak, 0);
    eq('loss keeps every collected meme', Mgr.unlockedCount, beforeLoss);

    // ---- summary ---------------------------------------------------------
    console.log('\n=== ' + pass + ' passed, ' + fail + ' failed ===');
    if (fail) {
        console.log('\nfailures:');
        for (const f of failures) console.log('  - ' + f);
        process.exit(1);
    }
}

main().catch((e) => {
    console.error('\nHARNESS ERROR:', e);
    process.exit(1);
});
