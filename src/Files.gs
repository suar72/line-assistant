/**
 * Files.gs — keeps files you forward to the bot in Google Drive and indexes them in a sheet.
 *
 *   Forward a file (PDF, Word, Excel, PowerPoint, video, audio, anything) → saved to
 *   Drive › (BOT_NAME) Files › 2026 › 12, one row in the "(BOT_NAME) Files index" sheet, a card back.
 *   Photos are read as before (receipt → budget, schedule → calendar); a photo of a document
 *   (ID card, certificate, contract page, report…) is saved as a file instead. Tax invoices and
 *   insurance receipts do both. Every card has a link to switch if the guess was wrong, and
 *   "save this" / "เก็บไฟล์" (or "นี่ใบเสร็จ") right before or after a photo decides it.
 *
 *   Ask for a file in your own words ("หาสัญญาเช่าคอนโด", "the implant slides from last month") → the best
 *   matches with Open buttons. "my files" lists the newest ones without using AI.
 *
 * Nothing to set up: the folder and the index sheet are created the first time a file arrives.
 * Run setupTriggers once after adding this file, for the hourly "fill in missing summaries" job.
 */

const FILES = {
  folderName: () => `${BOT_NAME} Files`,   // functions, so Config.gs can load after this file
  sheetName: () => `${BOT_NAME} Files index`,
  tab: 'Files',
  maxBytes: 49 * 1024 * 1024,       // Apps Script can't download or save more than 50 MB at once
  inlineMaxBytes: 10 * 1024 * 1024, // bigger files are saved in the background, so the reply never times out
  inlineMaxFiles: 3,                // forwarding more at once → saved in the background, one summary card
  aiFileMaxBytes: 5 * 1024 * 1024,  // PDFs up to this size are read by the AI directly; bigger ones via Drive's text
  aiImageMaxBytes: 10 * 1024 * 1024,
  textChars: 15000,                 // how much converted text the AI reads (about the first 10 pages)
  maxReadTries: 3,                  // the hourly job gives up on a summary after this many tries
  headers: ['ID', 'Saved at', 'Title', 'Original name', 'Kind', 'Format', 'Size', 'Document date', 'Summary',
    'Keywords', 'Status', 'SHA-256', 'Drive file ID', 'Link', 'LINE message ID', 'Source', 'Read tries'],
};

const DOC_KINDS = ['Contract', 'Receipt', 'Invoice', 'Bank slip', 'Certificate', 'ID document', 'Medical', 'Lab report',
  'Insurance', 'Letter', 'Form', 'Slide', 'Paper', 'Manual', 'Spreadsheet', 'Photo', 'Video', 'Audio', 'Other'];

const FILE_STATUS = { ok: 'OK', reading: 'reading', pending: 'summary pending', locked: 'locked', unreadable: 'not readable', deleted: 'deleted', missing: 'missing' };

