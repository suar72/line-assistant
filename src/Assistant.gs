/**
 * Assistant.gs — natural-language questions with a flex card built from the AI's answer.
 *
 * Any message that isn't a plain date, "week" or "add …" comes here, e.g.
 *   "am I free friday afternoon?"      "when is my next work shift?"
 *   "how busy is next week?"           "พรุ่งนี้เลิกกี่โมง"
 *   "what about thursday?"             (follow-ups remember the last few messages)
 *   "will it rain at 5pm?"             (weather card from hourly data)
 *   "how do I write a polite reminder email?"  (general answer card)
 *   "move the meeting to 10:00", "remind me at 15:00 to call the lab"  (see Actions.gs)
 *
 * Two steps, so each call stays small:
 *   1. Router (cheap model): what does the message want, and which dates does it need?
 *   2. Answer (main model): reads those days' events and weather, and replies as UI blocks
 *      (text, events, facts, free slots, note). The card is built from whatever blocks come back.
 */

const ASSISTANT = {
  maxRangeDays: 31,          // most days one question can look at
  memoryTurns: 4,            // past messages kept for follow-ups
  memorySeconds: 20 * 60,
  maxBlocks: 6,
  maxItems: 10,
};

const INTENTS = ['day', 'week', 'add', 'edit', 'remind', 'money', 'money_ask', 'file', 'ask', 'weather', 'general', 'chat'];

const ACCENTS = { blue: '#2F5BEA', green: '#16A34A', amber: '#D97706', red: '#D9443A', gray: '#4B5563' };


// ======= ENTRY =======
function handleNaturalLanguage_(event, text) {
  const userId = event.source?.userId;
  showLoading_(userId);
  const history = loadMemory_(userId);

  let route;
  try {
    route = routeMessage_(text, history);
  } catch (err) {
    alertOwner_('Assistant router', err);
    replyMessage_(event.replyToken, [textMessage_(HELP_TEXT, true)]);
    return;
  }

  // "How long to get home?" goes to the calendar answer, which knows where you are.
  if (isTravelQuestion_(text) && ['ask', 'general', 'chat', 'day'].includes(route.intent)) {
    const today = todayKey_();
    route = Object.assign({}, route, { intent: 'ask', travel: true,
      start: route.start && route.start >= today ? route.start : today,
      end: route.end && route.end >= today ? route.end : today });
  }
  if (route.intent === 'add') return handleQuickAdd_(event, text);
  if (route.intent === 'edit') return handleEditRequest_(event, text, route, history);
  if (route.intent === 'remind') return handleReminderRequest_(event, text, history);
  if (route.intent === 'money') return handleMoneyRecord_(event, text, history);
  if (route.intent === 'file') return handleFileSearch_(event, text, history); // Files.gs
  if (route.intent === 'day' && route.start) {
    replyMessage_(event.replyToken, [buildDayMessage(route.start)]);
    return saveMemory_(userId, history, text, `Showed the day card for ${route.start}`);
  }
  if (route.intent === 'week' && route.start) {
    replyMessage_(event.replyToken, [buildWeekMessage(route.start, 'Week')]);
    return saveMemory_(userId, history, text, `Showed the week card from ${route.start}`);
  }
  if (route.intent === 'chat') {
    const reply = route.reply || HELP_TEXT;
    replyMessage_(event.replyToken, [textMessage_(reply, true)]);
    return saveMemory_(userId, history, text, reply);
  }

  // "ask", "weather" and "general" all reply with an answer card
  try {
    const answer = route.intent === 'general' ? answerGeneral_(text, history)
      : route.intent === 'money_ask' ? answerMoneyQuestion_(text, route, history)
      : answerQuestion_(text, route, history, { weather: route.intent === 'weather' });
    const look = route.intent === 'general' ? { kind: 'answer', label: 'Answer' }
      : route.intent === 'weather' ? { kind: 'weather', label: 'Weather' }
      : route.intent === 'money_ask' ? { kind: 'money', label: 'Budget' }
      : { calendar: true };
    respond_(event, [answerMessage_(answer, look)]);
    saveMemory_(userId, history, text, answerSummary_(answer));
  } catch (err) {
    alertOwner_('Assistant answer', err);
    respond_(event, [textMessage_("Sorry, I couldn't answer that right now. Please try again.", true)]);
  }
}


