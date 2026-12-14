/**
 * FunctionAI.gs — the AI connection (OpenAI, Claude or Gemini) and the daily "Suggestions" prompt.
 *
 * Script Properties (Project Settings → Script Properties):
 *   AI_PROVIDER        openai | claude | gemini        (default: openai)
 *   AI_MODEL           optional, overrides the default model for that provider
 *   QUICK_ADD_MODEL    optional, model for "add …" (default gpt-6-luna on OpenAI: cheap, and the task is easy)
 *   USER_NOTES         optional, free text the AI always reads, e.g. "I drive. Gym moved to 19:00."
 *   OPENAI_API_KEY     needed when AI_PROVIDER = openai
 *   ANTHROPIC_API_KEY  needed when AI_PROVIDER = claude
 *   GEMINI_API_KEY     needed when AI_PROVIDER = gemini
 */

const AI_CONFIG = {
  maxOutputTokens: 1200,         // includes hidden reasoning tokens; 2–3 short lines need far less
  reasoningEffort: 'low',        // OpenAI reasoning models: low is enough for short suggestions
  cacheSeconds: 6 * 60 * 60,
  retries: 3,
  defaultModels: {
    openai: 'gpt-6.1-terra',     // AI_MODEL script property overrides this
    claude: 'claude-sonnet-5-5',
    gemini: '',                  // set AI_MODEL when using Gemini
  },
  quickAddModels: { openai: 'gpt-6-luna', claude: 'claude-haiku-5-5', gemini: '' },
  fallbackText: '- Suggestions are unavailable right now. Please check the schedule above.',
};

// The suggestions prompt. A function (not a constant) so it always sees Config.gs, whatever the file order.
function systemPrompt_() {
  return [
    `You are ${BOT_NAME}, a concise AI assistant on LINE. About me: ${PROFILE.about}`,
    "Your task is to generate only practical suggestions based on the event list and weather forecast provided.",
    "Do not include summaries, restate the schedule, or mention the date or day.",
    "Do not use section headers such as 'Suggestion', 'Advice', or 'Tips'.",
    "Write 2 or 3 points, one per line, ordered by time of day, each starting with a dash (-).",
    "Each point is one specific, actionable sentence under 15 words, with a time where useful (e.g. 'Leave by 15:45; heavy rain is likely.').",
    "Skip generic advice that would apply to any day, such as staying hydrated or wearing light clothes.",
    "Suggestions may include travel timing, weather-related precautions (e.g. rain, UV), and preparation for events.",
    "Avoid repeating event titles — just give helpful suggestions related to them.",
    "LINE messages support only plain text. Do not use markdown such as asterisks for bold or underscores for italics.",
    "Do not use emoji. Write in a calm, matter-of-fact tone.",
    "",
    "Explanations for calendar names:",
    CALENDAR_GUIDE,
    ...(PERSONAL_RULES.length ? ['', ...PERSONAL_RULES] : []),
    "",
    "Use the hourly rain windows, event end times, locations, gaps and travel times you are given to make timing specific.",
    "If a gap is too short to travel between two places, say so plainly.",
    "",
    "Travel times by car (estimates; add 15-30 minutes at weekday rush hour, 7:00-9:30 and 16:30-19:30):",
    TRAVEL_TIMES,
    "When 'Leave times (computed)' are given, use those exact leave times instead of these estimates.",
    "",
    "Examples of good suggestions (style only, not content):",
    "- Leave home by 7:50; traffic is heavy before 9:00.",
    "- Rain is likely 16:00-18:00, so head out before 16:00.",
    "- Only 30 minutes between meetings across town; eat lunch on the way.",
  ].join('\n');
}


// ======= MAIN ENTRY =======
/**
 * Returns the AI's text. By default it never throws: on failure it alerts the owner and returns a fallback.
 * options: provider, model, system (instead of systemPrompt_()), cache (default true),
 *          image ({ base64, mime }) to send a picture with the prompt,
 *          throwOnError (throw instead of returning the fallback).
 */
