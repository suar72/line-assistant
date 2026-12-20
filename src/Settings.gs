/**
 * Settings.gs — an optional settings page for the bot. ADD-ON: it needs no changes to any other file.
 *
 * Install: add this file and SettingsPage.html, save, deploy a new version.
 * Open:    run settingsLink() here in the editor and open the link it logs (bookmark it on your phone).
 * Remove:  delete both files. The bot goes back to Config.gs exactly as before.
 *
 * How it works: values saved on the page are kept in Script Properties (CFG_…). Each time the bot runs,
 * this file copies them into the settings objects from Config.gs (calendars, places, rules…).
 * It never throws: if anything is wrong, the bot simply runs with Config.gs as it is.
 *
 * Every name in this file starts with "stg" or "settings", so it can't clash with the bot's own functions.
 */

// Run once each time the bot starts. Safe even if Config.gs loads after this file (then nothing happens).
try { stgApply_(); } catch (e) { console.warn('Settings page values not applied:', e); }
// Lets you send "settings" in LINE to get the link. Works without editing LineSDK.gs: it wraps handleEvent.
// If this file happens to load before LineSDK.gs, the wrap is skipped and "settings" goes to the AI as before.
try { stgHookCommand_(); } catch (e) { console.warn('Settings command not added:', e); }
// Budget and file cards in LINE get a way into the pages. Same wrapping idea: if this file loads first, nothing changes.
try { stgHookCards_(); } catch (e) { console.warn('Page links on cards not added:', e); }


// ======= SAVED VALUES → CONFIG.GS OBJECTS =======
/** Copies saved values into Config.gs's objects and lists (in place, so no other file has to change). */
function stgApply_() {
  let props;
  try { props = PropertiesService.getScriptProperties().getProperties(); } catch (e) { return; }
  const saved = name => {
    const raw = props['CFG_' + name];
    if (raw == null) return undefined;
    try { return JSON.parse(raw); } catch (e) { console.warn(`Setting ${name} unreadable`); return undefined; }
  };
  const step = (name, fn) => {
    const v = saved(name);
    if (v === undefined) return;
    try { fn(v); } catch (e) { console.warn(`Setting ${name} not applied: ${e}`); }
  };
  const setObj = (target, src) => { Object.keys(target).forEach(k => delete target[k]); Object.assign(target, src); };
  const setList = (target, src) => { target.splice(0, target.length, ...src); };

  step('PROFILE', v => Object.assign(PROFILE, v));
  step('PERSONAL_RULES', v => setList(PERSONAL_RULES, v));
  step('CALENDARS', v => setObj(CALENDARS, v));
  step('CALENDAR_COLORS', v => setObj(CALENDAR_COLORS, v));
  step('CALENDAR_SHORT', v => setObj(CALENDAR_SHORT, v));
  step('CALENDAR_RULES', v => setList(CALENDAR_RULES, v));
  step('EVENT_FILTERS', v => setObj(EVENT_FILTERS, stgFilters_(v)));
  step('WORK_CALENDARS', v => setList(WORK_CALENDARS, v));
  step('PLACE_FOR_CALENDAR', v => setObj(PLACE_FOR_CALENDAR, v));
  step('CALENDAR_PLACE_WINS', v => setList(CALENDAR_PLACE_WINS, v));
  step('TRAVEL_SKIP_CALENDARS', v => setList(TRAVEL_SKIP_CALENDARS, v));
  step('PLACE_KINDS', v => setList(PLACE_KINDS, v.filter(s => String(s).trim()).map(stgRegex_)));
  step('PLACES', v => {
    setObj(PLACES, stgPlaces_(v));
    const home = PLACES.home && stgCoords_(PLACES.home.at);
    if (home) Object.assign(HOME, home);
  });
  const estimatesBefore = JSON.stringify(TRAVEL_ESTIMATES);
  step('TRAVEL_ESTIMATES', v => setObj(TRAVEL_ESTIMATES, v));
  step('KNOWN_PAYERS', v => setList(KNOWN_PAYERS, v));
  step('PAYER_ALIASES', v => setObj(PAYER_ALIASES, v));

  // Calendar descriptions and travel minutes also live in two text constants (CALENDAR_GUIDE, TRAVEL_TIMES)
  // that can't be changed from here, so changes are added as rules the AI reads after them.
  step('CALENDAR_ABOUT', v => {
    const before = stgGuide_();
    Object.keys(v).forEach(name => {
      const about = String(v[name] || '').trim();
      if (!about || about === before[name]) return;
      const line = `- '${name}' calendar: ${about} (this replaces any earlier description of '${name}').`;
      PERSONAL_RULES.push(line.slice(2));
      CALENDAR_RULES.push(line);
    });
  });
  if (JSON.stringify(TRAVEL_ESTIMATES) !== estimatesBefore) {
    try {
      const name = k => (PLACES[k] && PLACES[k].name) || k;
      const list = Object.keys(TRAVEL_ESTIMATES).map(p => { const [a, b] = p.split('-'); return `${name(a)} to ${name(b)} ${TRAVEL_ESTIMATES[p]} min`; });
      if (list.length) PERSONAL_RULES.push(`Driving estimates (these replace the travel time list): ${list.join('; ')}.`);
    } catch (e) { console.warn('Travel estimates note:', e); }
  }
}

