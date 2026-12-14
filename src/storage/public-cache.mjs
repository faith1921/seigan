// A tiny, separate IndexedDB for PUBLIC, account-independent data only (the official sales information).
// It never touches the ticket database: no ticket, history, import, backup or account data is stored here, so it
// cannot be mixed up between accounts, cannot disturb the sync mirror, and is not part of any backup.
const DATABASE_NAME = 'ticketly-public-cache';
const STORE = 'public';
const VERSION = 1;

const handles = new WeakMap();   // one connection per factory, kept for the page's lifetime

function open(factory) {
  if (!factory || typeof factory.open !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    let request;
    try { request = factory.open(DATABASE_NAME, VERSION); } catch { resolve(null); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => { const db = request.result; db.onversionchange = () => db.close(); resolve(db); };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function connection(factory) {
  if (!factory || typeof factory !== 'object') return Promise.resolve(null);
  if (!handles.has(factory)) {
    const pending = open(factory).then(db => { if (!db) handles.delete(factory); return db; });
    handles.set(factory, pending);
  }
  return handles.get(factory);
}

/** Resolves the stored value, or null when absent / unavailable (private mode, blocked, quota): callers just fetch. */
export async function readPublic(key, factory = globalThis.indexedDB) {
  try {
    const db = await connection(factory);
    if (!db) return null;
    return await new Promise(resolve => {
      const request = db.transaction([STORE], 'readonly').objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result?.value ?? null);
      request.onerror = () => resolve(null);
    });
  } catch { return null; }
}

/** Best effort: a failed write only means the next visit fetches again. */
export async function writePublic(key, value, factory = globalThis.indexedDB) {
  try {
    const db = await connection(factory);
    if (!db) return false;
    return await new Promise(resolve => {
      const transaction = db.transaction([STORE], 'readwrite');
      transaction.objectStore(STORE).put({ key, value });
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = transaction.onabort = () => resolve(false);
    });
  } catch { return false; }
}
