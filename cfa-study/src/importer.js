// Turns a CFA curriculum PDF (already opened with pdf.js) into a study tree:
// subject → learning modules → sections → sub-sections → items
// (paragraphs, examples, knowledge checks, exhibits, practice questions).
// Runs the same in the browser and in Node, so the app can import new books
// on the iPad without any outside help.

const HEADER_CUTOFF = 50; // running head + copyright line live above this (in points from top)

const norm = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const near = (a, b, tol = 2.5) => Math.abs(a - b) <= tol;

function mode(values) {
  const counts = new Map();
  let best = null, bestN = 0;
  for (const v of values) {
    const n = (counts.get(v) || 0) + 1;
    counts.set(v, n);
    if (n > bestN) { best = v; bestN = n; }
  }
  return best;
}

async function readPages(doc, onProgress) {
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const lines = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = vp.height - it.transform[5];
      const x = it.transform[4];
      const h = it.height || Math.abs(it.transform[3]);
      let L = lines.find((l) => Math.abs(l.y - y) <= 2);
      if (!L) { L = { y, items: [] }; lines.push(L); }
      L.items.push({ x, s: it.str, h, f: it.fontName, w: it.width || 0 });
    }
    for (const L of lines) {
      L.items.sort((a, b) => a.x - b.x);
      const first = L.items[0];
      L.x = first.x;
      L.font = first.f;
      L.h = Math.max(...L.items.map((i) => i.h));
      L.h0 = first.h;
      L.text = L.items.map((i) => i.s).join(' ').replace(/\s+/g, ' ').trim();
      L.x1 = Math.max(...L.items.map((i) => i.x + i.w));
      L.hm = L.items.reduce((a, b) => (b.s.length > a.s.length ? b : a)).h;
      L.page = p - 1;
    }
    lines.sort((a, b) => a.y - b.y);
    pages.push({ index: p - 1, width: vp.width, height: vp.height, lines: lines.filter((l) => l.y > HEADER_CUTOFF) });
    if (onProgress && p % 10 === 0) onProgress(p / doc.numPages * 0.5);
  }
  return pages;
}

async function readOutline(doc) {
  const out = [];
  const raw = await doc.getOutline();
  async function walk(items, depth, parent) {
    for (const it of items || []) {
      let page = null;
      try {
        const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
        if (dest) page = await doc.getPageIndex(dest[0]);
      } catch (e) { /* no destination */ }
      const node = { title: it.title.replace(/\s+/g, ' ').trim(), page, depth, children: [] };
      (parent ? parent.children : out).push(node);
      await walk(it.items, depth + 1, node);
    }
  }
  await walk(raw, 0, null);
  return out;
}

// Body font = the font + size used by most lines. Margins are found per page parity
// because left and right pages have different left margins.
function measure(pages) {
  const sizes = [], fonts = [];
  for (const pg of pages) for (const l of pg.lines) { sizes.push(Math.round(l.h0)); }
  const bodySize = mode(sizes);
  for (const pg of pages) for (const l of pg.lines) if (Math.round(l.h0) === bodySize) fonts.push(l.font);
  const bodyFont = mode(fonts);
  const margins = [0, 1].map((par) => {
    const xs = [];
    for (const pg of pages) if (pg.index % 2 === par) for (const l of pg.lines)
      if (l.font === bodyFont && Math.round(l.h0) === bodySize) xs.push(Math.round(l.x));
    return mode(xs);
  });
  // Right edge of the text column per page side (90th percentile of full body lines).
  const rights = [0, 1].map((par) => {
    const xs = [];
    for (const pg of pages) if (pg.index % 2 === par) for (const l of pg.lines)
      if (l.font === bodyFont && Math.round(l.h0) === bodySize && Math.abs(l.x - margins[par]) < 2 && l.x1) xs.push(l.x1);
    xs.sort((a, b) => a - b);
    return xs.length ? Math.round(xs[Math.floor(xs.length * 0.9)]) : margins[par] + 360;
  });
  return { bodySize, bodyFont, margins, rights };
}

// Short, unique letter per kind for stable item ids (ticks and highlights are stored by id).
const ID_PREFIX = { para: 'p', example: 'x', check: 'k', exhibit: 'e', question: 'q', case: 'c', summary: 's' };

