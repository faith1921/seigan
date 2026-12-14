// Minimal in-memory IndexedDB for Node tests (no npm packages allowed). Implements the subset the app uses:
// open/upgrade, readwrite/readonly transactions with ordered async requests, get/getAll/put/add/delete/clear,
// index(name).get, abort rollback and auto-commit. Transactions on one database run one at a time (like a single
// connection with overlapping scopes). Real IndexedDB behaviour is verified separately in Chromium.

class FakeRequest {
  constructor(transaction) { this.transaction = transaction; this.result = undefined; this.error = null; this.onsuccess = null; this.onerror = null; }
}

const clone = value => value === undefined ? undefined : structuredClone(value);
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

class FakeIndex {
  constructor(store, keyPath) { this.store = store; this.keyPath = keyPath; }
  get(key) {
    return this.store.tx._request(state => {
      const rows = [...state.get(this.store.name).entries()].sort(([a], [b]) => compare(a, b));
      const found = rows.find(([, value]) => value?.[this.keyPath] === key);
      return found ? clone(found[1]) : undefined;
    });
  }
}

class FakeStore {
  constructor(tx, name, schema) { this.tx = tx; this.name = name; this.schema = schema; this.keyPath = schema.keyPath; }
  get indexNames() { const names = Object.keys(this.schema.indexes); return { contains: name => names.includes(name), length: names.length }; }
  createIndex(name, keyPath) { this.schema.indexes[name] = keyPath; }
  index(name) { if (!this.schema.indexes[name]) throw new Error('NotFoundError: index ' + name); return new FakeIndex(this, this.schema.indexes[name]); }
  _key(value, key) {
    const result = key !== undefined ? key : value?.[this.keyPath];
    if (result === undefined || result === null) throw Object.assign(new Error('DataError: missing key'), { name: 'DataError' });
    return result;
  }
  _write() { if (this.tx.mode !== 'readwrite') throw Object.assign(new Error('ReadOnlyError'), { name: 'ReadOnlyError' }); }
  get(key) { return this.tx._request(state => clone(state.get(this.name).get(key))); }
  getAll() { return this.tx._request(state => [...state.get(this.name).entries()].sort(([a], [b]) => compare(a, b)).map(([, value]) => clone(value))); }
  getAllKeys() { return this.tx._request(state => [...state.get(this.name).keys()].sort(compare)); }
  count() { return this.tx._request(state => state.get(this.name).size); }
  put(value, key) { this._write(); const stored = clone(value); const k = this._key(stored, key); return this.tx._request(state => { state.get(this.name).set(k, stored); return k; }); }
  add(value, key) {
    this._write(); const stored = clone(value); const k = this._key(stored, key);
    return this.tx._request(state => {
      if (state.get(this.name).has(k)) throw Object.assign(new Error('ConstraintError: key exists'), { name: 'ConstraintError' });
      state.get(this.name).set(k, stored); return k;
    });
  }
  delete(key) { this._write(); return this.tx._request(state => { state.get(this.name).delete(key); }); }
  clear() { this._write(); return this.tx._request(state => { state.get(this.name).clear(); }); }
}

class FakeTransaction {
  constructor(db, names, mode) {
    this.db = db; this.names = names; this.mode = mode; this.queue = []; this.done = false; this.error = null;
    this.oncomplete = null; this.onabort = null; this.onerror = null;
    this.state = new Map(names.map(name => [name, new Map(db._data.get(name))]));
    this.objectStoreNames = { contains: name => names.includes(name) };
  }
  objectStore(name) {
    if (!this.names.includes(name)) throw Object.assign(new Error('NotFoundError: ' + name), { name: 'NotFoundError' });
    return new FakeStore(this, name, this.db._schema.get(name));
  }
  _request(operation) {
    if (this.done) throw Object.assign(new Error('TransactionInactiveError'), { name: 'TransactionInactiveError' });
    const request = new FakeRequest(this);
    this.queue.push({ request, operation });
    this._schedule();
    return request;
  }
  _schedule() { if (!this.scheduled) { this.scheduled = true; setTimeout(() => this._run(), 0); } }
  _run() {
    this.scheduled = false;
    while (this.queue.length && !this.done) {
      const { request, operation } = this.queue.shift();
      try {
        request.result = operation(this.state);
        request.onsuccess?.({ target: request });
      } catch (error) {
        request.error = error;
        let prevented = false;
        request.onerror?.({ target: request, preventDefault: () => { prevented = true; } });
        if (!prevented && !this.done) { this.error = error; this.onerror?.({ target: this }); this.abort(); }
      }
    }
    if (!this.done && !this.queue.length) setTimeout(() => this._commit(), 0);
  }
  _commit() {
    if (this.done || this.queue.length) return;
    this.done = true;
    if (this.mode === 'readwrite') for (const [name, rows] of this.state) this.db._data.set(name, rows);
    this.db._release(this);
    this.oncomplete?.({ target: this });
  }
  abort() {
    if (this.done) return;
    this.done = true; this.queue = [];
    this.db._release(this);
    setTimeout(() => this.onabort?.({ target: this }), 0);
  }
}

