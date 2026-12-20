/**
 * LineSDK.gs — LINE webhook, daily summary and the calendar cards.
 * Calls the LINE Messaging API directly, so the LineBotSdk library is no longer needed.
 *
 * Script Properties:
 *   LINE_ACCESS_TOKEN    channel access token
 *   LINE_OWNER_USER_ID   your LINE userId; the bot answers only you and pushes the daily summary to you
 *   DAILY_SUMMARY_HOUR   optional, hour (0–23) for the morning push; default 6. Run setupTriggers() after changing it.
 *
 * Requires the Calendar advanced service (already enabled in your project).
 *
 * Commands: a date ("tomorrow", "friday", "25/12"), "week" / "next week",
 * and "add …" to create an event, e.g. "add team meeting 9:00 tomorrow".
 */

// TZ, TZ_OFFSET, CALENDARS, CALENDAR_COLORS and CALENDAR_SHORT are in Config.gs.
const DAY_MS = 24 * 60 * 60 * 1000;

const QUICK_REPLY = {
  items: [
    { type: 'action', action: { type: 'message', label: 'Today', text: 'today' } },
    { type: 'action', action: { type: 'message', label: 'Tomorrow', text: 'tomorrow' } },
    { type: 'action', action: { type: 'message', label: 'Week', text: 'week' } },
    { type: 'action', action: { type: 'datetimepicker', label: 'Select Date', data: 'select-date', mode: 'date' } },
  ],
};

function helpText_() {
  return "Sorry, I didn't understand that.\n\n" +
    "Tap a button below or type a date, e.g. 'today', 'tomorrow', 'friday', 'next monday', 'in 3 days', '25/05', 'May 25'.\n\n" +
    "Type 'week' or 'next week' for a 7-day overview.\n" +
    `Type 'add' and the event to create one, e.g. '${EXAMPLES.addEvent}'.\n` +
    `Or just ask, e.g. '${EXAMPLES.question}'`;
}


// ======= WEBHOOK =======
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const owner = PropertiesService.getScriptProperties().getProperty('LINE_OWNER_USER_ID');

    // Several files forwarded together arrive in one call; Files.gs saves big batches in the background.
    const batchFiles = (body.events || []).filter(ev => ev.type === 'message' && ['file', 'video', 'audio'].includes(ev.message?.type)).length;
    (body.events || []).forEach(event => {
      if (isDuplicateEvent_(event)) return;
      event._batchFiles = batchFiles;
      // Apps Script can't read the X-Line-Signature header, so allow-list the owner instead.
      // First setup: with no owner yet, only tell the sender their ID. Nobody gets calendar or budget answers until it's saved.
      if (!owner) return replyWithUserId_(event);
      if (event.source?.userId !== owner) {
        console.warn('Ignored event from unknown user:', event.source?.userId);
        return;
      }
      if (event.replyToken && !MISSED_NOTICE_) { // reminder watchdog (Actions.gs)
        try { MISSED_NOTICE_ = overdueRemindersNotice_(); } catch (e) { console.warn('Reminder watchdog:', e); }
      }
      try {
        handleEvent(event);
      } catch (err) {
        alertOwner_('Webhook', err);
        replyMessage_(event.replyToken, [textMessage_("I'm having trouble right now. Please try again later.")]);
      }
    });
    // A button that answers with nothing (e.g. Edit) used no reply: send the missed reminders on their own.
    if (MISSED_NOTICE_ && owner) { pushMessage_(owner, [MISSED_NOTICE_]); MISSED_NOTICE_ = null; }
  } catch (err) {
    console.error('doPost failed:', err.stack || err);
  }
  return ContentService.createTextOutput('OK');
}

/** Setup help while LINE_OWNER_USER_ID is empty: the ID goes in its own message so it's easy to copy. */
function replyWithUserId_(event) {
  const id = event.source?.userId;
  if (!id || event.source.type !== 'user' || !['message', 'follow'].includes(event.type)) return;
  console.log('LINE user ID (put this in LINE_OWNER_USER_ID):', id);
  lineApi_('/v2/bot/message/reply', { replyToken: event.replyToken, messages: [
    { type: 'text', text: 'Almost ready. This is your LINE user ID. Copy the next message and save it as LINE_OWNER_USER_ID (Apps Script → Project Settings → Script Properties), or as "Your LINE user ID" on the settings page. After that I answer only you.' },
    { type: 'text', text: id },
  ] });
}

function handleEvent(event) {
  let dayKey = null;

  if (event.type === 'message') {
    if (event.message.type === 'image') return handlePhoto_(event);
    if (['file', 'video', 'audio'].includes(event.message.type)) return handleFile_(event); // saved to Drive (Files.gs)
    if (event.message.type !== 'text') {
      replyMessage_(event.replyToken, [textMessage_('Sorry, I can only read text, photos, files and date selections.', true)]);
      return;
    }
    const text = event.message.text.trim();
    if (handlePendingEdit_(event, text)) return; // you tapped Edit on a card (Actions.gs)
    if (handleFileIntentText_(event, text)) return; // "save this" / "นี่ใบเสร็จ" about a photo (Files.gs)
    if (RECENT_FILES_RE.test(text)) return respond_(event, [recentFilesMessage_()]); // "my files": newest files, no AI

    if (/^(my\s+)?reminders?$/i.test(text)) return showReminders_(event); // list without AI (Actions.gs)

    const add = text.match(ADD_PATTERN);
    if (add) return handleQuickAdd_(event, add[2]);

    const weekStart = parseWeekCommand_(text);
    if (weekStart) {
      showLoading_(event.source?.userId);
      replyMessage_(event.replyToken, [buildWeekMessage(weekStart.key, weekStart.label)]);
      return;
    }

    // Short date-like messages go straight to the day card (no AI cost); everything else is a question.
    dayKey = isPlainDateMessage_(text) ? parseFlexibleDate(text) : null;
    if (!dayKey) return handleNaturalLanguage_(event, text);
  } else if (event.type === 'postback' && String(event.postback.data).startsWith('fl:')) {
    return handleFilePostback_(event); // file card buttons and photo switches (Files.gs)
  } else if (event.type === 'postback' && String(event.postback.data).startsWith('qa:')) {
    return handleQuickAddAction_(event);
  } else if (event.type === 'postback' && String(event.postback.data).startsWith('mn:')) {
    return handleMoneyPostback_(event); // budget Undo / change category (Budget.gs)
  } else if (event.type === 'postback' && /^(ed|im|rm|ev):/.test(String(event.postback.data))) {
    return handleActionPostback_(event); // edit, photo and reminder buttons (Actions.gs)
  } else if (event.type === 'postback' && event.postback.params?.date) {
    dayKey = event.postback.params.date; // already "yyyy-MM-dd"
  } else {
    return; // follow / unfollow / etc.: nothing to do
  }

  if (!dayKey) {
    replyMessage_(event.replyToken, [textMessage_(helpText_(), true)]);
    return;
  }

  showLoading_(event.source?.userId); // typing dots while the calendar and AI calls run
  replyMessage_(event.replyToken, [buildDayMessage(dayKey)]);
}

/** LINE may redeliver a webhook; skip any event we've already handled. */
function isDuplicateEvent_(event) {
  const id = event.webhookEventId;
  if (!id) return false;
  const cache = CacheService.getScriptCache();
  if (cache.get('evt:' + id)) return true;
  cache.put('evt:' + id, '1', 600);
  return false;
}


// ======= DAILY PUSH (time-driven trigger) =======
function sendDailySummary() {
  const owner = PropertiesService.getScriptProperties().getProperty('LINE_OWNER_USER_ID');
  if (!owner) throw new Error('Missing script property: LINE_OWNER_USER_ID');
  try {
    pushMessage_(owner, [buildDayMessage(todayKey_())]);
  } catch (err) {
    alertOwner_('Daily summary', err);
    throw err; // also shows as a failed execution in Apps Script
  }
}

/**
 * Run once from the editor (and again after changing DAILY_SUMMARY_HOUR).
 * Removes any old sendDailySummary triggers first, so you never get the summary twice.
 */
function setupTriggers() {
  const hour = Number(PropertiesService.getScriptProperties().getProperty('DAILY_SUMMARY_HOUR') || 6);
  ScriptApp.getProjectTriggers()
    .filter(t => ['sendDailySummary', 'checkReminders', 'backfillFileSummaries', 'refreshWeather'].includes(t.getHandlerFunction()))
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendDailySummary').timeBased().everyDays(1).atHour(hour).inTimezone(TZ).create();
  ScriptApp.newTrigger('checkReminders').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('backfillFileSummaries').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('refreshWeather').timeBased().everyHours(1).create();
  refreshWeather(); // have a forecast saved right away
  console.log(`Daily summary at ${hour}:00–${hour + 1}:00 Bangkok time; reminders checked every 5 minutes; missing file summaries filled hourly; weather refreshed hourly.`);
}


// ======= RICH MENU =======
/** The bot has no rich menu. If one was set up earlier, run this once from the editor to remove it. */
function removeRichMenu() {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_ACCESS_TOKEN');
  const headers = { Authorization: 'Bearer ' + token };
  const list = JSON.parse(UrlFetchApp.fetch('https://api.line.me/v2/bot/richmenu/list', { headers }).getContentText()).richmenus || [];
  list.forEach(m => UrlFetchApp.fetch('https://api.line.me/v2/bot/richmenu/' + m.richMenuId, { method: 'delete', headers }));
  console.log(`Removed ${list.length} rich menu(s).`);
}