// "save this", "keep it", "เก็บไฟล์", "เซฟไว้" → the photo is a file to keep.
const FILE_INTENT_RE = /^(please\s+)?(save|keep|archive|store)(\s+(it|this|that))?(\s+as\s+(a\s+)?file)?[.!]?$|^(เก็บ|เซฟ|บันทึก)(ไฟล์|ไว้)?(นี้|นี่|ด้วย)?(หน่อย|ที|นะ)?$/i;
// "it's a receipt", "นี่ใบเสร็จ", "ลงปฏิทิน" → read the photo for the budget or calendar instead.
const READ_INTENT_RE = /^(read\s+(it|this)|(it'?s\s+a\s+)?(receipt|slip)|add\s+(it\s+)?to\s+(my\s+)?calendar)[.!]?$|^(นี่|อันนี้)?(คือ|เป็น)?(ใบเสร็จ|สลิป)(นะ)?$|^ลง(ปฏิทิน|ตาราง)(ให้หน่อย)?$/i;

const LAST_PHOTO_SECONDS = 10 * 60; // "save this" after a photo works for 10 minutes
const INTENT_SECONDS = 2 * 60;      // "save this" before a photo works for 2 minutes


// ======= ERRORS =======
/** An error with a code the cards understand (too big, expired, Drive full …). */
function fileError_(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function bytesText_(n) {
  if (n == null || isNaN(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** The card for a file that couldn't be saved, by error code. */
function fileErrorCard_(code, name, extra) {
  const msgs = {
    toobig: ['Too big to save', `This file is ${extra || 'over 50 MB'}; I can save up to 50 MB. Upload it to Google Drive yourself.`],
    expired: ['LINE no longer has it', 'Files expire in LINE after a while. Forward it again from the original chat.'],
    external: ['Not a LINE file', 'This one is a link to another app, so LINE can\'t give it to me. Save it there instead.'],
    drivefull: ['Google Drive is full', 'Free up some space in Google Drive, then forward the file again.'],
    processing: ['Still processing', 'LINE is still preparing this video. I\'ll keep trying and tell you when it\'s saved.'],
    failed: ['Couldn\'t save it', 'Something went wrong saving this file. Forward it again in a moment.'],
  };
  const [title, note] = msgs[code] || msgs.failed;
  return reminderCard_({ kind: 'muted', label: name ? String(name).slice(0, 60) : 'File', title, note });
}


// ======= DRIVE FOLDER + INDEX SHEET =======
/** Drive › (BOT_NAME) Files. Recreated if it was deleted or trashed. */
function filesRootFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FILES_FOLDER_ID');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* deleted: make a new one */ }
  }
  const folder = DriveApp.createFolder(FILES.folderName());
  props.setProperty('FILES_FOLDER_ID', folder.getId());
  return folder;
}

/** Drive › (BOT_NAME) Files › 2026 › 12 */
function filesMonthFolder_(date) {
  const child = (parent, name) => {
    const it = parent.getFoldersByName(name);
    return it.hasNext() ? it.next() : parent.createFolder(name);
  };
  const root = filesRootFolder_();
  return child(child(root, Utilities.formatDate(date, TZ, 'yyyy')), Utilities.formatDate(date, TZ, 'MM'));
}

/** The index sheet, with its headers checked. Columns are found by header name, so you can reorder them. */
function filesIndex_() {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  const id = props.getProperty('FILES_SHEET_ID');
  if (id) {
    try { ss = SpreadsheetApp.openById(id); if (DriveApp.getFileById(id).isTrashed()) ss = null; } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(FILES.sheetName());
    ss.setSpreadsheetTimeZone(TZ);
    try { DriveApp.getFileById(ss.getId()).moveTo(filesRootFolder_()); } catch (e) { console.warn('Index stays in My Drive:', e); }
    props.setProperty('FILES_SHEET_ID', ss.getId());
  }
  const sh = ss.getSheetByName(FILES.tab) || ss.getSheets()[0];
  if (sh.getName() !== FILES.tab) sh.setName(FILES.tab);

  const width = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, width).getValues()[0].map(String);
  if (!head.some(Boolean)) {
    sh.getRange(1, 1, 1, FILES.headers.length).setValues([FILES.headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    head.length = 0;
    head.push(...FILES.headers);
  }
  FILES.headers.forEach(h => { // a column you deleted comes back at the end
    if (!head.includes(h)) { head.push(h); sh.getRange(1, head.length).setValue(h).setFontWeight('bold'); }
  });
  const col = {};
  head.forEach((h, i) => { if (h) col[h] = i + 1; });
  return { sh, col };
}

const FILE_FIELDS = {
  id: 'ID', savedAt: 'Saved at', title: 'Title', original: 'Original name', kind: 'Kind', format: 'Format',
  size: 'Size', docDate: 'Document date', summary: 'Summary', keywords: 'Keywords', status: 'Status',
  sha: 'SHA-256', fileId: 'Drive file ID', link: 'Link', messageId: 'LINE message ID', source: 'Source', tries: 'Read tries',
};

function fileRowFromValues_(values, col, rowNumber) {
  const r = { _row: rowNumber };
  Object.entries(FILE_FIELDS).forEach(([k, h]) => { r[k] = col[h] ? values[col[h] - 1] : ''; });
  r.tries = Number(r.tries) || 0;
  if (r.docDate instanceof Date) r.docDate = Utilities.formatDate(r.docDate, TZ, 'yyyy-MM-dd');
  return r;
}

/** Finds one row by a field (id, sha …). Returns the newest match. */
function findFileRow_(index, field, value) {
  const { sh, col } = index;
  const c = col[FILE_FIELDS[field]];
  const n = sh.getLastRow() - 1;
  if (!c || n < 1 || !value) return null;
  const hits = sh.getRange(2, c, n, 1).createTextFinder(String(value)).matchEntireCell(true).findAll();
  if (!hits.length) return null;
  const rowNumber = hits[hits.length - 1].getRow();
  return fileRowFromValues_(sh.getRange(rowNumber, 1, 1, sh.getLastColumn()).getValues()[0], col, rowNumber);
}

function getFileRow_(id) {
  return findFileRow_(filesIndex_(), 'id', id);
}

/** Writes some fields of a row (by ID). */
function updateFileRow_(id, fields) {
  const index = filesIndex_();
  const row = findFileRow_(index, 'id', id);
  if (!row) return null;
  Object.entries(fields).forEach(([k, v]) => {
    const c = index.col[FILE_FIELDS[k]];
    if (c) index.sh.getRange(row._row, c).setValue(Array.isArray(v) ? v.join(', ') : v);
  });
  return Object.assign(row, fields);
}

function appendFileRow_(index, r) {
  const values = new Array(index.sh.getLastColumn()).fill('');
  Object.entries(FILE_FIELDS).forEach(([k, h]) => { if (index.col[h]) values[index.col[h] - 1] = r[k] == null ? '' : r[k]; });
  index.sh.appendRow(values);
}


// ======= SAVING =======
function hexSha256_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
    .map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}

function extOf_(name) {
  const m = String(name || '').match(/\.([A-Za-z0-9]{1,6})$/);
  return m ? m[1].toLowerCase() : '';
}

function formatOf_(name, mime) {
  const ext = extOf_(name);
  if (ext) return ext.toUpperCase();
  const m = String(mime || '').split('/')[1];
  return m ? m.replace(/^vnd\..*\./, '').toUpperCase().slice(0, 8) : 'FILE';
}

/** "scan.pdf" → "scan (2).pdf" when the month folder already has one. */
function uniqueName_(folder, name) {
  if (!folder.getFilesByName(name).hasNext()) return name;
  const ext = extOf_(name);
  const base = ext ? name.slice(0, -(ext.length + 1)) : name;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base} (${i})${ext ? '.' + ext : ''}`;
    if (!folder.getFilesByName(candidate).hasNext()) return candidate;
  }
  return `${base} ${Date.now()}${ext ? '.' + ext : ''}`;
}

function driveFileAlive_(fileId) {
  try { return !DriveApp.getFileById(fileId).isTrashed(); } catch (e) { return false; }
}

/**
 * Saves a blob to Drive and adds its row, unless the same file (same SHA-256) is already saved.
 * Returns { duplicate: true, row } or { row }. The lock makes two identical files sent together
 * end up as one saved file and one "already saved".
 */
function storeFile_(blob, meta) {
  const bytes = blob.getBytes();
  if (bytes.length > FILES.maxBytes) throw fileError_('toobig', bytesText_(bytes.length));
  const sha = hexSha256_(bytes);

  return withLock_(() => {
    const index = filesIndex_();
    const existing = findFileRow_(index, 'sha', sha);
    if (existing && existing.status !== FILE_STATUS.deleted && driveFileAlive_(existing.fileId)) {
      return { duplicate: true, row: existing };
    }
    if (existing && existing.status !== FILE_STATUS.deleted) { // you deleted it in Drive yourself
      index.sh.getRange(existing._row, index.col[FILE_FIELDS.status]).setValue(FILE_STATUS.deleted);
    }

    const now = new Date();
    const folder = filesMonthFolder_(now);
    const name = uniqueName_(folder, meta.name);
    let file;
    try {
      file = folder.createFile(blob.setName(name));
    } catch (err) {
      if (/quota|storage|limit exceeded|full/i.test(err.message)) {
        alertOwner_('Files', err);
        throw fileError_('drivefull', err.message);
      }
      throw err;
    }
    const row = {
      id: 'F' + Utilities.getUuid().replace(/-/g, '').slice(0, 7),
      savedAt: now,
      title: meta.title || name.replace(/\.[^.]+$/, ''),
      original: meta.name,
      kind: meta.kind || '',
      format: formatOf_(meta.name, blob.getContentType()),
      size: bytesText_(bytes.length),
      docDate: '', summary: '', keywords: '',
      status: FILE_STATUS.reading,
      sha, fileId: file.getId(), link: file.getUrl(),
      messageId: meta.messageId || '', source: meta.source || 'LINE', tries: 0,
    };
    appendFileRow_(index, row);
    return { row };
  });
}


// ======= READING (AI) =======
/** What to give the AI for this file: the image, the PDF itself, or text from Drive. null = can't read it. */
function docInputFor_(blob, row) {
  const mime = String(blob.getContentType() || '').toLowerCase();
  const ext = extOf_(row.original);
  const size = blob.getBytes().length;

  if (/^image\/(jpeg|png|webp|gif)$/.test(mime) && size <= FILES.aiImageMaxBytes) {
    return { image: { base64: Utilities.base64Encode(blob.getBytes()), mime } };
  }
  if ((mime === 'application/pdf' || ext === 'pdf') && size <= FILES.aiFileMaxBytes) {
    return { file: { base64: Utilities.base64Encode(blob.getBytes()), mime: 'application/pdf', name: row.original || 'file.pdf' } };
  }
  if (/^text\//.test(mime) || ['txt', 'csv', 'md', 'json', 'tsv', 'xml', 'html'].includes(ext)) {
    return { text: blob.getDataAsString().slice(0, FILES.textChars) };
  }
  const target = docTargetType_(mime, ext);
  if (target) {
    const text = driveText_(row.fileId, target); // throws 'locked' / 'unreadable'
    return { text: text.slice(0, FILES.textChars) };
  }
  return null; // zip, video, audio, unknown
}

/** Which Google type a file converts to, so Drive can give us its text (and OCR scanned PDFs). */
function docTargetType_(mime, ext) {
  if (mime === 'application/pdf' || ext === 'pdf' || /word|opendocument\.text|rtf/.test(mime) || ['doc', 'docx', 'odt', 'rtf', 'pages'].includes(ext)) return 'document';
  if (/sheet|excel|opendocument\.spreadsheet/.test(mime) || ['xls', 'xlsx', 'ods'].includes(ext)) return 'spreadsheet';
  if (/presentation|powerpoint|opendocument\.presentation/.test(mime) || ['ppt', 'pptx', 'odp', 'key'].includes(ext)) return 'presentation';
  return null;
}

/** Copies the file as a Google Doc/Sheet/Slides (Drive reads scanned PDFs too), exports the text, deletes the copy. */
function driveText_(fileId, target) {
  const auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  const copy = UrlFetchApp.fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/copy?ocrLanguage=th&fields=id`, {
    method: 'post', contentType: 'application/json', headers: auth, muteHttpExceptions: true,
    payload: JSON.stringify({ name: `${BOT_NAME} temp text`, mimeType: 'application/vnd.google-apps.' + target }),
  });
  if (copy.getResponseCode() >= 300) {
    const msg = copy.getContentText();
    throw fileError_(/password|encrypt|protected/i.test(msg) ? 'locked' : 'unreadable', `Drive convert ${copy.getResponseCode()}: ${msg.slice(0, 200)}`);
  }
  const tempId = JSON.parse(copy.getContentText()).id;
  try {
    const as = target === 'spreadsheet' ? 'text/csv' : 'text/plain';
    const res = UrlFetchApp.fetch(`https://www.googleapis.com/drive/v3/files/${tempId}/export?mimeType=${encodeURIComponent(as)}`,
      { headers: auth, muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) throw fileError_('unreadable', `Drive export ${res.getResponseCode()}`);
    return res.getContentText();
  } finally {
    try { UrlFetchApp.fetch(`https://www.googleapis.com/drive/v3/files/${tempId}`, { method: 'delete', headers: auth, muteHttpExceptions: true }); } catch (e) { /* left in Drive trash at worst */ }
  }
}

/** Rules shared by file and photo reading, for the "doc" part of the answer. */
function docRulesText_() {
  return [
    'doc.title: short, clear and specific (what it is + whose / which), in the document\'s main language, no file extension.',
    '  Good: "Condo lease contract – Unit 1204", "ใบเสร็จเบี้ยประกันรถ 2026", "Quarterly report – team meeting slides". Bad: "Document", "scan".',
    `doc.kind: one of ${DOC_KINDS.join(', ')}.`,
    'doc.documentDate: the date written on it (issued / signed / visit date) as yyyy-MM-dd, or null. Thai Buddhist years (2569) are Gregorian minus 543.',
    'doc.summary: 1–2 short sentences: what it is and the facts I might search for (amounts, names, numbers, places). Same language as the document.',
    'doc.keywords: 3–8 words I might search with, Thai and English where natural.',
  ].join('\n');
}

function docSchema_() {
  const nullable = type => ({ type: [type, 'null'] });
  return {
    type: 'object', additionalProperties: false,
    required: ['title', 'kind', 'documentDate', 'summary', 'keywords'],
    properties: {
      title: { type: 'string' }, kind: { type: 'string', enum: DOC_KINDS }, documentDate: nullable('string'),
      summary: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } },
    },
  };
}

function eventItemSchema_(names) {
  const nullable = type => ({ type: [type, 'null'] });
  return {
    type: 'object', additionalProperties: false,
    required: ['calendar', 'title', 'date', 'allDay', 'start', 'end', 'location', 'reason'],
    properties: {
      calendar: { type: 'string', enum: names }, title: { type: 'string' }, date: { type: 'string' },
      allDay: { type: 'boolean' }, start: nullable('string'), end: nullable('string'),
      location: nullable('string'), reason: nullable('string'),
    },
  };
}

/** Cleans the AI's doc part. */
function normalizeDoc_(doc, fallbackTitle) {
  const d = doc || {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(d.documentDate || '')) ? d.documentDate : '';
  return {
    title: String(d.title || fallbackTitle || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 120),
    kind: DOC_KINDS.includes(d.kind) ? d.kind : 'Other',
    docDate: date,
    summary: String(d.summary || '').trim().slice(0, 500),
    keywords: (Array.isArray(d.keywords) ? d.keywords : []).map(String).filter(Boolean).slice(0, 8).join(', '),
  };
}

/**
 * One AI call reads a saved file: title, kind, date, summary, keywords, and whether it is also
 * a payment to record (e-receipt, tax invoice) or a schedule with events.
 */
function readDocument_(input, row) {
  const names = writableCalendars_();
  let moneyRules = null, txSchema = null;
  try { moneyRules = moneyRules_(); txSchema = txSchema_(); } catch (e) { /* budget not set up */ }

  const system = [
    'You index a file I saved to my Google Drive so I can find it later. Reply with JSON only.',
    docRulesText_(),
    'readable: false if it is blank, unreadable, or password-protected; then still give your best title from the file name.',
    '',
    '=== Extras (usually empty) ===',
    moneyRules
      ? 'transactions: only if this is a receipt, tax invoice, bill or transfer slip for a payment I made or received. Otherwise [].\n' + moneyRules
      : 'transactions: always [] (budget not set up).',
    'events: only if this is a schedule, timetable or appointment with dates I should be at; up to 20, in the shape below. Otherwise [].',
    quickAddPrompt_(),
  ].join('\n');

  const prompt = [
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd HH:mm')} (Asia/Bangkok)`,
    `File name: ${row.original}  (${row.format}, ${row.size})`,
    input.text != null ? '\nText of the file (may be cut off):\n' + input.text : '',
  ].join('\n');

  const raw = AI_GPT(prompt, {
    system, image: input.image || null, file: input.file || null, cache: false, throwOnError: true, maxOutputTokens: 3000,
    jsonSchema: {
      type: 'object', additionalProperties: false,
      required: ['readable', 'doc', 'transactions', 'events'],
      properties: {
        readable: { type: 'boolean' },
        doc: docSchema_(),
        transactions: { type: 'array', items: txSchema || { type: 'object', additionalProperties: false, properties: {}, required: [] } },
        events: { type: 'array', items: eventItemSchema_(names) },
      },
    },
  });
  const json = parseJson_(raw);
  const events = [];
  (Array.isArray(json.events) ? json.events : []).slice(0, 20).forEach(e => {
    try { events.push(normalizeDraft_(e, names)); } catch (err) { console.warn('Skipped file event:', err.message); }
  });
  return {
    readable: json.readable !== false,
    doc: normalizeDoc_(json.doc, row.original.replace(/\.[^.]+$/, '')),
    transactions: moneyRules ? normalizeTransactions_(json.transactions) : [],
    events,
  };
}

/**
 * Reads a saved file and fills in its row. Never throws for reading problems: the row gets
 * "summary pending" (tried again hourly), "locked" or "not readable" instead.
 * `known` = doc details already read from a photo (no second AI call).
 */
function fillFileRow_(row, blob, known) {
  const baseTitle = row.original.replace(/\.[^.]+$/, '');
  if (known) return applyDoc_(row, known, FILE_STATUS.ok);

  const mime = String(blob.getContentType() || '');
  if (/^video\//.test(mime)) return applyDoc_(row, { title: row.title || baseTitle, kind: 'Video' }, FILE_STATUS.unreadable);
  if (/^audio\//.test(mime)) return applyDoc_(row, { title: row.title || baseTitle, kind: 'Audio' }, FILE_STATUS.unreadable);

  let input;
  try {
    input = docInputFor_(blob, row);
  } catch (err) {
    console.warn('Could not get text:', err.message);
    return applyDoc_(row, { title: baseTitle }, err.code === 'locked' ? FILE_STATUS.locked : FILE_STATUS.unreadable);
  }
  if (!input) return applyDoc_(row, { title: baseTitle }, FILE_STATUS.unreadable);

  try {
    const read = readDocument_(input, row);
    const updated = applyDoc_(row, read.doc, read.readable ? FILE_STATUS.ok : FILE_STATUS.unreadable);
    return Object.assign(updated, { _transactions: read.transactions, _events: read.events });
  } catch (err) {
    const msg = String(err.message || err);
    if (/HTTP 400/.test(msg)) { // the AI refused the file itself
      return applyDoc_(row, { title: baseTitle }, /password|encrypt/i.test(msg) ? FILE_STATUS.locked : FILE_STATUS.unreadable);
    }
    console.warn('AI read failed, will retry:', msg);
    return updateFileRow_(row.id, { status: FILE_STATUS.pending, tries: (row.tries || 0) + 1 }) || row;
  }
}

/** Writes the doc details to the row; photos are renamed to their title in Drive. */
function applyDoc_(row, doc, status) {
  const fields = {
    title: doc.title || row.title, kind: doc.kind || row.kind || 'Other',
    docDate: doc.docDate || '', summary: doc.summary || '', keywords: doc.keywords || '', status,
  };
  if (row.source === 'LINE photo' && doc.title) {
    try {
      const f = DriveApp.getFileById(row.fileId);
      f.setName(`${doc.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 100)}.${extOf_(row.original) || 'jpg'}`);
    } catch (e) { console.warn('Rename failed:', e); }
  }
  return updateFileRow_(row.id, fields) || Object.assign(row, fields);
}


// ======= LINE CONTENT =======
/** Downloads a message's file from LINE. Errors: expired, toobig, failed. */
function lineContent_(messageId) {
  const token = requireProp_('LINE_ACCESS_TOKEN');
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
        headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true,
      });
    } catch (err) {
      if (/too large|exceeds|size/i.test(err.message)) throw fileError_('toobig', 'over 50 MB');
      if (attempt >= 3) throw fileError_('failed', err.message);
      Utilities.sleep(1500 * attempt);
      continue;
    }
    const code = res.getResponseCode();
    if (code === 200) return res.getBlob();
    if (code === 404 || code === 410) throw fileError_('expired', `LINE content ${code}`);
    if (attempt >= 3 || code < 500) throw fileError_('failed', `LINE content HTTP ${code}`);
    Utilities.sleep(1500 * attempt);
  }
}

