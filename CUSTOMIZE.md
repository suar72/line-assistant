# Making it yours

**Easiest:** send **settings** to the bot in LINE (or run `settingsLink` in the editor) and change things on the settings page. Saving takes effect from the next message, with no redeploy. What you save there overrides `Config.gs`.

Everything personal is also in **`src/Config.gs`**, as the starting values. You normally don't need to touch any other file.
After editing, save and deploy a new version (see README → *Updating the code later*).

## The settings, in order

### Who you are
| Setting | What it changes | Example |
|---|---|---|
| `BOT_NAME` | The name in alerts, the Drive folder and the sheet names | `'Mali'` |
| `PROFILE.about` | One or two sentences every AI prompt reads. **The single most useful setting** — the better it describes your life, the better the suggestions. | `'I am a nurse on rotating shifts at a hospital in Chiang Mai. I ride a motorbike.'` |
| `PROFILE.currency` | Currency the budget uses | `'Thai baht'` |
| `PERSONAL_RULES` | Extra one-line rules for suggestions and answers: nicknames, habits, how to read your calendar | `'Translate nicknames like ต้น (Ton).'` · `'Night shifts end at 7:00 the next morning; suggest sleep after.'` |
| `EXPERTISE` | The level general answers are written at | `'a senior nurse'`, `'a tax accountant'` |

`USER_NOTES` (a Script Property, not in `Config.gs`) is for things that change often, like *"On leave until 5 Jan"*. You can edit it without deploying.

### Time and home
| Setting | What it changes |
|---|---|
| `TZ`, `TZ_OFFSET` | Your time zone. Change both together, and the `timeZone` in `appsscript.json`. |
| `HOME` | Latitude/longitude for the weather forecast and the start of each day's trips |

### Calendars
| Setting | What it changes |
|---|---|
| `CALENDARS` | Which Google Calendars the bot reads, and the short name it calls each. Get an ID from Google Calendar → Settings → *the calendar* → **Integrate calendar → Calendar ID**. Keep the `Holiday` line (change the country if needed). |
| `CALENDAR_COLORS` | The dot colour per calendar on cards |
| `CALENDAR_SHORT` | A shorter label when a calendar name is long |
| `CALENDAR_GUIDE` | **What each calendar is for**, in a sentence. The AI uses this to understand your day and to pick the calendar when you type `add …`. Write it like you'd explain to a new assistant. |
| `CALENDAR_RULES` | Extra hints for choosing a calendar: *"Words like shift, ward, OT mean Work."* |
| `EVENT_FILTERS` | Hide some events from cards. E.g. a shared calendar where only some events matter: `'Partner': title => /stay over/i.test(title)` |
| `WORK_CALENDARS`, `WORK_WORDS` | Which calendars count as "work" for questions like *"how long to get to work?"* |

### Places and travel
Leave times on the cards and travel answers come from Google Maps (live traffic, no API key needed). Your estimates are the backup when Maps is down or over quota.

