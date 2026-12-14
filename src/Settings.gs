/**
 * Settings.gs — the setup and settings page (SettingsPage.html).
 *
 * Open it by sending "settings" to the bot in LINE, or run settingsLink() in the editor and open the link it logs.
 * The link carries a secret key; anyone without it gets "Not found". "New link" on the page replaces the key.
 *
 * Saved values live in Script Properties as CFG_<NAME> and replace the same-named values in Config.gs,
 * without redeploying. Secrets (tokens, API keys) are saved as their usual Script Properties and are
 * never sent back to the page.
 */

// A function, not a constant: Config.gs may call applySavedSettings_() before this file's constants exist.
function settingsMeta_() {
  return {
  prefix: 'CFG_',
  keyProp: 'SETTINGS_KEY',
  // Values the page can change. Each is a `var` in Config.gs.
  names: ['BOT_NAME', 'PROFILE', 'PERSONAL_RULES', 'EXPERTISE', 'CALENDARS', 'CALENDAR_COLORS', 'CALENDAR_SHORT',
    'CALENDAR_GUIDE', 'CALENDAR_RULES', 'EVENT_FILTERS', 'WORK_CALENDARS', 'WORK_WORDS', 'PLACES', 'PLACE_FOR_CALENDAR',
    'CALENDAR_PLACE_WINS', 'TRAVEL_SKIP_CALENDARS', 'PLACE_KINDS', 'TRAVEL_ESTIMATES', 'KNOWN_PAYERS', 'PAYER_ALIASES'],
  secrets: ['LINE_ACCESS_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'],
  plain: ['LINE_OWNER_USER_ID', 'AI_PROVIDER', 'AI_MODEL', 'QUICK_ADD_MODEL', 'DAILY_SUMMARY_HOUR', 'USER_NOTES'],
  };
}

// Settings.gs may load before or after Config.gs; whichever loads second applies the saved values.
if (typeof CONFIG_LOADED_ !== 'undefined') applySavedSettings_();


// ======= SAVED SETTINGS → CONFIG VALUES =======
/** Replaces Config.gs values with the ones saved on the settings page. Never throws. */
function applySavedSettings_() {
  let props;
  try { props = PropertiesService.getScriptProperties().getProperties(); } catch (e) { return; }
  let changed = false;
  settingsMeta_().names.forEach(name => {
    const raw = props[settingsMeta_().prefix + name];
    if (raw == null) return;
    try { setConfig_(name, reviveSetting_(name, JSON.parse(raw))); changed = true; } catch (e) {
      console.warn(`Saved setting ${name} ignored: ${e}`);
    }
  });
  if (!changed) return;
  const home = PLACES.home && coordsOf_(PLACES.home.at);
  if (home) HOME = home;
  TRAVEL_TIMES = travelTimesText_();
}

/** Plain assignments (not globalThis[name]) so this works however Apps Script scopes `var`. */
function setConfig_(name, v) {
  switch (name) {
    case 'BOT_NAME': BOT_NAME = v; break;
    case 'PROFILE': PROFILE = Object.assign({}, PROFILE, v); break;
    case 'PERSONAL_RULES': PERSONAL_RULES = v; break;
    case 'EXPERTISE': EXPERTISE = v; break;
    case 'CALENDARS': CALENDARS = v; break;
    case 'CALENDAR_COLORS': CALENDAR_COLORS = v; break;
    case 'CALENDAR_SHORT': CALENDAR_SHORT = v; break;
    case 'CALENDAR_GUIDE': CALENDAR_GUIDE = v; break;
    case 'CALENDAR_RULES': CALENDAR_RULES = v; break;
    case 'EVENT_FILTERS': EVENT_FILTERS = v; break;
    case 'WORK_CALENDARS': WORK_CALENDARS = v; break;
    case 'WORK_WORDS': WORK_WORDS = v; break;
    case 'PLACES': PLACES = v; break;
    case 'PLACE_FOR_CALENDAR': PLACE_FOR_CALENDAR = v; break;
    case 'CALENDAR_PLACE_WINS': CALENDAR_PLACE_WINS = v; break;
    case 'TRAVEL_SKIP_CALENDARS': TRAVEL_SKIP_CALENDARS = v; break;
    case 'PLACE_KINDS': PLACE_KINDS = v; break;
    case 'TRAVEL_ESTIMATES': TRAVEL_ESTIMATES = v; break;
    case 'KNOWN_PAYERS': KNOWN_PAYERS = v; break;
    case 'PAYER_ALIASES': PAYER_ALIASES = v; break;
  }
}