/** Videos and audio need LINE to finish preparing them: 'processing', 'succeeded' or 'failed'. */
function lineTranscoding_(messageId) {
  const res = UrlFetchApp.fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content/transcoding`, {
    headers: { Authorization: 'Bearer ' + requireProp_('LINE_ACCESS_TOKEN') }, muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) return 'succeeded'; // not a video: nothing to wait for
  return JSON.parse(res.getContentText()).status || 'succeeded';
}


// ======= INCOMING FILES (webhook) =======
/** What we know about a LINE file/video/audio message, small enough to queue. */
function fileItem_(event) {
  const m = event.message;
  const stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HHmm');
  const fallback = { video: `Video ${stamp}.mp4`, audio: `Audio ${stamp}.m4a` }[m.type] || `File ${stamp}`;
  return {
    messageId: m.id, type: m.type, name: m.fileName || fallback, size: m.fileSize || null,
    external: m.contentProvider && m.contentProvider.type === 'external',
    tries: 0, notBefore: 0,
  };
}

let FILE_BATCH_REPLIED_ = false; // one "saving in the background" reply per webhook call

/** A file, video or voice message arrived. */
function handleFile_(event) {
  const item = fileItem_(event);
  if (item.external) return respond_(event, [fileErrorCard_('external', item.name)]);
  if (item.size && item.size > FILES.maxBytes) return respond_(event, [fileErrorCard_('toobig', item.name, bytesText_(item.size))]);

  const background = (event._batchFiles || 1) > FILES.inlineMaxFiles || item.type === 'video' ||
    (item.size && item.size > FILES.inlineMaxBytes);
  if (background) {
    enqueueFile_(item);
    if (!FILE_BATCH_REPLIED_) {
      FILE_BATCH_REPLIED_ = true;
      const n = event._batchFiles || 1;
      respond_(event, [reminderCard_({ kind: 'file', label: 'Saving in the background',
        title: n > 1 ? `Saving ${n} files…` : `Saving ${item.name}…`,
        note: 'I\'ll send one card when it\'s done.' })]);
    }
    return;
  }

  showLoading_(event.source?.userId);
  let result;
  try {
    result = archiveIncoming_(item);
  } catch (err) {
    if (err.code === 'processing') { enqueueFile_(item); return respond_(event, [fileErrorCard_('processing', item.name)]); }
    if (!err.code) alertOwner_('Files', err);
    return respond_(event, [fileErrorCard_(err.code || 'failed', item.name)]);
  }
  respond_(event, fileResultMessages_(result));
}

/** Download → save → read. Returns { duplicate, row, money, eventsRef }. Throws coded errors. */
function archiveIncoming_(item) {
  if ((item.type === 'video' || item.type === 'audio') && lineTranscoding_(item.messageId) === 'processing') {
    throw fileError_('processing');
  }
  const blob = lineContent_(item.messageId);
  if (blob.getBytes().length > FILES.maxBytes) throw fileError_('toobig', bytesText_(blob.getBytes().length));
  const stored = storeFile_(blob, { name: item.name, source: 'LINE ' + item.type, messageId: item.messageId });
  if (stored.duplicate) return stored;
  return withExtras_(fillFileRow_(stored.row, blob));
}

/** A payment found in a file is recorded; events are offered with one tap (a schedule PDF can hold dozens). */
function withExtras_(row) {
  const out = { row };
  if (row._transactions && row._transactions.length) {
    try { out.money = saveTransactions_(row._transactions, 'file'); } catch (err) { alertOwner_('Budget', err); }
  }
  if (row._events && row._events.length) {
    const ref = Utilities.getUuid().slice(0, 8);
    CacheService.getScriptCache().put('fldraft:' + ref, JSON.stringify(row._events), EVENT_REF_SECONDS);
    out.eventsRef = ref;
    out.eventCount = row._events.length;
  }
  delete row._transactions;
  delete row._events;
  return out;
}

/** Cards for one saved file: the file card, plus the expense card if it was also a receipt. */
function fileResultMessages_(result) {
  if (result.duplicate) return [fileDuplicateCard_(result.row)];
  const card = fileCard_(result.row, { label: 'File saved' });
  if (result.eventsRef) {
    addCardLink_(card, `Add ${result.eventCount} event${result.eventCount === 1 ? '' : 's'} from this file ›`, `fl:addev:${result.eventsRef}`);
  }
  const out = [card];
  if (result.money && result.money.saved.length) out.push(moneySavedMessage_(result.money, null, 'Also saved to budget'));
  return out;
}


// ======= BACKGROUND QUEUE =======
function readQueue_(key) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '[]'); } catch (e) { return []; }
}
function writeQueue_(key, list) {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(list));
}

function enqueueFile_(item) {
  withLock_(() => {
    const q = readQueue_('FILE_QUEUE');
    if (!q.some(x => x.messageId === item.messageId)) q.push(item);
    writeQueue_('FILE_QUEUE', q);
  });
  scheduleFileQueue_(15);
}

function scheduleFileQueue_(seconds) {
  const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'processFileQueue');
  if (!exists) ScriptApp.newTrigger('processFileQueue').timeBased().after(seconds * 1000).create();
}

/** Trigger: saves queued files for up to ~4 minutes, then sends one card with the results. */
function processFileQueue() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'processFileQueue').forEach(t => ScriptApp.deleteTrigger(t));
  const started = Date.now();

  while (Date.now() - started < 4 * 60 * 1000) {
    const q = withLock_(() => readQueue_('FILE_QUEUE'));
    const item = q.find(x => (x.notBefore || 0) <= Date.now());
    if (!item) break;

    let done = null, retry = false;
    try {
      const r = archiveIncoming_(item);
      done = r.duplicate
        ? { name: item.name, outcome: 'duplicate', id: r.row.id }
        : { name: item.name, outcome: 'saved', id: r.row.id, money: r.money ? r.money.saved.length : 0, eventsRef: r.eventsRef, eventCount: r.eventCount };
    } catch (err) {
      if ((err.code === 'processing' || err.code === 'failed') && item.tries < 8) retry = true;
      else {
        if (!err.code) alertOwner_('Files', err);
        done = { name: item.name, outcome: err.code || 'failed', size: item.size ? bytesText_(item.size) : '' };
      }
    }
    withLock_(() => {
      const list = readQueue_('FILE_QUEUE');
      const i = list.findIndex(x => x.messageId === item.messageId);
      if (i >= 0) {
        if (retry) Object.assign(list[i], { tries: item.tries + 1, notBefore: Date.now() + 60 * 1000 });
        else list.splice(i, 1);
      }
      writeQueue_('FILE_QUEUE', list);
      if (done) writeQueue_('FILE_QUEUE_DONE', readQueue_('FILE_QUEUE_DONE').concat([done]));
    });
  }

  const left = readQueue_('FILE_QUEUE');
  if (left.length) return scheduleFileQueue_(60); // more to do (or waiting for LINE): come back in a minute

  const done = withLock_(() => { const d = readQueue_('FILE_QUEUE_DONE'); writeQueue_('FILE_QUEUE_DONE', []); return d; });
  if (!done.length) return;
  const owner = PropertiesService.getScriptProperties().getProperty('LINE_OWNER_USER_ID');
  if (owner) pushMessage_(owner, [fileBatchMessage_(done)]); // 1 push message for the whole batch
}

/** One file → its normal card; several → one list card. */
function fileBatchMessage_(done) {
  if (done.length === 1) {
    const d = done[0];
    if (d.outcome === 'saved' || d.outcome === 'duplicate') {
      const row = getFileRow_(d.id);
      if (row) {
        if (d.outcome === 'duplicate') return fileDuplicateCard_(row);
        const card = fileCard_(row, { label: 'File saved' });
        if (d.eventsRef) addCardLink_(card, `Add ${d.eventCount} event${d.eventCount === 1 ? '' : 's'} from this file ›`, `fl:addev:${d.eventsRef}`);
        return card;
      }
    }
    return fileErrorCard_(d.outcome, d.name, d.size);
  }

  const saved = done.filter(d => d.outcome === 'saved').length;
  const dup = done.filter(d => d.outcome === 'duplicate').length;
  const failed = done.length - saved - dup;
  const reason = { duplicate: 'Already saved', toobig: 'Too big (over 50 MB)', expired: 'Expired in LINE, forward again',
    drivefull: 'Google Drive is full', external: 'Not a LINE file', processing: 'LINE never finished preparing it', failed: 'Couldn\'t save' };

  const rows = [];
  done.slice(0, 15).forEach((d, i) => {
    const row = d.id ? getFileRow_(d.id) : null;
    if (i > 0) rows.push({ type: 'separator', margin: 'md', color: THEME.line });
    const line = {
      type: 'box', layout: 'vertical', margin: i > 0 ? 'md' : 'none',
      contents: [
        { type: 'text', text: row ? row.title : d.name, size: 'sm', color: THEME.ink, wrap: true, maxLines: 2 },
        { type: 'text', text: d.outcome === 'saved' ? [row && row.kind, row && row.format].filter(Boolean).join(' · ') || 'Saved' : reason[d.outcome] || reason.failed,
          size: 'xs', color: d.outcome === 'saved' ? THEME.muted : (d.outcome === 'duplicate' ? THEME.faint : THEME.redday), margin: 'xs', wrap: true },
      ],
    };
    if (row && row.link) line.action = { type: 'uri', label: 'Open', uri: row.link };
    rows.push(line);
  });
  if (done.length > 15) rows.push({ type: 'text', text: `+${done.length - 15} more`, size: 'xs', color: THEME.muted, margin: 'md' });

  const summary = [saved && `${saved} saved`, dup && `${dup} already saved`, failed && `${failed} not saved`].filter(Boolean).join(' · ');
  return {
    type: 'flex',
    altText: `Files: ${summary}`,
    contents: {
      type: 'bubble', size: 'mega',
      body: { type: 'box', layout: 'vertical', paddingAll: '20px', contents: [
        ...cardHead_({ kind: 'file', label: 'Files', title: summary }),
        { type: 'box', layout: 'vertical', margin: 'xl', contents: rows },
      ] },
    },
  };
}

/** Hourly trigger (setupTriggers): fills in summaries the AI couldn't do at the time. */
function backfillFileSummaries() {
  const id = PropertiesService.getScriptProperties().getProperty('FILES_SHEET_ID');
  if (!id) return;
  const index = filesIndex_();
  const { sh, col } = index;
  const n = sh.getLastRow() - 1;
  if (n < 1) return;
  const values = sh.getRange(2, 1, n, sh.getLastColumn()).getValues();
  const todo = values.map((v, i) => fileRowFromValues_(v, col, i + 2))
    .filter(r => (r.status === FILE_STATUS.pending || r.status === FILE_STATUS.reading) && r.tries < FILES.maxReadTries)
    .slice(0, 5);
  todo.forEach(r => {
    try {
      const blob = DriveApp.getFileById(r.fileId).getBlob();
      const filled = fillFileRow_(r, blob);
      if (filled.status === FILE_STATUS.pending && filled.tries >= FILES.maxReadTries) {
        updateFileRow_(r.id, { status: FILE_STATUS.unreadable });
      }
    } catch (err) {
      console.warn('Backfill failed for', r.id, err.message);
      updateFileRow_(r.id, { tries: r.tries + 1, status: r.tries + 1 >= FILES.maxReadTries ? FILE_STATUS.unreadable : FILE_STATUS.pending });
    }
  });
}


// ======= CARDS =======
/** A small blue link line inside a card's body (used for "switch" and "add events"). */
function addCardLink_(card, text, data) {
  const body = card.contents.body || card.contents.contents?.[0]?.body;
  if (!body) return card;
  body.contents.push({
    type: 'text', text, size: 'xs', color: THEME.workday, margin: 'xl', wrap: true,
    action: { type: 'postback', label: text.replace(/ ›$/, '').slice(0, 20), data, displayText: text.replace(/ ›$/, '') },
  });
  return card;
}

function fileEditText_(row) {
  return [row.title, row.kind, row.keywords].filter(Boolean).join(' · ');
}

function fileCard_(row, opts) {
  const o = opts || {};
  const field = (label, value, color) => fieldRow_(label, value, color, { margin: 'md' });
  const statusNote = {
    [FILE_STATUS.pending]: ['Summary coming', 'The AI was busy; I\'ll fill this in within the hour.', '#D97706'],
    [FILE_STATUS.reading]: ['Summary coming', 'I\'ll fill this in within the hour.', '#D97706'],
    [FILE_STATUS.locked]: ['Locked', 'Password-protected, saved by its name only.', THEME.redday],
    [FILE_STATUS.unreadable]: ['Not read', 'I can\'t read this kind of file, so it\'s saved by its name.', THEME.muted],
  }[row.status];

  const rows = [field('Kind', row.kind || 'Other'), field('Format', [row.format, row.size].filter(Boolean).join(' · '))];
  if (row.docDate) rows.push(field('Date', Utilities.formatDate(keyToDate_(row.docDate), TZ, 'd MMM yyyy')));
  if (statusNote && row.status !== FILE_STATUS.unreadable) rows.push(field('Status', statusNote[0], statusNote[2]));

  const body = [
    ...cardHead_({ kind: 'file', label: o.label || 'File', title: row.title || row.original, subtitle: row.summary || null }),
    { type: 'box', layout: 'vertical', margin: 'lg', contents: rows },
  ];
  if (statusNote) body.push({ type: 'text', text: statusNote[1], size: 'xxs', color: THEME.faint, wrap: true, margin: 'lg' });
  if (o.note) body.push({ type: 'text', text: o.note, size: 'xxs', color: THEME.faint, wrap: true, margin: 'md' });

  const card = {
    type: 'flex',
    altText: `${o.label || 'File'}: ${row.title || row.original}`.slice(0, 400),
    contents: {
      type: 'bubble', size: 'kilo',
      body: Object.assign({ type: 'box', layout: 'vertical', paddingAll: '20px', contents: body },
        row.link ? { action: { type: 'uri', label: 'Open file', uri: row.link } } : {}),
      footer: { type: 'box', layout: 'horizontal', contents: [
        { type: 'button', style: 'primary', height: 'sm', action: { type: 'uri', label: 'Open', uri: row.link || 'https://drive.google.com' } },
        { type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: 'Edit', data: `fl:edit:${row.id}`, inputOption: 'openKeyboard', fillInText: fileEditText_(row).slice(0, 300) } },
        { type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: 'Delete', data: `fl:del:${row.id}`, displayText: 'Delete' } },
      ] },
    },
  };
  if (row.source === 'LINE photo' && o.switchable !== false) addCardLink_(card, 'Not a document? Read it as a receipt or event ›', `fl:read:${row.id}`);
  return card;
}

function fileDuplicateCard_(row) {
  const saved = row.savedAt instanceof Date ? Utilities.formatDate(row.savedAt, TZ, 'd MMM yyyy') : String(row.savedAt).slice(0, 10);
  const card = reminderCard_({ kind: 'file', label: 'Already saved', title: row.title || row.original,
    note: `You saved this exact file on ${saved}, so I didn't save it again.` });
  card.contents.footer = { type: 'box', layout: 'horizontal', contents: [
    { type: 'button', style: 'primary', height: 'sm', action: { type: 'uri', label: 'Open', uri: row.link } }] };
  return card;
}