// ======= ERROR ALERTS =======
/**
 * Tells you in LINE when a part of the bot fails (calendar, weather, AI, webhook).
 * Each source alerts at most once every 6 hours, so a long outage doesn't flood the chat.
 */
function alertOwner_(source, err) {
  console.error(`[${source}]`, err && err.stack || err);
  try {
    const cache = CacheService.getScriptCache();
    const key = 'alert:' + source;
    if (cache.get(key)) return;
    cache.put(key, '1', 6 * 60 * 60);

    const owner = PropertiesService.getScriptProperties().getProperty('LINE_OWNER_USER_ID');
    if (!owner) return;
    const detail = String(err && err.message || err).slice(0, 300);
    pushMessage_(owner, [textMessage_(
      `${BOT_NAME} problem: ${source}\n${detail}\n\nOther parts still work. Alerts for ${source} are paused for 6 hours.`)]);
  } catch (e) {
    console.error('alertOwner_ failed:', e); // never let an alert break the main flow
  }
}


// ======= LINE API =======
// ======= BUTTON STYLE =======
// Cards are written with ordinary LINE buttons; just before sending, their footer is redrawn as a light
// row of text buttons under a hairline (like an iOS alert), so every card's buttons look the same.
const BUTTON_TONES = {
  danger: ['Delete', 'Undo', 'Undo all', 'Remove'],
};


// ======= THAI LINE HEIGHT =======
/**
 * In LINE a line with Thai is taller than an English-only line, so in a row where an English label
 * or time sits beside Thai text, the two start at different heights. For every row (horizontal or
 * baseline box) that holds Thai, the first text of each column gets an invisible Thai letter with
 * marks above and below (ญู้, fully transparent), so every column's first line has the same height.
 * Runs on every card before sending; rows with no Thai are left alone.
 */
const THAI_RE = /[\u0E00-\u0E7F]/;
const THAI_FILLER = { type: 'span', text: '\u0E0D\u0E39\u0E49', color: '#00000000' };

function alignThaiRows_(message) {
  if (message?.type !== 'flex') return;
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'box' && (node.layout === 'horizontal' || node.layout === 'baseline')) {
      // A one-line text in a fixed-width column (timeline times) is left alone: the filler would push it past
      // the column and LINE would cut it ("12:0…"). Those columns are lined up by hand with paddingTop.
      const firsts = (node.contents || []).map(c => firstText_(c)).filter(Boolean);
      if (firsts.some(t => t._fixed && !t.wrap)) { firsts.forEach(t => delete t._fixed); (node.contents || []).forEach(walk); return; }
      const hasThai = firsts.some(t => THAI_RE.test(t.text || ''));
      firsts.forEach(t => delete t._fixed);
      if (hasThai && firsts.length > 1) firsts.forEach(addThaiFiller_);
    }
    (node.contents || []).forEach(walk);
    ['header', 'hero', 'body', 'footer'].forEach(k => node[k] && walk(node[k]));
  };
  walk(message.contents);
}

/** The first text in a column: the text itself, or the first text at the top of a vertical box. */
function firstText_(c, fixed) {
  if (!c) return null;
  if (c.type === 'text') { if (fixed) c._fixed = true; return c; }
  if (c.type === 'box' && c.layout === 'vertical') return firstText_((c.contents || [])[0], fixed || Boolean(c.width));
  return null;
}

function addThaiFiller_(t) {
  if (t._thaiFilled || !t.text) return;
  if (!t.contents || !t.contents.length) {
    t.contents = [{ type: 'span', text: t.text, color: t.color, weight: t.weight, size: t.size }];
  }
  t.contents = t.contents.concat([Object.assign({}, THAI_FILLER)]);
  t._thaiFilled = true;
}

function styleButtons_(message) {
  const bubbles = message?.type === 'flex'
    ? (message.contents.type === 'carousel' ? message.contents.contents : [message.contents]) : [];
  bubbles.forEach(bubble => {
    const buttons = (bubble.footer?.contents || []).filter(c => c.type === 'button');
    if (!buttons.length) return;
    const row = [];
    buttons.forEach((b, i) => {
      if (i > 0) row.push({ type: 'separator', color: THEME.line });
      const label = b.action.label;
      const color = b.style === 'primary' ? (b.color === THEME.redday ? THEME.redday : THEME.workday)
        : BUTTON_TONES.danger.includes(label) ? THEME.redday : THEME.ink;
      row.push({
        type: 'box', layout: 'vertical', flex: 1, paddingAll: '14px', action: b.action,
        contents: [{ type: 'text', text: label, size: 'sm', weight: b.style === 'primary' ? 'bold' : 'regular', color, align: 'center' }],
      });
    });
    bubble.footer = {
      type: 'box', layout: 'vertical', paddingAll: '0px',
      contents: [{ type: 'separator', color: THEME.line }, { type: 'box', layout: 'horizontal', contents: row }],
    };
  });
}

function lineApi_(path, payload) {
  (payload.messages || []).forEach(styleButtons_); // one button style for every card
  (payload.messages || []).forEach(alignThaiRows_); // English and Thai side by side sit level
  // No suggestion chips under messages: Edit on each card covers what they did. Delete this line to bring them back.
  (payload.messages || []).forEach(m => { delete m.quickReply; });
  const token = PropertiesService.getScriptProperties().getProperty('LINE_ACCESS_TOKEN');
  if (!token) throw new Error('Missing script property: LINE_ACCESS_TOKEN');
  const res = UrlFetchApp.fetch('https://api.line.me' + path, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(payload, (k, v) => (k === '_fallback' || k === '_thaiFilled' ? undefined : v)),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    console.error(`LINE ${path} → HTTP ${code}: ${res.getContentText()}`);
    // LINE refused a card (400 = a layout LINE doesn't accept): tell the owner instead of staying silent.
    if (code === 400 && (path.endsWith('/reply') || path.endsWith('/push')) && !payload._fallback) {
      alertOwner_('LINE card', new Error(res.getContentText().slice(0, 300)));
      if (payload.replyToken) {
        const text = (payload.messages || []).map(m => m.altText || m.text).filter(Boolean).join('\n') || 'Done.';
        return lineApi_(path, { replyToken: payload.replyToken, _fallback: true, messages: [{ type: 'text', text: text.slice(0, 1000) }] });
      }
    }
  }
  return code;
}

let MISSED_NOTICE_ = null; // overdue reminders, added in front of the next reply (see overdueRemindersNotice_)

function replyMessage_(replyToken, messages) {
  if (!replyToken) return;
  if (MISSED_NOTICE_ && messages.length < 5) { messages.unshift(MISSED_NOTICE_); MISSED_NOTICE_ = null; }
  return lineApi_('/v2/bot/message/reply', { replyToken, messages });
}

/** Reply, or push instead if the reply token expired (slow photo or AI calls can outlast it). */
function respond_(event, messages) {
  const code = replyMessage_(event.replyToken, messages);
  if ((code < 200 || code >= 300) && event.source?.userId) pushMessage_(event.source.userId, messages);
}

function pushMessage_(to, messages) {
  lineApi_('/v2/bot/message/push', { to, messages });
}

function showLoading_(userId) {
  if (!userId) return;
  try {
    lineApi_('/v2/bot/chat/loading/start', { chatId: userId, loadingSeconds: 30 });
  } catch (err) {
    console.warn('Loading animation failed:', err);
  }
}

function textMessage_(text, withQuickReply = false) {
  const msg = { type: 'text', text };
  if (withQuickReply) msg.quickReply = QUICK_REPLY;
  return msg;
}


// ======= DATES =======
// Every day is handled as a "yyyy-MM-dd" string in Bangkok time, so the
// script's own time zone setting can no longer shift dates.
function todayKey_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function keyToDate_(key) {
  return new Date(`${key}T00:00:00${TZ_OFFSET}`); // Bangkok midnight of that day
}

function addDays_(key, n) {
  return Utilities.formatDate(new Date(keyToDate_(key).getTime() + n * DAY_MS), TZ, 'yyyy-MM-dd');
}

function weekdayIndex_(key) {
  return Number(Utilities.formatDate(keyToDate_(key), TZ, 'u')) % 7; // 0 = Sunday … 6 = Saturday
}

