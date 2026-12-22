// Builds tools/n8n/coinduel-publish-ladder.json from the tested Code-node sources.
//
//   node tools/n8n/build-publish-ladder.mjs
//
// Re-run after editing publish-ladder-code-node.js or publish-ladder-commit.js,
// then re-import the JSON in n8n (or paste the changed Code node by hand).

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const validateCode = readFileSync(path.join(here, 'publish-ladder-code-node.js'), 'utf8');
const commitCode = readFileSync(path.join(here, 'publish-ladder-commit.js'), 'utf8');

const rowsToPayload = [
    '// Google Sheet rows -> one item for "Validate Ladder".',
    "// Sheet columns: kind | fromStreak | name | aiAccuracy | aiShotPower | aiDelay | turnSeconds | coinsPerColor | key | value | lang",
    "return [{ json: { source: 'sheet', rows: $input.all().map((i) => i.json) } }];",
].join('\n');

const assign = (id, name, value) => ({ id, name, value, type: 'string' });

const nodes = [
    {
        id: 'pl-webhook', name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2.1, position: [0, 0],
        webhookId: 'coinduel-publish-ladder',
        parameters: { httpMethod: 'POST', path: 'coinduel-publish-ladder', responseMode: 'responseNode', options: { allowedOrigins: '*' } },
    },
    {
        id: 'pl-manual', name: 'Publish from Sheet (manual)', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 260],
        parameters: {},
    },
    {
        id: 'pl-schedule', name: 'Every 15 min (enable after setup)', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 440],
        disabled: true,
        parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] } },
    },
    {
        id: 'pl-sheet', name: 'Sheets: Ladder', type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, position: [240, 340],
        parameters: {
            operation: 'read',
            documentId: { __rl: true, mode: 'id', value: 'PASTE_GOOGLE_SHEET_ID' },
            sheetName: { __rl: true, mode: 'name', value: 'Ladder' },
            options: {},
        },
    },
    {
        id: 'pl-rows', name: 'Rows to Payload', type: 'n8n-nodes-base.code', typeVersion: 2, position: [480, 340],
        parameters: { mode: 'runOnceForAllItems', jsCode: rowsToPayload },
    },
    {
        id: 'pl-config', name: 'Repo Config', type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [720, 160],
        parameters: {
            mode: 'manual',
            includeOtherFields: true,
            include: 'all',
            assignments: {
                assignments: [
                    // Must match CdnConfig.ts (CDN_REPO_OWNER / NAME / BRANCH) — that is what players download.
                    assign('c1', 'owner', 'Shadow-Candle-Studio'),
                    assign('c2', 'repo', 'LiteProjects'),
                    assign('c3', 'branch', 'main'),
                    assign('c4', 'webhookSecret', ''),
                    assign('c5', 'githubToken', ''),
                ],
            },
            options: {},
        },
    },
    {
        id: 'pl-validate', name: 'Validate Ladder', type: 'n8n-nodes-base.code', typeVersion: 2, position: [960, 160],
        parameters: { mode: 'runOnceForAllItems', jsCode: validateCode },
    },
    {
        id: 'pl-commit', name: 'Commit Ladder + Manifest', type: 'n8n-nodes-base.code', typeVersion: 2, position: [1200, 160],
        parameters: { mode: 'runOnceForAllItems', jsCode: commitCode },
    },
    {
        id: 'pl-fromwh', name: 'From Webhook?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [1440, 160],
        parameters: {
            conditions: {
                options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
                conditions: [{ id: 'w1', leftValue: '={{ $json.source }}', rightValue: 'webhook', operator: { type: 'string', operation: 'equals' } }],
                combinator: 'and',
            },
            options: {},
        },
    },
    {
        id: 'pl-respond', name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: [1680, 60],
        parameters: {
            respondWith: 'json',
            responseBody: '={{ $json }}',
            options: { responseCode: '={{ $json.statusCode || ($json.ok ? 200 : 500) }}' },
        },
    },
    {
        id: 'pl-sticky', name: 'Setup', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-40, -300],
        parameters: {
            width: 720, height: 260,
            content: [
                '## CoinDuel — Publish Ladder Content',
                'Commits `cdn/ladder.json` + bumps its hash in `cdn/manifest.json`. Players get it on next launch.',
                '1. **Repo Config** → `githubToken` (PAT, Contents R/W) or set `$vars.GITHUB_PAT`. Optional `webhookSecret`.',
                '2. **Sheets: Ladder** → Google credential + Sheet ID (tab `Ladder`, layout in tools/n8n/LADDER_CONTENT.md).',
                '3. Run **Publish from Sheet**, or POST ladder.json to the webhook. Enable the 15-min schedule if wanted.',
                'Unchanged content is skipped, so the schedule never spams commits.',
            ].join('\n'),
        },
    },
];

const link = (to) => ({ main: [[{ node: to, type: 'main', index: 0 }]] });
const connections = {
    'Webhook': link('Repo Config'),
    'Publish from Sheet (manual)': link('Sheets: Ladder'),
    'Every 15 min (enable after setup)': link('Sheets: Ladder'),
    'Sheets: Ladder': link('Rows to Payload'),
    'Rows to Payload': link('Repo Config'),
    'Repo Config': link('Validate Ladder'),
    'Validate Ladder': link('Commit Ladder + Manifest'),
    'Commit Ladder + Manifest': link('From Webhook?'),
    'From Webhook?': { main: [[{ node: 'Respond', type: 'main', index: 0 }], []] },
};

const workflow = {
    name: 'CoinDuel — Publish Ladder Content',
    nodes,
    connections,
    settings: { executionOrder: 'v1' },
    pinData: {},
    meta: { templateCredsSetupCompleted: false },
};

const out = path.join(here, 'coinduel-publish-ladder.json');
writeFileSync(out, JSON.stringify(workflow, null, 2) + '\n', 'utf8');
console.log('wrote', path.relative(process.cwd(), out), `(${nodes.length} nodes)`);
