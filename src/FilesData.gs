/**
 * FilesData.gs — the server side of the files page (FilesPage.html). ADD-ON: needs Settings.gs, changes no other file.
 *
 * Open: send "files page" (or "หน้าไฟล์") to the bot in LINE, or run filesLink() in the editor.
 * Uses the same private key as the settings page. Remove: delete FilesData.gs and FilesPage.html.
 *
 * Reads and edits the same Drive folder and "Files index" sheet the bot uses, through Files.gs's own functions.
 * Every name here starts with "fp" or "filesPage", so nothing clashes with Files.gs.
 */

/** Run this in the editor: it logs your private link to the files page. */
function filesLink() {
  const base = stgWebAppUrl_();
  if (!base) { console.log('No web app address found. Run settingsLink() first.'); return ''; }
  const url = `${base}?page=files&key=${encodeURIComponent(stgKey_())}`;
  console.log(`Your files page (keep it private):\n${url}`);
  return url;
}

/** Every file in the index, newest first, deleted ones included (they can be restored for 30 days). */
function filesPageLoad(key) {
  stgGuard_(key);
  const base = stgWebAppUrl_();
  const k = encodeURIComponent(key);
  const props = PropertiesService.getScriptProperties();
  const out = {
    today: todayKey_(), kinds: DOC_KINDS, files: [], indexUrl: '', folderUrl: '',
    links: { settings: `${base}?page=settings&key=${k}`, budget: typeof budgetPageLoad === 'function' ? `${base}?page=budget&key=${k}` : '' },
  };
  if (!props.getProperty('FILES_SHEET_ID')) return out; // nothing saved yet
  const { sh, col } = filesIndex_();
  out.indexUrl = sh.getParent().getUrl();
  try { out.folderUrl = filesRootFolder_().getUrl(); } catch (e) { out.folderUrl = ''; }
  const n = sh.getLastRow() - 1;
  if (n < 1) return out;
  out.files = sh.getRange(2, 1, n, sh.getLastColumn()).getValues()
    .map((v, i) => fileRowFromValues_(v, col, i + 2))
    .filter(r => r.id && r.fileId && r.status !== FILE_STATUS.missing)
    .reverse()
    .map(fpOut_);
  return out;
}

/** Changes title, kind, document date, keywords or summary. Keeps Drive's file name in step with the title. */
function filesPageSave(key, id, f) {
  stgGuard_(key);
  const row = getFileRow_(String(id));
  if (!row) throw new Error('That file is no longer in the index.');
  const fields = {};
  if (f.title != null) {
    const title = String(f.title).trim().slice(0, 150);
    if (!title) throw new Error('Give the file a title.');
    fields.title = title;
  }
  if (f.kind != null) fields.kind = String(f.kind).trim() || 'Other';
  if (f.docDate != null) {
    const d = String(f.docDate).trim();
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('Pick a date, or leave it empty.');
    fields.docDate = d;
  }
  if (f.keywords != null) fields.keywords = String(f.keywords).split(',').map(s => s.trim()).filter(Boolean).join(', ');
  if (f.summary != null) fields.summary = String(f.summary).trim().slice(0, 2000);
  const updated = updateFileRow_(String(id), fields);
  if (fields.title && fields.title !== row.title) {
    try {
      const ext = extOf_(row.original);
      DriveApp.getFileById(row.fileId).setName(`${fields.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 100)}${ext ? '.' + ext : ''}`);
    } catch (e) { console.warn('Rename in Drive failed:', e); }
  }
  return fpOut_(updated);
}

/** Moves the file to Drive's trash (kept 30 days) and marks it deleted in the index. */
function filesPageDelete(key, id) {
  stgGuard_(key);
  const row = getFileRow_(String(id));
  if (!row) throw new Error('That file is no longer in the index.');
  try { DriveApp.getFileById(row.fileId).setTrashed(true); } catch (e) { /* already gone from Drive */ }
  return fpOut_(updateFileRow_(String(id), { status: FILE_STATUS.deleted }));
}

function filesPageRestore(key, id) {
  stgGuard_(key);
  const row = getFileRow_(String(id));
  if (!row) throw new Error('That file is no longer in the index.');
  try { DriveApp.getFileById(row.fileId).setTrashed(false); }
  catch (e) { throw new Error('It\'s gone from Drive\'s trash, so it can\'t come back.'); }
  return fpOut_(updateFileRow_(String(id), { status: row.summary ? FILE_STATUS.ok : FILE_STATUS.pending }));
}

/** "the implant slides from last month": the same AI search the bot uses. Returns file IDs, best first. */
function filesPageAsk(key, query) {
  stgGuard_(key);
  const q = String(query || '').trim();
  if (!q) return { ids: [], note: null };
  const rows = liveFileRows_();
  if (!rows.length) return { ids: [], note: 'No files saved yet.' };
  const res = pickFiles_(q, rows, []);
  return { ids: res.picked.map(r => String(r.id)), note: res.note };
}

function fpOut_(r) {
  const saved = r.savedAt instanceof Date ? Utilities.formatDate(r.savedAt, TZ, 'yyyy-MM-dd HH:mm') : String(r.savedAt || '');
  return {
    id: String(r.id), title: String(r.title || r.original || 'Untitled'), original: String(r.original || ''),
    kind: String(r.kind || 'Other'), format: String(r.format || ''), size: String(r.size || ''),
    docDate: String(r.docDate || ''), saved, summary: String(r.summary || ''), keywords: String(r.keywords || ''),
    status: String(r.status || ''), fileId: String(r.fileId || ''),
    link: String(r.link || (r.fileId ? `https://drive.google.com/file/d/${r.fileId}/view` : '')),
  };
}