/** Builds a key only if the date really exists (rejects 31/02, 00/13, ...). */
function makeKey_(y, m, d) {
  if (y > 2400) y -= 543;   // Buddhist year, e.g. 2569 → 2026
  if (y < 100) y += 2000;   // 2-digit year
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Returns "yyyy-MM-dd" or null. */
function parseFlexibleDate(input) {
  const text = String(input).toLowerCase().trim();
  const today = todayKey_();
  const thisYear = Number(today.slice(0, 4));
  let m;

  // Upcoming date when no year is given (a date already past rolls to next year)
  const upcoming = (month, day, year) => {
    if (year) return makeKey_(year, month, day);
    const key = makeKey_(thisYear, month, day);
    return key && key < today ? makeKey_(thisYear + 1, month, day) : key;
  };

  // 1. Keywords (English + Thai)
  if (/^(today|daily summary|events? summary|วันนี้)/.test(text)) return today;
  if (/^(day after tomorrow|มะรืน)/.test(text)) return addDays_(today, 2);
  if (/^(tomorrow|tmr|พรุ่งนี้)/.test(text)) return addDays_(today, 1);
  if (/^(yesterday|เมื่อวาน)/.test(text)) return addDays_(today, -1);

  // 2. ISO yyyy-mm-dd
  if ((m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return makeKey_(+m[1], +m[2], +m[3]);

  // 3. dd/mm[/yyyy]  (also - or . as separator)
  if ((m = text.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?$/))) {
    return upcoming(+m[2], +m[1], m[3] ? +m[3] : null);
  }

  // 4. "N days ago"  (must come before "N days", which used to swallow it)
  if ((m = text.match(/^(\d+)\s+days?\s+ago$/))) return addDays_(today, -Number(m[1]));

  // 5. "in N days" / "N days later" / "N days from now"
  if ((m = text.match(/^(?:in\s+)?(\d+)\s+days?(?:\s+(?:later|from\s+now))?$/))) return addDays_(today, Number(m[1]));

  // 6. Weekend → Saturday
  if (/\bnext\s+weekend\b/.test(text)) return addDays_(today, ((6 - weekdayIndex_(today) + 7) % 7) + 7);
  if (/\bweekend\b/.test(text)) return addDays_(today, (6 - weekdayIndex_(today) + 7) % 7);

  // 7. "[next] monday" / "fri"
  m = text.match(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thur?s?|fri|sat)\b/);
  if (m) {
    const target = WEEKDAYS.indexOf(m[2].slice(0, 3));
    const start = m[1] ? 1 : 0; // "next" starts searching from tomorrow
    for (let i = 0; i < 7; i++) {
      const key = addDays_(today, start + i);
      if (weekdayIndex_(key) === target) return key;
    }
  }

  // 8. "May 25", "may 25th, 2026"
  const monthPattern = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
  if ((m = text.match(new RegExp(`\\b${monthPattern}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`)))) {
    return upcoming(MONTHS.indexOf(m[1]) + 1, +m[2], m[3] ? +m[3] : null);
  }
  // 9. "25 May", "25th may 2026"
  if ((m = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${monthPattern}(?:,?\\s+(\\d{4}))?\\b`)))) {
    return upcoming(MONTHS.indexOf(m[2]) + 1, +m[1], m[3] ? +m[3] : null);
  }

  return null;
}


// ======= CALENDAR =======
/** Returns normalized events overlapping [startKey, endKey) in Bangkok time, from every calendar. */
function getEventsRange_(startKey, endKey) {
  const timeMin = `${startKey}T00:00:00${TZ_OFFSET}`;
  const timeMax = `${endKey}T00:00:00${TZ_OFFSET}`; // exclusive, so no 23:59:59 gap
  const events = [];

  Object.entries(CALENDARS).forEach(([calendarId, calendarName]) => {
    try {
      const res = Calendar.Events.list(calendarId, {
        timeMin, timeMax, timeZone: TZ, singleEvents: true, orderBy: 'startTime', maxResults: 250,
      });
      (res.items || []).forEach(item => {
        if (item.status === 'cancelled') return;
        const allDay = Boolean(item.start.date);
        const start = allDay ? keyToDate_(item.start.date) : new Date(item.start.dateTime);
        const end = allDay ? keyToDate_(item.end.date) : new Date(item.end?.dateTime || item.start.dateTime);
        events.push({
          id: item.id,
          calendarId,
          title: item.summary || '(No title)',
          calendar: calendarName,
          allDay,
          start,
          end,
          location: item.location || null,
          link: item.htmlLink || null,
        });
      });
    } catch (err) {
      alertOwner_(`Calendar (${calendarName})`, err);
    }
  });
  return events;
}

/** The events that fall on one day, sorted (all-day first, then by time). */
function eventsOnDay_(events, dayKey) {
  const dayStart = keyToDate_(dayKey).getTime();
  const dayEnd = dayStart + DAY_MS;
  return events
    .filter(ev => ev.start.getTime() < dayEnd && (ev.end.getTime() > dayStart || ev.start.getTime() >= dayStart))
    .map(ev => Object.assign({}, ev, { startsBeforeDay: ev.start.getTime() < dayStart }))
    .sort((a, b) => (b.allDay - a.allDay) || (a.start - b.start));
}

/** Normalized events for one Bangkok day. */
function getCalendarEvents(dayKey) {
  return eventsOnDay_(getEventsRange_(dayKey, addDays_(dayKey, 1)), dayKey);
}

function timeLabel_(event) {
  if (event.allDay) return 'All day';
  if (event.startsBeforeDay) return '0:00';
  return Utilities.formatDate(event.start, TZ, 'H:mm');
}

/**
 * The calendar name is already shown under each event, so drop it from the start of the title:
 * "Work: Budget review" → "Budget review", "Personal - dentist" → "Dentist".
 */
function displayTitle_(event) {
  const names = [event.calendar, CALENDAR_SHORT[event.calendar]].filter(Boolean)
    .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const prefix = new RegExp(`^\\s*(?:${names.join('|')})\\b\\s*[-–—:|/,]*\\s*`, 'i');
  const cleaned = event.title.replace(prefix, '').trim();
  if (!cleaned) return event.title;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** Hide holidays (they go in the header) and anything EVENT_FILTERS in Config.gs hides. */
function visibleEvents_(events) {
  return events.filter(ev => {
    if (ev.calendar === 'Holiday') return false;
    const show = EVENT_FILTERS[ev.calendar];
    return show ? Boolean(show(ev.title || '')) : true;
  });
}


// ======= WEATHER (Open-Meteo, no key needed) =======
function getWeatherForecast(dayKey) {
  const fallback = text => ({ heading: 'Weather', note: text, forAI: `Weather\n${text}` });
  try {
    const daily = getForecastData_();
    const i = daily.time.indexOf(dayKey);
    if (i < 0) return fallback('No forecast available for this day.');

    const code = daily.weather_code[i];
    const heading = weatherCodeToDescription(code);
    const min = daily.temperature_2m_min[i], max = daily.temperature_2m_max[i];
    const uv = daily.uv_index_max[i];
    const rain = daily.precipitation_probability_max[i];

    const lines = [];
    if (min != null && max != null) lines.push(`Temp: ${min}°C – ${max}°C`);
    if (uv != null) lines.push(`UV Index: ${uv}`);
    if (rain != null) lines.push(`Chance of rain: ${rain}%`);
    lines.push(rainWindowsText_(daily.hourly?.[dayKey]));

    return {
      heading,
      code,
      min: min != null ? Math.round(min) : null,
      max: max != null ? Math.round(max) : null,
      uv: uv != null ? Math.round(uv) : null,
      rain,
      forAI: [heading, ...lines].join('\n'),
    };
  } catch (err) {
    alertOwner_('Weather', err);
    return fallback('Unable to fetch weather data right now.');
  }
}

/** One request covers 7 past + 16 future days; cached for 3 hours and shared by every lookup. */
/**
 * Weather comes from Open-Meteo. Its free tier often refuses Apps Script (every project shares Google's
 * addresses), so: an hourly job (refreshWeather) fetches in the background with retries, messages read the
 * saved copy, and if every try fails the last good forecast is used (it covers 16 days, so hours-old is fine).
 */
const WEATHER = {
  freshSeconds: 3 * 60 * 60,      // a fetched forecast is used as-is for 3 hours
  maxStaleHours: 48,              // after that the saved copy is still used, up to 2 days old
  chunk: 8000,                    // Script Properties hold 9 KB each, so the saved copy is split
};

/** Open-Meteo forecast for HOME (Config.gs). */
function weatherUrl_() {
  return `https://api.open-meteo.com/v1/forecast?latitude=${HOME.lat}&longitude=${HOME.lng}` +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max' +
    `&hourly=precipitation_probability,temperature_2m,uv_index&timezone=${encodeURIComponent(TZ)}&forecast_days=16&past_days=7`;
}

function getForecastData_() {
  const cache = CacheService.getScriptCache();
  const key = `weather4:${cacheSalt_()}`;
  const cached = cache.get(key);
  if (cached) return JSON.parse(cached);

  try {
    return fetchForecast_(2); // nothing saved recently: try now (short, so the reply isn't slow)
  } catch (err) {
    const last = loadLastForecast_();
    if (last) {
      console.warn('Open-Meteo failed, using the forecast saved', Math.round((Date.now() - last.savedAt) / 36e5), 'h ago:', err.message);
      cache.put(key, JSON.stringify(last.daily), 15 * 60); // don't hammer Open-Meteo; retry in 15 minutes
      return last.daily;
    }
    throw err;
  }
}

/** Hourly trigger (setupTriggers): keeps a fresh forecast saved so messages never wait for Open-Meteo. */
function refreshWeather() {
  try {
    fetchForecast_(3);
  } catch (err) {
    console.warn('Weather refresh failed; the saved forecast stays in use:', err.message);
  }
}

/** Fetches with retries (429 / 5xx / network), then saves it to the cache and to the last-good copy. */
function fetchForecast_(tries) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = UrlFetchApp.fetch(weatherUrl_(), { muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code === 200) {
        const daily = parseForecast_(JSON.parse(res.getContentText()));
        CacheService.getScriptCache().put(`weather4:${cacheSalt_()}`, JSON.stringify(daily), WEATHER.freshSeconds);
        saveLastForecast_(daily);
        return daily;
      }
      lastErr = new Error(`Open-Meteo HTTP ${code}`);
      if (code !== 429 && code < 500) break; // a real error: retrying won't help
    } catch (err) {
      lastErr = err;
    }
    if (attempt < tries) Utilities.sleep(1500 * attempt);
  }
  throw lastErr;
}

function parseForecast_(json) {
  const daily = json.daily;
  // Hourly rain chance grouped by day: { "2026-12-09": [0, 0, 5, …24 values] }
  // Hourly temperature and UV the same way, for weather questions.
  daily.hourly = {};
  daily.hourlyTemp = {};
  daily.hourlyUv = {};
  const h = json.hourly || {};
  (h.time || []).forEach((t, i) => {
    const day = t.slice(0, 10);
    (daily.hourly[day] = daily.hourly[day] || []).push(h.precipitation_probability[i]);
    (daily.hourlyTemp[day] = daily.hourlyTemp[day] || []).push(h.temperature_2m?.[i] != null ? Math.round(h.temperature_2m[i]) : null);
    (daily.hourlyUv[day] = daily.hourlyUv[day] || []).push(h.uv_index?.[i] != null ? Math.round(h.uv_index[i]) : null);
  });
  return daily;
}

/** The last good forecast, kept in Script Properties (split into 8 KB pieces) so it survives cache resets. */
function saveLastForecast_(daily) {
  const props = PropertiesService.getScriptProperties();
  const text = JSON.stringify({ savedAt: Date.now(), daily });
  const parts = [];
  for (let i = 0; i < text.length; i += WEATHER.chunk) parts.push(text.slice(i, i + WEATHER.chunk));
  const old = Number(props.getProperty('WEATHER_LAST_PARTS') || 0);
  const values = { WEATHER_LAST_PARTS: String(parts.length) };
  parts.forEach((p, i) => { values['WEATHER_LAST_' + i] = p; });
  props.setProperties(values);
  for (let i = parts.length; i < old; i++) props.deleteProperty('WEATHER_LAST_' + i);
}

function loadLastForecast_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const n = Number(props.getProperty('WEATHER_LAST_PARTS') || 0);
    if (!n) return null;
    let text = '';
    for (let i = 0; i < n; i++) text += props.getProperty('WEATHER_LAST_' + i) || '';
    const last = JSON.parse(text);
    if (Date.now() - last.savedAt > WEATHER.maxStaleHours * 36e5) return null;
    return last;
  } catch (err) {
    console.warn('Saved forecast unreadable:', err.message);
    return null;
  }
}