function AI_GPT(prompt, options = {}) {
  const props = PropertiesService.getScriptProperties();
  const provider = (options.provider || props.getProperty('AI_PROVIDER') || 'openai').toLowerCase();
  const model = options.model || props.getProperty('AI_MODEL') || AI_CONFIG.defaultModels[provider];
  const notes = props.getProperty('USER_NOTES');
  const system = (options.system || systemPrompt_()) + (notes ? `\n\nCurrent notes from me:\n${notes}` : '');
  const callOpts = {
    jsonSchema: options.jsonSchema || null,
    reasoningEffort: options.reasoningEffort || AI_CONFIG.reasoningEffort,
    maxOutputTokens: options.maxOutputTokens || AI_CONFIG.maxOutputTokens,
  };
  const image = options.image || null; // kept out of callOpts so the cache key stays small
  const file = options.file || null;   // { base64, mime, name }: a PDF the model reads itself
  const useCache = options.cache !== false && !options.image && !options.file;

  // Full SHA-256 of everything that affects the answer → no more key collisions.
  const cache = CacheService.getScriptCache();
  const cacheKey = 'ai:' + sha256_([cacheSalt_(), provider, model, system, prompt, JSON.stringify(callOpts)].join('\u0000'));
  const cached = useCache && cache.get(cacheKey);
  if (cached) return cached;

  try {
    const call = AI_PROVIDERS[provider];
    if (!call) throw new Error(`Unknown AI_PROVIDER "${provider}"`);
    if (!model) throw new Error(`No model configured for "${provider}". Set the AI_MODEL script property.`);

    const text = String(call(prompt, model, system, Object.assign({ image, file }, callOpts)) || '').trim();
    if (!text) throw new Error('AI returned an empty response');

    if (useCache) cache.put(cacheKey, text, AI_CONFIG.cacheSeconds);
    return text;
  } catch (err) {
    console.error(`AI_GPT failed [${provider}/${model}]:`, err.stack || err);
    if (options.throwOnError) throw err;
    if (typeof alertOwner_ === 'function') alertOwner_('AI', err);
    return AI_CONFIG.fallbackText;
  }
}


// ======= PROVIDERS =======
const AI_PROVIDERS = {
  // OpenAI Responses API. Low reasoning effort keeps hidden reasoning tokens (billed as output) small;
  // a JSON schema forces valid JSON for quick add. If the model rejects either setting, retry without it.
  openai(prompt, model, system, opts) {
    const parts = [{ type: 'input_text', text: prompt }];
    if (opts.image) parts.push({ type: 'input_image', image_url: `data:${opts.image.mime};base64,${opts.image.base64}` });
    if (opts.file) parts.push({ type: 'input_file', filename: opts.file.name || 'file.pdf', file_data: `data:${opts.file.mime};base64,${opts.file.base64}` });
    const input = parts.length > 1 ? [{ role: 'user', content: parts }] : prompt;
    const body = { model, instructions: system, input, max_output_tokens: opts.maxOutputTokens };
    if (opts.reasoningEffort) body.reasoning = { effort: opts.reasoningEffort };
    if (opts.jsonSchema) body.text = { format: { type: 'json_schema', name: 'result', strict: true, schema: opts.jsonSchema } };

    const headers = { Authorization: 'Bearer ' + requireProp_('OPENAI_API_KEY') };
    let res;
    try {
      res = postJson_('https://api.openai.com/v1/responses', headers, body);
    } catch (err) {
      if (!/HTTP 400/.test(err.message) || !/reasoning|text\.format|json_schema|unsupported/i.test(err.message)) throw err;
      console.warn('Retrying without reasoning/schema settings:', err.message);
      delete body.reasoning;
      delete body.text;
      res = postJson_('https://api.openai.com/v1/responses', headers, body);
    }
    logUsage_('openai', model, res.usage);
    return (res.output || [])
      .filter(item => item.type === 'message')
      .flatMap(item => item.content || [])
      .filter(part => part.type === 'output_text')
      .map(part => part.text)
      .join('');
  },

  // Anthropic Messages API
  claude(prompt, model, system, opts) {
    const res = postJson_('https://api.anthropic.com/v1/messages',
      {
        'x-api-key': requireProp_('ANTHROPIC_API_KEY'),
        'anthropic-version': '2023-06-01',
      },
      {
        model,
        max_tokens: opts.maxOutputTokens,
        system,
        messages: [{ role: 'user', content: (opts.image || opts.file)
          ? [opts.image
              ? { type: 'image', source: { type: 'base64', media_type: opts.image.mime, data: opts.image.base64 } }
              : { type: 'document', source: { type: 'base64', media_type: opts.file.mime, data: opts.file.base64 } },
             { type: 'text', text: prompt }]
          : prompt }],
      });
    logUsage_('claude', model, res.usage);
    return (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  },

  // Google Gemini API
  gemini(prompt, model, system, opts) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = postJson_(url,
      { 'x-goog-api-key': requireProp_('GEMINI_API_KEY') },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: (opts.image || opts.file)
          ? [{ inline_data: { mime_type: (opts.image || opts.file).mime, data: (opts.image || opts.file).base64 } }, { text: prompt }]
          : [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: opts.maxOutputTokens },
      });
    const parts = res.candidates?.[0]?.content?.parts || [];
    return parts.map(p => p.text || '').join('');
  },
};


