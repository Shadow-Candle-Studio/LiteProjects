/**
 * Harness that runs the n8n Code nodes from coinduel-art-pipeline.json against
 * mock Google Sheets data. n8n Code nodes are plain JS with a `$()` / `$input`
 * helper, so we can shim those and assert the real logic.
 *
 *   node tools/n8n/test-workflow-logic.js
 */

const fs = require('fs');
const path = require('path');

const WF = path.join(__dirname, 'coinduel-art-pipeline.json');
const wf = JSON.parse(fs.readFileSync(WF, 'utf8'));

const nodeById = (id) => {
  const n = wf.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`node ${id} not found`);
  return n;
};

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  <- ${detail}` : ''}`);
  }
}

/** Build a scoped $() + $input shim and run a Code node. */
function runCodeNode(id, ctx) {
  const code = nodeById(id).parameters.jsCode;
  const inputItems = (ctx.input || []).map((json) => ({ json }));
  const $input = {
    all: () => inputItems,
    first: () => inputItems[0],
    last: () => inputItems[inputItems.length - 1],
  };
  const $ = (name) => {
    const items = (ctx.nodes[name] || []).map((json) => ({ json }));
    return {
      all: () => items,
      first: () => items[0],
      last: () => items[items.length - 1],
    };
  };
  const $vars = {};
  // n8n exposes $json as the current item's json; replicate that.
  const $json = inputItems.length ? inputItems[0].json : {};
  const fn = new Function('$', '$input', '$vars', '$json', 'console', code);
  return fn($, $input, $vars, $json, console);
}

// --------------------------------------------------------------------- fixtures
const TASKS = [
  {
    row_number: 2, asset_id: 'coin_gold_01', layer_type: 'coin_token', theme: 'classic',
    description: 'Golden coin with embossed crown, chunky toy feel',
    specs: '1024x1024 px, 1:1, Transparent PNG, ~78.5% fill',
    ref_image: 'REF_COIN_BASE.png', final_prompt: 'prefix ... suffix',
    status: 'Pending', error_reason: '', output_url: '',
  },
  {
    row_number: 3, asset_id: 'board_bakery_01', layer_type: 'board_surface', theme: 'bakery',
    description: 'Warm wood table', specs: '1920x1080 px, 16:9, Opaque JPG/PNG, 100% fill',
    ref_image: 'REF_BOARD_BG.png', final_prompt: 'p',
    status: 'Pending', error_reason: '', output_url: '',
  },
  {
    row_number: 4, asset_id: 'frame_cyber_01', layer_type: 'board_frame', theme: 'cyber',
    description: 'Neon frame', specs: '1920x1080 px, 16:9, Transparent PNG (window cut out), 100% fill',
    ref_image: 'REF_FRAME.png', final_prompt: 'p',
    status: 'Pending', error_reason: '', output_url: '',
  },
  {
    row_number: 5, asset_id: 'ui_pill_01', layer_type: 'ui_element', theme: 'classic',
    description: 'Rounded pill button', specs: '512x256 px, 2:1, Transparent PNG, ~70% fill',
    ref_image: 'REF_UI_PILL.png', final_prompt: 'p',
    status: 'Pending', error_reason: '', output_url: '',
  },
];

// A separate, completed copy used only to test the idempotency guard.
const TASKS_WITH_DONE = TASKS.map((t) => (t.asset_id === 'ui_pill_01' ? { ...t, status: 'Done' } : t));

