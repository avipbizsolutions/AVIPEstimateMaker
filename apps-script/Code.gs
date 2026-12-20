/**
 * Bihar Solar Circle app – office web app on the price sheet.
 *
 *  • Surya Saathi (B2B customer) accounts: register, login with mobile + 4-digit PIN
 *    (default 1234, must be changed at first login), profile, PIN reset, delete.
 *    Every registration and login is recorded in the "Surya Saathi" tab.
 *  • AVIP Team login (Managers / Founders) through the common AVIP login
 *    (AVIP Team Directory → AVIP Auth). Needs AuthClient.gs as a second file.
 *  • Cost-estimate log ("Quotations Log"), with who made it.
 *
 * Setup (one time / after every change of this file):
 * 1. Price sheet > Extensions > Apps Script: paste this file as Code.gs and
 *    apps-script/AuthClient.gs as a second file "AuthClient.gs". Save.
 * 2. Project Settings → Script properties: AUTH_URL and AUTH_KEY — the same values
 *    as in the AVIP Solar Sales script.
 * 3. Run "setup" once from the editor and allow access.
 * 4. Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy.
 *    (First time: Deploy > New deployment > Web app, Execute as Me, access Anyone,
 *    and put the /exec URL in App Settings → saathi_log_url.)
 *
 * AVIP Solar ERP (erp.avipsolar.in): with the Script property ERP_CIRCLE_KEY set, stock and photos are
 * kept there; a founder then moves the whole office there (erp.avipsolar.in → Solar Circle). After the move
 * this address passes every request to the ERP and this sheet is kept as a copy of the ERP's data.
 *
 * Product photos ("Product Photos" tab): one row per product in App Prices, kept in step
 * automatically (every 5 minutes, and from the "Bihar Solar Circle" menu). Paste a photo link
 * in "Photo URL", or managers / founders set it from the app (saved in AVIP's Drive).
 *
 * In the "Surya Saathi" tab AVIP can:
 *  • set Status to "Blocked" to stop a Saathi logging in (back to "Active" to allow);
 *  • tick "Reset PIN" — the PIN becomes 1234 and the Saathi sets a new one at next login.
 */
const SHEET_ID = '1TEhXDY6fUY93h63IZzhWFwxA0pXwFkNflybA9hO9DVc';
const SHARED_KEY = 'avip-estimate-9Fk2'; // must match Vendor.kt / Api.kt
// Team logins: the "Solar Circle Role" column of the AVIP Team Directory (app "circle" in AVIP Auth).
// Until AVIP Auth is updated, it falls back to the AVIP Solar Sales access (Managers) + Expense Admin (Founders).
const DEFAULT_PIN = '1234';

// "Surya Saathi" tab: the first 8 columns are the original ones; the rest are added by setup().
const SAATHI_COLS = ['Registered On', 'Surya Saathi Company', 'Contact Person', 'Mobile', 'GST No', 'City',
  'Device ID', 'App Version', 'Address', 'Device', 'Android', 'Last Login', 'Logins', 'Status',
  'Reset PIN', 'Added By', 'PIN (scrambled)', 'Must Change PIN'];
const QUOTE_COLS = ['Created On', 'Quotation No', 'Surya Saathi Company', 'Contact Person', 'Mobile', 'GSTIN',
  'Items', 'Sub Total', 'GST', 'Grand Total', 'Made By', 'Special Rates', 'Device ID', 'Estimate Data (app)'];

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const d = JSON.parse(e.postData.contents);
    // the AVIP Solar ERP taking over (or keeping this sheet as its copy): only with the ERP's key
    if (String(d.kind || '').indexOf('erpCircle') === 0) return reply(Object.assign({ ok: true }, erpOffice_(d)));
    if (d.key !== SHARED_KEY) return reply({ ok: false, error: 'unauthorised' });
    // after the move every request is answered by the ERP; phones that still use this address get the same answer
    if (erpOfficeMoved_()) return erpForward_(e.postData.contents);

    // ---- AVIP Team (read-only or no sheet writes: no lock) ----
    if (d.kind === 'teamLogin') return reply(teamLogin(d));
    if (d.kind === 'teamSetPin') return reply(Object.assign({ ok: true }, teamAuth_(app => authSetPin_(app, d))));
    if (d.kind === 'teamMe') return reply({ ok: true, user: teamUser(d, true) });
    if (d.kind === 'saathiList') { teamUser(d); return reply({ ok: true, saathis: saathiList() }); }
    if (d.kind === 'customerEstimates') return reply({ ok: true, estimates: customerEstimates(d, teamUser(d)) });
    if (d.kind === 'allEstimates') return reply({ ok: true, estimates: allEstimates(d) });
    if (d.kind === 'invoiceList') return reply({ ok: true, invoices: invoiceList(d) });

    // Stock and product photos are kept on the AVIP Solar ERP once it is connected (Script property ERP_CIRCLE_KEY).
    if (ERP_KINDS.indexOf(d.kind) >= 0) { const moved = erpCircle_(d); if (moved) return reply(moved); }

    lock.waitLock(20000);
    const book = SpreadsheetApp.openById(SHEET_ID);
    const sheet = saathiSheet(book);

    if (d.kind === 'register') return reply(register(sheet, d));
    if (d.kind === 'login') return reply(login(sheet, d));
    if (d.kind === 'me') return reply(me(sheet, d));
    if (d.kind === 'setPin') return reply(setPin(sheet, d));
    if (d.kind === 'profile') return reply(updateProfile(sheet, d));
    if (d.kind === 'addSaathi') return reply(addSaathi(sheet, d));
    if (d.kind === 'setPhoto') return reply(setPhoto(book, d));
    if (d.kind === 'editSaathi') return reply(editSaathi(sheet, d));
    if (d.kind === 'deleteSaathi') return reply(deleteSaathi(book, sheet, d));
    if (d.kind === 'stockStatus') return reply(stockStatus(book, d));
    if (d.kind === 'stockCountDetail') return reply(stockCountDetail(book, d));
    if (d.kind === 'stockStart') return reply(stockStart(d));
    if (d.kind === 'stockCancel') return reply(stockCancel(d));
    if (d.kind === 'stockSubmit') return reply(stockSubmit(book, d));
    if (d.kind === 'invoiceCreate') return reply(invoiceCreate(book, d));
    if (d.kind === 'invoicePayment') return reply(invoicePayment(book, d));
    if (d.kind === 'invoiceCancel') return reply(invoiceCancel(book, d));

    if (d.kind === 'saathi' || d.kind === 'vendor') {
      // Older app versions: details from a phone without login. Never touches the PIN.
      const rows = data(sheet);
      let i = rows.findIndex(r => clean(d.installId) && String(r[6]) === clean(d.installId));
      if (i < 0) i = rows.findIndex(r => last10(r[3]) === last10(d.mobile));
      const vals = [clean(d.company), clean(d.contact), last10(d.mobile), clean(d.gst).toUpperCase(), clean(d.city), clean(d.installId), clean(d.appVersion)];
      if (i >= 0) sheet.getRange(i + 2, 2, 1, 7).setValues([vals]);
      else {
        const row = blankRow(); row[0] = new Date();
        vals.forEach((v, k) => row[k + 1] = v);
        row[13] = 'Active'; row[14] = false;
        sheet.appendRow(row);
      }
    } else if (d.kind === 'estimate') {
      const log = book.getSheetByName('Quotations Log');
      ensureHeaders(log, QUOTE_COLS);
      let madeBy = 'Surya Saathi', editor = null;
      if (d.teamToken) {
        try { editor = teamUser({ token: d.teamToken }); madeBy = editor.name + ' (AVIP ' + editor.circle + ')'; }
        catch (_) { madeBy = 'AVIP Team (login expired)'; }
      }
      // The phone may resend after a slow reply: log each estimate once. The key is number + customer
      // mobile + phone, as two phones can use the same number. An edited estimate keeps its number:
      // its row is updated in place. A manager editing a colleague's estimate sends that phone's
      // ID (editDevice), so the colleague's row is updated and stays theirs.
      const last = log.getLastRow();
      const dev = clean(d.installId);
      const owner = clean(d.editDevice) || dev;
      if (owner !== dev && !(editor && can(editor, 'editTeamEstimates')))
        return reply({ ok: false, error: 'NOACCESS: Only Founders and Sales Managers can edit a colleague\'s estimate.' });
      const keyOf = r => String(r[1]) + '|' + last10(r[4]) + '|' + String(r[12] || '');
      const key = clean(d.number) + '|' + last10(d.mobile) + '|' + owner;
      const old = clean(d.number) + '|' + last10(d.mobile) + '|';
      const vals = last > 1 ? log.getRange(2, 1, last - 1, 13).getValues() : [];
      const keys = vals.map(keyOf);
      let at = keys.lastIndexOf(key);
      if (at < 0 && d.revised) at = keys.lastIndexOf(old);
      if (d.revised && at >= 0) {
        // Keep who first made it; add who edited it.
        const first = String(vals[at][10] || '').replace(/ \(edited\)$/, '').replace(/ · edited by .*$/, '');
        const name = editor ? editor.name : madeBy;
        madeBy = first && first.indexOf(name + ' (') !== 0 ? first + ' · edited by ' + name : madeBy + ' (edited)';
      }
      const row = [
        new Date(), clean(d.number), clean(d.company), clean(d.contact), last10(d.mobile),
        clean(d.gst), clean(d.items, 2000),
        Number(d.subTotal) || 0, Number(d.gstAmount) || 0, Number(d.grandTotal) || 0,
        madeBy, clean(d.special, 500), owner,
        String(d.doc || '').slice(0, 45000),
      ];
      if (at >= 0) {
        if (d.revised) log.getRange(at + 2, 1, 1, row.length).setValues([row]);
        return reply({ ok: true, duplicate: !d.revised });
      }
      log.appendRow(row);
    } else if (d.kind === 'delete') {
      // "Delete my account": remove the Surya Saathi's registration and estimate rows,
      // and keep only a dated note that a deletion was done.
      const mobile = last10(d.mobile), gst = clean(d.gst), id = clean(d.installId);
      let removed = 0;
      removed += deleteRows(sheet, r =>
        (mobile && last10(r[3]) === mobile) || (id && String(r[6]) === id));
      removed += deleteRows(book.getSheetByName('Quotations Log'), r =>
        mobile && last10(r[4]) === mobile && (!r[10] || String(r[10]) === 'Surya Saathi'));
      let log = book.getSheetByName('Deletion Requests');
      if (!log) {
        log = book.insertSheet('Deletion Requests');
        log.appendRow(['Date', 'Source', 'Rows removed']);
      }
      log.appendRow([new Date(), 'App: Delete my account', removed]);
    } else {
      return reply({ ok: false, error: 'unknown kind' });
    }
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String((err && err.message) || err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

// ---------------- Stock and product photos on the AVIP Solar ERP (erp.avipsolar.in) ----------------
// With the Script property ERP_CIRCLE_KEY set (the value is shown to founders on erp.avipsolar.in > Prices > Stock),
// this script still checks who is asking, then hands stock and photo requests to the ERP. The ERP copies the
// "Stock Counts", "Current Stock" and "Product Photos" tabs once, at the first request; from then on those tabs are
// not written any more ("Product Photos" shows the ERP's list, so app versions that read the tab keep working).
const ERP_CIRCLE_URL = 'https://erp.avipsolar.in/api/circle';
// dirSave: an installer or transporter added or corrected from the app (the two lists are kept on the ERP)
const ERP_KINDS = ['stockStatus', 'stockCountDetail', 'stockStart', 'stockCancel', 'stockSubmit', 'setPhoto', 'dirSave'];

function erpCircleOn_() { return PropertiesService.getScriptProperties().getProperty('ERP_CIRCLE_ON') === '1'; }

/** The ERP's answer, or null while the ERP is not connected (then the sheet is used, as before). */
function erpCircle_(d) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('ERP_CIRCLE_KEY');
  if (!key) return null;
  const u = teamUser({ token: d.token });
  const on = erpCircleOn_();
  const down = { ok: false, error: 'The AVIP server could not be reached. Please try again in a minute.' };
  const body = {};
  Object.keys(d).forEach(k => { if (k !== 'key' && k !== 'token') body[k] = d[k]; });
  let r;
  try {
    const res = UrlFetchApp.fetch(ERP_CIRCLE_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ key: key, kind: d.kind, user: { name: u.name, mobile: last10(u.mobile), circle: u.circle }, d: body }) });
    r = JSON.parse(res.getContentText());
  } catch (e) { return on ? down : null; }
  if (!r || r.notReady || r.error === 'unauthorised') return on ? down : null;   // not copied yet, or a wrong key: keep using the sheet
  if (!on) {
    props.setProperty('ERP_CIRCLE_ON', '1');
    try { erpCircleTabs_(); } catch (e) {}
  }
  return r;
}