/** { 'Alex': 'stay with alex' } → { 'Alex': title => title includes it } */
function stgFilters_(v) {
  const out = {};
  Object.keys(v || {}).forEach(cal => {
    const kw = String(v[cal] || '').trim().toLowerCase();
    if (kw) out[cal] = title => String(title).toLowerCase().includes(kw);
  });
  return out;
}

function stgPlaces_(v) {
  const out = {};
  Object.keys(v || {}).forEach(k => {
    const p = v[k];
    out[k] = { name: p.name, at: p.at, match: stgRegex_(p.match || p.name) };
    if (p.words && String(p.words).trim()) out[k].words = stgRegex_(p.words);
  });
  return out;
}

/** "gym, ยิม, smile seasons" → /\bgym\b|ยิม|smile\s*seasons/i. Short English words match whole words only. */
function stgRegex_(text) {
  const parts = String(text || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean).map(w => {
    let re = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    if (/^[a-z0-9 ]{1,4}$/i.test(w)) re = `\\b${re}\\b`;
    return re;
  });
  return new RegExp(parts.length ? parts.join('|') : '(?!)', 'i');
}

/** The reverse, to show a regex from Config.gs as editable words. */
function stgWords_(re) {
  if (!(re instanceof RegExp)) return String(re || '');
  return re.source.split('|').map(p => p
    .replace(/\\b/g, '').replace(/\\s\*/g, ' ').replace(/ \?/g, ' ').replace(/\\\.\?/g, '').replace(/\\(.)/g, '$1')
    .replace(/\?/g, '').trim()).filter(Boolean).join(', ');
}

