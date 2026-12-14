/**
 * Budget.gs — income and expense tracking in one Google Sheet that keeps every record forever.
 *
 * In LINE:
 *   "coffee 65", "Shopee food 300", "Grab 189 yesterday"          → expense
 *   "salary 45000", "ได้เงินคืนจากเพื่อน 2800"                         → income
 *   a photo of a receipt, bill or bank transfer slip                  → expense (or income if money came in)
 *   "how much did I spend on food this month?"                        → answer card
 * Each saved item comes back as a small card with Undo and buttons to change the category.
 *
 * The sheet (created by setupBudget):
 *   Transactions  one row per item, forever
 *   Categories    your categories, monthly budgets and hints; edit freely, the bot reads it
 *   Dashboard     pick a year and month (or "All") to see totals, budget vs actual, payers and a 12-month trend
 *
 * After changing this file, run restyleBudget() once to redraw the sheet (your records stay).
 *
 * Script Property set automatically: BUDGET_SHEET_ID
 */

const BUDGET = {
  tx: 'Transactions',
  cats: 'Categories',
  dash: 'Dashboard',
  // Transactions columns (1-based)
  col: { id: 1, date: 2, time: 3, type: 4, amount: 5, category: 6, description: 7, clinic: 8, note: 9, source: 10, ref: 11, added: 12 },
  headers: ['ID', 'Date', 'Time', 'Type', 'Amount', 'Category', 'Description', 'Payer', 'Note', 'Source', 'Ref', 'Added at'],
  maxPerPhoto: 5,
};

// DEFAULT_CATEGORIES, KNOWN_PAYERS and PAYER_ALIASES are in Config.gs.


// ======= ONE-TIME SETUP (run from the editor) =======
/** Creates the budget spreadsheet in your Google Drive and remembers it. Safe to run again: it reuses the sheet. */
function setupBudget() {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  const existing = props.getProperty('BUDGET_SHEET_ID');
  if (existing) {
    try { ss = SpreadsheetApp.openById(existing); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(`${BOT_NAME} Budget`);
    props.setProperty('BUDGET_SHEET_ID', ss.getId());
  }
  ss.setSpreadsheetTimeZone(TZ);
  ss.setSpreadsheetLocale('en_US'); // so the dashboard formulas use commas and English month names

  const tx = ss.getSheetByName(BUDGET.tx) || ss.insertSheet(BUDGET.tx);
  if (tx.getLastRow() === 0) tx.getRange(1, 1, 1, BUDGET.headers.length).setValues([BUDGET.headers]);

  const cats = ss.getSheetByName(BUDGET.cats) || ss.insertSheet(BUDGET.cats);
  if (cats.getLastRow() === 0) {
    cats.getRange(1, 1, 1, 4).setValues([['Type', 'Category', 'Monthly budget', 'What goes here (the bot reads this)']]);
    cats.getRange(2, 1, DEFAULT_CATEGORIES.length, 4).setValues(DEFAULT_CATEGORIES);
  }

  styleDataTabs_(ss);
  buildDashboard_(ss);

  // Remove the empty "Sheet1" a new spreadsheet starts with.
  const blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1 && blank.getLastRow() === 0) ss.deleteSheet(blank);

  console.log('Budget sheet ready: ' + ss.getUrl());
}

/** Run after updating this file: redraws the Dashboard and restyles the other tabs. Your records are not touched. */
function restyleBudget() {
  const ss = budgetSheet_();
  ss.setSpreadsheetLocale('en_US');
  styleDataTabs_(ss);
  buildDashboard_(ss);
  console.log('Restyled: ' + ss.getUrl());
}

const SHEET_STYLE = {
  font: 'Inter',
  ink: '#111827', text: '#374151', muted: '#6B7280', faint: '#9CA3AF',
  line: '#E5E7EB', soft: '#F8FAFC', head: '#F3F4F6',
  accent: '#2F5BEA', accentSoft: '#EEF2FF', accentLine: '#C7D2FE',
  green: '#16A34A', red: '#DC2626', amber: '#F59E0B',
  money: '"฿"#,##0', money2: '"฿"#,##0.00',
};

/** Clean header, banded rows, ฿ amounts and dropdowns for the Transactions and Categories tabs. */
function styleDataTabs_(ss) {
  const S = SHEET_STYLE;
  const headerStyle = range => range.setFontWeight('bold').setFontColor(S.text).setBackground(S.head)
    .setBorder(false, false, true, false, false, false, S.line, SpreadsheetApp.BorderStyle.SOLID);
  const rebandRows = (sh, a1) => {
    sh.getBandings().forEach(b => b.remove());
    sh.getRange(a1).applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false)
      .setFirstRowColor('#FFFFFF').setSecondRowColor(S.soft);
  };

  // Transactions
  const tx = ss.getSheetByName(BUDGET.tx);
  tx.getRange(1, 1, tx.getMaxRows(), BUDGET.headers.length).setFontFamily(S.font).setFontSize(10).setFontColor(S.text)
    .setVerticalAlignment('middle');
  headerStyle(tx.getRange(1, 1, 1, BUDGET.headers.length));
  tx.setFrozenRows(1);
  tx.setRowHeight(1, 32);
  rebandRows(tx, 'A2:L');
  tx.getRange('B:B').setNumberFormat('d mmm yyyy');
  tx.getRange('C:C').setNumberFormat('@').setHorizontalAlignment('center');
  tx.getRange('D:D').setHorizontalAlignment('center');
  tx.getRange('E:E').setNumberFormat(S.money2).setFontWeight('bold');
  tx.getRange('J:J').setHorizontalAlignment('center').setFontColor(S.faint);
  tx.getRange('K:L').setFontColor(S.faint);
  tx.getRange('L:L').setNumberFormat('d mmm yyyy, h:mm');
  tx.getRange(1, 1, 1, BUDGET.headers.length).setNumberFormat('@');
  [[2, 105], [3, 60], [4, 80], [5, 110], [6, 130], [7, 240], [8, 150], [9, 220], [10, 70], [11, 130], [12, 140]]
    .forEach(([c, w]) => tx.setColumnWidth(c, w));
  tx.hideColumns(BUDGET.col.id);
  tx.getRange('D2:D').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['Expense', 'Income'], true).setAllowInvalid(false).build());
  tx.getRange('F2:F').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(BUDGET.cats).getRange('B2:B'), true).setAllowInvalid(true).build());
  tx.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$D2="Income"')
      .setFontColor(S.green).setRanges([tx.getRange('D2:E')]).build(),
  ]);
  tx.setTabColor(S.faint);

  // Categories
  const cats = ss.getSheetByName(BUDGET.cats);
  cats.getRange(1, 1, cats.getMaxRows(), 4).setFontFamily(S.font).setFontSize(10).setFontColor(S.text).setVerticalAlignment('middle');
  headerStyle(cats.getRange(1, 1, 1, 4));
  cats.setFrozenRows(1);
  cats.setRowHeight(1, 32);
  rebandRows(cats, 'A2:D');
  cats.getRange('B2:B').setFontWeight('bold').setFontColor(S.ink);
  cats.getRange('C2:C').setNumberFormat(S.money);
  cats.getRange('D2:D').setFontColor(S.muted).setWrap(true);
  [[1, 80], [2, 150], [3, 120], [4, 520]].forEach(([c, w]) => cats.setColumnWidth(c, w));
  cats.getRange('A2:A').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['Expense', 'Income'], true).setAllowInvalid(false).build());
  cats.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$A2="Income"')
      .setFontColor(S.green).setRanges([cats.getRange('A2:A')]).build(),
  ]);
  cats.setTabColor(S.faint);
}

