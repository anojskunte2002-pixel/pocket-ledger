import { db, askPersistence } from './db.js';
import { extractPdf, openPdf, renderPage } from './pdf.js';
import { importBook } from './importer.js';

// ---------- state ----------
const state = {
  subjects: new Map(),  // id → { id, bookId, title, tree, flat: [items in reading order], index: Map(itemId → position) }
  progress: new Map(),  // "subjectId/itemId" → doneAt ISO
  docs: new Map(),      // bookId → pdf.js document
  highlightColor: 'yellow',
  highlighter: false,
};
const app = document.getElementById('app');
const KIND_NAMES = { para: 'Para', example: 'Example', check: 'Check', exhibit: 'Exhibit', question: 'Question', case: 'Case', summary: 'Summary' };
const COLORS = { yellow: 'rgba(255, 214, 64, 0.42)', green: 'rgba(120, 200, 110, 0.38)', pink: 'rgba(240, 120, 160, 0.34)' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const pkey = (sid, itemId) => `${sid}/${itemId}`;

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
  subs.sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.title.localeCompare(b.title));
  state.subjects = new Map(subs.map((s) => [s.id, indexSubject(s)]));
  const prog = await db.all('progress');
  state.progress = new Map(prog.map((p) => [p.key, p.doneAt]));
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
  [/^#\/settings$/, viewSettings],
];
let leaveView = null;
async function route() {
  if (leaveView) { leaveView(); leaveView = null; }
  const h = decodeURIComponent(location.hash || '#/');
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
      <a class="brand" href="#/"><span class="brand-mark">❦</span> The Study Journal</a>
      <nav class="tabs"><a href="#/" class="${location.hash.length < 3 ? 'on' : ''}">Library</a><a href="#/settings" class="${location.hash === '#/settings' ? 'on' : ''}">Settings</a></nav>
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
  const doneAll = subs.reduce((n, r) => n + countDone(r.id, itemsOfSubject(r)), 0);
  const doneToday = [...state.progress.values()].filter((d) => d.slice(0, 10) === new Date().toISOString().slice(0, 10)).length;
  const dayRec = await db.get('days', today());
  const mins = Math.round((dayRec?.readingSec || 0) / 60);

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
        <div class="stat"><b>${mins}</b><span>min read today</span></div>
        <div class="stat"><b>${pct(doneAll, allItems.length)}%</b><span>overall</span></div>
      </div>
    </section>
    ${cont}
    <h2 class="section-title">Subjects</h2>
    ${subs.length ? `<div class="grid">${cards}</div>` : `<div class="empty card"><h3>Import your first book</h3><p class="muted">Pick a CFA curriculum PDF, or a CollaNote <b>.cnote</b> export, from the Files app. It stays on this iPad.</p>${importButton()}</div>`}
    ${subs.length ? `<div class="import-row">${importButton('Import another book')}</div>` : ''}
  `);
  bindImport();
}

function importButton(label = 'Import a book') {
  return `<label class="btn primary file-btn">${esc(label)}<input type="file" accept=".pdf,.cnote,application/pdf" hidden data-import></label>`;
}

function bindImport() {
  app.querySelectorAll('[data-import]').forEach((inp) => inp.addEventListener('change', async () => {
    const file = inp.files[0];
    if (file) await runImport(file);
    inp.value = '';
  }));
}

async function runImport(file) {
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<div class="modal-card"><h3>Importing ${esc(file.name)}</h3><p class="muted small" data-msg>Reading the file…</p>${bar(0, 1)}</div>`;
  document.body.appendChild(overlay);
  const setP = (p, msg) => { overlay.querySelector('.bar span').style.width = `${Math.round(p * 100)}%`; if (msg) overlay.querySelector('[data-msg]').textContent = msg; };
  try {
    const raw = new Uint8Array(await file.arrayBuffer());
    const pdfBytes = extractPdf(raw);
    setP(0.02, 'Finding learning modules, paragraphs and examples…');
    const doc = await openPdf(pdfBytes);
    const result = await importBook(doc, { onProgress: (p) => setP(p) });
    const bookId = `book-${slug(result.subjects.map((s) => s.title).join('-'))}`;
    await db.put('books', { id: bookId, title: file.name, pdf: pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength), importedAt: new Date().toISOString(), pageSize: result.pageSize });
    state.docs.delete(bookId);
    for (const tree of result.subjects) {
      const id = slug(tree.title);
      const rec = { id, bookId, title: tree.title, tree, importedAt: new Date().toISOString() };
      await db.put('subjects', rec);
    }
    await askPersistence();
    await loadAll();
    overlay.remove();
    const first = slug(result.subjects[0].title);
    location.hash = `#/s/${first}`;
    if (location.hash === `#/s/${first}`) route();
  } catch (e) {
    console.error(e);
    overlay.querySelector('.modal-card').innerHTML = `<h3>Couldn't import this file</h3><p>${esc(e.message)}</p><button class="btn" data-close>Close</button>`;
    overlay.querySelector('[data-close]').onclick = () => overlay.remove();
  }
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
  app.innerHTML = shell(`<h1>${esc(rec.title)}</h1><p class="muted">${countsLine(rec.tree.counts)}</p><div class="list">${rows}</div>`, { crumbs: [['Library', '#/'], [rec.title]] });
}