// ---------------- The whole office on the AVIP Solar ERP ----------------
// erpCircleState  – is this the new script, has the office moved, how far the copy back into this sheet has got
// erpCircleMaster – the move itself ({on}); from then on this address passes every request to the ERP
// erpCircleDump   – the rows of one tab (in pages), and the key that scrambles the partners' PINs, so every PIN stays valid
// erpCircleMirror – after the move: the ERP's changes written into this sheet, in order, never twice (the sheet stays a full copy)
const ERP_OFFICE_URL = 'https://erp.avipsolar.in/api/circle/office';
const ERP_OFFICE_TABS = ['Surya Saathi', 'Quotations Log', 'Tax Invoices', 'Deletion Requests', 'App Settings'];

function erpOfficeMoved_() { return PropertiesService.getScriptProperties().getProperty('ERP_CIRCLE_MASTER') === '1'; }

function erpOffice_(d) {
  const props = PropertiesService.getScriptProperties();
  const want = String(props.getProperty('ERP_CIRCLE_KEY') || ''), got = String(d.circleKey || '');
  let diff = want.length < 24 || got.length !== want.length ? 1 : 0;
  for (let i = 0; !diff && i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  if (diff) throw new Error('Not allowed');
  const book = SpreadsheetApp.openById(SHEET_ID);
  if (d.kind === 'erpCircleState') return { office: 2, master: erpOfficeMoved_(), mirrorSeq: Number(props.getProperty('ERP_CIRCLE_MIRROR_SEQ') || 0) };
  if (d.kind === 'erpCircleDump') {
    if (ERP_OFFICE_TABS.indexOf(d.tab) < 0) throw new Error('unknown tab');
    const sh = book.getSheetByName(d.tab);
    const nr = sh ? sh.getLastRow() : 0, nc = sh ? sh.getLastColumn() : 0;
    const from = Math.max(1, Number(d.from) || 1), n = Math.max(1, Math.min(Number(d.n) || 200, 500));
    const take = nr >= from && nc ? Math.min(n, nr - from + 1) : 0;
    const rows = take ? sh.getRange(from, 1, take, nc).getValues().map(r => r.map(v => v instanceof Date ? { d: v.getTime() } : v)) : [];
    return { tab: d.tab, total: nr, from: from, rows: rows, secret: secret_() };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    if (d.kind === 'erpCircleMaster') {
      if (d.on) props.setProperty('ERP_CIRCLE_MASTER', '1'); else props.deleteProperty('ERP_CIRCLE_MASTER');
      if (d.on && d.resetMirror) props.setProperty('ERP_CIRCLE_MIRROR_SEQ', '0');
      return { master: !!d.on };
    }
    if (d.kind === 'erpCircleMirror') {
      let last = Number(props.getProperty('ERP_CIRCLE_MIRROR_SEQ') || 0), done = 0;
      (d.batches || []).forEach(b => {
        if (!(b.seq > last)) return; // sent twice: already written
        (b.ops || []).forEach(op => erpMirrorOp_(book, op));
        last = b.seq; done++;
        props.setProperty('ERP_CIRCLE_MIRROR_SEQ', String(last));
      });
      SpreadsheetApp.flush();
      return { mirrorSeq: last, applied: done };
    }
  } finally {
    lock.releaseLock();
  }
  throw new Error('unknown kind');
}

/** One change from the ERP: { s: tab, del: row } or { s: tab, set: [[row, col, value], …] }. */
function erpMirrorOp_(book, op) {
  if (ERP_OFFICE_TABS.indexOf(op.s) < 0) return;
  const sh = book.getSheetByName(op.s) || book.insertSheet(op.s);
  if (op.del) { if (op.del <= sh.getMaxRows()) sh.deleteRow(op.del); return; }
  const val = v => v && typeof v === 'object' && 'd' in v ? new Date(v.d) : v;
  const cells = (op.set || []).slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let i = 0;
  while (i < cells.length) {
    let j = i; // cells side by side in one row are written together
    while (j + 1 < cells.length && cells[j + 1][0] === cells[i][0] && cells[j + 1][1] === cells[j][1] + 1) j++;
    const r = cells[i][0], c = cells[i][1], n = j - i + 1;
    if (r > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), r - sh.getMaxRows() + 200);
    if (c + n - 1 > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), c + n - 1 - sh.getMaxColumns());
    sh.getRange(r, c, 1, n).setValues([cells.slice(i, j + 1).map(x => val(x[2]))]);
    i = j + 1;
  }
}