// ======= BUTTONS =======
/** fl:edit / fl:del / fl:restore / fl:read / fl:keep / fl:addev */
function handleFilePostback_(event) {
  const [, action, a, b, ...rest] = String(event.postback.data).split(':');
  const reply = msgs => respond_(event, msgs);
  try {
    if (action === 'edit') {
      setPendingEdit_(event, { kind: 'file', id: a });
      return; // the keyboard is open with the details typed in; the next message is the change
    }
    if (action === 'del') {
      const row = getFileRow_(a);
      if (!row || row.status === FILE_STATUS.deleted) return reply([reminderCard_({ kind: 'muted', label: 'Files', title: 'Already deleted.' })]);
      try { DriveApp.getFileById(row.fileId).setTrashed(true); } catch (e) { /* already gone from Drive */ }
      updateFileRow_(a, { status: FILE_STATUS.deleted });
      return reply([reminderCard_({ kind: 'remove', label: 'File deleted', title: row.title,
        note: 'In Google Drive\'s trash for 30 days.', buttons: [{ label: 'Restore', data: `fl:restore:${a}` }] })]);
    }
    if (action === 'restore') {
      const row = getFileRow_(a);
      if (!row) return reply([reminderCard_({ kind: 'muted', label: 'Files', title: 'That file is no longer in the index.' })]);
      try { DriveApp.getFileById(row.fileId).setTrashed(false); } catch (e) {
        return reply([reminderCard_({ kind: 'muted', label: 'Files', title: 'It\'s gone from Drive\'s trash, so I can\'t bring it back.' })]);
      }
      const restored = updateFileRow_(a, { status: row.summary ? FILE_STATUS.ok : FILE_STATUS.pending });
      return reply([fileCard_(restored, { label: 'File restored' })]);
    }
    if (action === 'addev') {
      const cache = CacheService.getScriptCache();
      const raw = cache.get('fldraft:' + a);
      if (!raw) return reply([reminderCard_({ kind: 'muted', label: 'Calendar', title: 'Already added, or this link is too old.' })]);
      cache.remove('fldraft:' + a);
      showLoading_(event.source?.userId);
      const card = photoAddedMessage_(addPhotoEvents_(JSON.parse(raw)), null);
      return reply([JSON.parse(JSON.stringify(card).replace(/([Ff])rom your photo/g, '$1rom your file'))]);
    }
    if (action === 'read') return switchPhotoToRead_(event, a);
    if (action === 'keep') return switchPhotoToFile_(event, { msgId: a, kind: b, payload: rest.join(':') });
  } catch (err) {
    alertOwner_('Files', err);
    return reply([textMessage_('Sorry, that didn\'t work. Tap it again in a moment.', true)]);
  }
}

