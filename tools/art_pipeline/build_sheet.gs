/**
 * CoinDuel — build CoinDuel_Asset_Pipeline natively in Google Sheets.
 *
 * Use this INSTEAD of importing the .xlsx if you want zero import quirks
 * (Apps Script builds real Sheets validations, filters and conditional
 * formats, not Excel approximations).
 *
 * HOW TO RUN (2 minutes, no API keys, no OAuth consent screen):
 *   1. Go to  https://script.google.com/home  ->  New project
 *   2. Delete the stub, paste this whole file, Save.
 *   3. Run  ->  buildCoinDuelSheet   (authorise when asked; it only needs
 *      permission to create a spreadsheet in YOUR Drive).
 *   4. The log prints a URL. Open it. Done.
 *
 * Re-running creates a NEW spreadsheet each time; it never mutates an
 * existing one, so it is safe to run repeatedly.
 */

const STYLE_HEADERS = [
  'layer_type', 'specs', 'ref_image_id', 'style_prefix', 'style_suffix',
  'need_cutout', 'target_fill_min', 'target_fill_max', 'punch_holes',
  'allow_edge_bleed', 'shadow_opacity',
];

const COIN_PREFIX =
  'Flat pastel albedo colors only, chunky toy-like shapes, thick 4px pure-black ' +
  'outline, bold readable silhouette, Supercell-lite 2D casual game style, single object,';
const COIN_SUFFIX =
  'flat top-down lighting, even unshaded albedo, strictly no cast shadows, no drop ' +
  'shadow, no text, no watermark, solid pure white background, object centered and not cropped';
const BOARD_PREFIX =
  'Flat pastel albedo colors, chunky simple shapes, thick clean edge, top-down ' +
  'orthographic view, seamless table surface, Supercell-lite 2D casual game style,';
const BOARD_SUFFIX =
  'flat top-down lighting, no cast shadows, no drop shadow, no text, no watermark, ' +
  'no border, no vignette, fills the entire frame edge to edge';
const FRAME_PREFIX =
  'Flat pastel albedo colors, chunky rounded bezel, thick 4px pure-black outline, ' +
  'top-down orthographic view, Supercell-lite 2D casual game style,';
const FRAME_SUFFIX =
  'flat top-down lighting, no cast shadows, no drop shadow, no text, no watermark, ' +
  'frame reaches all four canvas edges, pure white empty center';
const UI_PREFIX =
  'Flat pastel albedo colors, chunky rounded shape, thick 4px pure-black outline, ' +
  'bold icon silhouette, Supercell-lite 2D casual UI style,';
const UI_SUFFIX =
  'flat top-down lighting, no cast shadows, no drop shadow, no text, no letters, ' +
  'no watermark, solid pure white background, centered and not cropped';

const STYLE_ROWS = [
  ['coin_token', '1024x1024 px, 1:1, Transparent PNG, ~78.5% fill',
    'REF_COIN_BASE.png', COIN_PREFIX, COIN_SUFFIX,
    'TRUE', 0.73, 0.83, 'FALSE', 'FALSE', 0.22],
  ['board_surface', '1920x1080 px, 16:9, Opaque PNG, 100% fill',
    'REF_BOARD_BG.png', BOARD_PREFIX, BOARD_SUFFIX,
    'FALSE', 0.98, 1.0, 'FALSE', 'TRUE', 0],
  ['board_frame', '1920x1080 px, 16:9, Transparent PNG, window cut out, 100% fill',
    'REF_FRAME.png', FRAME_PREFIX, FRAME_SUFFIX,
    'TRUE', 0.0, 1.0, 'TRUE', 'TRUE', 0],
  ['ui_element', '512x512 px, 1:1, Transparent PNG, ~70% fill',
    'REF_UI_PILL.png', UI_PREFIX, UI_SUFFIX,
    'TRUE', 0.60, 0.80, 'FALSE', 'FALSE', 0.22],
];

const TASK_HEADERS = [
  'asset_id', 'layer_type', 'theme', 'description', 'specs', 'ref_image',
  'final_prompt', 'status', 'error_reason', 'output_url', 'rule_ok',
];

