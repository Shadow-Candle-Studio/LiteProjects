/**
 * Record a real walkthrough of the Art Checker page into an MP4.
 *
 * This does NOT fake anything: it drives the published page in headless Chrome
 * through the same steps a user takes (load image -> pick type -> press check),
 * captures a real screenshot for every frame over CDP, and encodes them with
 * ffmpeg. Every frame is a genuine render of the running app.
 *
 *   node tools/art_pipeline/make_demo_video.js
 *
 * Output: docs/demo/art-checker-demo.mp4 (+ poster.png)
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DOCS = path.join(ROOT, 'docs');
const OUT_DIR = path.join(DOCS, 'demo');
const FRAMES = path.join(OUT_DIR, 'frames');
const WEB_PORT = 8931;
const CDP_PORT = 9444;
const FPS = 10;

const FFMPEG = (() => {
  try {
    const { execFileSync } = require('child_process');
    return execFileSync('python', ['-c',
      'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'
    ], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
})();

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

function waitFor(url, tries = 60, delay = 250) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const tick = () => {
      http.get(url, (r) => { r.resume(); resolve(); }).on('error', () => {
        if (++n >= tries) reject(new Error(`timeout ${url}`));
        else setTimeout(tick, delay);
      });
    };
    tick();
  });
}

function findChrome() {
  const c = [
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ];
  return c.find((p) => p && fs.existsSync(p)) || null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!FFMPEG) {
    console.error('ffmpeg not available. Run: python -m pip install imageio-ffmpeg');
    return 1;
  }
  const chrome = findChrome();
  if (!chrome) { console.error('No Chrome/Edge found.'); return 1; }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });

  // Stage the two fixtures the demo uses, then delete them afterwards.
  const fixtures = [
    ['coin_gold_01.png', '_demo_ok.png'],
    ['coin_bakery_01.png', '_demo_bad.png'],
  ];
  const staged = [];
  for (const [src, dst] of fixtures) {
    const from = path.join(__dirname, 'test_assets', src);
    if (fs.existsSync(from)) {
      fs.copyFileSync(from, path.join(DOCS, dst));
      staged.push(path.join(DOCS, dst));
    }
  }

  const server = spawn('python', ['-m', 'http.server', String(WEB_PORT), '--directory', DOCS],
    { cwd: ROOT, stdio: 'ignore' });
  const profile = path.join(process.env.TEMP || '/tmp', `cdp_video_${Date.now()}`);
  const browser = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1280,1600',
    'about:blank',
  ], { stdio: 'ignore' });

  let frameNo = 0;
  const capturedAt = [];

  try {
    await waitFor(`http://127.0.0.1:${WEB_PORT}/art-checker.html`);
    await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);

    const targets = await getJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    const ws = new WebSocket(page.webSocketDebuggerUrl);

    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    const send = (method, params = {}) => {
      const mid = ++id;
      return new Promise((resolve, reject) => {
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    };
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
      return r.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 1600, deviceScaleFactor: 1, mobile: false,
    });

    /** Grab one real screenshot and append it to the frame sequence. */
    async function frame(holdMs = 100) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(FRAMES, `f${String(frameNo).padStart(5, '0')}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      capturedAt.push(holdMs);
      frameNo++;
      return file;
    }

    /** Hold the current visual state for a while, recording frames as we go. */
    async function hold(ms) {
      const step = Math.round(1000 / FPS);
      let waited = 0;
      while (waited < ms) {
        await frame(step);
        await sleep(step);
        waited += step;
      }
    }

    await send('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/art-checker.html` });
    await sleep(1800);
    await hold(1400); // opening screen

    // --- step 1: load a good asset -------------------------------------
    await evaluate(`
      (async () => {
        const r = await fetch('/_demo_ok.png');
        const b = await r.blob();
        const dt = new DataTransfer();
        dt.items.add(new File([b], 'coin_gold_01.png', {type:'image/png'}));
        const i = document.getElementById('fileInput');
        i.files = dt.files;
        i.dispatchEvent(new Event('change', {bubbles:true}));
        await new Promise(s => setTimeout(s, 400));
        return 'ok';
      })()
    `);
    await hold(1400); // file selected, id auto-filled

    // --- step 2: run the check ----------------------------------------
    await evaluate(`document.getElementById('run').click(); 'clicked'`);
    await sleep(300);
    await hold(1200); // processing
    await sleep(2500); // let it finish
    await hold(2200); // result visible

    // --- step 3: show the report --------------------------------------
    await evaluate(`
      (() => {
        const d = document.getElementById('jsonWrap');
        d.open = true;
        d.scrollIntoView({block:'end'});
        return 'open';
      })()
    `);
    await hold(1600);

    // --- step 4: now a failing asset ----------------------------------
    await evaluate(`window.scrollTo(0,0); 'top'`);
    await evaluate(`
      (async () => {
        const r = await fetch('/_demo_bad.png');
        const b = await r.blob();
        const dt = new DataTransfer();
        dt.items.add(new File([b], 'coin_bakery_01.png', {type:'image/png'}));
        const i = document.getElementById('fileInput');
        i.files = dt.files;
        i.dispatchEvent(new Event('change', {bubbles:true}));
        await new Promise(s => setTimeout(s, 400));
        document.getElementById('run').click();
        return 'ok';
      })()
    `);
    await sleep(2500);
    await hold(2400); // reject verdict + fix hint

    ws.close();
  } finally {
    try { browser.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    for (const f of staged) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(`captured ${frameNo} frames`);

  // --- encode -----------------------------------------------------------
  const mp4 = path.join(OUT_DIR, 'art-checker-demo.mp4');
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-framerate', String(FPS),
    '-i', path.join(FRAMES, 'f%05d.png'),
    '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-movflags', '+faststart',
    mp4,
  ];
  execFileSync(FFMPEG, args, { stdio: 'inherit' });

  // poster = first frame
  const poster = path.join(OUT_DIR, 'poster.png');
  fs.copyFileSync(path.join(FRAMES, 'f00000.png'), poster);

  fs.rmSync(FRAMES, { recursive: true, force: true });

  const mb = (fs.statSync(mp4).size / (1024 * 1024)).toFixed(2);
  const secs = (frameNo / FPS).toFixed(1);
  console.log(`\nvideo : ${mp4}  (${mb} MB, ~${secs}s)`);
  console.log(`poster: ${poster}`);
  return 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => { console.error('FAILED:', e); process.exit(1); });
