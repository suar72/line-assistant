/**
 * Actions.gs — things the bot does, not just answers:
 *   - edit or delete events   "move the meeting to 10:00", "cancel gym tomorrow", "add the address to Friday's dinner"
 *   - reminders               "remind me at 15:00 to call the lab", "my reminders", "cancel reminder 2"
 *   - photos                  appointment slips and schedules → events; receipts and bank slips → budget (Budget.gs)
 *
 * Every change to your calendar is shown as a preview first and only happens when you tap Confirm.
 * Run setupTriggers() once after adding this file: it adds the 5-minute reminder check.
 */

const ACTION_DRAFT_SECONDS = 30 * 60;

function saveDraft_(prefix, data) {
  const id = Utilities.getUuid().slice(0, 8);
  CacheService.getScriptCache().put(`${prefix}:${id}`, JSON.stringify(data), ACTION_DRAFT_SECONDS);
  return id;
}

/** Reads a draft once: it is removed right away, so a double tap can't apply it twice. */
function takeDraft_(prefix, id) {
  const cache = CacheService.getScriptCache();
  const raw = cache.get(`${prefix}:${id}`);
  if (!raw) return null;
  cache.remove(`${prefix}:${id}`);
  return JSON.parse(raw);
}

/** Buttons for the edit, photo and reminder cards: "ed:ok:<id>", "im:no:<id>", "rm:del:<id>" … */
function handleActionPostback_(event) {
  const [kind, action, id] = String(event.postback.data).split(':');
  const reply = text => replyMessage_(event.replyToken, [textMessage_(text, true)]);

  if (kind === 'rm') return handleReminderPostback_(event, action, id);
  if (kind === 'ev') return handleEventCardPostback_(event, action, id);

  const prefix = kind === 'ed' ? 'edit' : 'photo';
  const draft = takeDraft_(prefix, id);
  if (!draft) return reply('This preview has expired or was already handled. Please send it again.');
  if (action === 'no') return; // your "Cancel" already shows in the chat; no reply needed

  try {
    if (kind === 'ed') return replyMessage_(event.replyToken, [editResultCard_(applyEdit_(draft))]);
    if (kind === 'im') return replyMessage_(event.replyToken, [photoAddedMessage_(addPhotoEvents_(draft))]); // cards sent before this update
  } catch (err) {
    alertOwner_(kind === 'ed' ? 'Edit event' : 'Photo', err);
    CacheService.getScriptCache().put(`${prefix}:${id}`, JSON.stringify(draft), ACTION_DRAFT_SECONDS); // allow a retry
    return reply("Couldn't update Google Calendar. Tap Confirm again in a moment.");
  }
}


// ======= EDIT / DELETE =======
function handleEditRequest_(event, text, route, history) {
  const userId = event.source?.userId;
  const start = route.start || todayKey_();
  const end = route.end || addDays_(start, 14);
  const candidates = getEventsRange_(start, addDays_(end, 1))
    .filter(ev => ev.calendar !== 'Holiday')
    .sort((a, b) => a.start - b.start)
    .slice(0, 80);

  if (!candidates.length) {
    respond_(event, [textMessage_(`I couldn't find any events between ${shortDate_(start)} and ${shortDate_(end)}.`, true)]);
    return;
  }

  let plan;
  try {
    plan = planEdit_(text, candidates, history);
  } catch (err) {
    alertOwner_('Edit planner', err);
    respond_(event, [textMessage_("Sorry, I couldn't work out that change. Try e.g. 'move gym tomorrow to 19:00'.", true)]);
    return;
  }
  if (plan.action === 'none') {
    respond_(event, [textMessage_(plan.reason || "I'm not sure which event you mean. Please include its day or time.", true)]);
    saveMemory_(userId, history, text, plan.reason || 'Asked which event');
    return;
  }

  // Done straight away: the result card has Edit / Delete, or Restore after a delete.
  try {
    respond_(event, [editResultCard_(applyEdit_(plan))]);
    saveMemory_(userId, history, text, `${plan.action === 'delete' ? 'Deleted' : 'Updated'} "${plan.before.title}" on ${plan.before.date}`);
  } catch (err) {
    alertOwner_('Edit event', err);
    respond_(event, [textMessage_("Couldn't update Google Calendar. Please try again in a moment.", true)]);
  }
}

