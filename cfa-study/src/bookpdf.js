// "Save as PDF": the book's own pages, with your highlights and pen marks drawn on them, and your writing
// spaces as lined pages right after the page their paragraph is on. Made on the iPad: nothing is sent anywhere.
// pdf-lib (MIT) is only loaded when you ask for a PDF.
import { HL_COLORS, PEN_COLORS } from './ink.js';

const rgba = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { r: m[0] / 255, g: m[1] / 255, b: m[2] / 255, a: m[3] ?? 1 }; };
const hex = (s) => ({ r: parseInt(s.slice(1, 3), 16) / 255, g: parseInt(s.slice(3, 5), 16) / 255, b: parseInt(s.slice(5, 7), 16) / 255 });
// The PDF's built-in font knows only Western letters: swap or drop anything else.
const safe = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '').replace(/\s+/g, ' ').trim();
// A smooth path through the points (same curve as on screen), in page points with y going down.
function svgPath(pts) {
  const f = (v) => v.toFixed(2);
  let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) d += ` Q ${f(pts[i][0])} ${f(pts[i][1])} ${f((pts[i][0] + pts[i + 1][0]) / 2)} ${f((pts[i][1] + pts[i + 1][1]) / 2)}`;
  const l = pts[pts.length - 1];
  return `${d} L ${f(l[0])} ${f(l[1])}`;
}

// Words → lines that fit the width.
function wrap(text, font, size, width) {
  const lines = [];
  let cur = '';
  for (const w of text.split(' ')) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && font.widthOfTextAtSize(next, size) > width) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// pages: [{ pg }] in order (pg counts from 0); marksOn(pg) → { marks, ink }; notesAfter(pg) → [{ title, pad }]
export async function makeMarkedPdf({ bytes, title, subtitle, pages, marksOn, notesAfter, onProgress = () => {} }) {
  const L = await import('../vendor/pdf-lib.min.mjs');
  const { PDFDocument, StandardFonts, BlendMode, LineCapStyle, LineJoinStyle, rgb, pushGraphicsState, popGraphicsState, setLineJoin } = L;
  onProgress('Opening the book…');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const out = await PDFDocument.create();
  out.setTitle(safe(`${title} - with my highlights`));
  out.setCreator('The Study Journal'); out.setProducer('The Study Journal');
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const total = src.getPageCount();
  const wanted = pages.filter((p) => p.pg >= 0 && p.pg < total);
  const firstSize = wanted.length ? src.getPage(wanted[0].pg).getSize() : { width: 612, height: 792 };

  // a cover, so the file says what it is
  const cover = out.addPage([firstSize.width, firstSize.height]);
  let y = firstSize.height - 140;
  for (const line of wrap(safe(title), bold, 26, firstSize.width - 120)) { cover.drawText(line, { x: 60, y, size: 26, font: bold, color: rgb(0.17, 0.14, 0.13) }); y -= 32; }
  for (const line of wrap(safe(subtitle), font, 13, firstSize.width - 120)) { cover.drawText(line, { x: 60, y: y - 8, size: 13, font, color: rgb(0.45, 0.4, 0.36) }); y -= 18; }
  cover.drawText(safe(`Made with The Study Journal on ${new Date().toLocaleDateString()}. For your own study only.`), { x: 60, y: 60, size: 9, font, color: rgb(0.55, 0.5, 0.46) });

  let marked = 0, notes = 0;
  const STEP = 20;
  for (let i = 0; i < wanted.length; i += STEP) {
    const chunk = wanted.slice(i, i + STEP);
    onProgress(`Adding pages ${i + 1}–${i + chunk.length} of ${wanted.length}…`);
    const copied = await out.copyPages(src, chunk.map((p) => p.pg));
    for (let j = 0; j < chunk.length; j++) {
      const { pg } = chunk[j];
      const page = out.addPage(copied[j]);
      const { marks = [], ink = [] } = marksOn(pg) || {};
      const box = page.getCropBox();
      const top = box.y + box.height; // our marks are measured from the top-left of the page as shown
      if ((marks.length || ink.length) && !(page.getRotation().angle % 360)) {
        marked++;
        for (const m of marks) {
          const c = rgba(HL_COLORS[m.color] || HL_COLORS.yellow);
          page.drawRectangle({ x: box.x + m.x0, y: top - m.y1, width: m.x1 - m.x0, height: m.y1 - m.y0, color: rgb(c.r, c.g, c.b), opacity: Math.min(1, c.a + 0.12), blendMode: BlendMode.Multiply });
        }
        if (ink.length) {
          page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
          for (const s of ink) {
            if (!s.pts?.length) continue;
            const c = hex(PEN_COLORS[s.color] || PEN_COLORS.ink);
            if (s.pts.length === 1) { page.drawCircle({ x: box.x + s.pts[0][0], y: top - s.pts[0][1], size: s.w / 2, color: rgb(c.r, c.g, c.b) }); continue; }
            page.drawSvgPath(svgPath(s.pts), { x: box.x, y: top, borderColor: rgb(c.r, c.g, c.b), borderWidth: s.w, borderLineCap: LineCapStyle.Round });
          }
          page.pushOperators(popGraphicsState());
        }
      }
      for (const n of notesAfter(pg) || []) { addNotePages(out, n, box.width, box.height, { font, bold, rgb, LineCapStyle, LineJoinStyle, pushGraphicsState, popGraphicsState, setLineJoin }); notes++; }
    }
  }
  onProgress('Saving the file…');
  const data = await out.save({ useObjectStreams: true, addDefaultPage: false });
  return { data, pages: wanted.length, marked, notes };
}

