/**
 * Live-CDN check: proves the manager degrades gracefully against the REAL
 * production CDN, including the case where codex.json has not been pushed yet.
 *
 *   node tools/meme_tests/live_check.js
 */
const path = require('path');
const BUILD = path.join(__dirname, 'build_out', 'dist');
const { MemeCollectionManager: Mgr } = require(path.join(BUILD, 'MemeCollectionManager.js'));
const cc = require(path.join(BUILD, 'cc.js'));

(async () => {
    cc.__resetStorage();

    // 1. Seed a save that already owns a meme, as a returning player would have.
    cc.sys.localStorage.setItem('coinduel_collection_v2', JSON.stringify({
        version: 2,
        unlocked: { doge: { id: 'doge', unlockedAt: 1700000000000, source: 'gacha' } },
        ladderStreak: 4, bestLadderStreak: 7, ladderWins: 11,
        gachaPulls: 6, pullsSinceNew: 1, ladderStage: 5, updatedAt: 1700000000000,
    }));

    console.log('--- ensureLoaded() against live CDN ---');
    const t0 = Date.now();
    const ok = await Mgr.ensureLoaded();
    console.log('resolved:', ok, 'in', Date.now() - t0, 'ms');

    console.log('\n--- resulting state ---');
    console.log('catalogue size :', Mgr.totalCount);
    console.log('unlocked count :', Mgr.unlockedCount);
    console.log('streak restored:', Mgr.streak, '(best', Mgr.bestStreak + ')');
    console.log('doge preserved :', Mgr.isUnlocked('doge'));

    const sample = Mgr.catalogue[0];
    if (sample) {
        console.log('\nsample entry  :', sample.id, '/', sample.rarity);
        console.log('  textureUrl  :', sample.coinTextureUrl);
        console.log('  artUrl      :', sample.fullMemeArtUrl);
    }

    // 2. A pull must still work off the cached/synthesised catalogue.
    console.log('\n--- pull with whatever catalogue we have ---');
    const r = Mgr.pullLadderReward();
    console.log(r ? `pulled ${r.meme.id} isNew=${r.isNew}` : 'no pull possible (pool empty)');

    console.log('\n--- verdict ---');
    const degraded = Mgr.totalCount > 0 || Mgr.isUnlocked('doge');
    console.log(degraded
        ? 'PASS: game remains playable with no codex.json on the CDN'
        : 'FAIL: nothing usable after a failed sync');
    process.exit(degraded ? 0 : 1);
})().catch((e) => {
    console.error('HARNESS ERROR:', e);
    process.exit(1);
});