/** You tapped Edit and sent "Title · Kind · keywords". */
function editFileByText_(event, text, id) {
  const row = getFileRow_(id);
  if (!row) { respond_(event, [textMessage_('That file is no longer in the index.', true)]); return true; }
  const parts = text.split(/\s*·\s*/).map(s => s.trim());
  const title = parts[0] || row.title;
  const kindTyped = parts[1] || row.kind;
  const kind = DOC_KINDS.find(k => k.toLowerCase() === kindTyped.toLowerCase()) || kindTyped;
  const keywords = parts.length > 2 ? parts.slice(2).join(', ') : row.keywords;
  const updated = updateFileRow_(id, { title, kind, keywords });
  try { // keep Drive's name in step, so the file is easy to spot there too
    const ext = extOf_(row.original);
    DriveApp.getFileById(row.fileId).setName(`${title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 100)}${ext ? '.' + ext : ''}`);
  } catch (e) { console.warn('Rename failed:', e); }
  respond_(event, [fileCard_(updated, { label: 'File updated', switchable: false })]);
  return true;
}


// ======= PHOTOS: FILE OR RECEIPT / EVENT =======
function rememberLastPhoto_(userId, info) {
  if (userId) CacheService.getScriptCache().put('lastphoto:' + userId, JSON.stringify(info), LAST_PHOTO_SECONDS);
}

