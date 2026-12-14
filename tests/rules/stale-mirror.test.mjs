// A stopped mirror's late callbacks must never write into a database that now belongs to another account.
// Original timing (independent PoC): Alice has an unconfirmed batch in the SDK queue -> Alice's mirror stops -> Bob adopts the browser
// (replace-local) -> Alice's batch is confirmed -> the old ackOps() wrote Alice's sync state back, so Alice's next sign-in uploaded
// Bob's tickets to Alice's cloud. Emulator + real rules.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMirror, clearState, loadLastUid, loadState, runAdoption, writeStateIfOwner, STATE_KEY } from '../../src/cloud/mirror.mjs';
import { openTicketlyDb } from '../../src/storage/indexeddb.mjs';
import { createFakeIndexedDB } from '../fake-idb.mjs';
import { stopAll, fs, makeEnv, makeDevice, lot, xfer, put, setTransfers, getAll, serverDocs, waitFor, settled, join, sleep, now } from './helpers.mjs';

let env;
before(async () => { env = await makeEnv('demo-stale-mirror'); });
after(async () => { await env?.cleanup(); });
afterEach(() => stopAll());
beforeEach(async () => { await env.clearFirestore(); });

const ctx = uid => env.authenticatedContext(uid, { auth_time: now() }).firestore();
const liveLots = async uid => (await serverDocs({ firestore: ctx(uid), uid })).filter(d => d.data().ns === 'ticketLots' && d.data().del !== true).map(d => JSON.parse(d.data().j).id).sort();
const localLots = async dev => (await getAll(dev, 'ticketLots')).map(r => r.id).sort();
const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };

async function bobHasSecret() {
  const phone = await makeDevice(env, 'bob');
  await put(phone, 'ticketLots', [lot('B-secret')]); await join(phone, 'upload'); await settled(phone); phone.mirror.stop();
}
/** Bob signs in on the browser alice used: replace-local, committed. */
async function bobTakesOver(db) {
  const bob = createMirror({ db, fs, firestore: ctx('bob'), uid: 'bob' });
  const choice = await runAdoption({ mirror: bob, db, uid: 'bob' });
  assert.equal(choice, 'replace-local');
  return bob;
}

test('original PoC: Alice\'s unconfirmed batch is confirmed AFTER Bob adopted the browser — Bob\'s state, data and Alice\'s cloud stay clean', async () => {
  await bobHasSecret();
  const alice = await makeDevice(env, 'alice');
  await put(alice, 'ticketLots', [lot('A1')]); await join(alice, 'upload'); await settled(alice);
  await fs.disableNetwork(alice.firestore);
  await put(alice, 'ticketLots', [lot('A1', 5)]); await alice.mirror.flush();        // an unconfirmed batch sits in the SDK queue
  alice.mirror.stop();
  const bob = await bobTakesOver(alice.db);
  await fs.enableNetwork(alice.firestore);                                           // the old batch is confirmed now
  await waitFor(async () => JSON.parse((await serverDocs(alice)).find(d => d.id.startsWith('ticketLots:A1')).data().j).ownedQuantity === 5, 'alice\'s old batch reached her cloud');
  await sleep(1500);
  assert.equal((await loadState(alice.db)).uid, 'bob', 'the old ack put Alice\'s sync state back over Bob\'s');
  assert.equal(await loadLastUid(alice.db), 'bob');
  assert.deepEqual(await localLots(alice), ['B-secret'], 'Bob\'s local data is intact');
  assert.deepEqual(await liveLots('alice'), ['A1'], 'Bob\'s ticket reached Alice\'s cloud');
  assert.deepEqual(await liveLots('bob'), ['B-secret'], 'Bob\'s cloud was polluted');
  // alice signs in again: the device is bob's, so she takes her own cloud copy and nothing of Bob's is uploaded
  const again = createMirror({ db: alice.db, fs, firestore: alice.firestore, uid: 'alice' });
  assert.equal(await again.needsAdoption(), true);
  assert.equal(await runAdoption({ mirror: again, db: alice.db, uid: 'alice' }), 'replace-local');
  await again.start(); await sleep(1500);
  assert.deepEqual(await localLots(alice), ['A1']);
  assert.deepEqual(await liveLots('alice'), ['A1'], 'Bob\'s ticket reached Alice\'s cloud on her next sign-in');
  again.stop(); bob.stop();
});

test('a late ack after sign-out (device detached) does not bring the old sync state back', async () => {
  const alice = await makeDevice(env, 'alice');
  await put(alice, 'ticketLots', [lot('A1')]); await join(alice, 'upload'); await settled(alice);
  await fs.disableNetwork(alice.firestore);
  await put(alice, 'ticketLots', [lot('A1', 4)]); await alice.mirror.flush();
  alice.mirror.stop(); await clearState(alice.db, 'alice');                          // sign-out: detach and remember whose data this is
  await fs.enableNetwork(alice.firestore); await sleep(2500);
  assert.equal(await loadState(alice.db), null, 'a late ack re-attached a signed-out device');
  assert.equal(await loadLastUid(alice.db), 'alice');
});