function planEdit_(text, candidates, history) {
  const names = writableCalendars_();
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const list = candidates.map((ev, i) => {
    const date = Utilities.formatDate(ev.start, TZ, 'EEE yyyy-MM-dd');
    const when = ev.allDay ? 'all day' : `${hm(ev.start)}-${hm(ev.end)}`;
    return `[${i}] ${date} ${when} | ${ev.title} | ${ev.calendar}${ev.location ? ' | ' + ev.location : ''}`;
  }).join('\n');

  const system = [
    'You change one existing event in my Google Calendar based on my message. Reply with JSON only.',
    'Pick the event by its [index] from the list. If more than one event fits and the message does not say which, use action "none" and ask which one in reason.',
    'action "update": fill only the fields that change; leave the rest null.',
    '- Moving to a new time without a new end keeps the same length: give only start.',
    '- calendar: only when I ask to move it to another calendar.',
    '- title: only when I ask to rename it or add to its name. Keep my title style.',
    'action "delete": when I ask to cancel, delete or remove it.',
    'action "none": when nothing in the list matches; explain briefly in reason, in my language.',
    'Dates are yyyy-MM-dd, times HH:mm (24 h, Bangkok). reason: a short description of the change in my language.',
  ].join('\n');

  const prompt = [
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
    '', 'Recent conversation:', historyText_(history),
    '', 'Events:', list,
    '', `Message: ${text}`,
  ].join('\n');

  const nullable = type => ({ type: [type, 'null'] });
  const raw = AI_GPT(prompt, {
    system, cache: false, throwOnError: true, maxOutputTokens: 1000,
    jsonSchema: {
      type: 'object', additionalProperties: false,
      required: ['action', 'index', 'title', 'date', 'start', 'end', 'allDay', 'location', 'calendar', 'reason'],
      properties: {
        action: { type: 'string', enum: ['update', 'delete', 'none'] },
        index: nullable('integer'),
        title: nullable('string'), date: nullable('string'), start: nullable('string'), end: nullable('string'),
        allDay: nullable('boolean'), location: nullable('string'),
        calendar: { type: ['string', 'null'], enum: [...names, null] },
        reason: nullable('string'),
      },
    },
  });
  const json = parseJson_(raw);
  const reason = json.reason ? String(json.reason).slice(0, 200) : '';
  const ev = candidates[json.index];
  if (json.action === 'none' || !ev) return { action: 'none', reason };

  const before = snapshot_(ev);
  const plan = { action: json.action, calendarId: ev.calendarId, eventId: ev.id, before, reason };
  if (json.action === 'delete') return plan;

  // Work out the full "after" state, keeping the original length when only the start moves.
  const time = v => (typeof v === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(v) ? v.padStart(5, '0') : null);
  const dm = String(json.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const after = Object.assign({}, before);
  if (json.title && String(json.title).trim()) after.title = String(json.title).trim().slice(0, 200);
  if (dm && makeKey_(+dm[1], +dm[2], +dm[3])) after.date = makeKey_(+dm[1], +dm[2], +dm[3]);
  if (json.location != null) after.location = String(json.location).slice(0, 200) || null;
  if (json.calendar && names.includes(json.calendar)) after.calendar = json.calendar;
  if (json.allDay === true) Object.assign(after, { allDay: true, start: null, end: null });
  const newStart = time(json.start), newEnd = time(json.end);
  if (newStart || newEnd) {
    after.allDay = false;
    after.start = newStart || before.start || '09:00';
    after.end = newEnd || addMinutes_(after.start, before.minutes || 60);
  }

  const changed = ['title', 'date', 'allDay', 'start', 'end', 'location', 'calendar'].some(k => after[k] !== before[k]);
  if (!changed) return { action: 'none', reason: reason || 'That event already looks like that.' };
  plan.after = after;
  return plan;
}

function snapshot_(ev) {
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  return {
    title: ev.title,
    calendar: ev.calendar,
    date: Utilities.formatDate(ev.start, TZ, 'yyyy-MM-dd'),
    allDay: ev.allDay,
    start: ev.allDay ? null : hm(ev.start),
    end: ev.allDay ? null : hm(ev.end),
    minutes: ev.allDay ? null : Math.round((ev.end - ev.start) / 60000),
    location: ev.location || null,
  };
}

function whenText_(s) {
  const date = Utilities.formatDate(keyToDate_(s.date), TZ, 'EEE d MMM');
  return s.allDay ? `${date}, all day` : `${date}, ${s.start.replace(/^0/, '')}–${s.end.replace(/^0/, '')}`;
}

function editPreviewMessage_(id, plan) {
  const isDelete = plan.action === 'delete';
  const accent = isDelete ? ACCENTS.red : ACCENTS.amber;
  const b = plan.before, a = plan.after || {};

  const row = (label, before, after) => {
    const changed = after != null && after !== before;
    const contents = [
      // LINE allows width only on boxes, not on text, so the label sits in a fixed-width box.
      { type: 'box', layout: 'vertical', width: FIELD_LABEL_WIDTH, flex: 0, contents: [
        { type: 'text', text: label, size: 'sm', color: THEME.faint }] },
      { type: 'box', layout: 'vertical', flex: 1, contents: changed
        ? [
            { type: 'text', text: after || '–', size: 'sm', weight: 'bold', color: THEME.ink, wrap: true },
            { type: 'text', text: `was ${before || '–'}`, size: 'xs', color: THEME.faint, wrap: true, margin: 'xs' },
          ]
        : [{ type: 'text', text: before || '–', size: 'sm', color: THEME.ink, wrap: true }] },
    ];
    return { type: 'box', layout: 'horizontal', spacing: 'md', contents };
  };

  const rows = [];
  if (isDelete) {
    rows.push(row('When', whenText_(b)), row('Calendar', b.calendar));
  } else {
    if (a.title !== b.title) rows.push(row('Title', b.title, a.title));
    rows.push(row('When', whenText_(b), whenText_(a)), row('Calendar', b.calendar, a.calendar));
    if (b.location || a.location) rows.push(row('Place', b.location, a.location));
  }

  const body = [
    ...cardHead_({ kind: isDelete ? 'remove' : 'edit', label: isDelete ? 'Delete this event?' : 'Change this event?', title: b.title }),
    { type: 'box', layout: 'vertical', spacing: 'md', margin: 'lg', contents: rows },
  ];
  if (plan.reason) body.push({ type: 'text', text: plan.reason, size: 'xs', color: THEME.muted, wrap: true, margin: 'lg' });

  return {
    type: 'flex',
    altText: `${isDelete ? 'Delete' : 'Change'} "${b.title}"?`.slice(0, 400),
    contents: {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', paddingAll: '20px', contents: body },
      footer: confirmFooter_(`ed:no:${id}`, `ed:ok:${id}`, isDelete ? 'Delete' : 'Confirm', isDelete ? THEME.redday : THEME.ink),
    },
  };
}

function confirmFooter_(noData, okData, okLabel, color) {
  return {
    type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '12px',
    contents: [
      { type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: 'Cancel', data: noData, displayText: 'Cancel' } },
      { type: 'button', style: 'primary', height: 'sm', color, action: { type: 'postback', label: okLabel, data: okData, displayText: okLabel } },
    ],
  };
}

function applyEdit_(plan) {
  if (plan.action === 'delete') {
    Calendar.Events.remove(plan.calendarId, plan.eventId);
    return plan;
  }

  const a = plan.after;
  const resource = { summary: a.title, location: a.location || '' };
  if (a.allDay) {
    resource.start = { date: a.date, dateTime: null };
    resource.end = { date: addDays_(a.date, 1), dateTime: null };
  } else {
    const endDate = a.end <= a.start ? addDays_(a.date, 1) : a.date;
    resource.start = { dateTime: `${a.date}T${a.start}:00${TZ_OFFSET}`, timeZone: TZ, date: null };
    resource.end = { dateTime: `${endDate}T${a.end}:00${TZ_OFFSET}`, timeZone: TZ, date: null };
  }
  plan.link = Calendar.Events.patch(resource, plan.calendarId, plan.eventId).htmlLink;

  if (a.calendar !== plan.before.calendar) {
    plan.link = Calendar.Events.move(plan.calendarId, plan.eventId, calendarIdFor_(a.calendar)).htmlLink || plan.link;
    plan.calendarId = calendarIdFor_(a.calendar);
  }
  return plan;
}

/** After Confirm: "Event deleted" or "Event updated" (with Edit / Delete again). */
function editResultCard_(plan) {
  if (plan.action === 'delete') {
    // Keep what it looked like for 6 hours so Restore can put it back.
    const ref = Utilities.getUuid().slice(0, 8);
    CacheService.getScriptCache().put('evgone:' + ref, JSON.stringify(plan.before), EVENT_REF_SECONDS);
    return reminderCard_({ kind: 'remove', label: 'Event deleted', title: plan.before.title,
      note: `${whenText_(plan.before)} · ${plan.before.calendar}`,
      buttons: [{ label: 'Restore', data: `ev:restore:${ref}` }] });
  }
  return eventResultCard_('Event updated', 'edit', plan.after, plan.calendarId, plan.eventId, plan.link);
}