/** "save this" / "นี่ใบเสร็จ" sent as a message. Returns true when handled. */
function handleFileIntentText_(event, text) {
  const t = String(text).trim();
  const intent = FILE_INTENT_RE.test(t) ? 'file' : READ_INTENT_RE.test(t) ? 'read' : null;
  if (!intent) return false;
  const userId = event.source?.userId;
  const cache = CacheService.getScriptCache();
  const last = userId && cache.get('lastphoto:' + userId);

  if (last) { // after the photo: switch what was done with it
    const info = JSON.parse(last);
    if (intent === 'file' && info.kind !== 'document' && info.kind !== 'both') {
      cache.remove('lastphoto:' + userId);
      switchPhotoToFile_(event, info);
      return true;
    }
    if (intent === 'read' && info.kind === 'document') {
      cache.remove('lastphoto:' + userId);
      switchPhotoToRead_(event, info.rowId);
      return true;
    }
  }
  // before the photo: remember it for the next one
  cache.put('photointent:' + userId, intent, INTENT_SECONDS);
  respond_(event, [reminderCard_({ kind: intent === 'file' ? 'file' : 'photo', label: 'Got it',
    title: intent === 'file' ? 'Send it and I\'ll save it as a file.' : 'Send the photo and I\'ll read it as a receipt or event.' })]);
  return true;
}

function takePhotoIntent_(userId) {
  if (!userId) return null;
  const cache = CacheService.getScriptCache();
  const v = cache.get('photointent:' + userId);
  if (v) cache.remove('photointent:' + userId);
  return v;
}

/** Saves a LINE photo as a file. `doc` = details already read (no AI call); otherwise one AI call reads it. */
function savePhotoAsFile_(msgId, blob, doc) {
  const stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HHmm');
  const stored = storeFile_(blob, { name: `Photo ${stamp}.jpg`, source: 'LINE photo', messageId: msgId, kind: 'Photo' });
  if (stored.duplicate) return stored;
  return withExtras_(fillFileRow_(stored.row, blob, doc || null));
}

/**
 * After readPhoto_: budget, calendar, file, or both. Every card gets a link to switch if the guess was wrong.
 * Called by handlePhoto_ (Actions.gs).
 */
function routePhotoResult_(event, found, msgId, blob) {
  const userId = event.source?.userId;
  const keepLink = (card, kind, payload) => addCardLink_(card, 'Keep it as a file instead ›', `fl:keep:${msgId}:${kind}:${payload}`);

  if ((found.kind === 'money' || found.kind === 'both') && found.transactions.length) {
    const result = saveTransactions_(found.transactions, 'photo');
    const card = moneySavedMessage_(result, found.note);
    const ids = result.saved.map(t => t.id).join('.');
    saveMemory_(userId, loadMemory_(userId), '(sent a photo)', moneyMemo_(result));
    if (found.kind === 'both') { // a tax invoice: also keep the paper
      const filed = savePhotoAsFile_(msgId, blob, found.doc);
      rememberLastPhoto_(userId, { msgId, kind: 'both', tx: ids, rowId: filed.row.id });
      return respond_(event, [card, ...fileResultMessages_(filed)]);
    }
    if (ids) keepLink(card, 'm', ids);
    rememberLastPhoto_(userId, { msgId, kind: 'money', payload: ids });
    return respond_(event, [card]);
  }

  if (found.kind === 'events' && found.events.length) {
    const result = addPhotoEvents_(found.events);
    const card = photoAddedMessage_(result, found.note);
    const undo = (card.contents.footer?.contents || []).map(c => c.action && c.action.data).find(d => /^ev:undoall:/.test(d || ''));
    const ref = undo ? undo.split(':')[2] : '';
    if (ref) keepLink(card, 'e', ref);
    rememberLastPhoto_(userId, { msgId, kind: 'events', payload: ref });
    saveMemory_(userId, loadMemory_(userId), '(sent a photo)',
      `Added ${result.added.length} events: ` + result.added.map(e => `${e.date} ${e.title}`).join('; '));
    return respond_(event, [card]);
  }

  if (found.kind === 'document' || found.kind === 'both') {
    const filed = savePhotoAsFile_(msgId, blob, found.doc);
    rememberLastPhoto_(userId, { msgId, kind: 'document', rowId: filed.row.id });
    return respond_(event, fileResultMessages_(filed));
  }

  // Nothing to do with it: say so, with a link to keep it anyway.
  const card = reminderCard_({ kind: 'muted', label: 'From your photo',
    title: found.note || 'Nothing to record in this photo.' });
  keepLink(card, 'n', '-');
  rememberLastPhoto_(userId, { msgId, kind: 'none', payload: '-' });
  return respond_(event, [card]);
}

