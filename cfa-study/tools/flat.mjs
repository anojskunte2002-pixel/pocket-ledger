// Makes a copy of the app with every file in ONE folder (no sub-folders), so it can be
// uploaded to GitHub from an iPad, whose upload page can pick files but not folders.
// Usage: node tools/flat.mjs <output-folder>
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
const out = process.argv[2];
if (!out) { console.error('Usage: node tools/flat.mjs <output-folder>'); process.exit(1); }
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const files = ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js', 'README.md',
  'src/app.js', 'src/db.js', 'src/pdf.js', 'src/importer.js', 'src/sky.js', 'src/edit.js', 'src/export.js', 'src/progress.js', 'src/search.js', 'src/ink.js', 'src/bookpdf.js',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/fflate.js', 'vendor/pdf-lib.min.mjs', 'vendor/LICENSE-fflate.txt', 'vendor/LICENSE-pdf-lib.txt', 'vendor/LICENSE-pdfjs.txt',
  'serve.py', 'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const text = /\.(html|css|js|mjs|webmanifest)$/;
for (const f of files) {
  const dest = join(out, basename(f));
  if (!text.test(f) || f.startsWith('vendor/')) { copyFileSync(f, dest); continue; }
  const s = readFileSync(f, 'utf8')
    .replace(/(['"(])(?:\.\.\/|\.\/)?(?:src|vendor|icons)\//g, '$1./');
  writeFileSync(dest, s);
}
console.log(`Wrote ${files.length} files to ${out}`);
