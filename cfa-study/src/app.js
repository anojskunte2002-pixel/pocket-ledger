import { db, askPersistence } from './db.js';
import { extractPdf, openPdf, renderPage, clearPageCache } from './pdf.js';
import { importBook } from './importer.js';
import { MOODS, moodById, startSky, drawThumb } from './sky.js';
import { applyOp, applyOps, recount } from './edit.js';
import { exportForNotion } from './export.js';
import { buildProgress, bindProgress } from './progress.js';
import { search as runSearch, snippet, hasText } from './search.js';
import { HL_COLORS, PEN_COLORS, attachInk, mountPad, undo as inkUndo, canUndo, hasInk } from './ink.js';

// ---------- state ----------
const state = {
  subjects: new Map(),  // id → { id, bookId, title, tree, flat: [items in reading order], index: Map(itemId → position) }
  progress: new Map(),  // "subjectId/itemId" → doneAt ISO
  flags: new Map(),     // subjectId → { itemId: { tag, at } }: the question book
  docs: new Map(),      // bookId → pdf.js document
  highlightColor: 'yellow',
  tool: 'none',          // reader pen tools: none | highlight | pen | eraser
  penColor: 'ink',
  sawPencil: false,      // once Apple Pencil is used, fingers only scroll (palm rejection)
  editMode: false,       // module page: show Join buttons; reader: show Split
  splitItem: null,       // reader: the item being split
  readView: localStorage.getItem('study-journal-view') === 'cut' ? 'cut' : 'page', // reader: whole page with a box, or cut-outs
  lastPage: null,        // whole-page view: where the page and box were, so the next paragraph opens in place
};
const app = document.getElementById('app');
const KIND_NAMES = { para: 'Para', example: 'Example', check: 'Check', exhibit: 'Exhibit', question: 'Question', case: 'Case', summary: 'Summary' };
const COLORS = HL_COLORS;
// Saves a paragraph's highlights, pen strokes and writing space.
const inkEnv = { state, onChange: null, onPencil: () => document.body.classList.remove('finger-draw'),
  save: (r) => db.put('highlights', { key: r.key, marks: r.marks || [], ink: r.ink || [], pad: r.pad || null }) };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const pkey = (sid, itemId) => `${sid}/${itemId}`;
const CHATGPT = 'https://chatgpt.com/';
const BACKUP_STORES = ['progress', 'highlights', 'days', 'meta', 'videos'];
const DEVICE_ONLY = new Set(['bookIndex', 'autoTried']); // about the books on this iPad: not in backups
const backupRows = (st, rows) => (st === 'meta' ? rows.filter((r) => !DEVICE_ONLY.has(r.key)) : rows);
const APP_VERSION = '2026-12-26n (question book)';