/**
 * The Dashboard: period picker, four totals, spending vs budget with progress bars,
 * income by category and by clinic, a month-by-month table and two charts.
 * Rebuilt from scratch each time (it holds no data of its own).
 */
function buildDashboard_(ss) {
  const S = SHEET_STYLE;
  const old = ss.getSheetByName(BUDGET.dash);
  if (old) ss.deleteSheet(old);
  const d = ss.insertSheet(BUDGET.dash, 0);
  const T = BUDGET.tx, C = BUDGET.cats;
  const inRange = `${T}!$B:$B,">="&$Z$1,${T}!$B:$B,"<"&$Z$2`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const year = Number(Utilities.formatDate(new Date(), TZ, 'yyyy'));
  const solid = SpreadsheetApp.BorderStyle.SOLID;

  // Canvas: no gridlines, one font, fixed column widths (A and J are margins).
  d.setHiddenGridlines(true);
  d.getRange('A1:J80').setFontFamily(S.font).setFontSize(10).setFontColor(S.text).setVerticalAlignment('middle');
  [[1, 24], [2, 160], [3, 105], [4, 105], [5, 105], [6, 130], [7, 170], [8, 105], [9, 105], [10, 24]]
    .forEach(([c, w]) => d.setColumnWidth(c, w));
  d.setTabColor(S.accent);

  // Title and period picker
  d.setRowHeight(2, 40);
  d.getRange('B2').setValue('Budget').setFontSize(22).setFontWeight('bold').setFontColor(S.ink);
  d.getRange('B3').setFormula('=IF($I$3="All","Whole year "&$I$2,TEXT($Z$1,"mmmm yyyy"))').setFontColor(S.muted).setFontSize(11);
  d.getRange('H2:H3').setValues([['Year'], ['Month']]).setFontColor(S.muted).setHorizontalAlignment('right');
  d.getRange('I2').setValue(year)
    .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(
      Array.from({ length: 13 }, (_, i) => String(2024 + i)), true).build());
  d.getRange('I3').setValue(Utilities.formatDate(new Date(), TZ, 'MMM'))
    .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['All', ...months], true).build());
  d.getRange('I2:I3').setNumberFormat('@').setBackground(S.accentSoft).setFontColor(S.accent).setFontWeight('bold')
    .setHorizontalAlignment('center').setBorder(true, true, true, true, true, false, S.accentLine, solid);
  d.getRange('G3').setValue('Pick a year and month (or All) →').setFontColor(S.faint).setFontSize(9).setHorizontalAlignment('right');

  // Hidden helpers: first day of the period and first day after it.
  d.getRange('Z1').setFormula(`=IF($I$3="All",DATE($I$2,1,1),DATE($I$2,MATCH($I$3,{"${months.join('","')}"},0),1))`);
  d.getRange('Z2').setFormula('=IF($I$3="All",DATE($I$2+1,1,1),EDATE($Z$1,1))');
  d.hideColumns(26);

  // Four totals as tiles: label, big number, small note
  const budgetTotal = `SUMIFS(${C}!$C:$C,${C}!$A:$A,"Expense")*IF($I$3="All",12,1)`;
  const tiles = [
    ['B5:C5', 'B6:C6', 'B7:C7', 'Income', `=SUMIFS(${T}!$E:$E,${T}!$D:$D,"Income",${inRange})`,
      `=COUNTIFS(${T}!$D:$D,"Income",${inRange})&" items"`, S.green, S.money],
    ['D5:E5', 'D6:E6', 'D7:E7', 'Spent', `=SUMIFS(${T}!$E:$E,${T}!$D:$D,"Expense",${inRange})`,
      `="of "&TEXT(${budgetTotal},"฿#,##0")&" budget"`, S.ink, S.money],
    ['F5:G5', 'F6:G6', 'F7:G7', 'Left over', '=B6-D6', '="income minus spending"', S.ink, S.money],
    ['H5:I5', 'H6:I6', 'H7:I7', 'Saved', '=IF(B6=0,"–",F6/B6)', '="of income"', S.ink, '0%'],
  ];
  d.setRowHeight(4, 12);
  d.setRowHeight(5, 26);
  d.setRowHeight(6, 38);
  d.setRowHeight(7, 24);
  tiles.forEach(([lab, val, sub, label, formula, note, color, fmt]) => {
    d.getRange(lab).merge().setValue(label).setFontColor(S.muted).setFontSize(9).setFontWeight('bold');
    d.getRange(val).merge().setFormula(formula).setFontSize(20).setFontWeight('bold').setFontColor(color).setNumberFormat(fmt)
      .setHorizontalAlignment('left');
    d.getRange(sub).merge().setFormula(note).setFontColor(S.faint).setFontSize(9);
    const tile = d.getRange(lab.split(':')[0] + ':' + sub.split(':')[1]);
    tile.setBackground(S.soft).setBorder(true, true, true, true, false, false, S.line, solid);
  });

  const sectionTitle = (a1, text) => d.getRange(a1).setValue(text).setFontSize(12).setFontWeight('bold').setFontColor(S.ink);
  const tableHeader = (a1, values) => d.getRange(a1).setValues([values]).setFontSize(9).setFontWeight('bold')
    .setFontColor(S.muted).setBorder(false, false, true, false, false, false, S.line, solid);

  // Spending by category: one formula fills Category / Budget / Spent / Left, biggest spending first,
  // hiding categories with no budget and no spending. Column F draws a progress bar per row.
  d.setRowHeight(8, 18);
  sectionTitle('B9', 'Spending by category');
  tableHeader('B10:F10', ['Category', 'Budget', 'Spent', 'Left', 'Used']);
  d.getRange('C10:E10').setHorizontalAlignment('right');
  d.getRange('B11').setFormula(`=IFERROR(LET(` +
    `c,FILTER(${C}!$B$2:$B,${C}!$A$2:$A="Expense"),` +
    `b,MAP(c,LAMBDA(x,SUMIFS(${C}!$C:$C,${C}!$A:$A,"Expense",${C}!$B:$B,x)*IF($I$3="All",12,1))),` +
    `s,MAP(c,LAMBDA(x,SUMIFS(${T}!$E:$E,${T}!$D:$D,"Expense",${T}!$F:$F,x,${inRange}))),` +
    `SORT(FILTER(HSTACK(c,b,s,b-s),(b>0)+(s>0)),3,FALSE,2,FALSE)),"No spending yet")`);
  for (let r = 11; r <= 40; r++) {
    d.getRange(r, 6).setFormula(
      `=IF(OR($C${r}="",N($C${r})=0),IF(N($D${r})>0,"no budget",""),LET(u,$D${r}/$C${r},` +
      `SPARKLINE({MIN(u,1),MAX(1-u,0)},{"charttype","bar";"color1",IF(u>1,"${S.red}",IF(u>0.8,"${S.amber}","${S.green}"));"color2","${S.line}"})))`);
  }
  d.getRange('B11:B40').setFontColor(S.ink);
  d.getRange('C11:E40').setNumberFormat(S.money);
  d.getRange('F11:F40').setFontColor(S.faint).setFontSize(9);
  d.setRowHeights(11, 30, 24);

  // Income by category and by clinic
  sectionTitle('H9', 'Income');
  d.getRange('G9').setValue('');
  tableHeader('H10:I10', ['Category', 'Received']);
  d.getRange('I10').setHorizontalAlignment('right');
  d.getRange('H11').setFormula(`=IFERROR(LET(` +
    `c,FILTER(${C}!$B$2:$B,${C}!$A$2:$A="Income"),` +
    `r,MAP(c,LAMBDA(x,SUMIFS(${T}!$E:$E,${T}!$D:$D,"Income",${T}!$F:$F,x,${inRange}))),` +
    `SORT(FILTER(HSTACK(c,r),r>0),2,FALSE)),"No income yet")`);
  d.getRange('I11:I18').setNumberFormat(S.money);
  d.getRange('H11:H18').setFontColor(S.ink);

  sectionTitle('H20', 'By payer');
  tableHeader('H21:I21', ['Payer', 'Received']);
  d.getRange('I21').setHorizontalAlignment('right');
  d.getRange('H22').setFormula(`=IFERROR(QUERY(${T}!$B:$H,"select H, sum(E) where D = 'Income' and H <> '' ` +
    `and B >= date '"&TEXT($Z$1,"yyyy-mm-dd")&"' and B < date '"&TEXT($Z$2,"yyyy-mm-dd")&"' ` +
    `group by H order by sum(E) desc label H '', sum(E) ''",0),"No payer income yet")`);
  d.getRange('I22:I40').setNumberFormat(S.money);
  d.getRange('H22:H40').setFontColor(S.ink);
  d.getRange('G11:G40').setValue(''); // spacer column between the two tables

  // Month by month for the selected year; the selected month is highlighted.
  sectionTitle('B43', 'Month by month');
  d.getRange('C43').setFormula('="in "&$I$2').setFontColor(S.muted);
  tableHeader('B44:F44', ['Month', 'Income', 'Spent', 'Left over', 'Saved']);
  d.getRange('C44:F44').setHorizontalAlignment('right');
  months.forEach((m, i) => {
    const r = 45 + i;
    const range = `${T}!$B:$B,">="&DATE($I$2,${i + 1},1),${T}!$B:$B,"<"&EDATE(DATE($I$2,${i + 1},1),1)`;
    d.getRange(r, 2).setValue(m).setFontColor(S.ink);
    d.getRange(r, 3).setFormula(`=SUMIFS(${T}!$E:$E,${T}!$D:$D,"Income",${range})`);
    d.getRange(r, 4).setFormula(`=SUMIFS(${T}!$E:$E,${T}!$D:$D,"Expense",${range})`);
    d.getRange(r, 5).setFormula(`=C${r}-D${r}`);
    d.getRange(r, 6).setFormula(`=IF(C${r}=0,"",E${r}/C${r})`);
  });
  d.getRange('C45:E56').setNumberFormat(S.money);
  d.getRange('F45:F56').setNumberFormat('0%');
  d.getRange('B45:B56').setNumberFormat('@');
  d.setRowHeights(45, 12, 24);

  // Thin separators under each table row that has content
  d.getRange('B11:F40').setBorder(null, null, null, null, null, true, '#F1F3F5', solid);
  d.getRange('H11:I18').setBorder(null, null, null, null, null, true, '#F1F3F5', solid);
  d.getRange('H22:I40').setBorder(null, null, null, null, null, true, '#F1F3F5', solid);
  d.getRange('B45:F56').setBorder(null, null, null, null, null, true, '#F1F3F5', solid);

  d.setConditionalFormatRules([
    // negative "Left" and "Left over" in red
    SpreadsheetApp.newConditionalFormatRule().whenNumberLessThan(0).setFontColor(S.red)
      .setRanges([d.getRange('E11:E40'), d.getRange('E45:E56'), d.getRange('F6:G6'), d.getRange('F45:F56')]).build(),
    // highlight the month that is selected at the top
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$B45=$I$3').setBackground(S.accentSoft).setBold(true)
      .setRanges([d.getRange('B45:F56')]).build(),
    // hide the empty rows' separators by greying out nothing; keep "no budget" text faint
  ]);

  // Charts: monthly bars next to the month table, spending donut below it.
  d.insertChart(d.newChart().setChartType(Charts.ChartType.COLUMN)
    .addRange(d.getRange('B44:D56')).setNumHeaders(1)
    .setPosition(43, 7, 0, 0)
    .setOption('title', 'Income and spending')
    .setOption('titleTextStyle', { color: S.ink, fontSize: 12, bold: true })
    .setOption('colors', [S.green, '#F97316'])
    .setOption('legend', { position: 'top', alignment: 'end', textStyle: { color: S.muted, fontSize: 10 } })
    .setOption('vAxis', { format: 'short', gridlines: { color: '#F1F3F5' }, textStyle: { color: S.faint, fontSize: 9 } })
    .setOption('hAxis', { textStyle: { color: S.faint, fontSize: 9 } })
    .setOption('backgroundColor', '#FFFFFF').setOption('chartArea', { width: '85%', height: '70%' })
    .setOption('width', 380).setOption('height', 300).build());
  d.insertChart(d.newChart().setChartType(Charts.ChartType.PIE)
    .addRange(d.getRange('B11:B40')).addRange(d.getRange('D11:D40'))
    .setPosition(59, 2, 0, 0)
    .setOption('title', 'Where the money went')
    .setOption('titleTextStyle', { color: S.ink, fontSize: 12, bold: true })
    .setOption('pieHole', 0.55).setOption('pieSliceText', 'none')
    .setOption('colors', ['#2F5BEA', '#F97316', '#16A34A', '#A855F7', '#F59E0B', '#06B6D4', '#EF4444', '#64748B', '#EC4899', '#84CC16'])
    .setOption('legend', { position: 'right', textStyle: { color: S.text, fontSize: 10 } })
    .setOption('width', 600).setOption('height', 300).build());

  d.setFrozenRows(0);
  ss.setActiveSheet(d);
  ss.moveActiveSheet(1);
}


