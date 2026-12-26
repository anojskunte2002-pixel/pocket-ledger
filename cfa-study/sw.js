// Makes the app open instantly and work with no internet. The app's own files are saved on the iPad the
// first time and always opened from there, so the app never waits for a-Shell (iOS pauses a-Shell in the
// background, and asking a paused a-Shell for a file just hangs).
// A new version arrives when a-Shell serves a new sw.js: the browser installs it in the background and the
// app reloads itself at a quiet moment. Your PDFs and progress are not here; they live in IndexedDB.
const CACHE = 'study-journal-v16';
const FILES = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './src/app.js', './src/db.js', './src/pdf.js', './src/importer.js', './src/sky.js', './src/edit.js', './src/export.js', './src/progress.js', './src/search.js', './src/ink.js', './src/bookpdf.js',
  './vendor/pdf.min.mjs', './vendor/pdf.worker.min.mjs', './vendor/fflate.js', './vendor/pdf-lib.min.mjs',
  './icons/icon.svg', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
];
// A request a-Shell doesn't answer in time counts as failed (a paused a-Shell never answers).
const fetchSoon = (req, ms) => new Promise((ok, fail) => {
  const ctl = new AbortController();
  const t = setTimeout(() => { ctl.abort(); fail(new Error('timeout')); }, ms);
  fetch(req, { signal: ctl.signal }).then((r) => { clearTimeout(t); ok(r); }, (e) => { clearTimeout(t); fail(e); });
});
self.addEventListener('install', (e) => {
  // fetch every file fresh (not from the browser's HTTP cache) so a new version is complete
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/_books')) return; // books come live from a-Shell
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' ? await c.match('./') : null);
    if (hit) return hit;
    try {
      const res = await fetchSoon(e.request, 8000);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    } catch (err) {
      return (await c.match('./index.html')) || Response.error();
    }
  }));
});