// ======= EVENT CARD (after adding or changing) =======
const EVENT_REF_SECONDS = 6 * 60 * 60; // the Edit / Delete buttons work for 6 hours

/** Small card for an event that now exists, with Edit (opens the keyboard) and Delete (asks first). */
/** Tap the card to open the event in Google Calendar; tap Place to open it in Maps. */
function eventResultCard_(label, kind, ev, calendarId, eventId, link) {
  const ref = Utilities.getUuid().slice(0, 8);
  CacheService.getScriptCache().put('evref:' + ref, JSON.stringify({ calendarId, eventId }), EVENT_REF_SECONDS);
  const color = CALENDAR_COLORS[ev.calendar] || THEME.faint;
  const field = (name, value, valueColor) => fieldRow_(name, value, valueColor);
  // Date and time on separate rows so neither wraps on the small card.
  const fields = [
    field('Date', Utilities.formatDate(keyToDate_(ev.date), TZ, 'EEE d MMM yyyy')),
    field('Time', ev.allDay ? 'All day' : `${ev.start.replace(/^0/, '')}–${ev.end.replace(/^0/, '')}`),
    field('Calendar', ev.calendar, color),
  ];
  if (ev.location) fields.push(placeRow_(ev.location));
  return {
    type: 'flex',
    altText: `${label}: ${ev.title} · ${whenText_(eventSnap_(ev))}`.slice(0, 400),
    quickReply: QUICK_REPLY,
    contents: {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', paddingAll: '18px',
        action: { type: 'uri', label: 'Open in Calendar', uri: link || calendarDayUrl_(ev.date) },
        contents: [
        ...cardHead_({ kind, label, title: ev.title }),
        { type: 'box', layout: 'vertical', spacing: 'sm', margin: 'lg', contents: fields },
      ] },
      footer: { type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '12px', paddingTop: '0px', contents: [
        { type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: 'Edit', data: `ev:edit:${ref}`, inputOption: 'openKeyboard', fillInText: eventEditText_(ev) } },
        { type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: 'Delete', data: `ev:del:${ref}`, displayText: 'Delete' } },
      ] },
    },
  };
}

/** A draft ({date, start, end, allDay}) in the shape whenText_ expects. */
function eventSnap_(ev) {
  return { date: ev.date, allDay: ev.allDay, start: ev.start, end: ev.end };
}

/** Keyboard text for Edit: "Team meeting · Fri 12 Dec · 9:00–10:00 · Work · Office". */
function eventEditText_(ev) {
  return [ev.title, whenText_(eventSnap_(ev)).replace(', ', ' · '), ev.calendar, ev.location].filter(Boolean).join(' · ').slice(0, 300);
}

/** Loads the event behind an Edit / Delete button, fresh from Google Calendar. */
function eventFromRef_(ref) {
  const raw = CacheService.getScriptCache().get('evref:' + ref);
  if (!raw) return null;
  const { calendarId, eventId } = JSON.parse(raw);
  let item;
  try { item = Calendar.Events.get(calendarId, eventId); } catch (err) { return null; }
  if (!item || item.status === 'cancelled') return null;
  const allDay = Boolean(item.start.date);
  return {
    id: item.id, calendarId, title: item.summary || '(No title)', calendar: CALENDARS[calendarId] || '', allDay,
    start: allDay ? keyToDate_(item.start.date) : new Date(item.start.dateTime),
    end: allDay ? keyToDate_(item.end.date) : new Date(item.end?.dateTime || item.start.dateTime),
    location: item.location || null,
  };
}

/** "ev:edit:<ref>" (keyboard is open; wait for the message) and "ev:del:<ref>" (show the delete preview). */
function handleEventCardPostback_(event, action, ref) {
  const cache = CacheService.getScriptCache();
  const gone = text => replyMessage_(event.replyToken, [reminderCard_({ kind: 'muted', label: 'Calendar', title: text })]);
  try {
    if (action === 'restore') { // puts a deleted event back as a new event
      const before = cache.get('evgone:' + ref);
      if (!before) return gone('Already restored, or this button is too old.');
      cache.remove('evgone:' + ref);
      const d = JSON.parse(before);
      const created = insertEvent_(d);
      return replyMessage_(event.replyToken, [eventResultCard_('Event restored', 'newEvent', d, calendarIdFor_(d.calendar), created.id, created.htmlLink)]);
    }
    if (action === 'undoall') { // removes every event a photo added
      const list = cache.get('evlist:' + ref);
      if (!list) return gone('Already removed, or this button is too old.');
      cache.remove('evlist:' + ref);
      let n = 0;
      JSON.parse(list).forEach(x => { try { Calendar.Events.remove(x.calendarId, x.eventId); n++; } catch (e) { /* already gone */ } });
      return replyMessage_(event.replyToken, [reminderCard_({ kind: 'remove', label: 'Events removed',
        title: `Removed ${n} event${n === 1 ? '' : 's'} from your calendar.` })]);
    }
  } catch (err) {
    alertOwner_('Calendar', err);
    return replyMessage_(event.replyToken, [textMessage_("Couldn't update Google Calendar. Tap again in a moment.", true)]);
  }

  const ev = eventFromRef_(ref);
  if (!ev) {
    return replyMessage_(event.replyToken, [reminderCard_({ kind: 'muted', label: 'Calendar',
      title: 'That event is gone or this button is too old.', note: 'Ask me to change it by name instead, e.g. "move the meeting to 10:00".' })]);
  }
  if (action === 'edit') return setPendingEdit_(event, { kind: 'event', ref });
  if (action === 'del') { // you tapped Delete on the event itself, so no second question
    CacheService.getScriptCache().remove('evref:' + ref);
    const plan = { action: 'delete', calendarId: ev.calendarId, eventId: ev.id, before: snapshot_(ev) };
    try {
      return replyMessage_(event.replyToken, [editResultCard_(applyEdit_(plan))]);
    } catch (err) {
      alertOwner_('Delete event', err);
      return replyMessage_(event.replyToken, [textMessage_("Couldn't delete it from Google Calendar. Tap Delete again in a moment.", true)]);
    }
  }
}


// ======= EDIT BY TYPING =======
// Edit buttons open the phone keyboard with the item already typed in (LINE's fillInText). Tapping one
// remembers what is being edited for 10 minutes; your next message is then read as the new version.
const PENDING_EDIT_SECONDS = 10 * 60;

function setPendingEdit_(event, target) {
  const userId = event.source?.userId;
  if (userId) CacheService.getScriptCache().put('pending:' + userId, JSON.stringify(target), PENDING_EDIT_SECONDS);
}

/**
 * Called first for every text message. Returns true when the message was an edit and has been answered,
 * false to handle it as usual (e.g. you tapped Edit, then asked something else).
 */
