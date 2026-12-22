// One-off patcher (kept for reference/re-runs; idempotent):
//   node tools/n8n/patch-workflows-2026-12.mjs
//
// 1. coinduel-add-meme.json + parse-commit-cdn.js: default repo/branch now match the
//    repo the game actually reads (CdnConfig.ts): Shadow-Candle-Studio/LiteProjects@main.
//    Previously Meyyds34555343/LiteProjects@behavior-scratch, so editor memes never reached players.
// 2. coinduel-save-level.json: after committing cdn/levels/{id}.json, also bump that
//    file's hash in cdn/manifest.json (+ version), so hash-diff clients re-download it.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(readFileSync(path.join(here, f), 'utf8'));
const save = (f, o) => writeFileSync(path.join(here, f), JSON.stringify(o, null, 2) + '\n', 'utf8');

const OWNER = 'Shadow-Candle-Studio';
const BRANCH = 'main';

// ── 1. add-meme defaults ──
{
    const wf = load('coinduel-add-meme.json');
    for (const n of wf.nodes) {
        if (n.name === 'Repo Config') {
            for (const a of n.parameters.assignments.assignments) {
                if (a.name === 'owner') a.value = OWNER;
                if (a.name === 'branch') a.value = BRANCH;
            }
        }
        if (n.type === 'n8n-nodes-base.code' && typeof n.parameters.jsCode === 'string') {
            n.parameters.jsCode = n.parameters.jsCode
                .replace("cfg.owner || 'Meyyds34555343'", `cfg.owner || '${OWNER}'`)
                .replace("cfg.branch || 'behavior-scratch'", `cfg.branch || '${BRANCH}'`);
        }
    }
    save('coinduel-add-meme.json', wf);

    const jsPath = path.join(here, 'parse-commit-cdn.js');
    const js = readFileSync(jsPath, 'utf8')
        .replace("cfg.owner || 'Meyyds34555343'", `cfg.owner || '${OWNER}'`)
        .replace("cfg.branch || 'behavior-scratch'", `cfg.branch || '${BRANCH}'`);
    writeFileSync(jsPath, js, 'utf8');
    console.log('add-meme: repo defaults ->', OWNER + '@' + BRANCH);
}

// ── 2. save-level: manifest bump ──
{
    const wf = load('coinduel-save-level.json');
    if (wf.nodes.some((n) => n.name === 'Build Manifest')) {
        console.log('save-level: already patched');
    } else {
        const gh = (expr) => `=https://api.github.com/repos/{{ $('Merge SHA').first().json.owner }}/{{ $('Merge SHA').first().json.repo }}/contents/cdn/manifest.json${expr}`;
        const httpOpts = { response: { response: { neverError: true, responseFormat: 'json' } } };
        wf.nodes.push(
            {
                id: 'sl-saved', name: 'Level Saved?', type: 'n8n-nodes-base.if', typeVersion: 2, position: [1700, 120],
                parameters: {
                    conditions: {
                        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
                        conditions: [{ id: 's1', leftValue: '={{ $json.ok }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
                        combinator: 'and',
                    },
                    options: {},
                },
            },
            {
                id: 'sl-getman', name: 'Get Manifest', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [1900, 0],
                parameters: {
                    url: gh("?ref={{ $('Merge SHA').first().json.branch }}"),
                    authentication: 'predefinedCredentialType', nodeCredentialType: 'githubApi', options: httpOpts,
                },
            },
            {
                id: 'sl-buildman', name: 'Build Manifest', type: 'n8n-nodes-base.code', typeVersion: 2, position: [2100, 0],
                parameters: {
                    mode: 'runOnceForAllItems',
                    jsCode: [
                        '// Upsert levels/{id}.json with a fresh hash so AssetSyncManager re-downloads it.',
                        "const base = $('Merge SHA').first().json;",
                        'const res = $input.first().json || {};',
                        'if (!res.content || !res.sha) {',
                        "  return [{ json: { skip: true, reason: 'manifest GET failed (' + (res.statusCode || '?') + ')' } }];",
                        '}',
                        "const manifest = JSON.parse(Buffer.from(String(res.content).replace(/\\n/g, ''), 'base64').toString('utf8'));",
                        'if (!Array.isArray(manifest.items)) manifest.items = [];',
                        "const filename = 'levels/' + base.levelId + '.json';",
                        "const row = { filename, hash: 'editor-level-' + base.levelId + '-' + Date.now().toString(36), kind: 'level' };",
                        'const i = manifest.items.findIndex((it) => it && it.filename === filename);',
                        'if (i >= 0) manifest.items[i] = Object.assign({}, manifest.items[i], row); else manifest.items.push(row);',
                        'manifest.version = Number(manifest.version || 0) + 1;',
                        'return [{ json: {',
                        '  skip: false, sha: res.sha, hash: row.hash, version: manifest.version,',
                        "  message: 'editor: bump manifest for ' + filename,",
                        "  contentBase64: Buffer.from(JSON.stringify(manifest, null, 2) + '\\n', 'utf8').toString('base64'),",
                        '} }];',
                    ].join('\n'),
                },
            },
            {
                id: 'sl-putman', name: 'Commit Manifest', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [2300, 0],
                parameters: {
                    method: 'PUT',
                    url: gh(''),
                    authentication: 'predefinedCredentialType', nodeCredentialType: 'githubApi',
                    sendBody: true, specifyBody: 'json',
                    jsonBody: "={{ $json.skip ? JSON.stringify({}) : JSON.stringify({ message: $json.message, content: $json.contentBase64, branch: $('Merge SHA').first().json.branch, sha: $json.sha }) }}",
                    options: httpOpts,
                },
            },
            {
                id: 'sl-final', name: 'Final Result', type: 'n8n-nodes-base.code', typeVersion: 2, position: [2500, 0],
                parameters: {
                    mode: 'runOnceForAllItems',
                    jsCode: [
                        '// The level commit already succeeded; the manifest bump is reported but never fails the save.',
                        "const saved = $('Summarize').first().json;",
                        "const built = $('Build Manifest').first().json;",
                        'const put = $input.first().json || {};',
                        'const status = Number(put.statusCode || 0);',
                        'const manifestOk = !built.skip && (status === 200 || status === 201 || !!(put.commit && put.commit.sha));',
                        'return [{ json: Object.assign({}, saved, {',
                        '  manifest: manifestOk',
                        '    ? { ok: true, hash: built.hash, version: built.version }',
                        "    : { ok: false, error: built.skip ? built.reason : ('manifest PUT failed (' + status + '): ' + String(put.message || '')) },",
                        '}) }];',
                    ].join('\n'),
                },
            },
        );
        wf.connections['Summarize'] = { main: [[{ node: 'Level Saved?', type: 'main', index: 0 }]] };
        wf.connections['Level Saved?'] = { main: [[{ node: 'Get Manifest', type: 'main', index: 0 }], [{ node: 'Respond', type: 'main', index: 0 }]] };
        wf.connections['Get Manifest'] = { main: [[{ node: 'Build Manifest', type: 'main', index: 0 }]] };
        wf.connections['Build Manifest'] = { main: [[{ node: 'Commit Manifest', type: 'main', index: 0 }]] };
        wf.connections['Commit Manifest'] = { main: [[{ node: 'Final Result', type: 'main', index: 0 }]] };
        wf.connections['Final Result'] = { main: [[{ node: 'Respond', type: 'main', index: 0 }]] };
        const respond = wf.nodes.find((n) => n.name === 'Respond');
        if (respond) respond.position = [2700, 220];
        save('coinduel-save-level.json', wf);
        console.log('save-level: manifest bump added');
    }
}