/** Stored JSON → what the engine expects (keyword lists become regexes, filters become functions). */
function reviveSetting_(name, v) {
  switch (name) {
    case 'WORK_WORDS': return keywordsToRegex_(v);
    case 'PLACE_KINDS': return (v || []).filter(s => String(s).trim()).map(keywordsToRegex_);
    case 'PLACES': {
      const out = {};
      Object.keys(v || {}).forEach(k => {
        const p = v[k];
        out[k] = { name: p.name, at: p.at, match: keywordsToRegex_(p.match || p.name) };
        if (p.words && String(p.words).trim()) out[k].words = keywordsToRegex_(p.words);
      });
      return out;
    }
    case 'EVENT_FILTERS': {
      const out = {};
      Object.keys(v || {}).forEach(cal => {
        const kw = String(v[cal] || '').trim().toLowerCase();
        if (kw) out[cal] = title => String(title).toLowerCase().includes(kw);
      });
      return out;
    }
    default: return v;
  }
}

/** "gym, ยิม, smile seasons" → /\bgym\b|ยิม|smile\s*seasons/i. Short English words match whole words only. */
function keywordsToRegex_(text) {
  const parts = String(text || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean).map(w => {
    let re = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    if (/^[a-z0-9 ]{1,4}$/i.test(w)) re = `\\b${re}\\b`;
    return re;
  });
  return new RegExp(parts.length ? parts.join('|') : '(?!)', 'i');
}

/** The reverse, for showing a regex from Config.gs as editable keywords. */
function regexToKeywords_(re) {
  if (!(re instanceof RegExp)) return String(re || '');
  return re.source.split('|').map(p => p
    .replace(/\\b/g, '').replace(/\\s\*/g, ' ').replace(/ \?/g, ' ').replace(/\\\.\?/g, '').replace(/\\(.)/g, '$1')
    .replace(/\?/g, '').trim()).filter(Boolean).join(', ');
}

function coordsOf_(at) {
  const m = String(at || '').match(/^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

/** TRAVEL_TIMES text for the AI, built from TRAVEL_ESTIMATES so the two never disagree. */
function travelTimesText_() {
  const name = k => (PLACES[k] && PLACES[k].name) || k;
  const lines = Object.keys(TRAVEL_ESTIMATES).map(pair => {
    const [a, b] = pair.split('-');
    return `- ${name(a)} to ${name(b)}: ${TRAVEL_ESTIMATES[pair]} min`;
  });
  return lines.join('\n') || TRAVEL_TIMES;
}


// ======= THE PAGE =======
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.page !== 'settings' || !checkKey_(p.key)) {
    return ContentService.createTextOutput('Not found'); // no HtmlService here: nothing on this page can call the script
  }
  const t = HtmlService.createTemplateFromFile('SettingsPage');
  t.key = p.key;
  return t.evaluate()
    .setTitle(`${BOT_NAME} settings`)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** Run from the editor: logs the settings link. Deploy the web app first. */
function settingsLink() {
  const url = settingsUrl_();
  console.log(url ? `Settings page (keep it private):\n${url}` : 'No web app address yet. Deploy → New deployment → Web app, put its /exec URL in LINE as the webhook, then run this again.');
  return url;
}

/**
 * The page's address. ScriptApp.getService().getUrl() often gives the editor-only /dev address,
 * which asks for a Google sign-in and fails inside LINE. The /exec address LINE already calls
 * (the webhook URL) is the right one, so that is used first.
 */
function settingsUrl_() {
  const base = webAppUrl_();
  if (!base) return '';
  return `${base}?page=settings&key=${encodeURIComponent(settingsKey_())}`;
}

function webAppUrl_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('WEBAPP_URL');
  if (saved) return saved;
  try {
    const hook = lineApi_('get', '/v2/bot/channel/webhook/endpoint').endpoint || '';
    if (/\/exec$/.test(hook)) { props.setProperty('WEBAPP_URL', hook); return hook; }
  } catch (e) { console.warn('Webhook URL:', e); }
  const own = ScriptApp.getService().getUrl() || '';
  return /\/exec$/.test(own) ? own : '';
}