// Hands files to the iPad's Share sheet (Save to Files, Notion, Mail…). Falls back to a normal download.
async function saveFiles(files, title) {
  const list = files.map((f) => new File([f.blob || f.text], f.name, { type: f.type || 'text/csv' }));
  if (navigator.canShare?.({ files: list })) {
    try { await navigator.share({ files: list, title }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  for (const f of list) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    await new Promise((r) => setTimeout(r, 400));
  }
  return true;
}
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---------- loading ----------
function indexSubject(rec) {
  const flat = [];
  for (const m of rec.tree.modules) for (const s of m.sections) for (const node of [s, ...s.subsections]) {
    for (const it of node.items) flat.push({ item: it, module: m, section: s, node });
  }
  rec.flat = flat;
  rec.index = new Map(flat.map((f, i) => [f.item.id, i]));
  return rec;
}

async function loadAll() {
  const subs = await db.all('subjects');
  // Older versions kept a second copy of every tree inside the subject, which doubled the time to open the
  // app. Move it to its own store once.
  for (const sub of subs) {
    if (!sub.origTree) continue;
    await db.put('origs', { id: sub.id, tree: sub.origTree });
    delete sub.origTree;
    await db.put('subjects', sub);
  }
  subs.sort((a, b) => (a.order ?? curriculumOrder(a.title)) - (b.order ?? curriculumOrder(b.title)) || a.title.localeCompare(b.title));
  state.subjects = new Map(subs.map((s) => [s.id, indexSubject(s)]));
  const prog = await db.all('progress');
  state.progress = new Map(prog.map((p) => [p.key, p.doneAt]));
  state.flags = new Map(await Promise.all([...state.subjects.keys()].map(async (sid) => [sid, (await db.meta(`flags:${sid}`)) || {}])));
}

async function getDoc(bookId) {
  if (state.docs.has(bookId)) return state.docs.get(bookId);
  const book = await db.get('books', bookId);
  if (!book) throw new Error('The PDF for this subject is missing. Import it again from Settings.');
  const doc = await openPdf(book.pdf);
  state.docs.set(bookId, doc);
  return doc;
}

// ---------- progress helpers ----------
const isDone = (sid, itemId) => state.progress.has(pkey(sid, itemId));
async function setDone(sid, itemId, done) {
  const key = pkey(sid, itemId);
  if (done) {
    const doneAt = new Date().toISOString();
    state.progress.set(key, doneAt);
    await db.put('progress', { key, subjectId: sid, itemId, doneAt, day: today() });
  } else {
    state.progress.delete(key);
    await db.del('progress', key);
  }
}
function countDone(sid, items) {
  let d = 0;
  for (const it of items) if (isDone(sid, it.id)) d++;
  return d;
}
const itemsOfNode = (node) => node.items;
const itemsOfSection = (s) => [...s.items, ...s.subsections.flatMap((x) => x.items)];
const itemsOfModule = (m) => m.sections.flatMap(itemsOfSection);
const itemsOfSubject = (rec) => rec.flat.map((f) => f.item);

function pct(done, total) { return total ? Math.round((done / total) * 100) : 0; }
function bar(done, total) {
  return `<div class="bar" role="progressbar" aria-valuenow="${pct(done, total)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct(done, total)}%"></span></div>`;
}
function ring(done, total, size = 64) {
  const r = size / 2 - 6, c = 2 * Math.PI * r, p = total ? done / total : 0;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-bg"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fg" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - p)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle">${pct(done, total)}%</text></svg>`;
}
function countsLine(c) {
  const parts = [];
  if (c.para) parts.push(`${c.para} paras`);
  if (c.example) parts.push(`${c.example} examples`);
  if (c.check) parts.push(`${c.check} checks`);
  if (c.exhibit) parts.push(`${c.exhibit} exhibits`);
  if (c.question) parts.push(`${c.question} questions`);
  return parts.join(' · ');
}

// ---------- routing ----------
const routes = [
  [/^#?\/?$/, viewHome],
  [/^#\/s\/([^/]+)$/, viewSubject],
  [/^#\/s\/([^/]+)\/([^/]+)$/, viewModule],
  [/^#\/r\/([^/]+)\/(.+)$/, viewReader],
  [/^#\/h\/([^/]+)\/([^/]+)$/, viewHighlights],
  [/^#\/b\/([^/?]+)(?:\/([^/?]+))?(?:\?p=(\d+))?$/, viewBook],
  [/^#\/q(?:\/([^/]+))?(?:\/([^/]+))?$/, viewQuestions],
  [/^#\/settings$/, viewSettings],
  [/^#\/search(?:\/(.*))?$/, (q) => viewSearch(q || '')],
  [/^#\/progress$/, viewProgress],
  [/^#\/today$/, () => viewDay(today())],
  [/^#\/today\/([^/]+)\/([^/]+)$/, (sid, mid) => viewDay(today(), sid, mid)],
  [/^#\/day\/(\d{4}-\d{2}-\d{2})$/, (d) => viewDay(d)],
  [/^#\/calendar$/, () => viewCalendar(today().slice(0, 7))],
  [/^#\/calendar\/(\d{4}-\d{2})$/, viewCalendar],
];
let leaveView = null;
let routeSeq = 0; // a newer route() makes older, still-loading views stop before they attach anything
async function route() {
  routeSeq++;
  if (leaveView) { leaveView(); leaveView = null; }
  const h = decodeURIComponent(location.hash || '#/');
  if (!/^#\/[rb]\//.test(h)) state.bookReturn = null; // left the book and its paragraphs: the reader's ← goes to the module again
  for (const [rx, fn] of routes) {
    const m = h.match(rx);
    if (m) {
      try { await fn(...m.slice(1)); } catch (e) { console.error(e); app.innerHTML = shell(`<div class="empty"><h2>Something went wrong</h2><p>${esc(e.message)}</p><p><a href="#/">Back to library</a></p></div>`); }
      return;
    }
  }
  location.hash = '#/';
}
window.addEventListener('hashchange', route);

function shell(inner, { crumbs = [], wide = false } = {}) {
  const crumbHtml = crumbs.length ? `<nav class="crumbs" aria-label="Breadcrumb">${crumbs.map(([t, href]) => href ? `<a href="${href}">${esc(t)}</a>` : `<span>${esc(t)}</span>`).join('<i>/</i>')}</nav>` : '';
  return `<header class="topbar">
      <a class="brand" href="#/"><span class="brand-mark">❦</span><span class="brand-text"> The Study Journal</span></a>
      <nav class="tabs">${[['#/', 'Library', location.hash.length < 3 || location.hash.startsWith('#/s/') || location.hash.startsWith('#/h/')], ['#/today', 'Today', location.hash.startsWith('#/today') || location.hash.startsWith('#/day/')], ['#/calendar', 'Calendar', location.hash.startsWith('#/calendar')], ['#/progress', 'Progress', location.hash === '#/progress'], ['#/settings', 'Settings', location.hash === '#/settings']].map(([h, t, on]) => `<a href="${h}" class="${on ? 'on' : ''}">${t}</a>`).join('')}</nav>
      <a class="mood-btn search-btn ${location.hash.startsWith('#/search') ? 'on' : ''}" href="#/search" aria-label="Search all books" title="Search all books ( / )">⌕<span class="mood-btn-text"> Search</span></a>
      <a class="mood-btn ai-btn" href="${CHATGPT}" target="_blank" rel="noopener" aria-label="Open ChatGPT" title="Open ChatGPT">💬<span class="mood-btn-text"> ChatGPT</span></a>
      <button class="mood-btn" data-mood-open aria-label="Change background mood">✦<span class="mood-btn-text"> Mood</span></button>
    </header>
    <main class="${wide ? 'wide' : ''}">${crumbHtml}${inner}</main>`;
}

// ---------- views ----------
async function viewHome() {
  const subs = [...state.subjects.values()];
  const last = await db.meta('last');
  let cont = '';
  if (last && state.subjects.has(last.sid)) {
    const rec = state.subjects.get(last.sid);
    const next = nextUnread(rec, last.itemId, true);
    if (next) {
      const f = rec.flat[rec.index.get(next.id)];
      cont = `<a class="card continue" href="#/r/${rec.id}/${encodeURIComponent(next.id)}">
        <div class="eyebrow">Continue reading</div>
        <div class="continue-title">${esc(f.item.label)} <span class="muted">· p.${f.item.page + 1}</span></div>
        <div class="muted small">${esc(rec.title)} › LM${f.module.num} ${esc(f.module.title)} › ${esc(f.node.title)}</div>
        <div class="preview">“${esc(f.item.preview)}…”</div>
        <span class="btn primary">Continue →</span></a>`;
    }
  }
  const allItems = subs.flatMap(itemsOfSubject);
  const qByTag = Object.fromEntries(Object.keys(FLAGS).map((k) => [k, 0]));
  for (const r of subs) for (const [id, v] of Object.entries(state.flags.get(r.id) || {})) if (r.index.has(id) && qByTag[v.tag] != null) qByTag[v.tag]++;
  const qTotal = Object.values(qByTag).reduce((a, b) => a + b, 0);
  const doneAll = subs.reduce((n, r) => n + countDone(r.id, itemsOfSubject(r)), 0);
  const doneToday = [...state.progress.values()].filter((d) => localDay(d) === today()).length;
  const t = await dayTotals(today());
  const mins = t.total;

  const cards = subs.map((r) => {
    const items = itemsOfSubject(r);
    const d = countDone(r.id, items);
    return `<a class="card subject" href="#/s/${r.id}">
      ${ring(d, items.length)}
      <div><h3>${esc(r.title)}</h3>
      <div class="muted small">${r.tree.modules.length} learning modules · ${d} of ${items.length} items done</div>
      <div class="muted small">${countsLine(r.tree.counts)}</div></div></a>`;
  }).join('');

  app.innerHTML = shell(`
    <section class="hero">
      <div><h1>Your CFA reading desk</h1><p class="muted">Pick up where you stopped, tick as you go.</p></div>
      <div class="stats">
        <div class="stat"><b>${doneToday}</b><span>done today</span></div>
        <div class="stat"><b>${fmtMin(mins)}</b><span>studied today</span></div>
        <div class="stat"><b>${pct(doneAll, allItems.length)}%</b><span>overall</span></div>
      </div>
    </section>
    ${cont}
    ${qTotal ? `<a class="card qb-home" href="#/q"><b>🚩 My question book</b><span class="muted small">${qTotal} to revisit · ${Object.entries(FLAGS).map(([k, [ic]]) => `${ic} ${qByTag[k]}`).join(' · ')}</span><span class="btn small">Open →</span></a>` : ''}
    <h2 class="section-title">Subjects</h2>
    ${subs.length ? `<div class="grid">${cards}</div>` : `<div class="empty card"><h3>Import your first book</h3><p class="muted">Put your CFA PDFs or CollaNote <b>.cnote</b> exports in <b>On My iPad › a-Shell</b> once. They show up below with an Import button. Everything stays on this iPad.</p>${importButton()}</div>`}
    ${subs.length ? `<div class="import-row">${importButton('Import another book')}</div>` : ''}
  `);
  bindImport();
}

function importButton(label = 'Import a book') {
  return `<div class="ashell-books" data-ashell-books></div>
    <label class="btn file-btn">${esc(label)} from Files…<input type="file" hidden data-import></label>
    <p class="muted small drop-tip">Or drag a book onto this screen from the Files app (open Files next to this app).</p>`;
}

// The names of the imported books, kept in a small list so checking them doesn't load every PDF.
async function bookIndex() {
  let idx = await db.meta('bookIndex');
  if (!Array.isArray(idx)) { idx = await db.pick('books', (b) => ({ id: b.id, title: b.title })); await db.meta('bookIndex', idx); }
  return idx;
}
const setBookIndex = async (fn) => db.meta('bookIndex', fn(await bookIndex()));

// Books sitting in a-Shell's folder, offered by serve.py. This avoids the iPad's file picker entirely.
let abInflight = null;
function aShellBooks() { // one request at a time; a paused a-Shell counts as not answering after 2.5 s
  abInflight ||= aShellBooksNow().finally(() => setTimeout(() => { abInflight = null; }, 300));
  return abInflight;
}
async function aShellBooksNow() {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch('./_books', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
    const list = await r.json();
    return Array.isArray(list) ? list : null;
  } catch { return null; }
}
async function fillAShellBooks(list) {
  const boxes = [...app.querySelectorAll('[data-ashell-books]')];
  if (!boxes.length) return;
  if (list === undefined) list = await aShellBooks();
  const have = new Set((await bookIndex()).map((b) => b.title));
  const fresh = (list || []).filter((b) => !have.has(b.name));
  const again = '<button class="btn small" data-ab-again>Check again</button>';
  const html = list == null
    ? `<p class="muted small"><b>a-Shell isn't answering.</b> Open a-Shell, then come straight back: new books in its folder are imported by themselves. If nothing happens, close a-Shell fully and open it again, or drag the book in from the Files app. ${again}</p>`
    : !list.length
      ? `<p class="muted small">No books in a-Shell's folder yet. In the Files app, select your <b>.cnote</b> or PDF files → <b>Move</b> (or Copy) → <b>On My iPad › a-Shell</b>. ${again}</p>`
      : `<div class="eyebrow">Books in a-Shell's folder</div>${fresh.length > 1 ? `<button class="btn primary ab-all" data-ab-all>Import all ${fresh.length} new books</button>` : ''}<ul class="ab-list">${list.map((b) => `<li><span class="grow"><b>${esc(b.name)}</b> <span class="muted small">${(b.size / 1048576).toFixed(1)} MB</span></span>
          ${have.has(b.name) ? '<span class="small ab-done">✓ imported</span>' : ''}<button class="btn small ${have.has(b.name) ? '' : 'primary'}" data-ab="${esc(b.path)}" data-ab-name="${esc(b.name)}">${have.has(b.name) ? 'Import again' : 'Import'}</button></li>`).join('')}</ul>`;
  for (const box of boxes) {
    if (!box.isConnected) continue;
    box.innerHTML = html;
    box.querySelector('[data-ab-again]')?.addEventListener('click', (e) => { e.target.textContent = 'Checking…'; fillAShellBooks(); });
    box.querySelectorAll('[data-ab]').forEach((btn) => btn.addEventListener('click', () => runImport(aShellSource(btn.dataset.ab, btn.dataset.abName))));
    box.querySelector('[data-ab-all]')?.addEventListener('click', () => importAll(fresh.map((b) => aShellSource(b.path, b.name))));
  }
}
function aShellSource(path, name) {
  return {
    name,
    read: async () => {
      let r;
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 120000); // a-Shell paused mid-way
      try {
        try { r = await fetch(`./_books/${path.split('/').map(encodeURIComponent).join('/')}`, { cache: 'no-store', signal: ctl.signal }); } catch { r = { ok: false }; }
        if (!r.ok) throw Object.assign(new Error('a-Shell could not hand over this file. Open a-Shell (it starts by itself), come straight back and tap Import again, or drag the book in from the Files app.'), { friendly: true });
        return new Uint8Array(await r.arrayBuffer());
      } catch (e) {
        if (e.friendly) throw e;
        throw Object.assign(new Error('a-Shell stopped while handing over this file (iPad paused it). Open a-Shell, come straight back and tap Import again.'), { friendly: true });
      } finally { clearTimeout(t); }
    },
  };
}

// Whenever a-Shell answers (app opened, or coming back from a-Shell), new books in its folder are imported
// straight away, while a-Shell is still awake. A book that couldn't be imported isn't tried again by itself.
let importing = false;
async function checkAShell() {
  const list = await aShellBooks();
  fillAShellBooks(list);
  if (!list?.length || importing || document.querySelector('.modal')) return;
  const have = new Set((await bookIndex()).map((b) => b.title));
  const tried = (await db.meta('autoTried')) || {};
  const fresh = list.filter((b) => !have.has(b.name) && tried[b.name] !== b.size);
  if (!fresh.length) return;
  for (const b of fresh) tried[b.name] = b.size;
  await db.meta('autoTried', tried);
  await importAll(fresh.map((b) => aShellSource(b.path, b.name)), { found: true });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkAShell(); });
window.addEventListener('pageshow', (e) => { if (e.persisted) checkAShell(); });

function bindImport() {
  fillAShellBooks();
  app.querySelectorAll('[data-import]').forEach((inp) => inp.addEventListener('change', async () => {
    const file = inp.files[0];
    inp.value = '';
    if (!file) return;
    const bytes = readFileBytes(file); // start reading at once, while the iPad still holds the file for us
    bytes.catch(() => {});
    await runImport({ name: file.name, read: () => bytes, file });
  }));
}

// Drag a book from the Files app (side by side with this app) onto any screen to import it.
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; document.body.classList.add('drop-on'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop-on'); });
document.addEventListener('drop', (e) => {
  document.body.classList.remove('drop-on');
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  if (importing || document.querySelector('.modal')) return;
  if (files.length === 1) {
    const bytes = readFileBytes(files[0]); bytes.catch(() => {});
    runImport({ name: files[0].name, read: () => bytes, file: files[0] });
  } else importAll(files.map((f) => ({ name: f.name, read: () => readFileBytes(f), file: f })));
});

// Reads a picked or dropped file. The iPad sometimes refuses one way (often for a file still in iCloud,
// Drive or OneDrive), so three ways are tried, then it explains what to do instead of a bare error.
async function readFileBytes(file) {
  const errs = [];
  try { return new Uint8Array(await file.arrayBuffer()); } catch (e) { errs.push(e); }
  try { // in pieces
    const out = new Uint8Array(file.size), step = 4 << 20;
    for (let o = 0; o < file.size; o += step) out.set(new Uint8Array(await file.slice(o, o + step).arrayBuffer()), o);
    return out;
  } catch (e) { errs.push(e); }
  try {
    return await new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(new Uint8Array(r.result)); r.onerror = () => fail(r.error); r.readAsArrayBuffer(file); });
  } catch (e) { errs.push(e); }
  const err = new Error(`The iPad wouldn't hand this file over (${errs.map((x) => x?.name || 'read error').join(', ')}). Two other ways: drag the file onto this app from the Files app, or move it into On My iPad › a-Shell and open a-Shell once; the app then imports it by itself.`);
  err.friendly = true; throw err;
}

// Imports one book and saves it. Throws on failure. Returns the ids of the subjects it held.
async function importOne(src, setP) {
  let raw = await src.read();
  const pdfBytes = extractPdf(raw);
  raw = null; // a .cnote zip can be large; only the PDF inside is kept
  setP(0.02, 'Finding learning modules, paragraphs and examples…');
  const doc = await openPdf(pdfBytes);
  try {
    const result = await importBook(doc, { onProgress: (p) => setP(p) });
    const bookId = `book-${slug(result.subjects.map((s) => s.title).join('-'))}`;
    await db.put('books', { id: bookId, title: src.name, pdf: pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength), importedAt: new Date().toISOString(), pageSize: result.pageSize });
    state.docs.delete(bookId);
    await setBookIndex((idx) => [...idx.filter((b) => b.title !== src.name), { id: bookId, title: src.name }]); // every file name a book came from
    const ids = [];
    for (const tree of result.subjects) {
      const id = slug(tree.title);
      await db.put('origs', { id, tree });
      applyOps(tree, (await db.meta(`edits:${id}`)) || []);
      await db.put('subjects', { id, bookId, title: tree.title, tree, importedAt: new Date().toISOString() });
      ids.push(id);
    }
    return ids;
  } finally { doc.destroy?.(); }
}

async function runImport(src) {
  if (importing) return;
  importing = true;
  try { await runImportNow(src); } finally { importing = false; }
}
async function runImportNow(src) {
  const file = src.file || { name: src.name, size: '', type: '' };
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<div class="modal-card"><h3>Importing ${esc(file.name)}</h3><p class="muted small" data-msg>Reading the file…</p>${bar(0, 1)}</div>`;
  document.body.appendChild(overlay);
  const setP = (p, msg) => { overlay.querySelector('.bar span').style.width = `${Math.round(p * 100)}%`; if (msg) overlay.querySelector('[data-msg]').textContent = msg; };
  try {
    const ids = await importOne(src, setP);
    await askPersistence();
    await loadAll();
    overlay.remove();
    if (location.hash === `#/s/${ids[0]}`) route(); else location.hash = `#/s/${ids[0]}`;
  } catch (e) {
    console.error(e);
    const detail = e.friendly ? '' : `<p class="muted small">Details for Claude: ${esc(e.name || 'Error')} · step: ${esc(overlay.querySelector('[data-msg]')?.textContent || '')} · ${esc(String(file.size))} bytes · ${esc(file.type || 'no type')}</p>`;
    overlay.querySelector('.modal-card').innerHTML = `<h3>Couldn't import this file</h3><p>${esc(e.message)}</p>${detail}<button class="btn" data-close>Close</button>`;
    overlay.querySelector('[data-close]').onclick = () => overlay.remove();
  }
}

// Imports several books one after another. One bad file doesn't stop the rest.
async function importAll(srcs, opts = {}) {
  if (importing) return;
  importing = true;
  try { await importAllNow(srcs, opts); } finally { importing = false; }
}
async function importAllNow(srcs, { found = false } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<div class="modal-card"><h3 data-head>${found ? `Found ${srcs.length === 1 ? 'a new book' : `${srcs.length} new books`} in a-Shell's folder` : `Importing ${srcs.length} books`}</h3><p class="small" data-name></p><p class="muted small" data-msg>Starting…</p>${bar(0, 1)}<p class="muted small">Keep a-Shell open until this finishes.</p></div>`;
  document.body.appendChild(overlay);
  const ok = [], failed = [];
  for (let k = 0; k < srcs.length; k++) {
    overlay.querySelector('[data-name]').innerHTML = `Book ${k + 1} of ${srcs.length}: <b>${esc(srcs[k].name)}</b>`;
    const setP = (p, msg) => { overlay.querySelector('.bar span').style.width = `${Math.round(((k + p) / srcs.length) * 100)}%`; if (msg) overlay.querySelector('[data-msg]').textContent = msg; };
    try { await importOne(srcs[k], setP); ok.push(srcs[k].name); } catch (e) { console.error(e); failed.push([srcs[k].name, e.message]); }
  }
  await askPersistence();
  await loadAll();
  overlay.querySelector('.modal-card').innerHTML = `<h3>${ok.length} of ${srcs.length} books imported</h3>
    ${ok.length ? `<p class="small">${ok.map(esc).join(' · ')}</p>` : ''}
    ${failed.length ? `<p><b>Couldn't import:</b></p><ul class="small">${failed.map(([n, m]) => `<li><b>${esc(n)}</b>: ${esc(m)}</li>`).join('')}</ul>` : ''}
    <button class="btn primary" data-close>Done</button>`;
  overlay.querySelector('[data-close]').onclick = () => { overlay.remove(); location.hash = '#/'; route(); };
}

// ---------- OneNote links ----------
// One link per subject (a OneNote section), per module (a page) and, if you like, per part of a module.
// The reader opens the closest one: part → module → subject.
const noteKey = (...parts) => `onenote:${parts.filter(Boolean).join('/')}`;
const NOTE_LEVELS = { section: 'This part', module: 'This module', subject: 'Whole subject' };
async function noteLinks(sid, mid, secId) {
  return {
    section: secId ? await db.meta(noteKey(sid, mid, secId)) : null,
    module: mid ? await db.meta(noteKey(sid, mid)) : null,
    subject: await db.meta(noteKey(sid)),
  };
}
const closestNote = (l) => (l.section && { url: l.section, level: 'section' }) || (l.module && { url: l.module, level: 'module' }) || (l.subject && { url: l.subject, level: 'subject' }) || null;
const noteAnchor = (url, label, cls = 'btn') => `<a class="${cls}" href="${esc(url)}" ${/^https?:/i.test(url) ? 'target="_blank" rel="noopener"' : ''}>${label}</a>`;

// The box where you paste a OneNote link. `levels` = which of section/module/subject can be chosen.
async function editNoteLink({ sid, module, section, level }) {
  const rec = state.subjects.get(sid);
  const links = await noteLinks(sid, module?.id, section?.id);
  const names = { section: section && `“${section.title}”`, module: module && `LM${module.num} ${module.title}`, subject: rec.title };
  const levels = ['section', 'module', 'subject'].filter((l) => names[l]);
  let cur = level && levels.includes(level) ? level : levels[0];
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  const how = (l) => l === 'subject'
    ? 'In OneNote, long-press this subject’s <b>section</b> in the section list → <b>Copy Link to Section</b>.'
    : 'In OneNote, long-press the <b>page</b> in the page list (or open it and tap <b>⋯</b>) → <b>Copy Link to Page</b>.';
  const draw = () => {
    overlay.innerHTML = `<div class="modal-card notes-card"><h3>📓 Link my OneNote notes</h3>
      ${levels.length > 1 ? `<div class="seg" role="radiogroup">${levels.map((l) => `<button class="${l === cur ? 'on' : ''}" data-level="${l}" role="radio" aria-checked="${l === cur}">${NOTE_LEVELS[l]}${links[l] ? ' ✓' : ''}</button>`).join('')}</div>` : ''}
      <p class="small"><b>${esc(names[cur])}</b></p>
      <p class="muted small">${how(cur)} Then paste it here.</p>
      <input type="url" data-url placeholder="Paste the OneNote link" value="${esc(links[cur] || '')}">
      <div class="row notes-actions"><button class="btn primary" data-save>Save</button>${links[cur] ? `<button class="btn danger" data-clear>Remove</button>` : ''}<button class="btn" data-close>Cancel</button></div>
    </div>`;
    overlay.querySelector('[data-url]').focus();
  };
  draw();
  document.body.appendChild(overlay);
  const close = (changed) => { overlay.remove(); document.removeEventListener('keydown', onKey); if (changed) route(); };
  const onKey = (e) => { if (e.key === 'Escape') close(false); };
  document.addEventListener('keydown', onKey);
  const key = (l) => l === 'subject' ? noteKey(sid) : l === 'module' ? noteKey(sid, module.id) : noteKey(sid, module.id, section.id);
  overlay.addEventListener('click', async (e) => {
    if (e.target === overlay || e.target.closest('[data-close]')) return close(false);
    const lv = e.target.closest('[data-level]');
    if (lv) { cur = lv.dataset.level; return draw(); }
    if (e.target.closest('[data-clear]')) { await db.del('meta', key(cur)); return close(true); }
    if (e.target.closest('[data-save]')) {
      const url = overlay.querySelector('[data-url]').value.trim();
      if (!/^(https?:|onenote:|ms-onenote:)/i.test(url)) { alert('That doesn\'t look like a OneNote link. In OneNote use Copy Link to Page (or Copy Link to Section), then paste.'); return; }
      await db.meta(key(cur), url);
      return close(true);
    }
  });
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-url]')) overlay.querySelector('[data-save]').click(); });
}

async function viewSubject(sid) {
  const rec = state.subjects.get(sid);
  if (!rec) { location.hash = '#/'; return; }
  const rows = rec.tree.modules.map((m) => {
    const items = itemsOfModule(m);
    const d = countDone(sid, items);
    return `<a class="card row-card" href="#/s/${sid}/${m.id}">
      <div class="lm-num">LM ${m.num}</div>
      <div class="grow"><h3>${esc(m.title)}</h3><div class="muted small">${countsLine(m.counts)} · p.${m.page + 1}</div>${bar(d, items.length)}</div>
      <div class="pct">${pct(d, items.length)}%</div></a>`;
  }).join('');
  const subjLink = await db.meta(noteKey(sid));
  const modLinks = await Promise.all(rec.tree.modules.map((m) => db.meta(noteKey(sid, m.id))));
  const linked = modLinks.filter(Boolean).length + (subjLink ? 1 : 0);
  const noteRow = (label, url, attrs) => `<li><span class="grow">${label}</span>${url ? noteAnchor(url, 'Open ↗', 'btn small') : '<span class="muted small">not linked</span>'}<button class="btn small" ${attrs}>${url ? 'Change' : 'Link'}</button></li>`;
  app.innerHTML = shell(`<div class="module-head"><div><h1>${esc(rec.title)}</h1><p class="muted">${countsLine(rec.tree.counts)}</p></div>
      <div class="module-actions"><a class="btn primary" href="#/b/${sid}" title="Scroll the whole book with all your highlights, pen marks and notes">📖 Read as a book</a><a class="btn" href="#/q/${sid}">🚩 Question book${flagCount(sid) ? ` (${flagCount(sid)})` : ''}</a>${subjLink ? noteAnchor(subjLink, '📓 Open my notes ↗') : ''}</div></div>
    <div class="list">${rows}</div>
    <details class="card notes-links" ${!linked || state.notesOpen === sid ? 'open' : ''}><summary><h3>📓 My OneNote notes</h3><span class="muted small">${linked} of ${rec.tree.modules.length + 1} linked</span></summary>
      <p class="muted small">Link each module’s OneNote page once. Then <b>📓 My notes</b> shows on the module and inside the reader, so one tap takes you from any paragraph to your notes. You can also link a single part from inside the reader.</p>
      <ul class="plain notes-list">${noteRow(`<b>Whole subject</b> <span class="muted small">(your OneNote section for ${esc(rec.title)})</span>`, subjLink, 'data-note-level="subject"')}
      ${rec.tree.modules.map((m, i) => noteRow(`LM${m.num} ${esc(m.title)}`, modLinks[i], `data-note-level="module" data-note-mid="${m.id}"`)).join('')}</ul>
    </details>`, { crumbs: [['Library', '#/'], [rec.title]] });
  app.querySelector('.notes-links').addEventListener('toggle', (e) => { state.notesOpen = e.target.open ? sid : null; });
  app.querySelectorAll('[data-note-level]').forEach((b) => b.addEventListener('click', () => editNoteLink({
    sid, level: b.dataset.noteLevel, module: rec.tree.modules.find((m) => m.id === b.dataset.noteMid),
  })));
}

function itemRow(sid, it, next) {
  const done = isDone(sid, it.id);
  return `<li class="item ${done ? 'done' : ''} kind-${it.kind}">
    <button class="check" data-toggle="${esc(it.id)}" aria-pressed="${done}" aria-label="Mark ${esc(it.label)} as ${done ? 'not done' : 'done'}">${done ? '✓' : ''}</button>
    <a class="item-link" href="#/r/${sid}/${encodeURIComponent(it.id)}">
      <span class="item-label">${esc(it.label)}${flagBadge(flagOf(sid, it.id))}</span>
      <span class="item-preview">${esc(it.preview)}</span>
      <span class="item-page">p.${it.page + 1}</span>
    </a>${state.editMode && next ? `<button class="btn small join-btn" data-join="${esc(it.id)}" data-join-next="${esc(next.id)}" title="Join ${esc(it.label)} with the item below">Join ↓</button>` : ''}</li>`;
}

function nodeBlock(sid, node, depth, noteUrl) {
  const items = depth === 0 ? itemsOfSection(node) : itemsOfNode(node);
  const d = countDone(sid, items);
  const own = node.items.length ? `<ul class="items">${node.items.map((it, i) => itemRow(sid, it, node.items[i + 1])).join('')}</ul>` : '';
  const subs = depth === 0 ? node.subsections.map((ss) => nodeBlock(sid, ss, 1)).join('') : '';
  const tag = depth === 0 ? 'h3' : 'h4';
  return `<details class="node depth-${depth}" ${depth === 0 && d < items.length ? 'open' : ''} ${depth === 1 ? 'open' : ''}>
    <summary><${tag}>${esc(node.title)}</${tag}>${noteUrl ? noteAnchor(noteUrl, '📓', 'note-dot') : ''}<span class="muted small">${d}/${items.length}</span>${bar(d, items.length)}</summary>
    ${node.los?.length ? `<p class="los">${esc(node.los.join(' '))}</p>` : ''}
    ${own}${subs}</details>`;
}

async function viewModule(sid, mid) {
  const rec = state.subjects.get(sid);
  const m = rec?.tree.modules.find((x) => x.id === mid);
  if (!m) { location.hash = '#/'; return; }
  const items = itemsOfModule(m);
  const d = countDone(sid, items);
  const firstOpen = items.find((it) => !isDone(sid, it.id)) || items[0];
  const hl = (await db.all('highlights')).filter((h) => h.key.startsWith(`${sid}/${mid}.`) && hasInk(h)).length;
  const links = await noteLinks(sid, mid);
  const noteUrl = links.module || links.subject;
  const secLinks = new Map();
  for (const s of m.sections) { const u = await db.meta(noteKey(sid, mid, s.id)); if (u) secLinks.set(s.id, u); }
  const edits = ((await db.meta(`edits:${sid}`)) || []).length;
  const vids = (await db.all('videos')).filter((v) => v.subject === rec.title && v.moduleId === mid);
  const vidMin = vids.reduce((n, v) => n + (+v.minutes || 0), 0);
  app.innerHTML = shell(`
    <div class="module-head">
      <div><div class="eyebrow">Learning Module ${m.num}</div><h1>${esc(m.title)}</h1>
      <p class="muted">${countsLine(m.counts)} · ${d} of ${items.length} done</p></div>
      <div class="module-actions">
        ${firstOpen ? `<a class="btn primary" href="#/r/${sid}/${encodeURIComponent(firstOpen.id)}">${d ? 'Continue' : 'Start reading'} →</a>` : ''}
        <a class="btn" href="#/b/${sid}/${mid}" title="This module as the book, with all your highlights, pen marks and notes">📖 Book view</a>
        <a class="btn" href="#/q/${sid}/${mid}" title="Questions you tagged to revisit">🚩 Question book${flagCount(sid, mid) ? ` (${flagCount(sid, mid)})` : ''}</a>
        <a class="btn" href="#/h/${sid}/${mid}">My highlights &amp; writing${hl ? ` (${hl})` : ''}</a>
        ${noteUrl ? `${noteAnchor(noteUrl, links.module ? '📓 Open my notes ↗' : '📓 Subject notes ↗')}<button class="btn small" data-onenote title="Change OneNote link">✎</button>`
          : `<button class="btn" data-onenote>📓 Link my OneNote page</button>`}
        <a class="btn" href="#/today/${sid}/${mid}">+ Log video</a>
        <button class="btn ${state.editMode ? 'primary' : ''}" data-edit-mode aria-pressed="${state.editMode}">${state.editMode ? 'Done editing' : 'Edit splits'}</button>
      </div>
    </div>
    ${state.editMode ? `<div class="card edit-hint"><b>Edit mode.</b> <span class="muted small">Tap <b>Join ↓</b> to make an item and the one below it a single item.
      To split one, open it and tap <b>✂ Split</b>, then tap the line where the new item should start. Your edits are kept if you import the book again.</span>
      ${edits ? `<button class="btn small" data-undo-edit>Undo last edit (${edits} made)</button>` : ''}</div>` : ''}
    <p class="muted small module-meta">Videos for this module: ${vids.length ? `${vids.length} logged · ${fmtMin(vidMin)}` : 'none logged yet'}</p>
    ${bar(d, items.length)}
    <div class="tree">${m.sections.map((s) => nodeBlock(sid, s, 0, secLinks.get(s.id))).join('')}</div>
  `, { crumbs: [['Library', '#/'], [rec.title, `#/s/${sid}`], [`LM ${m.num}`]] });

  app.querySelectorAll('[data-onenote]').forEach((b) => b.addEventListener('click', () => editNoteLink({ sid, module: m, level: 'module' })));

  app.querySelector('[data-edit-mode]').addEventListener('click', () => { state.editMode = !state.editMode; route(); });
  app.querySelector('[data-undo-edit]')?.addEventListener('click', async () => { if (confirm('Undo your last join or split?')) { await undoEdit(sid); route(); } });
  app.querySelector('.tree').addEventListener('click', async (e) => {
    const j = e.target.closest('[data-join]');
    if (j) {
      e.preventDefault();
      const keepOpen = [...app.querySelectorAll('details.node')].map((d) => d.open);
      if (await doEdit(sid, { type: 'merge', a: j.dataset.join, b: j.dataset.joinNext })) {
        await route();
        app.querySelectorAll('details.node').forEach((d, i) => { if (keepOpen[i] != null) d.open = keepOpen[i]; });
      }
      return;
    }
    const b = e.target.closest('[data-toggle]');
    if (!b) return;
    e.preventDefault();
    const id = b.dataset.toggle;
    await setDone(sid, id, !isDone(sid, id));
    const li = b.closest('.item');
    const done = isDone(sid, id);
    li.classList.toggle('done', done);
    b.textContent = done ? '✓' : '';
    b.setAttribute('aria-pressed', done);
  });
}

function nextUnread(rec, fromId, includeSelf = false) {
  const start = rec.index.has(fromId) ? rec.index.get(fromId) : 0;
  for (let i = start + (includeSelf ? 0 : 1); i < rec.flat.length; i++) if (!isDone(rec.id, rec.flat[i].item.id)) return rec.flat[i].item;
  return null;
}

// ---------- reader ----------
async function viewReader(sid, itemId) {
  const seq = routeSeq;
  const rec = state.subjects.get(sid);
  if (!rec || !rec.index.has(itemId)) { location.hash = sid ? `#/s/${sid}` : '#/'; return; }
  const pos = rec.index.get(itemId);
  const f = rec.flat[pos];
  const it = f.item;
  const siblings = f.node.items;
  const nth = siblings.indexOf(it) + 1;
  await db.meta('last', { sid, itemId });

  const prev = rec.flat[pos - 1]?.item, next = rec.flat[pos + 1]?.item;
  const done = isDone(sid, it.id);
  const splitting = state.editMode && state.splitItem === it.id;
  const note = closestNote(await noteLinks(sid, f.module.id, f.section.id));
  if (seq !== routeSeq) return;
  document.body.classList.add('reading');
  const fromBook = state.bookReturn?.startsWith(`#/b/${sid}`);
  app.innerHTML = `
    <div class="reader-head"><header class="reader-top">
      ${fromBook ? `<a class="icon-btn" href="${esc(state.bookReturn)}" aria-label="Back to the book" title="Back to the book">←📖</a>` : `<a class="icon-btn" href="#/s/${sid}/${f.module.id}" aria-label="Back to module">←</a>`}
      <div class="reader-where">
        <div class="small muted">LM${f.module.num} › ${esc(f.section.title)}${f.node !== f.section ? ` › ${esc(f.node.title)}` : ''}</div>
        <div class="reader-title">${esc(it.label)} <span class="muted">· ${nth} of ${siblings.length} · p.${it.page + 1}</span></div>
      </div>
      ${state.editMode && it.lineBoxes.length > 1 ? `<button class="btn small ${splitting ? 'primary' : ''}" data-split-toggle title="Split this item in two">✂ Split</button>` : ''}
      <button class="btn small flag-btn ${flagOf(sid, it.id) ? 'on' : ''}" data-flag-btn title="Keep this in your question book: got it wrong, tricky, tough, revisit (F)">${flagOf(sid, it.id) ? FLAGS[flagOf(sid, it.id)][0] : '🚩'}<span class="btn-text"> ${flagOf(sid, it.id) ? FLAGS[flagOf(sid, it.id)][1] : 'Revisit'}</span></button>
      <div class="notes-tools">${note ? `${noteAnchor(note.url, '📓<span class="btn-text"> My notes</span>', 'btn small notes-btn')}<button class="icon-btn small-icon" data-notes-edit title="Change which OneNote page opens here" aria-label="Change notes link">✎</button>`
        : `<button class="btn small" data-notes-edit title="Link your OneNote notes">📓<span class="btn-text"> Link notes</span></button>`}</div>
    </header>
    <div class="ink-bar" role="toolbar" aria-label="Pen tools">
      ${[['none', '👆', 'Read', 'Read and scroll (Esc)'], ['highlight', '🖍️', 'Highlight', 'Highlighter (H)'], ['pen', '✏️', 'Pen', 'Pen: write on the page (P)'], ['eraser', '🧽', 'Eraser', 'Eraser (E)']]
        .map(([t, ic, lb, tip]) => `<button class="tool ${state.tool === t ? 'on' : ''}" data-tool="${t}" title="${tip}" aria-pressed="${state.tool === t}">${ic}<span class="tool-text"> ${lb}</span></button>`).join('')}
      <span class="ink-colors" data-colors></span>
      <span class="ink-gap"></span>
      <a class="tool ask-tool" data-ask href="${CHATGPT}" target="_blank" rel="noopener" title="Open ChatGPT with this paragraph and a request to explain it">💬<span class="tool-text"> Ask ChatGPT</span></a>
      <button class="tool" data-copy title="Copy this paragraph's text, e.g. to ask ChatGPT about it (C)">📋<span class="tool-text"> Copy</span></button>
      <a class="tool" href="#/b/${sid}/${f.module.id}?p=${it.page}" title="See this module as the book, with all your highlights (B)">📖<span class="tool-text"> Book</span></a>
      <button class="tool ${state.readView === 'page' ? 'on' : ''}" data-view-toggle aria-pressed="${state.readView === 'page'}" title="${state.readView === 'page' ? 'Showing the whole book page. Tap to see just this paragraph.' : 'Showing just this paragraph. Tap to see the whole book page.'}">📄<span class="tool-text"> Whole page</span></button>
      <button class="tool" data-undo title="Undo (⌘Z)" disabled>↶<span class="tool-text"> Undo</span></button>
      <button class="tool" data-pad-toggle title="A lined space under this paragraph for your own writing">✍️<span class="tool-text"> Writing space</span></button>
    </div></div>
    <main class="reader-body">${splitting ? '<p class="split-hint">Tap the line where the <b>new</b> item should start.</p>' : ''}<div class="page-crops ${state.readView === 'page' ? 'whole' : ''}" data-crops><div class="loading">Opening page ${it.page + 1}…</div></div>
      ${it.solution ? `<div class="solution-wrap"><button class="btn" data-solution>Show solution</button><div class="page-crops" data-sol hidden></div></div>` : ''}
      <section class="pad-box" data-pad-box hidden></section>
    </main>
    <footer class="reader-bar">
      <button class="btn" data-go="${prev ? esc(prev.id) : ''}" ${prev ? '' : 'disabled'}>◀ Prev</button>
      <button class="btn primary big" data-done>${done ? '✓ Done · Next' : 'Mark done & next'} <kbd>Space</kbd></button>
      <button class="btn" data-go="${next ? esc(next.id) : ''}" ${next ? '' : 'disabled'}>Next ▶</button>
    </footer>`;
  const wholePage = state.readView === 'page';
  const pagesShown = [...new Set(it.regions.map((r) => r.page))];
  const keepPlace = wholePage && state.lastPage?.sid === sid && state.lastPage.page === pagesShown[0];
  if (keepPlace) { app.querySelector('[data-crops]').style.minHeight = `${state.lastPage.h}px`; window.scrollTo(0, state.lastPage.scrollY); }

  const doc = await getDoc(rec.bookId);
  const marksRec = (await db.get('highlights', pkey(sid, it.id))) || { key: pkey(sid, it.id), marks: [] };
  if (seq !== routeSeq) return; // another page was opened meanwhile
  const crops = app.querySelector('[data-crops]');
  // ----- pen tools -----
  const undoBtn = app.querySelector('[data-undo]');
  inkEnv.onChange = () => { undoBtn.disabled = !canUndo(marksRec); };
  const setTool = (t) => {
    state.tool = t;
    app.querySelectorAll('[data-tool]').forEach((b) => { b.classList.toggle('on', b.dataset.tool === t); b.setAttribute('aria-pressed', b.dataset.tool === t); });
    document.body.classList.toggle('tool-on', t !== 'none');
    document.body.classList.toggle('finger-draw', t !== 'none' && !state.sawPencil);
    document.body.dataset.tool = t;
    const cols = t === 'highlight' ? Object.keys(HL_COLORS).map((c) => `<button class="swatch sw-${c} ${state.highlightColor === c ? 'on' : ''}" data-color="${c}" aria-label="${c} highlighter"></button>`)
      : t === 'pen' ? Object.keys(PEN_COLORS).map((c) => `<button class="swatch pen-${c} ${state.penColor === c ? 'on' : ''}" data-pen="${c}" aria-label="${c} pen"></button>`) : [];
    app.querySelector('[data-colors]').innerHTML = cols.join('');
  };
  setTool(state.tool);
  app.querySelector('.ink-bar').addEventListener('click', async (e) => {
    const t = e.target.closest('button[data-tool]');
    if (t) return setTool(t.dataset.tool === state.tool && t.dataset.tool !== 'none' ? 'none' : t.dataset.tool);
    const c = e.target.closest('[data-color]');
    if (c) { state.highlightColor = c.dataset.color; return setTool('highlight'); }
    const pc = e.target.closest('[data-pen]');
    if (pc) { state.penColor = pc.dataset.pen; return setTool('pen'); }
    if (e.target.closest('[data-undo]')) { await inkUndo(marksRec, inkEnv); inkEnv.onChange(); return; }
    if (e.target.closest('[data-pad-toggle]')) togglePad();
    if (e.target.closest('[data-copy]')) openCopy({ doc, rec, f, it });
    if (e.target.closest('[data-ask]') && askQ) writeClip(askQ); // copied too, so pasting works if ChatGPT doesn't fill it in
    if (e.target.closest('[data-view-toggle]')) {
      state.readView = state.readView === 'page' ? 'cut' : 'page';
      localStorage.setItem('study-journal-view', state.readView);
      state.lastPage = null; route();
    }
  });
  // Ask ChatGPT: the link carries this paragraph and the question, ready as soon as the text is read
  let askQ = '';
  itemText(doc, it).then((t) => {
    if (!t || seq !== routeSeq) return;
    askQ = askPrompt(t, `${rec.title}, LM${f.module.num} ${f.module.title} › ${f.section.title}`);
    app.querySelector('[data-ask]').href = `${CHATGPT}?q=${encodeURIComponent(askQ.slice(0, 6000))}`;
  }).catch(() => {});
  const padBox = app.querySelector('[data-pad-box]');
  let unmountPad = null;
  const togglePad = (show = padBox.hidden) => {
    padBox.hidden = !show;
    app.querySelector('[data-pad-toggle]').classList.toggle('on', show);
    if (show && !unmountPad) unmountPad = mountPad(padBox, marksRec, inkEnv);
    if (show) padBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  if (marksRec.pad?.strokes?.length) { padBox.hidden = false; app.querySelector('[data-pad-toggle]').classList.add('on'); unmountPad = mountPad(padBox, marksRec, inkEnv); }
  if (wholePage) {
    if (!(await drawWholePages(crops, doc, rec, it, marksRec, seq))) return;
    placeBox(crops, keepPlace ? state.lastPage : null);
  } else await drawCrops(crops, doc, rec.bookId, it.regions, it, marksRec, rec.tree.columns);
  crops.style.minHeight = '';

  const go = (id) => { if (id) location.hash = `#/r/${sid}/${encodeURIComponent(id)}`; };
  const flagBtn = app.querySelector('[data-flag-btn]');
  const pickFlag = () => openFlagPicker(sid, it, flagBtn, (t) => {
    flagBtn.classList.toggle('on', !!t);
    flagBtn.innerHTML = `${t ? FLAGS[t][0] : '🚩'}<span class="btn-text"> ${t ? FLAGS[t][1] : 'Revisit'}</span>`;
  });
  flagBtn.addEventListener('click', pickFlag);
  app.querySelector('[data-notes-edit]').addEventListener('click', () => editNoteLink({ sid, module: f.module, section: f.section, level: note?.level || 'module' }));
  app.querySelector('[data-split-toggle]')?.addEventListener('click', () => { state.splitItem = splitting ? null : it.id; route(); });
  document.body.classList.toggle('splitting', splitting);
  if (splitting) {
    crops.addEventListener('click', async (e) => {
      const wrap = e.target.closest('.crop');
      if (!wrap?._toPage) return;
      const p = wrap._toPage(e);
      // first line box whose top is at or below the tap = where the new item starts
      let at = it.lineBoxes.findIndex((b) => b[0] === p.page && b[2] >= p.y);
      if (at < 0) return;
      if (at === 0) { alert('That is the first line. Tap a line further down to split there.'); return; }
      if (!confirm('Start a new item at this line?')) return;
      const preview = await textOfLines(doc, it.lineBoxes.slice(at, at + 2));
      const newId = `${it.id}.x${Date.now().toString(36)}`;
      if (await doEdit(sid, { type: 'split', id: it.id, at, newId, preview })) { state.splitItem = null; route(); }
    });
  }
  if (wholePage && !splitting) {
    let down = null;
    crops.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; });
    crops.addEventListener('click', (e) => {
      const wrap = e.target.closest('.crop');
      if (!wrap?._toPage || !down || state.tool !== 'none') return;
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8 || Date.now() - down.t > 600) return;
      const p = wrap._toPage(e);
      const hit = wrap._paras.find((q) => q.item !== it && p.y >= q.y0 - 3 && p.y <= q.y1 + 3 && p.x >= q.x0 - 10 && p.x <= q.x1 + 10);
      if (hit) go(hit.item.id);
    });
  }
  const markAndNext = async () => {
    await setDone(sid, it.id, true);
    const n = nextUnread(rec, it.id) || next;
    if (n) go(n.id); else location.hash = `#/s/${sid}/${f.module.id}`;
  };
  app.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
  app.querySelector('[data-done]').addEventListener('click', markAndNext);
  const solBtn = app.querySelector('[data-solution]');
  if (solBtn) solBtn.addEventListener('click', async () => {
    const box = app.querySelector('[data-sol]');
    box.hidden = !box.hidden;
    solBtn.textContent = box.hidden ? 'Show solution' : 'Hide solution';
    if (!box.hidden && !box.childElementCount) await drawCrops(box, doc, rec.bookId, it.solution, null, null, rec.tree.columns);
  });

  const onKey = (e) => {
    if (e.target.closest('input, textarea') || document.querySelector('.modal')) return;
    if (e.code === 'Space') { e.preventDefault(); markAndNext(); }
    else if (e.key === 'ArrowRight') go(next?.id);
    else if (e.key === 'ArrowLeft') go(prev?.id);
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); app.querySelector('[data-undo]').click(); }
    else if (e.key === 'h' || e.key === 'H') setTool(state.tool === 'highlight' ? 'none' : 'highlight');
    else if (e.key === 'p' || e.key === 'P') setTool(state.tool === 'pen' ? 'none' : 'pen');
    else if (e.key === 'e' || e.key === 'E') setTool(state.tool === 'eraser' ? 'none' : 'eraser');
    else if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !document.querySelector('.copy-card')) openCopy({ doc, rec, f, it });
    else if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey) pickFlag();
    else if ((e.key === 'b' || e.key === 'B') && !e.metaKey && !e.ctrlKey) location.hash = `#/b/${sid}/${f.module.id}?p=${it.page}`;
    else if (e.key === 'Escape') location.hash = fromBook ? state.bookReturn : `#/s/${sid}/${f.module.id}`;
  };
  document.addEventListener('keydown', onKey);
  const stopTimer = startReadingTimer(sid);
  leaveView = () => {
    if (wholePage) {
      const box = crops.querySelector('.para-box'), wrap = box?.parentElement;
      state.lastPage = box && wrap.isConnected ? { sid, page: pagesShown[0], scrollY: window.scrollY, h: crops.offsetHeight,
        box: { left: box.offsetLeft, top: box.offsetTop, width: box.offsetWidth, height: box.offsetHeight } } : null;
      // free the big drawing layers now (iPad Safari has a tight limit on canvas memory)
      crops.querySelectorAll('canvas.hl-layer, canvas.ink-layer').forEach((c) => { c.width = 0; c.height = 0; });
    }
    document.removeEventListener('keydown', onKey); document.body.classList.remove('reading', 'tool-on', 'finger-draw', 'splitting'); delete document.body.dataset.tool; unmountPad?.(); inkEnv.onChange = null; stopTimer(); document.querySelector('.flag-pop')?._close?.(); };
}

// ---------- edit mode (join / split) ----------
const subjectRecord = (rec) => ({ id: rec.id, bookId: rec.bookId, title: rec.title, tree: rec.tree, importedAt: rec.importedAt, order: rec.order });
const origOf = async (rec) => (await db.get('origs', rec.id))?.tree;
async function saveSubject(rec) {
  await db.put('subjects', subjectRecord(rec));
  state.subjects.set(rec.id, indexSubject(rec));
}
async function moveMarks(sid, fromId, toId, test = () => true, movePad = false) {
  const from = await db.get('highlights', pkey(sid, fromId));
  if (!hasInk(from)) return;
  const moving = (from.marks || []).filter(test);
  const movingInk = (from.ink || []).filter((s) => test({ page: s.page, y0: s.pts[0][1] }));
  const padStrokes = movePad ? from.pad?.strokes || [] : [];
  if (!moving.length && !movingInk.length && !padStrokes.length) return;
  const to = (await db.get('highlights', pkey(sid, toId))) || { key: pkey(sid, toId), marks: [] };
  to.marks = [...(to.marks || []), ...moving];
  to.ink = [...(to.ink || []), ...movingInk];
  if (padStrokes.length) { // writing from a joined item goes below the writing already there
    const off = to.pad?.strokes?.length ? to.pad.h : 0;
    to.pad = { h: off + from.pad.h, strokes: [...(to.pad?.strokes || []), ...padStrokes.map((st) => ({ ...st, pts: st.pts.map(([x, y]) => [x, y + off]) }))] };
    from.pad = null;
  }
  from.marks = (from.marks || []).filter((m) => !moving.includes(m));
  from.ink = (from.ink || []).filter((st) => !movingInk.includes(st));
  await db.put('highlights', to); await db.put('highlights', from);
}
async function doEdit(sid, op) {
  const rec = state.subjects.get(sid);
  if (!(await db.get('origs', rec.id))) await db.put('origs', { id: rec.id, tree: structuredClone(rec.tree) }); // books imported before edit mode existed
  const res = applyOp(rec.tree, op);
  if (!res) { alert("That edit couldn't be made here."); return false; }
  recount(rec.tree);
  if (op.type === 'merge') {
    await moveMarks(sid, res.removed, res.kept, () => true, true);
    if (isDone(sid, res.removed)) await setDone(sid, res.removed, false);
  } else {
    const { page, y } = res.splitAt;
    await moveMarks(sid, res.kept, res.added, (m) => m.page > page || (m.page === page && m.y0 >= y));
  }
  const ops = (await db.meta(`edits:${sid}`)) || [];
  ops.push(op);
  await db.meta(`edits:${sid}`, ops);
  await saveSubject(rec);
  return true;
}
async function undoEdit(sid) {
  const rec = state.subjects.get(sid);
  const ops = (await db.meta(`edits:${sid}`)) || [];
  const last = ops.pop();
  const orig = await origOf(rec);
  if (!last || !orig) return;
  if (last.type === 'split') {
    await moveMarks(sid, last.newId, last.id, () => true, true);
    if (isDone(sid, last.newId)) await setDone(sid, last.newId, false);
  }
  rec.tree = orig;
  applyOps(rec.tree, ops);
  await db.meta(`edits:${sid}`, ops);
  await saveSubject(rec);
}
// The words on a few lines of the page, for the preview of a newly split item.
async function textOfLines(doc, boxes) {
  try {
    if (!boxes.length) return '';
    const page = await doc.getPage(boxes[0][0] + 1);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const parts = tc.items.map((t) => ({ s: t.str, x: t.transform[4], y: vp.height - t.transform[5] }))
      .filter((t) => t.s.trim() && boxes.some((b) => b[0] === boxes[0][0] && t.y >= b[1] - 2 && t.y <= b[2] + 4 && t.x >= b[3] - 3 && t.x <= b[4] + 3))
      .sort((a, b) => Math.round(a.y) - Math.round(b.y) || a.x - b.x);
    return parts.map((t) => t.s).join(' ').replace(/\s+/g, ' ').trim().slice(0, 90);
  } catch { return ''; }
}

// Draws each region of an item as its own cut-out of the page, with highlights on top.
async function drawCrops(container, doc, bookId, regions, item, marksRec, columns) {
  container.innerHTML = '';
  const maxCss = Math.min(container.clientWidth || 800, 860);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  for (const reg of regions) {
    const page = await doc.getPage(reg.page + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const boxes = item ? item.lineBoxes.filter((b) => b[0] === reg.page && b[2] >= reg.y0 && b[1] <= reg.y1) : [];
    // Crop to the text column (measured from the book), widened if this item is wider (e.g. big exhibits).
    const col = columns ? columns[reg.page % 2] : [72, vp1.width - 72];
    const minX = boxes.length ? Math.min(...boxes.map((b) => b[3])) : col[0];
    const maxX = boxes.length ? Math.max(...boxes.map((b) => b[4])) : col[1];
    let x0 = Math.min(minX, col[0]) - 14;
    let x1 = Math.max(maxX, col[1]) + 14;
    if (x1 > vp1.width) { x0 -= x1 - vp1.width; x1 = vp1.width; }
    x0 = Math.max(0, x0);
    const cssScale = maxCss / (x1 - x0);
    const scale = cssScale * dpr;
    const { canvas: pageCanvas } = await renderPage(doc, bookId, reg.page, scale);
    const w = Math.round((x1 - x0) * scale), h = Math.round((reg.y1 - reg.y0) * scale);
    const wrap = document.createElement('div');
    wrap.className = 'crop';
    wrap.style.width = `${(x1 - x0) * cssScale}px`;
    wrap.style.height = `${(reg.y1 - reg.y0) * cssScale}px`;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(pageCanvas, x0 * scale, reg.y0 * scale, w, h, 0, 0, w, h);
    const overlay = document.createElement('canvas');
    overlay.width = w; overlay.height = h; overlay.className = 'hl-layer';
    const inkLayer = document.createElement('canvas');
    inkLayer.width = w; inkLayer.height = h; inkLayer.className = 'ink-layer';
    wrap.append(c, overlay, inkLayer);
    container.appendChild(wrap);
    if (item && marksRec) attachInk(wrap, overlay, inkLayer, { reg, x0, scale, cssScale, boxes, rec: marksRec }, inkEnv);
  }
}

// Whole-page view: each book page the item is on, as it is in the book, with a box round the item.
// The other paragraphs on the page show their highlights and pen marks too, and a ✓ when they're done.
async function drawWholePages(container, doc, rec, it, marksRec, seq) {
  const sid = rec.id;
  const pages = [...new Set(it.regions.map((r) => r.page))];
  const onPage = (pg) => rec.flat.map((f) => f.item).filter((x) => x.regions.some((r) => r.page === pg));
  const others = [...new Set(pages.flatMap(onPage))].filter((x) => x !== it);
  const otherRecs = await Promise.all(others.map(async (x) => (await db.get('highlights', pkey(sid, x.id))) || { key: pkey(sid, x.id), marks: [] }));
  if (seq !== routeSeq) return false;
  const maxCss = Math.min(container.clientWidth || 800, 860);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const frag = document.createDocumentFragment();
  for (const pg of pages) {
    const page = await doc.getPage(pg + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const items = onPage(pg);
    const lineBoxes = items.flatMap((x) => x.lineBoxes.filter((b) => b[0] === pg));
    const col = rec.tree.columns ? rec.tree.columns[pg % 2] : [72, vp1.width - 72];
    // the text column of the page (plus room for the box and ticks); the page's top and bottom are kept whole
    let x0 = Math.min(col[0], ...lineBoxes.map((b) => b[3])) - 30;
    let x1 = Math.max(col[1], ...lineBoxes.map((b) => b[4])) + 22;
    x0 = Math.max(0, x0); x1 = Math.min(vp1.width, x1);
    const cssScale = maxCss / (x1 - x0), scale = cssScale * dpr;
    const { canvas: pageCanvas } = await renderPage(doc, rec.bookId, pg, scale);
    if (seq !== routeSeq) return false;
    const reg = { page: pg, y0: 0, y1: vp1.height };
    const wrap = document.createElement('div');
    wrap.className = 'crop whole-page';
    wrap.style.width = `${(x1 - x0) * cssScale}px`;
    wrap.style.height = `${vp1.height * cssScale}px`;
    // the rendered page itself is shown (shifted to the column), rather than a copy of it, to save memory
    pageCanvas.className = 'page-canvas';
    Object.assign(pageCanvas.style, { left: `${-x0 * cssScale}px`, top: '0', width: `${vp1.width * cssScale}px`, height: `${vp1.height * cssScale}px` });
    const w = Math.round((x1 - x0) * scale), h = Math.round(vp1.height * scale);
    const overlay = document.createElement('canvas'); overlay.width = w; overlay.height = h; overlay.className = 'hl-layer';
    const inkLayer = document.createElement('canvas'); inkLayer.width = w; inkLayer.height = h; inkLayer.className = 'ink-layer';
    wrap.append(pageCanvas, overlay, inkLayer);
    // where each paragraph sits on this page
    const css = (v) => `${v * cssScale}px`;
    wrap._paras = items.map((x) => {
      const rs = x.regions.filter((r) => r.page === pg);
      const bs = x.lineBoxes.filter((b) => b[0] === pg);
      return { item: x, y0: Math.min(...rs.map((r) => r.y0)), y1: Math.max(...rs.map((r) => r.y1)),
        x0: bs.length ? Math.min(...bs.map((b) => b[3])) : col[0], x1: bs.length ? Math.max(...bs.map((b) => b[4])) : col[1] };
    });
    for (const q of wrap._paras) {
      if (q.item === it) {
        const box = document.createElement('div');
        box.className = 'para-box';
        // edges halfway to the neighbouring paragraphs, so the box never runs through their lines
        let top = q.y0 - 3, bot = q.y1 + 3;
        for (const o of wrap._paras) {
          if (o === q) continue;
          if (o.y1 > top && o.y0 < q.y0) top = Math.max(top, (o.y1 + q.y0) / 2);
          if (o.y0 < bot && o.y1 > q.y1) bot = Math.min(bot, (o.y0 + q.y1) / 2);
        }
        Object.assign(box.style, { left: css(q.x0 - 9 - x0), top: css(top), width: css(q.x1 - q.x0 + 18), height: css(bot - top) });
        wrap.appendChild(box);
      } else {
        const done = isDone(sid, q.item.id);
        const mark = document.createElement('div');
        mark.className = `para-mark ${done ? 'done' : ''}`;
        mark.title = `${q.item.label}${done ? ' · done' : ''}`;
        Object.assign(mark.style, { left: css(q.x0 - 20 - x0), top: css(q.y0), height: css(Math.max(8, q.y1 - q.y0)) });
        if (done) mark.innerHTML = '<span>✓</span>';
        wrap.appendChild(mark);
      }
    }
    frag.appendChild(wrap);
    const boxes = it.lineBoxes.filter((b) => b[0] === pg);
    attachInk(wrap, overlay, inkLayer, { reg, x0, scale, cssScale, boxes, rec: marksRec, others: otherRecs }, inkEnv);
  }
  container.innerHTML = '';
  container.appendChild(frag);
  return true;
}
// Brings the box into view. Coming from the paragraph before it on the same page, the box slides down to its new place.
function placeBox(container, from) {
  const box = container.querySelector('.para-box');
  if (!box) return;
  const head = document.querySelector('.reader-head')?.offsetHeight || 0;
  const foot = document.querySelector('.reader-bar')?.offsetHeight || 0;
  if (from?.box && box.parentElement === container.firstElementChild) {
    const to = { left: box.style.left, top: box.style.top, width: box.style.width, height: box.style.height };
    Object.assign(box.style, { left: `${from.box.left}px`, top: `${from.box.top}px`, width: `${from.box.width}px`, height: `${from.box.height}px` });
    box.getBoundingClientRect(); // start from the old place
    box.classList.add('moving');
    Object.assign(box.style, to);
  }
  const r = box.parentElement.getBoundingClientRect();
  const top = r.top + parseFloat(box.style.top), bottom = top + parseFloat(box.style.height);
  const roomy = top >= head + 8 && bottom <= window.innerHeight - foot - 8;
  if (from && roomy) return;
  const y = window.scrollY + top - head - 24;
  window.scrollTo({ top: Math.max(0, y), behavior: from ? 'smooth' : 'auto' });
}

// ---------- copy a paragraph's text (to paste into ChatGPT, notes…) ----------
// Lines of text from the book page inside the given regions, top to bottom (for books imported before
// item text was stored, and for solutions).
async function regionLines(doc, regions) {
  const out = [];
  for (const reg of regions) {
    const page = await doc.getPage(reg.page + 1);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const parts = tc.items.filter((t) => t.str.trim()).map((t) => ({ s: t.str, x: t.transform[4], w: t.width, y: vp.height - t.transform[5] }))
      .filter((t) => t.y >= reg.y0 && t.y <= reg.y1 + 2).sort((a, b) => a.y - b.y || a.x - b.x);
    const rows = [];
    for (const t of parts) {
      const row = rows.find((r) => Math.abs(r.y - t.y) < 3.5);
      if (row) row.parts.push(t); else rows.push({ y: t.y, parts: [t] });
    }
    for (const r of rows.sort((a, b) => a.y - b.y)) {
      r.parts.sort((a, b) => a.x - b.x);
      let line = '', end = null;
      for (const t of r.parts) { line += end !== null && t.x - end > 1.5 && !/\s$/.test(line) && !/^\s/.test(t.s) ? ' ' + t.s : t.s; end = t.x + t.w; }
      out.push(line);
    }
  }
  return out;
}
// Book lines → readable text: lines of a paragraph are joined (words split with a hyphen at a line end are put
// back together); bullet points and the rows of exhibits keep their own lines.
function joinBookLines(lines, keepLines) {
  const clean = lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (keepLines) return clean.join('\n');
  let out = '';
  for (const l of clean) {
    if (!out) out = l;
    else if (/^[■▪•●◆–-]\s/.test(l) || /^[A-D]\.\s/.test(l)) out += '\n' + l;
    else if (/[a-z]-$/.test(out) && /^[a-z]/.test(l)) out = out.slice(0, -1) + l;
    else out += ' ' + l;
  }
  return out;
}
async function itemText(doc, it) {
  const lines = it.tl?.length ? it.tl.map((t) => t[2]) : await regionLines(doc, it.regions);
  return joinBookLines(lines, it.kind === 'exhibit');
}
async function writeClip(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); Object.assign(ta.style, { position: 'fixed', top: '0', opacity: '0' });
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove(); return ok;
}
const askPrompt = (text, where) => `I'm studying for CFA Level II (${where}). Please explain this in simple words, with a small example, and then list the key points I should remember for the exam:\n\n${text}`;
async function openCopy({ doc, rec, f, it }) {
  if (document.querySelector('.copy-card')) return;
  const where = `${rec.title}, LM${f.module.num} ${f.module.title} › ${f.section.title}`;
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<div class="modal-card copy-card" role="dialog" aria-label="Copy text">
    <div class="copy-head"><h3>📋 Copy ${esc(it.label)}</h3><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <p class="muted small">Only need a few lines? Select them in the box first, then tap Copy. You can also change the text.</p>
    <textarea data-copy-text rows="9" spellcheck="false" readonly>Getting the text…</textarea>
    ${it.solution ? '<label class="small copy-sol"><input type="checkbox" data-copy-sol> Add the solution</label>' : ''}
    <div class="copy-actions">
      <button class="btn primary" data-copy-plain>Copy</button>
      <button class="btn" data-copy-ask title="Copies the text with a request to explain it, ready to paste into ChatGPT">Copy + “explain this”</button>
      <a class="btn" data-chatgpt href="https://chatgpt.com/" target="_blank" rel="noopener">Open ChatGPT ↗</a>
    </div>
    <p class="small copy-msg" data-copy-msg aria-live="polite"></p>
  </div>`;
  document.body.appendChild(overlay);
  const ta = overlay.querySelector('[data-copy-text]'), msg = overlay.querySelector('[data-copy-msg]');
  let sel = null; // last selection in the box (the iPad clears it when a button is tapped)
  const keepSel = () => { if (document.activeElement === ta) sel = ta.selectionEnd > ta.selectionStart ? [ta.selectionStart, ta.selectionEnd] : null; };
  document.addEventListener('selectionchange', keepSel);
  ['select', 'keyup', 'pointerup'].forEach((ev) => ta.addEventListener(ev, keepSel));
  ta.addEventListener('input', () => { sel = null; });
  const close = () => { overlay.remove(); document.removeEventListener('selectionchange', keepSel); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  let base = '', solText = null;
  try { base = await itemText(doc, it); } catch (e) { base = ''; msg.textContent = `Couldn't read the text: ${e.message}`; }
  if (!overlay.isConnected) return;
  ta.value = base || '(No text found on the page for this item.)';
  ta.readOnly = false;
  const chosen = () => (sel ? ta.value.slice(sel[0], sel[1]) : ta.value).trim();
  const done = (ok, what) => {
    msg.className = `small copy-msg ${ok ? 'ok' : 'bad'}`;
    msg.textContent = ok ? `✓ Copied${what}. Now paste it in ChatGPT (tap the message box › Paste).`
      : 'The iPad didn’t allow copying here. Select the text in the box, then tap Copy in the menu that pops up.';
  };
  overlay.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-copy-sol]')) return;
    if (e.target.checked) {
      solText ??= joinBookLines(await regionLines(doc, it.solution), false);
      ta.value = `${base}\n\nSolution:\n${solText}`;
    } else ta.value = base;
    sel = null;
  });
  overlay.addEventListener('click', async (e) => {
    if (e.target === overlay || e.target.closest('[data-close]')) return close();
    const text = chosen();
    const part = sel ? ' the lines you selected' : '';
    if (e.target.closest('[data-copy-plain]')) done(await writeClip(text), part);
    else if (e.target.closest('[data-copy-ask]')) done(await writeClip(askPrompt(text, where)), `${part} with the question`);
    else if (e.target.closest('[data-chatgpt]')) {
      // ChatGPT fills the question in from the link where it can; it's copied too, so pasting always works
      const q = askPrompt(text, where);
      e.target.closest('[data-chatgpt]').href = `${CHATGPT}?q=${encodeURIComponent(q.slice(0, 6000))}`;
      writeClip(q).then((ok) => done(ok, `${part} with the question`));
    }
  });
}

// Counts reading time while the reader is open and you're active (pauses after 3 idle minutes).
function startReadingTimer(sid) {
  let lastActive = Date.now(), pending = 0, stopped = false;
  const bump = () => { lastActive = Date.now(); };
  const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
  evs.forEach((ev) => window.addEventListener(ev, bump, { passive: true }));
  const tick = setInterval(() => {
    if (document.visibilityState === 'visible' && Date.now() - lastActive < 180000) pending++;
    if (pending >= 15) flush();
  }, 1000);
  async function flush() {
    if (!pending) return;
    const add = pending; pending = 0;
    const d = today();
    const rec = (await db.get('days', d)) || { date: d, readingSec: 0 };
    rec.readingSec = (rec.readingSec || 0) + add;
    rec.readingBySubject = rec.readingBySubject || {};
    rec.readingBySubject[sid] = (rec.readingBySubject[sid] || 0) + add;
    await db.put('days', rec);
  }
  return () => { if (stopped) return; stopped = true; clearInterval(tick); evs.forEach((ev) => window.removeEventListener(ev, bump)); flush(); };
}

// ---------- highlights page ----------
async function viewHighlights(sid, mid) {
  const rec = state.subjects.get(sid);
  const m = rec?.tree.modules.find((x) => x.id === mid);
  if (!m) { location.hash = '#/'; return; }
  const all = new Map((await db.all('highlights')).map((h) => [h.key, h]));
  const entries = [];
  for (const s of m.sections) for (const node of [s, ...s.subsections]) for (const it of node.items) {
    const h = all.get(pkey(sid, it.id));
    if (hasInk(h)) entries.push({ it, node, rec: h });
  }
  app.innerHTML = shell(`<div class="module-head"><div><h1>My highlights &amp; writing</h1><p class="muted">LM${m.num} ${esc(m.title)} · ${entries.length} item${entries.length === 1 ? '' : 's'} with highlights or writing</p></div>
    <div class="module-actions"><a class="btn primary" href="#/b/${sid}/${mid}">📖 See them in the book</a></div></div>
    ${entries.length ? entries.map((e, i) => `<section class="card hl-entry"><div class="small muted">${esc(e.node.title)} · <a href="#/r/${sid}/${encodeURIComponent(e.it.id)}">${esc(e.it.label)}, p.${e.it.page + 1}</a>${e.rec.pad?.strokes?.length ? ` · <a href="#/r/${sid}/${encodeURIComponent(e.it.id)}">✍️ has writing</a>` : ''}</div><div class="page-crops" data-hl="${i}"></div></section>`).join('')
    : '<div class="empty card"><p>Nothing yet in this module. In the reader, pick 🖍️ Highlight or ✏️ Pen (or just use Apple Pencil). ✍️ Writing space gives you room to write under any paragraph.</p></div>'}`,
  { crumbs: [['Library', '#/'], [rec.title, `#/s/${sid}`], [`LM ${m.num}`, `#/s/${sid}/${mid}`], ['Highlights']] });
  if (!entries.length) return;
  const doc = await getDoc(rec.bookId);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    // One cut-out per highlighted line group, showing just those lines.
    const regs = [];
    const spans = [...(e.rec.marks || []), ...(e.rec.ink || []).map((s) => ({ page: s.page, y0: Math.min(...s.pts.map((q) => q[1])) - 3, y1: Math.max(...s.pts.map((q) => q[1])) + 3 }))];
    for (const mk of spans.sort((a, b) => a.page - b.page || a.y0 - b.y0)) {
      const last = regs[regs.length - 1];
      if (last && last.page === mk.page && mk.y0 - last.y1 < 16) last.y1 = Math.max(last.y1, mk.y1 + 2);
      else regs.push({ page: mk.page, y0: mk.y0 - 2, y1: mk.y1 + 2 });
    }
    await drawCrops(app.querySelector(`[data-hl="${i}"]`), doc, rec.bookId, regs, e.it, e.rec, rec.tree.columns);
  }
}

// ---------- book view: a subject (or one module) as the book itself, with every highlight, pen mark and note ----------
// Pages are drawn as you scroll to them and let go again once far away (iPad Safari has a tight limit on canvas memory).
// Pen marks made here are saved with the paragraph they are on (or with the page, outside any paragraph), so they
// show in the reader too. Nothing about how highlights are stored changes.
const BOOK_DPR = 1.5;
function bookPageList(rec, mid) {
  const mods = rec.tree.modules, list = [], seen = new Set();
  mods.forEach((m, i) => {
    if (mid && m.id !== mid) return;
    const pgs = itemsOfModule(m).flatMap((it) => [...it.regions, ...(it.solution || [])].map((r) => r.page));
    const next = mods[i + 1];
    const start = Math.min(m.page ?? Infinity, ...pgs);
    if (!Number.isFinite(start)) return;
    const end = Math.max(next && next.page > start ? next.page - 1 : start, ...pgs);
    for (let pg = start; pg <= end && pg - start < 900; pg++) {
      if (seen.has(pg)) continue;
      seen.add(pg); list.push({ pg, m });
    }
  });
  return list;
}
// Lines of text on a page, as [page, top, bottom, x0, x1] (for highlighting outside the paragraphs: exhibits, solutions…).
async function pageLines(page, pg, height) {
  const tc = await page.getTextContent();
  const rows = [];
  for (const t of tc.items) {
    if (!t.str?.trim()) continue;
    const h = Math.abs(t.transform[3]) || t.height || 8;
    const x = t.transform[4], y = height - t.transform[5];
    const row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, h * 0.35) && x < r.x1 + 40 && x + t.width > r.x0 - 40);
    if (row) { row.x0 = Math.min(row.x0, x); row.x1 = Math.max(row.x1, x + t.width); row.h = Math.max(row.h, h); }
    else rows.push({ y, h, x0: x, x1: x + t.width });
  }
  return rows.sort((a, b) => a.y - b.y).map((r) => [pg, r.y - r.h * 0.85, r.y + r.h * 0.22, r.x0, r.x1]);
}
const fileName = (s) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

async function viewBook(sid, mid, jump) {
  const seq = routeSeq;
  const rec = state.subjects.get(sid);
  const mod = mid ? rec?.tree.modules.find((x) => x.id === mid) : null;
  if (!rec || (mid && !mod)) { location.hash = '#/'; return; }
  const posKey = `${sid}/${mid || ''}`;
  const bookHash = location.hash;
  state.bookReturn = bookHash; // the reader's ← comes back here
  const onlyMarked = localStorage.getItem('study-journal-book-marked') === '1';
  const back = mid ? `#/s/${sid}/${mid}` : `#/s/${sid}`;
  document.body.classList.add('reading', 'book-reading');
  app.innerHTML = `
    <div class="reader-head"><header class="reader-top">
      <a class="icon-btn" href="${back}" aria-label="Back">←</a>
      <div class="reader-where">
        <div class="small muted">📖 Book view · ${esc(rec.title)}</div>
        <div class="reader-title">${mod ? `LM${mod.num} ${esc(mod.title)}` : 'Whole subject'} <span class="muted" data-book-where></span></div>
      </div>
      <select class="book-jump" data-book-mod aria-label="Show the whole subject or one module">
        <option value="">Whole subject</option>${rec.tree.modules.map((m) => `<option value="${m.id}" ${m.id === mid ? 'selected' : ''}>LM${m.num} ${esc(m.title)}</option>`).join('')}
      </select>
    </header>
    <div class="ink-bar" role="toolbar" aria-label="Pen tools">
      ${[['none', '👆', 'Read', 'Read and scroll (Esc)'], ['highlight', '🖍️', 'Highlight', 'Highlighter (H)'], ['pen', '✏️', 'Pen', 'Pen: write on the page (P)'], ['eraser', '🧽', 'Eraser', 'Eraser (E)']]
        .map(([t, ic, lb, tip]) => `<button class="tool ${state.tool === t ? 'on' : ''}" data-tool="${t}" title="${tip}" aria-pressed="${state.tool === t}">${ic}<span class="tool-text"> ${lb}</span></button>`).join('')}
      <span class="ink-colors" data-colors></span>
      <span class="ink-gap"></span>
      <button class="tool ${onlyMarked ? 'on' : ''}" data-only-marked aria-pressed="${onlyMarked}" title="Show only the pages you highlighted, wrote on or made notes for">⭐<span class="tool-text"> Only my marked pages</span></button>
      <button class="tool" data-undo title="Undo (⌘Z)" disabled>↶<span class="tool-text"> Undo</span></button>
      <button class="tool" data-book-pdf title="Make a PDF of these pages with your highlights, pen marks and writing">⬇️<span class="tool-text"> Save as PDF</span></button>
    </div></div>
    <main class="reader-body book-body">
      <p class="book-hint small muted">Scroll through the book with everything you marked. Tap a paragraph to open it, write a note, copy it or ask ChatGPT. Pick 🖍️ or ✏️ (or just use Apple Pencil) to add more.</p>
      <div class="book-pages" data-pages><div class="loading">Opening the book…</div></div>
    </main>`;
  const pagesEl = app.querySelector('[data-pages]');
  let menu = null; // the small menu a tapped paragraph opens
  const closeMenu = () => { menu?.remove(); menu = null; };
  const doc = await getDoc(rec.bookId);
  const recs = new Map();
  for (const h of await db.all('highlights')) if (h.key.startsWith(`${sid}/`)) recs.set(h.key, h);
  if (seq !== routeSeq) return;
  clearPageCache(); // the reader's cached pages aren't needed here: free their memory
  const recOf = (key) => { if (!recs.has(key)) recs.set(key, { key, marks: [], ink: [] }); return recs.get(key); };
  const flatOf = (id) => rec.flat[rec.index.get(id)];
  const firstPage = (it) => it.regions[0]?.page ?? it.page;
  const itemsOn = new Map();
  for (const f of rec.flat) for (const pg of new Set(f.item.regions.map((r) => r.page))) {
    if (!itemsOn.has(pg)) itemsOn.set(pg, []);
    itemsOn.get(pg).push(f);
  }
  const markedPages = () => {
    const s = new Set();
    for (const r of recs.values()) {
      for (const m of r.marks || []) s.add(m.page);
      for (const k of r.ink || []) s.add(k.page);
      if (r.pad?.strokes?.length) { const f = flatOf(r.key.slice(sid.length + 1)); if (f) s.add(firstPage(f.item)); }
    }
    for (const id of Object.keys(state.flags.get(sid) || {})) { const f = flatOf(id); if (f) s.add(firstPage(f.item)); }
    return s;
  };
  const all = bookPageList(rec, mid);
  const marked = markedPages();
  const shown = onlyMarked ? all.filter((p) => marked.has(p.pg)) : all;

  // ----- tools -----
  const steps = []; // records, newest last, for Undo across the whole book
  const undoBtn = app.querySelector('[data-undo]');
  const env = { ...inkEnv, onStep: (r) => { steps.push(r); if (steps.length > 200) steps.shift(); }, onChange: () => { undoBtn.disabled = !steps.some(canUndo); } };
  const setTool = (t) => {
    state.tool = t;
    app.querySelectorAll('.ink-bar [data-tool]').forEach((b) => { b.classList.toggle('on', b.dataset.tool === t); b.setAttribute('aria-pressed', b.dataset.tool === t); });
    document.body.classList.toggle('tool-on', t !== 'none');
    document.body.classList.toggle('finger-draw', t !== 'none' && !state.sawPencil);
    document.body.dataset.tool = t;
    const cols = t === 'highlight' ? Object.keys(HL_COLORS).map((c) => `<button class="swatch sw-${c} ${state.highlightColor === c ? 'on' : ''}" data-color="${c}" aria-label="${c} highlighter"></button>`)
      : t === 'pen' ? Object.keys(PEN_COLORS).map((c) => `<button class="swatch pen-${c} ${state.penColor === c ? 'on' : ''}" data-pen="${c}" aria-label="${c} pen"></button>`) : [];
    app.querySelector('[data-colors]').innerHTML = cols.join('');
    document.querySelectorAll('[data-nt]').forEach((b) => b.classList.toggle('on', b.dataset.nt === t));
  };
  setTool(state.tool);
  const undoLast = async () => {
    while (steps.length) {
      const r = steps.pop();
      if (canUndo(r)) { await inkUndo(r, env); break; }
    }
    redecorate(); env.onChange();
  };
  app.querySelector('.ink-bar').addEventListener('click', (e) => {
    const t = e.target.closest('button[data-tool]');
    if (t) return setTool(t.dataset.tool === state.tool && t.dataset.tool !== 'none' ? 'none' : t.dataset.tool);
    const c = e.target.closest('[data-color]');
    if (c) { state.highlightColor = c.dataset.color; return setTool('highlight'); }
    const pc = e.target.closest('[data-pen]');
    if (pc) { state.penColor = pc.dataset.pen; return setTool('pen'); }
    if (e.target.closest('[data-undo]')) return undoLast();
    if (e.target.closest('[data-only-marked]')) {
      localStorage.setItem('study-journal-book-marked', onlyMarked ? '0' : '1');
      state.bookPos = null; route(); return;
    }
    if (e.target.closest('[data-book-pdf]')) exportPdf();
  });
  app.querySelector('[data-book-mod]').addEventListener('change', (e) => { location.hash = e.target.value ? `#/b/${sid}/${e.target.value}` : `#/b/${sid}`; });

  if (!shown.length) {
    pagesEl.innerHTML = `<div class="empty card"><p>${onlyMarked ? 'No marked pages here yet. Highlight or write in the reader (or right here with ⭐ off) and they show up.' : 'No pages found for this part of the book.'}</p></div>`;
    leaveView = () => { document.body.classList.remove('reading', 'book-reading', 'tool-on', 'finger-draw'); delete document.body.dataset.tool; };
    return;
  }
  const p0 = await doc.getPage(shown[0].pg + 1);
  const vp0 = p0.getViewport({ scale: 1 });
  if (seq !== routeSeq) return;
  pagesEl.innerHTML = shown.map((p, i) => `${p.m !== shown[i - 1]?.m ? `<h2 class="book-mod">LM${p.m.num} · ${esc(p.m.title)}</h2>` : ''}<div class="book-page" data-i="${i}" style="aspect-ratio:${vp0.width} / ${vp0.height}"><span class="bp-num">p.${p.pg + 1}</span></div>`).join('');
  const els = [...pagesEl.querySelectorAll('.book-page')];

  // ----- drawing pages as they come near -----
  const live = new Map(); // page element → { task, detach }
  const want = new Set();
  const release = (el) => {
    const e = live.get(el);
    if (!e) return;
    live.delete(el);
    try { e.task?.cancel(); } catch { /* finished already */ }
    e.detach?.();
    el.querySelectorAll('canvas').forEach((c) => { c.width = 0; c.height = 0; });
    el.querySelector('.bp-inner')?.remove();
  };
  // ticks for paragraphs you've done, and ✍️ where a paragraph has writing
  const decorate = (inner) => {
    inner.querySelectorAll('.para-mark, .bp-note').forEach((n) => n.remove());
    const { cssScale, pg } = inner._info;
    const css = (v) => `${v * cssScale}px`;
    for (const q of inner._paras) {
      if (isDone(sid, q.item.id)) {
        const mark = document.createElement('div');
        mark.className = 'para-mark done';
        mark.title = `${q.item.label} · done`;
        Object.assign(mark.style, { left: css(q.x0 - 20), top: css(q.y0), height: css(Math.max(8, q.y1 - q.y0)) });
        mark.innerHTML = '<span>✓</span>';
        inner.appendChild(mark);
      }
      const tag = flagOf(sid, q.item.id);
      if (tag && firstPage(q.item) === pg) {
        const fl = document.createElement('div');
        fl.className = `bp-flag tag-${tag}`; fl.title = FLAGS[tag][1]; fl.textContent = FLAGS[tag][0];
        Object.assign(fl.style, { left: `${Math.max(2, (q.x0 - 46) * cssScale)}px`, top: css(q.y0 - 4) });
        inner.appendChild(fl);
      }
      const r = recs.get(pkey(sid, q.item.id));
      if (r?.pad?.strokes?.length && firstPage(q.item) === pg) {
        const b = document.createElement('button');
        b.className = 'bp-note'; b.dataset.note = q.item.id; b.title = `Your writing for ${q.item.label}`; b.setAttribute('aria-label', b.title);
        b.textContent = '✍️';
        Object.assign(b.style, { left: `${Math.min(inner.clientWidth - 36, (q.x1 + 8) * cssScale)}px`, top: css(q.y0 - 4) });
        inner.appendChild(b);
      }
    }
  };
  const redecorate = () => { for (const el of live.keys()) { const inner = el.querySelector('.bp-inner'); if (inner?._paras) decorate(inner); } };
  const drawPage = async (el) => {
    const p = shown[+el.dataset.i];
    const entry = { task: null, detach: null };
    live.set(el, entry);
    const page = await doc.getPage(p.pg + 1);
    const vp1 = page.getViewport({ scale: 1 });
    if (Math.abs(vp1.width / vp1.height - vp0.width / vp0.height) > 0.005) el.style.aspectRatio = `${vp1.width} / ${vp1.height}`;
    const cssW = el.clientWidth || 800;
    const cssScale = cssW / vp1.width;
    const scale = Math.min(cssScale * Math.min(window.devicePixelRatio || 1, BOOK_DPR), 1700 / vp1.width);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    entry.task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
    let lines = [];
    try { await entry.task.promise; lines = await pageLines(page, p.pg, vp1.height); } catch { canvas.width = 0; if (live.get(el) === entry) live.delete(el); return; }
    entry.task = null;
    if (live.get(el) !== entry || seq !== routeSeq) { canvas.width = 0; return; }
    const inner = document.createElement('div');
    inner.className = 'crop whole-page bp-inner';
    canvas.className = 'page-canvas';
    Object.assign(canvas.style, { left: '0', top: '0', width: '100%', height: '100%' });
    const layer = (cls) => { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; c.className = cls; return c; };
    const hl = layer('hl-layer'), ink = layer('ink-layer');
    inner.append(canvas, hl, ink);
    const col = rec.tree.columns ? rec.tree.columns[p.pg % 2] : [72, vp1.width - 72];
    inner._paras = (itemsOn.get(p.pg) || []).map((f) => {
      const rs = f.item.regions.filter((r) => r.page === p.pg);
      const bs = f.item.lineBoxes.filter((b) => b[0] === p.pg);
      return { item: f.item, f, y0: Math.min(...rs.map((r) => r.y0)), y1: Math.max(...rs.map((r) => r.y1)),
        x0: bs.length ? Math.min(...bs.map((b) => b[3])) : col[0], x1: bs.length ? Math.max(...bs.map((b) => b[4])) : col[1] };
    });
    inner._info = { cssScale, pg: p.pg };
    el.appendChild(inner);
    decorate(inner);
    const pageRec = recOf(`${sid}/@p${p.pg}`);
    const paraRecs = inner._paras.map((q) => recOf(pkey(sid, q.item.id)));
    // a new mark goes with the paragraph it is on (pen strokes in the margin too); elsewhere, with the page
    const targetAt = (pt) => {
      const q = inner._paras.find((o) => pt.y >= o.y0 - 3 && pt.y <= o.y1 + 3);
      if (q) {
        const boxes = q.item.lineBoxes.filter((b) => b[0] === p.pg);
        if (state.tool === 'pen' || (state.tool !== 'eraser' && boxes.some((b) => pt.y >= b[1] - 10 && pt.y <= b[2] + 10 && pt.x >= b[3] - 20 && pt.x <= b[4] + 20))) return { rec: recOf(pkey(sid, q.item.id)), boxes };
      }
      return { rec: pageRec, boxes: lines };
    };
    entry.detach = attachInk(inner, hl, ink, { reg: { page: p.pg, y0: 0, y1: vp1.height }, x0: 0, scale, cssScale, rec: pageRec, others: paraRecs, targetAt }, env);
  };
  let busy = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        if (seq !== routeSeq) return;
        const todo = [...want].filter((el) => !live.has(el));
        if (!todo.length) return;
        const c = window.innerHeight / 2;
        const dist = (el) => { const r = el.getBoundingClientRect(); return r.bottom < c ? c - r.bottom : r.top > c ? r.top - c : 0; };
        todo.sort((a, b) => dist(a) - dist(b));
        await drawPage(todo[0]);
      }
    } finally { busy = false; }
  };
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) want.add(e.target);
      else { want.delete(e.target); release(e.target); }
    }
    pump();
  }, { rootMargin: '110% 0px' });
  els.forEach((el) => io.observe(el));
  let lastW = window.innerWidth;
  const onResize = () => {
    if (Math.abs(window.innerWidth - lastW) < 2) return;
    lastW = window.innerWidth;
    for (const el of [...live.keys()]) release(el);
    pump();
  };
  window.addEventListener('resize', onResize);

  // ----- where you are -----
  const headH = () => app.querySelector('.reader-head')?.offsetHeight || 0;
  const whereEl = app.querySelector('[data-book-where]');
  const topIndex = () => { // the page at the top of the screen
    const y = window.scrollY + headH() + 30;
    let lo = 0, hi = els.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; const el = els[m]; if (el.offsetTop + el.offsetHeight < y) lo = m + 1; else hi = m; }
    return lo;
  };
  let ticking = false;
  const onScroll = () => {
    closeMenu();
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; const i = topIndex(); whereEl.textContent = `· p.${shown[i].pg + 1} · ${i + 1} of ${shown.length}`; });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  const goTo = (i, frac = 0) => { const el = els[i]; if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - headH() - 12 + frac * el.offsetHeight)); };
  // coming back (from the reader, or the Back button): the same place. Opened at a page (from the reader's 📖): that page.
  const pos = state.bookPos;
  const same = pos?.key === posKey && pos.only === onlyMarked;
  const startAt = jump != null && jump !== '' ? shown.findIndex((p) => p.pg >= +jump) : -1;
  if (same && pos.hash === location.hash) goTo(Math.min(pos.i, els.length - 1), pos.frac);
  else if (startAt >= 0) goTo(startAt);
  else if (same) goTo(Math.min(pos.i, els.length - 1), pos.frac);
  else window.scrollTo(0, 0);
  onScroll();

  // ----- tap a paragraph: a small menu -----
  const onDocDown = (e) => { if (menu && !menu.contains(e.target)) closeMenu(); };
  document.addEventListener('pointerdown', onDocDown, true);
  const showMenu = (f, x, y) => {
    closeMenu();
    const it = f.item, done = isDone(sid, it.id);
    const where = `${rec.title}, LM${f.module.num} ${f.module.title} › ${f.section.title}`;
    menu = document.createElement('div');
    menu.className = 'bp-menu card';
    menu.innerHTML = `<div class="small muted">${esc(it.label)} · LM${f.module.num} › ${esc(f.section.title)}</div>
      <div class="bp-menu-btns">
        <a class="btn small primary" href="#/r/${sid}/${encodeURIComponent(it.id)}">Open in reader</a>
        <button class="btn small" data-m="note">✍️ Writing</button>
        <button class="btn small" data-m="copy">📋 Copy</button>
        <a class="btn small" data-m="ask" href="${CHATGPT}" target="_blank" rel="noopener">💬 ChatGPT</a>
        <button class="btn small" data-m="done">${done ? '↺ Not done' : '✓ Done'}</button>
        <button class="btn small" data-m="flag">${flagOf(sid, it.id) ? `${FLAGS[flagOf(sid, it.id)][0]} ${FLAGS[flagOf(sid, it.id)][1]}` : '🚩 Revisit'}</button>
      </div>`;
    document.body.appendChild(menu);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2))}px`;
    menu.style.top = `${y + 14 + h > window.innerHeight - 8 ? Math.max(8, y - h - 14) : y + 14}px`;
    let askQ = '';
    const ask = menu.querySelector('[data-m="ask"]');
    itemText(doc, it).then((t) => { if (t && ask.isConnected) { askQ = askPrompt(t, where); ask.href = `${CHATGPT}?q=${encodeURIComponent(askQ.slice(0, 6000))}`; } }).catch(() => {});
    menu.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      const m = b.dataset.m;
      if (m === 'ask') { if (askQ) writeClip(askQ); closeMenu(); return; }
      e.preventDefault();
      if (m === 'flag') { openFlagPicker(sid, it, b, () => { closeMenu(); redecorate(); }); return; }
      closeMenu();
      if (m === 'note') openNote(f);
      else if (m === 'copy') openCopy({ doc, rec, f, it });
      else if (m === 'done') { await setDone(sid, it.id, !done); redecorate(); }
    });
  };
  let down = null;
  pagesEl.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now(), pen: e.pointerType === 'pen' }; });
  pagesEl.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-note]');
    if (chip) { const f = flatOf(chip.dataset.note); if (f) openNote(f); return; }
    if (state.tool !== 'none' || !down || down.pen) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8 || Date.now() - down.t > 600) return;
    const inner = e.target.closest('.bp-inner');
    if (!inner?._toPage) return;
    const pt = inner._toPage(e);
    const q = inner._paras.find((o) => pt.y >= o.y0 - 3 && pt.y <= o.y1 + 3 && pt.x >= o.x0 - 14 && pt.x <= o.x1 + 14);
    if (q) showMenu(q.f, e.clientX, e.clientY);
  });

  // ----- a paragraph's writing space, opened from the book -----
  const openNote = (f) => {
    if (document.querySelector('.note-card')) return;
    const r = recOf(pkey(sid, f.item.id));
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    overlay.innerHTML = `<div class="modal-card note-card" role="dialog" aria-label="Writing space">
      <div class="copy-head"><h3>✍️ ${esc(f.item.label)} <span class="muted small">· LM${f.module.num} › ${esc(f.section.title)}</span></h3><button class="icon-btn" data-close aria-label="Close">✕</button></div>
      <div class="note-tools"><button class="tool" data-nt="pen">✏️ Pen</button><button class="tool" data-nt="eraser">🧽 Eraser</button><button class="tool" data-nt="none">👆 Scroll</button>
        <a class="btn small" href="#/r/${sid}/${encodeURIComponent(f.item.id)}">Open in reader</a></div>
      <section class="pad-box" data-pad></section></div>`;
    document.body.appendChild(overlay);
    const before = state.tool;
    setTool(state.sawPencil ? before : 'pen');
    const unmount = mountPad(overlay.querySelector('[data-pad]'), r, env);
    const close = () => { unmount(); overlay.remove(); setTool(before === 'none' || before === 'pen' || before === 'eraser' ? 'none' : before); redecorate(); };
    overlay.addEventListener('click', (e) => {
      const nt = e.target.closest('[data-nt]');
      if (nt) { setTool(nt.dataset.nt); return; }
      if (e.target === overlay || e.target.closest('[data-close]') || e.target.closest('a[href^="#/r/"]')) close();
    });
    overlay._close = close;
  };

  // ----- Save as PDF -----
  const exportPdf = async () => {
    if (document.querySelector('.pdf-card')) return;
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    const name = fileName(`${rec.title}${mod ? ` - LM${mod.num} ${mod.title}` : ''} - my highlights`);
    const marksNow = markedPages();
    const nMarked = shown.filter((p) => marksNow.has(p.pg)).length;
    overlay.innerHTML = `<div class="modal-card pdf-card" role="dialog" aria-label="Save as PDF">
      <div class="copy-head"><h3>⬇️ Save as PDF</h3><button class="icon-btn" data-close aria-label="Close">✕</button></div>
      <p class="small">${shown.length} book page${shown.length === 1 ? '' : 's'}${onlyMarked ? ' (only the ones you marked)' : ''}, ${nMarked} with your marks. Your highlights and pen marks are drawn on the pages, and each ✍️ writing space comes as a lined page right after its paragraph's page.</p>
      <p class="muted small">The PDF is made here on the iPad; nothing is uploaded. Then choose <b>Save to Files</b> (or open it in GoodNotes, Notability, Books…). It's a copy of your book, so keep it for your own study.</p>
      <p class="copy-msg" data-pdf-msg></p>
      <div class="copy-actions"><button class="btn primary" data-pdf-go>Make the PDF</button></div></div>`;
    document.body.appendChild(overlay);
    const msg = overlay.querySelector('[data-pdf-msg]'), go = overlay.querySelector('[data-pdf-go]');
    let file = null, working = false;
    overlay.addEventListener('click', async (e) => {
      if ((e.target === overlay || e.target.closest('[data-close]')) && !working) { overlay.remove(); return; }
      if (!e.target.closest('[data-pdf-go]')) return;
      if (file) { await saveFiles([file], name); return; }
      working = true; go.disabled = true; msg.className = 'copy-msg';
      try {
        const book = await db.get('books', rec.bookId);
        const { makeMarkedPdf } = await import('./bookpdf.js');
        const byPage = new Map();
        for (const r of recs.values()) {
          for (const m of r.marks || []) { if (!byPage.has(m.page)) byPage.set(m.page, { marks: [], ink: [] }); byPage.get(m.page).marks.push(m); }
          for (const s of r.ink || []) { if (!byPage.has(s.page)) byPage.set(s.page, { marks: [], ink: [] }); byPage.get(s.page).ink.push(s); }
        }
        const notesAfter = (pg) => (itemsOn.get(pg) || []).filter((f) => firstPage(f.item) === pg && recs.get(pkey(sid, f.item.id))?.pad?.strokes?.length)
          .map((f) => ({ title: `${f.item.label} - LM${f.module.num} ${f.section.title}${f.node !== f.section ? ` > ${f.node.title}` : ''}`, pad: recs.get(pkey(sid, f.item.id)).pad }));
        const res = await makeMarkedPdf({ bytes: book.pdf, title: rec.title + (mod ? ` - LM${mod.num} ${mod.title}` : ''),
          subtitle: `${shown.length} pages${onlyMarked ? ' (only pages with my marks)' : ''} with my highlights and notes`,
          pages: shown, marksOn: (pg) => byPage.get(pg), notesAfter, onProgress: (t) => { msg.textContent = t; } });
        file = { blob: new Blob([res.data], { type: 'application/pdf' }), name: `${name}.pdf`, type: 'application/pdf' };
        msg.className = 'copy-msg ok';
        msg.textContent = `Ready: ${res.pages} pages, ${res.marked} with marks, ${res.notes} writing space${res.notes === 1 ? '' : 's'} (${(res.data.length / 1048576).toFixed(1)} MB).`;
        go.textContent = 'Save / share the PDF';
      } catch (err) {
        console.error(err);
        msg.className = 'copy-msg bad';
        msg.textContent = `Couldn't make the PDF: ${err.message || err}. Try a single module, or ⭐ Only my marked pages.`;
      } finally { working = false; go.disabled = false; }
    });
  };

  const onKey = (e) => {
    if (e.target.closest('input, textarea, select') || document.querySelector('.modal')) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undoLast(); }
    else if (e.metaKey || e.ctrlKey || e.altKey) return;
    else if (e.key === 'h' || e.key === 'H') setTool(state.tool === 'highlight' ? 'none' : 'highlight');
    else if (e.key === 'p' || e.key === 'P') setTool(state.tool === 'pen' ? 'none' : 'pen');
    else if (e.key === 'e' || e.key === 'E') setTool(state.tool === 'eraser' ? 'none' : 'eraser');
    else if (e.key === 'Escape') { if (state.tool !== 'none') setTool('none'); else location.hash = back; }
  };
  document.addEventListener('keydown', onKey);
  leaveView = () => {
    const i = topIndex(), el = els[i];
    state.bookPos = { key: posKey, hash: bookHash, only: onlyMarked, i, frac: el ? Math.max(0, (window.scrollY + headH() + 12 - el.offsetTop) / el.offsetHeight) : 0 };
    io.disconnect();
    for (const e of [...live.keys()]) release(e);
    closeMenu();
    document.querySelector('.note-card')?.parentElement?._close?.();
    document.querySelector('.pdf-card')?.parentElement?.remove();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onScroll);
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onKey);
    document.body.classList.remove('reading', 'book-reading', 'tool-on', 'finger-draw');
    delete document.body.dataset.tool;
  };
}