const RX = {
  example: /^EXAMPLE\s+(\d+)\b/,
  check: /^KNOWLEDGE CHECK\b/,
  qset: /^QUESTION SET\b/,
  overview: /^LEARNING MODULE OVERVIEW\b/,
  code: /^CODE:/,
  exhibit: /^Exhibit\s+(\d+)\s*[:.]/,
  caseIntro: /^The following information relates to/i,
  question: /^(\d+)\.\s/,
  solution: /^(\d+)\.\s+[A-C]\s+is\s+correct/i,
  listStart: /^(\(?\d+[.)]|\(?[a-z][.)]|\(?[ivx]+\)|■|•|–|—)\s/,
};

function ls_claim(lines, f) { for (const l of lines) if (l.y >= f.y - 0.5 && l.y <= f.lastLine.y + 0.5) l.claimed = true; }

// Map each outline heading to the exact line on its page so we know where
// every section and sub-section begins.
function locateHeadings(pages, flat, bodySize) {
  for (const node of flat) {
    if (node.page == null) continue;
    const target = norm(node.title.replace(/^Learning Module\s+\d+\s*/i, ''));
    let found = null;
    for (const pg of [pages[node.page], pages[node.page + 1]].filter(Boolean)) {
      const ls = pg.lines;
      for (let i = 0; i < ls.length && !found; i++) {
        if (ls[i].h0 < bodySize + 1.5 || ls[i].claimed) continue; // headings are larger than body text
        let acc = '';
        for (let j = i; j < Math.min(i + 5, ls.length); j++) {
          if (ls[j].h0 < bodySize + 1.5) break;
          if (j > i && /^\d+$/.test(ls[j].text) && ls[j].h0 > bodySize * 2) continue; // big section number between heading lines
          acc += norm(ls[j].text);
          if (acc === target || (acc.startsWith(target) && acc.length - target.length <= 3)) {
            found = { page: pg.index, y: ls[i].y, lastLine: ls[j] };
            break;
          }
          if (!target.startsWith(acc)) break;
        }
      }
      if (found) break;
    }
    if (found) ls_claim(pages[found.page].lines, found);
    node.loc = found;
  }
}