const RULES = [
  {
    layer_type: 'coin_token', specs: '1024x1024 px, 1:1, Transparent PNG, ~78.5% fill',
    ref_image_id: 'REF_COIN_BASE.png', style_prefix: 'p', style_suffix: 's',
    need_cutout: 'TRUE', target_fill_min: 0.73, target_fill_max: 0.83,
  },
  {
    layer_type: 'board_surface', specs: '1920x1080 px, 16:9, Opaque, 100% fill',
    ref_image_id: 'REF_BOARD_BG.png', need_cutout: 'FALSE',
    target_fill_min: 0.98, target_fill_max: 1.0,
  },
  {
    layer_type: 'board_frame', specs: '1920x1080 px, 16:9, Transparent PNG, 100% fill',
    ref_image_id: 'REF_FRAME.png', need_cutout: 'TRUE',
    target_fill_min: 0.0, target_fill_max: 1.0,
  },
  {
    layer_type: 'ui_element', specs: '512x256 px, 2:1, Transparent PNG, ~70% fill',
    ref_image_id: 'REF_UI_PILL.png', need_cutout: 'TRUE',
    target_fill_min: 0.60, target_fill_max: 0.80,
  },
];

const CFG = {
  sheetId: 'sheet123', approvedRootFolderId: 'root1', rejectedFolderId: 'rej1',
  pipelineUrl: 'http://127.0.0.1:8787/run', pipelineToken: 'tok',
  reprocessDone: false, createThemeFolder: true,
};

// ------------------------------------------------------------------- 1 filename
console.log('[1] Parse Filename');
const cases = [
  ['coin_gold_01.png', true, 'coin_gold_01'],
  ['coin gold 01.png', false, null],
  // .jpg/.jpeg are accepted and re-encoded to PNG by the pipeline
  ['coin_gold_01.jpg', true, 'coin_gold_01'],
  // a path separator is rejected, NOT silently stripped: stripping would turn
  // "../../evil.png" into a clean "evil.png" and hide a malformed input
  ['../evil.png', false, null],
  ['sub/dir/coin_gold_01.png', false, null],
  ['board_bakery_01.webp', true, 'board_bakery_01'],
  // Chrome/Drive duplicate-download suffix is a papercut, not a rejection
  ['coin_gold_01 (1).png', true, 'coin_gold_01'],
  ['coin_gold_01(2).png', true, 'coin_gold_01'],
];
for (const [name, shouldBeValid, expectedId] of cases) {
  const out = runCodeNode('parse-name', { input: [{ name, id: 'f1' }] })[0].json;
  check(`${JSON.stringify(name)} -> valid=${shouldBeValid}`, out.valid === shouldBeValid,
    `got valid=${out.valid} problems=${JSON.stringify(out.problems)}`);
  if (shouldBeValid) check(`  asset_id is ${expectedId}`, out.asset_id === expectedId, out.asset_id);
}

// ----------------------------------------------------------------- 2 resolution
console.log('\n[2] Resolve Task + Build Params');
function resolve(assetId, overrides = {}) {
  return runCodeNode('resolve', {
    nodes: {
      Config: [{ ...CFG, ...overrides.cfg }],
      'Sheets: Asset_Tasks': overrides.tasks || TASKS,
      'Sheets: Style_Rules': overrides.rules || RULES,
      'Parse Filename': [{ asset_id: assetId, originalName: `${assetId}.png` }],
    },
    input: [],
  })[0].json;
}

let r = resolve('coin_gold_01');
check('known asset resolves', r.ok === true, JSON.stringify(r));
check('coin needs cutout', r.need_cutout === true, String(r.need_cutout));
check('coin does not punch holes', r.punch_holes === false, String(r.punch_holes));
check('coin does not bleed', r.allow_edge_bleed === false, String(r.allow_edge_bleed));
check('coin dims 1024x1024', r.width === 1024 && r.height === 1024, `${r.width}x${r.height}`);
check('coin fill 0.73-0.83', r.fill_min === 0.73 && r.fill_max === 0.83, `${r.fill_min}-${r.fill_max}`);
check('coin gets 0.22 shadow', r.shadow_opacity === 0.22, String(r.shadow_opacity));

r = resolve('board_bakery_01');
check('board_surface needs no cutout', r.need_cutout === false, String(r.need_cutout));
check('board_surface allows edge bleed', r.allow_edge_bleed === true, String(r.allow_edge_bleed));
check('board_surface gets NO shadow', r.shadow_opacity === 0, String(r.shadow_opacity));
check('board dims 1920x1080', r.width === 1920 && r.height === 1080, `${r.width}x${r.height}`);