// ---------- question book: the questions (or any item) you tagged to revisit before the exam ----------
// Tags are kept per subject in meta "flags:<subject>" = { itemId: { tag, at } }, so they are in backups.
const FLAGS = { wrong: ['❌', 'Got it wrong'], tricky: ['🧩', 'Tricky'], tough: ['🔥', 'Tough'], revisit: ['🔁', 'Revisit'] };
const flagOf = (sid, id) => state.flags.get(sid)?.[id]?.tag || null;
async function setFlag(sid, id, tag) {
  const all = { ...(state.flags.get(sid) || {}) };
  if (tag) all[id] = { tag, at: new Date().toISOString() }; else delete all[id];
  state.flags.set(sid, all);
  await db.meta(`flags:${sid}`, all);
}
const flagCount = (sid, mid) => Object.keys(state.flags.get(sid) || {}).filter((id) => {
  const f = state.subjects.get(sid)?.flat[state.subjects.get(sid).index.get(id)];
  return f && (!mid || f.module.id === mid);
}).length;
// The case vignette a practice question belongs to (the case item before it in the same part).
function caseOf(f) {
  if (f.item.kind !== 'question') return null;
  const items = f.node.items, i = items.indexOf(f.item);
  for (let j = i - 1; j >= 0; j--) if (items[j].kind === 'case') return items[j];
  return null;
}
// A small chooser next to a button: which tag, or take it out of the question book.
function openFlagPicker(sid, it, anchor, onChange) {
  document.querySelector('.flag-pop')?._close?.();
  const cur = flagOf(sid, it.id);
  const pop = document.createElement('div');
  pop.className = 'flag-pop card';
  pop.innerHTML = `<div class="small muted">Keep <b>${esc(it.label)}</b> in your 🚩 question book as:</div>
    <div class="flag-opts">${Object.entries(FLAGS).map(([k, [ic, lb]]) => `<button class="btn small ${cur === k ? 'primary' : ''}" data-flag="${k}">${ic} ${lb}</button>`).join('')}
    ${cur ? '<button class="btn small" data-flag="">✓ Revised: take it out</button>' : ''}</div>`;
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  pop.style.top = `${r.bottom + 8 + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 8) : r.bottom + 8}px`;
  const outside = (e) => { if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  const close = () => { pop.remove(); document.removeEventListener('pointerdown', outside, true); };
  pop._close = close;
  document.addEventListener('pointerdown', outside, true);
  pop.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-flag]');
    if (!b) return;
    close();
    await setFlag(sid, it.id, b.dataset.flag || null);
    onChange?.(b.dataset.flag || null);
  });
}
const flagBadge = (tag) => (tag ? `<span class="flag-badge tag-${tag}" title="${FLAGS[tag][1]}">${FLAGS[tag][0]}</span>` : '');