// ======= SHEET ACCESS =======
function budgetSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('BUDGET_SHEET_ID');
  if (!id) throw new Error('Budget sheet not set up yet. Run setupBudget() once in the Apps Script editor.');
  return SpreadsheetApp.openById(id);
}

/** Categories from the sheet (so your edits there take effect), cached for 10 minutes. */
function budgetCategories_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('budget:cats');
  if (cached) return JSON.parse(cached);
  const rows = budgetSheet_().getSheetByName(BUDGET.cats).getDataRange().getValues().slice(1)
    .filter(r => r[0] && r[1])
    .map(r => ({ type: String(r[0]), name: String(r[1]).trim(), budget: Number(r[2]) || 0, hint: String(r[3] || '') }));
  cache.put('budget:cats', JSON.stringify(rows), 10 * 60);
  return rows;
}

/** All transactions as objects. Fine for many thousands of rows. */
function readTransactions_() {
  const sh = budgetSheet_().getSheetByName(BUDGET.tx);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, BUDGET.headers.length).getValues().map(r => ({
    id: String(r[0]),
    date: r[1] instanceof Date ? Utilities.formatDate(r[1], TZ, 'yyyy-MM-dd') : String(r[1]),
    time: String(r[2] || ''),
    type: String(r[3]),
    amount: Number(r[4]) || 0,
    category: String(r[5]),
    description: String(r[6] || ''),
    clinic: String(r[7] || ''),
    note: String(r[8] || ''),
    ref: String(r[10] || ''),
  }));
}