/** After the move: the request goes to the ERP and its answer comes back unchanged. */
function erpForward_(text) {
  try {
    const res = UrlFetchApp.fetch(ERP_OFFICE_URL, { method: 'post', contentType: 'text/plain;charset=utf-8', payload: text, muteHttpExceptions: true });
    if (res.getResponseCode() === 200) return ContentService.createTextOutput(res.getContentText()).setMimeType(ContentService.MimeType.JSON);
  } catch (e) {}
  return reply({ ok: false, error: 'The AVIP server could not be reached. Please try again in a minute.' });
}

/** After the move: "Product Photos" shows the ERP's list (the old tab is kept, hidden) and the stock tabs say where they went. */
function erpCircleTabs_() {
  const book = SpreadsheetApp.openById(SHEET_ID);
  const ph = book.getSheetByName('Product Photos');
  if (ph && String(ph.getRange(1, 1).getFormula()).indexOf('erp.avipsolar.in') < 0) {
    if (!book.getSheetByName('Product Photos (old)')) ph.copyTo(book).setName('Product Photos (old)').hideSheet();
    ph.clear();
    ph.getRange(1, 1).setFormula('=IMPORTDATA("https://erp.avipsolar.in/api/circle/photos.csv")');
  }
  const day = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'd MMM yyyy');
  ['Stock Counts', 'Current Stock'].forEach(name => {
    const sh = book.getSheetByName(name);
    if (sh) sh.getRange(1, 1).setNote('Moved to erp.avipsolar.in > Prices > Stock on ' + day + '. This tab is not updated any more.');
  });
}

/** Run once from the editor: adds the new columns and checks the team login link. */
function setup() {
  const book = SpreadsheetApp.openById(SHEET_ID);
  saathiSheet(book);
  fixSaathiRows_(book.getSheetByName('Surya Saathi'));
  ensureHeaders(book.getSheetByName('Quotations Log'), QUOTE_COLS);
  secret_();
  // Product photos: build the product-wise list now, keep it in step every 5 minutes.
  photoFolder_();
  Logger.log(syncPhotos());
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'syncPhotos')) {
    ScriptApp.newTrigger('syncPhotos').timeBased().everyMinutes(5).create();
  }
  try {
    Logger.log('Team login OK: ' + teamAuth_(app => authUsers_(app)).length + ' people in the AVIP Team Directory can use Bihar Solar Circle.');
  } catch (e) {
    Logger.log('Team login not ready: ' + e.message);
  }
}

// =====================================================================
// Surya Saathi accounts
// =====================================================================

function register(sheet, d) {
  const mobile = last10(d.mobile);
  if (!/^[6-9]\d{9}$/.test(mobile)) return { ok: false, error: 'BADMOBILE: Enter a valid 10-digit mobile number.' };
  if (clean(d.company).length < 2 || clean(d.contact).length < 2) return { ok: false, error: 'Company and contact person are required.' };
  const rows = data(sheet);
  let i = rows.findIndex(r => last10(r[3]) === mobile);
  // An older phone registration (no login yet) is matched by its device id too.
  if (i < 0 && clean(d.installId)) i = rows.findIndex(r => String(r[6]) === clean(d.installId) && !r[16]);
  if (i >= 0 && rows[i][16]) return { ok: false, error: 'ALREADY: This mobile number is already registered. Please login with your PIN.' };

  const row = i >= 0 ? rows[i].slice() : blankRow();
  if (i < 0) row[0] = new Date();
  row[1] = clean(d.company); row[2] = clean(d.contact); row[3] = mobile; row[4] = clean(d.gst).toUpperCase();
  row[5] = clean(d.city); row[6] = clean(d.installId); row[7] = clean(d.appVersion); row[8] = clean(d.address, 300);
  row[9] = clean(d.device); row[10] = clean(d.android); row[11] = new Date(); row[12] = (Number(row[12]) || 0) + 1;
  row[13] = row[13] || 'Active'; row[14] = false; row[15] = row[15] || 'Self (app)';
  row[16] = pinHash_(mobile, DEFAULT_PIN); row[17] = true;
  if (String(row[13]).toLowerCase() === 'blocked') return { ok: false, error: 'BLOCKED: Your account is on hold. Please contact AVIP.' };
  writeRow(sheet, i, row);
  return { ok: true, token: token_(mobile, row[16]), profile: profileOf(row), mustSetPin: true };
}

function login(sheet, d) {
  const mobile = last10(d.mobile);
  const rows = data(sheet);
  const i = rows.findIndex(r => last10(r[3]) === mobile);
  if (i < 0) return { ok: false, error: 'NOTFOUND: This mobile number is not registered. Please register first.' };
  const row = rows[i].slice();
  if (String(row[13]).toLowerCase() === 'blocked') return { ok: false, error: 'BLOCKED: Your account is on hold. Please contact AVIP.' };
  // AVIP ticked "Reset PIN", or the row has no PIN yet (registered before logins): PIN is 1234.
  if (row[14] === true || String(row[14]).toUpperCase() === 'TRUE' || !row[16]) {
    row[16] = pinHash_(mobile, DEFAULT_PIN); row[17] = true; row[14] = false;
  }
  // Too many wrong PINs: wait 15 minutes (stops guessing).
  const cache = CacheService.getScriptCache();
  const tries = Number(cache.get('bad_' + mobile) || 0);
  if (tries >= 5) return { ok: false, error: 'LOCKED: Too many wrong PINs. Try again after 15 minutes, or ask AVIP to reset your PIN.' };
  if (pinHash_(mobile, String(d.pin || '')) !== String(row[16])) {
    cache.put('bad_' + mobile, String(tries + 1), 900);
    writeRow(sheet, i, row);
    return { ok: false, error: 'BADPIN: Wrong PIN. Forgot it? Ask AVIP to reset it.' };
  }
  cache.remove('bad_' + mobile);
  row[6] = clean(d.installId) || row[6]; row[7] = clean(d.appVersion) || row[7];
  row[9] = clean(d.device) || row[9]; row[10] = clean(d.android) || row[10];
  row[11] = new Date(); row[12] = (Number(row[12]) || 0) + 1;
  row[13] = row[13] || 'Active';
  writeRow(sheet, i, row);
  return { ok: true, token: token_(mobile, row[16]), profile: profileOf(row), mustSetPin: mustChange(row) };
}

function me(sheet, d) {
  const s = saathiFromToken(sheet, d.token);
  const row = s.row;
  row[7] = clean(d.appVersion) || row[7];
  row[11] = new Date();
  writeRow(sheet, s.i, row);
  return { ok: true, profile: profileOf(row), mustSetPin: mustChange(row) };
}

function setPin(sheet, d) {
  const s = saathiFromToken(sheet, d.token);
  const pin = String(d.newPin || '');
  if (!/^\d{4}$/.test(pin)) return { ok: false, error: 'PIN must be 4 digits.' };
  if (pin === DEFAULT_PIN) return { ok: false, error: 'Please choose a PIN other than 1234.' };
  const row = s.row;
  row[16] = pinHash_(row[3] = last10(row[3]), pin); row[17] = false;
  writeRow(sheet, s.i, row);
  return { ok: true, token: token_(last10(row[3]), row[16]), profile: profileOf(row) };
}

function updateProfile(sheet, d) {
  const s = saathiFromToken(sheet, d.token);
  const row = s.row;
  if (clean(d.company).length < 2 || clean(d.contact).length < 2) return { ok: false, error: 'Company and contact person are required.' };
  row[1] = clean(d.company); row[2] = clean(d.contact); row[4] = clean(d.gst).toUpperCase();
  row[5] = clean(d.city); row[8] = clean(d.address, 300);
  writeRow(sheet, s.i, row);
  return { ok: true, profile: profileOf(row) };
}