async function viewQuestions(sid, mid) {
  const seq = routeSeq;
  const only = state.qTag || '';
  const subs = sid ? [state.subjects.get(sid)].filter(Boolean) : [...state.subjects.values()];
  if (sid && !subs.length) { location.hash = '#/'; return; }
  const mod = mid ? subs[0].tree.modules.find((m) => m.id === mid) : null;
  const all = [];
  for (const rec of subs) for (const f of rec.flat) {
    const tag = flagOf(rec.id, f.item.id);
    if (tag && (!mid || f.module.id === mid)) all.push({ rec, f, tag });
  }
  const counts = Object.fromEntries(Object.keys(FLAGS).map((k) => [k, all.filter((e) => e.tag === k).length]));
  const entries = only ? all.filter((e) => e.tag === only) : all;
  const scope = mod ? `LM${mod.num} ${esc(mod.title)}` : sid ? esc(subs[0].title) : 'All subjects';
  const crumbs = [['Library', '#/']];
  if (sid) crumbs.push([subs[0].title, `#/s/${sid}`]);
  if (mod) crumbs.push([`LM ${mod.num}`, `#/s/${sid}/${mid}`]);
  crumbs.push(['Question book']);
  let lastGroup = '';
  const cards = entries.map((e, i) => {
    const { rec, f, tag } = e;
    const group = `${rec.title} › LM${f.module.num} ${f.module.title}`;
    const head = group !== lastGroup ? `<h2 class="section-title qb-group">${esc(group)}</h2>` : '';
    lastGroup = group;
    const cs = caseOf(f);
    return `${head}<section class="card qb-entry" data-e="${i}">
      <div class="qb-head"><span class="qb-tag tag-${tag}" data-tag-label>${FLAGS[tag][0]} ${FLAGS[tag][1]}</span>
        <b>${esc(f.item.label)}</b><span class="muted small">${esc(f.section.title)}${f.node !== f.section ? ` › ${esc(f.node.title)}` : ''} · p.${f.item.page + 1}</span>
        <span class="grow"></span><a class="btn small" href="#/r/${rec.id}/${encodeURIComponent(f.item.id)}">Open in reader</a></div>
      ${cs ? `<button class="btn small qb-toggle" data-show="case">Show the case (${esc(cs.label)})</button><div class="page-crops" data-case hidden></div>` : ''}
      <div class="page-crops" data-q><div class="loading small">…</div></div>
      ${f.item.solution ? '<button class="btn small qb-toggle" data-show="sol">Show solution</button><div class="page-crops" data-sol hidden></div>' : ''}
      <div class="qb-actions">${Object.entries(FLAGS).map(([k, [ic, lb]]) => `<button class="chip ${k === tag ? 'on' : ''}" data-set="${k}" title="${lb}">${ic} ${lb}</button>`).join('')}
        <button class="btn small" data-revised>✓ Revised: take it out</button></div>
    </section>`;
  }).join('');
  const chip = (k, label, n) => `<button class="chip ${only === k ? 'on' : ''}" data-only="${k}">${label} <b>${n}</b></button>`;
  app.innerHTML = shell(`<div class="module-head"><div><div class="eyebrow">${scope}</div><h1>🚩 My question book</h1>
      <p class="muted">${all.length ? `${all.length} item${all.length === 1 ? '' : 's'} to go over again before the exam.` : 'Nothing here yet.'}</p></div>
      <div class="module-actions">${entries.length ? '<button class="btn primary" data-qpdf>⬇️ Save as PDF</button>' : ''}</div></div>
    ${all.length ? `<div class="qb-filters">${chip('', 'All', all.length)}${Object.entries(FLAGS).map(([k, [ic, lb]]) => chip(k, `${ic} ${lb}`, counts[k])).join('')}</div>` : ''}
    ${sid ? `<p class="small"><a href="#/q">See all subjects</a>${mid ? ` · <a href="#/q/${sid}">All of ${esc(subs[0].title)}</a>` : ''}</p>` : ''}
    ${entries.length ? `<div class="qb-list">${cards}</div>` : `<div class="empty card"><p>${all.length ? 'None with this tag.' : 'While you practise, tap <b>🚩 Revisit</b> at the top of the reader (or press <b>F</b>) on any question you got wrong, found tricky or tough, or want to see again. You can also tag knowledge checks, examples and paragraphs. They all collect here, with their case and solution, and you can save them as a PDF.'}</p></div>`}`, { crumbs });
  app.querySelectorAll('[data-only]').forEach((b) => b.addEventListener('click', () => { state.qTag = b.dataset.only; route(); }));
  if (!entries.length) return;

  // draw each question as it comes near (and let it go again far away, to save memory)
  const drawn = new Set();
  const draw = async (card) => {
    const e = entries[+card.dataset.e];
    drawn.add(card);
    const doc = await getDoc(e.rec.bookId);
    const key = pkey(e.rec.id, e.f.item.id);
    const marks = (await db.get('highlights', key)) || { key, marks: [] };
    if (seq !== routeSeq || !drawn.has(card)) return;
    await drawCrops(card.querySelector('[data-q]'), doc, e.rec.bookId, e.f.item.regions, e.f.item, marks, e.rec.tree.columns);
  };
  const forget = (card) => {
    if (!drawn.delete(card)) return;
    card.querySelectorAll('canvas').forEach((c) => { c.width = 0; c.height = 0; });
    card.querySelectorAll('.page-crops').forEach((c) => { c.innerHTML = ''; });
    card.querySelector('[data-q]').innerHTML = '<div class="loading small">…</div>';
    card.querySelectorAll('.qb-toggle').forEach((b) => { b.textContent = b.textContent.replace(/^Hide/, 'Show'); });
    card.querySelectorAll('[data-case], [data-sol]').forEach((c) => { c.hidden = true; });
  };
  let queue = Promise.resolve();
  const io = new IntersectionObserver((list) => {
    for (const x of list) {
      if (x.isIntersecting && !drawn.has(x.target)) queue = queue.then(() => draw(x.target)).catch(() => {});
      else if (!x.isIntersecting) forget(x.target);
    }
  }, { rootMargin: '120% 0px' });
  app.querySelectorAll('.qb-entry').forEach((c) => io.observe(c));
  app.querySelector('.qb-list').addEventListener('click', async (ev) => {
    const card = ev.target.closest('.qb-entry');
    if (!card) return;
    const e = entries[+card.dataset.e];
    const show = ev.target.closest('[data-show]');
    if (show) {
      const box = card.querySelector(show.dataset.show === 'case' ? '[data-case]' : '[data-sol]');
      box.hidden = !box.hidden;
      show.textContent = show.textContent.replace(box.hidden ? /^Hide/ : /^Show/, box.hidden ? 'Show' : 'Hide');
      if (!box.hidden && !box.childElementCount) {
        const doc = await getDoc(e.rec.bookId);
        const cs = caseOf(e.f);
        if (show.dataset.show === 'case') {
          const key = pkey(e.rec.id, cs.id);
          await drawCrops(box, doc, e.rec.bookId, cs.regions, cs, (await db.get('highlights', key)) || { key, marks: [] }, e.rec.tree.columns);
        } else await drawCrops(box, doc, e.rec.bookId, e.f.item.solution, null, null, e.rec.tree.columns);
      }
      return;
    }
    const set = ev.target.closest('[data-set]');
    if (set) {
      await setFlag(e.rec.id, e.f.item.id, set.dataset.set);
      e.tag = set.dataset.set;
      card.querySelectorAll('[data-set]').forEach((b) => b.classList.toggle('on', b === set));
      const lab = card.querySelector('[data-tag-label]');
      lab.className = `qb-tag tag-${e.tag}`; lab.textContent = `${FLAGS[e.tag][0]} ${FLAGS[e.tag][1]}`;
      return;
    }
    if (ev.target.closest('[data-revised]')) {
      const was = e.tag;
      await setFlag(e.rec.id, e.f.item.id, null);
      io.unobserve(card); forget(card);
      card.classList.add('qb-gone');
      card.dataset.html = card.innerHTML;
      card.innerHTML = `<p class="small">✓ <b>${esc(e.f.item.label)}</b> is out of your question book. <button class="btn small" data-undo-revised="${was}">Undo</button></p>`;
      return;
    }
    const undo = ev.target.closest('[data-undo-revised]');
    if (undo) {
      await setFlag(e.rec.id, e.f.item.id, undo.dataset.undoRevised);
      card.innerHTML = card.dataset.html; card.classList.remove('qb-gone');
      io.observe(card);
    }
  });
  app.querySelector('[data-qpdf]').addEventListener('click', () => exportQuestionPdf(entries.filter((e) => flagOf(e.rec.id, e.f.item.id)), sid ? subs[0].title : 'All subjects', mod));
  leaveView = () => { io.disconnect(); drawn.clear(); document.querySelector('.flag-pop')?._close?.(); };
}

