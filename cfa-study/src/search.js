// Search across every imported book, the way Open Notebook's "Text Search" works: exact words with
// simple English word endings, no AI and no server. Each item keeps the text of its lines (it.tl),
// saved when the book is imported, so searching is instant and works offline.

// Same length in and out (one character for one), so match positions line up with the shown text.
const norm = (s) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010\u2011\u2013\u2014]/g, '-');

// Joins an item's lines back into running text, mending words split across lines ("invest- ment").
export function itemText(it) {
  if (!it.tl?.length) return '';
  let out = '';
  for (const [, , t] of it.tl) {
    const s = String(t).trim();
    if (!s) continue;
    if (/[a-z]-$/i.test(out) && /^[a-z]/.test(s)) out = out.slice(0, -1) + s;
    else out += (out ? ' ' : '') + s;
  }
  return out.normalize('NFKC').replace(/\s+/g, ' '); // NFKC turns PDF ligatures like \ufb01 into fi
}

// "returns" → "return", "securities" → "securit", "hedging" → "hedg": matched as word starts.
function stem(w) {
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3);
  if (w.length > 6 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 5 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseQuery(q) {
  const terms = [];
  const s = norm(q.normalize('NFKC')).replace(/"([^"]+)"/g, (_, phrase) => { if (phrase.trim()) terms.push({ text: phrase.trim(), phrase: true }); return ' '; });
  for (const w of s.split(/[^a-z0-9%$&.'-]+/)) {
    const t = w.replace(/^[.'-]+|[.'-]+$/g, '');
    if (t) terms.push({ text: t, phrase: false });
  }
  return terms.map((t) => {
    const body = t.phrase ? t.text.split(/\s+/).map(reEsc).join('\\s+') : reEsc(stem(t.text));
    // word start for everything; short terms (like "ev" or "irr") must be whole words
    const end = !t.phrase && t.text.length <= 3 ? '(?![a-z0-9])' : '';
    return { ...t, rx: new RegExp(`(?<![a-z0-9])${body}${end}`, 'g') };
  });
}

// One cached, lower-cased copy of each subject's text. Dropped when the subject changes.
const cache = new Map(); // sid → { tree, rows }
export function forget(sid) { if (sid) cache.delete(sid); else cache.clear(); }
function rowsOf(rec) {
  const c = cache.get(rec.id);
  if (c && c.tree === rec.tree) return c.rows;
  const rows = rec.flat.map((f) => {
    const text = itemText(f.item);
    return { f, text, hay: norm(text), where: norm(`${f.module.title} ${f.section.title} ${f.node.title}`) };
  });
  cache.set(rec.id, { tree: rec.tree, rows });
  return rows;
}
export const hasText = (rec) => rec.flat.some((f) => f.item.tl?.length);

export function search(subjects, q, { limit = 300 } = {}) {
  const terms = parseQuery(q);
  if (!terms.length) return { terms, results: [], modules: [], total: 0 };
  const results = [], modules = [];
  for (const rec of subjects) {
    for (const m of rec.tree.modules) {
      const t = norm(`${m.title}`);
      if (terms.every((x) => { x.rx.lastIndex = 0; return x.rx.test(t); })) modules.push({ rec, m });
    }
    for (const row of rowsOf(rec)) {
      let score = 0, ok = true;
      for (const x of terms) {
        x.rx.lastIndex = 0;
        const hits = row.hay.match(x.rx)?.length || 0;
        x.rx.lastIndex = 0;
        const inWhere = x.rx.test(row.where);
        if (!hits && !inWhere) { ok = false; break; }
        score += Math.min(hits, 6) + (inWhere ? 3 : 0) + (x.phrase && hits ? 4 : 0);
      }
      if (ok) results.push({ rec, f: row.f, text: row.text, hay: row.hay, score });
    }
  }
  results.sort((a, b) => b.score - a.score);
  return { terms, results: results.slice(0, limit), modules, total: results.length };
}

// A short piece of the text around the first match, with every match wrapped in <mark>.
export function snippet(r, terms, esc) {
  let at = -1;
  for (const x of terms) { x.rx.lastIndex = 0; const m = x.rx.exec(r.hay); if (m && (at < 0 || m.index < at)) at = m.index; }
  if (at < 0) return esc(r.text.slice(0, 160));
  const from = Math.max(0, r.text.lastIndexOf(' ', Math.max(0, at - 70)));
  const to = Math.min(r.text.length, at + 150);
  const piece = r.text.slice(from, to), hay = r.hay.slice(from, to);
  const spans = [];
  for (const x of terms) {
    x.rx.lastIndex = 0;
    let m;
    while ((m = x.rx.exec(hay))) {
      // extend a word-start match to the end of the word ("return" → "returns")
      let end = m.index + m[0].length;
      while (end < hay.length && /[a-z0-9]/.test(hay[end])) end++;
      spans.push([m.index, end]);
      if (!m[0].length) x.rx.lastIndex++;
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  let html = '', pos = 0;
  for (const [a, b] of spans) {
    if (a < pos) continue;
    html += esc(piece.slice(pos, a)) + `<mark>${esc(piece.slice(a, b))}</mark>`;
    pos = b;
  }
  html += esc(piece.slice(pos));
  return `${from > 0 ? '…' : ''}${html}${to < r.text.length ? '…' : ''}`;
}
