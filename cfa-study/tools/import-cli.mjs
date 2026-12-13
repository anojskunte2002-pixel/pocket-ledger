// Usage: node tools/import-cli.mjs <book.pdf|book.cnote> [out.json]
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import fs from 'fs';
import { unzipSync } from 'fflate';
import { importBook } from '../src/importer.js';

let bytes = new Uint8Array(fs.readFileSync(process.argv[2]));
if (bytes[0] === 0x50 && bytes[1] === 0x4b) { // .cnote (zip) → pull the PDF out
  const files = unzipSync(bytes, { filter: (f) => f.name.toLowerCase().endsWith('.pdf') });
  bytes = Object.values(files)[0];
}
const doc = await pdfjs.getDocument({ data: bytes, verbosity: 0 }).promise;
const t = Date.now();
const res = await importBook(doc);
const book = res.subjects[0];
console.error(`imported in ${Date.now() - t} ms`);
const c = (x) => `paras ${x.para} · examples ${x.example} · checks ${x.check} · exhibits ${x.exhibit} · questions ${x.question}`;
console.log(`${book.title}: ${c(book.counts)}`);
for (const m of book.modules) {
  console.log(`\nLM${m.num} ${m.title}  [${c(m.counts)}]`);
  for (const s of m.sections) {
    console.log(`  ${s.title}  [${c(s.counts)}]`);
    for (const ss of s.subsections) console.log(`      ${ss.title}  [${c(ss.counts)}]`);
  }
}
if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(book));