function itemRow(sid, it) {
  const done = isDone(sid, it.id);
  return `<li class="item ${done ? 'done' : ''} kind-${it.kind}">
    <button class="check" data-toggle="${esc(it.id)}" aria-pressed="${done}" aria-label="Mark ${esc(it.label)} as ${done ? 'not done' : 'done'}">${done ? '✓' : ''}</button>
    <a class="item-link" href="#/r/${sid}/${encodeURIComponent(it.id)}">
      <span class="item-label">${esc(it.label)}</span>
      <span class="item-preview">${esc(it.preview)}</span>
      <span class="item-page">p.${it.page + 1}</span>
    </a></li>`;
}

function nodeBlock(sid, node, depth) {
  const items = depth === 0 ? itemsOfSection(node) : itemsOfNode(node);
  const d = countDone(sid, items);
  const own = node.items.length ? `<ul class="items">${node.items.map((it) => itemRow(sid, it)).join('')}</ul>` : '';
  const subs = depth === 0 ? node.subsections.map((ss) => nodeBlock(sid, ss, 1)).join('') : '';
  const tag = depth === 0 ? 'h3' : 'h4';
  return `<details class="node depth-${depth}" ${depth === 0 && d < items.length ? 'open' : ''} ${depth === 1 ? 'open' : ''}>
    <summary><${tag}>${esc(node.title)}</${tag}><span class="muted small">${d}/${items.length}</span>${bar(d, items.length)}</summary>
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
  const hl = (await db.all('highlights')).filter((h) => h.key.startsWith(`${sid}/${mid}.`) && h.marks.length).length;
  app.innerHTML = shell(`
    <div class="module-head">
      <div><div class="eyebrow">Learning Module ${m.num}</div><h1>${esc(m.title)}</h1>
      <p class="muted">${countsLine(m.counts)} · ${d} of ${items.length} done</p></div>
      <div class="module-actions">
        ${firstOpen ? `<a class="btn primary" href="#/r/${sid}/${encodeURIComponent(firstOpen.id)}">${d ? 'Continue' : 'Start reading'} →</a>` : ''}
        <a class="btn" href="#/h/${sid}/${mid}">My highlights${hl ? ` (${hl})` : ''}</a>
      </div>
    </div>
    ${bar(d, items.length)}
    <div class="tree">${m.sections.map((s) => nodeBlock(sid, s, 0)).join('')}</div>
  `, { crumbs: [['Library', '#/'], [rec.title, `#/s/${sid}`], [`LM ${m.num}`]] });

  app.querySelector('.tree').addEventListener('click', async (e) => {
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
  document.body.classList.add('reading');
  app.innerHTML = `
    <header class="reader-top">
      <a class="icon-btn" href="#/s/${sid}/${f.module.id}" aria-label="Back to module">←</a>
      <div class="reader-where">
        <div class="small muted">LM${f.module.num} › ${esc(f.section.title)}${f.node !== f.section ? ` › ${esc(f.node.title)}` : ''}</div>
        <div class="reader-title">${esc(it.label)} <span class="muted">· ${nth} of ${siblings.length} · p.${it.page + 1}</span></div>
      </div>
      <div class="hl-tools" role="group" aria-label="Highlighter">
        <button class="icon-btn ${state.highlighter ? 'on' : ''}" data-hl-toggle title="Highlighter (H)" aria-pressed="${state.highlighter}">✎</button>
        ${Object.keys(COLORS).map((c) => `<button class="swatch sw-${c} ${state.highlightColor === c ? 'on' : ''}" data-color="${c}" aria-label="${c} highlighter"></button>`).join('')}
      </div>
    </header>
    <main class="reader-body"><div class="page-crops" data-crops><div class="loading">Opening page ${it.page + 1}…</div></div>
      ${it.solution ? `<div class="solution-wrap"><button class="btn" data-solution>Show solution</button><div class="page-crops" data-sol hidden></div></div>` : ''}
    </main>
    <footer class="reader-bar">
      <button class="btn" data-go="${prev ? esc(prev.id) : ''}" ${prev ? '' : 'disabled'}>◀ Prev</button>
      <button class="btn primary big" data-done>${done ? '✓ Done · Next' : 'Mark done & next'} <kbd>Space</kbd></button>
      <button class="btn" data-go="${next ? esc(next.id) : ''}" ${next ? '' : 'disabled'}>Next ▶</button>
    </footer>`;

  const doc = await getDoc(rec.bookId);
  const marksRec = (await db.get('highlights', pkey(sid, it.id))) || { key: pkey(sid, it.id), marks: [] };
  const crops = app.querySelector('[data-crops]');
  await drawCrops(crops, doc, rec.bookId, it.regions, it, marksRec, rec.tree.columns);

  const go = (id) => { if (id) location.hash = `#/r/${sid}/${encodeURIComponent(id)}`; };
  const markAndNext = async () => {
    await setDone(sid, it.id, true);
    const n = nextUnread(rec, it.id) || next;
    if (n) go(n.id); else location.hash = `#/s/${sid}/${f.module.id}`;
  };
  app.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
  app.querySelector('[data-done]').addEventListener('click', markAndNext);
  app.querySelector('[data-hl-toggle]').addEventListener('click', (e) => {
    state.highlighter = !state.highlighter;
    e.currentTarget.classList.toggle('on', state.highlighter);
    e.currentTarget.setAttribute('aria-pressed', state.highlighter);
    document.body.classList.toggle('hl-mode', state.highlighter);
  });
  document.body.classList.toggle('hl-mode', state.highlighter);
  app.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
    state.highlightColor = b.dataset.color;
    app.querySelectorAll('[data-color]').forEach((x) => x.classList.toggle('on', x === b));
    if (!state.highlighter) app.querySelector('[data-hl-toggle]').click();
  }));
  const solBtn = app.querySelector('[data-solution]');
  if (solBtn) solBtn.addEventListener('click', async () => {
    const box = app.querySelector('[data-sol]');
    box.hidden = !box.hidden;
    solBtn.textContent = box.hidden ? 'Show solution' : 'Hide solution';
    if (!box.hidden && !box.childElementCount) await drawCrops(box, doc, rec.bookId, it.solution, null, null, rec.tree.columns);
  });

  const onKey = (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); markAndNext(); }
    else if (e.key === 'ArrowRight') go(next?.id);
    else if (e.key === 'ArrowLeft') go(prev?.id);
    else if (e.key === 'h' || e.key === 'H') app.querySelector('[data-hl-toggle]').click();
    else if (e.key === 'Escape') location.hash = `#/s/${sid}/${f.module.id}`;
  };
  document.addEventListener('keydown', onKey);
  const stopTimer = startReadingTimer();
  leaveView = () => { document.removeEventListener('keydown', onKey); document.body.classList.remove('reading', 'hl-mode'); stopTimer(); };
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
    wrap.append(c, overlay);
    container.appendChild(wrap);
    if (item && marksRec) attachHighlighter(wrap, overlay, { reg, x0, scale, cssScale, boxes, marksRec });
  }
}

