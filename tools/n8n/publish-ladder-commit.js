// n8n Code node: "Commit Ladder + Manifest"  (mode: Run Once for All Items)
//
// Input: the ok=true item from "Validate Ladder" (publish-ladder-code-node.js).
// Effect (GitHub Contents API, same PAT setup as coinduel-add-meme):
//   1. cdn/ladder.json            <- validated content (skipped when unchanged)
//   2. cdn/manifest.json          <- upsert { filename: "ladder.json", kind: "json", hash: <new> }, version + 1
//   3. best-effort jsDelivr purge of both files so players see it on next launch
//      instead of after jsDelivr's branch cache expires.

const v = $input.first().json || {};
if (!v.ok) return [{ json: v }];

let token = String(v.githubToken || '').trim();
if (!token) {
  try { token = String(($vars && $vars.GITHUB_PAT) || '').trim(); } catch (e) {}
}
if (!token) {
  return [{ json: { ok: false, statusCode: 500, source: v.source, error: 'No GitHub token. Repo Config -> githubToken (or $vars.GITHUB_PAT) with Contents Read/Write.' } }];
}

const owner = String(v.owner || 'Shadow-Candle-Studio');
const repo = String(v.repo || 'LiteProjects');
const branch = String(v.branch || 'main');
const ladderPath = 'cdn/ladder.json';
const manifestPath = 'cdn/manifest.json';

async function gh(method, path, body) {
  const opts = {
    method,
    url: 'https://api.github.com/repos/' + owner + '/' + repo + path,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'CoinDuel-n8n-ladder-pipeline',
    },
    json: true,
  };
  if (body != null) opts.body = body;
  try {
    return await this.helpers.httpRequest(opts);
  } catch (e) {
    const status = e.statusCode || e.httpCode || (e.response && e.response.statusCode);
    if (method === 'GET' && (status === 404 || String(e.message || '').indexOf('404') >= 0)) return null;
    throw new Error((e.message || String(e)) + ' [' + method + ' ' + path + ']');
  }
}
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const decode = (file) => Buffer.from(String(file.content || '').replace(/\n/g, ''), 'base64').toString('utf8');

try {
  // 1. ladder.json — compare parsed JSON (ignoring revision) so scheduled sheet runs don't spam commits.
  const existing = await gh.call(this, 'GET', '/contents/' + enc(ladderPath) + '?ref=' + encodeURIComponent(branch));
  let unchanged = false;
  if (existing && existing.content) {
    try {
      const a = JSON.parse(decode(existing)); delete a.revision;
      const b = Object.assign({}, v.content); delete b.revision;
      unchanged = JSON.stringify(a) === JSON.stringify(b);
    } catch (e) { unchanged = false; }
  }
  if (unchanged) {
    return [{ json: { ok: true, statusCode: 200, skipped: true, source: v.source, message: 'ladder.json unchanged; nothing published', warnings: v.warnings } }];
  }

  const put = { message: 'n8n: publish ladder content (' + v.tiers + ' tiers, ' + v.source + ')', content: v.contentBase64, branch };
  if (existing && existing.sha) put.sha = existing.sha;
  const ladderRes = await gh.call(this, 'PUT', '/contents/' + enc(ladderPath), put);

  // 2. manifest: new hash for ladder.json so AssetSyncManager re-downloads it.
  const hash = 'n8n-ladder-' + Date.now().toString(36);
  const manFile = await gh.call(this, 'GET', '/contents/' + enc(manifestPath) + '?ref=' + encodeURIComponent(branch));
  if (!manFile || !manFile.content) throw new Error('cdn/manifest.json not found on ' + owner + '/' + repo + '@' + branch);
  const manifest = JSON.parse(decode(manFile));
  if (!Array.isArray(manifest.items)) manifest.items = [];
  const row = { filename: 'ladder.json', hash, kind: 'json' };
  const i = manifest.items.findIndex((it) => it && it.filename === 'ladder.json');
  if (i >= 0) manifest.items[i] = Object.assign({}, manifest.items[i], row);
  else manifest.items.push(row);
  manifest.version = Number(manifest.version || 0) + 1;
  await gh.call(this, 'PUT', '/contents/' + enc(manifestPath), {
    message: 'n8n: bump CDN manifest for ladder.json (' + hash + ')',
    content: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8').toString('base64'),
    branch,
    sha: manFile.sha,
  });

  // 3. jsDelivr purge (free, unauthenticated, best-effort).
  const purged = [];
  for (const p of [manifestPath, ladderPath]) {
    try {
      await this.helpers.httpRequest({ method: 'GET', url: 'https://purge.jsdelivr.net/gh/' + owner + '/' + repo + '@' + branch + '/' + p, json: true });
      purged.push(p);
    } catch (e) { /* purge is an optimisation only */ }
  }

  return [{
    json: {
      ok: true,
      statusCode: 200,
      source: v.source,
      tiers: v.tiers,
      hash,
      manifestVersion: manifest.version,
      commit: ladderRes && ladderRes.commit ? String(ladderRes.commit.sha || '').slice(0, 7) : '',
      purged,
      warnings: v.warnings,
      cdnUrl: 'https://cdn.jsdelivr.net/gh/' + owner + '/' + repo + '@' + branch + '/' + ladderPath,
    },
  }];
} catch (e) {
  return [{ json: { ok: false, statusCode: 502, source: v.source, error: e.message || String(e) } }];
}
