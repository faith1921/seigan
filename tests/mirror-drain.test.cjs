'use strict';
// mirror.drain() with an in-memory Firestore stub (no emulator): the sign-out gate must say "ok" only when IndexedDB and the cloud agree.
const test = require('node:test');
const assert = require('node:assert/strict');

async function rig({ commit = 'ok', first = 'server' } = {}) {
  const { createFakeIndexedDB } = await import('./fake-idb.mjs');
  const { openTicketlyDb, transact } = await import('../src/storage/indexeddb.mjs');
  const { createMirror } = await import('../src/cloud/mirror.mjs');
  const docs = new Map(); let listener = null; let errorHandler = null; let seq = 0;
  class Timestamp { constructor(s, n) { this.seconds = s; this.nanoseconds = n; } }
  const snap = (id, d) => ({ id, data: () => d, metadata: { hasPendingWrites: false, fromCache: false } });
  const fs = {
    Timestamp, collection: (_f, ...p) => ({ path: p.join('/') }),
    doc: (a, ...p) => ({ path: (a.path ? a.path + '/' : '') + p.join('/'), id: p.length ? p[p.length - 1] : a.path.split('/').pop() }),
    query: c => c, where: () => ({}), serverTimestamp: () => 'TS',
    getDoc: async () => ({ exists: () => true }), getDocFromServer: async () => ({ exists: () => true, data: () => ({}) }), setDoc: async () => {},
    getDocs: async () => ({ docs: [...docs].map(([id, d]) => snap(id, d)) }), getCountFromServer: async () => ({ data: () => ({ count: docs.size }) }),
    onSnapshot: (q, o, cb, errCb) => { listener = cb; errorHandler = errCb; if (first !== 'none') setTimeout(() => cb({ metadata: { fromCache: first === 'cache' }, docChanges: () => [] }), 0); return () => {}; },
    writeBatch: () => { const ops = []; return { set: (ref, data) => ops.push([ref, data]), commit: () => {
      if (commit === 'hang') return new Promise(() => {});          // offline: the SDK queue never acknowledges
      return new Promise(resolve => setTimeout(() => {
        const changes = [];
        for (const [ref, data] of ops) { const id = ref.path.split('/').pop(); const d = { ...data, ua: new Timestamp(1000 + (++seq), 0) }; docs.set(id, d); changes.push({ type: 'added', doc: snap(id, d) }); }
        setTimeout(() => listener?.({ metadata: { fromCache: false }, docChanges: () => changes }), 5);
        resolve();
      }, 30));
    } }; },
  };
  const db = await openTicketlyDb(createFakeIndexedDB());
  const mirror = createMirror({ db, fs, firestore: {}, uid: 'u1', onStatus: () => {}, onRemoteApplied: () => {} });
  const put = rows => transact(db, ['ticketLots'], null, tx => { for (const r of rows) tx.objectStore('ticketLots').put(r); });
  const lot = i => ({ id: 'lot' + i, eventId: 'e1', memberId: 'm1', part: 1, ownedQuantity: 2, appliedQuantity: 2, wonQuantity: 2 });
  const snapshot = fromCache => listener({ metadata: { fromCache }, docChanges: () => [] });
  const fail = code => errorHandler(Object.assign(new Error(code), { code }));
  const setTransfers = entries => transact(db, ['settings'], null, tx => { tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: entries }); });
  return { db, mirror, docs, put, lot, snapshot, fail, setTransfers };
}
const started = async ({ mirror }) => { const plan = await mirror.inspect(); await mirror.adopt('upload', plan); await mirror.start(); };

test('drain confirms only after every one of 450 records (paced into several batches) reached the cloud', async () => {
  const { mirror, docs, put, lot } = await rig();
  await put(Array.from({ length: 450 }, (_, i) => lot(i)));
  const plan = await mirror.inspect(); await mirror.adopt('upload', plan); await mirror.start();
  const result = await mirror.drain(15_000);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal([...docs.values()].filter(d => d.ns === 'ticketLots').length, 450, 'nothing left queued behind the pacing');
  mirror.stop();
});