/** Finds the Saathi for a login token; throws "SESSION: …" if it is no longer valid. */
function saathiFromToken(sheet, tok) {
  const parts = String(tok || '').split('.');
  if (parts.length !== 3) throw new Error('SESSION: Please login.');
  const rows = data(sheet);
  const i = rows.findIndex(r => last10(r[3]) === parts[0]);
  if (i < 0) throw new Error('SESSION: Your account was removed. Please register again.');
  const row = rows[i].slice();
  if (String(row[13]).toLowerCase() === 'blocked') throw new Error('BLOCKED: Your account is on hold. Please contact AVIP.');
  if (!row[16] || token_(parts[0], row[16], parts[1]) !== tok) throw new Error('SESSION: Your PIN was changed or reset. Please login again.');
  return { i: i, row: row };
}

function mustChange(row) { return row[17] === true || String(row[17]).toUpperCase() === 'TRUE'; }

function profileOf(row) {
  return {
    company: String(row[1] || ''), contact: String(row[2] || ''), mobile: last10(row[3]),
    gst: String(row[4] || ''), city: String(row[5] || ''), address: String(row[8] || ''),
    since: row[0] instanceof Date ? row[0].getTime() : 0,
  };
}

// =====================================================================
// AVIP Team (Managers and Founders)
// =====================================================================

// Roles (Solar Circle Role): what each one may do. The app shows / hides the same things.
const RIGHTS = {
  estimate:     ['Founder', 'Sales Manager', 'Sales Executive'],
  specialRates: ['Founder', 'Sales Manager'],
  addSaathi:    ['Founder', 'Sales Manager', 'Sales Executive'],
  editSaathi:   ['Founder', 'Sales Manager'],
  editGst:      ['Founder', 'Sales Manager', 'Accountant'],
  deleteSaathi: ['Founder'],
  allEstimates: ['Founder', 'Sales Manager', 'Accountant', 'Dispatch'],
  editTeamEstimates: ['Founder', 'Sales Manager'],
  invoice:      ['Founder', 'Sales Manager'],
  cancelInvoice: ['Founder'],
  stockCount:   ['Founder', 'Sales Manager', 'Accountant', 'Dispatch'],
  stockQty:     ['Founder', 'Sales Manager', 'Accountant', 'Dispatch'],
  stockValue:   ['Founder'],
  photo:        ['Founder', 'Sales Manager', 'Dispatch'],
};
const CIRCLE_ROLES = ['Founder', 'Sales Manager', 'Sales Executive', 'Accountant', 'Dispatch'];

/** Runs fn(app) with AVIP Auth's "circle" app; falls back to "sales" while AVIP Auth is not updated yet. */
function teamAuth_(fn) {
  const cache = CacheService.getScriptCache();
  if (cache.get('authApp') !== 'sales') {
    try { return fn('circle'); } catch (e) {
      if (!/Unknown app/i.test(String(e && e.message))) throw e;
      cache.put('authApp', 'sales', 600);
    }
  }
  return fn('sales');
}

/** Bihar Solar Circle role of a team member ('' = no access). */
function circleRole(u) {
  if (!u) return '';
  const r = clean(u.roles && u.roles.circle);
  if (r) return CIRCLE_ROLES.indexOf(r) >= 0 ? r : '';
  if (u.roles && 'circle' in u.roles) return '';            // AVIP Auth updated: the column decides
  if (clean(u.roles && u.roles.expense) === 'Admin') return 'Founder';
  return clean(u.role) === 'Manager' ? 'Sales Manager' : '';
}
function can(u, right) { return RIGHTS[right].indexOf(u.circle || circleRole(u)) >= 0; }
function need(u, right) {
  if (!can(u, right)) throw new Error('NOACCESS: Your role (' + (u.circle || circleRole(u)) + ') cannot do this. Please ask a manager.');
}
function isFounder(u) { return circleRole(u) === 'Founder'; }

function teamLogin(d) {
  const r = teamAuth_(app => authLogin_(app, d));      // { token, user, mustSetPin }
  const role = circleRole(r.user);
  if (!role) return { ok: false, error: 'NOTEAM: You do not have access to Bihar Solar Circle. Please ask the office to set your Solar Circle Role.' };
  r.user.circle = role;
  return Object.assign({ ok: true }, r, { founder: role === 'Founder', role: role });
}

/** The logged-in team member (u.circle = their role). */
function teamUser(d, allowTempPin) {
  const u = teamAuth_(app => authUser_(app, d, allowTempPin));
  const role = circleRole(u);
  if (!role) throw new Error('NOTEAM: You do not have access to Bihar Solar Circle. Please ask the office.');
  u.circle = role;
  u.founder = role === 'Founder';
  return u;
}

/** All Surya Saathis, newest first, for the team's customer list. */
// ---------------- Stock Take (AVIP Team: Managers and Founders) ----------------
// "Stock Counts": one row per item per count (history). "Current Stock": latest qty per product;
// its "Min Level" column is typed by the office and kept when counts are submitted.
const STOCK_COUNT_COLS = ['Count ID', 'Counted On', 'Counted By', 'Godown', 'Product ID', 'Category', 'Product',
  'Unit', 'Qty', 'Last Qty', 'Difference', 'Note'];
const STOCK_CURRENT_COLS = ['Product ID', 'Category', 'Product', 'Unit', 'Qty', 'Min Level', 'Last Counted',
  'Counted By', 'Count ID', 'Note'];
const GODOWN = 'Chirora, Patna';

function stockSheets_(book) {
  let counts = book.getSheetByName('Stock Counts');
  if (!counts) { counts = book.insertSheet('Stock Counts'); counts.setFrozenRows(1); }
  let cur = book.getSheetByName('Current Stock');
  if (!cur) { cur = book.insertSheet('Current Stock'); cur.setFrozenRows(1); }
  ensureHeaders(counts, STOCK_COUNT_COLS);
  ensureHeaders(cur, STOCK_CURRENT_COLS);
  return { counts, cur };
}

/** The count in progress (one at a time): { by, mobile, started, id } or null. Old drafts (12 h+) expire. */
function stockDraft_() {
  const raw = PropertiesService.getScriptProperties().getProperty('STOCK_DRAFT');
  const dr = raw ? JSON.parse(raw) : null;
  return dr && Date.now() - dr.started < 12 * 3600 * 1000 ? dr : null;
}
function setStockDraft_(dr) {
  const p = PropertiesService.getScriptProperties();
  if (dr) p.setProperty('STOCK_DRAFT', JSON.stringify(dr)); else p.deleteProperty('STOCK_DRAFT');
}

function stockStatus(book, d) {
  const u = teamUser(d);
  const { counts, cur } = stockSheets_(book);
  let current = data(cur).filter(r => String(r[0])).map(r => ({
    id: String(r[0]), qty: Number(r[4]) || 0, min: r[5] === '' ? null : Number(r[5]),
    lastCounted: r[6] instanceof Date ? r[6].getTime() : 0, by: String(r[7] || ''), note: String(r[9] || ''),
  }));
  // Sales Executives see only In stock / Low / Out, not the counts.
  if (!can(u, 'stockQty')) current = current.map(c => ({ id: c.id, qty: c.qty > 0 ? 1 : 0,
    low: c.qty > 0 && c.min !== null && c.qty < c.min, min: null, lastCounted: c.lastCounted, by: '', note: '' }));
  // Past counts, newest first (summary per Count ID).
  const byId = {};
  data(counts).forEach(r => {
    const id = String(r[0]); if (!id) return;
    const c = byId[id] || (byId[id] = { id, date: r[1] instanceof Date ? r[1].getTime() : 0, by: String(r[2] || ''), items: 0, changed: 0 });
    c.items++; if (Number(r[10])) c.changed++;
  });
  const history = Object.keys(byId).map(k => byId[k]).sort((a, b) => b.date - a.date).slice(0, 20);
  return { ok: true, current, history, draft: stockDraft_(), godown: GODOWN };
}

