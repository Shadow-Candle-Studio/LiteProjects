/**
 * Smoke-test build_sheet.gs without Google.
 *
 * Mocks just enough of the Apps Script surface to run the builder and assert
 * the *content* it writes: headers, the 4 rule rows, formula strings, and that
 * every API call the real script makes actually exists in our mock (an
 * unmocked method throws, which is exactly the runtime error a typo would
 * cause in Apps Script).
 *
 *   node tools/art_pipeline/test-build-sheet.js
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'build_sheet.gs');

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  <- ${detail}` : ''}`); }
}

/**
 * Google Sheets forbids cross-sheet references in BOTH conditional-format
 * rules and data-validation custom formulas:
 *
 *   zh: 條件格式規則無法參照其他工作表
 *   en: Conditional formatting rules cannot refer to other worksheets
 *
 * A normal *cell* formula may cross sheets freely, which is exactly why this
 * bug is easy to write and hard to spot: the same COUNTIF that works in a
 * cell throws when used as a CF predicate. This guard makes the mock reject
 * it, so the failure happens here instead of in the user's browser.
 */
const CROSS_SHEET = /(?:^|[^A-Za-z0-9_'"])(Style_Rules|Asset_Tasks|Start_Here)!/;

function assertSheetLocal(kind, formula) {
  if (CROSS_SHEET.test(String(formula))) {
    throw new Error(
      `${kind} may not reference another sheet: ${String(formula).slice(0, 80)}`);
  }
}

// ---------------------------------------------------------------- mock layer
const calls = [];

function makeRange(sheet, row, col, nRows, nCols) {
  const store = { row, col, nRows, nCols, formulas: null, values: null };
  const api = {
    __store: store,
    setValues(v) { calls.push(`setValues@${sheet.name}!R${row}C${col}`); store.values = v; return api; },
    setFormulas(v) { calls.push(`setFormulas@${sheet.name}!R${row}C${col}`); store.formulas = v; return api; },
    setValue(v) { calls.push(`setValue@${sheet.name}`); store.values = [[v]]; return api; },
    setFontWeight() { return api; },
    setFontColor() { return api; },
    setBackground() { return api; },
    setFontSize() { return api; },
    setVerticalAlignment() { return api; },
    setHorizontalAlignment() { return api; },
    setWrap() { return api; },
    setNumberFormat() { return api; },
    setDataValidation(dv) { calls.push(`validation@${sheet.name}!${dv.__desc}`); return api; },
    createFilter() { calls.push(`createFilter@${sheet.name}`); return api; },
    getParent() { return sheet.__ss; },
    getValues() { return store.values || []; },
  };
  return api;
}

function makeSheet(name, ss) {
  const sheet = {
    __ss: ss,
    name,
    setRowHeight() { return sheet; },
    setColumnWidth(col, px) {
      // Real Sheets: "The number of pixels must be between 0 and 600."
      if (px < 0 || px > 600) {
        throw new Error(`setColumnWidth(${col}, ${px}) exceeds the 600px limit`);
      }
      calls.push(`width:${name}:${col}=${px}`);
      return sheet;
    },
    setFrozenRows() { return sheet; },
    getName() { return name; },
    setName(n) { calls.push(`setName:${name}->${n}`); sheet.name = n; return sheet; },
    getRange(a, b, c, d) {
      // supports "A1" or (row, col, nRows, nCols)
      if (typeof a === 'string') {
        const m = a.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
        if (!m) throw new Error(`bad range string: ${a}`);
        return makeRange(sheet, Number(m[2]), 1, 1, 1);
      }
      return makeRange(sheet, a, b, c || 1, d || 1);
    },
    insertSheet: undefined,
    getParent() { return ss; },
    setConditionalFormatRules(r) { calls.push(`condFormat@${name}x${r.length}`); },
    createFilter() { calls.push(`createFilter@${name}`); },
  };
  return sheet;
}

function makeSpreadsheet() {
  const sheets = [];
  const ss = {
    getId: () => 'MOCK_SHEET_ID_123',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/MOCK_SHEET_ID_123/edit',
    getSheets: () => sheets,
    getSheetByName: (n) => sheets.find((s) => s.name === n) || null,
    insertSheet(name, idx) {
      const s = makeSheet(name, ss);
      if (idx === 0) sheets.unshift(s); else sheets.push(s);
      return s;
    },
  };
  const first = makeSheet('Sheet1', ss);
  sheets.push(first);
  return ss;
}

// SpreadsheetApp / Logger mocks
const SpreadsheetApp = {
  create(name) { calls.push(`create:${name}`); return makeSpreadsheet(); },
  newDataValidation() {
    const dv = {
      __desc: 'numBetween',
      requireNumberBetween(a, b) { dv.__desc = `numBetween(${a},${b})`; return dv; },
      requireValueInList(list) { dv.__desc = `list(${list.join('|')})`; return dv; },
      requireValueInRange(range) { dv.__desc = 'rangeValidation'; return dv; },
      requireFormulaSatisfied(f) {
        // Enforce the real Sheets restriction: no cross-sheet refs here.
        assertSheetLocal('data validation formula', f);
        dv.__desc = `formula(${f.slice(0, 24)})`;
        return dv;
      },
      setHelpText() { return dv; },
      setAllowInvalid() { return dv; },
      build() { calls.push(`buildDV:${dv.__desc}`); return dv; },
    };
    return dv;
  },
  newConditionalFormatRule() {
    const r = {
      whenFormulaSatisfied(f) {
        // This is the exact failure the user hit. Enforce it in the mock.
        assertSheetLocal('conditional formatting rule', f);
        r.__f = f;
        return r;
      },
      setBackground() { return r; },
      setFontColor() { return r; },
      setRanges() { return r; },
      build() { calls.push(`buildCF:${String(r.__f).slice(0, 30)}`); return r; },
    };
    return r;
  },
};
const Logger = { log(m) { console.log('    [Logger]', m); } };

// ------------------------------------------------------------------ execute
const code = fs.readFileSync(SRC, 'utf8');
const fn = new Function('SpreadsheetApp', 'Logger', code + '\nreturn {buildCoinDuelSheet};');
let mod;
try {
  mod = fn(SpreadsheetApp, Logger);
} catch (e) {
  console.log('  FAIL  script failed to load:', e.message);
  process.exit(1);
}

console.log('[1] buildCoinDuelSheet() runs without throwing');
let result;
try {
  result = mod.buildCoinDuelSheet();
  check('executed', true);
} catch (e) {
  check('executed', false, e.message);
  console.log(e.stack);
  process.exit(1);
}

check('returned a url', typeof result.url === 'string' && result.url.includes('MOCK_SHEET_ID_123'), result.url);
check('returned a sheetId', result.sheetId === 'MOCK_SHEET_ID_123', result.sheetId);

console.log('\n[2] wrote the expected structure');
const created = calls.find((c) => c.startsWith('create:'));
check('created the right spreadsheet name',
  created === 'create:CoinDuel_Asset_Pipeline', created);
check('set Style_Rules values', calls.some((c) => c === 'setValues@Style_Rules!R1C1'));
check('set Asset_Tasks values', calls.some((c) => c === 'setValues@Asset_Tasks!R1C1'));
check('wrote E/G/K formulas', calls.filter((c) => c.startsWith('setFormulas@Asset_Tasks')).length === 4,
  String(calls.filter((c) => c.startsWith('setFormulas@Asset_Tasks')).length));
check('created a filter on Asset_Tasks', calls.includes('createFilter@Asset_Tasks'));
check('applied conditional formats',
  calls.some((c) => c.startsWith('condFormat@Asset_Tasks')), 'none');
check('built 7 data validations (4 rules + 3 tasks)',
  calls.filter((c) => c.startsWith('buildDV:')).length === 7,
  String(calls.filter((c) => c.startsWith('buildDV:')).length));

console.log('\n[3] validation rules are the right kinds');
check('fill ratio is a number-between-0-and-1 rule',
  calls.some((c) => c.startsWith('buildDV:numBetween(0,1)')), '');
check('status uses the 5-value list',
  calls.some((c) => c.startsWith('buildDV:list(Pending|Reviewing|Done|Retry|Invalid)')), '');
check('asset_id uses a REGEXMATCH custom formula',
  calls.some((c) => c.startsWith('buildDV:formula(=REGEXMATCH')), '');

console.log('\n[4] column widths respect the 600px Sheets limit');
const widths = calls.filter((c) => c.startsWith('width:'));
check('column widths were set', widths.length > 0, String(widths.length));
const overs = widths.filter((c) => Number(c.split('=')[1]) > 600);
check('no width exceeds 600px', overs.length === 0, overs.join(', '));
check('the 90-char prompt column is clamped, not rejected',
  widths.some((c) => c.includes(':7=600')), widths.filter((c) => c.includes(':7=')).join(','));

console.log('\n[5] no cross-sheet references in CF / validation formulas');
const cfCalls = calls.filter((c) => c.startsWith('buildCF:'));
check('conditional format rules were built', cfCalls.length === 3, String(cfCalls.length));
const crossSheetCf = cfCalls.filter((c) => /Style_Rules!|Asset_Tasks!|Start_Here!/.test(c));
check('no CF rule references another sheet', crossSheetCf.length === 0, crossSheetCf.join(' | '));
check('the unknown-layer_type rule reads the local helper column K',
  cfCalls.some((c) => c.includes('$K2')), cfCalls.join(' | '));

// Prove the guard itself works - otherwise a green suite means nothing.
let guardWorks = false;
try {
  assertSheetLocal('conditional formatting rule', '=COUNTIF(Style_Rules!$A:$A,$B2)=0');
} catch (e) {
  guardWorks = /may not reference another sheet/.test(e.message);
}
check('the guard rejects a cross-sheet CF formula', guardWorks);

let guardAllows = true;
try {
  assertSheetLocal('conditional formatting rule', '=$K2<>""');
} catch (e) {
  guardAllows = false;
}
check('the guard allows a local-column formula', guardAllows);

console.log('\n[6] content sanity');
// pull the Style_Rules values the script wrote
const styleWrite = calls.indexOf('setValues@Style_Rules!R1C1');
check('Style_Rules write happened before Asset_Tasks',
  styleWrite >= 0 && styleWrite < calls.indexOf('setValues@Asset_Tasks!R1C1'));

console.log('\n' + '='.repeat(58));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
