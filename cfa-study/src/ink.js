// Pen tools for the reader: highlighter, pen, eraser, undo, and a lined writing space under each item.
// Everything is stored with the item's highlights record (store "highlights"), so it is in backups:
//   marks: [{ page, y0, y1, x0, x1, color }]            highlights, in page points
//   ink:   [{ page, color, w, pts: [[x, y], …] }]        pen strokes on the page, in page points
//   pad:   { h, strokes: [{ color, w, pts }] }          the writing space, in units where its width = 1000

export const HL_COLORS = { yellow: 'rgba(255, 214, 64, 0.42)', green: 'rgba(120, 200, 110, 0.38)', pink: 'rgba(240, 120, 160, 0.34)' };
export const PEN_COLORS = { ink: '#1d2433', blue: '#1f5fd1', red: '#d0353a', green: '#1d8a4c' };
const PAGE_PEN_W = 1.1;     // page points
const PAD_PEN_W = 3.2;      // pad units
const PAD_START_H = 520, PAD_GROW = 420;

const painters = new WeakMap();   // record → Set of repaint functions (one per cut-out, plus the pad)
const undoStacks = new WeakMap(); // record → [steps]; a step is [[record, snapshot], …] (the eraser can touch several paragraphs' marks)
const repaintAll = (rec) => { for (const p of painters.get(rec) || []) p(); };
const addPainter = (rec, fn) => { if (!painters.has(rec)) painters.set(rec, new Set()); painters.get(rec).add(fn); };
const snapshot = (rec) => JSON.stringify({ marks: rec.marks, ink: rec.ink || [], pad: rec.pad || null });
function pushStep(rec, step) {
  if (!undoStacks.has(rec)) undoStacks.set(rec, []);
  const s = undoStacks.get(rec);
  s.push(step);
  if (s.length > 60) s.shift();
}
const remember = (rec) => pushStep(rec, [[rec, snapshot(rec)]]);
export const canUndo = (rec) => (undoStacks.get(rec) || []).length > 0;
export async function undo(rec, env) {
  const s = undoStacks.get(rec);
  if (!s?.length) return false;
  for (const [r, snap] of s.pop()) {
    const prev = JSON.parse(snap);
    r.marks = prev.marks; r.ink = prev.ink; r.pad = prev.pad;
    repaintAll(r);
    await env.save(r);
  }
  return true;
}
export const hasInk = (rec) => !!(rec && (rec.marks?.length || rec.ink?.length || rec.pad?.strokes?.length));

// Which tool a pointer uses. With no tool picked, Apple Pencil highlights on the page and writes in the writing space.
// Once a Pencil has been used, fingers never draw (so your palm doesn't), they just scroll.
function toolFor(e, env, onPad) {
  const { state } = env;
  if (e.pointerType === 'pen' && !state.sawPencil) { state.sawPencil = true; env.onPencil?.(); }
  if (e.pointerType === 'touch' && state.sawPencil) return null;
  if (state.tool !== 'none') return state.tool === 'highlight' && onPad ? 'pen' : state.tool;
  if (e.pointerType === 'pen') return onPad ? 'pen' : 'highlight';
  return null;
}

// Smooth line through the points (curves through the midpoints).
function stroke(g, pts, map, width, color) {
  if (!pts.length) return;
  g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width; g.lineCap = 'round'; g.lineJoin = 'round';
  const p = pts.map(map);
  if (p.length === 1) { g.beginPath(); g.arc(p[0][0], p[0][1], width / 2, 0, Math.PI * 2); g.fill(); return; }
  g.beginPath(); g.moveTo(p[0][0], p[0][1]);
  for (let i = 1; i < p.length - 1; i++) { const mx = (p[i][0] + p[i + 1][0]) / 2, my = (p[i][1] + p[i + 1][1]) / 2; g.quadraticCurveTo(p[i][0], p[i][1], mx, my); }
  g.lineTo(p[p.length - 1][0], p[p.length - 1][1]); g.stroke();
}
const near = (pts, x, y, r) => pts.some(([px, py], i) => {
  if (Math.hypot(px - x, py - y) <= r) return true;
  const q = pts[i + 1]; if (!q) return false;            // distance to the segment to the next point
  const dx = q[0] - px, dy = q[1] - py, L = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / L));
  return Math.hypot(px + t * dx - x, py + t * dy - y) <= r;
});
// Points every few units between two eraser positions, so a fast swipe can't jump over a stroke.
const along = (a, b, step) => { if (!a) return [b]; const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); return Array.from({ length: n }, (_, i) => [a[0] + (b[0] - a[0]) * (i + 1) / n, a[1] + (b[1] - a[1]) * (i + 1) / n]); };
const capture = (el, e) => { try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } };
const points = (e) => (e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]);
// Stop Apple Pencil (and, while drawing with a finger, the finger) from scrolling the page.
function holdTouches(el, env, active) {
  const block = (e) => { if ([...e.touches].some((t) => t.touchType === 'stylus') || active()) e.preventDefault(); };
  el.addEventListener('touchstart', block, { passive: false });
  el.addEventListener('touchmove', block, { passive: false });
}