function settingsKey_() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty(settingsMeta_().keyProp);
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty(settingsMeta_().keyProp, key);
  }
  return key;
}

function checkKey_(key) {
  const real = PropertiesService.getScriptProperties().getProperty(settingsMeta_().keyProp);
  if (!real || !key || String(key).length !== real.length) return false;
  let diff = 0;
  for (let i = 0; i < real.length; i++) diff |= real.charCodeAt(i) ^ String(key).charCodeAt(i);
  return diff === 0;
}

function guard_(key) {
  if (!checkKey_(key)) throw new Error('This link has expired. Send "settings" to the bot for a new one.');
}

/** The "settings" message in LINE: reply with the link (only the owner gets this far). */
function replySettingsLink_(event) {
  let url = '';
  try { url = settingsUrl_(); } catch (e) { console.warn('Settings link:', e); }
  if (!url) {
    replyMessage_(event.replyToken, [textMessage_("I couldn't find the bot's web app address. In Apps Script, run settingsLink() and open the link it logs.")]);
    return;
  }
  // openExternalBrowser=1: LINE opens it in your phone's browser, where Google pages work best.
  const open = url + '&openExternalBrowser=1';
  replyMessage_(event.replyToken, [{
    type: 'flex',
    altText: 'Your settings page',
    contents: {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
        { type: 'text', text: 'Settings', weight: 'bold', size: 'lg', color: '#1D1C19' },
        { type: 'text', text: 'Calendars, places, money and setup. Keep this link to yourself: anyone with it can change the bot.', wrap: true, size: 'sm', color: '#57544C' },
      ] },
      footer: { type: 'box', layout: 'vertical', paddingAll: '12px', contents: [
        { type: 'button', style: 'primary', color: '#1D1C19', height: 'sm', action: { type: 'uri', label: 'Open settings', uri: open } },
      ] },
    },
  }]);
}