function handlePendingEdit_(event, text) {
  const userId = event.source?.userId;
  const cache = CacheService.getScriptCache();
  const raw = userId && cache.get('pending:' + userId);
  if (!raw) return false;
  cache.remove('pending:' + userId);
  const target = JSON.parse(raw);
  showLoading_(userId);
  // A message that looks nothing like the pre-filled text ("hello", "today") is not an edit.
  const looksLikeEdit = text.includes('·') || text.split(/\s+/).length >= 2;

  if (target.kind === 'money') return editMoneyByText_(event, text, target.id);
  if (target.kind === 'reminder') return editReminderByText_(event, text, target.id);
  if (target.kind === 'file') return editFileByText_(event, text, target.id); // Files.gs

  if (target.kind === 'draft') {
    const stored = cache.get('draft:' + target.id);
    if (!stored) { respond_(event, [textMessage_('That draft has expired. Send the add message again.', true)]); return true; }
    let draft;
    try { draft = parseEventRequest_(text); } catch (err) { draft = { error: "I couldn't read that." }; }
    if (draft.error) {
      if (!looksLikeEdit) return false;
      respond_(event, [textMessage_(`I didn't change the draft: ${draft.error}`, true)]);
      return true;
    }
    cache.put('draft:' + target.id, JSON.stringify(draft), DRAFT_SECONDS);
    respond_(event, [draftMessage_(target.id, draft)]);
    return true;
  }

  if (target.kind === 'event') {
    const ev = eventFromRef_(target.ref);
    if (!ev) { respond_(event, [textMessage_('That event is gone or the Edit button is too old.', true)]); return true; }
    let plan;
    try {
      plan = planEdit_(`(I edited this event's details. Apply whatever differs from the event; if I sent only an instruction, apply it.) ${text}`, [ev], []);
    } catch (err) {
      alertOwner_('Edit planner', err);
      respond_(event, [textMessage_("Sorry, I couldn't work out that change. Tap Edit and try again.", true)]);
      return true;
    }
    if (plan.action === 'none') {
      if (!looksLikeEdit) return false;
      respond_(event, [reminderCard_({ kind: 'muted', label: 'No change', title: ev.title, note: plan.reason || 'That event already looks like that.' })]);
      return true;
    }
    // You picked the event yourself with its Edit button, so apply straight away (the card has Edit / Delete to fix it).
    try {
      respond_(event, [editResultCard_(applyEdit_(plan))]);
    } catch (err) {
      alertOwner_('Edit event', err);
      respond_(event, [textMessage_("Couldn't update Google Calendar. Tap Edit and try again.", true)]);
    }
    return true;
  }
  return false;
}