class FakeDatabase {
  constructor(name) {
    this.name = name; this.version = 0; this._schema = new Map(); this._data = new Map(); this._active = null; this._waiting = [];
    this.onversionchange = null;
  }
  get objectStoreNames() { const names = [...this._schema.keys()].sort(); return Object.assign([...names], { contains: name => names.includes(name), item: i => names[i] }); }
  createObjectStore(name, { keyPath } = {}) {
    this._schema.set(name, { keyPath, indexes: {} }); this._data.set(name, new Map());
    return new FakeStore(this._upgradeTx, name, this._schema.get(name));
  }
  transaction(names, mode = 'readonly') {
    const list = Array.isArray(names) ? [...names] : [names];
    for (const name of list) if (!this._schema.has(name)) throw Object.assign(new Error('NotFoundError: ' + name), { name: 'NotFoundError' });
    const tx = new FakeTransaction(this, list, mode);
    // Requests are only processed once this transaction owns the database (serial execution).
    const start = tx._schedule.bind(tx);
    tx._schedule = () => { if (this._active === tx) start(); else if (!tx.waiting) { tx.waiting = true; this._waiting.push(tx); this._next(); } };
    return tx;
  }
  _next() {
    if (this._active || !this._waiting.length) return;
    const tx = this._waiting.shift();
    tx.waiting = false;
    this._active = tx;
    tx.state = new Map(tx.names.map(name => [name, new Map(this._data.get(name))]));
    tx._schedule();
  }
  _release(tx) { if (this._active === tx) { this._active = null; setTimeout(() => this._next(), 0); } }
  close() {}
}

export function createFakeIndexedDB() {
  const databases = new Map();
  return {
    databases,
    open(name, version) {
      const request = new FakeRequest(null);
      setTimeout(() => {
        let db = databases.get(name);
        if (!db) { db = new FakeDatabase(name); databases.set(name, db); }
        if (version < db.version) {
          request.error = Object.assign(new Error('VersionError'), { name: 'VersionError' });
          request.onerror?.({ target: request });
          return;
        }
        request.result = db;
        if (version > db.version) {
          const oldVersion = db.version;
          const upgradeTx = new FakeTransaction(db, [...db._schema.keys()], 'versionchange');
          upgradeTx.objectStore = storeName => new FakeStore(upgradeTx, storeName, db._schema.get(storeName));
          db._upgradeTx = upgradeTx;
          request.transaction = upgradeTx;
          let aborted = false;
          upgradeTx.abort = () => { aborted = true; };
          const savedSchema = new Map([...db._schema].map(([key, value]) => [key, { keyPath: value.keyPath, indexes: { ...value.indexes } }]));
          const savedData = new Map([...db._data].map(([key, value]) => [key, new Map(value)]));
          try {
            if (typeof globalThis.__fakeIdbUpgradeHook === 'function') globalThis.__fakeIdbUpgradeHook(db, oldVersion, version);
            request.onupgradeneeded?.({ oldVersion, newVersion: version, target: request });
          } catch (error) { aborted = true; request.error = error; }
          if (aborted) {
            // A failed upgrade leaves the previous schema and data exactly as they were.
            db._schema = savedSchema; db._data = savedData;
            request.error ||= Object.assign(new Error('AbortError: upgrade aborted'), { name: 'AbortError' });
            request.onerror?.({ target: request });
            return;
          }
          db.version = version;
        }
        request.onsuccess?.({ target: request });
      }, 0);
      return request;
    },
  };
}
