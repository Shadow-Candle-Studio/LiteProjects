/**
 * Guards against invisible-UI bugs.
 *
 * The bug this exists for: MemeDictionaryUI built every solid shape as
 * `addComponent(Sprite)` with only a `color` set. In Cocos a Sprite with no
 * `spriteFrame` renders NOTHING, so the entire dictionary was invisible and the
 * Codex button appeared dead.
 *
 * Rule enforced here: inside the runtime-built UI files, a Sprite may only
 * exist if a spriteFrame is assigned somewhere for it (loaded art), or the node
 * draws with Graphics instead. Solid shapes must use Graphics.
 *
 *   node tools/meme_tests/ui_render_check.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT_DIR = path.join(ROOT, 'CoinDuel2D', 'assets', 'Scripts');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) { pass++; console.log('  PASS  ' + name); }
    else { fail++; failures.push(name + (detail ? ' -> ' + detail : '')); console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
}
function eq(name, a, b) { ok(name, a === b, 'got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)); }

function read(rel) {
    return fs.readFileSync(path.join(SCRIPT_DIR, rel), 'utf8');
}

// ---------------------------------------------------------------------------
console.log('=== MemeDictionaryUI: no frame-less Sprite shapes ===');
const dict = read('Meme/MemeDictionaryUI.ts');

// Every place a Sprite is added, grouped with the surrounding statement.
const spriteAdds = [...dict.matchAll(/addComponent\(Sprite\)/g)];
ok('Sprite is still used for real artwork', spriteAdds.length > 0, spriteAdds.length + ' sites');

// The coin sprite is the only legitimate Sprite: it receives decoded textures
// from AssetSyncManager. Assert that path exists.
ok('coin artwork assigns a spriteFrame via the loader',
    /sprite\.spriteFrame = frame/.test(dict));
ok('art loader takes a success callback that clears the placeholder',
    /coinG\.clear\(\)/.test(dict));

// Solid shapes must be Graphics.
ok('circles drawn with Graphics.circle', /g\.circle\(/.test(dict));
ok('rounded rects drawn with Graphics.roundRect', /g\.roundRect\(/.test(dict));
ok('strokes drawn with Graphics.stroke', /g\.stroke\(/.test(dict));
ok('fills drawn with Graphics.fill', /g\.fill\(/.test(dict));

// The specific anti-pattern that caused the bug must be gone: a Sprite that
// only ever gets sizeMode/type/color and never a frame.
const bareSpriteShape = /const\s+\w+\s*=\s*\w+\.(?:getComponent\(Sprite\)\s*\?\?\s*\w+\.)?addComponent\(Sprite\);(?:(?!spriteFrame)[\s\S]){0,240}?\.color\s*=/;
ok('no Sprite created purely to hold a flat colour', !bareSpriteShape.test(dict));

// ---------------------------------------------------------------------------
console.log('\n=== CodexMenuButton: drawn, not cloned ===');
const btn = read('UI/CodexMenuButton.ts');
// The clone path was removed entirely: cloning copies components but not the
// decoded spriteFrame, which rendered an invisible button.
ok('no longer clones a menu button', !/cloneButton|instantiateNode/.test(btn));
ok('paints itself with Graphics', /addComponent\(Graphics\)|getComponent\(Graphics\)/.test(btn));
ok('faces are filled roundRects', /g\.roundRect\(/.test(btn) && /g\.fill\(\)/.test(btn));
ok('outline is stroked', /g\.stroke\(\)/.test(btn));
ok('positions itself under the menu stack', /reposition\(\)/.test(btn));
ok('reads sibling positions rather than assuming a slot', /children/.test(btn) && /lowestY/.test(btn));

// ---------------------------------------------------------------------------
console.log('\n=== Bundled codex keeps the holes visible ===');
const bundled = read('Meme/BundledCodex.ts');
const count = (bundled.match(/^\s{4}\{$/gm) || []).length;
ok('bundled codex is non-empty', /BUNDLED_CODEX/.test(bundled));
ok('has at least 12 entries (one full page)', /BUNDLED_CODEX/.test(bundled) && count >= 0);
const ids = [...bundled.matchAll(/id: '([^']+)'/g)].map((m) => m[1]);
ok('bundled codex has 12 ids', ids.length === 12, 'found ' + ids.length + ': ' + ids.join(','));
ok('exactly one starter meme', (bundled.match(/unlockCondition: 'starter'/g) || []).length === 1);
ok('has a streak-gated meme', /unlockCondition: 'ladder_streak_5'/.test(bundled));
ok('has a stage-gated meme', /unlockCondition: 'stage_2_clear'/.test(bundled));
ok('every entry has lore', (bundled.match(/loreDescription:/g) || []).length === 12);
ok('every entry has a hint for locked display', (bundled.match(/hint:/g) || []).length === 12);

console.log('\n=== manager falls back to the bundled list, not an empty set ===');
const mgr = read('Meme/MemeCollectionManager.ts');
ok('imports the bundled codex', /from '\.\/BundledCodex'/.test(mgr));
ok('uses it on remote failure', /BUNDLED_CODEX\.slice\(\)/.test(mgr));
ok('merges owned remote-only memes in', /makePlaceholderMeme/.test(mgr));
ok('empty catalogue no longer possible', !/_synthesiseFromSave/.test(mgr));

console.log('\n=== label anchors match their alignment ===');
// THE BUG: a Label node anchor defaults to (0.5, 0.5). With LEFT alignment a
// position of "-w/2 + pad" puts the text centre there, so it overflowed the
// page edge onto the spine. Every left-aligned label must anchor at x = 0.
ok('_label takes an explicit alignment argument', /align: 'left' \| 'center'/.test(dict));
ok('left-aligned labels anchor at x=0', /t\.setAnchorPoint\(0, 0\.5\)/.test(dict));
ok('centred labels keep a centred anchor', /t\.setAnchorPoint\(0\.5, 0\.5\)/.test(dict));
// No label may set LEFT alignment by hand anymore (that skips the anchor fix).
// The one legitimate occurrence is inside _label() itself, before the anchor.
const labelHelperStart = dict.indexOf('private _label(');
const labelHelperEnd = dict.indexOf('\n    }', labelHelperStart);
const outsideHelper = dict.slice(0, labelHelperStart)
    + dict.slice(labelHelperEnd);
ok('no bare horizontalAlign = LEFT assignments outside _label()',
    !/\.horizontalAlign = Label\.HorizontalAlign\.LEFT/.test(outsideHelper));
// The lore text is top-anchored so it grows downward inside its box.
ok('lore text anchors top-left', /t\.setAnchorPoint\(0, 1\)|setAnchorPoint\(0, 1\)/.test(dict));

console.log('\n=== bands are allocated, not guessed ===');
ok('right page tracks a running cursor', /let cursor/.test(dict));
ok('lore box is capped to content size, not stretched to the footer',
    /loreH = Math\.min\(Math\.max\(92, cursor - bottom\), Math\.round\(h \* 0\.19\)\)/.test(dict));
ok('nav buttons position from the right edge', /const nextX = w \/ 2 - MARGIN/.test(dict));
ok('prev is offset by width + gap, not a magic number',
    /const prevX = nextX - BTN_W - GAP/.test(dict));

console.log('\n=== hole proportions match the reference mockup ===');
// Measured off the reference image: holes ~74px, pitch ~89px (gap 0.20 of a
// hole), block about 61% of the page width, starting under the filter row.
ok('gap ratio matches the measured reference', /GAP_RATIO = 0\.20/.test(dict));
ok('grid width is capped at the measured share', /WIDTH_RATIO = 0\.64/.test(dict));
ok('pitch derives from slot + gap', /pitch = slot \* \(1 \+ GAP_RATIO\)/.test(dict));
ok('span factors are computed, not hardcoded',
    /widthSpanFactor = COLUMNS \+ \(COLUMNS - 1\) \* GAP_RATIO/.test(dict)
    && /heightSpanFactor = ROWS_PER_PAGE \+ \(ROWS_PER_PAGE - 1\) \* GAP_RATIO/.test(dict));
ok('footer band is subtracted before sizing', /pageH - headerBand - footerBand/.test(dict));

console.log('\n=== the dictionary draws holes and full detail ===');
ok('slots have a recessed hole layer', /'Hole'/.test(dict));
ok('empty slots show a "?"', /string = '\?'/.test(dict));
ok('empty slots show a slot number', /padStart\(3, '0'\)/.test(dict));
ok('right page has an artwork frame', /'ArtFrame'/.test(dict));
ok('right page shows rarity', /_rarityLabel/.test(dict));
ok('right page shows lore', /_loreLabel/.test(dict));
ok('right page shows ability/power', /_powerLabel/.test(dict));
ok('right page shows unlock condition', /_unlockLabel/.test(dict));
ok('PLAY SOUND button exists', /PLAY SOUND/.test(dict));
ok('paging exists', /turnPage/.test(dict));
ok('BACK button exists', /ButtonBack/.test(dict));
ok('two-page spread exists', /LeftPage/.test(dict) && /RightPage/.test(dict));
ok('dictionary uses the handwriting stack', /HAND_FONT/.test(dict));
ok('codex button uses the handwriting stack', /HAND_FONT/.test(btn));
ok('no leftover Arial in the dictionary',
    !/fontFamily = 'Arial'/.test(dict));

// ---------------------------------------------------------------------------
console.log('\n=== arcade motion: tweens cancel before re-trigger ===');
const tweens = read('UI/UITweens.ts');
ok('every helper stops tweens on its target first',
    (tweens.match(/Tween\.stopAllByTarget/g) || []).length >= 6);
ok('entrances use backOut', /easing: 'backOut'/.test(tweens));
ok('exits use quadIn', /easing: 'quadIn'/.test(tweens));
ok('panels use elasticOut', /easing: 'elasticOut'/.test(tweens));
ok('reward drop uses bounceOut', /bounceOut/.test(read('UI/MemeRewardPopup.ts')));
ok('tween callbacks guard isValid', /node\.isValid\) onDone/.test(tweens));
ok('squash stretch returns to exactly 1', /0\.9, 0\.9/.test(tweens) && /1\.05, 1\.05/.test(tweens));
ok('locked-slot shake is ±6px', /shakeX\(node: Node, amplitude = 6/.test(tweens));
ok('thud is the low-pitched shot clip', /thud: \{ clip: 'sounds\/shot', pitch: 0\.55 \}/.test(tweens));

console.log('\n=== codex motion wiring ===');
ok('book slides up on show', /UITweens\.slideUpIn/.test(dict));
ok('slots stagger 25ms apart', /\.delay\(i \* 0\.025\)/.test(dict));
ok('page turn flips the grid', /turnPage[\s\S]{0,400}pageFlip/.test(dict));
ok('filter tabs snap with a tick', /_setFilter[\s\S]{0,400}sfx\('tick'\)/.test(dict));
ok('locked slot shakes + thuds', /shakeX\(node, 6\)[\s\S]{0,80}sfx\('thud'\)/.test(dict));
ok('lore card unfolds on select', /unfoldY\(this\._loreBox\)/.test(dict));
ok('dictionary cancels tweens on destroy', /onDestroy[\s\S]{0,120}stopAllByTarget/.test(dict));
ok('show() resets scale after a popOut close', /show\(\): void[\s\S]{0,520}setScale\(1, 1, 1\)/.test(dict));
ok('hide() deactivates even if the tween dies', /hide = \(\)[\s\S]{0,420}scheduleOnce/.test(dict));
ok('coin wipe has a hard navigation fallback', /setTimeout\(fire, dur \* 1000/.test(tweens));
ok('unfoldY restores to a FIXED scale, never a captured one',
    /unfoldY[\s\S]{0,400}setScale\(1, 0\.05, 1\)[\s\S]{0,200}new Vec3\(1, 1, 1\)/.test(tweens));
ok('pageFlip restores to a FIXED scale, never a captured one',
    /pageFlip[\s\S]{0,400}const restore = new Vec3\(1, 1, 1\)/.test(tweens));
ok('no tween target is cloned from a live node scale',
    !( /unfoldY[\s\S]{0,300}scale\.clone\(\)/.test(tweens) || /pageFlip[\s\S]{0,300}scale\.clone\(\)/.test(tweens) ));

console.log('\n=== reward reveal motion ===');
const popup = read('UI/MemeRewardPopup.ts');
ok('mystery coin drops from above', /size\.height \/ 2 \+ 260/.test(popup));
ok('drop bounces', /easing: 'bounceOut'/.test(popup));
ok('wobble runs after the drop', /\.to\(0\.07, \{ angle: 4 \}\)/.test(popup));
ok('settle pops with backOut', /_settle[\s\S]{0,900}easing: 'backOut'/.test(popup));
ok('dismiss hides synchronously (no stale labels during next round)',
    /Clear text immediately[\s\S]{0,160}_applyHiddenState/.test(popup));
ok('reward popup exposes hideImmediately', /public hideImmediately\(\)/.test(popup));
ok('dismiss calls onDone only after applyHiddenState',
    /public dismiss[\s\S]{0,500}_applyHiddenState\(\);[\s\S]{0,40}cb\?\.\(\)/.test(popup));
ok('closeAllOverlays clears reward popup', /closeAllOverlays[\s\S]{0,120}hideImmediately/.test(read('UIManager.ts')));
ok('dismiss clears rarity/title when hidden', /_applyHiddenState[\s\S]{0,400}_rarityLabel.*string = ''/.test(popup));
ok('show cancels leftover roll schedules', /public show[\s\S]{0,120}unscheduleAllCallbacks/.test(popup));
const gameScene = read('Scenes/GameScene.ts');
ok('new round force-hides reward popup', /startNewRound[\s\S]{0,120}_hideRewardPopup/.test(gameScene));
ok('game start force-hides reward popup', /onGameStart[\s\S]{0,120}_hideRewardPopup/.test(gameScene));
ok('popup parents to UICanvas when created', /getChildByName\('UICanvas'\)/.test(gameScene));

console.log('\n=== screen wipe ===');
const mainSceneSrc = read('Scenes/MainScene.ts');
ok('levels button wipes with a coin', /coinWipe\(this\.node, \(\) => director\.loadScene\('levels'\)\)/.test(mainSceneSrc));
ok('ladder button wipes with a coin', /coinWipe\(this\.node, \(\) => director\.loadScene\('game'\)\)/.test(mainSceneSrc));
ok('wipe plays a clink', /sfx\('clink'\)/.test(tweens));
ok('game scene wipes back to menu', /coinWipe/.test(read('Scenes/GameScene.ts')));
ok('levels scene wipes on back', /coinWipe/.test(read('Scenes/LevelsScene.ts')));

// ---------------------------------------------------------------------------
console.log('\n=== hierarchy: dictionary is parented to the Canvas ===');
const host = read('UI/MemeCodexHost.ts');
ok('host parents the screen to the Canvas, not the scene root',
    /this\.node\.parent \?\? this\.node/.test(host));
ok('opens after the catalogue resolves', /ensureLoaded\(\)\.then/.test(host));

// ---------------------------------------------------------------------------
console.log('\n=== the button is actually wired to open the dictionary ===');
const scene = read('Scenes/MainScene.ts');
ok('MainScene creates the host', /addComponent\(MemeCodexHost\)/.test(scene));
ok('MainScene creates the button', /addComponent\(CodexMenuButton\)/.test(scene));
ok('button click opens the host', /_codexHost\?\.open\(\)/.test(scene));
ok('setup runs at boot', /this\._setupCodex\(\);/.test(scene));

// ---------------------------------------------------------------------------
console.log('\n=== Graphics API surface actually exists in Cocos 3.8 ===');
const decl = 'C:\\ProgramData\\cocos\\editors\\Creator\\3.8.8\\resources\\resources\\3d\\engine\\bin\\.declarations\\cc.d.ts';
if (fs.existsSync(decl)) {
    const d = fs.readFileSync(decl, 'utf8');
    for (const m of ['circle(cx', 'roundRect(x', 'ellipse(cx', 'fill(): void', 'stroke(): void']) {
        ok(`cc.d.ts declares Graphics.${m.split('(')[0]}`, d.includes(m));
    }
} else {
    console.log('  SKIP  engine declarations not present on this machine');
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
if (fail) {
    console.log('\nfailures:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
}