/** "Rain by hour: 14:00–17:00 (up to 70%)" — hours at 40% or more, grouped into windows. */
function rainWindowsText_(hours) {
  if (!hours || !hours.length) return 'Rain by hour: not available';
  const windows = [];
  hours.forEach((p, h) => {
    if (p == null || p < 40) return;
    const last = windows[windows.length - 1];
    if (last && last.end === h) { last.end = h + 1; last.max = Math.max(last.max, p); }
    else windows.push({ start: h, end: h + 1, max: p });
  });
  if (!windows.length) return 'Rain by hour: no hour at 40% or more';
  const hh = h => `${String(h % 24).padStart(2, '0')}:00`;
  return 'Rain by hour: ' + windows.map(w => `${hh(w.start)}–${hh(w.end)} (up to ${w.max}%)`).join(', ');
}

function weatherCodeToDescription(code) {
  const map = {
    0: 'Clear Sky', 1: 'Mainly Clear', 2: 'Partly Cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Depositing Rime Fog',
    51: 'Light Drizzle', 53: 'Moderate Drizzle', 55: 'Dense Drizzle',
    56: 'Light Freezing Drizzle', 57: 'Dense Freezing Drizzle',
    61: 'Slight Rain', 63: 'Moderate Rain', 65: 'Heavy Rain',
    66: 'Light Freezing Rain', 67: 'Heavy Freezing Rain',
    71: 'Slight Snow Fall', 73: 'Moderate Snow Fall', 75: 'Heavy Snow Fall', 77: 'Snow Grains',
    80: 'Slight Rain Showers', 81: 'Moderate Rain Showers', 82: 'Violent Rain Showers',
    85: 'Snow Showers', 86: 'Heavy Snow Showers',
    95: 'Thunderstorm', 96: 'Thunderstorm with Hail', 99: 'Heavy Thunderstorm with Hail',
  };
  return map[code] || 'Weather';
}


// ======= AI PROMPT =======
function buildAIPrompt_(dayKey, events, weather, holidayName) {
  const date = keyToDate_(dayKey);
  const isWeekend = [0, 6].includes(weekdayIndex_(dayKey));
  const dayType = holidayName ? `public holiday (${holidayName})` : isWeekend ? 'weekend' : 'weekday';

  const hm = d => Utilities.formatDate(d, TZ, 'H:mm');
  const schedule = events.length
    ? events.map(ev => {
        const when = ev.allDay ? 'All day' : `${timeLabel_(ev)}–${hm(ev.end)}`;
        const where = ev.location ? ` @ ${ev.location}` : '';
        return `- ${when} ${displayTitle_(ev)} — ${ev.calendar}${where}`;
      }).join('\n')
    : 'No events scheduled.';

  // Gaps between timed events, so the AI can judge travel and meals.
  const timed = events.filter(ev => !ev.allDay).sort((a, b) => a.start - b.start);
  const gaps = [];
  for (let i = 1; i < timed.length; i++) {
    const mins = Math.round((timed[i].start - timed[i - 1].end) / 60000);
    gaps.push(`- ${hm(timed[i - 1].end)} to ${hm(timed[i].start)}: ${mins < 0 ? 'overlap' : mins + ' min'} ` +
      `(${displayTitle_(timed[i - 1])} → ${displayTitle_(timed[i])})`);
  }

  return [
    `Date: ${Utilities.formatDate(date, TZ, 'EEEE, dd MMM yyyy')}`,
    `Day type: ${dayType}`,
    '',
    'Schedule:',
    schedule,
    ...(gaps.length ? ['', 'Gaps between events:', ...gaps] : []),
    '',
    ...travelSection_(events),
    'Weather:',
    weather.forAI,
  ].join('\n');
}

/** "Leave 7:35 · 32 min" under an event; red "Tight" when the previous event ends too late. */
function travelLine_(t) {
  if (!t) return [];
  const hm = Utilities.formatDate(t.leave, TZ, 'H:mm');
  const text = t.tight ? `Tight · leave ${hm} · ${t.mins} min drive` : `Leave ${hm} · ${t.mins} min${t.source === 'maps' ? '' : ' (est.)'}`;
  return [{ type: 'text', text, size: 'xs', color: t.tight ? '#DC2626' : THEME.muted, margin: 'xs', wrap: true }];
}

/** Travel lines for AI prompts; empty when nothing needs a drive. */
function travelSection_(events) {
  let lines = [];
  try { lines = travelTextForAI_(events); } catch (err) { console.warn('Travel for AI failed:', err.message); }
  return lines.length ? ['Leave times (computed; use these exact times, do not recompute):', ...lines, ''] : [];
}


// ======= ICONS =======
// Noto Emoji (Google, Apache 2.0), full colour. LINE flex can only show PNG/JPEG from https URLs,
// so the SVG from Iconify is converted to PNG by images.weserv.nl. Both are free and need no key.
function iconUrl_(name) {
  const svg = `api.iconify.design/noto/${name}.svg?width=128&height=128`;
  return `https://images.weserv.nl/?url=${encodeURIComponent(svg)}&output=png`;
}

function weatherIconName_(code) {
  if (code === 0) return 'sun';
  if (code === 1) return 'sun-behind-small-cloud';
  if (code === 2) return 'sun-behind-cloud';
  if (code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 80 && code <= 82) return 'sun-behind-rain-cloud'; // showers
  if (code >= 51 && code <= 67) return 'cloud-with-rain';       // drizzle and rain
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'cloud-with-snow';
  if (code >= 95) return 'cloud-with-lightning-and-rain';
  return 'thermometer';
}


/** Small Lucide line icon in one colour (light cards only; the day card uses Noto weather icons). */
function lucideUrl_(name, color) {
  const svg = `api.iconify.design/lucide/${name}.svg?color=${encodeURIComponent(color)}&width=48&height=48`;
  return `https://images.weserv.nl/?url=${encodeURIComponent(svg)}&output=png`;
}