/** One past count, item by item (from "Stock Counts"). */
function stockCountDetail(book, d) {
  const u = teamUser(d);
  need(u, 'stockQty');
  const { counts } = stockSheets_(book);
  const id = clean(d.countId);
  const rows = data(counts).filter(r => String(r[0]) === id);
  if (!rows.length) return { ok: false, error: 'This count was not found in the sheet.' };
  return {
    ok: true, countId: id, date: rows[0][1] instanceof Date ? rows[0][1].getTime() : 0, by: String(rows[0][2] || ''),
    godown: String(rows[0][3] || GODOWN),
    items: rows.map(r => ({
      id: String(r[4]), category: String(r[5] || ''), name: String(r[6] || ''), unit: String(r[7] || ''),
      qty: Number(r[8]) || 0, last: r[9] === '' ? null : Number(r[9]), diff: r[10] === '' ? null : Number(r[10]), note: String(r[11] || ''),
    })),
  };
}

function stockStart(d) {
  const u = teamUser(d);
  need(u, 'stockCount');
  const mobile = last10(u.mobile);
  const dr = stockDraft_();
  if (dr && dr.mobile !== mobile && !d.force) return { ok: false, error: 'BUSY: ' + dr.by + ' is already counting (started ' +
    Utilities.formatDate(new Date(dr.started), 'Asia/Kolkata', 'd MMM, h:mm a') + ').' };
  const mine = dr && dr.mobile === mobile ? dr : { by: u.name, mobile, started: Date.now(),
    id: 'SC-' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyMMdd-HHmm') };
  setStockDraft_(mine);
  return { ok: true, draft: mine };
}

function stockCancel(d) {
  const u = teamUser(d);
  const dr = stockDraft_();
  if (dr && (dr.mobile === last10(u.mobile) || isFounder(u))) setStockDraft_(null);
  return { ok: true };
}

/** items: [{ id, category, name, unit, qty, note }] — only the items counted this time. */
function stockSubmit(book, d) {
  const u = teamUser(d);
  need(u, 'stockCount');
  const dr = stockDraft_();
  if (dr && dr.mobile !== last10(u.mobile)) return { ok: false, error: 'BUSY: ' + dr.by + ' is counting now. Submit after they finish.' };
  const items = (d.items || []).filter(it => clean(it.id));
  if (!items.length) return { ok: false, error: 'EMPTY: Nothing counted yet.' };
  const { counts, cur } = stockSheets_(book);
  const id = clean(d.countId) || (dr && dr.id) || ('SC-' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyMMdd-HHmm'));
  // The same count sent twice (slow network): keep the first.
  if (data(counts).some(r => String(r[0]) === id)) { setStockDraft_(null); return { ok: true, duplicate: true, countId: id }; }
  const now = new Date();
  const curRows = data(cur);
  const at = {}; curRows.forEach((r, i) => { at[String(r[0])] = i; });
  const histRows = [];
  items.forEach(it => {
    const pid = clean(it.id, 300), qty = Number(it.qty) || 0, note = clean(it.note, 300);
    const i = at[pid];
    const last = i === undefined || curRows[i][4] === '' ? '' : Number(curRows[i][4]) || 0;
    histRows.push([id, now, u.name, GODOWN, pid, clean(it.category), clean(it.name, 300), clean(it.unit), qty,
      last, last === '' ? '' : Math.round((qty - last) * 1000) / 1000, note]);
    const row = [pid, clean(it.category), clean(it.name, 300), clean(it.unit), qty,
      i === undefined ? '' : curRows[i][5], now, u.name, id, note];
    if (i === undefined) { curRows.push(row); at[pid] = curRows.length - 1; } else curRows[i] = row;
  });
  counts.getRange(counts.getLastRow() + 1, 1, histRows.length, histRows[0].length).setValues(histRows);
  cur.getRange(2, 1, curRows.length, STOCK_CURRENT_COLS.length).setValues(curRows.map(r => {
    const x = r.slice(0, STOCK_CURRENT_COLS.length); while (x.length < STOCK_CURRENT_COLS.length) x.push(''); return x;
  }));
  setStockDraft_(null);
  return { ok: true, countId: id, saved: histRows.length };
}

// ---------------- Tax invoices (Founders and Sales Managers) ----------------
// "Tax Invoices" tab = the invoice register. Numbers come only from here, so two phones never
// get the same one: PREFIX/26-27/0001, a new series each financial year (April to March).
// AVIP's turnover is above Rs 5 crore, so B2B invoices need an e-invoice IRN: the office generates
// it on the e-invoice portal and pastes IRN, Ack No, Ack Date and the Signed QR Code into the row;
// the app then prints them (until then the PDF says "IRN pending").
const INVOICE_COLS = ['Invoice No', 'Invoice Date', 'Status', 'Estimate No', 'Customer', 'Contact', 'Mobile', 'GSTIN',
  'Address', 'Place of Supply', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Round Off', 'Invoice Total',
  'Amount Received', 'Balance', 'Payment Status', 'Vehicle No', 'Transporter', 'Made By', 'Created On',
  'IRN', 'Ack No', 'Ack Date', 'Signed QR Code', 'Cancel Reason', 'Request ID', 'Device ID', 'Invoice Data (app)'];
const IC = {}; INVOICE_COLS.forEach((h, i) => IC[h] = i);

function invoiceSheet_(book) {
  let sh = book.getSheetByName('Tax Invoices');
  if (!sh) { sh = book.insertSheet('Tax Invoices'); sh.setFrozenRows(1); }
  if (sh.getMaxColumns() < INVOICE_COLS.length) sh.insertColumnsAfter(sh.getMaxColumns(), INVOICE_COLS.length - sh.getMaxColumns());
  ensureHeaders(sh, INVOICE_COLS);
  return sh;
}
function invoiceRows_(sh) {
  const n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, INVOICE_COLS.length).getValues() : [];
}
function fyOf_(date) {
  const y = Number(Utilities.formatDate(date, 'Asia/Kolkata', 'yyyy')), m = Number(Utilities.formatDate(date, 'Asia/Kolkata', 'M'));
  const start = m >= 4 ? y : y - 1;
  return String(start % 100).padStart(2, '0') + '-' + String((start + 1) % 100).padStart(2, '0');
}
function money_(v) { return Math.round((Number(v) || 0) * 100) / 100; }
function payStatus_(total, received) { return received <= 0 ? 'Unpaid' : received + 0.5 >= total ? 'Paid' : 'Partly Paid'; }

function invoiceOut_(r) {
  const t = v => v instanceof Date ? v.getTime() : 0;
  return {
    number: String(r[IC['Invoice No']]), date: t(r[IC['Invoice Date']]), status: String(r[IC['Status']] || 'Issued'),
    estimateNo: String(r[IC['Estimate No']] || ''), company: String(r[IC['Customer']] || ''), mobile: String(r[IC['Mobile']] || ''),
    gst: String(r[IC['GSTIN']] || ''), total: Number(r[IC['Invoice Total']]) || 0,
    received: Number(r[IC['Amount Received']]) || 0, balance: Number(r[IC['Balance']]) || 0,
    payment: String(r[IC['Payment Status']] || ''), vehicle: String(r[IC['Vehicle No']] || ''),
    transporter: String(r[IC['Transporter']] || ''), madeBy: String(r[IC['Made By']] || ''),
    irn: String(r[IC['IRN']] || ''), ackNo: String(r[IC['Ack No']] || ''),
    ackDate: r[IC['Ack Date']] instanceof Date ? Utilities.formatDate(r[IC['Ack Date']], 'Asia/Kolkata', 'dd-MM-yyyy HH:mm') : String(r[IC['Ack Date']] || ''),
    qr: String(r[IC['Signed QR Code']] || ''), cancelReason: String(r[IC['Cancel Reason']] || ''),
    doc: String(r[IC['Invoice Data (app)']] || ''),
  };
}

/** Issues the next invoice number for a cost estimate. The phone sends a requestId so a retry never issues two. */
function invoiceCreate(book, d) {
  const u = teamUser(d);
  need(u, 'invoice');
  const sh = invoiceSheet_(book);
  const rows = invoiceRows_(sh);
  const req = clean(d.requestId);
  const again = req && rows.find(r => String(r[IC['Request ID']]) === req);
  if (again) return Object.assign({ ok: true, duplicate: true }, invoiceOut_(again));
  if (!/^[6-9]\d{9}$/.test(last10(d.mobile))) return { ok: false, error: 'The customer has no valid mobile number.' };
  if (clean(d.company).length < 2) return { ok: false, error: 'Customer name is missing.' };
  const now = new Date();
  const fy = fyOf_(now);
  const prefix = clean(setting_(book, 'invoice_prefix')) || 'BSC';
  const head = prefix + '/' + fy + '/';
  let max = 0;
  rows.forEach(r => { const no = String(r[0]); if (no.indexOf(head) === 0) max = Math.max(max, Number(no.slice(head.length)) || 0); });
  const number = head + String(max + 1).padStart(4, '0');
  const total = money_(d.total), received = Math.min(money_(d.received), total);
  const row = new Array(INVOICE_COLS.length).fill('');
  row[IC['Invoice No']] = number; row[IC['Invoice Date']] = now; row[IC['Status']] = 'Issued';
  row[IC['Estimate No']] = clean(d.estimateNo); row[IC['Customer']] = clean(d.company); row[IC['Contact']] = clean(d.contact);
  row[IC['Mobile']] = last10(d.mobile); row[IC['GSTIN']] = clean(d.gst).toUpperCase(); row[IC['Address']] = clean(d.address, 300);
  row[IC['Place of Supply']] = clean(d.placeOfSupply); row[IC['Taxable Value']] = money_(d.taxable);
  row[IC['CGST']] = money_(d.cgst); row[IC['SGST']] = money_(d.sgst); row[IC['IGST']] = money_(d.igst);
  row[IC['Round Off']] = money_(d.roundOff); row[IC['Invoice Total']] = total;
  row[IC['Amount Received']] = received; row[IC['Balance']] = money_(total - received);
  row[IC['Payment Status']] = payStatus_(total, received);
  row[IC['Vehicle No']] = clean(d.vehicle).toUpperCase(); row[IC['Transporter']] = clean(d.transporter);
  row[IC['Made By']] = u.name + ' (AVIP ' + u.circle + ')'; row[IC['Created On']] = now;
  row[IC['Request ID']] = req; row[IC['Device ID']] = clean(d.installId);
  row[IC['Invoice Data (app)']] = String(d.doc || '').slice(0, 45000);
  sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
  return Object.assign({ ok: true }, invoiceOut_(row));
}

function findInvoice_(sh, number) {
  const rows = invoiceRows_(sh);
  const i = rows.findIndex(r => String(r[0]) === clean(number));
  return { rows, i };
}

/** Payment received so far on an invoice (total, not an addition). */
function invoicePayment(book, d) {
  const u = teamUser(d);
  need(u, 'invoice');
  const sh = invoiceSheet_(book);
  const { rows, i } = findInvoice_(sh, d.number);
  if (i < 0) return { ok: false, error: 'Invoice not found.' };
  const r = rows[i];
  if (String(r[IC['Status']]) === 'Cancelled') return { ok: false, error: 'This invoice is cancelled.' };
  const total = Number(r[IC['Invoice Total']]) || 0;
  const received = Math.max(0, Math.min(money_(d.received), total));
  sh.getRange(i + 2, IC['Amount Received'] + 1, 1, 3).setValues([[received, money_(total - received), payStatus_(total, received)]]);
  r[IC['Amount Received']] = received; r[IC['Balance']] = money_(total - received); r[IC['Payment Status']] = payStatus_(total, received);
  return Object.assign({ ok: true }, invoiceOut_(r));
}

/** Founders: cancel an invoice. It stays in the register (number not reused). */
function invoiceCancel(book, d) {
  const u = teamUser(d);
  need(u, 'cancelInvoice');
  const reason = clean(d.reason, 200);
  if (reason.length < 3) return { ok: false, error: 'Please give a reason for cancelling.' };
  const sh = invoiceSheet_(book);
  const { rows, i } = findInvoice_(sh, d.number);
  if (i < 0) return { ok: false, error: 'Invoice not found.' };
  sh.getRange(i + 2, IC['Status'] + 1).setValue('Cancelled');
  sh.getRange(i + 2, IC['Cancel Reason'] + 1).setValue(reason + ' — ' + u.name + ', ' +
    Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd MMM yyyy HH:mm'));
  rows[i][IC['Status']] = 'Cancelled';
  return Object.assign({ ok: true }, invoiceOut_(rows[i]));
}

/** Founders / Sales Managers: invoices, newest first (one customer when mobile is given). */
function invoiceList(d) {
  const u = teamUser(d);
  need(u, 'invoice');
  const sh = invoiceSheet_(SpreadsheetApp.openById(SHEET_ID));
  const mobile = last10(d.mobile);
  return invoiceRows_(sh).filter(r => String(r[0]) && (!mobile || last10(r[IC['Mobile']]) === mobile))
    .map(invoiceOut_).sort((a, b) => b.date - a.date).slice(0, 500);
}

/** Founders / Sales Managers: every cost estimate in the log, newest first. */
function allEstimates(d) {
  const u = teamUser(d);
  need(u, 'editTeamEstimates');
  const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Quotations Log');
  if (!log || log.getLastRow() < 2) return [];
  return log.getRange(2, 1, log.getLastRow() - 1, 14).getValues()
    .filter(r => String(r[1] || ''))
    .map(r => ({
      createdAt: r[0] instanceof Date ? r[0].getTime() : 0,
      number: String(r[1] || ''), company: String(r[2] || ''), contact: String(r[3] || ''), mobile: String(r[4] || ''),
      gst: String(r[5] || ''), items: String(r[6] || ''), grandTotal: Number(r[9]) || 0, madeBy: String(r[10] || ''),
      mine: !!clean(d.installId) && String(r[12] || '') === clean(d.installId), device: String(r[12] || ''),
      doc: String(r[13] || ''),
    }))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 400);
}

function setting_(book, key) {
  const sh = book.getSheetByName('App Settings');
  if (!sh) return '';
  const r = sh.getRange(1, 1, sh.getLastRow(), 2).getValues().find(x => String(x[0]).trim() === key);
  return r ? String(r[1]) : '';
}

/** AVIP Team: every cost estimate logged for one B2B customer (by any team member or the Saathi). */
function customerEstimates(d, u) {
  const mobile = last10(d.mobile);
  const own = !can(u, 'allEstimates');
  if (mobile.length !== 10) return [];
  const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Quotations Log');
  if (!log || log.getLastRow() < 2) return [];
  return log.getRange(2, 1, log.getLastRow() - 1, 14).getValues()
    .filter(r => last10(r[4]) === mobile && (!own || String(r[10] || '').indexOf(u.name + ' (AVIP') === 0))
    .map(r => ({
      createdAt: r[0] instanceof Date ? r[0].getTime() : 0,
      number: String(r[1] || ''), company: String(r[2] || ''), items: String(r[6] || ''),
      grandTotal: Number(r[9]) || 0, madeBy: String(r[10] || ''),
      mine: !!clean(d.installId) && String(r[12] || '') === clean(d.installId),
      device: String(r[12] || ''),
      doc: String(r[13] || ''),
    }))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 200);
}