// ======= STEP 1: ROUTER =======
function routeMessage_(text, history) {
  const today = todayKey_();
  const system = [
    'You route chat messages for my personal calendar bot. Reply with JSON only.',
    'intent:',
    '- "day": the message only asks to see one day (e.g. "show me friday"). Set start to that date.',
    '- "week": the message only asks to see a week overview. Set start to its first day.',
    '- "add": the message asks to create, book or schedule a new event.',
    '- "edit": change, move, reschedule, rename, cancel or delete an existing event. Set start and end to where that event probably is (default today to 14 days ahead).',
    '- "remind": set a reminder ("remind me…", "เตือน…"), or list or cancel my reminders.',
    '- "money": record money I spent or received, usually a description with an amount: "coffee 65", "Grab 189 yesterday", "salary 45000", "ได้เงินคืนจากเพื่อน 2800", "ค่าไฟ 1,250".',
    '- "money_ask": a question about my spending, income or budget ("how much did I spend on food this month?", "how much did I earn this year?"). Set start and end to the period (default: this month so far).',
    '- "file": find, open or get a file or document I saved ("หาสัญญาเช่าคอนโด", "where is my passport scan", "the slides from last month", "ขอใบ cert ที่ส่งไว้", "receipt from the electronics shop in March"), or a question about my saved files.',
    '- "ask": a question that needs my calendar to answer (free time, when is X, how busy, what time do I finish, compare days, counts), even if it also mentions weather.',
    '- "weather": a question only about weather, rain, temperature or UV.',
    '- "general": any other real question or task: knowledge, facts, explanations, translation, writing or drafting a message.',
    '- "chat": greetings, thanks or small talk only. Put a short friendly reply in "reply" (same language as the message).',
    'For "ask" and "weather", set start and end (yyyy-MM-dd, inclusive) to the smallest date range that answers it (weather data reaches 15 days ahead).',
    '"When is my next X" without a range: today to 30 days ahead. Past questions ("when did I last…"): up to 30 days back.',
    `Ranges longer than ${ASSISTANT.maxRangeDays} days are not allowed.`,
    'Use the recent conversation to resolve follow-ups like "what about thursday?" or "and the day after?".',
    'Weeks start on Monday. Resolve Thai date words too.',
  ].join('\n');

  const prompt = [
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
    '',
    'Recent conversation:',
    historyText_(history),
    '',
    `Message: ${text}`,
  ].join('\n');

  const nullable = type => ({ type: [type, 'null'] });
  const raw = AI_GPT(prompt, {
    system,
    model: cheapModel_(),
    cache: false,
    throwOnError: true,
    maxOutputTokens: 500,
    jsonSchema: {
      type: 'object', additionalProperties: false,
      required: ['intent', 'start', 'end', 'reply'],
      properties: {
        intent: { type: 'string', enum: INTENTS },
        start: nullable('string'),
        end: nullable('string'),
        reply: nullable('string'),
      },
    },
  });

  const json = parseJson_(raw);
  const validKey = v => {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? makeKey_(+m[1], +m[2], +m[3]) : null;
  };
  let start = validKey(json.start) || today;
  let end = validKey(json.end) || start;
  if (end < start) [start, end] = [end, start];
  if (dayDiff_(start, end) >= ASSISTANT.maxRangeDays) end = addDays_(start, ASSISTANT.maxRangeDays - 1);

  const intent = INTENTS.includes(json.intent) ? json.intent : 'general';
  return { intent, start, end, reply: json.reply ? String(json.reply) : null };
}


