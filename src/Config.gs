/**
 * Config.gs — EVERYTHING YOU CUSTOMISE LIVES HERE.
 *
 * The other files are the engine and should not need editing. Change the values below to make the
 * assistant yours: who you are, your calendars, your places, your budget categories.
 * See CUSTOMIZE.md for what each setting does, with examples.
 *
 * Easier: open the settings page (send "settings" to the bot in LINE, or run settingsLink() here).
 * Anything saved there overrides this file, without redeploying.
 *
 * Secrets never go in this file. They go in Project Settings → Script Properties (see README.md).
 */

// ======= WHO YOU ARE =======
var BOT_NAME = 'LINE Assistant';  // shown in alerts and used for the Drive folder / sheet names

var PROFILE = {
  // One or two sentences the AI always reads. Your job, your routine, anything that changes good advice.
  about: 'I work full time in an office in Bangkok and live in a condo.',
  // Short form for prompts that need your role in a few words.
  role: 'an office worker',
  currency: 'Thai baht',
  currencySign: '฿',
};

// Extra rules for the daily suggestions: people's names, habits, how to read your calendar.
// Keep each one a single plain sentence. Leave the list empty if you have none.
var PERSONAL_RULES = [
  // 'Translate nicknames like ต้น (Ton) and เอ็ม (M).',
  // 'For workout events, assume the gym in my building unless another place is in the title.',
  // 'On public holidays the office is closed, but personal events still happen.',
];

// Answers to general questions (not about your calendar or money) are written at this level.
var EXPERTISE = 'a knowledgeable assistant';  // e.g. 'a dental specialist', 'a senior software engineer'


// ======= TIME ZONE AND HOME =======
const TZ = 'Asia/Bangkok';     // any IANA time zone
const TZ_OFFSET = '+07:00';    // must match TZ (no daylight saving in Thailand; change both if you move)
var HOME = { lat: 13.7563, lng: 100.5018 };  // weather forecast and the start of each day's trips


// ======= GOOGLE CALENDARS =======
// Calendar ID → the name the bot uses. Find an ID in Google Calendar › Settings › (calendar) › Integrate calendar.
// 'primary' is your main calendar. Keep the Holiday line: it marks public holidays (red days).
var CALENDARS = {
  'primary': 'Personal',
  // 'abc123@group.calendar.google.com': 'Work',
  // 'def456@group.calendar.google.com': 'Family',
  'en.th#holiday@group.v.calendar.google.com': 'Holiday',  // other countries: en.usa#holiday@…, en.uk#holiday@…
};

// Colour of each calendar's dot on the cards.
var CALENDAR_COLORS = {
  'Personal': '#3B82F6',
  'Work': '#EF4444',
  'Family': '#A855F7',
};

// Shorter label under each event, when the calendar name is long.
var CALENDAR_SHORT = {
  'Personal': 'Personal',
  'Work': 'Work',
  'Family': 'Family',
};

// What each calendar is for. The AI reads this for suggestions, answers, and to pick a calendar for "add …".
var CALENDAR_GUIDE = [
  "- 'Personal' calendar: personal life — workouts, errands, meals, appointments, friends.",
  "- 'Work' calendar: work shifts, meetings and deadlines.",
  "- 'Family' calendar: family events and visits.",
].join('\n');

// Extra hints for choosing a calendar when you type "add …". One sentence each.
var CALENDAR_RULES = [
  '- Meetings, shifts, deadlines and anything at the office mean Work.',
  '- When unsure, choose Personal.',
];

// Hide some events from the cards. Return true to SHOW the event. Holiday is always shown in the header only.
// Example: show a shared calendar only when the title mentions you:
//   'Partner': title => /stay over/i.test(title),
var EVENT_FILTERS = {};

// Calendars that count as "work" for travel questions like "how long to work?".
var WORK_CALENDARS = ['Work'];
var WORK_WORDS = /ที่ทำงาน|ทำงาน|ออฟฟิศ|office|\bwork\b/i;


// ======= PLACES AND TRAVEL (Google Maps) =======
// Each place: name shown on cards, "at" for Google Maps (coordinates "lat,lng" or a full place name),
// "match" finds it in an event's title or location, optional "words" finds it in a question.
// Order matters: the first place that matches wins, so put specific places before general ones.
// Tip: open the place in Google Maps; the coordinates are in the link after "!3d" and "!4d".
var PLACES = {
  home:   { name: 'Home',   at: `${HOME.lat},${HOME.lng}`, match: /บ้าน|คอนโด|\bhome\b|condo/i, words: /บ้าน|คอนโด|ห้อง|\bhome\b|condo/i },
  office: { name: 'Office', at: 'Siam Paragon, Bangkok',  match: /office|ออฟฟิศ/i },
  // gym: { name: 'Gym', at: '13.7,100.5', match: /gym|ยิม|fitness/i },
};

