// Opening PDFs and drawing cut-outs of book pages.
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { unzipSync } from '../vendor/fflate.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

export { pdfjsLib };

// A .cnote file (CollaNote) is a zip with the PDF inside. Plain PDFs pass straight through.
export function extractPdf(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8[0] === 0x25 && u8[1] === 0x50) return u8; // %P → already a PDF
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    const files = unzipSync(u8, { filter: (f) => f.name.toLowerCase().endsWith('.pdf') });
    const pdfs = Object.entries(files).sort((a, b) => b[1].length - a[1].length);
    if (!pdfs.length) throw new Error('This file has no PDF inside it.');
    return pdfs[0][1];
  }
  throw new Error('This file is not a PDF or a CollaNote (.cnote) export.');
}

export async function openPdf(bytes) {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  return pdfjsLib.getDocument({ data: new Uint8Array(bytes).slice(), verbosity: 0, isEvalSupported: false }).promise;
}

// Rendered pages are cached so moving between paragraphs on one page is instant.
const pageCache = new Map(); // key → { canvas, scale }
const MAX_CACHED = 5; // big canvases: iPad Safari has a tight canvas-memory limit

export async function renderPage(doc, docKey, pageIndex, scale) {
  const key = `${docKey}:${pageIndex}:${scale.toFixed(3)}`;
  if (pageCache.has(key)) {
    const hit = pageCache.get(key);
    pageCache.delete(key); pageCache.set(key, hit);
    return hit;
  }
  const page = await doc.getPage(pageIndex + 1);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  const entry = { canvas, scale };
  pageCache.set(key, entry);
  while (pageCache.size > MAX_CACHED) pageCache.delete(pageCache.keys().next().value);
  return entry;
}

export function clearPageCache() { pageCache.clear(); }