test('the audit that finishes after stop() writes no state and starts no listener', async () => {
  await bobHasSecret();
  const counting = gate(); let hit = 0;
  const alice = await makeDevice(env, 'alice', { hold: true, fsPatch: { getCountFromServer: async () => { hit += 1; await counting.promise; return { data: () => ({ count: 9999 }) }; } } });
  await put(alice, 'ticketLots', [lot('A1')]); await join(alice, 'upload'); await alice.mirror.drain(20000);
  await waitFor(() => alice.held.length > 0, 'the audit timer is parked');
  alice.release(); alice.holding = true;                                              // run the parked audit/flush once
  await waitFor(() => hit > 0, 'the audit is waiting for the server count');
  const before = JSON.stringify((await loadState(alice.db)).acked);
  alice.mirror.stop();
  const bob = await bobTakesOver(alice.db);
  counting.open(); await sleep(1000);
  const state = await loadState(alice.db);
  assert.equal(state.uid, 'bob', 'the finished audit wrote Alice\'s state over Bob\'s');
  assert.notEqual(JSON.stringify(state.acked), before);
  assert.deepEqual(await localLots(alice), ['B-secret']);
  assert.equal(alice.mirror.status().phase, 'off');
  bob.stop();
});

test('a refusal that is handled after stop() cannot change the new account\'s data (reject path)', async () => {
  await bobHasSecret();
  const reading = gate(); let hit = 0;
  const a = await makeDevice(env, 'alice', { fsPatch: { getDocFromServer: async (...args) => { hit += 1; await reading.promise; return fs.getDocFromServer(...args); } } });
  const c = await makeDevice(env, 'alice');
  await put(a, 'ticketLots', [lot('l1', 2)]); await join(a, 'upload'); await settled(a); await join(c, 'replace-local');
  await fs.disableNetwork(a.firestore);
  await setTransfers(a, [xfer('ta', 'l1', 2)]); await a.mirror.flush();             // a's lock batch waits in the SDK queue
  await setTransfers(c, [xfer('tc', 'l1', 2)]); await settled(c);                    // the other device wins the lock
  await fs.enableNetwork(a.firestore);
  await waitFor(() => hit > 0, 'the rejected batch is being reconciled (waiting for the server read)');
  a.mirror.stop();
  const bob = await bobTakesOver(a.db);
  reading.open(); await sleep(1500);
  assert.equal((await loadState(a.db)).uid, 'bob');
  assert.deepEqual(await localLots(a), ['B-secret']);
  assert.deepEqual(a.dropped, [], 'a stopped mirror must not report anything');
  assert.deepEqual(await liveLots('bob'), ['B-secret']);
  bob.stop();
});

test('writeStateIfOwner: writes only while the stored state names the account and the caller is alive — decided inside the write transaction', async () => {
  const db = await openTicketlyDb(createFakeIndexedDB());
  const stored = () => new Promise(resolve => { const r = db.transaction(['settings']).objectStore('settings').get(STATE_KEY); r.onsuccess = () => resolve(r.result?.value ?? null); });
  const seed = uid => new Promise((resolve, reject) => { const tx = db.transaction(['settings'], 'readwrite'); tx.objectStore('settings').put({ key: STATE_KEY, value: { uid, mark: 'seed' } }); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  assert.equal(await writeStateIfOwner(db, 'alice', { uid: 'alice', mark: 'x' }), false, 'a detached device (no state) must not be re-attached');
  assert.equal(await stored(), null);
  await seed('bob');
  assert.equal(await writeStateIfOwner(db, 'alice', { uid: 'alice', mark: 'stale' }), false, 'another account\'s state must not be overwritten');
  assert.equal((await stored()).uid, 'bob');
  await seed('alice');
  assert.equal(await writeStateIfOwner(db, 'alice', { uid: 'alice', mark: 'fresh' }), true);
  assert.equal((await stored()).mark, 'fresh');
  // the caller is alive when the write is requested and stopped before the transaction reads: nothing is written
  let alive = true;
  const pending = writeStateIfOwner(db, 'alice', { uid: 'alice', mark: 'late' }, () => alive);
  alive = false;
  assert.equal(await pending, false);
  assert.equal((await stored()).mark, 'fresh');
});

test('guard: a same-account mirror still acknowledges, drains and reports synced exactly as before', async () => {
  const a = await makeDevice(env, 'alice');
  await put(a, 'ticketLots', [lot('A1')]); await join(a, 'upload'); await settled(a);
  await put(a, 'ticketLots', [lot('A1', 3), lot('A2')]);
  assert.equal((await a.mirror.drain(15000)).ok, true);
  assert.equal(a.mirror.status().phase, 'synced');
  const saved = await loadState(a.db);
  assert.equal(saved.uid, 'alice');
  assert.ok(saved.acked[Object.keys(saved.acked).find(id => id.startsWith('ticketLots:A2'))], 'the acknowledgement was persisted');
  assert.deepEqual(await liveLots('alice'), ['A1', 'A2']);
});
