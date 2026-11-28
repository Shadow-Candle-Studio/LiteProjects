/**
 * Parity test: does docs/art-core.js behave like coinduel_art_pipeline.py?
 *
 * The browser port is only trustworthy if it produces the same verdict on the
 * same pixels. This test runs both implementations over the real test assets
 * and compares the QA verdict, the metrics, and the cutout method.
 *
 *   node tools/art_pipeline/test_js_parity.js
 *
 * Requires Python with pillow+numpy (the same as the rest of the suite).
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
const CORE = path.join(ROOT, 'docs', 'art-core.js');
const PY = path.join(__dirname, 'coinduel_art_pipeline.py');
const ASSETS = path.join(__dirname, 'test_assets');

const core = require(CORE);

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

/**
 * Minimal PNG decoder (RGBA / RGB, 8-bit, non-interlaced).
 * Node ships zlib, so we do not need a dependency just to read our fixtures.
 */
function decodePng(buf) {
  let off = 8; // skip signature
  let w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];

  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }

  if (bitDepth !== 8) throw new Error(`bit depth ${bitDepth} unsupported`);
  if (interlace !== 0) throw new Error('interlaced PNG unsupported');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`colour type ${colorType} unsupported`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const out = new Uint8Array(w * h * stride);
  let pos = 0;

  for (let y = 0; y < h; y++) {
    const filter = raw[pos++];
    const row = raw.subarray(pos, pos + stride);
    pos += stride;
    const base = y * stride;
    const prev = base - stride;

    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[base + x - channels] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = y > 0 && x >= channels ? out[prev + x - channels] : 0;
      let v = row[x];
      switch (filter) {
        case 0: break;
        case 1: v = v + a; break;
        case 2: v = v + b; break;
        case 3: v = v + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`filter ${filter}`);
      }
      out[base + x] = v & 0xff;
    }
  }

  // normalise to RGBA float32
  const d = new Float32Array(w * h * 4);
  for (let i = 0, s = 0, t = 0; i < w * h; i++, s += channels, t += 4) {
    d[t] = out[s];
    d[t + 1] = out[s + 1];
    d[t + 2] = out[s + 2];
    d[t + 3] = channels === 4 ? out[s + 3] : 255;
  }
  return { w, h, d };
}

function runPython(file, preset) {
  const p = core.PRESETS[preset];
  const tmpOut = path.join(
    process.env.TEMP || '/tmp',
    `parity_${path.basename(file, '.png')}_${preset}.png`
  );
  const argv = [
    PY,
    '--in', file,
    '--out', tmpOut,
    '--asset-id', path.basename(file, '.png'),
    '--layer-type', preset,
    '--theme', 'classic',
    '--need-cutout', String(p.need_cutout).toLowerCase(),
    '--punch-holes', String(p.punch_holes).toLowerCase(),
    '--allow-edge-bleed', String(p.allow_edge_bleed).toLowerCase(),
    '--width', String(p.width),
    '--height', String(p.height),
    '--fill-min', String(p.fill_min),
    '--fill-max', String(p.fill_max),
    '--shadow-opacity', String(p.shadow_opacity),
  ];
  // Exit codes are the contract: 0 = pass, 3 = QA reject, 2 = bad input.
  // execFileSync throws on any non-zero code, so a legitimate "Retry" would
  // look like a crash. Capture stdout regardless of exit status.
  let out;
  try {
    out = execFileSync('python', argv, { encoding: 'utf8' });
  } catch (err) {
    if (err.status === 3 || err.status === 2) {
      out = err.stdout; // expected: QA rejection / invalid input
    } else {
      throw err;
    }
  }
  try { fs.unlinkSync(tmpOut); } catch { /* ignore */ }
  return JSON.parse(out.trim().split('\n').pop());
}

console.log('JS <-> Python parity');
console.log(`core: ${CORE}\n`);

const CASES = [
  ['coin_gold_01.png', 'coin_token'],
  ['coin_bakery_01.png', 'coin_token'],
];

for (const [file, preset] of CASES) {
  const full = path.join(ASSETS, file);
  if (!fs.existsSync(full)) {
    check(`${file} present`, false, 'missing fixture');
    continue;
  }

  console.log(`${file}  (${preset})`);
  const img = decodePng(fs.readFileSync(full));
  const js = core.runPipeline(img, preset, {});
  const py = runPython(full, preset);

  // 1. verdict must agree exactly
  check('  status matches', js.status === py.status, `js=${js.status} py=${py.status}`);

  if (js.status === 'Retry') {
    check('  error_reason matches', js.error_reason === py.error_reason,
      `js="${js.error_reason}" py="${py.error_reason}"`);
  }

  // 2. metrics must agree within float tolerance
  const jm = js.metrics, pm = py.metrics;
  const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

  check('  aspect matches', near(jm.aspect, pm.aspect, 0.002),
    `js=${jm.aspect} py=${pm.aspect}`);
  check('  fill_ratio matches', near(jm.fill_ratio, pm.fill_ratio, 0.01),
    `js=${jm.fill_ratio} py=${pm.fill_ratio}`);
  check('  center_dev matches', near(jm.center_dev, pm.center_dev, 0.01),
    `js=${jm.center_dev} py=${pm.center_dev}`);
  check('  solidity matches', near(jm.solidity, pm.solidity, 0.02),
    `js=${jm.solidity} py=${pm.solidity}`);
  check('  clipped_edges matches',
    JSON.stringify(jm.clipped_edges) === JSON.stringify(pm.clipped_edges),
    `js=${JSON.stringify(jm.clipped_edges)} py=${JSON.stringify(pm.clipped_edges)}`);

  // 3. cutout decisions must agree
  if (py.cutout && js.cutout && py.status !== 'Invalid') {
    check('  cutout method matches', js.cutout.method === py.cutout.method,
      `js=${js.cutout.method} py=${py.cutout.method}`);
    check('  border_purity close',
      near(js.cutout.border_purity, py.cutout.border_purity, 0.05),
      `js=${js.cutout.border_purity} py=${py.cutout.border_purity}`);
  }

  // 4. finish params
  if (py.status === 'Done' && js.status === 'Done') {
    check('  shadow offset matches',
      JSON.stringify(js.finish.shadow_offset) === JSON.stringify(py.finish.shadow_offset),
      `js=${JSON.stringify(js.finish.shadow_offset)} py=${JSON.stringify(py.finish.shadow_offset)}`);
    check('  fill_pct string matches', js.metrics.fill_pct === py.metrics.fill_pct,
      `js=${js.metrics.fill_pct} py=${py.metrics.fill_pct}`);
  }
  console.log('');
}

// 5. the preset table must match the sheet's Style_Rules
console.log('presets');
check('  four layer types', Object.keys(core.PRESETS).length === 4);
check('  coin_token window 0.73-0.83',
  core.PRESETS.coin_token.fill_min === 0.73 && core.PRESETS.coin_token.fill_max === 0.83);
check('  board_surface is full-bleed, no shadow',
  core.PRESETS.board_surface.need_cutout === false &&
  core.PRESETS.board_surface.shadow_opacity === 0);
check('  board_frame punches holes',
  core.PRESETS.board_frame.punch_holes === true);

console.log('\n' + '='.repeat(58));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