// ======= STEP 2: ANSWER =======
function answerQuestion_(text, route, history, opts = {}) {
  const hourly = opts.weather || dayDiff_(route.start, route.end) <= 1;
  const events = getEventsRange_(route.start, addDays_(route.end, 1));
  const days = [];
  for (let key = route.start; key <= route.end; key = addDays_(key, 1)) days.push(key);

  let daily = null;
  try { daily = getForecastData_(); } catch (err) { alertOwner_('Weather', err); }
  const hm = d => Utilities.formatDate(d, TZ, 'H:mm');

  const calendarText = days.map(key => {
    const dayAll = eventsOnDay_(events, key);
    const holiday = dayAll.find(ev => ev.calendar === 'Holiday');
    const visible = visibleEvents_(dayAll);
    const head = `${Utilities.formatDate(keyToDate_(key), TZ, 'EEE yyyy-MM-dd')}` +
      (holiday ? ` (public holiday: ${holiday.title})` : [0, 6].includes(weekdayIndex_(key)) ? ' (weekend)' : '');
    const lines = visible.map(ev => {
      const when = ev.allDay ? 'all day' : `${timeLabel_(ev)}–${hm(ev.end)}`;
      return `  - ${when} | ${displayTitle_(ev)} | ${ev.calendar}${ev.location ? ' | ' + ev.location : ''}`;
    });
    if (dayDiff_(todayKey_(), key) >= 0 && dayDiff_(todayKey_(), key) <= 7) {
      travelSection_(visible).filter(Boolean).forEach(l => lines.push('  ' + l));
    }
    const i = daily ? daily.time.indexOf(key) : -1;
    if (i >= 0) {
      lines.push(`  weather: ${weatherCodeToDescription(daily.weather_code[i])}, ` +
        `${Math.round(daily.temperature_2m_min[i])}–${Math.round(daily.temperature_2m_max[i])}°C, ` +
        `rain ${daily.precipitation_probability_max[i]}%, UV max ${Math.round(daily.uv_index_max[i])}; ${rainWindowsText_(daily.hourly?.[key])}`);
      if (hourly) lines.push('  hourly: ' + hourlyWeatherText_(daily, key));
    } else if (opts.weather) {
      lines.push('  weather: no forecast for this day (forecasts reach about 15 days ahead)');
    }
    return [head, ...(lines.length ? lines : ['  - nothing scheduled'])].join('\n');
  }).join('\n');

  const system = [
    `You are ${BOT_NAME}, my calendar assistant on LINE. About me: ${PROFILE.about}`,
    '',
    'Calendars:',
    CALENDAR_GUIDE,
    ...PERSONAL_RULES,
    '',
    'Travel times by car (add 15-30 min at weekday rush hour):',
    TRAVEL_TIMES,
    "When a day lists 'Leave times (computed)', use those exact times instead of the estimates above.",
    '',
    opts.weather
      ? 'Now answer my weather question from the forecast data given; mention events only when the weather affects them.'
      : 'Now answer my question using only the calendar and weather data given. Never invent events.',
    ...ANSWER_FORMAT,
  ].join('\n');


  let travelNow = [];
  if (route.travel || isTravelQuestion_(text)) {
    try {
      const today = todayKey_();
      const twoDays = getEventsRange_(today, addDays_(today, 2)); // today and tomorrow
      const todayEvents = visibleEvents_(eventsOnDay_(twoDays, today))
        .concat(visibleEvents_(eventsOnDay_(twoDays, addDays_(today, 1))).filter(ev => !ev.startsBeforeDay));
      travelNow = ['Travel right now (computed from Google Maps; use these numbers, add about 10 min to park; say briefly where you assumed I am):',
        ...travelNowText_(text, todayEvents), ''];
    } catch (err) { console.warn('Travel now failed:', err.message); }
  }

  const prompt = [
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
    '',
    'Recent conversation:',
    historyText_(history),
    '',
    ...travelNow,
    `Calendar ${route.start} to ${route.end}:`,
    calendarText,
    '',
    `Question: ${text}`,
  ].join('\n');

  const raw = AI_GPT(prompt, { system, cache: false, throwOnError: true, maxOutputTokens: 2000, jsonSchema: ANSWER_SCHEMA_() });
  return cleanAnswer_(parseJson_(raw));
}