async function exportQuestionPdf(entries, scopeTitle, mod) {
  if (document.querySelector('.pdf-card') || !entries.length) return;
  const name = fileName(`Question book - ${scopeTitle}${mod ? ` - LM${mod.num}` : ''}`);
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<div class="modal-card pdf-card" role="dialog" aria-label="Save as PDF">
    <div class="copy-head"><h3>⬇️ Question book PDF</h3><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <p class="small">${entries.length} item${entries.length === 1 ? '' : 's'}, cut out of the book with your highlights, each with its tag and (for case questions) the case first. <b>Answers are at the back</b>, so you can try them again first.</p>
    <p class="muted small">Made here on the iPad; nothing is uploaded. For your own study only.</p>
    <p class="copy-msg" data-pdf-msg></p>
    <div class="copy-actions"><button class="btn primary" data-pdf-go>Make the PDF</button></div></div>`;
  document.body.appendChild(overlay);
  const msg = overlay.querySelector('[data-pdf-msg]'), go = overlay.querySelector('[data-pdf-go]');
  let file = null, working = false;
  overlay.addEventListener('click', async (e) => {
    if ((e.target === overlay || e.target.closest('[data-close]')) && !working) { overlay.remove(); return; }
    if (!e.target.closest('[data-pdf-go]')) return;
    if (file) { await saveFiles([file], name); return; }
    working = true; go.disabled = true; msg.className = 'copy-msg';
    try {
      const { makeQuestionPdf } = await import('./bookpdf.js');
      const books = new Map();
      for (const e of entries) if (!books.has(e.rec.bookId)) books.set(e.rec.bookId, (await db.get('books', e.rec.bookId)).pdf);
      const marksOf = async (sid, it) => (await db.get('highlights', pkey(sid, it.id))) || {};
      const items = [];
      for (const e of entries) {
        const { rec, f } = e;
        const cs = caseOf(f);
        const parts = [];
        if (cs) parts.push({ label: cs.label, regions: cs.regions, marks: await marksOf(rec.id, cs) });
        parts.push({ label: cs ? f.item.label : '', regions: f.item.regions, marks: await marksOf(rec.id, f.item) });
        items.push({ bookId: rec.bookId, columns: rec.tree.columns, tag: FLAGS[e.tag][1], tagKey: e.tag,
          title: `${f.item.label} - ${rec.title}, LM${f.module.num} ${f.section.title}, p.${f.item.page + 1}`, short: `${f.item.label} - LM${f.module.num} ${f.section.title}`,
          parts, answer: f.item.solution || null });
      }
      const res = await makeQuestionPdf({ books, title: `Question book - ${scopeTitle}${mod ? `, LM${mod.num} ${mod.title}` : ''}`, items, onProgress: (t) => { msg.textContent = t; } });
      file = { blob: new Blob([res.data], { type: 'application/pdf' }), name: `${name}.pdf`, type: 'application/pdf' };
      msg.className = 'copy-msg ok';
      msg.textContent = `Ready: ${res.items} items on ${res.pages} pages, ${res.answers} answer${res.answers === 1 ? '' : 's'} at the back (${(res.data.length / 1048576).toFixed(1)} MB).`;
      go.textContent = 'Save / share the PDF';
    } catch (err) {
      console.error(err);
      msg.className = 'copy-msg bad';
      msg.textContent = `Couldn't make the PDF: ${err.message || err}.`;
    } finally { working = false; go.disabled = false; }
  });
}

