// ======= TRAVEL (Google Maps) =======
// "Leave 7:35 · 32 min" on the day card, from real driving times with traffic.
// Google Maps comes with Apps Script (no key). If it fails, runs out of quota or doesn't answer,
// the bot uses the estimates below instead, and skips Maps for an hour so it doesn't keep failing.

const TRAVEL = {
  bufferMin: 10,          // parking and walking in
  mapsCooldownMin: 60,    // after a Maps failure, use estimates for this long
  rushExtraMin: 20,       // added to estimates on weekdays 7:00–9:30 and 16:30–19:30
};

// PLACES, PLACE_FOR_CALENDAR and TRAVEL_ESTIMATES are in Config.gs.

/** Events that never need a trip (holidays and the calendars in TRAVEL_SKIP_CALENDARS). */
function travelEvent_(ev) {
  return !ev.allDay && !['Holiday', ...TRAVEL_SKIP_CALENDARS].includes(ev.calendar);
}

/** Which place an event is at: a known place, else its calendar's usual place, else its own location, else null. */
function placeOf_(ev) {
  const text = `${ev.title || ''} ${ev.location || ''}`;
  for (const key of Object.keys(PLACES)) {
    if (PLACES[key].match && PLACES[key].match.test(text)) return Object.assign({ key }, PLACES[key]);
  }
  const usual = PLACE_FOR_CALENDAR[ev.calendar];
  const usualPlace = usual && PLACES[usual] ? Object.assign({ key: usual }, PLACES[usual]) : null;
  // Calendars in CALENDAR_PLACE_WINS ignore the event's own location (e.g. a room number, not an address).
  if (usualPlace && CALENDAR_PLACE_WINS.includes(ev.calendar)) return usualPlace;
  if (ev.location) return { key: 'custom:' + ev.location, name: ev.location, at: ev.location, custom: true };
  return usualPlace;
}

function estimateMinutes_(fromKey, toKey, when) {
  const base = TRAVEL_ESTIMATES[`${fromKey}-${toKey}`] ?? TRAVEL_ESTIMATES[`${toKey}-${fromKey}`];
  if (base == null) return null;
  const day = Number(Utilities.formatDate(when, TZ, 'u')); // 1 = Mon … 7 = Sun
  const hm = Number(Utilities.formatDate(when, TZ, 'H')) * 60 + Number(Utilities.formatDate(when, TZ, 'm'));
  const rush = day <= 5 && ((hm >= 420 && hm <= 570) || (hm >= 990 && hm <= 1170));
  return base + (rush ? TRAVEL.rushExtraMin : 0);
}

/**
 * Driving minutes from one place to another, arriving around `arrive`.
 * Returns { mins, source: 'maps' | 'estimate' } or null when neither knows the trip.
 */
function travelMinutes_(from, to, arrive) {
  const cache = CacheService.getScriptCache();
  const hourKey = Utilities.formatDate(arrive, TZ, 'yyyyMMddHH');
  const key = 'trip:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.MD5, `${from.at}|${to.at}|${hourKey}`)).slice(0, 22);
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  const estimate = estimateMinutes_(from.key, to.key, arrive);
  let result = null;

  if (!cache.get('maps:down')) {
    try {
      const finder = Maps.newDirectionFinder()
        .setOrigin(from.at)
        .setDestination(to.at)
        .setMode(Maps.DirectionFinder.Mode.DRIVING)
        .setLanguage('en');
      // Ask for traffic at the time you'd leave (only possible for future times).
      const depart = new Date(arrive.getTime() - ((estimate || 30) + TRAVEL.bufferMin) * 60000);
      if (depart.getTime() > Date.now()) finder.setDepart(depart);
      const res = finder.getDirections();
      if (res.status !== 'OK') throw new Error(`Maps status ${res.status}`);
      const leg = res.routes[0].legs[0];
      const seconds = (leg.duration_in_traffic || leg.duration).value;
      result = { mins: Math.max(1, Math.round(seconds / 60)), source: 'maps' };
    } catch (err) {
      // Quota used up, timeout, bad place, service down: use estimates for a while.
      console.warn('Google Maps failed; using estimates for', TRAVEL.mapsCooldownMin, 'min:', err.message);
      cache.put('maps:down', '1', TRAVEL.mapsCooldownMin * 60);
    }
  }

  if (!result && estimate != null) result = { mins: estimate, source: 'estimate' };
  if (result) cache.put(key, JSON.stringify(result), result.source === 'maps' ? 6 * 3600 : 30 * 60);
  return result;
}

