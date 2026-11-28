/**
 * Headless browser test for docs/art-checker.html.
 *
 * Verifies the page end-to-end the way a user would use it: load a real PNG
 * into the file input, press the button, read the verdict off the DOM. This
 * catches the class of bug that a unit test misses - a typo in an id, a
 * listener that never fires, an object URL that is never assigned.
 *
 *   node tools/art_pipeline/test_web_ui.js
 *
 * Starts its own static server (docs/) and its own headless Chrome, so it is
 * self-contained. Fixtures are copied into docs/ for the run and deleted in a
 * finally block - the published site never contains test images.
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DOCS = path.join(ROOT, 'docs');
const ASSETS = path.join(__dirname, 'test_assets');
const WEB_PORT = 8923;
const CDP_PORT = 9333;
const PAGE = `http://127.0.0.1:${WEB_PORT}/art-checker.html`;

const FIXTURES = [
  ['coin_gold_01.png', 'test-coin.png'],
  ['coin_bakery_01.png', 'test-small.png'],
];

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  <- ${detail}` : ''}`); }
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { reject(new Error(body.slice(0, 200))); }
      });
    }).on('error', reject);
  });
}

function findChrome() {
  const cands = [
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return cands.find((p) => p && fs.existsSync(p)) || null;
}

function waitFor(url, tries = 40, delay = 250) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const tick = () => {
      http.get(url, (res) => { res.resume(); resolve(true); })
        .on('error', () => {
          if (++n >= tries) reject(new Error(`timeout waiting for ${url}`));
          else setTimeout(tick, delay);
        });
    };
    tick();
  });
}

async function main() {
  console.log('Web UI test');
  console.log(`page: ${PAGE}\n`);

  const chrome = findChrome();
  if (!chrome) {
    console.log('  SKIP  no Chrome/Edge found\n');
    return 0;
  }

  // --- fixtures: copy in, delete afterwards -------------------------------
  const copied = [];
  for (const [src, dst] of FIXTURES) {
    const from = path.join(ASSETS, src);
    if (!fs.existsSync(from)) continue;
    const to = path.join(DOCS, dst);
    fs.copyFileSync(from, to);
    copied.push(to);
  }

  const server = spawn(
    'python', ['-m', 'http.server', String(WEB_PORT), '--directory', DOCS],
    { cwd: ROOT, stdio: 'ignore' }
  );
  const profile = path.join(process.env.TEMP || '/tmp', `cdp_art_${Date.now()}`);
  const browser = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions',
    'about:blank',
  ], { stdio: 'ignore' });

  const cleanup = () => {
    try { browser.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    for (const f of copied) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  try {
    await waitFor(`http://127.0.0.1:${WEB_PORT}/art-checker.html`);
    await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);

    const targets = await getJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!page) { console.log('  SKIP  no page target\n'); return 0; }

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 0;
    const pending = new Map();
    const consoleErrors = [];

    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params.exceptionDetails?.exception?.description || 'exception');
      }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });

    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    const send = (method, params = {}) => {
      const id = ++msgId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true,
      });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || 'eval threw');
      }
      return r.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: PAGE });
    await new Promise((r) => setTimeout(r, 1500));

    // 1. page + core loaded
    const boot = JSON.parse(await evaluate(`JSON.stringify({
      title: document.title,
      core: typeof window.artCore,
      presets: window.artCore ? Object.keys(window.artCore.PRESETS).length : 0
    })`));
    check('page title set', /CoinDuel/.test(boot.title), boot.title);
    check('art-core.js loaded', boot.core === 'object', boot.core);
    check('four presets available', boot.presets === 4, String(boot.presets));

    // 2. happy path through the real DOM
    const h = JSON.parse(await evaluate(`
      (async () => {
        const r = await fetch('/test-coin.png');
        const blob = await r.blob();
        const file = new File([blob], 'coin_gold_01.png', {type:'image/png'});
        const dt = new DataTransfer(); dt.items.add(file);
        const inp = document.getElementById('fileInput');
        inp.files = dt.files;
        inp.dispatchEvent(new Event('change', {bubbles:true}));
        await new Promise(res => setTimeout(res, 1000));
        document.getElementById('run').click();
        await new Promise(res => setTimeout(res, 6000));
        const out = document.getElementById('imgOut');
        return JSON.stringify({
          verdict: document.getElementById('verdict').innerText.trim(),
          stats: document.getElementById('stats').innerText,
          assetId: document.getElementById('assetId').value,
          preset: document.getElementById('preset').value,
          hasOutput: !!(out && out.src.startsWith('data:image/png')),
          dl: document.getElementById('dl').style.display,
          err: document.getElementById('err').style.display
        });
      })()
    `));
    check('auto-fills asset_id from filename', h.assetId === 'coin_gold_01', h.assetId);
    check('guesses coin_token preset', h.preset === 'coin_token', h.preset);
    check('verdict is 通過質檢', h.verdict === '通過質檢', h.verdict);
    check('fill reads 77.7%', /77\.7%/.test(h.stats), String(h.stats).replace(/\n/g, ' '));
    check('output PNG produced', h.hasOutput === true);
    check('download button shown', h.dl === 'block', h.dl);
    check('no error banner', h.err === 'none', h.err);

    // 3. reject path through the real DOM
    const bd = JSON.parse(await evaluate(`
      (async () => {
        const r = await fetch('/test-small.png');
        const blob = await r.blob();
        const file = new File([blob], 'coin_bakery_01.png', {type:'image/png'});
        const dt = new DataTransfer(); dt.items.add(file);
        const inp = document.getElementById('fileInput');
        inp.files = dt.files;
        inp.dispatchEvent(new Event('change', {bubbles:true}));
        await new Promise(res => setTimeout(res, 1000));
        document.getElementById('run').click();
        await new Promise(res => setTimeout(res, 5000));
        return JSON.stringify({
          verdict: document.getElementById('verdict').innerText.trim(),
          reason: document.getElementById('reasonBox').innerText,
          dl: document.getElementById('dl').style.display
        });
      })()
    `));
    check('verdict is 未通過', bd.verdict === '未通過', bd.verdict);
    check('reason states the real fill failure',
      /Fill ratio 4\.5% is below 73% minimum/.test(bd.reason),
      String(bd.reason).replace(/\n/g, ' / '));
    check('reason is NOT a wiring failure',
      !/image_base64|undefined/i.test(bd.reason));
    check('gives a Chinese fix hint', /提示詞/.test(bd.reason));
    check('download hidden on failure', bd.dl === 'none', bd.dl);

    // 4. full report exposed, without the pixel buffer
    const rp = JSON.parse(await evaluate(`JSON.stringify({
      visible: !document.getElementById('jsonWrap').hidden,
      hasStatus: /"status"/.test(document.getElementById('jsonOut').textContent),
      leaksPixels: /"image":/.test(document.getElementById('jsonOut').textContent)
    })`));
    check('report panel visible', rp.visible === true);
    check('report contains status', rp.hasStatus === true);
    check('raw pixel buffer not embedded', rp.leaksPixels === false);

    // 5. clean console
    check('no uncaught page exceptions', consoleErrors.length === 0,
      consoleErrors.slice(0, 2).join(' | '));

    ws.close();
  } finally {
    cleanup();
  }

  console.log('\n' + '='.repeat(58));
  console.log(`${pass} passed, ${fail} failed`);
  return fail === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => { console.error('\nHARNESS ERROR:', e); process.exit(1); });