/** "Keep it as a file instead": undoes the expense / events, then saves the photo as a file. */
function switchPhotoToFile_(event, info) {
  showLoading_(event.source?.userId);
  let undone = '';
  if (info.kind === 'm' || info.kind === 'money') {
    const n = deleteTransactions_(String(info.payload || '').split('.').filter(Boolean));
    if (n) undone = `Removed the ${n === 1 ? 'expense' : n + ' budget items'} I'd saved from it.`;
  } else if (info.kind === 'e' || info.kind === 'events') {
    const cache = CacheService.getScriptCache();
    const list = cache.get('evlist:' + info.payload);
    if (list) {
      cache.remove('evlist:' + info.payload);
      let n = 0;
      JSON.parse(list).forEach(x => { try { Calendar.Events.remove(x.calendarId, x.eventId); n++; } catch (e) { /* already gone */ } });
      if (n) undone = `Removed the ${n === 1 ? 'event' : n + ' events'} I'd added from it.`;
    }
  }

  let blob;
  try {
    blob = lineContent_(info.msgId);
  } catch (err) {
    return respond_(event, [fileErrorCard_(err.code || 'failed', 'Your photo')]);
  }
  try {
    const filed = savePhotoAsFile_(info.msgId, blob, null);
    if (filed.duplicate) return respond_(event, [fileDuplicateCard_(filed.row)]);
    rememberLastPhoto_(event.source?.userId, { msgId: info.msgId, kind: 'document', rowId: filed.row.id });
    const card = fileCard_(filed.row, { label: 'Saved as a file', note: undone || null });
    return respond_(event, [card]);
  } catch (err) {
    if (!err.code) alertOwner_('Files', err);
    return respond_(event, [fileErrorCard_(err.code || 'failed', 'Your photo')]);
  }
}

/** "Not a document? Read it as a receipt or event": removes the file, reads the photo for budget / calendar. */
function switchPhotoToRead_(event, rowId) {
  const row = getFileRow_(rowId);
  if (!row || row.status === FILE_STATUS.deleted) {
    return respond_(event, [reminderCard_({ kind: 'muted', label: 'Files', title: 'That file was already removed.' })]);
  }
  showLoading_(event.source?.userId);
  let blob;
  try { blob = DriveApp.getFileById(row.fileId).getBlob(); } catch (e) {
    return respond_(event, [reminderCard_({ kind: 'muted', label: 'Files', title: 'The photo is no longer in Drive.' })]);
  }
  let found;
  try {
    found = readPhoto_({ base64: Utilities.base64Encode(blob.getBytes()), mime: blob.getContentType() || 'image/jpeg' }, { force: 'read' });
  } catch (err) {
    alertOwner_('Photo', err);
    return respond_(event, [textMessage_('Sorry, I couldn\'t read that photo. Try again in a moment.', true)]);
  }
  if (found.kind !== 'money' && found.kind !== 'events') {
    return respond_(event, [reminderCard_({ kind: 'muted', label: 'From your photo',
      title: found.note || 'I couldn\'t find a payment or appointment in it, so I kept the file.' })]);
  }
  try { DriveApp.getFileById(row.fileId).setTrashed(true); } catch (e) { /* fine */ }
  updateFileRow_(rowId, { status: FILE_STATUS.deleted });
  return routePhotoResult_(event, Object.assign(found, { kind: found.kind }), row.messageId || 'drive', blob);
}


// ======= SEARCH =======
// "my files", "files", "ไฟล์", "ไฟล์ล่าสุด" → newest files, no AI.
const RECENT_FILES_RE = /^((my|recent)\s+)?files[?.!]?$|^ไฟล์(ของฉัน|ล่าสุด|ทั้งหมด)?$/i;

const SEARCH = {
  aiRows: 150,  // the AI sees at most this many index lines (best keyword matches + newest)
  results: 5,
  recent: 8,
};

/** Every row you can still open (not deleted / missing), newest first. */
function liveFileRows_() {
  if (!PropertiesService.getScriptProperties().getProperty('FILES_SHEET_ID')) return [];
  const { sh, col } = filesIndex_();
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, sh.getLastColumn()).getValues()
    .map((v, i) => fileRowFromValues_(v, col, i + 2))
    .filter(r => r.id && r.fileId && r.status !== FILE_STATUS.deleted && r.status !== FILE_STATUS.missing)
    .reverse();
}

function savedDateKey_(r) {
  return r.savedAt instanceof Date ? Utilities.formatDate(r.savedAt, TZ, 'yyyy-MM-dd') : String(r.savedAt || '').slice(0, 10);
}