/**
 * Leave times for one day's events: { [eventId]: { leave: Date, mins, source, from, tight } }.
 * Each trip starts at the previous event's place, or at home for the first one.
 */
function leaveTimes_(events) {
  const out = {};
  const timed = events
    .filter(ev => travelEvent_(ev) && !ev.startsBeforeDay)
    .sort((a, b) => a.start - b.start);

  let here = Object.assign({ key: 'home' }, PLACES.home);
  let freeFrom = null; // when the previous event ends
  timed.forEach(ev => {
    const place = placeOf_(ev);
    if (!place) return;
    if (place.key !== here.key) {
      let trip = null;
      try { trip = travelMinutes_(here, place, ev.start); } catch (err) { console.warn('Travel time failed:', err.message); }
      if (trip) {
        const leaveMs = ev.start.getTime() - (trip.mins + TRAVEL.bufferMin) * 60000;
        const leave = new Date(Math.floor(leaveMs / 300000) * 300000); // round down to 5 minutes
        out[ev.id] = {
          leave, mins: trip.mins, source: trip.source, from: here.name,
          tight: Boolean(freeFrom && leave < freeFrom),
        };
      }
    }
    here = place;
    freeFrom = ev.end;
  });
  return out;
}

/** Plain lines for the AI: "- Team meeting at Office: leave Home by 7:35 (32 min with traffic)". */
function travelTextForAI_(events) {
  const times = leaveTimes_(events);
  const hm = d => Utilities.formatDate(d, TZ, 'H:mm');
  return events.filter(ev => times[ev.id]).map(ev => {
    const t = times[ev.id];
    return `- ${displayTitle_(ev)}: leave ${t.from} by ${hm(t.leave)} (${t.mins} min drive` +
      `${t.source === 'maps' ? ' with traffic' : ', estimate'} + ${TRAVEL.bufferMin} min parking)` +
      (t.tight ? ' — TIGHT: the previous event ends after this leave time' : '');
  });
}

// ======= "How long to get home?" =======
// Travel questions use where you are according to your calendar: during an event you are at its place;
// up to an hour after one you are still near it; otherwise at home.

const TRAVEL_Q_RE = /กี่นาที|นานไหม|นานมั้ย|ใช้เวลา|ไกลไหม|ไกลมั้ย|รถติด|ออกกี่โมง|ต้องออก|กลับบ้าน|ไปถึง|ถึงกี่โมง|how long|how far|traffic|drive|commute|get (home|to|back)|leave (by|at|for)|eta\b/i;

// Words that mean the same kind of place, so "gym" finds an event called "Training session @ Jetts Fitness".
// Add your own groups in Config.gs (PLACE_KINDS); these cover common cases.
// A function so it works whatever order the files load in.
function placeAliases_() {
  return [
  /ยิม|gym|ฟิตเนส|fitness|training|เทรน|workout|ออกกำลัง|exercise/i,
  /สนามบิน|airport/i,
  /โรงพยาบาล|รพ\.?|hospital|clinic|คลินิก/i,
  /ร้านอาหาร|กินข้าว|dinner|lunch|ข้าวเย็น|ข้าวเที่ยง/i,
  ...PLACE_KINDS,
  ];
}

function isTravelQuestion_(text) { return TRAVEL_Q_RE.test(text || ''); }

/** Where you are at `now`, from today's events. */
function whereNow_(events, now) {
  const timed = events.filter(travelEvent_).sort((a, b) => a.start - b.start);
  const current = timed.find(ev => ev.start <= now && ev.end > now && placeOf_(ev));
  if (current) return { place: placeOf_(current), why: `at "${displayTitle_(current)}" until ${hmTravel_(current.end)}`, until: current.end };
  const recent = timed.filter(ev => ev.end <= now && now - ev.end <= 60 * 60000 && placeOf_(ev)).pop();
  if (recent) return { place: placeOf_(recent), why: `"${displayTitle_(recent)}" ended at ${hmTravel_(recent.end)}, so probably still nearby` };
  return { place: Object.assign({ key: 'home' }, PLACES.home), why: 'no event right now, so assumed at home' };
}