// A writing space as lined paper; long ones carry on over more pages.
function addNotePages(out, note, W, H, k) {
  const { font, bold, rgb } = k;
  const margin = 48, headH = 54;
  const scale = (W - margin * 2) / 1000;            // pad units → points
  const perPage = (H - headH - margin) / scale;      // pad units that fit on one page
  const lowest = Math.max(0, ...note.pad.strokes.flatMap((s) => s.pts.map((p) => p[1])));
  const pagesNeeded = Math.max(1, Math.ceil((lowest + 30) / perPage));
  for (let n = 0; n < pagesNeeded; n++) {
    const page = out.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 0.992, 0.969) });
    page.drawText(safe(`My writing - ${note.title}${pagesNeeded > 1 ? ` (${n + 1}/${pagesNeeded})` : ''}`), { x: margin, y: H - 34, size: 11, font: bold, color: rgb(0.18, 0.26, 0.35), maxWidth: W - margin * 2 });
    const y0 = n * perPage, top = H - headH;
    for (let u = Math.ceil(y0 / 40) * 40 - y0 + 12; u < perPage; u += 40) // faint lines, like the writing space
      page.drawLine({ start: { x: margin, y: top - u * scale }, end: { x: W - margin, y: top - u * scale }, thickness: 0.4, color: rgb(0.31, 0.47, 0.78), opacity: 0.25 });
    page.pushOperators(k.pushGraphicsState(), k.setLineJoin(k.LineJoinStyle.Round));
    for (const s of note.pad.strokes) {
      const ys = s.pts.map((p) => p[1]);
      if (Math.max(...ys) < y0 - 10 || Math.min(...ys) > y0 + perPage + 10) continue;
      const c = hex(PEN_COLORS[s.color] || PEN_COLORS.ink);
      const pts = s.pts.map(([x, y]) => [x * scale, (y - y0) * scale]);
      if (pts.length === 1) { page.drawCircle({ x: margin + pts[0][0], y: top - pts[0][1], size: (s.w * scale) / 2, color: rgb(c.r, c.g, c.b) }); continue; }
      page.drawSvgPath(svgPath(pts), { x: margin, y: top, borderColor: rgb(c.r, c.g, c.b), borderWidth: s.w * scale, borderLineCap: k.LineCapStyle.Round });
    }
    page.pushOperators(k.popGraphicsState());
  }
}