function attachHighlighter(wrap, overlay, ctx) {
  const { reg, x0, scale, cssScale, boxes, marksRec } = ctx;
  const g = overlay.getContext('2d');
  const paint = (preview) => {
    g.clearRect(0, 0, overlay.width, overlay.height);
    for (const m of [...marksRec.marks.filter((m) => m.page === reg.page), ...(preview || [])]) {
      g.fillStyle = COLORS[m.color] || COLORS.yellow;
      g.fillRect((m.x0 - x0) * scale, (m.y0 - reg.y0) * scale, (m.x1 - m.x0) * scale, (m.y1 - m.y0) * scale);
    }
  };
  paint();
  const toPage = (e) => {
    const r = wrap.getBoundingClientRect();
    return { x: x0 + (e.clientX - r.left) / cssScale, y: reg.y0 + (e.clientY - r.top) / cssScale };
  };
  const lineAt = (y) => {
    let best = -1, bestD = 1e9;
    boxes.forEach((b, i) => { const d = y < b[1] ? b[1] - y : y > b[2] ? y - b[2] : 0; if (d < bestD) { bestD = d; best = i; } });
    return bestD < 10 ? best : -1;
  };
  const marksBetween = (a, b) => {
    let [s, e] = a.line <= b.line ? [a, b] : [b, a];
    if (s.line === e.line && s.x > e.x) [s, e] = [e, s];
    const out = [];
    for (let i = s.line; i <= e.line; i++) {
      const bx = boxes[i];
      const left = i === s.line ? Math.max(bx[3], s.x) : bx[3];
      const right = i === e.line ? Math.min(bx[4], e.x) : bx[4];
      if (right - left > 2) out.push({ page: reg.page, y0: bx[1], y1: bx[2], x0: left, x1: right, color: state.highlightColor });
    }
    return out;
  };
  let start = null, preview = null;
  // On iPad, stop Apple Pencil from scrolling the page so a Pencil drag always highlights.
  const stylus = (e) => [...e.touches].some((t) => t.touchType === 'stylus');
  wrap.addEventListener('touchstart', (e) => { if (stylus(e)) e.preventDefault(); }, { passive: false });
  wrap.addEventListener('touchmove', (e) => { if (stylus(e)) e.preventDefault(); }, { passive: false });
  wrap.addEventListener('pointerdown', (e) => {
    const active = state.highlighter || e.pointerType === 'pen';
    if (!active) return;
    const p = toPage(e);
    const line = lineAt(p.y);
    if (line < 0) return;
    e.preventDefault();
    // Tapping an existing highlight removes it.
    const hit = marksRec.marks.findIndex((m) => m.page === reg.page && p.y >= m.y0 && p.y <= m.y1 && p.x >= m.x0 && p.x <= m.x1);
    start = { line, x: p.x, hit, moved: false };
    wrap.setPointerCapture(e.pointerId);
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!start) return;
    const p = toPage(e);
    const line = lineAt(p.y);
    if (line < 0) return;
    if (Math.abs(p.x - start.x) > 4 || line !== start.line) start.moved = true;
    preview = marksBetween(start, { line, x: p.x });
    paint(preview);
  });
  const finish = async () => {
    if (!start) return;
    if (!start.moved && start.hit >= 0) marksRec.marks.splice(start.hit, 1);
    else if (preview && preview.length) marksRec.marks.push(...preview);
    start = null; preview = null;
    paint();
    await db.put('highlights', marksRec);
  };
  wrap.addEventListener('pointerup', finish);
  wrap.addEventListener('pointercancel', () => { start = null; preview = null; paint(); });
}