/** Card kinds: one icon and one colour each. Everything else on the card stays neutral. */
const CARD_KINDS = {
  weather:  { icon: 'cloud-sun',     color: '#D97706' },
  answer:   { icon: 'book-open',     color: '#2F5BEA' },
  newEvent: { icon: 'calendar-plus', color: '#2F5BEA' },
  edit:     { icon: 'pencil',        color: '#D97706' },
  remove:   { icon: 'trash-2',       color: '#D9443A' },
  photo:    { icon: 'image',         color: '#7C3AED' },
  reminder: { icon: 'bell',          color: '#16A34A' },
  due:      { icon: 'bell-ring',     color: '#16A34A' },
  expense:  { icon: 'receipt',       color: '#EA580C' },
  income:   { icon: 'banknote',      color: '#16A34A' },
  money:    { icon: 'wallet',        color: '#0D9488' },
  muted:    { icon: 'bell-off',      color: '#6B7280' },
  calendar: { icon: 'calendar',      color: '#2F5BEA' }, // calendar answers; colour follows the answer (free = green …)
  file:     { icon: 'file-text',     color: '#475569' }, // saved files (Files.gs)
};

/**
 * Top of every light card (everything except the day, week and calendar-answer cards):
 * a small icon in a soft tinted square + coloured label, then the title in dark bold.
 */
function cardHead_({ kind, label, title, subtitle, color }) {
  const base = CARD_KINDS[kind] || CARD_KINDS.answer;
  const k = color ? { icon: base.icon, color } : base;
  const head = [{
    type: 'box', layout: 'horizontal', spacing: 'md', alignItems: 'center',
    contents: [
      {
        type: 'box', layout: 'vertical', width: '28px', height: '28px', cornerRadius: '8px', flex: 0,
        backgroundColor: k.color + '1A', justifyContent: 'center', alignItems: 'center',
        contents: [{ type: 'image', url: lucideUrl_(k.icon, k.color), size: '16px', aspectRatio: '1:1' }],
      },
      { type: 'text', text: label, size: 'xs', weight: 'bold', color: k.color, flex: 1 },
    ],
  }, { type: 'text', text: title, size: 'lg', weight: 'bold', color: THEME.ink, wrap: true, margin: 'lg' }];
  if (subtitle) head.push({ type: 'text', text: subtitle, size: 'sm', color: THEME.muted, wrap: true, margin: 'xs' });
  return head;
}


/**
 * One "label  value" line for card details (When, Calendar, Place, Category …).
 * Labels sit in a fixed column and values start at the same left edge, so long values wrap neatly
 * under themselves instead of leaving a lone word on the right. Label and value share the text size,
 * so their first lines sit on the same baseline.
 */
const FIELD_LABEL_WIDTH = '80px';

// ======= TAP LINKS =======
/** Google Maps search for a place name (opens the Maps app on the phone). */
function mapsUrl_(place) {
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place);
}

/** Google Calendar on that day, for when there is no link to the event itself. */
function calendarDayUrl_(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  return `https://calendar.google.com/calendar/r/day/${y}/${m}/${d}`;
}

/** "Place" row: the place in link blue; tap opens it in Google Maps. */
function placeRow_(place, extra) {
  return fieldRow_('Place', place, THEME.workday, Object.assign({
    action: { type: 'uri', label: 'Open in Maps', uri: mapsUrl_(place) },
  }, extra || {}));
}
/**
 * Thai text gets a taller line than English text in LINE, so "Place" (English) and a Thai place name
 * sat on different baselines. Ending every label and value with an invisible Thai letter gives every
 * line the same height, so they line up whatever the language.
 */
function fieldRow_(label, value, color, extra) {
  // Baseline layout lines up label and value; alignThaiRows_ evens the line height when the value is Thai.
  return Object.assign({
    type: 'box', layout: 'baseline', spacing: 'md',
    contents: [
      { type: 'text', text: label, size: 'sm', color: THEME.faint, flex: 1 },
      { type: 'text', text: String(value || '–'), size: 'sm', wrap: true, flex: 2, color: color || THEME.ink },
    ],
  }, extra || {});
}


// ======= FLEX MESSAGE =======
// One solid colour block for the date, a clean timeline, weather with a single icon and a rain bar.
const THEME = {
  ink: '#111827',
  text: '#374151',
  muted: '#6B7280',
  faint: '#9CA3AF',
  line: '#EEF0F3',
  track: '#E5E7EB',
  workday: '#2F5BEA',
  redday: '#D9443A',
};


/** Builds the full LINE flex message for one day. */
function buildDayMessage(dayKey) {
  const date = keyToDate_(dayKey);
  const allEvents = getCalendarEvents(dayKey);
  const events = visibleEvents_(allEvents);
  const weather = getWeatherForecast(dayKey);

  const holiday = allEvents.find(ev => ev.calendar === 'Holiday');
  const holidayName = holiday ? holiday.title : null;
  const isRedDay = Boolean(holidayName) || [0, 6].includes(weekdayIndex_(dayKey));

  const suggestions = AI_GPT(buildAIPrompt_(dayKey, events, weather, holidayName))
    .split('\n')
    .map(line => line.replace(/\*\*/g, '').replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean); // empty text makes LINE reject the whole flex message

  let altText = `${Utilities.formatDate(date, TZ, 'EEE d MMM')}: no events`;
  if (events.length) {
    altText = `${timeLabel_(events[0])} ${displayTitle_(events[0])}${events.length > 1 ? ` +${events.length - 1} more` : ''}`;
  }

  let travel = {};
  try { travel = leaveTimes_(events); } catch (err) { console.warn('Leave times failed:', err.message); }
  const bubble = {
    type: 'bubble',
    size: 'mega',
    header: cardHeader_(dayKey, weather, holidayName, isRedDay),
    body: { type: 'box', layout: 'vertical', paddingAll: '0px', contents: cardRows_(events, travel) },
    styles: { header: { separator: false }, body: { separator: true, separatorColor: THEME.line } },
  };
  if (suggestions.length) {
    bubble.footer = cardSuggestions_(suggestions);
    bubble.styles.footer = { separator: true, separatorColor: THEME.line, backgroundColor: '#F6F7F9' };
  }
  return { type: 'flex', altText: altText.slice(0, 400), quickReply: QUICK_REPLY, contents: bubble };
}

/** Date, then one line of weather. Weekends and holidays show the date in red. Tap: opens the day in Google Calendar. */
function cardHeader_(dayKey, w, holidayName, isRedDay) {
  const date = keyToDate_(dayKey);
  const sameYear = dayKey.slice(0, 4) === todayKey_().slice(0, 4);
  const title = Utilities.formatDate(date, TZ, sameYear ? 'EEEE d MMM' : 'EEEE d MMM yyyy');
  const weather = [];
  if (w && !w.note) {
    if (w.heading) weather.push(w.heading);
    if (w.max != null && w.min != null) weather.push(`${w.max}° / ${w.min}°`);
    if (w.rain != null && w.rain >= 30) weather.push(`rain ${w.rain}%`);
  }
  const contents = [{ type: 'text', text: title, size: 'lg', weight: 'bold', color: isRedDay ? THEME.redday : THEME.ink, wrap: true }];
  if (holidayName) contents.push({ type: 'text', text: holidayName, size: 'sm', color: THEME.redday, wrap: true, margin: 'xs' });
  contents.push({ type: 'text', text: weather.join(' · ') || (w && w.note) || ' ', size: 'sm', color: THEME.muted, wrap: true, margin: 'sm' });
  return {
    type: 'box', layout: 'vertical', paddingAll: '20px', paddingBottom: '16px',
    action: { type: 'uri', label: 'Open in Calendar', uri: calendarDayUrl_(dayKey) },
    contents,
  };
}

/** One row per event: time, a bar in the calendar's colour, title, "Calendar · Place", leave time. */
function cardRows_(events, travel) {
  travel = travel || {};
  if (!events.length) {
    return [{ type: 'box', layout: 'vertical', paddingAll: '20px',
      contents: [{ type: 'text', text: 'Nothing scheduled', size: 'sm', color: THEME.muted }] }];
  }
  const rows = [];
  events.forEach((ev, i) => {
    if (i > 0) rows.push({ type: 'separator', color: THEME.line });
    const color = CALENDAR_COLORS[ev.calendar] || THEME.faint;
    let place = '';
    try { const p = placeOf_(ev); place = p && p.key !== 'home' ? p.name : ''; } catch (e) { place = ''; }
    if (!place && ev.location) place = String(ev.location).split(',')[0].trim();
    const sub = [CALENDAR_SHORT[ev.calendar] || ev.calendar, place].filter(Boolean).join(' · ');
    const t = travel[ev.id];
    const lines = [
      { type: 'text', text: displayTitle_(ev), size: 'md', weight: 'bold', color: THEME.ink, wrap: true, maxLines: 2 },
      { type: 'text', text: sub || ' ', size: 'sm', color: THEME.muted, wrap: true, margin: 'xs' },
    ];
    if (t) {
      const hm = Utilities.formatDate(t.leave, TZ, 'H:mm');
      lines.push({ type: 'text', size: 'sm', margin: 'sm', wrap: true, color: t.tight ? '#DC2626' : THEME.workday,
        text: `${t.tight ? 'Tight · leave' : 'Leave'} ${hm} · ${t.mins} min${t.source === 'maps' ? '' : ' (est.)'}` });
    }
    const row = {
      type: 'box', layout: 'horizontal', paddingAll: '16px', paddingStart: '20px', paddingEnd: '20px', spacing: 'md',
      contents: [
        { type: 'box', layout: 'vertical', width: '52px', flex: 0, contents: [
          { type: 'text', text: timeLabel_(ev), size: ev.allDay ? 'xs' : 'md', color: THEME.text, wrap: true }] },
        { type: 'box', layout: 'vertical', width: '3px', cornerRadius: '2px', backgroundColor: color, contents: [] },
        { type: 'box', layout: 'vertical', flex: 1, contents: lines },
      ],
    };
    if (ev.link) row.action = { type: 'uri', label: 'Open event', uri: ev.link };
    rows.push(row);
  });
  return rows;
}