/**
 * Places the question points to: places named in it (PLACES match / words), "work" = your next work event,
 * or an upcoming event named in the question (its own location, e.g. a gym session). Default: next event + home.
 */
function destinationsFor_(text, events, now, here) {
  const out = [];
  const push = p => { if (p && p.key !== here.key && !out.some(o => o.key === p.key)) out.push(p); };
  const known = k => Object.assign({ key: k }, PLACES[k]);
  const lower = String(text).toLowerCase();

  Object.keys(PLACES).forEach(k => {
    const p = PLACES[k];
    if ((p.match && p.match.test(text)) || (p.words && p.words.test(text))) push(known(k));
  });

  const upcoming = events.filter(ev => travelEvent_(ev) && ev.start > now && placeOf_(ev)).sort((a, b) => a.start - b.start);
  // An event named in the question: "how long to the gym" → the gym session's own location.
  upcoming.forEach(ev => {
    const evText = `${ev.title} ${ev.location || ''}`;
    const words = evText.toLowerCase().split(/[\s,()·\-–/]+/).filter(w => w.length >= 3);
    const sameKind = placeAliases_().some(re => re.test(text) && re.test(evText));
    if (sameKind || words.some(w => lower.includes(w))) push(placeOf_(ev));
  });
  // "work" = the next event in a work calendar, else the usual place of that calendar.
  if (WORK_WORDS.test(text)) {
    const next = upcoming.find(ev => WORK_CALENDARS.includes(ev.calendar));
    const usual = WORK_CALENDARS.map(c => PLACE_FOR_CALENDAR[c]).find(k => k && PLACES[k]);
    if (next) push(placeOf_(next)); else if (usual) push(known(usual));
  }
  if (!out.length) {
    if (upcoming[0]) push(placeOf_(upcoming[0]));
    push(known('home'));
  }
  return out.slice(0, 4);
}

function hmTravel_(d) { return Utilities.formatDate(d, TZ, 'H:mm'); }

/** Lines for the AI: where you are and drive times from there, now and when your current event ends. */
function travelNowText_(text, events, now) {
  now = now || new Date();
  const where = whereNow_(events, now);
  const dests = destinationsFor_(text, events, now, where.place);
  const lines = [`Where I am: ${where.place.name} (${where.why}).`];
  dests.forEach(to => {
    const parts = [];
    const nowTrip = travelMinutes_(where.place, to, new Date(now.getTime() + 30 * 60000));
    if (nowTrip) parts.push(`leaving now about ${nowTrip.mins} min${nowTrip.source === 'maps' ? ' with traffic' : ' (estimate)'}`);
    if (where.until) {
      const later = travelMinutes_(where.place, to, new Date(where.until.getTime() + 30 * 60000));
      if (later) parts.push(`leaving at ${hmTravel_(where.until)} about ${later.mins} min${later.source === 'maps' ? ' with traffic' : ' (estimate)'}`);
    }
    if (parts.length) lines.push(`- ${where.place.name} → ${to.name}: ${parts.join('; ')}.`);
  });
  return lines;
}

/**
 * Run from the editor to check every place is found. Shows drive times from home
 * in 2 hours, and next Monday in the 8:00 and 17:30 rush, side by side with your estimates.
 */
function testTravel() {
  let monday = addDays_(todayKey_(), 1);
  while (weekdayIndex_(monday) !== 1) monday = addDays_(monday, 1);
  const at = (h, m) => new Date(keyToDate_(monday).getTime() + (h * 60 + m) * 60000);
  const times = [
    ['In 2 hours', new Date(Date.now() + 2 * 3600000)],
    [`Mon ${monday.slice(5)} 8:00`, at(8, 0)],
    [`Mon ${monday.slice(5)} 17:30`, at(17, 30)],
  ];
  const home = Object.assign({ key: 'home' }, PLACES.home);
  Object.keys(PLACES).filter(k => k !== 'home').forEach(k => {
    const to = Object.assign({ key: k }, PLACES[k]);
    const cells = times.map(([label, when]) => {
      const r = travelMinutes_(home, to, when);
      return `${label}: ${r ? r.mins + ' min' + (r.source === 'maps' ? '' : ' (est.)') : '?'}`;
    });
    const est = estimateMinutes_('home', k, times[1][1]);
    console.log(`${PLACES.home.name} → ${PLACES[k].name} | ${cells.join(' | ')} | your rush estimate: ${est ?? '?'} min`);
  });
}