/** How you've used each category lately, plus every clinic name used so far. Teaches the AI your habits. */
function budgetHabits_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('budget:habits');
  if (cached) return JSON.parse(cached);
  const rows = readTransactions_().slice(-400);
  const byCat = {};
  rows.forEach(t => {
    const key = `${t.type}/${t.category}`;
    byCat[key] = byCat[key] || new Set();
    if (byCat[key].size < 12 && t.description) byCat[key].add(t.description);
  });
  const examples = Object.entries(byCat).map(([k, set]) => `${k}: ${[...set].join(' | ')}`).join('\n') || '(no history yet)';
  const clinics = [...new Set([...KNOWN_PAYERS, ...readTransactions_().map(t => t.clinic).filter(Boolean)])];
  const result = { examples, clinics };
  cache.put('budget:habits', JSON.stringify(result), 30 * 60);
  return result;
}


// ======= SAVE / UNDO / CHANGE =======
/** Appends rows and returns them with their new IDs. Skips slips already saved (same Ref, or same date+time+amount). */
function saveTransactions_(items, source) {
  return withLock_(() => {
    const sh = budgetSheet_().getSheetByName(BUDGET.tx);
    const existing = readTransactions_();
    const saved = [], duplicates = [];
    items.forEach(t => {
      const dup = existing.some(e =>
        (t.ref && e.ref && e.ref === t.ref) ||
        (t.time && e.date === t.date && e.time === t.time && Math.abs(e.amount - t.amount) < 0.005 && e.type === t.type));
      if (dup) return duplicates.push(t);
      if (t.newCategory) t.newCategory = ensureCategory_(t.type, t.category, t.description);
      const row = Object.assign({ id: Utilities.getUuid().slice(0, 8) }, t);
      sh.appendRow([
        row.id, keyToDate_(row.date), row.time || '', row.type, row.amount, row.category,
        row.description || '', row.clinic || '', row.note || '', source, row.ref || '', new Date(),
      ]);
      // appendRow writes the date at Bangkok midnight; make sure the cell keeps date-only formatting
      saved.push(row);
    });
    CacheService.getScriptCache().remove('budget:habits');
    return { saved, duplicates };
  });
}

function findRow_(sh, id) {
  const hit = sh.getRange(2, BUDGET.col.id, Math.max(sh.getLastRow() - 1, 1), 1)
    .createTextFinder(id).matchEntireCell(true).findNext();
  return hit ? hit.getRow() : null;
}

function deleteTransactions_(ids) {
  return withLock_(() => {
    const sh = budgetSheet_().getSheetByName(BUDGET.tx);
    let n = 0;
    ids.forEach(id => {
      const row = findRow_(sh, id);
      if (row) { sh.deleteRow(row); n++; }
    });
    CacheService.getScriptCache().remove('budget:habits');
    return n;
  });
}

function setTransactionCategory_(id, category) {
  return withLock_(() => {
    const sh = budgetSheet_().getSheetByName(BUDGET.tx);
    const row = findRow_(sh, id);
    if (!row) return null;
    sh.getRange(row, BUDGET.col.category).setValue(category);
    CacheService.getScriptCache().remove('budget:habits');
    const v = sh.getRange(row, 1, 1, BUDGET.headers.length).getValues()[0];
    return {
      id, date: Utilities.formatDate(v[1], TZ, 'yyyy-MM-dd'), time: String(v[2] || ''), type: v[3], amount: Number(v[4]),
      category: v[5], description: v[6], clinic: v[7], note: v[8],
    };
  });
}