// ======= CALLED FROM THE PAGE (google.script.run) =======
function settingsLoad(key) {
  guard_(key);
  const props = PropertiesService.getScriptProperties().getProperties();

  const guide = {};
  String(CALENDAR_GUIDE).split('\n').forEach(line => {
    const m = line.match(/^-\s*'(.+?)' calendar:\s*(.*)$/);
    if (m) guide[m[1]] = m[2];
  });
  const filters = {};
  Object.keys(EVENT_FILTERS).forEach(cal => {
    const src = String(EVENT_FILTERS[cal]);
    const m = src.match(/includes\(\s*['"`](.+?)['"`]\s*\)/) || src.match(/\/(.+?)\/[a-z]*\.test/);
    filters[cal] = m ? regexToKeywords_(new RegExp(m[1])) : '';
  });

  // Every calendar the Google account can see, plus any in the settings that it can't.
  let available = [];
  try {
    available = CalendarApp.getAllCalendars().map(c => ({ id: c.getId(), title: c.getName(), color: c.getColor() }));
  } catch (e) { console.warn('Calendar list:', e); }
  const primary = (() => { try { return CalendarApp.getDefaultCalendar().getId(); } catch (e) { return ''; } })();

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
      about: guide[name] || '', filter: filters[name] || '',
      work: WORK_CALENDARS.includes(name), skip: TRAVEL_SKIP_CALENDARS.includes(name),
      place: PLACE_FOR_CALENDAR[name] || '', placeWins: CALENDAR_PLACE_WINS.includes(name),
      missing: false,
    });
  };
  available.forEach(c => addRow(c.id, c.title, c.color));
  Object.keys(CALENDARS).forEach(id => { if (!seen.has(id)) { addRow(id, CALENDARS[id], ''); calendars[calendars.length - 1].missing = !/holiday@group/.test(id); } });

  const places = Object.keys(PLACES).map(k => ({
    key: k, name: PLACES[k].name, at: PLACES[k].at,
    match: regexToKeywords_(PLACES[k].match), words: regexToKeywords_(PLACES[k].words),
  }));

  return {
    botName: BOT_NAME, profile: PROFILE, rules: PERSONAL_RULES.join('\n'), expertise: EXPERTISE,
    calendars, calendarRules: CALENDAR_RULES.map(r => r.replace(/^-\s*/, '')).join('\n'),
    workWords: regexToKeywords_(WORK_WORDS),
    places, estimates: TRAVEL_ESTIMATES, placeKinds: PLACE_KINDS.map(regexToKeywords_).join('\n'),
    payers: KNOWN_PAYERS.join('\n'),
    aliases: Object.keys(PAYER_ALIASES).map(k => `${k}: ${PAYER_ALIASES[k].join(', ')}`).join('\n'),
    plain: Object.fromEntries(settingsMeta_().plain.map(k => [k, props[k] || ''])),
    secrets: Object.fromEntries(settingsMeta_().secrets.map(k => [k, props[k] ? '•••• ' + props[k].slice(-4) : ''])),
    status: setupStatus_(props),
    budgetUrl: props.BUDGET_SHEET_ID ? `https://docs.google.com/spreadsheets/d/${props.BUDGET_SHEET_ID}/edit` : '',
    lastSender: props.LAST_SENDER_ID || '',
    overridden: settingsMeta_().names.filter(n => props[settingsMeta_().prefix + n] != null).length,
    timeZone: TZ,
  };
}