r = resolve('frame_cyber_01');
check('board_frame punches holes', r.punch_holes === true, String(r.punch_holes));
check('board_frame allows edge bleed', r.allow_edge_bleed === true, String(r.allow_edge_bleed));
check('board_frame gets NO shadow', r.shadow_opacity === 0, String(r.shadow_opacity));

r = resolve('ui_pill_01');
check('ui_element is 512x256', r.width === 512 && r.height === 256, `${r.width}x${r.height}`);
check('ui_element fill 0.60-0.80', r.fill_min === 0.6 && r.fill_max === 0.8, `${r.fill_min}-${r.fill_max}`);
check('ui_element needs cutout', r.need_cutout === true, String(r.need_cutout));

// --------------------------------------------------------------- 3 guard rails
console.log('\n[3] Guard rails');
r = resolve('does_not_exist');
check('unknown asset_id -> not found', r.ok === false && r.found === false, JSON.stringify(r));
check('reason mentions Asset_Tasks', /Asset_Tasks/.test(r.reason), r.reason);

r = resolve('ui_pill_01', { tasks: TASKS_WITH_DONE });
check('already Done is skipped', r.ok === false && r.alreadyDone === true, JSON.stringify(r));
r = resolve('ui_pill_01', { tasks: TASKS_WITH_DONE, cfg: { reprocessDone: true } });
check('reprocessDone forces a re-run', r.ok === true, JSON.stringify(r));

const noRules = RULES.filter((x) => x.layer_type !== 'coin_token');
r = resolve('coin_gold_01', { rules: noRules });
check('missing Style_Rules row -> not found', r.ok === false, JSON.stringify(r));
check('reason mentions Style_Rules', /Style_Rules/.test(r.reason), r.reason);

// case/whitespace insensitivity
const messy = [{ ...TASKS[0], asset_id: '  COIN_GOLD_01  ', layer_type: ' COIN_TOKEN ' }];
r = resolve('coin_gold_01', { tasks: messy });
check('asset_id matching is case/space insensitive', r.ok === true, JSON.stringify(r));

// specs parsing fallback when the fill columns are absent
const noFillCols = [{ ...RULES[0], target_fill_min: '', target_fill_max: '' }];
r = resolve('coin_gold_01', { rules: noFillCols });
check('fill falls back to parsing specs', r.ok === true && r.fill_min === 0.735,
  `${r.fill_min}-${r.fill_max}`);

// 2:1 pill parses from specs too
const uiNoCols = [{ ...RULES[3], target_fill_min: '', target_fill_max: '' }];
r = resolve('ui_pill_01', { rules: uiNoCols });
check('2:1 pill specs fallback works', r.ok === true, JSON.stringify(r));
check('  pill dims 512x256', r.width === 512 && r.height === 256, `${r.width}x${r.height}`);
check('  pill fill from "~70% fill" (mid +/-5)', r.fill_min === 0.65 && r.fill_max === 0.75,
  `${r.fill_min}-${r.fill_max}`);
check('  coin "~78.5% fill" -> 0.735-0.835', (() => {
  const rr = resolve('coin_gold_01', { rules: [{ ...RULES[0], target_fill_min: '', target_fill_max: '' }] });
  return rr.fill_min === 0.735 && rr.fill_max === 0.835;
})());

// ------------------------------------------------------------- 4 terminal nodes
console.log('\n[4] Terminal log nodes do not throw');
let threw = false;
try {
  runCodeNode('log-unknown', { input: [{ ok: false, asset_id: 'x', driveName: 'x.png',
    reason: 'not found', alreadyDone: false }] });
  runCodeNode('log-bad-name', { input: [{ originalName: 'bad name.png', problems: ['nope'] }] });
} catch (e) {
  threw = true;
  console.log('    threw:', e.message);
}
check('log nodes return instead of throwing', threw === false);

console.log('\n' + '='.repeat(58));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