/** "Call the lab · Tomorrow 15:00" → changed text or time. Keeps the old reminder if the new one can't be read. */
function editReminderByText_(event, text, id) {
  const old = loadReminders_().find(r => r.id === id);
  if (!old) { respond_(event, [reminderCard_({ kind: 'muted', label: 'Reminders', title: 'That reminder was already sent or removed.' })]); return true; }
  let plan;
  try {
    plan = parseJson_(AI_GPT([
      `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
      `Current reminder: ${old.text} at ${Utilities.formatDate(new Date(old.at), TZ, 'EEE yyyy-MM-dd HH:mm')}`,
      `My message: ${text}`,
    ].join('\n'), {
      system: 'I am editing an existing reminder. My message is usually its shown text with parts changed, or a short instruction ' +
        '("move to 16:00", "tomorrow instead"). Return the full reminder after the change, keeping what I did not change. ' +
        'Dates yyyy-MM-dd, times HH:mm (24 h, Bangkok). isEdit false only if the message is clearly about something else.',
      model: cheapModel_(), cache: false, throwOnError: true, maxOutputTokens: 400,
      jsonSchema: { type: 'object', additionalProperties: false, required: ['isEdit', 'text', 'date', 'time'],
        properties: { isEdit: { type: 'boolean' }, text: { type: 'string' }, date: { type: 'string' }, time: { type: 'string' } } },
    }));
  } catch (err) {
    alertOwner_('Reminders', err);
    respond_(event, [textMessage_("Sorry, I couldn't change that reminder. Tap Edit and try again.", true)]);
    return true;
  }
  if (!plan.isEdit) return false;
  const dm = String(plan.date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = String(plan.time).match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  const at = dm && tm ? new Date(`${dm[0]}T${tm[1].padStart(2, '0')}:${tm[2]}:00${TZ_OFFSET}`).getTime() : NaN;
  const newText = String(plan.text || '').trim().slice(0, 300) || old.text;
  if (!(at > Date.now() - 60 * 1000)) {
    respond_(event, [reminderCard_({ kind: 'muted', label: 'Reminders', title: "That time isn't valid or has passed.", note: 'The old reminder is unchanged.' })]);
    return true;
  }
  removeReminder_(id);
  const reminder = addReminder_(newText, at);
  respond_(event, [reminderSetCard_(reminder, 'Reminder updated')]);
  return true;
}

// ======= REMINDERS =======
// Stored in Script Properties as a JSON list; checkReminders() runs every 5 minutes and pushes due ones.
function loadReminders_() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('REMINDERS') || '[]');
}

function saveReminders_(list) {
  PropertiesService.getScriptProperties().setProperty('REMINDERS', JSON.stringify(list));
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function handleReminderRequest_(event, text, history) {
  const userId = event.source?.userId;
  const list = loadReminders_().sort((a, b) => a.at - b.at);
  const listText = list.length
    ? list.map((r, i) => `[${i}] ${Utilities.formatDate(new Date(r.at), TZ, 'EEE yyyy-MM-dd HH:mm')} ${r.text}`).join('\n')
    : '(none)';

  let plan;
  try {
    const nullable = type => ({ type: [type, 'null'] });
    const raw = AI_GPT([
      `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
      '', 'Recent conversation:', historyText_(history),
      '', 'My reminders:', listText,
      '', `Message: ${text}`,
    ].join('\n'), {
      system: [
        'You manage my reminders. Reply with JSON only.',
        'action "add": text is what to remind me about: short and clear, in my language, without "remind me" or the time; tidy my wording and fix typos; date yyyy-MM-dd and time HH:mm (24 h, Bangkok).',
        'Morning = 07:00, noon = 12:00, afternoon = 14:00, evening = 18:00, tonight = 20:00. "in 2 hours" counts from now.',
        'If no date is given, use today if the time is still ahead, otherwise tomorrow.',
        'action "list": I want to see my reminders. action "cancel": index of the reminder to remove.',
        'action "none": unclear; ask in reason.',
      ].join('\n'),
      model: cheapModel_(), cache: false, throwOnError: true, maxOutputTokens: 600,
      jsonSchema: {
        type: 'object', additionalProperties: false,
        required: ['action', 'text', 'date', 'time', 'index', 'reason'],
        properties: {
          action: { type: 'string', enum: ['add', 'list', 'cancel', 'none'] },
          text: nullable('string'), date: nullable('string'), time: nullable('string'),
          index: nullable('integer'), reason: nullable('string'),
        },
      },
    });
    plan = parseJson_(raw);
  } catch (err) {
    alertOwner_('Reminders', err);
    respond_(event, [textMessage_("Sorry, I couldn't set that reminder. Try e.g. 'remind me at 15:00 to call the lab'.", true)]);
    return;
  }

  const send = (card, memo) => {
    respond_(event, [card]);
    saveMemory_(userId, history, text, memo);
  };
  const say = msg => send(reminderCard_({ kind: 'muted', label: 'Reminders', title: msg }), msg);

  if (plan.action === 'list') {
    if (!list.length) return say('You have no reminders.');
    return send(reminderListCard_(list), `Listed ${list.length} reminders`);
  }

  if (plan.action === 'cancel') {
    const target = list[plan.index];
    if (!target) return say("I couldn't tell which reminder to remove. Type 'my reminders' to see the list.");
    removeReminder_(target.id);
    return send(reminderCard_({ kind: 'muted', label: 'Removed', title: target.text, when: target.at }),
      `Removed reminder: ${target.text}`);
  }

  if (plan.action === 'add') {
    const dm = String(plan.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const tm = String(plan.time || '').match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    const key = dm && makeKey_(+dm[1], +dm[2], +dm[3]);
    const reminderText = String(plan.text || '').trim().slice(0, 300);
    if (!key || !tm || !reminderText) return say("I need what to remind you about and when, e.g. 'remind me at 15:00 to call the lab'.");

    const at = new Date(`${key}T${tm[1].padStart(2, '0')}:${tm[2]}:00${TZ_OFFSET}`).getTime();
    if (at < Date.now() - 60 * 1000) return say('That time has already passed. Please give a later time.');

    const reminder = addReminder_(reminderText, at);
    return send(reminderSetCard_(reminder, 'Reminder set'), `Set reminder for ${Utilities.formatDate(new Date(at), TZ, 'yyyy-MM-dd HH:mm')}: ${reminderText}`);
  }

  return say(plan.reason || "I'm not sure what reminder you want. Try e.g. 'remind me tomorrow morning to bring the loupes'.");
}

/** "Reminder set" / "Reminder updated" with Edit (opens the keyboard) and Undo. */
function reminderSetCard_(r, label) {
  const fill = `${r.text} · ${reminderDayLabel_(r.at)} ${Utilities.formatDate(new Date(r.at), TZ, 'H:mm')}`;
  return reminderCard_({
    label, title: r.text, when: r.at, note: 'May arrive up to 5 minutes late.',
    buttons: [{ label: 'Edit', data: `rm:edit:${r.id}`, fill }, { label: 'Undo', data: `rm:del:${r.id}` }],
  });
}

function addReminder_(text, at) {
  const reminder = { id: Utilities.getUuid().slice(0, 8), at, text };
  withLock_(() => saveReminders_([...loadReminders_(), reminder]));
  return reminder;
}

/** Undo / remove ("rm:del:<id>") and snooze ("rm:s15:<id>", "rm:s60:<id>") buttons. */
function handleReminderPostback_(event, action, id) {
  const send = card => replyMessage_(event.replyToken, [card]);
  if (action === 'edit') return setPendingEdit_(event, { kind: 'reminder', id });
  if (action === 'del') {
    const removed = removeReminder_(id);
    return send(reminderCard_({ kind: 'muted', label: removed ? 'Removed' : 'Reminders',
      title: removed ? 'Reminder removed.' : 'That reminder was already sent or removed.' }));
  }
  const minutes = { s15: 15, s60: 60 }[action];
  if (minutes) {
    const text = CacheService.getScriptCache().get('sent:' + id);
    if (!text) return send(reminderCard_({ kind: 'muted', label: 'Reminders', title: 'Already snoozed, or too old to snooze.' }));
    CacheService.getScriptCache().remove('sent:' + id); // one snooze per delivery; the new one can be snoozed again
    const at = Date.now() + minutes * 60 * 1000;
    const reminder = addReminder_(text, at);
    return send(reminderCard_({ label: `Snoozed ${minutes === 60 ? '1 hour' : minutes + ' min'}`, title: text, when: at,
      buttons: [{ label: 'Undo', data: `rm:del:${reminder.id}` }] }));
  }
}

// ======= REMINDER CARDS =======

/** Small card: gray label, the reminder text, its time, an optional note and buttons. */
function reminderCard_({ kind = 'reminder', label, title, when, note, buttons }) {
  const body = [
    ...cardHead_({ kind, label, title }),
  ];
  if (when) {
    body.push({ type: 'text', text: `${reminderDayLabel_(when)}, ${Utilities.formatDate(new Date(when), TZ, 'H:mm')}`,
      size: 'sm', color: THEME.muted, margin: 'xs' });
  }
  if (note) body.push({ type: 'text', text: note, size: 'xxs', color: THEME.faint, wrap: true, margin: 'md' });

  const bubble = {
    type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', paddingAll: '18px', contents: body },
  };
  if (buttons && buttons.length) {
    bubble.footer = {
      type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '12px', paddingTop: '0px',
      contents: buttons.map(b => ({
        type: 'button', style: 'secondary', height: 'sm',
        // fill: an Edit button that opens the keyboard with this text typed in
        action: b.fill
          ? { type: 'postback', label: b.label, data: b.data, inputOption: 'openKeyboard', fillInText: String(b.fill).slice(0, 300) }
          : { type: 'postback', label: b.label, data: b.data, displayText: b.label },
      })),
    };
  }
  return {
    type: 'flex',
    altText: `${label}: ${title}${when ? ' · ' + Utilities.formatDate(new Date(when), TZ, 'EEE d MMM, H:mm') : ''}`.slice(0, 400),
    quickReply: QUICK_REPLY,
    contents: bubble,
  };
}

/** "TODAY", "TOMORROW" or "FRI 12": fits the narrow date column of the reminders list. */
function shortDayLabel_(when) {
  const key = Utilities.formatDate(new Date(when), TZ, 'yyyy-MM-dd');
  const diff = dayDiff_(todayKey_(), key);
  if (diff === 0) return 'TODAY';
  if (diff === 1) return 'TOMORROW';
  return Utilities.formatDate(new Date(when), TZ, 'EEE d').toUpperCase();
}

/** "Today", "Tomorrow" or "Fri 12 Dec". */
function reminderDayLabel_(when) {
  const key = Utilities.formatDate(new Date(when), TZ, 'yyyy-MM-dd');
  const diff = dayDiff_(todayKey_(), key);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return Utilities.formatDate(new Date(when), TZ, 'EEE d MMM');
}

/** "my reminders" (also the menu button): the list card straight away, no AI call. */
function showReminders_(event) {
  const list = loadReminders_().sort((a, b) => a.at - b.at);
  respond_(event, [list.length
    ? reminderListCard_(list)
    : reminderCard_({ kind: 'muted', label: 'Reminders', title: 'You have no reminders.' })]);
}

/** All upcoming reminders; tap a row to remove it. */
function reminderListCard_(list) {
  const rows = [];
  list.slice(0, 12).forEach((r, i) => {
    if (i > 0) rows.push({ type: 'separator', margin: 'md', color: THEME.line });
    rows.push({
      type: 'box', layout: 'horizontal', spacing: 'md', margin: i > 0 ? 'md' : 'none',
      action: { type: 'postback', label: 'Remove', data: `rm:del:${r.id}`, displayText: `Remove "${r.text.slice(0, 30)}"` },
      contents: [
        { type: 'box', layout: 'vertical', width: '64px', flex: 0, contents: [
          { type: 'text', text: shortDayLabel_(r.at), size: 'xxs', weight: 'bold', color: THEME.muted },
          { type: 'text', text: Utilities.formatDate(new Date(r.at), TZ, 'H:mm'), size: 'sm', weight: 'bold', color: THEME.ink },
        ] },
        { type: 'text', text: r.text, size: 'sm', color: THEME.ink, wrap: true, flex: 1, gravity: 'center' },
      ],
    });
  });
  const n = list.length;
  return {
    type: 'flex',
    altText: `${n} reminder${n === 1 ? '' : 's'}`,
    quickReply: QUICK_REPLY,
    contents: {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', paddingAll: '18px', contents: [
        ...cardHead_({ kind: 'reminder', label: 'Your reminders', title: `${n} upcoming` }),
        { type: 'box', layout: 'vertical', margin: 'lg', contents: rows },
        { type: 'text', text: 'Tap a reminder to remove it.', size: 'xxs', color: THEME.faint, margin: 'lg' },
      ] },
    },
  };
}