// ---------- settings ----------
async function viewSettings() {
  const subs = [...state.subjects.values()];
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  const lastBackup = await db.meta('lastBackup');
  app.innerHTML = shell(`<h1>Settings</h1>
    <section class="card"><h3>Background &amp; mood</h3>${lookPicker()}</section>
    <section class="card"><h3>Books on this iPad</h3>
      ${subs.length ? `<ul class="plain">${subs.map((s) => `<li><b>${esc(s.title)}</b> <span class="muted small">· ${s.tree.modules.length} modules · imported ${new Date(s.importedAt).toLocaleDateString()}</span> <button class="btn small danger" data-remove="${s.id}">Remove</button></li>`).join('')}</ul>` : '<p class="muted">No books yet.</p>'}
      ${importButton()}
      <p class="muted small">Importing the same book again keeps your ticks and highlights.</p>
    </section>
    <section class="card"><h3>Backup</h3>
      <p class="muted small">Saves your ticks, highlights and reading time to one small file (not the PDFs). Keep it in iCloud Drive. ${lastBackup ? `Last backup: ${new Date(lastBackup).toLocaleString()}.` : 'No backup yet.'}</p>
      <button class="btn primary" data-backup>Save backup file</button>
      <label class="btn file-btn">Restore from backup<input type="file" accept=".json,application/json" hidden data-restore></label>
    </section>
    <section class="card"><h3>Export (CSV)</h3>
      <p class="muted small">Makes 4 spreadsheet files (open in Numbers, Excel or Notion): <b>Study log</b> (one row per day: reading, video and practice minutes, items ticked, questions, note), <b>Checklist</b> (every paragraph, example and question with Done yes/no), <b>Modules</b> (progress per module) and <b>Videos</b>. Nothing is sent anywhere; you choose where the files go.</p>
      <button class="btn primary" data-notion>Export (CSV)</button>
      <details class="how"><summary class="small">If you ever want them in Notion</summary><ol class="small">
        <li>Tap <b>Export (CSV)</b> → <b>Save to Files</b> (or pick the Notion app if it's listed).</li>
        <li>In Notion (app or notion.so), open the page you want them in → <b>⋯ → Import → CSV</b> → pick <b>Study log.csv</b>. It becomes a table.</li>
        <li>In that table tap <b>+ Add view → Calendar</b>, and choose <b>Date</b>. Now each day shows your study time on a calendar.</li>
        <li>Import <b>Checklist.csv</b>, <b>Modules.csv</b> and <b>Videos.csv</b> the same way. In Checklist, change the <b>Done</b> column's type to <b>Checkbox</b>.</li>
        <li>To update Notion later, export again and import the new files (Notion makes new tables; delete the old ones).</li>
      </ol></details>
    </section>
    <section class="card"><h3>Storage</h3>
      <p class="muted small">${persisted ? 'Safari has agreed to keep this app\'s data.' : 'Tip: add this app to your Home Screen so Safari keeps its data.'} ${est ? `Using ${(est.usage / 1048576).toFixed(0)} MB.` : ''}</p>
      <p class="muted small">App version: ${APP_VERSION}</p>
    </section>`, { crumbs: [['Library', '#/'], ['Settings']] });
  bindImport();
  bindLookPicker(app);
  app.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
    const s = state.subjects.get(b.dataset.remove);
    if (!confirm(`Remove ${s.title} from this iPad? Your ticks and highlights stay, so importing it again brings them back.`)) return;
    await db.del('subjects', s.id); await db.del('origs', s.id);
    const others = [...state.subjects.values()].filter((x) => x.bookId === s.bookId && x.id !== s.id);
    if (!others.length) { await db.del('books', s.bookId); await setBookIndex((idx) => idx.filter((x) => x.id !== s.bookId)); }
    await loadAll(); route();
  }));
  app.querySelector('[data-notion]').addEventListener('click', async () => {
    const data = { subjects: [...state.subjects.values()], progress: await db.all('progress'), days: await db.all('days'), videos: await db.all('videos'), meta: await db.all('meta') };
    await saveFiles(exportForNotion(data), 'Study Journal for Notion');
  });
  app.querySelector('[data-backup]').addEventListener('click', async () => {
    const data = { app: 'cfa-study-journal', version: 1, savedAt: new Date().toISOString() };
    for (const st of BACKUP_STORES) data[st] = backupRows(st, await db.all(st));
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (await saveFiles([{ name: `cfa-study-backup-${today()}.json`, blob, type: 'application/json' }], 'Study Journal backup')) await db.meta('lastBackup', new Date().toISOString());
  });
  app.querySelector('[data-restore]').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'cfa-study-journal') throw new Error('This is not a backup from this app.');
      if (!confirm('Restore this backup? It merges into what is already on this iPad.')) return;
      for (const st of BACKUP_STORES) for (const row of backupRows(st, data[st] || [])) await db.put(st, row);
      await loadAll();
      alert('Backup restored.');
      route();
    } catch (err) { alert(`Couldn't restore: ${err.message}`); }
  });
}