// ---------- on the page ----------
// ctx.targetAt(p) (book view): which paragraph a new mark belongs to, as { rec, boxes } (boxes: its lines on this page).
// Returns a function that unhooks the page (for pages scrolled far away).
export function attachInk(wrap, hlCanvas, inkCanvas, ctx, env) {
  const { reg, x0, scale, cssScale, rec } = ctx;
  const all = [rec, ...(ctx.others || [])]; // others: the other paragraphs on this page (whole-page and book view)
  const targetAt = ctx.targetAt || (() => ({ rec, boxes: ctx.boxes }));
  for (const r of all) { r.ink ||= []; r.marks ||= []; }
  const gh = hlCanvas.getContext('2d'), gi = inkCanvas.getContext('2d');
  const map = ([x, y]) => [(x - x0) * scale, (y - reg.y0) * scale];
  let live = null, preview = null;
  const paint = () => {
    gh.clearRect(0, 0, hlCanvas.width, hlCanvas.height);
    for (const m of [...all.flatMap((r) => r.marks.filter((m) => m.page === reg.page)), ...(preview || [])]) {
      gh.fillStyle = HL_COLORS[m.color] || HL_COLORS.yellow;
      gh.fillRect((m.x0 - x0) * scale, (m.y0 - reg.y0) * scale, (m.x1 - m.x0) * scale, (m.y1 - m.y0) * scale);
    }
    gi.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
    for (const s of [...all.flatMap((r) => r.ink.filter((s) => s.page === reg.page)), ...(live ? [live] : [])]) stroke(gi, s.pts, map, s.w * scale, PEN_COLORS[s.color] || PEN_COLORS.ink);
  };
  for (const r of all) addPainter(r, paint);
  paint();
  const detach = () => { for (const r of all) painters.get(r)?.delete(paint); };
  const toPage = (e) => { const r = wrap.getBoundingClientRect(); return { x: x0 + (e.clientX - r.left) / cssScale, y: reg.y0 + (e.clientY - r.top) / cssScale, page: reg.page }; };
  wrap._toPage = toPage;
  const lineAt = (y, boxes) => {
    let best = -1, bestD = 1e9;
    boxes.forEach((b, i) => { const d = y < b[1] ? b[1] - y : y > b[2] ? y - b[2] : 0; if (d < bestD) { bestD = d; best = i; } });
    return bestD < 10 ? best : -1;
  };
  const marksBetween = (a, b, boxes) => {
    let [s, e] = a.line <= b.line ? [a, b] : [b, a];
    if (s.line === e.line && s.x > e.x) [s, e] = [e, s];
    const out = [];
    for (let i = s.line; i <= e.line; i++) {
      const bx = boxes[i];
      const left = i === s.line ? Math.max(bx[3], s.x) : bx[3];
      const right = i === e.line ? Math.min(bx[4], e.x) : bx[4];
      if (right - left > 2) out.push({ page: reg.page, y0: bx[1], y1: bx[2], x0: left, x1: right, color: env.state.highlightColor });
    }
    return out;
  };
  // Rubs out pen marks and highlights under the eraser, whichever paragraph on the page they belong to.
  const erase = (p, act) => {
    const rad = 7 / cssScale + 3;
    let hit = false;
    for (const r of all) {
      const ink = r.ink.filter((s) => !(s.page === reg.page && near(s.pts, p.x, p.y, rad)));
      const marks = r.marks.filter((m) => !(m.page === reg.page && p.y >= m.y0 - 2 && p.y <= m.y1 + 2 && p.x >= m.x0 - 2 && p.x <= m.x1 + 2));
      if (ink.length === r.ink.length && marks.length === r.marks.length) continue;
      if (!act.before.has(r)) act.before.set(r, snapshot(r));
      r.ink = ink; r.marks = marks; hit = true;
    }
    return hit;
  };
  let act = null; // { tool, … }
  holdTouches(wrap, env, () => env.state.tool !== 'none' && !env.state.sawPencil);
  wrap.addEventListener('pointerdown', (e) => {
    if (document.body.classList.contains('splitting')) return;
    const tool = toolFor(e, env, false);
    if (!tool) return;
    const p = toPage(e);
    const t = tool === 'eraser' ? { rec } : targetAt(p);
    if (!t?.rec) return;
    if (tool === 'highlight') {
      const boxes = t.boxes || [];
      const line = lineAt(p.y, boxes);
      if (line < 0) return;
      const hit = t.rec.marks.findIndex((m) => m.page === reg.page && p.y >= m.y0 && p.y <= m.y1 && p.x >= m.x0 && p.x <= m.x1);
      act = { tool, rec: t.rec, boxes, line, x: p.x, hit, moved: false };
    } else if (tool === 'pen') {
      live = { page: reg.page, color: env.state.penColor, w: PAGE_PEN_W, pts: [[+p.x.toFixed(1), +p.y.toFixed(1)]] };
      act = { tool, rec: t.rec };
    } else {
      act = { tool, rec, before: new Map(), last: [p.x, p.y] };
      if (erase(p, act)) paint();
    }
    e.preventDefault();
    capture(wrap, e);
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!act) return;
    if (act.tool === 'highlight') {
      const p = toPage(e), line = lineAt(p.y, act.boxes);
      if (line < 0) return;
      if (Math.abs(p.x - act.x) > 4 || line !== act.line) act.moved = true;
      preview = marksBetween(act, { line, x: p.x }, act.boxes); paint();
    } else if (act.tool === 'pen') {
      for (const ev of points(e)) { const p = toPage(ev); live.pts.push([+p.x.toFixed(1), +p.y.toFixed(1)]); }
      paint();
    } else {
      const p = toPage(e);
      let hit = false;
      for (const [x, y] of along(act.last, [p.x, p.y], 3)) hit = erase({ x, y }, act) || hit;
      act.last = [p.x, p.y];
      if (hit) paint();
    }
  });
  const finish = async () => {
    if (!act) return;
    const a = act; act = null;
    const tr = a.rec; // the record this change is filed under (its undo step too)
    let changed = false;
    if (a.tool === 'highlight') {
      if (!a.moved && a.hit >= 0) { remember(tr); tr.marks.splice(a.hit, 1); changed = true; }
      else if (preview?.length) { remember(tr); tr.marks.push(...preview); changed = true; }
      preview = null;
    } else if (a.tool === 'pen') {
      remember(tr); tr.ink.push(live); live = null; changed = true;
    } else if (a.before.size) {
      pushStep(tr, [...a.before]);
      env.onStep?.(tr);
      for (const r of a.before.keys()) { if (r !== tr) await env.save(r); repaintAll(r); }
      changed = a.before.has(tr);
      if (!changed) env.onChange?.();
    }
    if (changed && a.tool !== 'eraser') env.onStep?.(tr);
    paint();
    if (changed) { await env.save(tr); env.onChange?.(); }
  };
  wrap.addEventListener('pointerup', finish);
  wrap.addEventListener('pointercancel', () => { if (act?.tool === 'eraser') return finish(); act = null; live = null; preview = null; paint(); });
  return detach;
}