function saathiList() {
  const sheet = saathiSheet(SpreadsheetApp.openById(SHEET_ID));
  return data(sheet).filter(r => last10(r[3]).length === 10).map(r => ({
    company: String(r[1] || ''), contact: String(r[2] || ''), mobile: last10(r[3]), gst: String(r[4] || ''),
    city: String(r[5] || ''), address: String(r[8] || ''),
    registered: r[0] instanceof Date ? r[0].getTime() : 0,
    lastLogin: r[11] instanceof Date ? r[11].getTime() : 0,
    status: String(r[13] || 'Active'), addedBy: String(r[15] || ''),
  })).sort((a, b) => b.registered - a.registered);
}

/** A manager adds a B2B customer who isn't in the app yet (they can later login with PIN 1234). */
function addSaathi(sheet, d) {
  const u = teamUser({ token: d.token });
  need(u, 'addSaathi');
  const mobile = last10(d.mobile);
  if (!/^[6-9]\d{9}$/.test(mobile)) return { ok: false, error: 'Enter a valid 10-digit mobile number.' };
  if (clean(d.company).length < 2) return { ok: false, error: 'Company name is required.' };
  const rows = data(sheet);
  if (rows.some(r => last10(r[3]) === mobile)) return { ok: false, error: 'ALREADY: This mobile number is already a Surya Saathi.' };
  const row = blankRow();
  row[0] = new Date(); row[1] = clean(d.company); row[2] = clean(d.contact); row[3] = mobile;
  row[4] = clean(d.gst).toUpperCase(); row[5] = clean(d.city); row[8] = clean(d.address, 300);
  row[13] = 'Active'; row[14] = false; row[15] = u.name + ' (AVIP)';
  row[16] = pinHash_(mobile, DEFAULT_PIN); row[17] = true;
  writeRow(sheet, -1, row);
  return { ok: true, saathi: { company: row[1], contact: row[2], mobile: mobile, gst: row[4], city: row[5], address: row[8],
    registered: Date.now(), lastLogin: 0, status: 'Active', addedBy: row[15] } };
}