// Counts reading time while the reader is open and you're active (pauses after 3 idle minutes).
function startReadingTimer() {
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
    if (h && h.marks.length) entries.push({ it, node, marks: h.marks });
  }
  app.innerHTML = shell(`<h1>My highlights</h1><p class="muted">LM${m.num} ${esc(m.title)} · ${entries.length} item${entries.length === 1 ? '' : 's'} with highlights</p>
    ${entries.length ? entries.map((e, i) => `<section class="card hl-entry"><div class="small muted">${esc(e.node.title)} · <a href="#/r/${sid}/${encodeURIComponent(e.it.id)}">${esc(e.it.label)}, p.${e.it.page + 1}</a></div><div class="page-crops" data-hl="${i}"></div></section>`).join('')
    : '<div class="empty card"><p>No highlights in this module yet. In the reader, tap ✎ (or press H) and drag along a line. With Apple Pencil you can just drag.</p></div>'}`,
  { crumbs: [['Library', '#/'], [rec.title, `#/s/${sid}`], [`LM ${m.num}`, `#/s/${sid}/${mid}`], ['Highlights']] });
  if (!entries.length) return;
  const doc = await getDoc(rec.bookId);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    // One cut-out per highlighted line group, showing just those lines.
    const regs = [];
    for (const mk of [...e.marks].sort((a, b) => a.page - b.page || a.y0 - b.y0)) {
      const last = regs[regs.length - 1];
      if (last && last.page === mk.page && mk.y0 - last.y1 < 16) last.y1 = Math.max(last.y1, mk.y1 + 2);
      else regs.push({ page: mk.page, y0: mk.y0 - 2, y1: mk.y1 + 2 });
    }
    await drawCrops(app.querySelector(`[data-hl="${i}"]`), doc, rec.bookId, regs, e.it, { key: pkey(sid, e.it.id), marks: e.marks }, rec.tree.columns);
  }
}

