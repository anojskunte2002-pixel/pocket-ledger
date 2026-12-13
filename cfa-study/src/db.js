// Everything the app remembers lives in the iPad's own storage (IndexedDB).
// Nothing is sent anywhere.

const DB_NAME = 'cfa-study';
const VERSION = 3;
const STORES = {
  books: 'id',       // { id, title, pdf: ArrayBuffer, importedAt }
  subjects: 'id',    // { id, bookId, title, tree }
  origs: 'id',       // { id: subject id, tree }: the tree as imported, before your joins and splits (read only when editing)
  progress: 'key',   // { key: subjectId/itemId, subjectId, itemId, doneAt }
  highlights: 'key', // { key: subjectId/itemId, marks: [{ page, y0, y1, x0, x1, color }] }
  days: 'date',      // { date: YYYY-MM-DD, readingSec, readingBySubject, readingMin, practiceMin, qAttempted, qCorrect, note }
  videos: 'id',      // { id, date, subject, moduleId, topic, lesson, minutes }
  meta: 'key',       // { key, value }
};

let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, keyPath] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          const st = db.createObjectStore(name, { keyPath });
          if (name === 'progress') st.createIndex('subjectId', 'subjectId');
          if (name === 'videos') st.createIndex('date', 'date');
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const st = t.objectStore(store);
    let result;
    Promise.resolve(fn(st)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const db = {
  get: (store, key) => tx(store, 'readonly', (st) => reqP(st.get(key))),
  put: (store, value) => tx(store, 'readwrite', (st) => reqP(st.put(value))),
  del: (store, key) => tx(store, 'readwrite', (st) => reqP(st.delete(key))),
  all: (store) => tx(store, 'readonly', (st) => reqP(st.getAll())),
  // one value at a time through fn, keeping only what fn returns (e.g. book titles without their PDFs)
  pick: (store, fn) => tx(store, 'readonly', (st) => new Promise((res, rej) => {
    const out = []; const r = st.openCursor();
    r.onsuccess = () => { const c = r.result; if (!c) return res(out); out.push(fn(c.value)); c.continue(); };
    r.onerror = () => rej(r.error);
  })),
  clear: (store) => tx(store, 'readwrite', (st) => reqP(st.clear())),
  byIndex: (store, index, value) => tx(store, 'readonly', (st) => reqP(st.index(index).getAll(value))),
  async meta(key, value) {
    if (value === undefined) return (await this.get('meta', key))?.value;
    return this.put('meta', { key, value });
  },
  stores: Object.keys(STORES),
};

// Ask Safari to keep our data even when the iPad is short of space.
export async function askPersistence() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (e) { /* not supported */ }
  return false;
}