function removeReminder_(id) {
  return withLock_(() => {
    const list = loadReminders_();
    const next = list.filter(r => r.id !== id);
    saveReminders_(next);
    return next.length !== list.length;
  });
}

/** Time-driven trigger (every 5 minutes, set by setupTriggers). Pushes reminders that are due. */
const REMINDER_LATE_MS = 15 * 60 * 1000;     // sent later than this after its time → "Missed" card, no Snooze
const REMINDER_OVERDUE_MS = 10 * 60 * 1000;  // still waiting this long after its time → the check isn't running

function checkReminders() {
  const owner = PropertiesService.getScriptProperties().getProperty('LINE_OWNER_USER_ID');
  if (!owner) return;
  const now = Date.now();
  const due = withLock_(() => {
    const list = loadReminders_();
    const dueNow = list.filter(r => r.at <= now);
    if (dueNow.length) saveReminders_(list.filter(r => r.at > now));
    return dueNow;
  });
  if (!due.length) return;

  // On time: a card each with Snooze (at most 4). Late ones: together in one "Missed" card.
  const onTime = due.filter(r => now - r.at <= REMINDER_LATE_MS).sort((a, b) => a.at - b.at);
  const late = due.filter(r => now - r.at > REMINDER_LATE_MS).sort((a, b) => a.at - b.at);
  const sendNow = onTime.slice(0, late.length ? 4 : 5);
  const later = onTime.slice(sendNow.length);

  // Remember the text for a day so the Snooze buttons can bring it back.
  sendNow.forEach(r => CacheService.getScriptCache().put('sent:' + r.id, r.text, 24 * 60 * 60));
  const messages = sendNow.map(r => reminderCard_({
    kind: 'due',
    label: 'Reminder', title: r.text, when: r.at,
    buttons: [{ label: 'Snooze 15 min', data: `rm:s15:${r.id}` }, { label: '1 hour', data: `rm:s60:${r.id}` }],
  }));
  if (late.length) messages.push(missedRemindersCard_(late, false));

  const code = lineApi_('/v2/bot/message/push', { to: owner, messages });
  if (code < 200 || code >= 300) {
    withLock_(() => saveReminders_([...loadReminders_(), ...due])); // put them back; next run retries
  } else if (later.length) {
    withLock_(() => saveReminders_([...loadReminders_(), ...later]));
  }
}

/**
 * Reminders that went out late, in one card: "Missed · was due Wed 9 Dec, 16:00".
 * warn: also say the 5-minute check isn't running (when they turn up in a reply instead).
 */
function missedRemindersCard_(list, warn) {
  const due = r => `was due ${reminderDayLabel_(r.at)}, ${Utilities.formatDate(new Date(r.at), TZ, 'H:mm')}`;
  const note = warn
    ? `The 5-minute reminder check isn't running, so ${list.length === 1 ? 'this' : 'these'} didn't arrive on time. In Apps Script, run setupTriggers once and allow access.`
    : null;
  if (list.length === 1) {
    return reminderCard_({ kind: 'muted', label: 'Missed reminder', title: list[0].text,
      note: [due(list[0]).replace(/^w/, 'W'), note].filter(Boolean).join('\n\n') });
  }
  const rows = [];
  list.slice(0, 10).forEach((r, i) => {
    if (i > 0) rows.push({ type: 'separator', margin: 'md', color: THEME.line });
    rows.push({ type: 'box', layout: 'vertical', margin: i > 0 ? 'md' : 'none', contents: [
      { type: 'text', text: r.text, size: 'sm', color: THEME.ink, wrap: true },
      { type: 'text', text: due(r).replace(/^w/, 'W'), size: 'xs', color: THEME.muted, margin: 'xs' },
    ] });
  });
  if (list.length > 10) rows.push({ type: 'text', text: `+${list.length - 10} more`, size: 'xs', color: THEME.muted, margin: 'md' });
  const body = [
    ...cardHead_({ kind: 'muted', label: 'Missed reminders', title: `${list.length} reminders came late` }),
    { type: 'box', layout: 'vertical', margin: 'xl', contents: rows },
  ];
  if (note) body.push({ type: 'text', text: note, size: 'xxs', color: THEME.faint, wrap: true, margin: 'xl' });
  return {
    type: 'flex',
    altText: `Missed reminders: ${list.map(r => r.text).join(', ')}`.slice(0, 400),
    contents: { type: 'bubble', size: 'kilo', body: { type: 'box', layout: 'vertical', paddingAll: '18px', contents: body } },
  };
}

/**
 * Watchdog, run on each message you send: reminders still waiting 10+ minutes after their time mean the
 * 5-minute check has stopped (usually after a code change needs new permission). They're taken off the
 * list and added to the bot's reply, which is free, with a note saying how to fix it.
 */