// ======= AI: TEXT OR PHOTO → TRANSACTIONS =======
function moneyRules_() {
  const cats = budgetCategories_();
  const habits = budgetHabits_();
  const list = type => cats.filter(c => c.type === type).map(c => `- ${c.name}: ${c.hint}`).join('\n');
  return [
    `You record my income and expenses (${PROFILE.currency}) for my budget sheet. About me: ${PROFILE.about}`,
    'description: a short, clean name for what it was (e.g. "Cafe Amazon", "Grab to office", "ค่าไฟ MEA"). Fix typos and tidy my wording; you do not have to copy my message.',
    '',
    'Expense categories:', list('Expense'),
    '',
    'Income categories:', list('Income'),
    '',
    'How I have categorised things before (follow these habits):', habits.examples,
    '',
    `Payers I have used (employers, clients): ${habits.clinics.join(', ') || 'none yet'}.`,
    'clinic: who paid me, only for income from work (employer or client). ALWAYS check the payers above first: if it is the same payer written differently',
    '(typo, Thai vs English, full name vs short), use that exact existing name.',
    'Only if it is clearly a different payer (e.g. a new client), write a short clear name for it. For anything that is not work income, clinic is null.',
    '',
    'Rules:',
    '- type "Expense" when I paid or transferred money out; "Income" when I received money.',
    '- category: ALWAYS pick an existing category for that type when one reasonably fits (use the hints and my past habits).',
    '  Only when none fits at all, create a new short category name in Title Case (e.g. "Pets", "Education") and set newCategory true.',
    '  Never make a new category that is a synonym or sub-type of an existing one (e.g. coffee is Food, Uber is Transportation).',
    '- description: the shop, merchant, person or item in a few words (keep Thai words in Thai). Never use my own name as the description.',
    '- amount: the total actually paid or received, as a positive number, after discounts and including VAT and service charge.',
    '- date yyyy-MM-dd and time HH:mm (24 h). Use the date and time printed on a slip or receipt; Thai Buddhist years (2569) minus 543.',
    '  For text without a date, use today; "yesterday" etc. are relative to now. time is null if unknown.',
    '- ref: the transaction or reference number printed on a bank slip, else null.',
    '- note: anything useful that does not fit (e.g. "split with a friend", "foreign currency: 12 USD"), else null.',
  ].join('\n');
}

function txSchema_() {
  const cats = budgetCategories_();
  const nullable = type => ({ type: [type, 'null'] });
  return {
    type: 'object', additionalProperties: false,
    required: ['type', 'amount', 'category', 'newCategory', 'description', 'date', 'time', 'clinic', 'ref', 'note'],
    properties: {
      type: { type: 'string', enum: ['Expense', 'Income'] },
      amount: { type: 'number' },
      category: { type: 'string' },
      newCategory: { type: 'boolean' },
      description: { type: 'string' },
      date: { type: 'string' },
      time: nullable('string'),
      clinic: nullable('string'),
      ref: nullable('string'),
      note: nullable('string'),
    },
  };
}

/** Text like "coffee 65" → transactions (can be several: "lunch 120, grab 89"). */
function parseMoneyText_(text, history) {
  const raw = AI_GPT([
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
    '', 'Recent conversation:', historyText_(history),
    '', `Message: ${text}`,
  ].join('\n'), {
    system: moneyRules_() + '\n\nReturn every income or expense in the message in "items" (usually one). A number in the message is the amount in baht, however small ("coffee 1" = ฿1, "grab 45" = ฿45); ' +
      'do not read it as a quantity unless a price is also given ("2 coffees 130" = ฿130). ' +
      'Only if there is no number at all, return no items and ask for the amount in "question".',
    model: cheapModel_(), cache: false, throwOnError: true, maxOutputTokens: 1200,
    jsonSchema: {
      type: 'object', additionalProperties: false, required: ['items', 'question'],
      properties: { items: { type: 'array', items: txSchema_() }, question: { type: ['string', 'null'] } },
    },
  });
  const json = parseJson_(raw);
  return { items: normalizeTransactions_(json.items), question: json.question ? String(json.question) : null };
}

// ======= MATCHING: existing categories and clinics first =======
/** Lowercase, no spaces or punctuation, common words removed: "All About Teeth - Ladprao" → "aatladprao". */
function normName_(s) {
  return String(s || '').toLowerCase()
    .replace(/\b(co|ltd|company|the|branch|สาขา|บริษัท|จำกัด)\b/g, '')
    .replace(/[^a-z0-9\u0E00-\u0E7F]/g, '');
}