// NOTE: descriptions feed final_prompt verbatim, and the image generator was
// trained mostly on English captions. Chinese descriptions work but produce
// less predictable results - English is recommended for this column.
const SAMPLE_TASKS = [
  ['coin_gold_01', 'coin_token', 'classic',
    'Golden coin with embossed crown, chunky toy feel'],
  ['coin_bakery_01', 'coin_token', 'bakery',
    'Croissant-shaped coin, buttery pastel yellow, flaky ridges'],
  ['board_cyber_01', 'board_surface', 'cyber',
    'Neon grid table surface, dark teal, subtle glow lines'],
  ['ui_pause_01', 'ui_element', 'classic',
    'Round pause button with two chunky bars'],
];

const PREFILL_ROWS = 200;

function buildCoinDuelSheet() {
  const ss = SpreadsheetApp.create('CoinDuel_Asset_Pipeline');
  const rules = ss.getSheets()[0].setName('Style_Rules');
  const tasks = ss.insertSheet('Asset_Tasks');

  buildStyleRules_(rules);
  buildAssetTasks_(tasks);
  buildStartHere_(ss.insertSheet('Start_Here', 0), ss);

  // Sheet ids are stable; give the workflow something copy-pasteable.
  const id = ss.getId();
  Logger.log('Created: ' + ss.getUrl());
  Logger.log('sheetId for n8n Config: ' + id);
  return { url: ss.getUrl(), sheetId: id };
}

/**
 * Set a column width in pixels, clamped to what Sheets actually allows.
 *
 * Google Sheets rejects anything above 600 px with
 * "The number of pixels must be between 0 and 600". Several of our desired
 * widths (90 chars -> 630 px, and the 760 px Start_Here column) exceed that,
 * so clamping is required or the build dies partway through, leaving a
 * half-finished sheet.
 */
const MAX_COL_WIDTH_PX = 600;

function setWidthPx_(ws, col, px) {
  ws.setColumnWidth(col, Math.min(Math.max(1, Math.round(px)), MAX_COL_WIDTH_PX));
}

/** Set a row of widths from a list of "character" units (approx 7 px each). */
function setWidths_(ws, charWidths) {
  charWidths.forEach(function (w, i) {
    setWidthPx_(ws, i + 1, w * 7);
  });
}

function buildStyleRules_(ws) {
  ws.getRange(1, 1, 1, STYLE_HEADERS.length).setValues([STYLE_HEADERS])
    .setFontWeight('bold').setFontColor('#FFFFFF').setBackground('#1F3864')
    .setVerticalAlignment('middle').setHorizontalAlignment('center').setWrap(true);
  ws.setRowHeight(1, 32);
  ws.setFrozenRows(1);

  ws.getRange(2, 1, STYLE_ROWS.length, STYLE_HEADERS.length).setValues(STYLE_ROWS)
    .setWrap(true).setVerticalAlignment('top');
  ws.getRange(2, 1, STYLE_ROWS.length, 1).setFontWeight('bold');
  for (let i = 0; i < STYLE_ROWS.length; i++) ws.setRowHeight(2 + i, 84);

  const widths = [16, 46, 20, 52, 56, 12, 14, 14, 12, 16, 14];
  setWidths_(ws, widths);

  // Fill ratios: 0-1 only. A pasted "73" would demand 7300% and reject
  // every asset, so this guard is worth having.
  ws.getRange('G2:H50')
    .setNumberFormat('0.00')
    .setDataValidation(SpreadsheetApp.newDataValidation()
      .requireNumberBetween(0, 1)
      .setHelpText('Use a decimal between 0 and 1 (0.73), NOT a percentage (73).')
      .setAllowInvalid(false)
      .build());

  ['F', 'I', 'J'].forEach(function (col) {
    ws.getRange(col + '2:' + col + '50').setDataValidation(
      SpreadsheetApp.newDataValidation()
        .requireValueInList(['TRUE', 'FALSE'], true)
        .setAllowInvalid(false)
        .build());
  });
}