// ---------- time helpers ----------
const LEVEL2_SUBJECTS = ['Quantitative Methods', 'Economics', 'Financial Statement Analysis', 'Corporate Issuers', 'Equity Valuation',
  'Fixed Income', 'Derivatives', 'Alternative Investments', 'Portfolio Management', 'Ethical and Professional Standards'];
// Books are listed in the curriculum's order, whatever order they were imported in.
function curriculumOrder(title) {
  const t = String(title).toLowerCase();
  const i = LEVEL2_SUBJECTS.findIndex((s) => t.startsWith(s.toLowerCase().split(' ')[0]));
  return i < 0 ? 99 : i;
}
function fmtMin(m) {
  m = Math.round(m || 0);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
}
const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shiftDay = (d, n) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return localDay(x.toISOString()); };

// Reading = what you typed, otherwise what the reader timer counted. Video = sum of logged videos.
function totalsFrom(rec, vids) {
  const reading = rec?.readingMin != null && rec.readingMin !== '' ? +rec.readingMin : Math.round((rec?.readingSec || 0) / 60);
  const video = vids.reduce((n, v) => n + (+v.minutes || 0), 0);
  const practice = +(rec?.practiceMin || 0);
  return { reading, video, practice, total: reading + video + practice };
}
async function dayTotals(date) {
  const rec = await db.get('days', date);
  const vids = await db.byIndex('videos', 'date', date);
  return totalsFrom(rec, vids);
}
function itemsDoneOn(date) {
  const out = [];
  for (const [key, at] of state.progress) {
    if (localDay(at) !== date) continue;
    const i = key.indexOf('/');
    const rec = state.subjects.get(key.slice(0, i));
    const pos = rec?.index.get(key.slice(i + 1));
    if (pos != null) out.push({ rec, at, ...rec.flat[pos] });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------- day view (daily log + video log + what was covered) ----------
async function viewDay(date, presetSid, presetMid) {
  const rec = (await db.get('days', date)) || { date };
  const vids = (await db.byIndex('videos', 'date', date)).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const t = totalsFrom(rec, vids);
  const timerMin = Math.round((rec.readingSec || 0) / 60);
  const done = itemsDoneOn(date);
  const isToday = date === today();

  // group what was covered by subject › module
  const groups = new Map();
  for (const d of done) {
    const k = `${d.rec.id}|${d.module.id}`;
    if (!groups.has(k)) groups.set(k, { rec: d.rec, module: d.module, items: [] });
    groups.get(k).items.push(d);
  }
  const kindsLine = (items) => {
    const c = {};
    for (const d of items) c[d.item.kind] = (c[d.item.kind] || 0) + 1;
    return Object.entries(c).map(([k, n]) => `${n} ${KIND_NAMES[k].toLowerCase()}${n > 1 ? 's' : ''}`).join(' · ');
  };
  const covered = groups.size ? [...groups.values()].map((g) => `<div class="covered">
      <div><b>${esc(g.rec.title)}</b> › <a href="#/s/${g.rec.id}/${g.module.id}">LM${g.module.num} ${esc(g.module.title)}</a></div>
      <div class="muted small">${kindsLine(g.items)}</div>
      <div class="chips">${g.items.map((d) => `<a class="chip kind-${d.item.kind}" href="#/r/${d.rec.id}/${encodeURIComponent(d.item.id)}" title="${esc(d.node.title)}">${esc(d.item.label)}</a>`).join('')}</div>
    </div>`).join('') : `<p class="muted">Nothing ticked ${isToday ? 'yet today' : 'on this day'}. Items you mark done in the reader or checklist show up here by themselves.</p>`;

  const subjOptions = [...new Set([...[...state.subjects.values()].map((s) => s.title), ...LEVEL2_SUBJECTS])];
  const presetSubject = presetSid && state.subjects.get(presetSid)?.title;

  app.innerHTML = shell(`
    <div class="day-head">
      <a class="icon-btn" href="#/day/${shiftDay(date, -1)}" aria-label="Previous day">‹</a>
      <div><div class="eyebrow">${isToday ? 'Today' : 'Daily log'}</div><h1>${esc(dayName(date))}</h1></div>
      <a class="icon-btn" href="#/day/${shiftDay(date, 1)}" aria-label="Next day">›</a>
      ${isToday ? '' : '<a class="btn small" href="#/today">Go to today</a>'}
    </div>
    <div class="tiles">
      <div class="tile t-read"><b data-t="reading">${fmtMin(t.reading)}</b><span>Reading</span></div>
      <div class="tile t-video"><b data-t="video">${fmtMin(t.video)}</b><span>Videos</span></div>
      <div class="tile t-prac"><b data-t="practice">${fmtMin(t.practice)}</b><span>Practice</span></div>
      <div class="tile"><b data-t="total">${fmtMin(t.total)}</b><span>Total</span></div>
      <div class="tile"><b>${done.length}</b><span>Items ticked</span></div>
    </div>

    <section class="card">
      <h3>Time log</h3>
      <div class="form-grid">
        <label>Reading (minutes)<input type="number" min="0" inputmode="numeric" data-f="readingMin" value="${rec.readingMin ?? ''}" placeholder="${timerMin}">
          <small class="muted">The reader timer counted ${fmtMin(timerMin)}. Leave empty to use that, or type your own.</small></label>
        <label>Practice / question bank (minutes)<input type="number" min="0" inputmode="numeric" data-f="practiceMin" value="${rec.practiceMin ?? ''}" placeholder="0"></label>
        <label>Questions attempted<input type="number" min="0" inputmode="numeric" data-f="qAttempted" value="${rec.qAttempted ?? ''}" placeholder="0"></label>
        <label>Questions correct<input type="number" min="0" inputmode="numeric" data-f="qCorrect" value="${rec.qCorrect ?? ''}" placeholder="0"></label>
        <label class="span2">Note for the day<textarea rows="2" data-f="note" placeholder="e.g. Finished heteroskedasticity, revise BP test">${esc(rec.note || '')}</textarea></label>
      </div>
      <p class="muted small saved-msg" data-saved>Saved automatically.</p>
    </section>

    <section class="card">
      <h3>Videos watched</h3>
      ${vids.length ? `<ul class="vid-list">${vids.map((v) => `<li><div><b>${esc(v.lesson || 'Lesson')}</b><div class="muted small">${esc(v.subject)}${v.topic ? ` › ${esc(v.topic)}` : ''}</div></div><span class="vid-min">${fmtMin(v.minutes)}</span><button class="btn small danger" data-del-vid="${esc(v.id)}" aria-label="Delete">✕</button></li>`).join('')}</ul>` : '<p class="muted small">No videos logged for this day.</p>'}
      <div class="form-grid vid-form">
        <label>Subject<select data-v="subject">${subjOptions.map((o) => `<option ${o === (presetSubject || '') ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
        <label>Module / topic<span data-v-module-wrap></span></label>
        <label class="span2">Lesson<input type="text" data-v="lesson" list="lesson-list" placeholder="e.g. 03. Real Estate-Return, Risk-1"><datalist id="lesson-list"></datalist></label>
        <label>Minutes watched<input type="number" min="1" inputmode="numeric" data-v="minutes" placeholder="45"></label>
        <div class="vid-add"><button class="btn primary" data-add-vid>+ Add video</button></div>
      </div>
    </section>

    <section class="card">
      <h3>What I covered</h3>
      ${covered}
    </section>
  `);

  // auto-save the time log
  const save = async () => {
    const cur = (await db.get('days', date)) || { date };
    app.querySelectorAll('[data-f]').forEach((el) => {
      const k = el.dataset.f;
      cur[k] = el.type === 'number' ? (el.value === '' ? null : Math.max(0, +el.value)) : el.value;
    });
    await db.put('days', cur);
    const nt = totalsFrom(cur, vids);
    for (const k of ['reading', 'video', 'practice', 'total']) app.querySelector(`[data-t="${k}"]`).textContent = fmtMin(nt[k]);
    const msg = app.querySelector('[data-saved]');
    msg.textContent = `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
  };
  app.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('change', save));

  // video form: module picker follows the subject
  const allVids = await db.all('videos');
  const subjSel = app.querySelector('[data-v="subject"]');
  const modWrap = app.querySelector('[data-v-module-wrap]');
  const renderModules = () => {
    const srec = [...state.subjects.values()].find((x) => x.title === subjSel.value);
    if (srec) {
      modWrap.innerHTML = `<select data-v="module">${srec.tree.modules.map((m) => `<option value="${m.id}" ${presetSid === srec.id && presetMid === m.id ? 'selected' : ''}>LM${m.num} ${esc(m.title)}</option>`).join('')}</select>`;
    } else {
      modWrap.innerHTML = '<input type="text" data-v="module" placeholder="e.g. 31. Overview of Types of Real Estate Investment">';
    }
    const dl = app.querySelector('#lesson-list');
    const lessons = [...new Set(allVids.filter((v) => v.subject === subjSel.value).map((v) => v.lesson).filter(Boolean))];
    dl.innerHTML = lessons.map((l) => `<option value="${esc(l)}">`).join('');
  };
  subjSel.addEventListener('change', renderModules);
  renderModules();

  app.querySelector('[data-add-vid]').addEventListener('click', async () => {
    const minutes = +app.querySelector('[data-v="minutes"]').value;
    if (!minutes || minutes < 1) { app.querySelector('[data-v="minutes"]').focus(); return; }
    const modEl = app.querySelector('[data-v="module"]');
    const srec = [...state.subjects.values()].find((x) => x.title === subjSel.value);
    const mod = srec && srec.tree.modules.find((m) => m.id === modEl.value);
    await db.put('videos', {
      id: `v${Date.now()}${Math.random().toString(36).slice(2, 6)}`, date, createdAt: new Date().toISOString(),
      subject: subjSel.value, moduleId: mod ? mod.id : null, topic: mod ? `LM${mod.num} ${mod.title}` : modEl.value.trim(),
      lesson: app.querySelector('[data-v="lesson"]').value.trim(), minutes,
    });
    route();
  });
  app.querySelectorAll('[data-del-vid]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this video entry?')) return;
    await db.del('videos', b.dataset.delVid); route();
  }));
}