export async function importBook(doc, { subjectTitle, onProgress } = {}) {
  const pages = await readPages(doc, onProgress);
  const outline = await readOutline(doc);
  const { bodySize, bodyFont, margins, rights } = measure(pages);
  const marginOf = (p) => margins[p % 2];

  // A subject is a top-level bookmark with Learning Modules under it (one PDF may hold several).
  const subjectNodes = outline.filter((n) => n.children.some((c) => /^Learning Module/i.test(c.title)));
  if (!subjectNodes.length) throw new Error('Could not find any Learning Modules in this PDF\'s bookmarks.');

  let seq = 0;
  const allLines = [];
  for (const pg of pages) for (const l of pg.lines) { l.seq = seq++; allLines.push(l); }

  const subjects = [];
  const totalModules = subjectNodes.reduce((n, s) => n + s.children.length, 0);
  let doneModules = 0;
  for (const subjectNode of subjectNodes) {
  const subject = { kind: 'subject', title: subjectTitle && subjectNodes.length === 1 ? subjectTitle : subjectNode.title, modules: [] };
  subjects.push(subject);
  const moduleNodes = subjectNode.children.filter((c) => /^Learning Module/i.test(c.title) && !/Appendi/i.test(c.title));
  const nextTop = outline[outline.indexOf(subjectNode) + 1];
  const subjectEnd = subjectNode.children.find((c) => /Appendi/i.test(c.title))?.page ?? (nextTop && nextTop.page != null ? nextTop.page : pages.length);

  const flat = [];
  for (const m of moduleNodes) for (const s of m.children) { flat.push(s); for (const ss of s.children) flat.push(ss); }
  locateHeadings(pages, flat, bodySize);

  for (let mi = 0; mi < moduleNodes.length; mi++) {
    const mNode = moduleNodes[mi];
    const num = parseInt((mNode.title.match(/Learning Module\s+(\d+)/i) || [])[1] || String(mi + 1), 10);
    const title = mNode.title.replace(/^Learning Module\s+\d+\s*/i, '').trim();
    const module = { kind: 'module', id: `m${num}`, num, title, page: mNode.page, sections: [] };
    subject.modules.push(module);

    // Every heading of this module in reading order, with where it sits.
    const heads = [];
    mNode.children.forEach((s, si) => {
      const sec = { kind: 'section', id: `${module.id}.s${si + 1}`, title: s.title, page: s.page, subsections: [], items: [] };
      module.sections.push(sec);
      if (s.loc) heads.push({ node: sec, ...s.loc });
      s.children.forEach((ss, ssi) => {
        const sub = { kind: 'subsection', id: `${sec.id}.${ssi + 1}`, title: ss.title, page: ss.page, items: [] };
        sec.subsections.push(sub);
        if (ss.loc) heads.push({ node: sub, parent: sec, ...ss.loc });
      });
    });
    heads.sort((a, b) => a.page - b.page || a.y - b.y);
    if (!heads.length) continue;

    const endPage = mi + 1 < moduleNodes.length ? moduleNodes[mi + 1].page : subjectEnd;
    const startSeq = pages[heads[0].page].lines.find((l) => l.y >= heads[0].y)?.seq ?? 0;
    const endSeq = endPage < pages.length ? pages[endPage].lines[0]?.seq ?? allLines.length : allLines.length;
    const headingSeqs = new Map();
    for (const h of heads) {
      const pl = pages[h.page].lines;
      const first = pl.find((l) => near(l.y, h.y, 0.5));
      if (!first) continue;
      const skip = new Set();
      for (const l of pl) if (l.seq >= first.seq && l.seq <= h.lastLine.seq) skip.add(l.seq);
      // section numbers printed next to section headings (big digit)
      for (const l of pl) if (l.seq > h.lastLine.seq && l.seq <= h.lastLine.seq + 2 && l.h0 > bodySize * 2 && /^\d+$/.test(l.text)) skip.add(l.seq);
      headingSeqs.set(first.seq, { head: h, skip });
    }

    parseModuleBody(module, allLines.slice(startSeq, endSeq), headingSeqs, { bodySize, bodyFont, marginOf, pages });
    doneModules++;
    if (onProgress) onProgress(0.5 + 0.5 * doneModules / totalModules);
  }

  for (const m of subject.modules) {
    m.counts = emptyCounts();
    for (const s of m.sections) {
      s.counts = countItems(s.items);
      for (const ss of s.subsections) { ss.counts = countItems(ss.items); addCounts(s.counts, ss.counts); }
      addCounts(m.counts, s.counts);
    }
  }
  subject.counts = emptyCounts();
  for (const m of subject.modules) addCounts(subject.counts, m.counts);
  }
  for (const s of subjects) { s.margins = margins; s.columns = [[margins[0], rights[0]], [margins[1], rights[1]]]; }
  return { subjects, pageSize: { width: pages[0].width, height: pages[0].height }, pageCount: pages.length };
}

function emptyCounts() { return { para: 0, example: 0, check: 0, exhibit: 0, question: 0, case: 0, summary: 0, total: 0 }; }
function countItems(items) { const c = emptyCounts(); for (const it of items) { c[it.kind]++; c.total++; } return c; }
function addCounts(a, b) { for (const k in b) a[k] += b[k]; }