function overdueRemindersNotice_() {
  const now = Date.now();
  if (!loadReminders_().some(r => now - r.at > REMINDER_OVERDUE_MS)) return null; // the usual case: one quick read
  const overdue = withLock_(() => {
    const list = loadReminders_();
    const old = list.filter(r => now - r.at > REMINDER_OVERDUE_MS);
    if (old.length) saveReminders_(list.filter(r => now - r.at <= REMINDER_OVERDUE_MS));
    return old;
  });
  if (!overdue.length) return null;
  console.warn(`${overdue.length} reminder(s) overdue: the 5-minute check is not running. Run setupTriggers.`);
  return missedRemindersCard_(overdue.sort((a, b) => a.at - b.at), true);
}


// ======= PHOTO → EVENTS =======
function handlePhoto_(event) {
  const userId = event.source?.userId;
  const msgId = event.message.id;
  showLoading_(userId);

  let blob;
  try {
    blob = lineContent_(msgId); // Files.gs
  } catch (err) {
    if (err.code === 'expired') return respond_(event, [fileErrorCard_('expired', 'Your photo')]);
    alertOwner_('Photo', err);
    return respond_(event, [textMessage_("Sorry, I couldn't get that photo from LINE. Please send it again.", true)]);
  }

  // "save this" / "เก็บไฟล์" just before → straight to a file; "นี่ใบเสร็จ" → never a file.
  const intent = takePhotoIntent_(userId);
  if (intent === 'file') {
    try {
      const filed = savePhotoAsFile_(msgId, blob, null);
      if (!filed.duplicate) rememberLastPhoto_(userId, { msgId, kind: 'document', rowId: filed.row.id });
      return respond_(event, fileResultMessages_(filed));
    } catch (err) {
      if (!err.code) alertOwner_('Files', err);
      return respond_(event, [fileErrorCard_(err.code || 'failed', 'Your photo')]);
    }
  }

  let found;
  try {
    const image = { base64: Utilities.base64Encode(blob.getBytes()), mime: blob.getContentType() || 'image/jpeg' };
    found = readPhoto_(image, { force: intent === 'read' ? 'read' : null });
  } catch (err) {
    alertOwner_('Photo', err);
    respond_(event, [textMessage_("Sorry, I couldn't read that photo. Try a clearer or closer shot.", true)]);
    return;
  }

  // Receipts → budget, schedules → calendar, documents → Drive, tax invoices → both (Files.gs).
  try {
    return routePhotoResult_(event, found, msgId, blob);
  } catch (err) {
    if (err.code) return respond_(event, [fileErrorCard_(err.code, 'Your photo')]);
    alertOwner_('Photo', err);
    respond_(event, [textMessage_("I read the photo but couldn't save it. Please send it again.", true)]);
  }
}

/** One vision call decides what the photo is and reads it: money (receipt / slip) or calendar events. */
function readPhoto_(image, options) {
  const force = options && options.force; // 'read': you said it's a receipt / event, not a file
  const names = writableCalendars_();
  const nullable = type => ({ type: [type, 'null'] });

  let moneyRules = null, txSchema = null;
  try {
    moneyRules = moneyRules_();
    txSchema = txSchema_();
  } catch (err) {
    console.warn('Budget not set up, photos are read for events only:', err.message);
  }

  const system = [
    'You read a photo I sent to my LINE assistant and decide what it is. Reply with JSON only.',
    'kind "money": a receipt, bill, invoice, bank transfer slip (K PLUS, SCB EASY, Krungthai NEXT, Bualuang, TrueMoney, PromptPay) or a payslip or pay statement.',
    'kind "events": an appointment slip, schedule, timetable, poster or chat with dates I should add to my calendar.',
    'kind "document": something to keep and find later: ID card, passport, certificate, contract or agreement page, lab / X-ray / medical report, letter, warranty card, prescription, insurance policy, form, notes or slide photo. Fill doc.',
    'kind "both": an official tax invoice (ใบกำกับภาษี), insurance premium receipt or donation receipt: a payment to record AND a paper to keep for tax. Fill transactions and doc.',
    'kind "none": anything else (food, people, memes, scenery); explain briefly in note.',
    'Choose money or events only if the photo is about a payment or a time I need to be somewhere. Choose document if it is something to keep. If unsure between document and none, choose document.',
    force === 'read' ? 'I told you this photo is NOT a document to keep: choose money, events or none; never document or both.' : '',
    moneyRules ? '' : 'The budget sheet is not set up, so never use kind "money"; use "none" and say the budget is not set up.',
    '',
    '=== For kind "money" ===',
    moneyRules || '(not available)',
    `Put each payment in "transactions" (usually 1, at most ${BUDGET.maxPerPhoto}). A single receipt is one transaction for its total, not one per line item.`,
    '',
    '=== For kind "events" ===',
    quickAddPrompt_(),
    'Return every event you can read, up to 10, in "events", each in the same shape as above (without error).',
    'Thai Buddhist years (e.g. 2569) are Gregorian minus 543. Skip anything without a clear date.',
    '',
    '',
    '=== For kind "document" or "both" ===',
    docRulesText_(),
    '',
    'Fill only the parts that match kind; the arrays you don\'t use are empty, and doc is still filled (best guess) every time. note: short and in English, or null.',
  ].join('\n');

  const raw = AI_GPT([
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
    '', 'Recent titles in each calendar:', recentTitlesText_(),
  ].join('\n'), {
    system, image, cache: false, throwOnError: true, maxOutputTokens: 3000,
    jsonSchema: {
      type: 'object', additionalProperties: false,
      required: ['kind', 'transactions', 'events', 'doc', 'note'],
      properties: {
        kind: { type: 'string', enum: ['money', 'events', 'document', 'both', 'none'] },
        doc: docSchema_(),
        note: nullable('string'),
        transactions: { type: 'array', items: txSchema || { type: 'object', additionalProperties: false, properties: {}, required: [] } },
        events: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            required: ['calendar', 'title', 'date', 'allDay', 'start', 'end', 'location', 'reason'],
            properties: {
              calendar: { type: 'string', enum: names }, title: { type: 'string' }, date: { type: 'string' },
              allDay: { type: 'boolean' }, start: nullable('string'), end: nullable('string'),
              location: nullable('string'), reason: nullable('string'),
            },
          },
        },
      },
    },
  });

  const json = parseJson_(raw);
  const events = [];
  (Array.isArray(json.events) ? json.events : []).slice(0, 10).forEach(e => {
    try { events.push(normalizeDraft_(e, names)); } catch (err) { console.warn('Skipped photo event:', err.message); }
  });
  const transactions = moneyRules ? normalizeTransactions_(json.transactions) : [];
  let kind = json.kind;
  if (force === 'read' && (kind === 'document' || kind === 'both')) kind = transactions.length ? 'money' : 'none';
  if (kind === 'both' && !transactions.length) kind = 'document';
  return { kind, events, transactions, doc: normalizeDoc_(json.doc, 'Photo'), note: json.note ? String(json.note).slice(0, 300) : null };
}

