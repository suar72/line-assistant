# LINE Assistant

A personal assistant that lives in LINE and runs free on Google Apps Script. It reads your Google Calendar, checks the weather and traffic, tracks your money in a Google Sheet, and files your documents in Google Drive. You talk to it in plain Thai or English.

It answers only you (one LINE account), so your calendar and money stay private.

## What it does

| You send | It does |
|---|---|
| `today`, `tomorrow`, `friday`, `25/12`, `week` | A card with that day's events, weather, rain hours, leave times and 2–3 suggestions |
| *(every morning, 6:00)* | Pushes today's card to you |
| `am I free friday afternoon?`, `พรุ่งนี้เลิกกี่โมง` | Answers from your calendar |
| `add team meeting 9:00 tomorrow` | Creates the event in the right calendar |
| `move the meeting to 10:00`, `cancel gym tomorrow` | Edits or deletes an event, with an Undo button |
| `remind me at 15:00 to call the bank` | Pushes a reminder at that time |
| `will it rain at 5pm?` | Weather card from the hourly forecast |
| `how long to get home?` | Driving time from where your calendar says you are, using Google Maps with live traffic |
| `coffee 65`, a photo of a receipt or bank slip | Records the expense in your budget sheet |
| `how much did I spend on food this month?` | Answers from your budget sheet |
| Forward any file (PDF, Word, image…) | Saves it to Drive in a dated folder, names it clearly, and finds it again later (`where is my passport scan?`) |
| Any other question | A general answer |

## Files

| File | What it is |
|---|---|
| `src/Config.gs` | **Everything you customise.** Your profile, calendars, places, budget categories. See [CUSTOMIZE.md](CUSTOMIZE.md). |
| `src/LineSDK.gs` | LINE webhook, daily push, day and week cards, weather, quick add |
| `src/Assistant.gs` | Understands free-text messages and routes them |
| `src/Actions.gs` | Edit/delete events, reminders, reading photos |
| `src/Budget.gs` | Budget sheet: records, dashboard, money questions |
| `src/Files.gs` | Saving and finding files in Drive |
| `src/Travel.gs` | Leave times and travel questions (Google Maps, with your own estimates as backup) |
| `src/FunctionAI.gs` | Connection to the AI (OpenAI, Claude or Gemini) and the suggestions prompt |
| `src/appsscript.json` | Project settings (time zone, Calendar service) |

## Setup (about 20 minutes)