function parseModuleBody(module, lines, headingSeqs, ctx) {
  const { bodySize, bodyFont, marginOf } = ctx;
  let section = null, target = null; // target = node receiving items (section or subsection)
  let mode = 'text'; // text | los | box | exhibit | practice | solutions | summary | skip
  let cur = null; // current item
  let paraOpen = false; // a body paragraph is open and may continue
  let afterHeading = true;
  let practiceCase = null;
  const questions = new Map();
  let solution = null;
  const counters = {};

  const label = (kind, extra) => {
    counters[kind] = (counters[kind] || 0) + 1;
    return extra || ({ para: 'Para', exhibit: 'Exhibit', question: 'Question', case: 'Case', summary: 'Summary' }[kind] + ' ' + counters[kind]);
  };
  const start = (kind, line, lab, extra = {}) => {
    cur = { kind, id: `${target.id}.${ID_PREFIX[kind]}${(target.items.filter((i) => i.kind === kind).length + 1)}`, label: lab, lines: [], ...extra };
    target.items.push(cur);
    add(line);
    return cur;
  };
  const add = (line) => { if (cur) cur.lines.push(line); };

  for (const line of lines) {
    const hs = headingSeqs.get(line.seq);
    if (hs) {
      const { node, parent } = hs.head;
      if (node.kind === 'section') { section = node; target = node; } else { section = parent; target = node; }
      cur = null; paraOpen = false; afterHeading = true;
      const t = node.title.toUpperCase();
      mode = /^PRACTICE PROBLEMS/.test(t) ? 'practice' : /^SOLUTIONS/.test(t) ? 'solutions' : /^REFERENCES/.test(t) ? 'skip' : /^SUMMARY$/.test(t) ? 'summary' : 'los';
      node.headingSkip = hs.skip;
      if (mode === 'summary') { cur = { kind: 'summary', id: `${node.id}.sum`, label: 'Summary', lines: [] }; node.items.push(cur); }
      continue;
    }
    if (!target) continue;
    if (target.headingSkip && target.headingSkip.has(line.seq)) continue;

    const M = marginOf(line.page);
    const text = line.text;
    const isBodySize = Math.abs(line.h0 - bodySize) < 0.6;
    const atMargin = near(line.x, M, 4);
    const atIndent = near(line.x, M + 15, 2.5);

    if (mode === 'skip') continue;

    if (mode === 'solutions') {
      const m = text.match(RX.solution);
      if (m && atMargin) { solution = questions.get(parseInt(m[1], 10)) || null; if (solution) solution.solutionLines = [line]; continue; }
      if (solution) solution.solutionLines.push(line);
      continue;
    }

    if (mode === 'summary') { add(line); continue; }

    if (mode === 'practice') {
      if (RX.caseIntro.test(text)) { practiceCase = start('case', line, label('case'), {}); continue; }
      if (/^(\d+\s*[-–]\s*\d+|\d+)$/.test(text) && cur && cur.kind === 'case' && cur.lines.length < 3) { cur.label = `Case (Q${text.replace(/\s/g, '')})`; add(line); continue; }
      const qm = text.match(RX.question);
      if (qm && atMargin && line.font !== bodyFont) {
        const n = parseInt(qm[1], 10);
        start('question', line, `Question ${n}`, { qnum: n });
        questions.set(n, cur);
        continue;
      }
      if (!cur) start('case', line, label('case'));
      else add(line);
      continue;
    }

    // Learning-outcome statement right after a section heading (indented, body size).
    if (mode === 'los') {
      if (line.x > M + 40 && isBodySize) { (target.los = target.los || []).push(text); continue; }
      mode = 'text';
    }

    // Boxed blocks: examples, knowledge checks, question sets.
    const ex = text.match(RX.example);
    const boxHead = ex || RX.check.test(text) || RX.qset.test(text) || RX.overview.test(text) || RX.code.test(text);
    if (boxHead && line.font !== bodyFont && line.x > M + 6) {
      const kind = ex ? 'example' : RX.overview.test(text) ? 'summary' : RX.code.test(text) ? 'exhibit' : 'check';
      const lab = ex ? `Example ${ex[1]}` : RX.check.test(text) ? 'Knowledge Check' : RX.qset.test(text) ? 'Question Set'
        : RX.overview.test(text) ? 'Module Overview' : 'Code';
      start(kind, line, lab);
      mode = 'box'; paraOpen = false;
      continue;
    }
    if (mode === 'box') {
      const bodyIndent = near(line.x, M + 15, 1.5) && isBodySize && line.font === bodyFont && /^[A-Z]/.test(text) && text.length > 40;
      if (line.x > M + 9 && !bodyIndent) { add(line); continue; }
      mode = 'text'; cur = null; // body text resumes
    }

    const exh = text.match(RX.exhibit);
    if (exh && line.font !== bodyFont) {
      start('exhibit', line, `Exhibit ${exh[1]}`);
      mode = 'exhibit';
      continue;
    }
    if (mode === 'exhibit') {
      const resumes = isBodySize && line.font === bodyFont && (near(line.x, M, 1.5) || atIndent) && text.length > 40;
      if (!resumes) { add(line); continue; }
      mode = 'text'; cur = null;
    }

    // Minor headings that aren't in the bookmarks: they end the paragraph.
    if (line.h0 >= bodySize + 2.5 && /[A-Za-z]/.test(text) && line.x < M + 20) { paraOpen = false; afterHeading = true; cur = null; continue; }

    // Body paragraphs.
    const startsSentence = /^[A-Z“"‘'(]/.test(text) && !RX.listStart.test(text) && !/=/.test(text);
    const newPara = (atIndent && isBodySize && startsSentence) || (atMargin && afterHeading && isBodySize) || !paraOpen;
    if (newPara) {
      const lastPara = [...target.items].reverse().find((i) => i.kind === 'para');
      // A line at the left margin after a box/exhibit usually continues the interrupted paragraph.
      if (!afterHeading && atMargin && lastPara && !startsSentence) { cur = lastPara; add(line); paraOpen = true; continue; }
      start('para', line, null);
      paraOpen = true; afterHeading = false;
      continue;
    }
    if (!cur || cur.kind !== 'para') {
      const lastPara = [...target.items].reverse().find((i) => i.kind === 'para');
      // After an exhibit or box, a sentence that starts at the margin is a new paragraph
      // when the paragraph before it had finished its sentence.
      const prevEnded = lastPara && /[.:?!)”"]$/.test(lastPara.lines[lastPara.lines.length - 1].text);
      if (lastPara && !(atMargin && startsSentence && isBodySize && prevEnded)) { cur = lastPara; add(line); }
      else { start('para', line, null); afterHeading = false; }
      paraOpen = true;
      continue;
    }
    add(line);
  }

  // Finalise: numbered labels, page regions and a short preview for each item.
  for (const sec of module.sections) for (const node of [sec, ...sec.subsections]) {
    let p = 0;
    node.items = node.items.filter((it) => it.lines.length);
    for (const it of node.items) {
      if (it.kind === 'para') it.label = `Para ${++p}`;
      finalise(it, ctx);
    }
    delete node.headingSkip;
  }
}

function regionsOf(lines, ctx) {
  const regs = [];
  let r = null, prevSeq = -2;
  for (const l of lines) {
    const top = l.y - l.h * 0.9, bottom = l.y + l.h * 0.28;
    if (r && l.page === r.page && l.seq <= prevSeq + 3) { r.y0 = Math.min(r.y0, top); r.y1 = Math.max(r.y1, bottom); }
    else { r = { page: l.page, y0: top, y1: bottom }; regs.push(r); }
    prevSeq = l.seq;
  }
  for (const g of regs) { g.y0 = Math.max(0, Math.round(g.y0 - 2)); g.y1 = Math.round(g.y1 + 2); }
  return regs;
}

function finalise(it, ctx) {
  it.lines.sort((a, b) => a.seq - b.seq);
  it.regions = regionsOf(it.lines, ctx);
  // [page, top, bottom, left, right] of each text line, so highlights snap to lines
  it.lineBoxes = it.lines.filter((l) => l.hm > ctx.bodySize - 2.5).map((l) => [l.page, Math.round(l.y - l.h * 0.85), Math.round(l.y + l.h * 0.22), Math.round(l.x), Math.round(l.x1 || l.x + 300)]);
  it.page = it.regions[0].page;
  // the words of every line, for searching: [page, baseline y, text]
  it.tl = it.lines.filter((l) => l.text && l.text.trim()).map((l) => [l.page, Math.round(l.y), l.text]);
  const words = it.lines.filter((l) => l.hm > ctx.bodySize - 1.5).map((l) => l.text).join(' ')
    .replace(/^(EXAMPLE \d+|KNOWLEDGE CHECK|QUESTION SET|LEARNING MODULE OVERVIEW|CODE:)\s*/, '');
  it.preview = words.replace(/\s+/g, ' ').slice(0, 90);
  it.words = words.split(/\s+/).length;
  if (it.solutionLines) { it.solution = regionsOf(it.solutionLines.sort((a, b) => a.seq - b.seq), ctx); delete it.solutionLines; }
  delete it.lines;
}
