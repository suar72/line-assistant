/**
 * BudgetData.gs — the server side of the budget page with a dashboard (BudgetPage.html). ADD-ON: needs Settings.gs, changes no other file.
 *
 * Open: send "dashboard" (or "budget page", "แดชบอร์ด") to the bot in LINE, or run budgetLink() in the editor.
 * It uses the same private key as the settings page. Remove: delete BudgetData.gs and BudgetPage.html.
 *
 * Reads and writes the same budget sheet the bot uses (Transactions and Categories tabs), through Budget.gs's
 * own functions, so the sheet's dashboard, the bot's answers and this page always agree.
 * Every name here starts with "bp" or "budget…Page", so nothing clashes with Budget.gs.
 */

/** Run this in the editor: it logs your private link to the budget page. */
function budgetLink() {
  const base = stgWebAppUrl_();
  if (!base) { console.log('No web app address found. Run settingsLink() first.'); return ''; }
  const url = `${base}?page=budget&key=${encodeURIComponent(stgKey_())}`;
  console.log(`Your budget page (keep it private):\n${url}`);
  return url;
}

/** Everything the page needs. Transactions are sent as short arrays to keep the page fast. */
function budgetPageLoad(key) {
  stgGuard_(key);
  CacheService.getScriptCache().remove('budget:cats'); // the page always shows the sheet as it is now
  const cats = budgetCategories_();
  const tx = readTransactions_().map(t => [t.id, t.date, t.time, t.type, t.amount, t.category, t.description, t.clinic, t.note]);
  return {
    sign: (typeof PROFILE !== 'undefined' && PROFILE.currencySign) || '฿',
    today: todayKey_(),
    categories: cats,
    payers: typeof KNOWN_PAYERS !== 'undefined' ? KNOWN_PAYERS : [],
    tx,
    sheetUrl: budgetSheetUrl_(),
    settingsUrl: `${stgWebAppUrl_()}?page=settings&key=${encodeURIComponent(key)}`,
  };
}

/** Adds (no id) or updates one entry. Returns it as the page stores it. */
function budgetPageSaveTx(key, t) {
  stgGuard_(key);
  const clean = bpCleanTx_(t);
  if (t.id) {
    updateTransaction_(String(t.id), clean);
    return Object.assign({ id: String(t.id) }, clean);
  }
  const res = saveTransactions_([clean], 'page');
  if (!res.saved.length) throw new Error('This looks like an entry you already have (same date, time and amount).');
  return res.saved[0];
}

function budgetPageDeleteTx(key, id) {
  stgGuard_(key);
  const n = deleteTransactions_([String(id)]);
  if (!n) throw new Error('That entry was already deleted.');
  return true;
}

/** Replaces the Categories tab with the page's list. Entries keep their category names. */
function budgetPageSaveCategories(key, rows) {
  stgGuard_(key);
  const clean = (rows || [])
    .map(r => [r.type === 'Income' ? 'Income' : 'Expense', String(r.name || '').trim(), Math.max(0, Number(r.budget) || 0), String(r.hint || '').trim()])
    .filter(r => r[1]);
  const names = clean.map(r => r[0] + ':' + r[1].toLowerCase());
  if (new Set(names).size !== names.length) throw new Error('Two categories have the same name.');
  withLock_(() => {
    const sh = budgetSheet_().getSheetByName(BUDGET.cats);
    const last = sh.getLastRow();
    if (last > 1) sh.getRange(2, 1, last - 1, 4).clearContent();
    if (clean.length) sh.getRange(2, 1, clean.length, 4).setValues(clean);
  });
  CacheService.getScriptCache().remove('budget:cats');
  return budgetCategories_();
}

function bpCleanTx_(t) {
  const date = String(t.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Pick a date.');
  const amount = Math.round(Number(t.amount) * 100) / 100;
  if (!(amount > 0)) throw new Error('Enter an amount above 0.');
  const type = t.type === 'Income' ? 'Income' : 'Expense';
  const category = String(t.category || '').trim();
  if (!category) throw new Error('Pick a category.');
  const known = budgetCategories_().some(c => c.type === type && c.name === category);
  return {
    date, time: /^\d{1,2}:\d{2}$/.test(String(t.time || '')) ? String(t.time) : '', type, amount, category,
    description: String(t.description || '').trim().slice(0, 200), clinic: String(t.clinic || '').trim().slice(0, 80),
    note: String(t.note || '').trim().slice(0, 300), newCategory: !known,
  };
}