function photoPreviewMessage_(id, found) {
  const rows = [];
  found.events.forEach((d, i) => {
    const color = CALENDAR_COLORS[d.calendar] || THEME.faint;
    if (i > 0) rows.push({ type: 'separator', margin: 'md', color: THEME.line });
    const sub = [d.calendar, d.location].filter(Boolean).join(' · ');
    rows.push({
      type: 'box', layout: 'horizontal', spacing: 'md', margin: i > 0 ? 'md' : 'none',
      contents: [
        { type: 'box', layout: 'vertical', width: '64px', flex: 0, contents: [
          { type: 'text', text: shortDate_(d.date), size: 'xxs', weight: 'bold', color: THEME.muted, wrap: true },
          { type: 'text', text: d.allDay ? 'All day' : d.start.replace(/^0/, ''), size: 'sm', weight: 'bold', color: THEME.ink },
        ] },
        { type: 'box', layout: 'vertical', width: '8px', flex: 0, paddingTop: '6px', contents: [
          { type: 'box', layout: 'vertical', width: '8px', height: '8px', cornerRadius: '4px', backgroundColor: color, contents: [] }] },
        { type: 'box', layout: 'vertical', flex: 1, contents: [
          { type: 'text', text: d.title, size: 'sm', color: THEME.ink, wrap: true, maxLines: 2 },
          { type: 'text', text: sub, size: 'xs', color, wrap: true, margin: 'xs' },
        ] },
      ],
    });
  });

  const n = found.events.length;
  const body = [
    ...cardHead_({ kind: 'photo', label: 'From your photo', title: `Added ${n} event${n === 1 ? '' : 's'}` }),
    { type: 'box', layout: 'vertical', margin: 'lg', contents: rows },
  ];
  if (found.note) body.push({ type: 'text', text: found.note, size: 'xs', color: THEME.muted, wrap: true, margin: 'lg' });

  return {
    type: 'flex',
    altText: `Add ${n} event${n === 1 ? '' : 's'} from your photo?`,
    contents: {
      type: 'bubble', size: 'mega',
      body: { type: 'box', layout: 'vertical', paddingAll: '20px', contents: body },
      footer: confirmFooter_(`im:no:${id}`, `im:ok:${id}`, n === 1 ? 'Add' : `Add all ${n}`, THEME.ink),
    },
  };
}

/** Adds each event, skipping any that are already in that calendar with the same title and time. */
function addPhotoEvents_(drafts) {
  const dates = drafts.map(d => d.date).sort();
  const existing = getEventsRange_(dates[0], addDays_(dates[dates.length - 1], 1));
  const added = [], skipped = [];
  drafts.forEach(d => {
    const dup = existing.some(ev => ev.calendar === d.calendar &&
      ev.title.trim().toLowerCase() === d.title.trim().toLowerCase() &&
      Utilities.formatDate(ev.start, TZ, 'yyyy-MM-dd') === d.date &&
      (d.allDay ? ev.allDay : !ev.allDay && Utilities.formatDate(ev.start, TZ, 'HH:mm') === d.start));
    if (dup) return skipped.push(d);
    const created = insertEvent_(d);
    added.push(Object.assign({ calendarId: calendarIdFor_(d.calendar), eventId: created.id }, d));
  });
  return { added, skipped };
}

/** "Added 3 events" with the list and one Undo all button. */
function photoAddedMessage_(result, note) {
  const { added, skipped } = result;
  const n = added.length;
  if (!n) {
    return reminderCard_({ kind: 'photo', label: 'From your photo', title: 'Already in your calendar',
      note: skipped.map(d => `${shortDate_(d.date)} ${d.title}`).join('\n') });
  }
  const card = photoPreviewMessage_(null, { events: added, note: [note, skipped.length ? `Skipped ${skipped.length} already in your calendar.` : ''].filter(Boolean).join(' ') });
  const ref = Utilities.getUuid().slice(0, 8);
  CacheService.getScriptCache().put('evlist:' + ref, JSON.stringify(added.map(d => ({ calendarId: d.calendarId, eventId: d.eventId }))), EVENT_REF_SECONDS);
  card.altText = `Added ${n} event${n === 1 ? '' : 's'} from your photo`;
  card.contents.footer = { type: 'box', layout: 'horizontal', paddingAll: '12px', paddingTop: '0px', contents: [
    { type: 'button', style: 'secondary', height: 'sm',
      action: { type: 'postback', label: n === 1 ? 'Undo' : 'Undo all', data: `ev:undoall:${ref}`, displayText: 'Undo' } }] };
  return card;
}


// ======= REMINDER CHECK-UP (run from the editor) =======
/**
 * Run this when a reminder didn't arrive. It looks at each thing a reminder needs and logs what's wrong,
 * then sends you one test reminder card (1 push message).
 */
function checkReminderSetup() {
  const props = PropertiesService.getScriptProperties();
  const triggers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  const owner = props.getProperty('LINE_OWNER_USER_ID');
  const list = loadReminders_();

  console.log(triggers.includes('checkReminders')
    ? '✅ 1. The 5-minute reminder check is set up.'
    : '❌ 1. No reminder check trigger. Run setupTriggers once (choose it in the dropdown, press Run).');
  console.log(owner && /^U[0-9a-f]{32}$/.test(owner)
    ? '✅ 2. LINE_OWNER_USER_ID looks right.'
    : `❌ 2. LINE_OWNER_USER_ID is ${owner ? 'not a LINE user ID (it should start with U and be 33 characters)' : 'missing'}.`);
  console.log(list.length
    ? `ℹ️ 3. Waiting reminders:\n${list.map(r => `   ${Utilities.formatDate(new Date(r.at), TZ, 'EEE d MMM HH:mm')}  ${r.text}${r.at <= Date.now() ? '  ← overdue, should have been sent' : ''}`).join('\n')}`
    : 'ℹ️ 3. No reminders waiting (sent ones are removed from this list).');

  if (!owner) return;
  const code = lineApi_('/v2/bot/message/push', { to: owner, messages: [reminderCard_({
    kind: 'due', label: 'Reminder', title: 'Test reminder: pushing works', when: Date.now(),
  })] });
  console.log(code >= 200 && code < 300
    ? '✅ 4. Test reminder sent. Check LINE.'
    : code === 429
      ? '❌ 4. LINE refused: monthly push message limit reached (free plan). Reminders resume next month, or upgrade the LINE plan.'
      : `❌ 4. LINE refused the push (HTTP ${code}). See the error line above for the reason.`);
}