test('drain with a cloud that never acknowledges (offline) is NOT ok', async () => {
  const { mirror, put, lot } = await rig({ commit: 'hang' });
  await put([lot(1), lot(2)]);
  const plan = await mirror.inspect(); await mirror.adopt('upload', plan); await mirror.start();
  const result = await mirror.drain(700);
  assert.equal(result.ok, false);
  assert.ok(result.pending > 0 || result.queued > 0, JSON.stringify(result));
  mirror.stop();
});

test('drain on a mirror that is not running is not ok, and an edit made after a successful drain is seen by the next drain', async () => {
  const { mirror, docs, put, lot } = await rig();
  assert.equal((await mirror.drain(200)).ok, false);
  await put([lot(1)]);
  const plan = await mirror.inspect(); await mirror.adopt('upload', plan); await mirror.start();
  assert.equal((await mirror.drain(5000)).ok, true);
  await put([{ ...lot(1), ownedQuantity: 9 }]);
  assert.equal((await mirror.drain(5000)).ok, true);
  assert.ok(JSON.parse(docs.get('ticketLots:lot1').j).ownedQuantity === 9, 'the late edit was uploaded before drain said ok');
  mirror.stop();
});

test('drain: offline with nothing pending is NOT ok', async () => {
  const r = await rig(); await r.put([r.lot(1)]); await started(r);
  assert.equal((await r.mirror.drain(5000)).ok, true);
  r.snapshot(true);                                                  // the listener now serves from cache only
  const result = await r.mirror.drain(400);
  assert.equal(result.ok, false); assert.equal(result.reason, 'offline');
  r.mirror.stop();
});

test('drain: a permission-denied / failed listener is NOT ok even with nothing pending', async () => {
  const r = await rig(); await r.put([r.lot(1)]); await started(r);
  assert.equal((await r.mirror.drain(5000)).ok, true);
  r.fail('permission-denied');
  const result = await r.mirror.drain(400);
  assert.equal(result.ok, false); assert.equal(result.reason, 'listener-error');
  r.snapshot(false);                                                 // recovers when a real server snapshot arrives
  assert.equal((await r.mirror.drain(5000)).ok, true);
  r.mirror.stop();
});

test('drain: no server snapshot yet (none at all, or cache only) is NOT ok', async () => {
  for (const first of ['none', 'cache']) {
    const r = await rig({ first }); await started(r);          // nothing local: no write, so no echo snapshot either
    const result = await r.mirror.drain(500);
    assert.equal(result.ok, false, first);
    assert.ok(['no-server-snapshot', 'offline'].includes(result.reason), `${first}: ${result.reason}`);
    r.mirror.stop();
  }
});

test('drain: a local record that can never be uploaded (lone surrogate in its id) is NOT ok and is reported', async () => {
  const r = await rig(); await r.put([r.lot(1), { ...r.lot(2), id: 'bad\ud800key' }]); await started(r);
  const result = await r.mirror.drain(3000);
  assert.equal(result.ok, false); assert.equal(result.reason, 'unsyncable'); assert.equal(result.unsyncable, 1);
  r.mirror.stop();
});

test('drain: 8 transfers from one source (lock group caps at 5 per flush) are all uploaded before drain says ok', async () => {
  const r = await rig();
  await r.put([r.lot('src')]);
  const xs = Array.from({ length: 8 }, (_, i) => ({ id: 'x' + i, sourceLotId: 'src', quantity: 1, createdAt: new Date(2026, 0, 1, 0, i).toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1 }));
  await r.setTransfers(xs);
  await started(r);
  const result = await r.mirror.drain(15_000);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal([...r.docs.values()].filter(d => d.ns === 'transfers').length, 8, 'the overflow beyond the lock-group cap was uploaded too');
  r.mirror.stop();
});

test('drain replies from another tab: only an object with ok === true is accepted', async () => {
  const { isDrainOk } = await import('../src/cloud/mirror.mjs');
  assert.equal(isDrainOk({ ok: true }), true);
  for (const bad of [undefined, null, 'false', 'true', 1, true, { ok: 'true' }, { ok: 1 }, { ok: false }, {}, []]) assert.equal(isDrainOk(bad), false, JSON.stringify(bad));
});