### 1. LINE bot
1. Go to the [LINE Developers Console](https://developers.line.biz/console/), create a provider, then a **Messaging API** channel.
2. In **Messaging API**, issue a **Channel access token (long-lived)**. Keep it for step 3.
3. In the LINE Official Account settings, turn **off** auto-reply messages and greeting messages, and turn **on** webhooks.

### 2. Apps Script project
1. Go to [script.google.com](https://script.google.com) and create a new project.
2. **Project Settings** → tick **Show "appsscript.json" manifest file in editor**.
3. Create one file per `.gs` file in `src/` with the same name, and paste the contents. Replace `appsscript.json` with the one from `src/`. (Or use [clasp](https://github.com/google/clasp): `clasp create`, then `clasp push` from `src/`.)
4. Edit `Config.gs` for yourself — at least `PROFILE`, `TZ`, `HOME` and `CALENDARS`. See [CUSTOMIZE.md](CUSTOMIZE.md).

### 3. Script Properties (secrets)
**Project Settings → Script Properties**, add:

| Property | Value |
|---|---|
| `LINE_ACCESS_TOKEN` | The channel access token from step 1 |
| `AI_PROVIDER` | `openai`, `claude` or `gemini` |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | The key for the provider you chose |
| `AI_MODEL` | *(optional)* a model name, to override the default in `FunctionAI.gs` |
| `QUICK_ADD_MODEL` | *(optional)* a cheaper model for "add …" |
| `DAILY_SUMMARY_HOUR` | *(optional)* hour of the morning push, 0–23 (default 6) |
| `USER_NOTES` | *(optional)* short notes the AI always reads, e.g. `I'm on leave until 5 Jan.` Easy to change without editing code. |
| `LINE_OWNER_USER_ID` | Your LINE user ID — see step 5 |

The bot creates `BUDGET_SHEET_ID`, `FILES_FOLDER_ID`, `FILES_SHEET_ID` and a few others itself. Don't edit those.

### 4. Deploy
1. **Deploy → New deployment → Web app**. Execute as **Me**, access **Anyone**. Authorize when asked.
2. Copy the web app URL. In the LINE console, **Messaging API → Webhook URL**, paste it and press **Verify**.
3. In the editor, run `setupTriggers` once (daily push, weather refresh, reminders). Run `setupBudget` once to create the budget sheet.

### 5. Lock it to you
1. Add the bot as a friend in LINE and send it any message. Until an owner is saved, it does nothing but reply with your user ID (starts with `U`, 33 characters).
2. Put it in the `LINE_OWNER_USER_ID` script property. From now on the bot answers only you.

You can also copy the ID from the [LINE Developers Console](https://developers.line.biz/console/): your channel → **Basic settings** → **Your user ID**. Use this bot's own channel, since the ID differs between providers.

### Updating the code later
Paste the changed files, save, then **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. The webhook URL stays the same. If a change needs a new permission, run `setupTriggers` once to authorize it.

## Checking it works
Run these from the editor and read the log:
- `testTodayMessage` — builds today's card
- `testAI` — one call to your AI provider
- `testQuickAdd` — what "add …" would create (nothing is added)
- `testTravel` — every place in `PLACES` found on Google Maps, next to your estimates
- `testAssistant` — how free-text questions are routed
- `testBudget` — how money messages are read

## Optional: settings page

`Settings.gs` and `SettingsPage.html` add a phone-friendly page for editing calendars, places, rules and keys without touching code. They are an add-on: no other file needs changing, and deleting the two files puts the bot back to `Config.gs`.

Two more pages plug into the same add-on, and all three share one look and menu from `Shell.html` (a top bar on computers, a tab bar on phones):

| Files | Page | Open it by sending |
|---|---|---|
| `BudgetData.gs` + `BudgetPage.html` | Budget dashboard: pace, categories, trends, and editing entries and category budgets | `dashboard` |
| `FilesData.gs` + `FilesPage.html` | Every saved file: search, ask, rename, re-tag, delete and restore | `files page` |
| `Settings.gs` + `SettingsPage.html` | Settings | `settings` |

Only you get the links. Tapping a saved-money card in LINE opens the dashboard, and file cards gain an "All files" link, while "Open" still goes straight to the file in Google Drive. Leave out a pair of files and its page and links simply don't appear. After adding or changing any of these files, save, then deploy a new version (Deploy → Manage deployments → edit → New version).

1. Add both files to the project, save, then Deploy → Manage deployments → ✏️ → New version.
2. Send `settings` (or `ตั้งค่า`) to the bot in LINE and tap **Open settings**. Or run `settingsLink()` in the editor and open the link it logs. Keep the link private; it carries a secret key.

Values saved on the page are kept in Script Properties (`CFG_…`) and used instead of the matching parts of `Config.gs`. "Reset" on the page clears them.

## Cost
- Apps Script, Google Calendar, Drive, Sheets and Google Maps (built-in service) are free within Google's daily quotas.
- LINE: replies are free; the morning push and reminders count toward the free monthly push quota of your LINE plan.
- AI: pay-per-use with your provider. A personal assistant typically costs a few US dollars a month or less with a small model.

## Rebuilding with an AI assistant
Hand this whole repository to an AI coding assistant and say what you want changed. [AI_REBUILD.md](AI_REBUILD.md) tells it how the project is laid out and what to keep.

## License
[MIT](LICENSE)