| Setting | What it changes |
|---|---|
| `PLACES` | Places you go often. `name` is shown on cards. `at` is what Maps looks up: coordinates `'13.75,100.50'` (most reliable) or a full place name. `match` finds the place in an event's title or location. Optional `words` finds it in a question (*"มหาลัย"* → your university). **Keep a place called `home`.** Put specific places before general ones — the first match wins. |
| `PLACE_FOR_CALENDAR` | Where a calendar's events usually happen, when the event has no location. `'Work': 'office'` |
| `CALENDAR_PLACE_WINS` | Calendars where that usual place beats the event's location text — handy when the location field holds a room number |
| `TRAVEL_SKIP_CALENDARS` | Calendars that never need a trip (birthdays, a partner's calendar) |
| `PLACE_KINDS` | Extra "same kind of place" words for travel questions: `/pool|swim|สระว่ายน้ำ/i` lets *"how long to the pool?"* find an event at "Sports Club" |
| `TRAVEL_ESTIMATES` | Your own minutes between places, `'home-office': 30`. One direction is enough. Rush hour (weekdays 7:00–9:30, 16:30–19:30) adds `TRAVEL.rushExtraMin` (in `Travel.gs`). |
| `TRAVEL_TIMES` | The same estimates as text, for the AI |

**Finding coordinates:** open the place in Google Maps on a computer. The link contains `!3d13.7563!4d100.5018` — that's latitude, longitude. Or right-click the pin and click the numbers to copy them.

Events with their own location (a gym, a restaurant) work without being in `PLACES` — Maps looks up the location text. They just have no estimate when Maps is down.

Run `testTravel` after editing: it prints each place's drive time from home next to your estimate.

### Budget
| Setting | What it changes |
|---|---|
| `DEFAULT_CATEGORIES` | Categories created by `setupBudget`: type, name, monthly budget (0 = none) and a hint the AI uses to choose. **Only used once.** After setup, edit the **Categories** tab in the sheet instead — the bot reads it live. |
| `KNOWN_PAYERS` | Employers and clients who pay you, so income gets the same name every time. New payers are added automatically. |
| `PAYER_ALIASES` | Other spellings of a payer: `'Acme Co': ['Acme', 'แอคมี่']` |

### Examples
`EXAMPLES` are shown in help text and replies. Change them to things you'd really type.

## Other things you might change (outside Config.gs)
| What | Where |
|---|---|
| Morning push time | Script Property `DAILY_SUMMARY_HOUR`, then run `setupTriggers` |
| AI provider and model | Script Properties `AI_PROVIDER`, `AI_MODEL`; defaults in `AI_CONFIG` in `FunctionAI.gs` |
| How suggestions are written (length, tone) | `systemPrompt_()` in `FunctionAI.gs` |
| Buffer added for parking, Maps cooldown, rush-hour extra | `TRAVEL` in `Travel.gs` |
| Card colours | `THEME` in `LineSDK.gs` |
| Quick-reply buttons under messages | `QUICK_REPLY` in `LineSDK.gs` |
| Drive folder layout for files | `FILES` in `Files.gs` |

## Example: a full Config for a different person
> Nok is a university lecturer in Khon Kaen who teaches on two campuses and swims three times a week.

```js
const BOT_NAME = 'NokBot';
const PROFILE = { about: 'I am a university lecturer in Khon Kaen. I drive between two campuses and swim in the evenings.', role: 'a lecturer', currency: 'Thai baht', currencySign: '฿' };
const PERSONAL_RULES = ['Classes on the Nong Khai campus need 1 hour of driving; mention it.'];
const HOME = { lat: 16.4419, lng: 102.8360 };
const CALENDARS = {
  'primary': 'Personal',
  'xyz@group.calendar.google.com': 'Teaching',
  'en.th#holiday@group.v.calendar.google.com': 'Holiday',
};
const CALENDAR_GUIDE = [
  "- 'Teaching' calendar: lectures, office hours, exams and faculty meetings.",
  "- 'Personal' calendar: swimming, errands, family and friends.",
].join('\n');
const WORK_CALENDARS = ['Teaching'];
const PLACES = {
  home:      { name: 'Home', at: `${HOME.lat},${HOME.lng}`, match: /บ้าน|\bhome\b/i, words: /บ้าน|\bhome\b/i },
  nongkhai:  { name: 'Nong Khai campus', at: 'Khon Kaen University Nong Khai Campus', match: /หนองคาย|nong ?khai/i },
  campus:    { name: 'Main campus', at: 'Khon Kaen University', match: /มข|kku|campus/i, words: /มหาลัย|university|campus/i },
  pool:      { name: 'Pool', at: 'KKU Swimming Pool', match: /swim|pool|ว่ายน้ำ/i },
};
const PLACE_FOR_CALENDAR = { 'Teaching': 'campus' };
const TRAVEL_ESTIMATES = { 'home-campus': 15, 'home-nongkhai': 75, 'home-pool': 12, 'campus-pool': 5 };
```