/** The AI's tips in the grey footer. Any "Label:" prefix the AI adds is dropped. */
function cardSuggestions_(lines) {
  const items = [{ type: 'text', text: 'SUGGESTIONS', size: 'xs', weight: 'bold', color: THEME.muted }];
  lines.forEach(line => items.push({ type: 'text', text: line.replace(/^[^:：\d]{1,20}[:：]\s*/, ''), size: 'sm', color: THEME.ink, wrap: true, margin: 'md' }));
  return { type: 'box', layout: 'vertical', paddingAll: '20px', paddingTop: '16px', contents: items };
}

function headerBox_(dayKey, holidayName, isRedDay) {
  const date = keyToDate_(dayKey);
  const sameYear = dayKey.slice(0, 4) === todayKey_().slice(0, 4);
  const title = Utilities.formatDate(date, TZ, sameYear ? 'EEEE, d MMMM' : 'EEEE, d MMMM yyyy');

  let dayType = 'Workday';
  if (holidayName) dayType = `Public holiday · ${holidayName}`;
  else if (isRedDay) dayType = 'Weekend';

  return {
    type: 'box', layout: 'vertical', paddingAll: '20px', spacing: 'xs',
    backgroundColor: isRedDay ? THEME.redday : THEME.workday,
    action: { type: 'uri', label: 'Open in Calendar', uri: calendarDayUrl_(dayKey) },
    contents: [
      { type: 'text', text: relativeDayLabel_(dayKey), size: 'xs', weight: 'bold', color: '#FFFFFFB3' },
      { type: 'text', text: title, size: 'xl', weight: 'bold', color: '#FFFFFF', wrap: true },
      { type: 'text', text: dayType, size: 'sm', color: '#FFFFFFE6', wrap: true, margin: 'sm' },
    ],
  };
}

/** "Today", "Tomorrow", "In 5 days", "2 days ago" … */
function relativeDayLabel_(dayKey) {
  const diff = Math.round((keyToDate_(dayKey) - keyToDate_(todayKey_())) / DAY_MS);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
}

function divider_() {
  return { type: 'separator', margin: 'xl', color: THEME.line };
}

function section_(title, contents) {
  return {
    type: 'box', layout: 'vertical', margin: 'xl', spacing: 'lg',
    contents: [{ type: 'text', text: title, size: 'xs', weight: 'bold', color: THEME.faint }, ...contents],
  };
}

function scheduleRows_(events, travel) {
  travel = travel || {};
  if (!events.length) return [{ type: 'text', text: 'Nothing scheduled', size: 'sm', color: THEME.muted }];

  // Each row has a rail column: line above the dot, the dot, line below it (stretching to the row's
  // bottom). Rows have no gap between them, so the segments join into one continuous timeline.
  // Lines leaving an all-day event are dotted (flex has no dashed border, so they're stacks of 2px dots).
  const segment = (visible, extra) => Object.assign(
    { type: 'box', layout: 'vertical', width: '2px', offsetStart: '3px', backgroundColor: visible ? THEME.track : '#FFFFFF00', contents: [] },
    extra);
  const dot = () => ({ type: 'box', layout: 'vertical', width: '2px', height: '2px', cornerRadius: '1px', backgroundColor: '#C3C8D0', contents: [] });
  const dotted = (count, extra) => Object.assign(
    { type: 'box', layout: 'vertical', width: '2px', offsetStart: '3px', spacing: 'sm', contents: Array.from({ length: count }, dot) },
    extra);

  const rows = events.map((ev, i) => {
    const color = CALENDAR_COLORS[ev.calendar] || THEME.faint;
    const isFirst = i === 0;
    const isLast = i === events.length - 1;
    const row = {
      type: 'box', layout: 'horizontal', spacing: 'md',
      contents: [
        {
          type: 'box', layout: 'vertical', width: '48px', paddingTop: '1px',
          contents: [{ type: 'text', text: timeLabel_(ev), size: ev.allDay ? 'xs' : 'sm', weight: 'bold', color: THEME.ink }],
        },
        {
          type: 'box', layout: 'vertical', width: '8px',
          contents: [
            !isFirst && events[i - 1].allDay
              ? dotted(1, { height: '6px', justifyContent: 'center' })
              : segment(!isFirst, { height: '6px' }),
            { type: 'box', layout: 'vertical', width: '8px', height: '8px', cornerRadius: '4px', backgroundColor: color, contents: [] },
            !isLast && ev.allDay
              ? dotted(6, { flex: 1, paddingTop: '4px' })
              : segment(!isLast, { flex: 1 }),
          ],
        },
        {
          type: 'box', layout: 'vertical', flex: 1, paddingBottom: isLast ? '0px' : '16px',
          contents: [
            { type: 'text', text: displayTitle_(ev), size: 'sm', color: THEME.ink, wrap: true, maxLines: 2 },
            { type: 'text', text: CALENDAR_SHORT[ev.calendar] || ev.calendar, size: 'xs', color, margin: 'xs' },
            ...travelLine_(travel[ev.id]),
          ],
        },
      ],
    };
    if (ev.link) row.action = { type: 'uri', label: 'Open event', uri: ev.link };
    return row;
  });

  return [{ type: 'box', layout: 'vertical', spacing: 'none', contents: rows }];
}

function weatherRows_(w) {
  if (w.note) return [{ type: 'text', text: w.note, size: 'sm', color: THEME.muted, wrap: true }];

  const meta = [];
  if (w.rain != null) meta.push(`Rain ${w.rain}%`);
  if (w.uv != null) meta.push(`UV ${w.uv} ${uvLevel_(w.uv)}`);

  // Same columns as the schedule (48px time + 8px gap + 8px rail = 64px), so the weather text starts where event titles do.
  const rows = [{
    type: 'box', layout: 'horizontal', spacing: 'md', alignItems: 'center',
    contents: [
      { type: 'box', layout: 'vertical', width: '64px', flex: 0, contents: [ // 48 + 8 (gap) + 8 (rail)
        { type: 'image', url: iconUrl_(weatherIconName_(w.code)), size: '36px', aspectRatio: '1:1', align: 'start' }] },
      {
        type: 'box', layout: 'vertical', flex: 1,
        contents: [
          { type: 'text', text: w.heading, size: 'sm', weight: 'bold', color: THEME.ink, wrap: true },
          { type: 'text', text: meta.join('  ·  ') || ' ', size: 'xs', color: THEME.muted, margin: 'xs', wrap: true },
        ],
      },
      {
        type: 'box', layout: 'vertical', flex: 0,
        contents: [
          { type: 'text', text: w.max != null ? `${w.max}°` : '', size: 'lg', weight: 'bold', color: THEME.ink, align: 'end' },
          { type: 'text', text: w.min != null ? `${w.min}°` : '', size: 'xs', color: THEME.faint, align: 'end' },
        ],
      },
    ],
  }];

  return rows;
}

function uvLevel_(uv) {
  if (uv < 3) return 'low';
  if (uv < 6) return 'moderate';
  if (uv < 8) return 'high';
  if (uv < 11) return 'very high';
  return 'extreme';
}

/** Tips shown in one soft panel, separated by thin lines. Any "Label:" prefix the AI adds is dropped. */
function suggestionRows_(lines) {
  const items = [];
  lines.forEach((line, i) => {
    if (i > 0) items.push({ type: 'separator', margin: 'md', color: '#E8EBF0' });
    const text = line.replace(/^[^:：\d]{1,20}[:：]\s*/, '');
    items.push({ type: 'text', text, size: 'sm', color: THEME.ink, wrap: true, margin: i > 0 ? 'md' : 'none' });
  });
  return [{ type: 'box', layout: 'vertical', backgroundColor: '#F6F7F9', cornerRadius: '12px', paddingAll: '14px', contents: items }];
}


// ======= WEEK OVERVIEW =======
/** "week" / "this week" → from today; "next week" → from next Monday. Returns null for anything else. */
function parseWeekCommand_(text) {
  const t = text.toLowerCase().trim();
  if (/^(this\s+)?week$|^สัปดาห์นี้$|^อาทิตย์นี้$/.test(t)) return { key: todayKey_(), label: 'Next 7 days' };
  if (/^next\s+week$|^สัปดาห์หน้า$|^อาทิตย์หน้า$/.test(t)) {
    const today = todayKey_();
    const toMonday = ((1 - weekdayIndex_(today) + 7) % 7) || 7;
    return { key: addDays_(today, toMonday), label: 'Next week' };
  }
  return null;
}