/** General questions: no calendar data, a bit more thinking for accuracy. */
function answerGeneral_(text, history) {
  const system = [
    `You are ${BOT_NAME}, my assistant on LINE. About me: ${PROFILE.about}`,
    `Answer my question accurately and concisely, as ${EXPERTISE} would.`,
    'For figures, guidelines or classifications, give the standard answer and name the source.',
    'If you are not sure, say so instead of guessing. For drafting or translating, put the finished text in a text block.',
    'If the question needs current information you may not have (prices, news, opening hours), say that it may be out of date.',
    ...ANSWER_FORMAT,
  ].join('\n');
  const prompt = ['Recent conversation:', historyText_(history), '', `Question: ${text}`].join('\n');
  const raw = AI_GPT(prompt, {
    system, cache: false, throwOnError: true, maxOutputTokens: 3000, reasoningEffort: 'medium', jsonSchema: ANSWER_SCHEMA_(),
  });
  return cleanAnswer_(parseJson_(raw));
}

/** Six columns, every 2 hours from 6:00 to 22:00: "6:00 27° rain 10% UV 0; 8:00 …" */
function hourlyWeatherText_(daily, key) {
  const rain = daily.hourly?.[key] || [], temp = daily.hourlyTemp?.[key] || [], uv = daily.hourlyUv?.[key] || [];
  const out = [];
  for (let h = 6; h <= 22; h += 2) {
    if (temp[h] == null && rain[h] == null) continue;
    out.push(`${h}:00 ${temp[h] != null ? temp[h] + '°' : '?'} rain ${rain[h] != null ? rain[h] + '%' : '?'} UV ${uv[h] != null ? uv[h] : '?'}`);
  }
  return out.length ? out.join('; ') : 'not available';
}

/** How every answer card is described to the AI. Shared by calendar, weather and general answers. */
const ANSWER_FORMAT = [
  '',
  'Reply as JSON that will be drawn as a LINE card. Answer in the same language as my question.',
  'title: the direct answer in under 8 words (e.g. "Free after 15:30", "Rain likely 16:00-18:00", "Stage III, Grade B").',
  'subtitle: optional short context, or null.',
  'accent: green = good news / free, amber = tight, busy or caution, red = conflict or problem, blue = neutral info, gray = nothing found.',
  'blocks: 1 to 5 blocks, only what helps. Kinds:',
  '- "text": short paragraph in text. Use for explanations and drafted messages.',
  '- "list": bullet points; items use primary (the point) and optional secondary (detail).',
  '- "events": calendar events; items use date (yyyy-MM-dd), time ("9:00-12:00" or "All day"), primary (title), secondary (place or short note), calendar (exact calendar name).',
  '- "slots": free time windows; items use date, time ("12:00-13:30"), primary (e.g. "1 h 30 min free"), secondary (optional).',
  '- "facts": label/value pairs (counts, temperatures, doses, criteria); items use primary as label and secondary as value.',
  '- "note": one practical tip or caution in text. Use at most once.',
  'heading is an optional short label above a block. Unused fields are null. Free time only counts 7:00-22:00 unless I ask otherwise.',
  'No markdown. followUps: up to 3 short follow-up questions I might ask next (under 20 characters each), in my language.',
];

function ANSWER_SCHEMA_() {
  const nullable = type => ({ type: [type, 'null'] });
  const item = {
    type: 'object', additionalProperties: false,
    required: ['date', 'time', 'primary', 'secondary', 'calendar'],
    properties: {
      date: nullable('string'), time: nullable('string'), primary: { type: 'string' },
      secondary: nullable('string'), calendar: nullable('string'),
    },
  };
  return {
    type: 'object', additionalProperties: false,
    required: ['title', 'subtitle', 'accent', 'blocks', 'followUps'],
    properties: {
      title: { type: 'string' },
      subtitle: nullable('string'),
      accent: { type: 'string', enum: Object.keys(ACCENTS) },
      blocks: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false,
          required: ['kind', 'heading', 'text', 'items'],
          properties: {
            kind: { type: 'string', enum: ['text', 'list', 'events', 'slots', 'facts', 'note'] },
            heading: nullable('string'),
            text: nullable('string'),
            items: { type: ['array', 'null'], items: item },
          },
        },
      },
      followUps: { type: 'array', items: { type: 'string' } },
    },
  };
}