/** 0–1 similarity from edit distance. */
function similarity_(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

/** Singular form so "Utilities" = "Utility", "Gadgets" = "Gadget". */
function singular_(w) {
  return w.length > 4 ? w.replace(/ies$/, 'y').replace(/([^su])s$/, '$1') : w;
}

/**
 * Closest existing name if it is near enough, else null. Each name may come with other spellings
 * (aliases) and is also split on "/" so "Health" matches "Health/medical".
 */
function closestName_(value, names, threshold, aliases = {}) {
  const v = singular_(normName_(value));
  if (!v) return null;
  let best = null, score = 0;
  names.forEach(name => {
    const forms = [name, ...String(name).split('/'), ...(aliases[name] || [])].map(f => singular_(normName_(f))).filter(Boolean);
    forms.forEach(n => {
      let s = similarity_(v, n);
      if (n.length >= 4 && v.length >= 4 && (v.includes(n) || n.includes(v))) s = Math.max(s, 0.9);
      if (s > score) { score = s; best = name; }
    });
  });
  return score >= threshold ? best : null;
}

/** An existing category whenever it is the same or nearly the same name; otherwise a new one (added on save). */
function matchCategory_(value, names) {
  const raw = String(value || '').trim();
  // Category hints count as other spellings: "Clothes" is in the Clothing hint, "Electricity" in Utilities.
  const hints = {};
  try {
    budgetCategories_().forEach(c => {
      if (names.includes(c.name)) hints[c.name] = c.hint.split(/[,;()]/).map(x => x.trim()).filter(x => x && x.split(' ').length <= 2);
    });
  } catch (e) { /* sheet not ready: names only */ }
  const hit = closestName_(raw, names, 0.8, hints);
  if (hit) return { name: hit, isNew: false };
  const clean = raw.replace(/[^\p{L}\p{N} &/-]/gu, '').trim().slice(0, 30);
  if (!clean) return { name: names.includes('Other') ? 'Other' : names[0], isNew: false };
  return { name: clean.charAt(0).toUpperCase() + clean.slice(1), isNew: true };
}

/** Same payer spelled differently ("acme co", "Acme Ltd.") → the existing name; a real new payer keeps its own name. */
function matchClinic_(value) {
  const clinics = budgetHabits_().clinics;
  return closestName_(value, clinics, 0.75, PAYER_ALIASES) || value;
}

/** Adds a category row the first time the bot uses a new one, so it shows on the dashboard and as a button. */
function ensureCategory_(type, name, example) {
  const sh = budgetSheet_().getSheetByName(BUDGET.cats);
  const exists = sh.getDataRange().getValues().slice(1).some(r => r[0] === type && String(r[1]).trim() === name);
  if (exists) return false;
  sh.appendRow([type, name, 0, `Added by the bot for "${example}". Edit the hint or budget, or rename it.`]);
  CacheService.getScriptCache().remove('budget:cats');
  return true;
}

/** Checks each AI item so nothing broken reaches the sheet. */
function normalizeTransactions_(items) {
  const cats = budgetCategories_();
  return (Array.isArray(items) ? items : []).slice(0, BUDGET.maxPerPhoto).map(t => {
    const type = t.type === 'Income' ? 'Income' : 'Expense';
    const amount = Math.round(Math.abs(Number(t.amount)) * 100) / 100;
    if (!amount || amount > 10000000) return null;
    const names = cats.filter(c => c.type === type).map(c => c.name);
    const category = matchCategory_(t.category, names);
    const dm = String(t.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    let date = dm && makeKey_(+dm[1], +dm[2], +dm[3]);
    if (!date || date > addDays_(todayKey_(), 1)) date = todayKey_(); // no future-dated spending
    const tm = String(t.time || '').match(/^([01]?\d|2[0-3]):([0-5]\d)/);
    return {
      type, amount, date,
      time: tm ? `${tm[1].padStart(2, '0')}:${tm[2]}` : '',
      category: category.name,
      newCategory: category.isNew,
      description: String(t.description || '').trim().slice(0, 120) || (type === 'Income' ? 'Income' : 'Expense'),
      clinic: type === 'Income' && t.clinic ? matchClinic_(String(t.clinic).trim().slice(0, 60)) : '',
      ref: t.ref ? String(t.ref).trim().slice(0, 60) : '',
      note: t.note ? String(t.note).trim().slice(0, 200) : '',
    };
  }).filter(Boolean);
}


// ======= LINE HANDLERS =======
function handleMoneyRecord_(event, text, history) {
  const userId = event.source?.userId;
  let parsed;
  try {
    parsed = parseMoneyText_(text, history);
  } catch (err) {
    alertOwner_('Budget', err);
    respond_(event, [textMessage_("Sorry, I couldn't save that. Try e.g. 'coffee 65' or 'salary 45000'.", true)]);
    return;
  }
  if (!parsed.items.length) {
    const q = parsed.question || 'How much was it?';
    respond_(event, [textMessage_(q, true)]);
    return saveMemory_(userId, history, text, q);
  }
  const result = saveTransactions_(parsed.items, 'text');
  respond_(event, [moneySavedMessage_(result)]);
  saveMemory_(userId, history, text, moneyMemo_(result));
}

/** Called by the photo handler when the photo is a receipt, bill or bank slip. */
function saveMoneyFromPhoto_(event, items, note) {
  const result = saveTransactions_(items, 'photo');
  respond_(event, [moneySavedMessage_(result, note)]);
  const userId = event.source?.userId;
  saveMemory_(userId, loadMemory_(userId), '(sent a photo)', moneyMemo_(result));
}

function moneyMemo_(result) {
  return 'Saved: ' + result.saved.map(t => `${t.type} ${t.amount} ${t.category} ${t.description} (${t.date})`).join('; ') +
    (result.duplicates.length ? `; skipped ${result.duplicates.length} already saved` : '');
}

/** Buttons: "mn:undo:<id>.<id>" (removes at once), "mn:edit:<id>" and "mn:cat:<id>:<Category>". */
function handleMoneyPostback_(event) {
  const [, action, ids, ...rest] = String(event.postback.data).split(':');
  try {
    if (action === 'undo' || action === 'del') { // removes right away, no second question
      const items = ids.split('.').map(getTransaction_).filter(Boolean);
      const n = deleteTransactions_(ids.split('.'));
      if (!n) return replyMessage_(event.replyToken, [reminderCard_({ kind: 'muted', label: 'Budget', title: 'Already removed.' })]);
      const total = items.reduce((s, t) => s + t.amount * (t.type === 'Income' ? 1 : -1), 0);
      return replyMessage_(event.replyToken, [reminderCard_({
        kind: 'remove', label: n === 1 ? (items[0].type === 'Income' ? 'Income removed' : 'Expense removed') : `${n} items removed`,
        title: n === 1 ? `${baht_(items[0].amount)} · ${items[0].description}` : `${total >= 0 ? '+' : '−'}${baht_(Math.abs(total))} in total`,
        note: n === 1 ? `${items[0].category} · ${Utilities.formatDate(keyToDate_(items[0].date), TZ, 'EEE d MMM yyyy')}` : 'Removed from your budget sheet.',
      })]);
    }
    if (action === 'edit') {
      // The keyboard is already open on the phone; the next message is read as the new version (Actions.gs).
      setPendingEdit_(event, { kind: 'money', id: ids });
      return;
    }
    if (action === 'cat') {
      const row = setTransactionCategory_(ids, rest.join(':'));
      if (!row) return replyMessage_(event.replyToken, [textMessage_('That item is no longer in your budget.', true)]);
      return replyMessage_(event.replyToken, [moneySavedMessage_({ saved: [row], duplicates: [] }, null, 'Category changed')]);
    }
  } catch (err) {
    alertOwner_('Budget', err);
    replyMessage_(event.replyToken, [textMessage_("Couldn't update the budget sheet. Please try again.", true)]);
  }
}


// ======= EDIT BY TYPING =======
/** What the keyboard is pre-filled with: "Cafe Amazon 65 · Food · 9 Dec 2026, 14:02 · Acme · note". */
function editText_(t) {
  const date = Utilities.formatDate(keyToDate_(t.date), TZ, 'd MMM yyyy') + (t.time ? ', ' + t.time : '');
  return [`${t.description} ${t.amount}`, t.category, date, t.clinic, t.note].filter(Boolean).join(' · ').slice(0, 300);
}

function getTransaction_(id) {
  return readTransactions_().find(t => t.id === id) || null;
}

/**
 * You tapped Edit on a budget card, then sent this message (see handlePendingEdit_ in Actions.gs).
 * Returns true when it handled the message, false when it's clearly something else.
 */
function editMoneyByText_(event, text, id) {
  const userId = event.source?.userId;

  const current = getTransaction_(id);
  if (!current) {
    respond_(event, [textMessage_('That item is no longer in your budget.', true)]);
    return true;
  }

  let json;
  try {
    const raw = AI_GPT([
      `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
      '', 'Saved item:', JSON.stringify(current),
      '', 'It was shown to me as: ' + editText_(current),
      '', `My message: ${text}`,
    ].join('\n'), {
      system: moneyRules_() + '\n\nEdit mode: my message is usually the shown text with some parts changed, or a short instruction ' +
        '("amount 75", "it was Transportation", "add note: split with a friend"). Return the full item after the change: keep every ' +
        'field I did not change exactly as saved. Set isEdit false only if the message is clearly something else (a new question or a new expense).',
      model: cheapModel_(), cache: false, throwOnError: true, maxOutputTokens: 800,
      jsonSchema: {
        type: 'object', additionalProperties: false, required: ['isEdit', 'item'],
        properties: { isEdit: { type: 'boolean' }, item: txSchema_() },
      },
    });
    json = parseJson_(raw);
  } catch (err) {
    alertOwner_('Budget edit', err);
    respond_(event, [textMessage_("Sorry, I couldn't apply that edit. Tap Edit again and try once more.", true)]);
    return true;
  }
  if (!json.isEdit) return false;

  const [item] = normalizeTransactions_([json.item]);
  if (!item) {
    respond_(event, [textMessage_("That edit didn't have a valid amount, so nothing changed.", true)]);
    return true;
  }
  const updated = updateTransaction_(id, item);
  respond_(event, [moneySavedMessage_({ saved: [updated], duplicates: [] }, null, 'Updated')]);
  saveMemory_(userId, loadMemory_(userId), text, `Edited budget item: ${updated.amount} ${updated.category} ${updated.description}`);
  return true;
}

/** Rewrites the editable columns of one row; keeps its ID, source, ref and added-at time. */
function updateTransaction_(id, t) {
  return withLock_(() => {
    if (t.newCategory) t.newCategory = ensureCategory_(t.type, t.category, t.description);
    const sh = budgetSheet_().getSheetByName(BUDGET.tx);
    const row = findRow_(sh, id);
    if (!row) throw new Error('Row not found for ' + id);
    sh.getRange(row, BUDGET.col.date, 1, 8).setValues([[
      keyToDate_(t.date), t.time || '', t.type, t.amount, t.category, t.description || '', t.clinic || '', t.note || '',
    ]]);
    CacheService.getScriptCache().remove('budget:habits');
    return Object.assign({ id }, t);
  });
}


// ======= CARDS =======
const baht_ = n => '฿' + Number(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

/** Category total for the month of `dateKey`, for the "Food this month" line. */
function monthCategoryTotal_(type, category, dateKey) {
  const month = dateKey.slice(0, 7);
  return readTransactions_().filter(t => t.type === type && t.category === category && t.date.slice(0, 7) === month)
    .reduce((s, t) => s + t.amount, 0);
}

function moneySavedMessage_(result, note, labelOverride) {
  const { saved, duplicates } = result;
  if (!saved.length) {
    return reminderCard_({ kind: 'money', label: 'Budget', title: 'Already saved',
      note: duplicates.map(t => `${baht_(t.amount)} · ${t.description} · ${t.date}`).join('\n') || null });
  }
  if (saved.length === 1) return moneySingleCard_(saved[0], duplicates, labelOverride);

  // Several items (e.g. a photo with more than one slip): one list card, Undo removes them all.
  const rows = [];
  saved.forEach((t, i) => {
    if (i > 0) rows.push({ type: 'separator', margin: 'md', color: THEME.line });
    rows.push({
      type: 'box', layout: 'horizontal', spacing: 'md', margin: i > 0 ? 'md' : 'none',
      contents: [
        { type: 'box', layout: 'vertical', flex: 1, contents: [
          { type: 'text', text: t.description, size: 'sm', color: THEME.ink, wrap: true },
          { type: 'text', text: `${t.category} · ${shortDate_(t.date)}`, size: 'xs', color: THEME.muted, margin: 'xs' },
        ] },
        { type: 'text', text: (t.type === 'Income' ? '+' : '') + baht_(t.amount), size: 'sm', weight: 'bold', flex: 0,
          color: t.type === 'Income' ? '#16A34A' : THEME.ink },
      ],
    });
  });
  const total = saved.reduce((s, t) => s + (t.type === 'Income' ? t.amount : -t.amount), 0);
  const body = [
    ...cardHead_({ kind: total >= 0 ? 'income' : 'expense', label: `Saved ${saved.length} items`, title: baht_(Math.abs(total)) + (total >= 0 ? ' in' : ' out') }),
    { type: 'box', layout: 'vertical', margin: 'xl', contents: rows },
  ];
  if (duplicates.length) body.push({ type: 'text', text: `Skipped ${duplicates.length} already saved.`, size: 'xxs', color: THEME.faint, margin: 'lg' });
  if (note) body.push({ type: 'text', text: note, size: 'xs', color: THEME.muted, wrap: true, margin: 'md' });
  return {
    type: 'flex', altText: `Saved ${saved.length} items`, quickReply: QUICK_REPLY,
    contents: {
      type: 'bubble', size: 'kilo',
      body: Object.assign({ type: 'box', layout: 'vertical', paddingAll: '20px', contents: body },
        budgetSheetUrl_() ? { action: { type: 'uri', label: 'Open budget sheet', uri: budgetSheetUrl_() } } : {}),
      footer: { type: 'box', layout: 'horizontal', paddingAll: '12px', paddingTop: '0px', contents: [
        { type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: 'Undo all', data: `mn:undo:${saved.map(t => t.id).join('.')}`, displayText: 'Undo' } }] },
    },
  };
}

/** Tap a budget card to open the budget sheet. */
function budgetSheetUrl_() {
  const id = PropertiesService.getScriptProperties().getProperty('BUDGET_SHEET_ID');
  return id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : null;
}

function moneySingleCard_(t, duplicates, labelOverride) {
  const isIncome = t.type === 'Income';
  const field = (label, value, color) => fieldRow_(label, value, color, { margin: 'md' });

  const body = [
    ...cardHead_({ kind: isIncome ? 'income' : 'expense', label: labelOverride || (isIncome ? 'Income saved' : 'Expense saved'),
      title: (isIncome ? '+' : '') + baht_(t.amount), subtitle: t.description }),
    { type: 'box', layout: 'vertical', margin: 'lg', contents: [
      field('Category', t.category + (t.newCategory ? ' (new)' : '')),
      field('Date', `${Utilities.formatDate(keyToDate_(t.date), TZ, 'EEE d MMM yyyy')}${t.time ? ', ' + t.time.replace(/^0/, '') : ''}`),
      ...(t.clinic ? [field('Payer', t.clinic)] : []),
      ...(t.note ? [field('Note', t.note)] : []),
    ] },
  ];

  // Month so far: one small line ("December · ฿1,932 of ฿10,000") and a thin bar when there is a budget.
  try {
    const cat = budgetCategories_().find(c => c.type === t.type && c.name === t.category);
    const sum = monthCategoryTotal_(t.type, t.category, t.date);
    const month = Utilities.formatDate(keyToDate_(t.date), TZ, 'MMM'); // "Dec": leaves room for "฿10,420 / ฿10,000"
    const whole = n => baht_(Math.round(n));
    const hasBudget = Boolean(cat && cat.budget); // income: the Budget column works as a monthly target
    const over = hasBudget && !isIncome && sum > cat.budget;
    const block = { type: 'box', layout: 'vertical', margin: 'xl', spacing: 'sm', contents: [
      { type: 'box', layout: 'horizontal', contents: [
        { type: 'text', text: `${month} so far`, size: 'xs', color: THEME.muted, flex: 0 },
        { type: 'text', text: hasBudget ? `${whole(sum)} / ${whole(cat.budget)}` : whole(sum), size: 'xs',
          color: over ? THEME.redday : THEME.text, align: 'end' },
      ] },
    ] };
    if (hasBudget) {
      const pct = Math.max(2, Math.min(100, Math.round(sum / cat.budget * 100)));
      block.contents.push({ type: 'box', layout: 'vertical', height: '4px', cornerRadius: '2px', backgroundColor: THEME.track, contents: [
        { type: 'box', layout: 'vertical', width: pct + '%', height: '4px', cornerRadius: '2px',
          backgroundColor: over ? THEME.redday : (isIncome ? CARD_KINDS.income.color : CARD_KINDS.expense.color), contents: [] }] });
    }
    body.push(block);
  } catch (err) {
    console.warn('Month total failed:', err);
  }
  if (duplicates && duplicates.length) body.push({ type: 'text', text: `Skipped ${duplicates.length} already saved.`, size: 'xxs', color: THEME.faint, margin: 'md' });

  // Quick-reply chips to fix the category in one tap.
  const others = budgetCategories_().filter(c => c.type === t.type && c.name !== t.category).slice(0, 12);
  const chips = others.map(c => ({
    type: 'action', action: { type: 'postback', label: c.name.slice(0, 20), data: `mn:cat:${t.id}:${c.name}`, displayText: `Change to ${c.name}` },
  }));

  return {
    type: 'flex',
    altText: `${isIncome ? 'Income' : 'Expense'} saved: ${baht_(t.amount)} ${t.description} (${t.category})`.slice(0, 400),
    quickReply: { items: chips.length ? chips : QUICK_REPLY.items },
    contents: {
      type: 'bubble', size: 'kilo',
      body: Object.assign({ type: 'box', layout: 'vertical', paddingAll: '20px', contents: body },
        budgetSheetUrl_() ? { action: { type: 'uri', label: 'Open budget sheet', uri: budgetSheetUrl_() } } : {}),
      footer: { type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '12px', paddingTop: '0px', contents: [
        // Edit opens the keyboard with the item already typed in; change it and send.
        { type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: 'Edit', data: `mn:edit:${t.id}`, inputOption: 'openKeyboard', fillInText: editText_(t) } },
        { type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: 'Undo', data: `mn:undo:${t.id}`, displayText: 'Undo' } }] },
    },
  };
}


// ======= QUESTIONS ABOUT MONEY =======
/** "how much did I spend on food this month?" → answer card built from the sheet. */
function answerMoneyQuestion_(text, route, history) {
  const start = route.start || todayKey_().slice(0, 8) + '01';
  const end = route.end || todayKey_();
  const rows = readTransactions_().filter(t => t.date >= start && t.date <= end);
  const sum = (arr) => arr.reduce((s, t) => s + t.amount, 0);
  const byKey = (type, key) => {
    const m = {};
    rows.filter(t => t.type === type).forEach(t => { const k = t[key] || '(none)'; m[k] = (m[k] || 0) + t.amount; });
    return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v.toFixed(2)}`).join('; ') || 'none';
  };
  const budgets = budgetCategories_().filter(c => c.type === 'Expense' && c.budget).map(c => `${c.name} ${c.budget}`).join('; ');

  const data = [
    `Period: ${start} to ${end} (${rows.length} records)`,
    `Total income: ${sum(rows.filter(t => t.type === 'Income')).toFixed(2)}`,
    `Total expense: ${sum(rows.filter(t => t.type === 'Expense')).toFixed(2)}`,
    `Expense by category: ${byKey('Expense', 'category')}`,
    `Income by category: ${byKey('Income', 'category')}`,
    `Income by payer: ${byKey('Income', 'clinic')}`,
    `Monthly budgets: ${budgets}`,
    '',
    'Records (date | type | amount | category | description | payer):',
    ...rows.slice(-150).map(t => `${t.date} | ${t.type} | ${t.amount} | ${t.category} | ${t.description} | ${t.clinic}`),
  ].join('\n');

  const system = [
    `You are ${BOT_NAME}, my assistant on LINE. Answer my question about my own income and spending in ${PROFILE.currency},`,
    'using only the budget data given. Do the maths carefully. Amounts use the ฿ sign and thousands separators.',
    'If the data does not cover the question, say so.',
    ...ANSWER_FORMAT,
  ].join('\n');
  const prompt = [`Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')}`, '', 'Recent conversation:', historyText_(history),
    '', data, '', `Question: ${text}`].join('\n');
  const raw = AI_GPT(prompt, { system, cache: false, throwOnError: true, maxOutputTokens: 2000, jsonSchema: ANSWER_SCHEMA_() });
  return cleanAnswer_(parseJson_(raw));
}


// ======= MANUAL TEST =======
function testBudget() {
  console.log(JSON.stringify(parseMoneyText_('coffee 65', []), null, 2));
  console.log(JSON.stringify(parseMoneyText_('salary 45000', []), null, 2));
  console.log(JSON.stringify(parseMoneyText_('งานฟรีแลนซ์ลูกค้าใหม่ Acme ได้ 8500', []), null, 2));
  console.log('Nothing was saved. Open the sheet: ' + budgetSheet_().getUrl());
}