/** One compact card for 7 days. Tapping a day opens that day's full card. */
function buildWeekMessage(startKey, label) {
  const endKey = addDays_(startKey, 7);
  const all = getEventsRange_(startKey, endKey);
  let daily = null;
  try { daily = getForecastData_(); } catch (err) { alertOwner_('Weather', err); }

  let total = 0;
  const rows = [];
  for (let i = 0; i < 7; i++) {
    const key = addDays_(startKey, i);
    const dayAll = eventsOnDay_(all, key);
    const events = visibleEvents_(dayAll);
    const holiday = dayAll.find(ev => ev.calendar === 'Holiday');
    const isRedDay = Boolean(holiday) || [0, 6].includes(weekdayIndex_(key));
    const isToday = key === todayKey_();
    total += events.length;

    // Same look as the day card: time, a bar in the calendar's colour, the title.
    const lines = events.slice(0, 3).map(ev => ({
      type: 'box', layout: 'horizontal', spacing: 'md',
      contents: [
        { type: 'box', layout: 'vertical', width: '40px', flex: 0, contents: [
          { type: 'text', text: ev.allDay ? 'All day' : timeLabel_(ev), size: 'xs', color: THEME.muted }] },
        { type: 'box', layout: 'vertical', width: '3px', cornerRadius: '2px', flex: 0,
          backgroundColor: CALENDAR_COLORS[ev.calendar] || THEME.faint, contents: [] },
        { type: 'text', text: displayTitle_(ev), size: 'sm', weight: 'bold', color: THEME.ink, flex: 1 },
      ],
    }));
    if (events.length > 3) lines.push({ type: 'text', text: `+${events.length - 3} more`, size: 'xs', color: THEME.muted });
    if (holiday) lines.unshift({ type: 'text', text: holiday.title, size: 'xs', color: THEME.redday, wrap: true });
    if (!events.length) lines.push({ type: 'text', text: 'Free', size: 'sm', color: THEME.faint });

    // Rain only when it's likely, so it stands out.
    const d = daily ? daily.time.indexOf(key) : -1;
    const rain = d >= 0 ? daily.precipitation_probability_max[d] : null;
    if (rain != null && rain >= 50) lines.push({ type: 'text', text: `Rain ${rain}%`, size: 'xs', color: THEME.workday });

    if (i > 0) rows.push({ type: 'separator', color: THEME.line });
    rows.push({
      type: 'box', layout: 'horizontal', spacing: 'md', paddingAll: '14px', paddingStart: '20px', paddingEnd: '20px',
      backgroundColor: isToday ? '#F5F8FF' : '#FFFFFF',
      action: { type: 'message', label: 'Open day', text: key },
      contents: [
        { type: 'box', layout: 'vertical', width: '40px', flex: 0, contents: [
          { type: 'text', text: Utilities.formatDate(keyToDate_(key), TZ, 'EEE').toUpperCase(), size: 'xxs', weight: 'bold', color: isRedDay ? THEME.redday : THEME.muted },
          { type: 'text', text: Utilities.formatDate(keyToDate_(key), TZ, 'd'), size: 'lg', weight: 'bold', color: isToday ? THEME.workday : (isRedDay ? THEME.redday : THEME.ink) },
        ] },
        { type: 'box', layout: 'vertical', flex: 1, spacing: 'sm', paddingTop: '2px', contents: lines },
      ],
    });
  }

  const range = `${Utilities.formatDate(keyToDate_(startKey), TZ, 'd MMM')} – ${Utilities.formatDate(keyToDate_(addDays_(startKey, 6)), TZ, 'd MMM')}`;
  return {
    type: 'flex',
    altText: `${label}: ${range}, ${total} event${total === 1 ? '' : 's'}`,
    quickReply: QUICK_REPLY,
    contents: {
      type: 'bubble', size: 'mega',
      header: {
        type: 'box', layout: 'vertical', paddingAll: '20px', paddingBottom: '16px',
        contents: [
          { type: 'text', text: range, size: 'lg', weight: 'bold', color: THEME.ink },
          { type: 'text', text: `${label} · ${total} event${total === 1 ? '' : 's'} · tap a day for details`, size: 'sm', color: THEME.muted, wrap: true, margin: 'sm' },
        ],
      },
      body: { type: 'box', layout: 'vertical', paddingAll: '0px', contents: rows },
      styles: { body: { separator: true, separatorColor: THEME.line } },
    },
  };
}


// ======= QUICK ADD =======
// "add team meeting 9:00 tomorrow" → the AI turns it into an event and picks the calendar.
// You get a preview card first: Add, Cancel, or tap a quick-reply chip to switch the calendar.
const ADD_PATTERN = /^(add|new|เพิ่ม|นัด)\s+([\s\S]+)/i;
const DRAFT_SECONDS = 30 * 60;

function writableCalendars_() {
  return Object.values(CALENDARS).filter(name => name !== 'Holiday');
}

function calendarIdFor_(name) {
  return Object.keys(CALENDARS).find(id => CALENDARS[id] === name);
}

// A function, not a constant: CALENDAR_GUIDE lives in FunctionAI.gs, which may load after this file.
function quickAddPrompt_() {
  return [
  'You turn one short chat message into one Google Calendar event for me. Reply with a single JSON object only, no prose, no code fences.',
  '',
  'Calendars:',
  CALENDAR_GUIDE,
  '',
  'Choosing the calendar:',
  '- Decide from what the event is, not only from keywords.',
  '- Use the example titles for each calendar as strong evidence: if the request resembles titles already in a calendar, use that calendar.',
  ...CALENDAR_RULES,
  '',
  'Other rules:',
  '- Resolve dates (today, tomorrow, friday, next week, Thai words such as พรุ่งนี้, วันศุกร์) against the current date given. With no date, use today if the time is still ahead, otherwise tomorrow.',
  '- Times are 24-hour HH:mm, Bangkok time. "9" or "9am" is 09:00, "2pm" or "บ่าย 2" is 14:00.',
  '- A part of the day is a time, not all day: morning / เช้า = 09:00, late morning / สาย = 10:30, noon / เที่ยง = 12:00, afternoon / บ่าย = 14:00, evening / เย็น = 17:00, night / ค่ำ = 19:00.',
  '- Only with no time or part of the day at all, make it all day. With a start but no end, end one hour later unless the kind of event clearly lasts longer.',
  '',
  'Wording: you do not have to copy my message. Make the event clean and easy to read:',
  '- The title is short and says what happens (and with what or whom if useful). Fix typos, drop filler words ("เพิ่ม event", "please add", dates, times, links), and reorder or reword freely.',
  '  e.g. "เพิ่ม event พรุ่งนี้เช้า ไปรับรถที่ส่งซ่อมที่ศูนย์บริการ Toyota รัชดา" → title "รับรถที่ซ่อม", location "Toyota รัชดา".',
  '- Write the title the way my existing titles in that calendar are written. Do not start it with the calendar name. Keep Thai words in Thai.',
  '- location: a tidy place name only (no link), if a place is mentioned.',
  '- description: anything useful that does not fit the title, such as a map link or other link, a phone number or notes. Otherwise null.',
  '- If the message is not something to add to a calendar, set error to a short reason; otherwise error is null.',
  '',
  'JSON shape:',
  `{"error": null, "calendar": "<one of: ${writableCalendars_().join(' | ')}>", "title": "...", "date": "yyyy-MM-dd", "allDay": false, "start": "HH:mm or null", "end": "HH:mm or null", "location": "... or null", "description": "... or null", "reason": "why this calendar, under 10 words"}`,
  ].join('\n');
}

function handleQuickAdd_(event, request) {
  showLoading_(event.source?.userId);
  let draft;
  try {
    draft = parseEventRequest_(request);
  } catch (err) {
    console.error('Quick add parse failed:', err.stack || err);
    replyMessage_(event.replyToken, [textMessage_(`Sorry, I couldn't turn that into an event. Try e.g. '${EXAMPLES.addEvent}'.`, true)]);
    return;
  }
  if (draft.error) {
    replyMessage_(event.replyToken, [textMessage_(`I didn't add anything: ${draft.error}`, true)]);
    return;
  }
  // Added straight away; the card has Edit and Delete if anything is wrong.
  try {
    const created = insertEvent_(draft);
    const msg = eventResultCard_('Event added', 'newEvent', draft, calendarIdFor_(draft.calendar), created.id, created.htmlLink);
    msg.quickReply = {
      items: [{ type: 'action', action: { type: 'message', label: 'Show that day', text: draft.date } }, ...QUICK_REPLY.items],
    };
    replyMessage_(event.replyToken, [msg]);
  } catch (err) {
    alertOwner_('Quick add', err);
    replyMessage_(event.replyToken, [textMessage_("Couldn't add the event to Google Calendar. Please send it again in a moment.", true)]);
  }
}