// ---------- settings ----------
async function viewSettings() {
  const subs = [...state.subjects.values()];
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  const lastBackup = await db.meta('lastBackup');
  app.innerHTML = shell(`<h1>Settings</h1>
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
    <section class="card"><h3>Storage</h3>
      <p class="muted small">${persisted ? 'Safari has agreed to keep this app\'s data.' : 'Tip: add this app to your Home Screen so Safari keeps its data.'} ${est ? `Using ${(est.usage / 1048576).toFixed(0)} MB.` : ''}</p>
    </section>`, { crumbs: [['Library', '#/'], ['Settings']] });
  bindImport();
  app.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
    const s = state.subjects.get(b.dataset.remove);
    if (!confirm(`Remove ${s.title} from this iPad? Your ticks and highlights stay, so importing it again brings them back.`)) return;
    await db.del('subjects', s.id);
    const others = [...state.subjects.values()].filter((x) => x.bookId === s.bookId && x.id !== s.id);
    if (!others.length) await db.del('books', s.bookId);
    await loadAll(); route();
  }));
  app.querySelector('[data-backup]').addEventListener('click', async () => {
    const data = { app: 'cfa-study-journal', version: 1, savedAt: new Date().toISOString() };
    for (const st of ['progress', 'highlights', 'days', 'meta']) data[st] = await db.all(st);
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `cfa-study-backup-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    await db.meta('lastBackup', new Date().toISOString());
  });
  app.querySelector('[data-restore]').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'cfa-study-journal') throw new Error('This is not a backup from this app.');
      if (!confirm('Restore this backup? It merges into what is already on this iPad.')) return;
      for (const st of ['progress', 'highlights', 'days', 'meta']) for (const row of data[st] || []) await db.put(st, row);
      await loadAll();
      alert('Backup restored.');
      route();
    } catch (err) { alert(`Couldn't restore: ${err.message}`); }
  });
}

// ---------- start ----------
(async function main() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
  await loadAll();
  route();
})();