/** Drops anything LINE would reject (empty text, unknown kinds) and caps sizes. */
function cleanAnswer_(a) {
  // "7:00-22:00" / "7:00 - 22:00" → "7:00–22:00", so every time range uses the same dash.
  const str = (v, max) => (v == null ? '' : String(v).replace(/\*\*/g, '')
    .replace(/(\d{1,2}[:.]\d{2})\s*[-–—]\s*(\d{1,2}[:.]\d{2})/g, '$1–$2').trim().slice(0, max));
  const blocks = (Array.isArray(a.blocks) ? a.blocks : []).map(b => ({
    kind: b.kind,
    heading: str(b.heading, 40),
    text: str(b.text, 1500),
    items: (Array.isArray(b.items) ? b.items : []).slice(0, ASSISTANT.maxItems).map(it => ({
      date: /^\d{4}-\d{2}-\d{2}$/.test(it.date || '') ? it.date : null,
      time: str(it.time, 20),
      primary: str(it.primary, 120),
      secondary: str(it.secondary, 120),
      calendar: CALENDAR_COLORS[it.calendar] ? it.calendar : null,
    })).filter(it => it.primary),
  })).filter(b => {
    if (b.kind === 'text' || b.kind === 'note') return Boolean(b.text);
    return ['events', 'slots', 'facts', 'list'].includes(b.kind) && b.items.length;
  }).slice(0, ASSISTANT.maxBlocks);

  return {
    title: str(a.title, 80) || 'Here you go',
    subtitle: str(a.subtitle, 120),
    accent: ACCENTS[a.accent] ? a.accent : 'blue',
    blocks: blocks.length ? blocks : [{ kind: 'text', text: 'I could not find anything for that.', heading: '', items: [] }],
    followUps: (Array.isArray(a.followUps) ? a.followUps : []).map(f => str(f, 20)).filter(Boolean).slice(0, 3),
  };
}


// ======= DYNAMIC FLEX =======
/**
 * Calendar answers keep the solid colour header (like the day card).
 * Weather and general answers use the light style: small icon + coloured label, then the title.
 */
function answerMessage_(a, look = { calendar: true }) {
  const accent = ACCENTS[a.accent];
  const body = [];
  a.blocks.forEach((b, i) => {
    if (i > 0 && b.kind !== 'note') body.push({ type: 'separator', margin: 'lg', color: THEME.line });
    const contents = BLOCK_RENDERERS[b.kind](b, accent);
    if (b.heading) contents.unshift({ type: 'text', text: b.heading, size: 'xs', weight: 'bold', color: THEME.faint });
    body.push({ type: 'box', layout: 'vertical', spacing: 'md', margin: i > 0 ? 'lg' : 'none', contents });
  });

  const followUps = a.followUps.map(q => ({ type: 'action', action: { type: 'message', label: q, text: q } }));
  const bubble = { type: 'bubble', size: 'mega' };

  if (look.calendar) {
    // Short answers about your calendar: same light card as the others (the solid header is kept for the full day card).
    bubble.body = {
      type: 'box', layout: 'vertical', paddingAll: '20px', contents: [
        ...cardHead_({ kind: 'calendar', label: 'Calendar', title: a.title, subtitle: a.subtitle, color: accent }),
        { type: 'box', layout: 'vertical', margin: 'xl', contents: body },
      ],
    };
  } else {
    bubble.body = {
      type: 'box', layout: 'vertical', paddingAll: '20px', contents: [
        ...cardHead_({ kind: look.kind, label: look.label, title: a.title, subtitle: a.subtitle }),
        { type: 'box', layout: 'vertical', margin: 'xl', contents: body },
      ],
    };
  }

  return {
    type: 'flex',
    altText: [a.title, a.subtitle].filter(Boolean).join(' · ').slice(0, 400),
    quickReply: { items: [...followUps, ...QUICK_REPLY.items].slice(0, 13) },
    contents: bubble,
  };
}