function setupStatus_(props) {
  const provider = (props.AI_PROVIDER || 'openai').toLowerCase();
  const keyName = { openai: 'OPENAI_API_KEY', claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' }[provider];
  const triggers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  return {
    line: Boolean(props.LINE_ACCESS_TOKEN),
    ai: Boolean(keyName && props[keyName]),
    owner: Boolean(props.LINE_OWNER_USER_ID),
    budget: Boolean(props.BUDGET_SHEET_ID),
    triggers: ['sendDailySummary', 'refreshWeather', 'checkReminders'].every(t => triggers.includes(t)),
    webhook: webhookActive_(props),
  };
}

/** Saves the page. Only sections that are sent are changed. */
/** Whether LINE has a webhook URL and it's turned on. Remembered for 10 minutes. */
function webhookActive_(props) {
  if (!props.LINE_ACCESS_TOKEN) return false;
  const cache = CacheService.getScriptCache();
  const hit = cache.get('settings:webhook');
  if (hit) return hit === '1';
  let on = false;
  try { const r = lineApi_('get', '/v2/bot/channel/webhook/endpoint'); on = Boolean(r.endpoint && r.active); } catch (e) { on = false; }
  cache.put('settings:webhook', on ? '1' : '0', 600);
  return on;
}

function settingsSave(key, data) {
  guard_(key);
  const props = PropertiesService.getScriptProperties();
  const put = (name, value) => {
    const json = JSON.stringify(value);
    if (json.length > 8500) throw new Error(`${name} is too long to save (${json.length} characters; the limit is about 8,500).`);
    props.setProperty(settingsMeta_().prefix + name, json);
  };

  if (data.profile) {
    put('BOT_NAME', String(data.profile.botName || 'LINE Assistant').trim());
    put('PROFILE', { about: data.profile.about, role: data.profile.role, currency: data.profile.currency, currencySign: data.profile.currencySign });
    put('PERSONAL_RULES', lines_(data.profile.rules));
    put('EXPERTISE', String(data.profile.expertise || '').trim());
  }

  if (data.calendars) {
    const on = data.calendars.rows.filter(r => r.on && r.name.trim());
    const names = on.map(r => r.name.trim());
    if (new Set(names).size !== names.length) throw new Error('Two calendars have the same name. Give each its own name.');
    put('CALENDARS', Object.fromEntries(on.map(r => [r.id, r.name.trim()])));
    put('CALENDAR_COLORS', Object.fromEntries(on.map(r => [r.name.trim(), r.color])));
    put('CALENDAR_SHORT', Object.fromEntries(on.filter(r => r.short.trim()).map(r => [r.name.trim(), r.short.trim()])));
    put('CALENDAR_GUIDE', on.filter(r => r.name.trim() !== 'Holiday' && r.about.trim())
      .map(r => `- '${r.name.trim()}' calendar: ${r.about.trim()}`).join('\n'));
    put('EVENT_FILTERS', Object.fromEntries(on.filter(r => r.filter.trim()).map(r => [r.name.trim(), r.filter.trim()])));
    put('WORK_CALENDARS', on.filter(r => r.work).map(r => r.name.trim()));
    put('TRAVEL_SKIP_CALENDARS', on.filter(r => r.skip).map(r => r.name.trim()));
    put('PLACE_FOR_CALENDAR', Object.fromEntries(on.filter(r => r.place).map(r => [r.name.trim(), r.place])));
    put('CALENDAR_PLACE_WINS', on.filter(r => r.place && r.placeWins).map(r => r.name.trim()));
    put('CALENDAR_RULES', lines_(data.calendars.rules).map(r => '- ' + r));
    put('WORK_WORDS', String(data.calendars.workWords || ''));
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
    put('PLACE_KINDS', lines_(data.places.kinds));
  }

  if (data.money) {
    put('KNOWN_PAYERS', lines_(data.money.payers));
    const aliases = {};
    lines_(data.money.aliases).forEach(line => {
      const i = line.indexOf(':');
      if (i > 0) aliases[line.slice(0, i).trim()] = line.slice(i + 1).split(',').map(s => s.trim()).filter(Boolean);
    });
    put('PAYER_ALIASES', aliases);
  }

  if (data.plain) {
    settingsMeta_().plain.forEach(k => {
      if (!(k in data.plain)) return;
      const v = String(data.plain[k] || '').trim();
      if (v) props.setProperty(k, v); else props.deleteProperty(k);
    });
  }
  if (data.secrets) {
    settingsMeta_().secrets.forEach(k => {
      const v = String(data.secrets[k] || '').trim();
      if (v) props.setProperty(k, v); // blank = keep the saved one
    });
  }

  CacheService.getScriptCache().remove(`weather4:${cacheSalt_()}`);
  applySavedSettings_();
  return settingsLoad(key);
}

function lines_(text) {
  return String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
}

/** Buttons on the page. Each returns { ok, text } for the page to show. */
function settingsAction(key, action, arg) {
  guard_(key);
  const props = PropertiesService.getScriptProperties();
  try {
    switch (action) {
      case 'testLine': {
        const res = lineApi_('get', '/v2/bot/info');
        return { ok: true, text: `Connected to "${res.displayName}" (${res.basicId}).` };
      }
      case 'testAi': {
        const t0 = Date.now();
        const out = AI_GPT('Reply with exactly: OK', { cache: false, throwOnError: true, maxOutputTokens: 200,
          system: 'You are a connection test. Reply with exactly: OK' });
        return { ok: /ok/i.test(out), text: `${(props.getProperty('AI_PROVIDER') || 'openai')} answered "${String(out).trim().slice(0, 40)}" in ${((Date.now() - t0) / 1000).toFixed(1)} s.` };
      }
      case 'getWebhook': {
        const res = lineApi_('get', '/v2/bot/channel/webhook/endpoint');
        return { ok: Boolean(res.active), text: res.endpoint ? `${res.endpoint}${res.active ? '' : ' (webhook is turned off in the LINE console)'}` : 'No webhook URL set yet.', url: res.endpoint || '' };
      }
      case 'setWebhook': {
        const url = String(arg || '').trim();
        if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
          return { ok: false, text: 'That doesn\'t look like a web app URL. It ends in /exec.' };
        }
        lineApi_('put', '/v2/bot/channel/webhook/endpoint', { endpoint: url });
        props.setProperty('WEBAPP_URL', url);
        const test = lineApi_('post', '/v2/bot/channel/webhook/test', { endpoint: url });
        CacheService.getScriptCache().remove('settings:webhook');
        return { ok: Boolean(test.success), text: test.success ? 'Saved in LINE and tested: LINE reached the bot.' : `Saved, but LINE's test failed: ${test.reason || test.detail || 'no reason given'}.` };
      }
      case 'useLastSender': {
        const id = props.getProperty('LAST_SENDER_ID');
        if (!id) return { ok: false, text: 'No message yet. Send the bot anything in LINE, then press this again.' };
        props.setProperty('LINE_OWNER_USER_ID', id);
        return { ok: true, text: `Locked to ${id}. The bot now answers only this LINE account.` };
      }
      case 'setupBudget': {
        setupBudget();
        const id = props.getProperty('BUDGET_SHEET_ID');
        return { ok: true, text: 'Budget sheet is ready.', url: `https://docs.google.com/spreadsheets/d/${id}/edit` };
      }
      case 'setupTriggers': {
        setupTriggers();
        return { ok: true, text: `Daily card at ${props.getProperty('DAILY_SUMMARY_HOUR') || 6}:00, weather hourly, reminders every 5 minutes.` };
      }
      case 'sendToday': {
        const owner = props.getProperty('LINE_OWNER_USER_ID');
        if (!owner) return { ok: false, text: 'Lock the bot to your LINE account first.' };
        pushMessage_(owner, [buildDayMessage(todayKey_())]);
        return { ok: true, text: 'Sent today\'s card to LINE.' };
      }
      case 'testPlace': {
        const home = Object.assign({ key: 'home' }, PLACES.home);
        if (!home.at) return { ok: false, text: 'Add Home first.' };
        const to = { key: 'test', name: 'test', at: String(arg || '').trim() };
        CacheService.getScriptCache().remove('maps:down');
        const r = travelMinutes_(home, to, new Date(Date.now() + 60 * 60000));
        return r && r.source === 'maps'
          ? { ok: true, text: `${r.mins} min from Home in an hour's traffic.` }
          : { ok: false, text: 'Google Maps couldn\'t find a route. Try coordinates instead of a name.' };
      }
      case 'readMapsLink': return readMapsLink_(arg);
      case 'newKey': {
        props.deleteProperty(settingsMeta_().keyProp);
        return { ok: true, text: 'Done. This page stops working now; send "settings" in LINE for the new link.', url: settingsUrl_() };
      }
      case 'resetAll': {
        settingsMeta_().names.forEach(n => props.deleteProperty(settingsMeta_().prefix + n));
        return { ok: true, text: 'Back to the values in Config.gs. Reload the page.' };
      }
      default: return { ok: false, text: 'Unknown action.' };
    }
  } catch (err) {
    return { ok: false, text: String(err.message || err).slice(0, 300) };
  }
}

function lineApi_(method, path, body) {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_ACCESS_TOKEN');
  if (!token) throw new Error('Add the LINE channel access token first.');
  const res = UrlFetchApp.fetch('https://api.line.me' + path, {
    method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: body ? JSON.stringify(body) : undefined,
  });
  const code = res.getResponseCode();
  const json = (() => { try { return JSON.parse(res.getContentText() || '{}'); } catch (e) { return {}; } })();
  if (code === 401) throw new Error('LINE rejected the token. Issue a new channel access token and paste it again.');
  if (code >= 400) throw new Error(`LINE said ${code}: ${json.message || res.getContentText().slice(0, 150)}`);
  return json;
}

/** A Google Maps link (long or maps.app.goo.gl) → coordinates and a name. */
function readMapsLink_(link) {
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