// Events in these calendars happen at this place unless the title or location says otherwise.
var PLACE_FOR_CALENDAR = {
  'Work': 'office',
};

// Calendars where that usual place wins over the event's own location text
// (useful when the location field holds a room number rather than an address).
var CALENDAR_PLACE_WINS = [];

// Calendars whose events never need a trip (e.g. a shared partner calendar, birthdays).
var TRAVEL_SKIP_CALENDARS = [];

// Extra "same kind of place" groups for travel questions: "how long to the pool?" finds an event at "Sports Club".
var PLACE_KINDS = [
  // /สระว่ายน้ำ|pool|swim|sports club/i,
];

// Your own driving times in minutes (normal traffic), used when Google Maps is unavailable.
// Key "a-b" uses the PLACES keys; one direction is enough.
var TRAVEL_ESTIMATES = {
  'home-office': 30,
};

// Text version for the AI, used when Google Maps gives no answer.
var TRAVEL_TIMES = [
  '- Home to Office: 30 min',
].join('\n');


// ======= BUDGET =======
// Starting categories: [type, name, monthly budget (0 = none), hint for the AI].
// After the first setup you edit them in the Categories tab of the budget sheet instead.
const DEFAULT_CATEGORIES = [
  ['Expense', 'Food', 8000, 'Restaurants, cafes, coffee, groceries, convenience stores, food delivery, snacks'],
  ['Expense', 'Transportation', 3000, 'Taxi and ride-hailing, BTS, MRT, bus, train, flights'],
  ['Expense', 'Car', 0, 'Fuel, parking, tolls, car service, car insurance, car loan'],
  ['Expense', 'Home', 10000, 'Rent, condo fees, household items, furniture'],
  ['Expense', 'Utilities', 2000, 'Electricity, water, internet, mobile phone plan'],
  ['Expense', 'Subscriptions', 1000, 'Recurring bills such as streaming, cloud storage, software'],
  ['Expense', 'Health', 1000, 'Hospital, doctor, dentist, pharmacy, check-ups'],
  ['Expense', 'Personal care', 1000, 'Haircut, skincare, cosmetics'],
  ['Expense', 'Shopping', 3000, 'Clothes, shoes, bags, online shopping'],
  ['Expense', 'Gadgets', 2000, 'Electronics, accessories, apps'],
  ['Expense', 'Entertainment', 2000, 'Movies, games, hobbies, events'],
  ['Expense', 'Travel', 3000, 'Hotels, tours, trip costs'],
  ['Expense', 'Gifts', 0, 'Gifts and donations'],
  ['Expense', 'Debt', 0, 'Credit card payments, loans'],
  ['Expense', 'Savings', 0, 'Money moved to savings'],
  ['Expense', 'Investment', 0, 'Funds, stocks'],
  ['Expense', 'Other', 0, 'Anything that fits nowhere else'],
  ['Income', 'Salary', 0, 'Salary and pay from work (set the payer)'],
  ['Income', 'Side income', 0, 'Freelance or part-time work (set the payer)'],
  ['Income', 'Bonus', 0, 'Bonuses'],
  ['Income', 'Refund', 0, 'Money paid back to me, refunds'],
  ['Income', 'Interest', 0, 'Bank interest, dividends'],
  ['Income', 'Other', 0, 'Any other income'],
];

// Who pays you (employers, clients). New ones are added automatically the first time they appear.
var KNOWN_PAYERS = [];
// Other ways you write a payer: 'Exact name': ['other spelling', 'ชื่อภาษาไทย'].
var PAYER_ALIASES = {};


// ======= EXAMPLES SHOWN IN HELP TEXT AND TESTS =======
const EXAMPLES = {
  addEvent: 'add team meeting 9:00 tomorrow',
  question: 'am I free friday afternoon?',
  money: 'coffee 65',
};

// ======= SETTINGS PAGE =======
// Values saved on the settings page (Settings.gs) replace the ones above. Keep these two lines last.
var CONFIG_LOADED_ = true;
if (typeof applySavedSettings_ === 'function') applySavedSettings_();
