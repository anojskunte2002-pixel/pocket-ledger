// Edit mode: join two items into one, or split one item into two.
// Every edit is saved as a small instruction ("op") and replayed after a re-import,
// so importing the same book again keeps your edits.

function findItem(tree, id) {
  for (const m of tree.modules) for (const s of m.sections) for (const node of [s, ...s.subsections]) {
    const i = node.items.findIndex((it) => it.id === id);
    if (i >= 0) return { module: m, node, i, item: node.items[i] };
  }
  return null;
}

function relabel(node) {
  let p = 0;
  for (const it of node.items) if (it.kind === 'para') it.label = `Para ${++p}`;
}

const emptyCounts = () => ({ para: 0, example: 0, check: 0, exhibit: 0, question: 0, case: 0, summary: 0, total: 0 });
const add = (a, b) => { for (const k in b) a[k] += b[k]; };
const countItems = (items) => { const c = emptyCounts(); for (const it of items) { c[it.kind]++; c.total++; } return c; };
export function recount(tree) {
  tree.counts = emptyCounts();
  for (const m of tree.modules) {
    m.counts = emptyCounts();
    for (const s of m.sections) {
      s.counts = countItems(s.items);
      for (const ss of s.subsections) { ss.counts = countItems(ss.items); add(s.counts, ss.counts); }
      add(m.counts, s.counts);
    }
    add(tree.counts, m.counts);
  }
}

// Joins two neighbouring cut-outs on the same page into one when they touch.
function joinRegions(a, b) {
  const out = a.map((r) => ({ ...r }));
  for (const r of b) {
    const last = out[out.length - 1];
    if (last && last.page === r.page && r.y0 - last.y1 < 40) last.y1 = Math.max(last.y1, r.y1);
    else out.push({ ...r });
  }
  return out;
}

// Returns null if the edit can't be applied (e.g. the book changed), otherwise a description of what moved.
export function applyOp(tree, op) {
  if (op.type === 'merge') {
    const fa = findItem(tree, op.a);
    if (!fa || fa.node.items[fa.i + 1]?.id !== op.b) return null;
    const a = fa.item, b = fa.node.items[fa.i + 1];
    a.regions = joinRegions(a.regions, b.regions);
    a.lineBoxes = [...a.lineBoxes, ...b.lineBoxes];
    a.words = (a.words || 0) + (b.words || 0);
    if (a.tl || b.tl) a.tl = [...(a.tl || []), ...(b.tl || [])];
    if (b.solution) a.solution = joinRegions(a.solution || [], b.solution);
    fa.node.items.splice(fa.i + 1, 1);
    relabel(fa.node);
    return { kept: a.id, removed: b.id };
  }
  if (op.type === 'split') {
    const f = findItem(tree, op.id);
    if (!f || findItem(tree, op.newId)) return null;
    const it = f.item, k = op.at;
    if (!(k > 0 && k < it.lineBoxes.length)) return null;
    const first = it.lineBoxes.slice(0, k), second = it.lineBoxes.slice(k);
    const page = second[0][0], y = second[0][1] - 1;
    const r1 = [], r2 = [];
    for (const r of it.regions) {
      if (r.page < page || (r.page === page && r.y1 <= y)) r1.push({ ...r });
      else if (r.page > page || r.y0 >= y) r2.push({ ...r });
      else { r1.push({ ...r, y1: y }); r2.push({ ...r, y0: y }); }
    }
    if (!r1.length || !r2.length) return null;
    const share = second.length / it.lineBoxes.length;
    const words = it.words || 0;
    const part2 = { kind: it.kind, id: op.newId, label: it.kind === 'para' ? '' : `${it.label} (cont.)`, regions: r2, lineBoxes: second,
      page: r2[0].page, preview: op.preview || '…', words: Math.round(words * share) };
    if (it.tl) {
      const after = (t) => t[0] > page || (t[0] === page && t[1] >= y);
      part2.tl = it.tl.filter(after);
      it.tl = it.tl.filter((t) => !after(t));
    }
    it.regions = r1; it.lineBoxes = first; it.words = words - part2.words;
    f.node.items.splice(f.i + 1, 0, part2);
    relabel(f.node);
    return { kept: it.id, added: part2.id, splitAt: { page, y } };
  }
  return null;
}

export function applyOps(tree, ops) {
  let n = 0;
  for (const op of ops || []) if (applyOp(tree, op)) n++;
  recount(tree);
  return n;
}