// ---------- calendar ----------
async function viewCalendar(ym) {
  const [y, mo] = ym.split('-').map(Number);
  const first = new Date(y, mo - 1, 1, 12);
  const daysIn = new Date(y, mo, 0).getDate();
  const startDow = (first.getDay() + 6) % 7; // Monday first
  const allDays = new Map((await db.all('days')).map((d) => [d.date, d]));
  const vidsByDate = new Map();
  for (const v of await db.all('videos')) { if (!vidsByDate.has(v.date)) vidsByDate.set(v.date, []); vidsByDate.get(v.date).push(v); }
  const ticks = new Map();
  for (const at of state.progress.values()) { const d = localDay(at); ticks.set(d, (ticks.get(d) || 0) + 1); }
  const tot = (d) => totalsFrom(allDays.get(d), vidsByDate.get(d) || []);
  const active = (d) => tot(d).total > 0 || (ticks.get(d) || 0) > 0;

  const month = { reading: 0, video: 0, practice: 0, total: 0, ticks: 0, days: 0, q: 0, qc: 0 };
  let best = 1;
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push('<div class="cal-cell empty"></div>');
  for (let day = 1; day <= daysIn; day++) {
    const d = `${ym}-${String(day).padStart(2, '0')}`;
    const t = tot(d), n = ticks.get(d) || 0, rec = allDays.get(d);
    for (const k of ['reading', 'video', 'practice', 'total']) month[k] += t[k];
    month.ticks += n; month.q += +(rec?.qAttempted || 0); month.qc += +(rec?.qCorrect || 0);
    if (t.total > 0 || n > 0) month.days++;
    best = Math.max(best, t.total);
    cells.push({ d, day, t, n, rec });
  }
  const level = (m) => (m <= 0 ? 0 : m < 60 ? 1 : m < 120 ? 2 : m < 240 ? 3 : 4);
  const cellHtml = cells.map((c) => typeof c === 'string' ? c : `
    <a class="cal-cell lv${level(c.t.total)} ${c.d === today() ? 'is-today' : ''}" href="#/day/${c.d}">
      <span class="cal-day">${c.day}</span>
      ${c.t.total ? `<span class="cal-total">${fmtMin(c.t.total)}</span>` : ''}
      ${c.t.total ? `<span class="cal-bar">${['reading', 'video', 'practice'].map((k) => c.t[k] ? `<i class="b-${k}" style="flex:${c.t[k]}"></i>` : '').join('')}</span>` : ''}
      ${c.n ? `<span class="cal-ticks">${c.n} ✓</span>` : ''}
      ${c.rec?.note ? '<span class="cal-note" title="Has a note">✎</span>' : ''}
    </a>`).join('');

  // streak: consecutive active days ending today (or yesterday if nothing yet today)
  let streak = 0, d = today();
  if (!active(d)) d = shiftDay(d, -1);
  while (active(d)) { streak++; d = shiftDay(d, -1); }

  const prev = new Date(y, mo - 2, 1), next = new Date(y, mo, 1);
  const ymOf = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
  const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  // time per subject this month (reader timer by subject + videos)
  const perSubject = new Map();
  for (const c of cells) {
    if (typeof c === 'string') continue;
    for (const [sid, sec] of Object.entries(c.rec?.readingBySubject || {})) {
      const name = state.subjects.get(sid)?.title || sid;
      perSubject.set(name, (perSubject.get(name) || 0) + sec / 60);
    }
    for (const v of vidsByDate.get(c.d) || []) perSubject.set(v.subject, (perSubject.get(v.subject) || 0) + (+v.minutes || 0));
  }
  const subjRows = [...perSubject.entries()].sort((a, b) => b[1] - a[1]);
  const maxSubj = Math.max(1, ...subjRows.map((r) => r[1]));

  app.innerHTML = shell(`
    <div class="day-head">
      <a class="icon-btn" href="#/calendar/${ymOf(prev)}" aria-label="Previous month">‹</a>
      <div><div class="eyebrow">Calendar</div><h1>${esc(monthName)}</h1></div>
      <a class="icon-btn" href="#/calendar/${ymOf(next)}" aria-label="Next month">›</a>
      ${ym === today().slice(0, 7) ? '' : '<a class="btn small" href="#/calendar">This month</a>'}
    </div>
    <div class="tiles">
      <div class="tile"><b>${fmtMin(month.total)}</b><span>Total this month</span></div>
      <div class="tile t-read"><b>${fmtMin(month.reading)}</b><span>Reading</span></div>
      <div class="tile t-video"><b>${fmtMin(month.video)}</b><span>Videos</span></div>
      <div class="tile t-prac"><b>${fmtMin(month.practice)}</b><span>Practice</span></div>
      <div class="tile"><b>${month.ticks}</b><span>Items ticked</span></div>
      <div class="tile"><b>${month.days}</b><span>Days studied</span></div>
      <div class="tile"><b>${streak}</b><span>Day streak</span></div>
      ${month.q ? `<div class="tile"><b>${Math.round(100 * month.qc / month.q)}%</b><span>Questions correct (${month.qc}/${month.q})</span></div>` : ''}
    </div>
    <div class="card cal">
      <div class="cal-grid cal-dow">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => `<div>${x}</div>`).join('')}</div>
      <div class="cal-grid">${cellHtml}</div>
      <div class="legend small muted"><span><i class="b-reading"></i>Reading</span><span><i class="b-video"></i>Videos</span><span><i class="b-practice"></i>Practice</span><span>Darker day = more study time. Tap a day to see or edit it.</span></div>
    </div>
    ${subjRows.length ? `<section class="card"><h3>Time by subject this month</h3>${subjRows.map(([n, m]) => `<div class="subj-row"><span>${esc(n)}</span><div class="bar"><span style="width:${100 * m / maxSubj}%"></span></div><b>${fmtMin(m)}</b></div>`).join('')}</section>` : ''}
  `);
}

// ---------- background moods ----------
const LOOK_KEY = 'study-journal-look';
const look = (() => {
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const def = { mood: 'paper', motion: still ? 'still' : 'on', calmReading: true };
  try { return { ...def, ...JSON.parse(localStorage.getItem(LOOK_KEY) || '{}') }; } catch { return def; }
})();
let stopSky = null;
function applyLook() {
  const m = moodById(look.mood), b = document.body;
  [...b.classList].filter((c) => c.startsWith('mood-')).forEach((c) => b.classList.remove(c));
  b.classList.add(`mood-${m.id}`);
  b.classList.toggle('dark', !!m.dark);
  b.classList.toggle('calm-read', look.calmReading);
  if (m.dark) { b.style.setProperty('--accent', m.accent); b.style.setProperty('--accent-2', m.accent2); b.style.setProperty('--base', m.base); }
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', m.dark ? m.base : '#f4efe6');
  if (stopSky) { stopSky(); stopSky = null; }
  let cv = document.getElementById('sky');
  if (!m.dark) { cv?.remove(); return; }
  if (!cv) { cv = document.createElement('canvas'); cv.id = 'sky'; cv.setAttribute('aria-hidden', 'true'); b.prepend(cv); }
  stopSky = startSky(cv, { mood: m.id, motion: look.motion, calm: () => (b.classList.contains('reading') && look.calmReading ? 0.3 : 1) });
}
function saveLook() { localStorage.setItem(LOOK_KEY, JSON.stringify(look)); applyLook(); }
function lookPicker() {
  return `<div class="look">
    <div class="mood-grid">${MOODS.map((m) => `<button class="mood-tile ${m.id === look.mood ? 'on' : ''}" data-mood="${m.id}" aria-pressed="${m.id === look.mood}">
      <canvas width="180" height="120" data-thumb="${m.id}"></canvas><b>${esc(m.name)}</b><span>${esc(m.note)}</span></button>`).join('')}</div>
    <div class="look-row"><span class="small">Movement</span>
      <div class="seg">${[['on', 'Moving'], ['slow', 'Slow'], ['still', 'Still']].map(([v, t]) => `<button class="${look.motion === v ? 'on' : ''}" data-motion="${v}">${t}</button>`).join('')}</div></div>
    <label class="look-row check-row"><input type="checkbox" data-calm ${look.calmReading ? 'checked' : ''}> <span class="small">Dim and slow the background while I'm reading</span></label>
  </div>`;
}
function bindLookPicker(root) {
  root.querySelectorAll('[data-thumb]').forEach((c) => drawThumb(c, c.dataset.thumb));
  const refresh = () => {
    root.querySelectorAll('[data-mood]').forEach((b) => { b.classList.toggle('on', b.dataset.mood === look.mood); b.setAttribute('aria-pressed', b.dataset.mood === look.mood); });
    root.querySelectorAll('[data-motion]').forEach((b) => b.classList.toggle('on', b.dataset.motion === look.motion));
  };
  root.querySelectorAll('[data-mood]').forEach((b) => b.addEventListener('click', () => { look.mood = b.dataset.mood; saveLook(); refresh(); }));
  root.querySelectorAll('[data-motion]').forEach((b) => b.addEventListener('click', () => { look.motion = b.dataset.motion; saveLook(); refresh(); }));
  root.querySelector('[data-calm]')?.addEventListener('change', (e) => { look.calmReading = e.target.checked; saveLook(); });
}
function openMoodSheet() {
  const overlay = document.createElement('div');
  overlay.className = 'modal mood-modal';
  overlay.innerHTML = `<div class="modal-card mood-card"><div class="mood-head"><h3>Pick a mood</h3><button class="icon-btn" data-close aria-label="Close">✕</button></div>${lookPicker()}</div>`;
  document.body.append(overlay);
  bindLookPicker(overlay);
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); window.removeEventListener('hashchange', close); };
  window.addEventListener('hashchange', close);
  const onEsc = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onEsc);
  overlay.addEventListener('click', (e) => { if (e.target === overlay || e.target.closest('[data-close]')) close(); });
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-mood-open]')) openMoodSheet(); });

// ---------- search (Open Notebook's text search, offline) ----------
async function viewSearch(q) {
  const subs = [...state.subjects.values()];
  app.innerHTML = shell(`<h1>Search all books</h1>
    <form class="search-form" data-search-form role="search">
      <input type="search" data-q value="${esc(q)}" placeholder='Words, or "an exact phrase"' autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Search all books">
      <button class="btn primary">Search</button></form>
    <div data-results aria-live="polite"></div>`, { crumbs: [['Library', '#/'], ['Search']] });
  const input = app.querySelector('[data-q]'), box = app.querySelector('[data-results]');
  let shown = 60;
  const render = () => {
    const v = input.value.trim();
    const noText = subs.filter((r) => !hasText(r));
    const old = noText.length ? `<p class="muted small search-note">${noText.map((r) => esc(r.title)).join(', ')} ${noText.length === 1 ? 'was' : 'were'} imported before search existed. Import ${noText.length === 1 ? 'it' : 'them'} again from the a-Shell list to include ${noText.length === 1 ? 'it' : 'them'}. Your ticks and highlights stay.</p>` : '';
    if (!subs.length) { box.innerHTML = '<p class="muted">Import a book first, then you can search every paragraph, example and question in it.</p>'; return; }
    if (!v) {
      box.innerHTML = `<div class="card search-tips"><b>Search every book at once</b>
        <ul class="small muted"><li>Type a few words: <i>unit root</i>, <i>cap rate</i>, <i>Durbin Watson</i>. Every word must appear.</li>
        <li>Use quotes for an exact phrase: <i>"log-linear"</i>.</li>
        <li>Word endings don't matter: <i>swap</i> also finds <i>swaps</i>.</li>
        <li>Tap a result to open that paragraph. Press <kbd>/</kbd> anywhere to come back here.</li></ul></div>${old}`;
      return;
    }
    const pool = subs.filter(hasText);
    const res = runSearch(pool, v, { limit: Infinity });
    const per = new Map();
    for (const r of res.results) per.set(r.rec.id, (per.get(r.rec.id) || 0) + 1);
    const only = state.searchIn && per.has(state.searchIn) ? state.searchIn : '';
    const list = only ? res.results.filter((r) => r.rec.id === only) : res.results;
    const chips = per.size > 1 ? `<div class="chips search-chips"><button class="chip ${only ? '' : 'on'}" data-in="">All books · ${res.total}</button>${pool.filter((r) => per.has(r.id)).map((r) => `<button class="chip ${only === r.id ? 'on' : ''}" data-in="${r.id}">${esc(r.title)} · ${per.get(r.id)}</button>`).join('')}</div>` : '';
    const mods = res.modules.length ? `<div class="eyebrow">Modules</div><div class="search-mods">${res.modules.map(({ rec, m }) => `<a class="chip" href="#/s/${rec.id}/${m.id}">${esc(rec.title)} › LM${m.num} ${esc(m.title)}</a>`).join('')}</div>` : '';
    const hits = list.slice(0, shown).map((r) => {
      const done = isDone(r.rec.id, r.f.item.id);
      return `<a class="card search-hit ${done ? 'done' : ''}" href="#/r/${r.rec.id}/${encodeURIComponent(r.f.item.id)}">
        <div class="small muted">${esc(r.rec.title)} › LM${r.f.module.num} ${esc(r.f.module.title)} › ${esc(r.f.node.title)}</div>
        <div class="search-label"><b>${esc(r.f.item.label)}</b> <span class="muted small">· p.${r.f.item.page + 1}${done ? ' · ✓ done' : ''}</span></div>
        <p class="search-snip">${snippet(r, res.terms, esc)}</p></a>`;
    }).join('');
    box.innerHTML = `<p class="muted small">${res.total ? `${res.total} place${res.total === 1 ? '' : 's'} found` : 'Nothing found. Try fewer or shorter words.'}</p>${chips}${mods}
      <div class="search-list">${hits}</div>${list.length > shown ? `<button class="btn" data-more>Show more (${list.length - shown} left)</button>` : ''}${old}`;
  };
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { shown = 60; history.replaceState(null, '', `#/search/${encodeURIComponent(input.value)}`); render(); }, 200); });
  app.querySelector('[data-search-form]').addEventListener('submit', (e) => { e.preventDefault(); input.blur(); clearTimeout(t); history.replaceState(null, '', `#/search/${encodeURIComponent(input.value)}`); render(); });
  box.addEventListener('click', (e) => {
    const c = e.target.closest('[data-in]');
    if (c) { state.searchIn = c.dataset.in; shown = 60; render(); return; }
    if (e.target.closest('[data-more]')) { shown += 60; render(); }
  });
  render();
  if (!q) input.focus();
}
// Press / (or ⌘K) anywhere to search.
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); location.hash = '#/search'; }
});

// ---------- progress ----------
async function viewProgress() {
  const model = await buildProgress({ state, db, esc, fmtMin, totalsFrom, LEVEL2_SUBJECTS, today, localDay, shiftDay });
  app.innerHTML = shell(model.html, { wide: true });
  const still = look.motion === 'still' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const cleanup = bindProgress(app, model, { db, still, rerender: () => route() });
  leaveView = cleanup;
}

// ---------- start ----------
// A new version was installed in the background (a-Shell served a newer app). Reload at a quiet moment.
function newVersionReady() {
  const quiet = !importing && !document.querySelector('.modal') && !document.activeElement?.matches('input, textarea')
    && ['', '#', '#/', '#/settings'].includes(location.hash);
  if (quiet) { location.reload(); return; }
  if (document.querySelector('.update-bar')) return;
  const bar = document.createElement('div');
  bar.className = 'update-bar';
  bar.innerHTML = 'A new version of the app is ready. <button class="btn small primary">Reload</button>';
  bar.querySelector('button').onclick = () => location.reload();
  document.body.appendChild(bar);
}
(async function main() {
  applyLook();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    let firstSetup = !navigator.serviceWorker.controller; // the very first install takes over once; that's not an update
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (firstSetup) { firstSetup = false; return; } newVersionReady(); });
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
  }
  await loadAll();
  route();
  checkAShell();
})();
