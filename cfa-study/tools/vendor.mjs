// Copies the third-party libraries the app needs into ./vendor so it runs with no internet.
import fs from 'fs';
fs.mkdirSync('vendor', { recursive: true });
const copies = [
  ['node_modules/pdfjs-dist/legacy/build/pdf.min.mjs', 'vendor/pdf.min.mjs'],
  ['node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'vendor/pdf.worker.min.mjs'],
  ['node_modules/fflate/esm/browser.js', 'vendor/fflate.js'],
  ['node_modules/pdfjs-dist/LICENSE', 'vendor/LICENSE-pdfjs.txt'],
  ['node_modules/fflate/LICENSE', 'vendor/LICENSE-fflate.txt'],
];
for (const [from, to] of copies) fs.copyFileSync(from, to);
console.log('vendor ready');