const BLOCK_RENDERERS = {
  text(b) {
    return [{ type: 'text', text: b.text, size: 'sm', color: THEME.ink, wrap: true }];
  },

  list(b) {
    return b.items.map(it => {
      const right = [{ type: 'text', text: it.primary, size: 'sm', color: THEME.ink, wrap: true }];
      if (it.secondary) right.push({ type: 'text', text: it.secondary, size: 'xs', color: THEME.muted, wrap: true, margin: 'xs' });
      return {
        type: 'box', layout: 'horizontal', spacing: 'md',
        contents: [
          { type: 'box', layout: 'vertical', width: '6px', flex: 0, paddingTop: '7px', contents: [
            { type: 'box', layout: 'vertical', width: '5px', height: '5px', cornerRadius: '3px', backgroundColor: THEME.faint, contents: [] }] },
          { type: 'box', layout: 'vertical', flex: 1, contents: right },
        ],
      };
    });
  },

  note(b) {
    return [{
      type: 'box', layout: 'vertical', backgroundColor: '#F6F7F9', cornerRadius: '12px', paddingAll: '14px',
      contents: [{ type: 'text', text: b.text, size: 'sm', color: THEME.ink, wrap: true }],
    }];
  },

  /** Same look as the day card: time, coloured dot, title and calendar. Tap opens that day. */
  events(b) {
    const out = [];
    const manyDays = new Set(b.items.map(it => it.date).filter(Boolean)).size > 1;
    let lastDate = null;
    b.items.forEach(it => {
      // Several days: a small date label above each day's events, instead of squeezing it next to every time.
      if (manyDays && it.date && it.date !== lastDate) {
        out.push({ type: 'text', text: shortDate_(it.date), size: 'xxs', weight: 'bold', color: THEME.muted, margin: out.length ? 'lg' : 'none' });
        lastDate = it.date;
      }
      const color = CALENDAR_COLORS[it.calendar] || THEME.faint;
      const start = String(it.time || '').split(/\s*[–—-]\s*/)[0].trim() || (it.time ? it.time : 'All day');
      const left = [{ type: 'text', text: start, size: 'sm', weight: 'bold', color: THEME.ink }];
      const right = [{ type: 'text', text: it.primary, size: 'sm', color: THEME.ink, wrap: true, maxLines: 2 }];
      const sub = [it.calendar && (CALENDAR_SHORT[it.calendar] || it.calendar), it.secondary].filter(Boolean).join(' · ');
      if (sub) right.push({ type: 'text', text: sub, size: 'xs', color: it.calendar ? color : THEME.muted, wrap: true, margin: 'xs' });
      const row = {
        type: 'box', layout: 'horizontal', spacing: 'md',
        contents: [
          { type: 'box', layout: 'vertical', width: '48px', flex: 0, paddingTop: '1px', contents: left },
          { type: 'box', layout: 'vertical', width: '8px', flex: 0, paddingTop: '6px', contents: [
            { type: 'box', layout: 'vertical', width: '8px', height: '8px', cornerRadius: '4px', backgroundColor: color, contents: [] }] },
          { type: 'box', layout: 'vertical', flex: 1, contents: right },
        ],
      };
      if (it.date) row.action = { type: 'uri', label: 'Open in Calendar', uri: calendarDayUrl_(it.date) }; // that day in Google Calendar
      out.push(row);
    });
    return out;
  },

  /** Free windows as tinted pills. */
  slots(b) {
    const manyDays = new Set(b.items.map(it => it.date).filter(Boolean)).size > 1;
    return b.items.map(it => {
      const right = [{ type: 'text', text: it.primary, size: 'sm', weight: 'bold', color: '#166534', wrap: true }];
      if (it.secondary) right.push({ type: 'text', text: it.secondary, size: 'xs', color: '#15803D', wrap: true, margin: 'xs' });
      const left = [];
      if (manyDays && it.date) left.push({ type: 'text', text: shortDate_(it.date), size: 'xxs', weight: 'bold', color: '#15803D' });
      left.push({ type: 'text', text: it.time || ' ', size: 'sm', weight: 'bold', color: '#14532D', wrap: true });
      const row = {
        type: 'box', layout: 'horizontal', spacing: 'md', alignItems: 'center', backgroundColor: '#ECFDF3', cornerRadius: '12px', paddingAll: '14px',
        contents: [
          { type: 'box', layout: 'vertical', width: '96px', flex: 0, contents: left },
          { type: 'box', layout: 'vertical', flex: 1, contents: right },
        ],
      };
      if (it.date) row.action = { type: 'message', label: 'Open day', text: it.date };
      return row;
    });
  },

  facts(b) {
    return b.items.map(it => ({
      type: 'box', layout: 'horizontal', spacing: 'md',
      contents: [
        { type: 'text', text: it.primary, size: 'sm', color: THEME.muted, flex: 1, wrap: true },
        { type: 'text', text: it.secondary || it.time || '–', size: 'sm', weight: 'bold', color: THEME.ink, flex: 0, align: 'end' },
      ],
    }));
  },
};