/** A manager corrects a Surya Saathi's details. A new mobile number resets the PIN to 1234. */
function editSaathi(sheet, d) {
  const u = teamUser({ token: d.token });
  if (!can(u, 'editSaathi')) need(u, 'editGst');
  const rows = data(sheet);
  const i = rows.findIndex(r => last10(r[3]) === last10(d.mobile));
  if (i < 0) return { ok: false, error: 'This Surya Saathi is no longer in the sheet. Pull down to refresh the list.' };
  if (!can(u, 'editSaathi')) {
    // Accountant: only GSTIN and address change; the rest stays as it is.
    d.company = rows[i][1]; d.contact = rows[i][2]; d.city = rows[i][5]; d.newMobile = '';
  }
  const mobile = last10(d.newMobile || d.mobile);
  if (!/^[6-9]\d{9}$/.test(mobile)) return { ok: false, error: 'Enter a valid 10-digit mobile number.' };
  if (clean(d.company).length < 2) return { ok: false, error: 'Company name is required.' };
  if (mobile !== last10(d.mobile) && rows.some((r, k) => k !== i && last10(r[3]) === mobile))
    return { ok: false, error: 'ALREADY: Another Surya Saathi already has this mobile number.' };
  const row = rows[i].slice();
  const mobileChanged = mobile !== last10(row[3]);
  row[1] = clean(d.company); row[2] = clean(d.contact); row[3] = mobile; row[4] = clean(d.gst).toUpperCase();
  row[5] = clean(d.city); row[8] = clean(d.address, 300);
  if (mobileChanged) { row[16] = pinHash_(mobile, DEFAULT_PIN); row[17] = true; }
  writeRow(sheet, i, row);
  return { ok: true, mobileChanged: mobileChanged, saathi: {
    company: row[1], contact: row[2], mobile: mobile, gst: row[4], city: row[5], address: row[8],
    registered: row[0] instanceof Date ? row[0].getTime() : 0, lastLogin: row[11] instanceof Date ? row[11].getTime() : 0,
    status: String(row[13] || 'Active'), addedBy: String(row[15] || '') } };
}

/** A manager deletes a Surya Saathi: their row goes; their logged estimates stay as records. */
function deleteSaathi(book, sheet, d) {
  const u = teamUser({ token: d.token });
  need(u, 'deleteSaathi');
  const mobile = last10(d.mobile);
  const removed = deleteRows(sheet, r => last10(r[3]) === mobile);
  if (!removed) return { ok: false, error: 'This Surya Saathi is no longer in the sheet.' };
  let log = book.getSheetByName('Deletion Requests');
  if (!log) { log = book.insertSheet('Deletion Requests'); log.appendRow(['Date', 'Source', 'Rows removed']); }
  log.appendRow([new Date(), 'AVIP Team: ' + u.name + ' deleted ' + clean(d.company) + ' (' + mobile.slice(0, 2) + '******' + mobile.slice(-2) + ')', removed]);
  return { ok: true };
}

// =====================================================================
// Sheet helpers
// =====================================================================

function saathiSheet(book) {
  let sheet = book.getSheetByName('Surya Saathi');
  if (!sheet) sheet = book.insertSheet('Surya Saathi');
  ensureHeaders(sheet, SAATHI_COLS);
  return sheet;
}

/** Writes any missing header cells; on first run formats Status and Reset PIN, hides the PIN columns. */
function ensureHeaders(sheet, cols) {
  if (!sheet) return;
  const have = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), cols.length)).getValues()[0] : [];
  let added = false;
  cols.forEach((c, k) => { if (!have[k]) { sheet.getRange(1, k + 1).setValue(c).setFontWeight('bold'); added = true; } });
  if (added && cols === SAATHI_COLS) {
    const n = Math.max(sheet.getMaxRows() - 1, 1);
    sheet.getRange(2, 14, n, 1).setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(['Active', 'Blocked'], true).setAllowInvalid(false).build());
    sheet.getRange(2, 15, n, 1).insertCheckboxes();
    sheet.hideColumns(17, 2);
    const last = sheet.getLastRow();
    if (last > 1) {
      const st = sheet.getRange(2, 14, last - 1, 1);
      st.setValues(st.getValues().map(v => [v[0] || 'Active']));
    }
  }
}

function data(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, SAATHI_COLS.length).getValues();
}

function blankRow() { return SAATHI_COLS.map(() => ''); }

/** i = index in data() (row i + 2), or -1 to append. */
function writeRow(sheet, i, row) {
  const r = row.slice(0, SAATHI_COLS.length);
  r[3] = "'" + last10(r[3]); // keep the mobile number as text
  if (i < 0) {
    // First row with no mobile number (the tab has pre-filled Status / tick boxes further down).
    const rows = data(sheet);
    const free = rows.findIndex(x => !last10(x[3]) && !x[1]);
    const at = free >= 0 ? free + 2 : Math.max(sheet.getLastRow(), 1) + 1;
    sheet.getRange(at, 1, 1, r.length).setValues([r]);
  } else sheet.getRange(i + 2, 1, 1, r.length).setValues([r]);
}

// Deletes data rows (below the header) that match; returns how many were removed.
function deleteRows(sheet, match) {
  if (!sheet || sheet.getLastRow() < 2) return 0;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  let n = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (match(rows[i])) { sheet.deleteRow(i + 2); n++; }
  }
  return n;
}

/** One-time tidy-up: moves registrations that landed far down (row 1000+) to the top. */
function fixSaathiRows_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return;
  const all = sheet.getRange(2, 1, sheet.getLastRow() - 1, SAATHI_COLS.length).getValues();
  const real = all.filter(r => last10(r[3]) || r[1]);
  const blanks = all.length - real.length;
  if (!blanks) return;
  const out = real.concat(Array.from({ length: blanks }, () => SAATHI_COLS.map((c, k) => k === 13 ? 'Active' : k === 14 ? false : '')));
  out.forEach(r => { if (last10(r[3])) r[3] = "'" + last10(r[3]); });
  sheet.getRange(2, 1, out.length, SAATHI_COLS.length).setValues(out);
}

// =====================================================================
// Product photos — one row per product, keyed by the App Prices ID
// =====================================================================

const PHOTO_COLS = ['Product ID', 'Photo URL', 'Preview', 'Category', 'Product', 'Brand', 'In Price List', 'Updated By', 'Updated On'];

/** Shows the "Bihar Solar Circle" menu in the sheet. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Bihar Solar Circle')
    .addItem('Refresh product photo list', 'syncPhotosMenu')
    .addToUi();
}

function syncPhotosMenu() { SpreadsheetApp.getActive().toast(syncPhotos(), 'Product photos'); }

function photoKey_(product, brand) { return (String(product) + '|' + String(brand)).toLowerCase().replace(/\s+/g, ' ').trim(); }
function words_(t) { return String(t).toLowerCase().split(/[^a-z0-9.]+/).map(w => w.replace(/^\.+|\.+$/g, '')).filter(Boolean); }

/**
 * Rebuilds the Product Photos tab from App Prices, keeping every photo already set
 * (matched by product ID, or by product + brand if the category name changed).
 * Products no longer in the price list keep their row at the bottom if they have a photo.
 * Runs every 5 minutes; writes only when something changed.
 */
function syncPhotos() {
  if (erpCircleOn_()) return 'Product photos are kept on erp.avipsolar.in > Prices > Product photos now.';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 'Busy, try again';
  try {
    return syncPhotosCore_();
  } finally {
    lock.releaseLock();
  }
}