/** Rough match score without AI: shared 2-letter pieces, so it works for Thai (no spaces) and English. */
function keywordScore_(query, r) {
  const norm = t => String(t || '').toLowerCase().replace(/\s+/g, ' ');
  const hay = norm([r.title, r.keywords, r.kind, r.original, r.summary].join(' '));
  const words = norm(query).split(/[\s,.;:!?()"']+/).filter(w => w.length > 1);
  let score = hay.includes(norm(query).trim()) ? 20 : 0; // the whole phrase, e.g. a title you remember exactly
  words.forEach(w => {
    if (hay.includes(w)) score += 3 + Math.min(w.length, 8);
    else for (let i = 0; i < w.length - 1; i++) if (hay.includes(w.slice(i, i + 2))) score += 0.5;
  });
  return score;
}

/** Checks the picked files still exist in Drive; ones you deleted there are marked "missing" and dropped. */
function stillInDrive_(rows) {
  return rows.filter(r => {
    if (driveFileAlive_(r.fileId)) return true;
    try { updateFileRow_(r.id, { status: FILE_STATUS.missing }); } catch (e) { /* fine */ }
    return false;
  });
}

/** Drive's own full-text search (words inside every file, the whole Drive). For when the index has no match. */
function driveFullTextSearch_(words, limit) {
  const q = String(words || '').replace(/['\\]/g, ' ').trim();
  if (!q) return [];
  const indexId = PropertiesService.getScriptProperties().getProperty('FILES_SHEET_ID');
  const out = [];
  try {
    const it = DriveApp.searchFiles(`fullText contains '${q}' and trashed = false and mimeType != 'application/vnd.google-apps.folder'`);
    while (it.hasNext() && out.length < limit) {
      const f = it.next();
      if (f.getId() === indexId) continue;
      out.push({ fileId: f.getId(), title: f.getName(), link: f.getUrl(), kind: '', format: formatOf_(f.getName(), f.getMimeType()),
        docDate: '', savedAt: f.getLastUpdated(), _drive: true });
    }
  } catch (err) {
    console.warn('Drive search failed:', err.message);
  }
  return out;
}

/** The AI picks the files that match from short index lines. */
function pickFiles_(query, rows, history) {
  const lines = rows.map((r, i) => [
    `[${i}] ${r.title}`, r.kind, r.docDate ? 'dated ' + r.docDate : '', 'saved ' + savedDateKey_(r),
    r.format, r.keywords ? 'keywords: ' + r.keywords : '', r.summary ? '— ' + String(r.summary).slice(0, 120) : '',
  ].filter(Boolean).join(' | ')).join('\n');

  const raw = AI_GPT([
    `Now: ${Utilities.formatDate(new Date(), TZ, 'EEEE yyyy-MM-dd')} (Asia/Bangkok)`,
    '', 'Recent conversation:', historyText_(history),
    '', 'My saved files (newest first):', lines || '(none)',
    '', `I asked: ${query}`,
  ].join('\n'), {
    system: [
      'You find files I saved. Reply with JSON only.',
      `matches: the index numbers of the files I mean, best first, at most ${SEARCH.results}. Use meaning, not just the same words`,
      '  (สัญญาเช่า = lease contract; "slides" = Slide; "last month" = dated or saved last month). Empty if none fit.',
      'If I asked for one specific file and one clearly fits, return just that one.',
      'driveWords: 1–3 words to search inside my files with Google Drive if nothing fits, in the language the file is likely written in; null if matches is not empty.',
      'note: one short sentence for me only if useful (e.g. "Found 2 leases; the newest first."), else null. Same language as my message.',
    ].join('\n'),
    model: cheapModel_(), cache: false, throwOnError: true, maxOutputTokens: 400,
    jsonSchema: {
      type: 'object', additionalProperties: false, required: ['matches', 'driveWords', 'note'],
      properties: {
        matches: { type: 'array', items: { type: 'integer' } },
        driveWords: { type: ['string', 'null'] },
        note: { type: ['string', 'null'] },
      },
    },
  });
  const json = parseJson_(raw);
  const seen = new Set();
  const picked = (Array.isArray(json.matches) ? json.matches : [])
    .filter(i => Number.isInteger(i) && rows[i] && !seen.has(i) && seen.add(i))
    .slice(0, SEARCH.results).map(i => rows[i]);
  return { picked, driveWords: json.driveWords || null, note: json.note ? String(json.note).slice(0, 200) : null };
}

/** "หาสัญญาเช่า", "the implant slides from last month" … (router intent "file"). */
function handleFileSearch_(event, text, history) {
  const userId = event.source?.userId;
  let rows;
  try {
    rows = liveFileRows_();
  } catch (err) {
    alertOwner_('Files', err);
    return respond_(event, [textMessage_('I couldn\'t open your files index right now. Try again in a moment.', true)]);
  }
  if (!rows.length) {
    return respond_(event, [reminderCard_({ kind: 'file', label: 'Files', title: 'No files saved yet',
      note: 'Forward a file or a photo of a document to me and I\'ll keep it in Google Drive.' })]);
  }

  // Too many for one AI call: keep the best keyword matches plus the newest ones.
  let pool = rows;
  if (rows.length > SEARCH.aiRows) {
    const scored = rows.map((r, i) => ({ r, s: keywordScore_(text, r), i })).sort((a, b) => b.s - a.s || a.i - b.i);
    const keep = new Set(scored.slice(0, SEARCH.aiRows - 30).map(x => x.r));
    rows.slice(0, 30).forEach(r => keep.add(r));
    pool = rows.filter(r => keep.has(r));
  }

  let result;
  try {
    result = pickFiles_(text, pool, history);
  } catch (err) { // AI down: fall back to plain keyword matching
    console.warn('File pick failed, using keywords:', err.message);
    const scored = rows.map(r => ({ r, s: keywordScore_(text, r) })).filter(x => x.s >= 3).sort((a, b) => b.s - a.s);
    const clear = scored.length > 1 && scored[0].s >= 2 * scored[1].s; // one stands out: show just that one
    result = { picked: scored.slice(0, clear ? 1 : SEARCH.results).map(x => x.r), driveWords: text, note: null };
  }

  let found = stillInDrive_(result.picked);
  let fromDrive = false;
  if (!found.length && result.driveWords) {
    const indexed = new Map(rows.map(r => [r.fileId, r]));
    found = driveFullTextSearch_(result.driveWords, SEARCH.results).map(f => indexed.get(f.fileId) || f);
    fromDrive = found.length > 0;
  }

  if (!found.length) {
    saveMemory_(userId, history, text, 'No saved file matched.');
    return respond_(event, [reminderCard_({ kind: 'file', label: 'Files', title: 'No file found',
      note: 'Try other words: what is in it, who it is from, or roughly when you got it. "my files" shows the newest.' })]);
  }
  saveMemory_(userId, history, text, 'Found files: ' + found.map(f => f.title).join('; '));
  const note = fromDrive ? 'Not in your saved files; found by searching inside your Google Drive.' : result.note;
  if (found.length === 1 && !found[0]._drive) return respond_(event, [fileCard_(found[0], { label: 'Found', note, switchable: false })]);
  return respond_(event, [fileListMessage_(found, { label: 'Found', title: found.length === 1 ? found[0].title : `${found.length} files`, note })]);
}

/** "my files": the newest saved files. */
function recentFilesMessage_() {
  let rows = [];
  try { rows = liveFileRows_().slice(0, SEARCH.recent); } catch (err) { alertOwner_('Files', err); }
  if (!rows.length) {
    return reminderCard_({ kind: 'file', label: 'Files', title: 'No files saved yet',
      note: 'Forward a file or a photo of a document to me and I\'ll keep it in Google Drive.' });
  }
  const folder = PropertiesService.getScriptProperties().getProperty('FILES_FOLDER_ID');
  return fileListMessage_(rows, { label: 'Your files', title: 'Newest saved',
    footerLink: folder ? `https://drive.google.com/drive/folders/${folder}` : null });
}

/** A list of files; tap a row to open it in Drive. */
function fileListMessage_(files, o) {
  const rows = [];
  files.forEach((f, i) => {
    if (i > 0) rows.push({ type: 'separator', margin: 'md', color: THEME.line });
    const when = f.docDate ? Utilities.formatDate(keyToDate_(f.docDate), TZ, 'd MMM yyyy')
      : f.savedAt instanceof Date ? 'saved ' + Utilities.formatDate(f.savedAt, TZ, 'd MMM yyyy') : '';
    const sub = [f.kind, when, f.format].filter(Boolean).join(' · ') || (f._drive ? 'In Google Drive' : '');
    const line = {
      type: 'box', layout: 'vertical', margin: i > 0 ? 'md' : 'none',
      contents: [
        { type: 'text', text: f.title || f.original || 'Untitled', size: 'sm', color: THEME.workday, wrap: true, maxLines: 2 },
        { type: 'text', text: sub || ' ', size: 'xs', color: THEME.muted, margin: 'xs', wrap: true },
      ],
    };
    if (f.summary) line.contents.push({ type: 'text', text: String(f.summary), size: 'xs', color: THEME.faint, margin: 'xs', wrap: true, maxLines: 2 });
    if (f.link) line.action = { type: 'uri', label: 'Open', uri: f.link };
    rows.push(line);
  });

  const body = [
    ...cardHead_({ kind: 'file', label: o.label || 'Files', title: o.title || `${files.length} files` }),
  ];
  if (o.note) body.push({ type: 'text', text: o.note, size: 'xs', color: THEME.muted, wrap: true, margin: 'sm' });
  body.push({ type: 'box', layout: 'vertical', margin: 'xl', contents: rows });

  const bubble = { type: 'bubble', size: 'mega', body: { type: 'box', layout: 'vertical', paddingAll: '20px', contents: body } };
  if (o.footerLink) {
    bubble.footer = { type: 'box', layout: 'horizontal', contents: [
      { type: 'button', style: 'secondary', height: 'sm', action: { type: 'uri', label: 'All files in Drive', uri: o.footerLink } }] };
  }
  return { type: 'flex', altText: `${o.label || 'Files'}: ${files.map(f => f.title).join(', ')}`.slice(0, 400), contents: bubble };
}