// ---------- the writing space ----------
export function mountPad(box, rec, env) {
  rec.pad ||= { h: PAD_START_H, strokes: [] };
  box.innerHTML = `<div class="pad-head"><b>✍️ Writing space</b><span class="muted small">Pick ✏️ Pen (or just use Apple Pencil) and write. Saved with this paragraph.</span></div>
    <div class="pad"><canvas></canvas></div>
    <div class="pad-actions"><button class="btn small" data-pad-more>+ More space</button><button class="btn small danger" data-pad-clear>Clear writing</button></div>`;
  const pad = box.querySelector('.pad'), cv = pad.querySelector('canvas'), g = cv.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let live = null, act = null;
  const size = () => {
    const w = pad.clientWidth || 600;
    pad.style.height = `${(rec.pad.h / 1000) * w}px`;
    cv.width = Math.round(w * dpr); cv.height = Math.round((rec.pad.h / 1000) * w * dpr);
  };
  const k = () => cv.width / 1000; // pad units → canvas pixels
  const map = ([x, y]) => [x * k(), y * k()];
  const paint = () => {
    if (!pad.isConnected) return;
    g.clearRect(0, 0, cv.width, cv.height);
    for (const s of [...rec.pad.strokes, ...(live ? [live] : [])]) stroke(g, s.pts, map, s.w * k(), PEN_COLORS[s.color] || PEN_COLORS.ink);
  };
  const repaint = () => { size(); paint(); };
  addPainter(rec, repaint);
  size(); paint();
  const onResize = () => { size(); paint(); };
  window.addEventListener('resize', onResize);
  const toPad = (e) => { const r = pad.getBoundingClientRect(); const u = 1000 / r.width; return [+((e.clientX - r.left) * u).toFixed(1), +((e.clientY - r.top) * u).toFixed(1)]; };
  holdTouches(pad, env, () => env.state.tool !== 'none' && !env.state.sawPencil);
  pad.addEventListener('pointerdown', (e) => {
    let tool = toolFor(e, env, true);
    if (!tool) return;
    const p = toPad(e);
    if (tool === 'pen') { live = { color: env.state.penColor, w: PAD_PEN_W, pts: [p] }; act = { tool }; }
    else { act = { tool: 'eraser', before: snapshot(rec), changed: false, last: p }; eraseAt(p); }
    e.preventDefault();
    capture(pad, e);
  });
  const eraseAt = ([x, y]) => {
    const keep = rec.pad.strokes.filter((s) => !near(s.pts, x, y, 14));
    if (keep.length !== rec.pad.strokes.length) { rec.pad.strokes = keep; act.changed = true; paint(); }
  };
  pad.addEventListener('pointermove', (e) => {
    if (!act) return;
    if (act.tool === 'pen') { for (const ev of points(e)) live.pts.push(toPad(ev)); paint(); }
    else { const p = toPad(e); for (const q of along(act.last, p, 8)) eraseAt(q); act.last = p; }
  });
  const finish = async () => {
    if (!act) return;
    const a = act; act = null;
    if (a.tool === 'pen') { remember(rec); rec.pad.strokes.push(live); live = null; }
    else if (a.changed) pushStep(rec, [[rec, a.before]]);
    else return;
    env.onStep?.(rec);
    // Writing near the bottom? Add room automatically.
    const lowest = Math.max(0, ...rec.pad.strokes.flatMap((s) => s.pts.map((q) => q[1])));
    if (lowest > rec.pad.h - 120) { rec.pad.h += PAD_GROW; size(); }
    paint();
    await env.save(rec); env.onChange?.();
  };
  pad.addEventListener('pointerup', finish);
  pad.addEventListener('pointercancel', () => { act = null; live = null; paint(); });
  box.querySelector('[data-pad-more]').addEventListener('click', async () => { rec.pad.h += PAD_GROW; size(); paint(); await env.save(rec); });
  box.querySelector('[data-pad-clear]').addEventListener('click', async () => {
    if (!rec.pad.strokes.length || !confirm('Clear everything written in this writing space?')) return;
    remember(rec); env.onStep?.(rec); rec.pad.strokes = []; rec.pad.h = PAD_START_H; size(); paint(); await env.save(rec); env.onChange?.();
  });
  return () => { window.removeEventListener('resize', onResize); painters.get(rec)?.delete(repaint); };
}