function buildAssetTasks_(ws) {
  ws.getRange(1, 1, 1, TASK_HEADERS.length).setValues([TASK_HEADERS])
    .setFontWeight('bold').setFontColor('#FFFFFF').setBackground('#1F3864')
    .setVerticalAlignment('middle').setHorizontalAlignment('center').setWrap(true);
  ws.setRowHeight(1, 32);
  ws.setFrozenRows(1);

  const widths = [20, 16, 12, 46, 44, 20, 90, 12, 46, 40, 22];
  setWidths_(ws, widths);

  // Sample rows (A-D only; E-K are formulas).
  if (SAMPLE_TASKS.length) {
    ws.getRange(2, 1, SAMPLE_TASKS.length, 4).setValues(SAMPLE_TASKS)
      .setBackground('#F2F2F2');
  }

  // Formulas. Written per-row (not one ARRAYFORMULA) so a single prompt can
  // be hand-overridden without breaking the column.
  const e = [], f = [], g = [], k = [];
  for (let r = 2; r <= PREFILL_ROWS + 1; r++) {
    e.push(['=IFERROR(IF($B' + r + '="","",VLOOKUP($B' + r + ',Style_Rules!$A:$K,2,FALSE)),"")']);
    f.push(['=IFERROR(IF($B' + r + '="","",VLOOKUP($B' + r + ',Style_Rules!$A:$K,3,FALSE)),"")']);
    // description's trailing punctuation is stripped so the suffix does not
    // read as a run-on clause ("...chunky toy feel flat top-down lighting").
    g.push(['=IFERROR(IF(OR($B' + r + '="",$D' + r + '=""),"",TRIM(REGEXREPLACE(' +
      'VLOOKUP($B' + r + ',Style_Rules!$A:$K,4,FALSE)&" "&' +
      'REGEXREPLACE(TRIM($D' + r + '),"[.,;:]+$","")&", "&' +
      'VLOOKUP($B' + r + ',Style_Rules!$A:$K,5,FALSE)," +"," "))),"")']);
    // "⚠ unknown layer_type" - read by artists, so Chinese. The string must
    // stay in sync with generate_sheet.py and the CF rule that tests $K<>"".
    k.push(['=IF($B' + r + '="","",IF(COUNTIF(Style_Rules!$A:$A,$B' + r + ')=0,"⚠ unknown layer_type",""))']);
  }
  ws.getRange(2, 5, PREFILL_ROWS, 1).setFormulas(e).setBackground('#EAF1FB');
  ws.getRange(2, 6, PREFILL_ROWS, 1).setFormulas(f).setBackground('#EAF1FB');
  ws.getRange(2, 7, PREFILL_ROWS, 1).setFormulas(g).setBackground('#EAF1FB');
  ws.getRange(2, 11, PREFILL_ROWS, 1).setFormulas(k).setBackground('#EAF1FB');

  // Automation-owned columns.
  ws.getRange(2, 9, PREFILL_ROWS, 2).setBackground('#FFF2CC');

  const lastRow = PREFILL_ROWS + 1;

  // layer_type dropdown sourced from the dictionary, so adding a new
  // layer_type in Style_Rules immediately makes it selectable here.
  ws.getRange(2, 2, PREFILL_ROWS, 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInRange(ws.getParent().getSheetByName('Style_Rules')
        .getRange('A2:A50'), true)
      .setHelpText('Pick a layer_type that exists in Style_Rules.')
      .setAllowInvalid(false)
      .build());

  ws.getRange(2, 8, PREFILL_ROWS, 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['Pending', 'Reviewing', 'Done', 'Retry', 'Invalid'], true)
      .setAllowInvalid(false)
      .build());

  // asset_id becomes a filename; reject anything unsafe early.
  ws.getRange(2, 1, PREFILL_ROWS, 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireFormulaSatisfied(
        '=REGEXMATCH(TO_TEXT(A2),"^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$")')
      .setHelpText('Letters, digits, _ and - only. This becomes a filename.')
      .setAllowInvalid(false)
      .build());

  // Big red flag: layer_type set but not present in Style_Rules.
  //
  // Google Sheets REJECTS cross-sheet references inside conditional-format
  // formulas ("條件格式規則無法參照其他工作表" / "Conditional formatting rules
  // cannot refer to other worksheets"). So we cannot write
  //   COUNTIF(Style_Rules!$A:$A,$B2)=0
  // here even though the identical formula is legal in a normal cell.
  //
  // Column K already performs that lookup (cell formulas may cross sheets),
  // so the rule just reads K. This is also faster than INDIRECT, which is
  // volatile and would be recalculated ~200 times per edit.
  const unknown = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$K2<>""')
    .setBackground('#FFC7CE').setFontColor('#9C0006')
    .setRanges([ws.getRange('A2:K' + lastRow)])
    .build();
  const done = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$H2="Done"')
    .setBackground('#C6EFCE')
    .setRanges([ws.getRange('A2:D' + lastRow)])
    .build();
  const retry = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$H2="Retry"')
    .setBackground('#FFEB9C').setFontColor('#9C6500')
    .setRanges([ws.getRange('H2:H' + lastRow)])
    .build();
  ws.setConditionalFormatRules([unknown, retry, done]);

  // One-click "filter to Pending".
  ws.getRange('A1:K' + lastRow).createFilter();
  ws.getRange('A2:D' + lastRow).setVerticalAlignment('top').setWrap(true);
}