function stgCoords_(at) {
  const m = String(at || '').match(/^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

/** CALENDAR_GUIDE text → { name: description } */
function stgGuide_() {
  const out = {};
  String(typeof CALENDAR_GUIDE === 'string' ? CALENDAR_GUIDE : '').split('\n').forEach(line => {
    const m = line.match(/^-\s*'(.+?)' calendar:\s*(.*)$/);
    if (m) out[m[1]] = m[2];
  });
  return out;
}


// ======= "settings" IN LINE =======
const STG_COMMAND = /^\s*(settings?|setup|ตั้งค่า)\s*$/i;
const STG_BUDGET_COMMAND = /^\s*(dashboard|budget\s*page|แดชบอร์ด|หน้างบ)\s*$/i;
const STG_FILES_COMMAND = /^\s*(files?\s*page|หน้าไฟล์)\s*$/i;

function stgHookCommand_() {
  if (typeof handleEvent !== 'function' || handleEvent._stg) return;
  const original = handleEvent;
  const wrapped = function (event) {
    if (stgCommand_(event)) return;
    return original.apply(this, arguments);
  };
  wrapped._stg = true;
  handleEvent = wrapped;
}

/** Replies with a button that opens the page. Only the owner gets it (doPost already drops everyone else). */
function stgCommand_(event) {
  const text = event && event.type === 'message' && event.message && event.message.type === 'text' ? event.message.text : '';
  const budget = STG_BUDGET_COMMAND.test(text) && typeof budgetLink === 'function';
  const files = STG_FILES_COMMAND.test(text) && typeof filesLink === 'function';
  if (!budget && !files && !STG_COMMAND.test(text)) return false;
  const reply = messages => replyMessage_(event.replyToken, messages);
  const owner = PropertiesService.getScriptProperties().getProperty('LINE_OWNER_USER_ID');
  if (!owner || event.source?.userId !== owner) {
    reply([{ type: 'text', text: 'Set LINE_OWNER_USER_ID first, so only you can open settings.' }]);
    return true;
  }
  const link = files ? filesLink() : budget ? budgetLink() : settingsLink();
  if (!link) {
    reply([{ type: 'text', text: 'I couldn\'t find the web app address. In Apps Script, run settingsLink() once.' }]);
    return true;
  }
  const url = link + '&openExternalBrowser=1';
  const label = files ? 'Open files' : budget ? 'Open budget' : 'Open settings';
  const blurb = (files ? 'Everything you saved, with search.' : budget ? 'Dashboard, entries and categories.'
    : 'Calendars, places, rules and keys.') + ' The link is private; don\'t forward it.';
  reply([{
    type: 'flex', altText: label,
    contents: { type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [
        { type: 'text', text: files ? 'Files' : budget ? 'Budget' : 'Settings', weight: 'bold', size: 'md' },
        { type: 'text', text: blurb, size: 'xs', color: '#6B7280', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', contents: [
        { type: 'button', style: 'primary', height: 'sm', action: { type: 'uri', label, uri: url } },
      ] } },
  }]);
  return true;
}


// ======= LINKS FROM LINE CARDS =======
/** A page's private address, opened in the phone's browser rather than LINE's. */
function stgPageUrl_(page) {
  const base = stgWebAppUrl_();
  return base ? `${base}?page=${page}&key=${encodeURIComponent(stgKey_())}&openExternalBrowser=1` : '';
}

function stgWrap_(name, after) {
  const fn = globalThis[name];
  if (typeof fn !== 'function' || fn._stg) return;
  const wrapped = function () {
    const out = fn.apply(this, arguments);
    try { after(out); } catch (e) { console.warn(`Page link on ${name}:`, e); }
    return out;
  };
  wrapped._stg = true;
  globalThis[name] = wrapped;
}

function stgHookCards_() {
  // Budget: tapping anywhere on a saved-money card opens the dashboard (the Edit/Undo buttons keep their own actions).
  const toDashboard = msg => {
    if (typeof budgetPageLoad !== 'function' || !msg || msg.type !== 'flex') return;
    const url = stgPageUrl_('budget');
    const b = msg.contents;
    if (!url || !b || b.type !== 'bubble' || !b.body) return;
    b.body.action = { type: 'uri', label: 'Open dashboard', uri: url };
  };
  stgWrap_('moneySingleCard_', toDashboard);
  stgWrap_('moneySavedMessage_', toDashboard);

  // Files: "Open" still opens the file in Google Drive; a small "All files" line opens the files page.
  stgWrap_('fileCard_', msg => {
    if (typeof filesPageLoad !== 'function' || !msg || msg.type !== 'flex') return;
    const url = stgPageUrl_('files');
    const b = msg.contents;
    if (!url || !b || !b.body || !Array.isArray(b.body.contents)) return;
    b.body.contents.push({ type: 'text', text: 'See all files ›', size: 'xs', color: '#3358E0', margin: 'lg',
      action: { type: 'uri', label: 'All files', uri: url } });
  });
  stgWrap_('fileListMessage_', msg => {
    if (typeof filesPageLoad !== 'function' || !msg || msg.type !== 'flex') return;
    const url = stgPageUrl_('files');
    const b = msg.contents;
    if (!url || !b || b.type !== 'bubble') return;
    b.footer = { type: 'box', layout: 'horizontal', contents: [
      { type: 'button', style: 'secondary', height: 'sm', action: { type: 'uri', label: 'All files', uri: url } }] };
  });
}


// ======= THE PAGE =======
function doGet(e) {
  const p = (e && e.parameter) || {};
  const pages = { settings: ['SettingsPage', 'Settings'] };
  if (typeof budgetPageLoad === 'function') pages.budget = ['BudgetPage', 'Budget']; // BudgetData.gs installed
  if (typeof filesPageLoad === 'function') pages.files = ['FilesPage', 'Files'];     // FilesData.gs installed
  if (!pages[p.page] || !stgCheckKey_(p.key)) {
    return ContentService.createTextOutput('Not found'); // plain text: nothing here can call the script
  }
  const t = HtmlService.createTemplateFromFile(pages[p.page][0]);
  t.key = p.key;
  t.shell = stgShell_(p.page, p.key, pages);
  return t.evaluate()
    .setTitle(`${pages[p.page][1]} · ${typeof BOT_NAME === 'string' ? BOT_NAME : 'Bot'}`)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/** The shared look and menu (Shell.html), with links to every installed page. */
function stgShell_(page, key, pages) {
  const base = stgWebAppUrl_();
  const order = ['budget', 'files', 'settings'];
  const s = HtmlService.createTemplateFromFile('Shell');
  s.page = page;
  s.name = typeof BOT_NAME === 'string' ? BOT_NAME : 'Bot';
  s.links = order.filter(id => pages[id]).map(id => ({ id, label: pages[id][1], url: `${base}?page=${id}&key=${encodeURIComponent(key)}` }));
  return s.evaluate().getContent();
}

/** Run this in the editor: it logs your private link to the settings page. */
function settingsLink() {
  const base = stgWebAppUrl_();
  if (!base) {
    console.log('No web app address found. Make sure the bot is deployed and LINE\'s webhook URL is set, then run this again.');
    return '';
  }
  const url = `${base}?page=settings&key=${encodeURIComponent(stgKey_())}`;
  console.log(`Your settings page (keep it private; bookmark it on your phone):\n${url}`);
  return url;
}

/**
 * The public /exec address. The webhook URL saved in LINE is the reliable source: ScriptApp's own
 * getUrl() can return the editor-only /dev address, which asks for a Google sign-in.
 */
function stgWebAppUrl_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('STG_WEBAPP_URL');
  if (saved) return saved;
  try {
    const hook = stgLine_('get', '/v2/bot/channel/webhook/endpoint').endpoint || '';
    if (/\/exec$/.test(hook)) { props.setProperty('STG_WEBAPP_URL', hook); return hook; }
  } catch (e) { console.warn('Webhook URL:', e); }
  const own = ScriptApp.getService().getUrl() || '';
  return /\/exec$/.test(own) ? own : '';
}

function stgKey_() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('STG_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('STG_KEY', key);
  }
  return key;
}

function stgCheckKey_(key) {
  const real = PropertiesService.getScriptProperties().getProperty('STG_KEY');
  if (!real || !key || String(key).length !== real.length) return false;
  let diff = 0;
  for (let i = 0; i < real.length; i++) diff |= real.charCodeAt(i) ^ String(key).charCodeAt(i);
  return diff === 0;
}

function stgGuard_(key) {
  if (!stgCheckKey_(key)) throw new Error('This link no longer works. Run settingsLink() in Apps Script for a new one.');
}


// ======= CALLED FROM THE PAGE =======
const STG_SECRETS = ['LINE_ACCESS_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'];
const STG_PLAIN = ['LINE_OWNER_USER_ID', 'AI_PROVIDER', 'AI_MODEL', 'QUICK_ADD_MODEL', 'DAILY_SUMMARY_HOUR', 'USER_NOTES'];
const STG_NAMES = ['PROFILE', 'PERSONAL_RULES', 'CALENDARS', 'CALENDAR_COLORS', 'CALENDAR_SHORT', 'CALENDAR_RULES',
  'CALENDAR_ABOUT', 'EVENT_FILTERS', 'WORK_CALENDARS', 'PLACE_FOR_CALENDAR', 'CALENDAR_PLACE_WINS',
  'TRAVEL_SKIP_CALENDARS', 'PLACE_KINDS', 'PLACES', 'TRAVEL_ESTIMATES', 'KNOWN_PAYERS', 'PAYER_ALIASES'];

function settingsLoad(key) {
  stgGuard_(key);
  const props = PropertiesService.getScriptProperties().getProperties();
  const opt = (fn, fallback) => { try { return fn(); } catch (e) { return fallback; } };

  // Descriptions: Config.gs's guide, then anything saved on the page.
  const about = Object.assign(stgGuide_(), opt(() => JSON.parse(props.CFG_CALENDAR_ABOUT || '{}'), {}));
  const filters = {};
  const savedFilters = opt(() => JSON.parse(props.CFG_EVENT_FILTERS || 'null'), null);
  if (savedFilters) Object.assign(filters, savedFilters);
  else Object.keys(EVENT_FILTERS).forEach(cal => {
    const src = String(EVENT_FILTERS[cal]);
    const m = src.match(/includes\(\s*['"`](.+?)['"`]\s*\)/);
    filters[cal] = m ? m[1] : '';
  });
  // Rules saved here contain the description notes added by stgApply_; show the user's own lines only.
  const ownRules = list => list.filter(r => !/\(this replaces any earlier description of '|^Driving estimates \(these replace/.test(r));

  let available = [];
  try { available = CalendarApp.getAllCalendars().map(c => ({ id: c.getId(), title: c.getName(), color: c.getColor() })); }
  catch (e) { console.warn('Calendar list:', e); }
  const primary = opt(() => CalendarApp.getDefaultCalendar().getId(), '');

  const calendars = [];
  const seen = new Set();
  const addRow = (id, title, googleColor) => {
    const configId = CALENDARS[id] != null ? id : (id === primary && CALENDARS.primary != null ? 'primary' : null);
    if (seen.has(configId || id)) return;
    seen.add(configId || id);
    const name = configId ? CALENDARS[configId] : '';
    calendars.push({
      id: configId || id, title: title || id, on: Boolean(configId), name: name || title || '',
      color: CALENDAR_COLORS[name] || googleColor || '#64748B', short: CALENDAR_SHORT[name] || '',
      about: about[name] || '', filter: filters[name] || '',
      work: opt(() => WORK_CALENDARS.includes(name), false), skip: opt(() => TRAVEL_SKIP_CALENDARS.includes(name), false),
      place: opt(() => PLACE_FOR_CALENDAR[name], '') || '', placeWins: opt(() => CALENDAR_PLACE_WINS.includes(name), false),
      missing: false,
    });
  };
  available.forEach(c => addRow(c.id, c.title, c.color));
  Object.keys(CALENDARS).forEach(id => {
    if (seen.has(id)) return;
    addRow(id, CALENDARS[id], '');
    calendars[calendars.length - 1].missing = !/holiday@group/.test(id) && available.length > 0;
  });

  return {
    botName: typeof BOT_NAME === 'string' ? BOT_NAME : 'Bot',
    profile: PROFILE, rules: ownRules(PERSONAL_RULES).join('\n'),
    calendars, calendarRules: ownRules(CALENDAR_RULES).map(r => r.replace(/^-\s*/, '')).join('\n'),
    places: Object.keys(PLACES).map(k => ({ key: k, name: PLACES[k].name, at: PLACES[k].at,
      match: stgWords_(PLACES[k].match), words: stgWords_(PLACES[k].words) })),
    estimates: TRAVEL_ESTIMATES, placeKinds: opt(() => PLACE_KINDS.map(stgWords_).join('\n'), ''),
    payers: KNOWN_PAYERS.join('\n'),
    aliases: Object.keys(PAYER_ALIASES).map(k => `${k}: ${PAYER_ALIASES[k].join(', ')}`).join('\n'),
    plain: Object.fromEntries(STG_PLAIN.map(k => [k, props[k] || ''])),
    secrets: Object.fromEntries(STG_SECRETS.map(k => [k, props[k] ? '•••• ' + props[k].slice(-4) : ''])),
    status: stgStatus_(props),
    budgetUrl: props.BUDGET_SHEET_ID ? `https://docs.google.com/spreadsheets/d/${props.BUDGET_SHEET_ID}/edit` : '',
    overridden: STG_NAMES.filter(n => props['CFG_' + n] != null).length,
    timeZone: TZ,
  };
}

function stgStatus_(props) {
  const provider = (props.AI_PROVIDER || 'openai').toLowerCase();
  const keyName = { openai: 'OPENAI_API_KEY', claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' }[provider];
  const triggers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  let webhook = false;
  if (props.LINE_ACCESS_TOKEN) {
    const cache = CacheService.getScriptCache();
    const hit = cache.get('stg:webhook');
    if (hit) webhook = hit === '1';
    else {
      try { const r = stgLine_('get', '/v2/bot/channel/webhook/endpoint'); webhook = Boolean(r.endpoint && r.active); } catch (e) { webhook = false; }
      cache.put('stg:webhook', webhook ? '1' : '0', 600);
    }
  }
  return {
    line: Boolean(props.LINE_ACCESS_TOKEN), ai: Boolean(keyName && props[keyName]), webhook,
    owner: Boolean(props.LINE_OWNER_USER_ID), budget: Boolean(props.BUDGET_SHEET_ID),
    triggers: ['sendDailySummary', 'refreshWeather', 'checkReminders'].every(t => triggers.includes(t)),
  };
}

/** Saves the page. Only what the page sends is changed. */
function settingsSave(key, data) {
  stgGuard_(key);
  const props = PropertiesService.getScriptProperties();
  const put = (name, value) => {
    const json = JSON.stringify(value);
    if (json.length > 8500) throw new Error(`${name} is too long to save (${json.length} characters; the limit is about 8,500).`);
    props.setProperty('CFG_' + name, json);
  };
  const lines = text => String(text || '').split('\n').map(s => s.trim()).filter(Boolean);

  if (data.profile) {
    put('PROFILE', { about: data.profile.about, role: data.profile.role, currency: data.profile.currency, currencySign: data.profile.currencySign });
    put('PERSONAL_RULES', lines(data.profile.rules));
  }
  if (data.calendars) {
    const on = data.calendars.rows.filter(r => r.on && r.name.trim());
    const names = on.map(r => r.name.trim());
    if (new Set(names).size !== names.length) throw new Error('Two calendars have the same name. Give each its own name.');
    put('CALENDARS', Object.fromEntries(on.map(r => [r.id, r.name.trim()])));
    put('CALENDAR_COLORS', Object.fromEntries(on.map(r => [r.name.trim(), r.color])));
    put('CALENDAR_SHORT', Object.fromEntries(on.filter(r => r.short.trim()).map(r => [r.name.trim(), r.short.trim()])));
    put('CALENDAR_ABOUT', Object.fromEntries(on.filter(r => r.about.trim()).map(r => [r.name.trim(), r.about.trim()])));
    put('EVENT_FILTERS', Object.fromEntries(on.filter(r => r.filter.trim()).map(r => [r.name.trim(), r.filter.trim()])));
    put('WORK_CALENDARS', on.filter(r => r.work).map(r => r.name.trim()));
    put('TRAVEL_SKIP_CALENDARS', on.filter(r => r.skip).map(r => r.name.trim()));
    put('PLACE_FOR_CALENDAR', Object.fromEntries(on.filter(r => r.place).map(r => [r.name.trim(), r.place])));
    put('CALENDAR_PLACE_WINS', on.filter(r => r.place && r.placeWins).map(r => r.name.trim()));
    put('CALENDAR_RULES', lines(data.calendars.rules).map(r => '- ' + r));
  }
  if (data.places) {
    const rows = data.places.rows.filter(p => p.name.trim() && p.at.trim());
    if (!rows.some(p => p.key === 'home')) throw new Error('Keep a place called Home: every day starts there.');
    const out = {};
    rows.forEach(p => { out[p.key] = { name: p.name.trim(), at: p.at.trim(), match: p.match, words: p.words }; });
    put('PLACES', out);
    const est = {};
    Object.keys(data.places.estimates || {}).forEach(pair => {
      const [a, b] = pair.split('-');
      const n = Number(data.places.estimates[pair]);
      if (out[a] && out[b] && n > 0) est[pair] = Math.round(n);
    });
    put('TRAVEL_ESTIMATES', est);
    put('PLACE_KINDS', lines(data.places.kinds));
  }
  if (data.money) {
    put('KNOWN_PAYERS', lines(data.money.payers));
    const aliases = {};
    lines(data.money.aliases).forEach(line => {
      const i = line.indexOf(':');
      if (i > 0) aliases[line.slice(0, i).trim()] = line.slice(i + 1).split(',').map(s => s.trim()).filter(Boolean);
    });
    put('PAYER_ALIASES', aliases);
  }
  if (data.plain) {
    STG_PLAIN.forEach(k => {
      if (!(k in data.plain)) return;
      const v = String(data.plain[k] || '').trim();
      if (v) props.setProperty(k, v);
      else if (k !== 'LINE_OWNER_USER_ID') props.deleteProperty(k); // never unlock the bot by accident
    });
  }
  if (data.secrets) {
    STG_SECRETS.forEach(k => {
      const v = String(data.secrets[k] || '').trim();
      if (v) props.setProperty(k, v); // blank = keep the saved one
    });
  }
  // This run already copied the old values; a fresh run (the next message) uses the new ones.
  return { saved: true };
}

/** Buttons on the page. Each returns { ok, text }. */
function settingsAction(key, action, arg) {
  stgGuard_(key);
  const props = PropertiesService.getScriptProperties();
  try {
    switch (action) {
      case 'testLine': {
        const r = stgLine_('get', '/v2/bot/info');
        return { ok: true, text: `Connected to "${r.displayName}" (${r.basicId}).` };
      }
      case 'testAi': {
        const t0 = Date.now();
        const out = AI_GPT('Reply with exactly: OK', { cache: false, throwOnError: true, maxOutputTokens: 200,
          system: 'You are a connection test. Reply with exactly: OK' });
        return { ok: /ok/i.test(out), text: `${props.getProperty('AI_PROVIDER') || 'openai'} answered "${String(out).trim().slice(0, 40)}" in ${((Date.now() - t0) / 1000).toFixed(1)} s.` };
      }
      case 'getWebhook': {
        const r = stgLine_('get', '/v2/bot/channel/webhook/endpoint');
        return { ok: Boolean(r.active), url: r.endpoint || '',
          text: r.endpoint ? `${r.endpoint}${r.active ? '' : ' (turned off in the LINE console)'}` : 'No webhook URL set yet.' };
      }
      case 'setWebhook': {
        const url = String(arg || '').trim();
        if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return { ok: false, text: 'That doesn\'t look like a web app address. It ends in /exec.' };
        stgLine_('put', '/v2/bot/channel/webhook/endpoint', { endpoint: url });
        props.setProperty('STG_WEBAPP_URL', url);
        CacheService.getScriptCache().remove('stg:webhook');
        const test = stgLine_('post', '/v2/bot/channel/webhook/test', { endpoint: url });
        return { ok: Boolean(test.success), text: test.success ? 'Saved in LINE and tested: LINE reached the bot.' : `Saved, but LINE's test failed: ${test.reason || test.detail || 'no reason given'}.` };
      }
      case 'setupBudget': {
        stgOneAtATime_(setupBudget);
        return { ok: true, text: 'Budget sheet is ready.' };
      }
      case 'setupTriggers': {
        stgOneAtATime_(setupTriggers); // two at once would each add a full set of jobs
        return { ok: true, text: `Morning card at ${props.getProperty('DAILY_SUMMARY_HOUR') || 6}:00, weather hourly, reminders every 5 minutes.` };
      }
      case 'sendToday': {
        const owner = props.getProperty('LINE_OWNER_USER_ID');
        if (!owner) return { ok: false, text: 'Add your LINE user ID first.' };
        pushMessage_(owner, [buildDayMessage(todayKey_())]);
        return { ok: true, text: 'Sent today\'s card to LINE.' };
      }
      case 'testPlace': {
        const home = Object.assign({ key: 'home' }, PLACES.home);
        const to = { key: 'test', name: 'test', at: String(arg || '').trim() };
        CacheService.getScriptCache().remove('maps:down');
        const r = travelMinutes_(home, to, new Date(Date.now() + 60 * 60000));
        return r && r.source === 'maps'
          ? { ok: true, text: `${r.mins} min from Home in an hour's traffic.` }
          : { ok: false, text: 'Google Maps couldn\'t find a route. Try coordinates instead of a name.' };
      }
      case 'readMapsLink': return stgMapsLink_(arg);
      case 'newKey': {
        props.deleteProperty('STG_KEY');
        return { ok: true, text: 'Done. This page stops working now. Run settingsLink() in Apps Script for the new link.' };
      }
      case 'resetAll': {
        STG_NAMES.forEach(n => props.deleteProperty('CFG_' + n));
        return { ok: true, text: 'Back to Config.gs.' };
      }
      default: return { ok: false, text: 'Unknown action.' };
    }
  } catch (err) {
    return { ok: false, text: String(err.message || err).slice(0, 300) };
  }
}

/** Setup steps wait for each other. The user lock is separate from the script lock the bot uses for its own data. */
function stgOneAtATime_(fn) {
  const lock = LockService.getUserLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/** LINE API calls for the page only (the bot has its own lineApi_ for messages; this one is separate on purpose). */
function stgLine_(method, path, body) {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_ACCESS_TOKEN');
  if (!token) throw new Error('Add the LINE channel access token first.');
  const res = UrlFetchApp.fetch('https://api.line.me' + path, {
    method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: body ? JSON.stringify(body) : undefined,
  });
  const code = res.getResponseCode();
  let json = {};
  try { json = JSON.parse(res.getContentText() || '{}'); } catch (e) { json = {}; }
  if (code === 401) throw new Error('LINE rejected the token. Issue a new channel access token and paste it again.');
  if (code >= 400) throw new Error(`LINE said ${code}: ${json.message || res.getContentText().slice(0, 150)}`);
  return json;
}

/** A Google Maps link (long or maps.app.goo.gl) → coordinates and a name. */
function stgMapsLink_(link) {
  let url = String(link || '').trim();
  if (!/^https?:\/\//.test(url)) return { ok: false, text: 'Paste a link that starts with https://' };
  for (let i = 0; i < 4 && /goo\.gl|g\.co|maps\.app/.test(url); i++) {
    const res = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
    const next = res.getHeaders().Location || res.getHeaders().location;
    if (!next) break;
    url = next;
  }
  url = decodeURIComponent(url);
  const pin = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || url.match(/[?&](?:q|query|ll)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) || url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  const name = (url.match(/\/place\/([^/@]+)/) || [])[1];
  if (!pin) return { ok: false, text: 'Couldn\'t find the location in that link. Open the place in Google Maps and share it again.' };
  return { ok: true, at: `${pin[1]},${pin[2]}`, name: name ? name.replace(/\+/g, ' ').split(',')[0].trim() : '', text: `${pin[1]}, ${pin[2]}` };
}
