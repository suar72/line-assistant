# For AI assistants rebuilding this project

You've been given this repository so a user can make their own version. Read this first.

## Start by asking the user
Ask these, then fill in `src/Config.gs` from the answers (see [CUSTOMIZE.md](CUSTOMIZE.md) for every setting):
1. What do you do, and what does a normal week look like? → `PROFILE.about`, `PERSONAL_RULES`, `EXPERTISE`
2. Which Google Calendars do you use, and what goes in each? (calendar IDs, a sentence per calendar) → `CALENDARS`, `CALENDAR_GUIDE`, `CALENDAR_RULES`, `WORK_CALENDARS`
3. Where is home, and which places do you travel to often? (Google Maps links or coordinates, and your usual driving minutes between them) → `HOME`, `PLACES`, `PLACE_FOR_CALENDAR`, `TRAVEL_ESTIMATES`, `TRAVEL_TIMES`
4. Your time zone and currency → `TZ`, `TZ_OFFSET`, `appsscript.json` timeZone, `PROFILE.currency`
5. Budget categories and monthly amounts, and who pays you → `DEFAULT_CATEGORIES`, `KNOWN_PAYERS`
6. Which AI provider will you pay for? → Script Property `AI_PROVIDER` and its API key
7. Anything you don't want? (budget, files, travel) — see *Removing a feature* below

Then walk them through README → Setup. They need to create the LINE channel and paste the tokens themselves; never ask them to paste secrets into chat. Secrets go in Script Properties only.

## How the project fits together
- **Runtime:** Google Apps Script, V8. All `.gs` files share one global scope and **load in an order you can't rely on**. So a top-level `const` must not read a `const` from another file at load time — wrap it in a function (see `systemPrompt_()`, `helpText_()`, `placeAliases_()`, `FILES.folderName()`). Reading another file's constants *inside* a function is fine.
- **Entry points:** `doPost` (LINE webhook) in `LineSDK.gs`; time triggers made by `setupTriggers` (daily push, `refreshWeather`, reminders).
- **Message flow:** `handleEvent` → plain date / `week` / `add …` handled in `LineSDK.gs`; everything else → `routeMessage_` in `Assistant.gs` (cheap AI call that returns an intent and date range) → the handler for that intent (`answerQuestion_`, `Actions.gs`, `Budget.gs`, `Files.gs`, `answerGeneral_`).
- **AI calls:** all go through `AI_GPT(prompt, options)` in `FunctionAI.gs`, which supports OpenAI, Claude and Gemini, retries, caching and JSON schemas. Add new AI features through it.
- **Replies:** LINE Flex Messages built in code (`buildDayMessage`, `scheduleRows_`, the `THEME` colours). The AI returns structured blocks; code turns them into cards.
- **Travel:** `Travel.gs` uses the built-in `Maps` service; on any failure it falls back to `TRAVEL_ESTIMATES` and pauses Maps for an hour (CacheService key `maps:down`).
- **Storage:** Script Properties for settings and small state, CacheService for short-lived caches, a Google Sheet for the budget and the file index, Drive for files.
- **Security:** Apps Script can't read LINE's signature header, so the bot only answers `LINE_OWNER_USER_ID`. Keep that check.

## Rules when changing it
- Keep personal details in `Config.gs` and Script Properties, not in the engine files.
- Prompts must stay in sync with the data the code passes in. If you add a field to a prompt, compute it in code — don't let the AI guess numbers (times, money, distances) that code can calculate.
- LINE limits: a reply token works once and within about a minute; Flex messages have size limits; push messages count against the LINE plan's monthly quota.
- Apps Script limits: 6-minute execution time, UrlFetch and Maps daily quotas. Anything slow goes in a trigger, not the webhook.
- After changing code, run the `test…` functions from the editor (README → *Checking it works*), then deploy a **new version** of the existing deployment so the webhook URL stays the same.

## Removing a feature
- **Budget:** in `Assistant.gs`, stop routing the `money` and `money_ask` intents (and the money branch for photos in `Actions.gs`); delete `Budget.gs`; skip `setupBudget`.
- **Files:** stop routing the `file` intent and file messages in `handleEvent`; delete `Files.gs`.
- **Travel:** make `leaveTimes_` return `{}` and `isTravelQuestion_` return `false`; the cards and answers then simply have no leave times.
Search for the removed file's function names afterwards and remove the calls.