function buildStartHere_(ws, ss) {
  setWidthPx_(ws, 1, 30);
  setWidthPx_(ws, 2, 760);

  const lines = [
    ['CoinDuel Asset Pipeline', true, 16],
    ['', false, 10],
    ['How to use this workbook', true, 12],
    ['1.  Fill in Asset_Tasks columns A-D only: asset_id, layer_type, theme, description.', false, 10],
    ['     Everything else (specs, ref_image, final_prompt) fills itself from Style_Rules.', false, 10],
    ['2.  Filter Asset_Tasks to status = Pending.', false, 10],
    ['3.  For each row: copy "final_prompt" into the generator, upload the "ref_image".', false, 10],
    ['4.  Download the result, rename to <asset_id>.png  (e.g. coin_gold_01.png).', false, 10],
    ['5.  Drop that file into the Drive folder  01_Raw_Upload.', false, 10],
    ['6.  Watch the status column: Done -> open output_url;  Retry -> read error_reason.', false, 10],
    ['', false, 10],
    ['The tabs', true, 12],
    ['Style_Rules    Master dictionary: specs, prompts, QA thresholds. The formulas in', false, 10],
    ['               Asset_Tasks look everything up here. Edit rules here, never there.', false, 10],
    ['Asset_Tasks    One row per asset. E-G are formulas. I-J are written by n8n.', false, 10],
    ['               Column K turns the row red if layer_type is not in Style_Rules.', false, 10],
    ['', false, 10],
    ['Colour key', true, 12],
    ['Blue     A formula - do not type over it.', false, 10],
    ['Yellow   Filled by the automation (error_reason, output_url).', false, 10],
    ['Grey     Sample rows. Delete once you understand the pattern.', false, 10],
    ['', false, 10],
    ['Two numbers that look odd but are correct', true, 12],
    ['78.5%    The fill of a circle inscribed in a square (pi/4). That is why a coin at', false, 10],
    ['         spec touches all four edges; the QA gate treats that as intended.', false, 10],
    ['100%     A board surface must tile with its neighbours, so it paints every pixel.', false, 10],
    ['         Any white margin would show as a seam in game.', false, 10],
    ['', false, 10],
    ['This spreadsheet id (paste into the n8n Config node)', true, 12],
    [ss.getId(), false, 11],
  ];

  lines.forEach(function (row, i) {
    const c = ws.getRange(i + 2, 2, 1, 1);
    c.setValue(row[0]).setFontWeight(row[1] ? 'bold' : 'normal')
      .setFontSize(row[2])
      .setHorizontalAlignment('left');
  });
}

/** Convenience: log the sheetId of the spreadsheet this script is bound to. */
function logSheetId() {
  const id = SpreadsheetApp.getActiveSpreadsheet().getId();
  Logger.log(id);
  return id;
}