/** Asks the AI for the event, then checks every field so a bad answer can't create a broken event. */
function parseEventRequest_(request) {
  const names = writableCalendars_();
  const now = new Date();
  const prompt = [
    `Now: ${Utilities.formatDate(now, TZ, "EEEE yyyy-MM-dd HH:mm")} (Asia/Bangkok)`,
    '',
    'Recent titles in each calendar:',
    recentTitlesText_(),
    '',
    `Message: ${request}`,
  ].join('\n');

  const props = PropertiesService.getScriptProperties();
  const provider = (props.getProperty('AI_PROVIDER') || 'openai').toLowerCase();
  const nullable = type => ({ type: [type, 'null'] });
  const raw = AI_GPT(prompt, {
    system: quickAddPrompt_(),
    model: props.getProperty('QUICK_ADD_MODEL') || AI_CONFIG.quickAddModels[provider] || undefined,
    cache: false,
    throwOnError: true,
    maxOutputTokens: 800,
    // OpenAI only: the reply must match this shape, so it is always valid JSON with a real calendar name.
    jsonSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['error', 'calendar', 'title', 'date', 'allDay', 'start', 'end', 'location', 'description', 'reason'],
      properties: {
        error: nullable('string'),
        calendar: { type: 'string', enum: names },
        title: { type: 'string' },
        date: { type: 'string' },
        allDay: { type: 'boolean' },
        start: nullable('string'),
        end: nullable('string'),
        location: nullable('string'),
        description: nullable('string'),
        reason: nullable('string'),
      },
    },
  });
  const json = JSON.parse((raw.match(/\{[\s\S]*\}/) || [])[0]);
  if (json.error) return { error: String(json.error) };

  return normalizeDraft_(json, names);
}

/** Checks every field of an AI-made event so a bad answer can't create a broken event. */
function normalizeDraft_(json, names) {
  const time = v => (typeof v === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(v) ? v.padStart(5, '0') : null);
  const dm = String(json.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = dm && makeKey_(+dm[1], +dm[2], +dm[3]);
  if (!date) throw new Error('AI returned no valid date: ' + JSON.stringify(json));
  const title = String(json.title || '').trim();
  if (!title) throw new Error('AI returned no title: ' + JSON.stringify(json));

  const start = time(json.start);
  let end = time(json.end);
  const allDay = !start || json.allDay === true;
  if (!allDay && !end) end = addMinutes_(start, 60);

  return {
    calendar: names.includes(json.calendar) ? json.calendar : 'Personal',
    title: title.slice(0, 200),
    date,
    allDay,
    start: allDay ? null : start,
    end: allDay ? null : end,
    location: json.location ? String(json.location).slice(0, 200) : null,
    description: json.description ? String(json.description).slice(0, 1000) : null,
    reason: json.reason ? String(json.reason).slice(0, 100) : null,
  };
}

function addMinutes_(hhmm, minutes) {
  const [h, m] = hhmm.split(':').map(Number);
  const total = (h * 60 + m + minutes) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Up to 12 distinct recent titles per calendar, so the AI learns how each calendar is used. Cached 12 hours. */
function recentTitlesText_() {
  const cache = CacheService.getScriptCache();
  const key = `titles:${cacheSalt_()}:${todayKey_()}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const today = todayKey_();
  const events = getEventsRange_(addDays_(today, -45), addDays_(today, 30));
  const text = writableCalendars_().map(name => {
    const titles = [...new Set(events.filter(ev => ev.calendar === name).map(ev => ev.title))].slice(0, 12);
    return `${name}: ${titles.length ? titles.join(' | ') : '(none)'}`;
  }).join('\n');
  cache.put(key, text, 12 * 60 * 60);
  return text;
}

function draftTimeLabel_(draft) {
  return draft.allDay ? 'All day' : `${draft.start.replace(/^0/, '')} – ${draft.end.replace(/^0/, '')}`;
}

/** Preview card with Add / Cancel, and quick-reply chips to move it to another calendar. */
function draftMessage_(id, draft) {
  const color = CALENDAR_COLORS[draft.calendar] || THEME.faint;
  const date = Utilities.formatDate(keyToDate_(draft.date), TZ, 'EEE d MMM yyyy');
  const field = (label, value, valueColor) => fieldRow_(label, value, valueColor);

  const fields = [
    field('Date', date),
    field('Time', draftTimeLabel_(draft)),
    field('Calendar', draft.calendar, color),
  ];
  if (draft.location) fields.push(placeRow_(draft.location));

  const body = [
    ...cardHead_({ kind: 'newEvent', label: 'New event', title: draft.title }),
    { type: 'box', layout: 'vertical', spacing: 'sm', margin: 'lg', contents: fields },
  ];
  if (draft.reason) body.push({ type: 'text', text: draft.reason, size: 'xs', color: THEME.muted, wrap: true, margin: 'lg' });

  const chips = writableCalendars_().filter(name => name !== draft.calendar).map(name => ({
    type: 'action',
    action: { type: 'postback', label: CALENDAR_SHORT[name] || name, data: `qa:cal:${id}:${name}`, displayText: `Move to ${name}` },
  }));

  return {
    type: 'flex',
    altText: `Add "${draft.title}"? ${date}, ${draftTimeLabel_(draft)}`.slice(0, 400),
    quickReply: { items: chips },
    contents: {
      type: 'bubble', size: 'kilo',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '20px', contents: [
          { type: 'box', layout: 'vertical', contents: body },
        ],
      },
      footer: {
        type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '12px',
        contents: [
          { type: 'button', style: 'secondary', height: 'sm',
            action: { type: 'postback', label: 'Cancel', data: `qa:cancel:${id}`, displayText: 'Cancel' } },
          { type: 'button', style: 'secondary', height: 'sm',
            action: { type: 'postback', label: 'Edit', data: `qa:edit:${id}`, inputOption: 'openKeyboard', fillInText: eventEditText_(draft) } },
          { type: 'button', style: 'primary', height: 'sm', color: THEME.ink,
            action: { type: 'postback', label: 'Add', data: `qa:add:${id}`, displayText: 'Add' } },
        ],
      },
    },
  };
}

function handleQuickAddAction_(event) {
  const [, action, id, ...rest] = String(event.postback.data).split(':');
  const cache = CacheService.getScriptCache();
  const stored = cache.get('draft:' + id);
  const reply = (text) => replyMessage_(event.replyToken, [textMessage_(text, true)]);
  if (!stored) return reply('This draft has expired or was already handled. Send the add message again.');
  const draft = JSON.parse(stored);

  if (action === 'cancel') {
    cache.remove('draft:' + id);
    return; // your "Cancel" already shows in the chat; no reply needed
  }

  if (action === 'edit') {
    setPendingEdit_(event, { kind: 'draft', id }); // the next message is read as the changed event
    return;
  }

  if (action === 'cal') {
    const name = rest.join(':');
    if (writableCalendars_().includes(name)) draft.calendar = name;
    cache.put('draft:' + id, JSON.stringify(draft), DRAFT_SECONDS);
    return replyMessage_(event.replyToken, [draftMessage_(id, draft)]);
  }

  if (action === 'add') {
    cache.remove('draft:' + id); // first, so a double tap can't add it twice
    try {
      const created = insertEvent_(draft);
      const msg = eventResultCard_('Event added', 'newEvent', draft, calendarIdFor_(draft.calendar), created.id, created.htmlLink);
      msg.quickReply = {
        items: [{ type: 'action', action: { type: 'message', label: 'Show that day', text: draft.date } }, ...QUICK_REPLY.items],
      };
      return replyMessage_(event.replyToken, [msg]);
    } catch (err) {
      alertOwner_('Quick add', err);
      cache.put('draft:' + id, stored, DRAFT_SECONDS); // keep it so you can tap Add again
      return reply("Couldn't add the event to Google Calendar. Tap Add again in a moment.");
    }
  }
}

function insertEvent_(draft) {
  const calendarId = calendarIdFor_(draft.calendar);
  if (!calendarId) throw new Error('Unknown calendar: ' + draft.calendar);

  const resource = { summary: draft.title };
  if (draft.location) resource.location = draft.location;
  if (draft.description) resource.description = draft.description;
  if (draft.allDay) {
    resource.start = { date: draft.date };
    resource.end = { date: addDays_(draft.date, 1) };
  } else {
    // An end time earlier than the start means it runs past midnight.
    const endDate = draft.end <= draft.start ? addDays_(draft.date, 1) : draft.date;
    resource.start = { dateTime: `${draft.date}T${draft.start}:00${TZ_OFFSET}`, timeZone: TZ };
    resource.end = { dateTime: `${endDate}T${draft.end}:00${TZ_OFFSET}`, timeZone: TZ };
  }
  return Calendar.Events.insert(resource, calendarId);
}


// ======= MANUAL TESTS (run from the editor) =======
function testParser() {
  ['today', 'tomorrow', 'พรุ่งนี้', 'friday', 'next monday', 'in 3 days', '3 days ago',
    '25/05', '31/02/2026', '15/1/2569', 'may 25', '25th dec', 'weekend', 'next weekend', 'hello']
    .forEach(t => console.log(`${t.padEnd(14)} → ${parseFlexibleDate(t)}`));
}

/** Shows what the AI would create, without adding anything. */
function testQuickAdd() {
  ['team meeting 9:00 tomorrow', 'dentist friday 13:00-14:00', 'work shift 17-20 next monday',
    'dinner with family saturday', 'gym 7pm', 'พรุ่งนี้ บ่าย 2 ตัดผม']
    .forEach(t => console.log(t, '→', JSON.stringify(parseEventRequest_(t))));
}

function testWeekMessage() {
  console.log(JSON.stringify(buildWeekMessage(todayKey_(), 'Next 7 days'), null, 2));
}

function testTodayMessage() {
  console.log(JSON.stringify(buildDayMessage(todayKey_()), null, 2));
}