// The question book: each tagged item cut out of the book (with its case first, and your highlights), then the
// answers at the back so you can try the questions again before looking.
// items: [{ bookId, columns, tag, tagKey, title, short, parts: [{ label, regions, marks }], answer: regions|null }]
const TAG_RGB = { wrong: [0.78, 0.2, 0.2], tricky: [0.55, 0.35, 0.75], tough: [0.85, 0.45, 0.1], revisit: [0.18, 0.45, 0.75] };
export async function makeQuestionPdf({ books, title, items, onProgress = () => {} }) {
  const L = await import('../vendor/pdf-lib.min.mjs');
  const { PDFDocument, StandardFonts, BlendMode, LineCapStyle, LineJoinStyle, rgb, pushGraphicsState, popGraphicsState, setLineJoin } = L;
  onProgress('Opening the books…');
  const srcs = new Map();
  for (const [id, bytes] of books) srcs.set(id, await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false }));
  const out = await PDFDocument.create();
  out.setTitle(safe(title)); out.setCreator('The Study Journal'); out.setProducer('The Study Journal');
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const first = srcs.values().next().value.getPage(0).getSize();
  const W = first.width, H = first.height, M = 46, CW = W - M * 2;
  let page = null, y = 0;
  const newPage = () => { page = out.addPage([W, H]); y = H - M; };
  const need = (h) => { if (!page || y - h < M) newPage(); };
  const text = (s, size, f, color = rgb(0.17, 0.14, 0.13)) => {
    for (const line of wrap(safe(s), f, size, CW)) { need(size + 6); page.drawText(line, { x: M, y: y - size, size, font: f, color }); y -= size + 5; }
  };
  // a slice of a book page, cut to the text column, scaled to fit, with highlights and pen marks drawn on
  const crop = async (src, columns, reg, marks) => {
    if (reg.page >= src.getPageCount()) return;
    const sp = src.getPage(reg.page);
    const box = sp.getCropBox(), top = box.y + box.height;
    const col = columns ? columns[reg.page % 2] : [54, box.width - 54];
    const cx0 = Math.max(0, col[0] - 10), cx1 = Math.min(box.width, col[1] + 10);
    const s = Math.min(1, CW / (cx1 - cx0));
    let y0 = Math.max(0, reg.y0 - 3);
    const yEnd = Math.min(box.height, reg.y1 + 3);
    while (y0 < yEnd - 1) {
      need(Math.min((yEnd - y0) * s, 60));
      const room = (y - M) / s;
      const y1 = Math.min(yEnd, y0 + room);
      const emb = await out.embedPage(sp, { left: box.x + cx0, right: box.x + cx1, bottom: top - y1, top: top - y0 });
      const X = M + (CW - (cx1 - cx0) * s) / 2, Y = y - (y1 - y0) * s;
      page.drawPage(emb, { x: X, y: Y, xScale: s, yScale: s });
      const mx = (vx) => X + (vx - cx0) * s, my = (vy) => y - (vy - y0) * s;
      for (const m of marks?.marks || []) {
        if (m.page !== reg.page || m.y1 <= y0 || m.y0 >= y1) continue;
        const c = rgba(HL_COLORS[m.color] || HL_COLORS.yellow);
        const a = Math.max(m.y0, y0), b = Math.min(m.y1, y1);
        page.drawRectangle({ x: mx(m.x0), y: my(b), width: (m.x1 - m.x0) * s, height: (b - a) * s, color: rgb(c.r, c.g, c.b), opacity: Math.min(1, c.a + 0.12), blendMode: BlendMode.Multiply });
      }
      const ink = (marks?.ink || []).filter((k) => k.page === reg.page && k.pts?.length > 1 && k.pts.some(([, py]) => py >= y0 && py <= y1));
      if (ink.length) {
        page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
        for (const k of ink) {
          const c = hex(PEN_COLORS[k.color] || PEN_COLORS.ink);
          page.drawSvgPath(svgPath(k.pts.map(([px, py]) => [px - cx0, py - y0])), { x: X, y, scale: s, borderColor: rgb(c.r, c.g, c.b), borderWidth: k.w, borderLineCap: LineCapStyle.Round });
        }
        page.pushOperators(popGraphicsState());
      }
      y = Y - 6;
      y0 = y1;
      if (y0 < yEnd - 1) newPage();
    }
  };

  // cover
  newPage();
  y = H - 130;
  for (const line of wrap(safe(title), bold, 24, CW)) { page.drawText(line, { x: M, y, size: 24, font: bold, color: rgb(0.17, 0.14, 0.13) }); y -= 30; }
  const tally = {};
  for (const it of items) tally[it.tag] = (tally[it.tag] || 0) + 1;
  page.drawText(safe(`${items.length} item${items.length === 1 ? '' : 's'} to revisit: ${Object.entries(tally).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ')}`), { x: M, y: y - 6, size: 12, font, color: rgb(0.45, 0.4, 0.36) });
  page.drawText(safe('Answers are at the back.'), { x: M, y: y - 26, size: 12, font, color: rgb(0.45, 0.4, 0.36) });
  page.drawText(safe(`Made with The Study Journal on ${new Date().toLocaleDateString()}. For your own study only.`), { x: M, y: 40, size: 9, font, color: rgb(0.55, 0.5, 0.46) });
  page = null;

  let n = 0;
  for (const it of items) {
    n++;
    onProgress(`Question ${n} of ${items.length}…`);
    const src = srcs.get(it.bookId);
    need(60);
    const tc = TAG_RGB[it.tagKey] || [0.3, 0.3, 0.3];
    text(`${n}. [${it.tag}]`, 10, bold, rgb(...tc));
    text(it.title, 10, bold);
    for (const part of it.parts) {
      if (part.label && it.parts.length > 1) text(part.label, 9, font, rgb(0.45, 0.4, 0.36));
      for (const reg of part.regions) await crop(src, it.columns, reg, part.marks);
    }
    y -= 14;
  }
  // answers
  const withAnswers = items.map((it, i) => ({ it, i })).filter((x) => x.it.answer?.length);
  if (withAnswers.length) {
    newPage();
    text('Answers', 20, bold);
    y -= 8;
    for (const { it, i } of withAnswers) {
      onProgress(`Answer ${i + 1}…`);
      need(50);
      text(`${i + 1}. ${it.short}`, 10, bold);
      for (const reg of it.answer) await crop(srcs.get(it.bookId), it.columns, reg, null);
      y -= 12;
    }
  }
  onProgress('Saving the file…');
  const data = await out.save({ useObjectStreams: true });
  return { data, items: items.length, answers: withAnswers.length, pages: out.getPageCount() };
}