function syncPhotosCore_() {
  {
    const book = SpreadsheetApp.openById(SHEET_ID);
    const prices = book.getSheetByName('App Prices');
    const n = prices.getLastRow() - 1;
    if (n < 1) return 'App Prices is empty';
    // Same product in two sizes (e.g. 625 / 620 Wp) shares one ID, and one photo row.
    const seenId = {};
    const items = prices.getRange(2, 1, n, 5).getValues()
      .filter(r => String(r[0]).trim() && !seenId[String(r[0]).trim()] && (seenId[String(r[0]).trim()] = true))
      .map(r => ({ id: String(r[0]).trim(), cat: String(r[1]), product: String(r[3]), brand: String(r[4]) }));

    let sheet = book.getSheetByName('Product Photos');
    if (!sheet) sheet = book.insertSheet('Product Photos');
    const old = sheet.getLastRow() > 1 ? sheet.getRange(1, 1, sheet.getLastRow(), Math.max(sheet.getLastColumn(), 2)).getValues() : [[]];
    const byId = {}, byName = {};
    let rules = null;
    if (String(old[0][0]).trim() === 'Product ID') {
      old.slice(1).forEach(r => {
        const rec = { url: String(r[1] || '').trim(), by: r[7] || '', on: r[8] || '', cat: r[3], product: r[4], brand: r[5] };
        if (String(r[0]).trim()) byId[String(r[0]).trim()] = rec;
        if (rec.url) byName[photoKey_(r[4], r[5])] = rec;
      });
    } else {
      // First run: the old keyword rows. Keep a copy, and give each product the photo the
      // keywords picked (the rule with the most matching words), for the team to check.
      rules = old.slice(1).map(r => ({ w: words_(r[0]), url: String(r[1] || '').trim() })).filter(r => r.w.length && r.url);
      const copy = book.getSheetByName('Photo Keywords (old)') || sheet.copyTo(book).setName('Photo Keywords (old)');
      copy.hideSheet();
    }

    const rows = [], used = {};
    items.forEach(it => {
      let rec = byId[it.id] || byName[photoKey_(it.product, it.brand)];
      if (!rec && rules) {
        const have = words_(it.cat + ' ' + it.brand + ' ' + it.product);
        let best = null;
        rules.forEach(r => { if (r.w.every(w => have.indexOf(w) >= 0) && (!best || r.w.length > best.w.length)) best = r; });
        if (best) rec = { url: best.url, by: 'Keyword (please check)', on: '' };
      }
      if (rec) used[photoKey_(rec.product || it.product, rec.brand || it.brand)] = true;
      rows.push([it.id, rec ? rec.url : '', '', it.cat, it.product, it.brand, 'Yes', rec ? rec.by : '', rec ? rec.on : '']);
    });
    const listed = {}; items.forEach(it => listed[it.id] = true);
    Object.keys(byId).forEach(id => {
      const r = byId[id];
      if (!listed[id] && r.url && !used[photoKey_(r.product, r.brand)]) rows.push([id, r.url, '', r.cat, r.product, r.brand, 'No', r.by, r.on]);
    });

    // Nothing changed? Leave the tab alone.
    const now = old.length > 1 ? old.slice(1).map(r => [r[0], r[1], r[6]].join('¦')).join('\n') : '';
    const next = rows.map(r => [r[0], r[1], r[6]].join('¦')).join('\n');
    if (now === next && String(old[0][0]).trim() === 'Product ID') return 'Up to date: ' + items.length + ' products';

    sheet.clear();
    sheet.getRange(1, 1, 1, PHOTO_COLS.length).setValues([PHOTO_COLS]).setFontWeight('bold').setBackground('#0B5A33').setFontColor('#FFFFFF');
    sheet.setFrozenRows(1);
    if (rows.length) {
      sheet.getRange(2, 1, rows.length, PHOTO_COLS.length).setValues(rows);
      sheet.getRange(2, 3, rows.length, 1).setFormulas(rows.map((r, k) => {
        const b = 'B' + (k + 2);
        return ['=IF(' + b + '="","",IMAGE(IF(REGEXMATCH(' + b + ',"/d/|id="),"https://lh3.googleusercontent.com/d/"&REGEXEXTRACT(' + b + ',"(?:/d/|id=)([-\\w]{20,})"),' + b + ')))'];
      }));
      sheet.setRowHeights(2, rows.length, 64);
      const missing = rows.map(r => [r[1] ? null : '#FFF4E0']);
      sheet.getRange(2, 2, rows.length, 1).setBackgrounds(missing);
      sheet.getRange(2, 1, rows.length, 1).setFontColor('#5F6B64');
    }
    sheet.setColumnWidth(1, 220); sheet.setColumnWidth(2, 320); sheet.setColumnWidth(3, 80);
    sheet.setColumnWidth(4, 140); sheet.setColumnWidth(5, 240); sheet.setColumnWidth(6, 110);
    sheet.getRange(1, 2).setNote('Paste a photo link for each product (Google Drive "Anyone with the link" share link, or any image link). Blank = category icon. Orange = no photo yet. Managers can also set photos from the app. Rows follow the price list automatically; do not edit Product ID.');
    const without = rows.filter(r => r[6] === 'Yes' && !r[1]).length;
    return items.length + ' products · ' + without + ' without a photo';
  }
}

function photoFolder_() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('PHOTO_FOLDER');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (_) {} }
  const f = DriveApp.createFolder('Bihar Solar Circle – Product Photos');
  p.setProperty('PHOTO_FOLDER', f.getId());
  return f;
}

/** Manager / Founder sets (or removes, with no image) a product's photo from the app. */
function setPhoto(book, d) {
  const u = teamUser({ token: d.token });
  need(u, 'photo');
  const id = String(d.id || '').trim();
  if (!id) return { ok: false, error: 'No product' };
  let url = '';
  if (d.image) {
    const blob = Utilities.newBlob(Utilities.base64Decode(d.image), 'image/jpeg',
      (clean(d.product) + ' ' + clean(d.brand)).replace(/[^\w .-]+/g, ' ').trim().slice(0, 80) + '.jpg');
    const file = photoFolder_().createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    url = 'https://drive.google.com/file/d/' + file.getId() + '/view';
  }
  const sheet = book.getSheetByName('Product Photos');
  if (!sheet || String(sheet.getRange(1, 1).getValue()).trim() !== 'Product ID') syncPhotosCore_();
  const ph = book.getSheetByName('Product Photos');
  const ids = ph.getLastRow() > 1 ? ph.getRange(2, 1, ph.getLastRow() - 1, 1).getValues().map(r => String(r[0]).trim()) : [];
  let row = ids.indexOf(id) + 2;
  if (row < 2) {
    row = ph.getLastRow() + 1;
    ph.getRange(row, 1, 1, 7).setValues([[id, '', '', clean(d.category), clean(d.product), clean(d.brand), 'Yes']]);
    const b = 'B' + row;
    ph.getRange(row, 3).setFormula('=IF(' + b + '="","",IMAGE(IF(REGEXMATCH(' + b + ',"/d/|id="),"https://lh3.googleusercontent.com/d/"&REGEXEXTRACT(' + b + ',"(?:/d/|id=)([-\\w]{20,})"),' + b + ')))');
  }
  ph.getRange(row, 2).setValue(url).setBackground(url ? null : '#FFF4E0');
  ph.getRange(row, 8, 1, 2).setValues([[u.name + ' (app)', new Date()]]);
  return { ok: true, url: url };
}

// =====================================================================
// PINs and login tokens (never stored or sent as plain numbers)
// =====================================================================

function secret_() {
  const p = PropertiesService.getScriptProperties();
  let s = p.getProperty('SAATHI_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('SAATHI_SECRET', s); }
  return s;
}

function hex_(bytes) { return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join(''); }

function pinHash_(mobile, pin) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret_() + '|' + last10(mobile) + '|' + pin));
}

/** mobile.issued.signature — changes (and old ones stop working) whenever the PIN changes. */
function token_(mobile, pinHash, issued) {
  const t = issued || String(Date.now());
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(mobile + '|' + t + '|' + pinHash, secret_())).replace(/=+$/, '');
  return mobile + '.' + t + '.' + sig;
}

// =====================================================================

function last10(v) { return String(v == null ? '' : v).replace(/\D/g, '').slice(-10); }

// Trim, cap length, and stop text being read as a formula.
function clean(value, max) {
  const v = String(value == null ? '' : value).trim().slice(0, max || 150);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