// ======= HTTP + HELPERS =======
/** POST JSON with retry + exponential backoff on 429 / 5xx. */
function postJson_(url, headers, body) {
  for (let attempt = 1; ; attempt++) {
    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers,
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    const text = res.getContentText();
    if (code >= 200 && code < 300) return JSON.parse(text);

    const retryable = code === 429 || code >= 500;
    if (!retryable || attempt >= AI_CONFIG.retries) {
      throw new Error(`HTTP ${code} from ${url}: ${text.slice(0, 500)}`);
    }
    Utilities.sleep(1000 * Math.pow(2, attempt - 1)); // 1s, 2s, ...
  }
}

/** Logs tokens and an approximate cost per call (see Executions in Apps Script). */
const PRICES_PER_M = { 'gpt-6-luna': [0.10, 0.50], 'gpt-6.1-terra': [1, 5], 'gpt-6.1-sol': [2, 10] };
function logUsage_(provider, model, usage) {
  if (!usage) return;
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  const cached = usage.input_tokens_details?.cached_tokens || usage.cache_read_input_tokens || 0;
  const reasoning = usage.output_tokens_details?.reasoning_tokens || 0;
  const price = PRICES_PER_M[model];
  const cost = price ? ` ≈ $${((input * price[0] + output * price[1]) / 1e6).toFixed(5)}` : '';
  console.log(`AI usage [${provider}/${model}]: in ${input} (cached ${cached}), out ${output} (reasoning ${reasoning})${cost}`);
}

function requireProp_(name) {
  const value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) throw new Error(`Missing script property: ${name}`);
  return value;
}

function sha256_(text) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes);
}

/** Changing the salt invalidates every cached AI answer and weather forecast at once. */
function cacheSalt_() {
  return PropertiesService.getScriptProperties().getProperty('CACHE_SALT') || '0';
}

/** Run manually to clear all caches (replaces the old hardcoded-key reset functions). */
function resetAllCaches() {
  PropertiesService.getScriptProperties().setProperty('CACHE_SALT', String(Date.now()));
  console.log('All AI and weather caches invalidated.');
}

/** Run manually from the editor to check your provider, model and key. */
function testAI() {
  console.log(AI_GPT('Day type: weekday\n\nSchedule:\n- 9:00 Team meeting — Work\n\nWeather:\nRain Showers\n☔ Chance of rain: 80%'));
}