// ======= MEMORY (for follow-up questions) =======
function loadMemory_(userId) {
  if (!userId) return [];
  try { return JSON.parse(CacheService.getScriptCache().get('conv:' + userId) || '[]'); } catch (e) { return []; }
}

function saveMemory_(userId, history, question, answer) {
  if (!userId) return;
  const next = [...history, { q: String(question).slice(0, 300), a: String(answer).slice(0, 400) }].slice(-ASSISTANT.memoryTurns);
  CacheService.getScriptCache().put('conv:' + userId, JSON.stringify(next), ASSISTANT.memorySeconds);
}

function historyText_(history) {
  return history.length ? history.map(h => `Me: ${h.q}\nBot: ${h.a}`).join('\n') : '(none)';
}

function answerSummary_(a) {
  const parts = [a.title, a.subtitle];
  a.blocks.forEach(b => {
    if (b.text) parts.push(b.text);
    b.items.slice(0, 4).forEach(it => parts.push([it.date, it.time, it.primary].filter(Boolean).join(' ')));
  });
  return parts.filter(Boolean).join('; ');
}


// ======= HELPERS =======
function cheapModel_() {
  const props = PropertiesService.getScriptProperties();
  const provider = (props.getProperty('AI_PROVIDER') || 'openai').toLowerCase();
  return props.getProperty('QUICK_ADD_MODEL') || AI_CONFIG.quickAddModels[provider] || undefined;
}

function parseJson_(raw) {
  const match = String(raw).match(/\{[\s\S]*\}/);
  if (!match) throw new Error('AI returned no JSON: ' + String(raw).slice(0, 200));
  return JSON.parse(match[0]);
}

function dayDiff_(a, b) {
  return Math.round((keyToDate_(b) - keyToDate_(a)) / DAY_MS);
}

function shortDate_(key) {
  return Utilities.formatDate(keyToDate_(key), TZ, 'EEE d MMM').toUpperCase();
}

/**
 * True only when every word is a date word ("tomorrow", "next fri", "25/12", "may 25th", "พรุ่งนี้").
 * Those skip the AI. "cancel gym friday" is not plain, so it goes to the assistant.
 */
const DATE_WORDS = new Set(('today tomorrow tmr yesterday day after next this in days ago later from now weekend ' +
  'sun sunday mon monday tue tues tuesday wed wednesday thu thur thurs thursday fri friday sat saturday ' +
  'jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december ' +
  'วันนี้ พรุ่งนี้ มะรืน มะรืนนี้ เมื่อวาน daily summary event events').split(' '));

function isPlainDateMessage_(text) {
  const words = text.toLowerCase().replace(/[,!]/g, ' ').trim().split(/\s+/);
  return words.length <= 4 && words.every(w =>
    DATE_WORDS.has(w.replace(/\.$/, '')) || /^\d{1,4}(st|nd|rd|th)?$/.test(w) || /^\d{1,4}[\/.\-]\d{1,2}([\/.\-]\d{2,4})?$/.test(w));
}


// ======= MANUAL TEST =======
function testAssistant() {
  ['am I free friday afternoon?', 'when is my next meeting?', 'will it rain at 5pm?', 'พรุ่งนี้เลิกกี่โมง',
    'what is a good 30-minute workout?', 'move gym tomorrow to 19:00', 'remind me at 15:00 to call the lab', 'thanks!']
    .forEach(q => {
      const route = routeMessage_(q, []);
      console.log(q, '→', JSON.stringify(route));
      if (route.intent === 'ask' || route.intent === 'weather') {
        console.log(JSON.stringify(answerQuestion_(q, route, [], { weather: route.intent === 'weather' }), null, 2));
      }
      if (route.intent === 'general') console.log(JSON.stringify(answerGeneral_(q, []), null, 2));
    });
}
