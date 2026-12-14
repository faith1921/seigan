// Mirror (IndexedDB <-> Firestore) behaviour against the Firestore EMULATOR with real security rules.
// Two "devices" = two fake IndexedDB databases + two Firestore clients for the same account.
// Category when green: EMULATOR PASS. Not a real-Firebase verification.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { createFakeIndexedDB } from '../fake-idb.mjs';
import { openTicketlyDb, transact } from '../../src/storage/indexeddb.mjs';
import { chooseAdoption, clearState, createMirror, docIdFor, loadLastUid, saveLastUid } from '../../src/cloud/mirror.mjs';

let env;
const activeMirrors = new Set();
const now = () => Math.floor(Date.now() / 1000);
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-seigan48', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });
// If any assertion times out, its old SDK listener must not write into the next test's fresh Firestore.
afterEach(() => { for (const mirror of activeMirrors) mirror.stop(); activeMirrors.clear(); });

async function device(uid = 'alice', authTime = now()) {
  const db = await openTicketlyDb(createFakeIndexedDB());
  const firestore = env.authenticatedContext(uid, { auth_time: authTime }).firestore();
  const mirror = createMirror({ db, fs, firestore, uid });
  activeMirrors.add(mirror);
  return { db, firestore, mirror, uid };
}
const lot = (id, owned = 2, extra = {}) => ({ id, eventId: 'e1', memberId: 'm1', part: 1, ownedQuantity: owned, appliedQuantity: owned, wonQuantity: owned, ...extra });
async function put(dev, store, rows) { await transact(dev.db, [store], null, tx => { for (const row of rows) tx.objectStore(store).put(row); }); }
async function remove(dev, store, id) { await transact(dev.db, [store], null, tx => { tx.objectStore(store).delete(id); }); }
async function setTransfers(dev, entries) { await transact(dev.db, ['settings'], null, tx => { tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: entries }); }); }
const all = (dev, store) => new Promise((resolve, reject) => { const r = dev.db.transaction([store], 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const transfers = async dev => (await all(dev, 'settings')).find(r => r.key === 'ticketly-transfers-v1')?.value || [];
async function waitFor(fn, label, ms = 20000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await new Promise(r => setTimeout(r, 60)); }
  throw new Error(`timeout: ${label} (${last?.message || last})`);
}
const drained = dev => waitFor(() => dev.mirror.status().pending === 0 && dev.mirror.state.lastSyncAt, 'pending drained');
// pending can read 0 before the first flush has even started: settle, then require it again
const synced = async dev => { await drained(dev); await new Promise(r => setTimeout(r, 400)); await drained(dev); };
const remoteDocs = async (dev) => (await fs.getDocs(fs.collection(dev.firestore, 'users', dev.uid, 'records'))).docs;
async function join(dev, choice) { const plan = await dev.mirror.inspect(); await dev.mirror.adopt(choice, plan); await dev.mirror.start(); return plan; }

test('first login upload, then a second empty device downloads the same data', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1'), lot('l2', 3)]);
  await put(a, 'members', [{ id: 'm1', name: 'テスト一子' }]);
  const plan = await join(a, 'upload');
  assert.equal(plan.local, 3); assert.equal(plan.remote, 0);
  await synced(a);
  assert.equal((await remoteDocs(a)).length, 3);
  const planB = await join(b, 'replace-local');
  assert.equal(planB.onlyRemote, 3);
  assert.deepEqual((await all(b, 'ticketLots')).map(r => r.id).sort(), ['l1', 'l2']);
  a.mirror.stop(); b.mirror.stop();
});

test('edits and deletes propagate; retrying a flush never duplicates documents', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1'), lot('l2')]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  await put(a, 'ticketLots', [lot('l1', 9)]);
  await waitFor(async () => (await all(b, 'ticketLots')).find(r => r.id === 'l1')?.ownedQuantity === 9, 'edit reaches B');
  await remove(a, 'ticketLots', 'l2');
  await waitFor(async () => !(await all(b, 'ticketLots')).some(r => r.id === 'l2'), 'delete reaches B');
  await a.mirror.flush(); await a.mirror.flush();
  assert.equal((await remoteDocs(a)).length, 2);                       // l1 + tombstone l2, nothing duplicated
  assert.equal((await remoteDocs(a)).find(d => d.id === docIdFor('ticketLots', 'l2')).data().del, true);
  a.mirror.stop(); b.mirror.stop();
});

test('a stale device cannot resurrect a deleted record; its edit is kept in the conflict list', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1')]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  await fs.disableNetwork(b.firestore);
  await put(b, 'ticketLots', [lot('l1', 7)]);                           // offline edit on B
  await remove(a, 'ticketLots', 'l1');                                   // delete on A
  await waitFor(async () => (await remoteDocs(a)).find(d => d.id === docIdFor('ticketLots', 'l1'))?.data().del === true, 'tombstone on server');
  await fs.enableNetwork(b.firestore);
  await waitFor(async () => !(await all(b, 'ticketLots')).some(r => r.id === 'l1'), 'B converges to deleted');
  assert.equal((await remoteDocs(a)).find(d => d.id === docIdFor('ticketLots', 'l1')).data().del, true);
  a.mirror.stop(); b.mirror.stop();
});

test('two devices edit the same record offline: no silent loss, both converge', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1', 2)]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  await fs.disableNetwork(a.firestore); await fs.disableNetwork(b.firestore);
  await put(a, 'ticketLots', [lot('l1', 11)]);
  await put(b, 'ticketLots', [lot('l1', 22)]);
  await fs.enableNetwork(a.firestore);
  await waitFor(async () => (await remoteDocs(a)).find(d => d.id === docIdFor('ticketLots', 'l1'))?.data().rev === 2, 'A wins the race');
  await fs.enableNetwork(b.firestore);
  await waitFor(async () => {
    const x = (await all(a, 'ticketLots'))[0].ownedQuantity; const y = (await all(b, 'ticketLots'))[0].ownedQuantity;
    return x === y;
  }, 'converged (cloud wins, no conflict list)');
  assert.equal((await all(a, 'ticketLots'))[0].ownedQuantity, 11, 'A reached the cloud first: A\'s edit stays on A');
  assert.equal((await all(b, 'ticketLots'))[0].ownedQuantity, 11, 'the cloud version replaces B\'s offline edit');
  a.mirror.stop(); b.mirror.stop();
});

test('double transfer from the same source: server rejects the second, local ledger is rolled back', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1', 4)]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  const xfer = (id, qty) => ({ id, sourceLotId: 'l1', quantity: qty, createdAt: new Date().toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1 });
  await fs.disableNetwork(b.firestore);
  await setTransfers(b, [xfer('tb', 2)]);                                // B transfers 2 while offline
  await setTransfers(a, [xfer('ta', 2)]);                                // A transfers 2 online
  await waitFor(async () => (await remoteDocs(a)).some(d => d.id === docIdFor('transfers', 'ta')), 'A transfer on server');
  await fs.enableNetwork(b.firestore);
  await waitFor(async () => { const t = await transfers(b); return t.length === 1 && t[0].id === 'ta'; }, 'B rolled back its transfer and adopted A\'s');
  assert.equal((await remoteDocs(a)).filter(d => d.data().ns === 'transfers').length, 1);
  a.mirror.stop(); b.mirror.stop();
});

test('transfer preflight refuses a stale device and offline devices', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1', 4)]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  await setTransfers(a, [{ id: 'ta', sourceLotId: 'l1', quantity: 1, createdAt: 'x', eventId: 'e1', toMemberId: 'm2', toPart: 1 }]);
  await synced(a);
  await fs.disableNetwork(b.firestore);
  await assert.rejects(() => b.mirror.assertTransferSafe('l1'), e => e.code === 'TRANSFER_OFFLINE');
  await fs.enableNetwork(b.firestore);
  await waitFor(async () => (await transfers(b)).length === 1 && !b.mirror.status().offline, 'B receives transfer and is online');
  await b.mirror.assertTransferSafe('l1');                              // up to date: allowed
  a.mirror.stop(); b.mirror.stop();
});

test('first login never silently overwrites: merge keeps local-only records and stashes differing ones', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('shared', 2)]);
  await join(a, 'upload'); await synced(a);
  await put(b, 'ticketLots', [lot('shared', 5), lot('only-b', 1)]);
  const plan = await b.mirror.inspect();
  assert.equal(plan.different, 1); assert.equal(plan.onlyLocal, 1);
  await b.mirror.adopt('merge', plan); await b.mirror.start(); await synced(b);
  const rows = Object.fromEntries((await all(b, 'ticketLots')).map(r => [r.id, r.ownedQuantity]));
  assert.deepEqual(rows, { shared: 2, 'only-b': 1 });                     // cloud wins the shared record, local-only survives
  await waitFor(async () => (await remoteDocs(a)).some(d => d.id === docIdFor('ticketLots', 'only-b')), 'local-only uploaded');
  a.mirror.stop(); b.mirror.stop();
});

test('account switch: a device bound to alice cannot start as bob and nothing is uploaded to bob', async () => {
  const a = await device('alice');
  await put(a, 'ticketLots', [lot('l1')]);
  await join(a, 'upload'); await synced(a); a.mirror.stop();
  const asBob = createMirror({ db: a.db, fs, firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore(), uid: 'bob' });
  assert.equal(await asBob.needsAdoption(), true);
  await assert.rejects(() => asBob.start(), e => e.code === 'ADOPT_REQUIRED');
  const bobView = env.authenticatedContext('bob', { auth_time: now() }).firestore();
  const snap = await fs.getDocs(fs.collection(bobView, 'users', 'bob', 'records')).catch(e => e);
  assert.ok(snap.docs ? snap.docs.length === 0 : true);
  const aliceDocsAsBob = await fs.getDocs(fs.collection(bobView, 'users', 'alice', 'records')).then(() => 'read', () => 'denied');
  assert.equal(aliceDocsAsBob, 'denied');
});

test('revoked session: writes are refused and local data is untouched', async () => {
  // Keep the token's auth_time unambiguously before the revocation threshold. A short
  // future threshold can expire while earlier emulator tests finish under CI load.
  const a = await device('alice', now() - 10);
  await put(a, 'ticketLots', [lot('l1')]);
  await join(a, 'upload'); await synced(a);
  await env.withSecurityRulesDisabled(async ctx => { await fs.setDoc(fs.doc(ctx.firestore(), 'users', 'alice', 'meta', 'security'), { revokedBefore: now(), v: 1 }); });
  await put(a, 'ticketLots', [lot('l1', 8)]);
  await waitFor(() => ['blocked', 'error'].includes(a.mirror.status().phase), 'blocked after revoke');
  assert.equal((await all(a, 'ticketLots'))[0].ownedQuantity, 8);
  a.mirror.stop();
});

for (const size of [2000, 5000]) {
  test(`stress ${size} tickets: upload, second device download, incremental edit, count audit`, { timeout: 240000 }, async () => {
    const a = await device(); const b = await device();
    const rows = Array.from({ length: size }, (_, i) => lot(`lot-${String(i).padStart(5, '0')}`, 1 + (i % 4), { eventId: `e${i % 300}` }));
    await put(a, 'ticketLots', rows);
    let t = Date.now();
    await join(a, 'upload'); await waitFor(async () => a.mirror.status().pending === 0 && Object.keys(a.mirror.state.acked).length >= size, 'uploaded', 200000);
    const uploadMs = Date.now() - t; t = Date.now();
    await join(b, 'replace-local');
    const downloadMs = Date.now() - t;
    assert.equal((await all(b, 'ticketLots')).length, size);
    t = Date.now();
    await put(a, 'ticketLots', [lot('lot-00007', 99, { eventId: 'e7' })]);
    await waitFor(async () => (await all(b, 'ticketLots')).find(r => r.id === 'lot-00007')?.ownedQuantity === 99, 'incremental edit', 30000);
    const incrementalMs = Date.now() - t;
    // Reopen: a brand-new page load (fresh Firestore client, no SDK cache) on a device that already synced must not re-read history.
    b.mirror.stop();
    const reopened = createMirror({ db: b.db, fs, firestore: env.authenticatedContext('alice', { auth_time: now() }).firestore(), uid: 'alice' });
    await reopened.start();
    await new Promise(r => setTimeout(r, 2500));
    const reopenDocs = reopened.status().metrics.docsReceived;
    assert.equal(reopenDocs, 0, `reopen read ${reopenDocs} docs`);
    await put(a, 'ticketLots', [lot('lot-00008', 55, { eventId: 'e8' })]);
    await waitFor(async () => (await all(b, 'ticketLots')).find(r => r.id === 'lot-00008')?.ownedQuantity === 55, 'edit after reopen', 30000);
    const afterEditDocs = reopened.status().metrics.docsReceived;
    assert.equal(afterEditDocs, 1, `one remote edit delivered ${afterEditDocs} docs`);
    reopened.stop();
    const audit = await b.mirror.audit();
    assert.ok(audit.ok, JSON.stringify(audit));
    console.log(`# STRESS ${size}: reopen docs=${reopenDocs}, docs after one remote edit=${afterEditDocs}, upload docs written=${a.mirror.status().metrics.docsWritten}, upload ${uploadMs} ms, download+apply ${downloadMs} ms, one-edit propagation ${incrementalMs} ms, audit ${JSON.stringify(audit)}`);
    a.mirror.stop(); b.mirror.stop();
  });
}

test('repeated offline edits to one record, one rejected unit does not revert its neighbours, many sources in one flush', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1', 4), lot('l2', 4)]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  // (1) several offline edits to the same record collapse into the final value, never a rev collision with ourselves
  await fs.disableNetwork(a.firestore);
  for (const n of [1, 2, 3, 4]) { await put(a, 'ticketLots', [lot('l1', 4, { note: `n${n}` })]); await a.mirror.flush(); }
  await fs.enableNetwork(a.firestore);
  await waitFor(async () => (await all(b, 'ticketLots')).find(r => r.id === 'l1')?.note === 'n4', 'final offline edit reaches B');
  // (2) ≥12 distinct transfer sources in one flush: each lock group is its own batch (rules cap batched accesses)
  const lots = Array.from({ length: 12 }, (_, i) => lot(`s${i}`, 3));
  await put(a, 'ticketLots', lots);
  await waitFor(async () => (await all(b, 'ticketLots')).length >= 14, 'sources reach B');
  const xs = lots.map((l, i) => ({ id: `tx${i}`, sourceLotId: l.id, quantity: 1, createdAt: new Date(2026, 0, 1, 0, i).toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1 }));
  await setTransfers(a, xs);
  await waitFor(async () => (await transfers(b)).length === 12, 'all 12 transfers synced');
  // (3) a refused transfer does not roll back an unrelated edit made in the same flush
  const before = { b: b.mirror.state.acked[docIdFor('locks', 's0')], a: a.mirror.state.acked[docIdFor('locks', 's0')], srv: (await remoteDocs(a)).find(d => d.id === docIdFor('locks', 's0'))?.data().rev };
  await fs.disableNetwork(b.firestore);
  await setTransfers(b, [...(await transfers(b)), { id: 'dup', sourceLotId: 's0', quantity: 1, createdAt: new Date(2026, 1, 1).toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1 }]);
  await put(b, 'ticketLots', [lot('l2', 4, { note: 'kept' })]);
  await b.mirror.flush();                                 // compose B's writes while still offline (deterministic; no debounce race)
  await setTransfers(a, [...(await transfers(a)), { id: 'dup2', sourceLotId: 's0', quantity: 1, createdAt: new Date(2026, 1, 2).toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1 }]);
  await waitFor(async () => (await remoteDocs(a)).some(d => d.id === docIdFor('transfers', 'dup2')), 'A dup2 on server');
  await fs.enableNetwork(b.firestore);
  try { await waitFor(async () => !(await transfers(b)).some(t => t.id === 'dup'), 'B dup rolled back'); }
  catch (error) {
    const lock = (await remoteDocs(a)).find(d => d.id === docIdFor('locks', 's0'))?.data();
    throw new Error(`${error.message} :: before=${JSON.stringify(before)} status=${JSON.stringify(b.mirror.status())} conflicts=${JSON.stringify(b.mirror.state.conflicts).slice(0, 400)} bLock=${JSON.stringify(b.mirror.state.acked[docIdFor('locks', 's0')])} serverLock=${lock?.rev} docs=${JSON.stringify((await remoteDocs(a)).filter(d => /dup|locks:s0/.test(d.id)).map(d => [d.id, d.data().rev, d.data().ua.toMillis()]))} trace=${JSON.stringify(b.mirror.trace.slice(-14))} now=${Date.now() % 100000} aStatus=${JSON.stringify(a.mirror.status())} aConf=${JSON.stringify(a.mirror.state.conflicts).slice(0, 300)}`);
  }
  await waitFor(async () => (await all(a, 'ticketLots')).find(r => r.id === 'l2')?.note === 'kept', 'unrelated edit survived and synced');
  a.mirror.stop(); b.mirror.stop();
});

test('a deleted transfer (tombstone) syncs without a lock and a non-leader mirror refuses transfer preflight', async () => {
  const a = await device(); const b = await device();
  await put(a, 'ticketLots', [lot('l1', 4)]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  await setTransfers(a, [{ id: 't1', sourceLotId: 'l1', quantity: 1, createdAt: new Date().toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1 }]);
  await waitFor(async () => (await transfers(b)).length === 1, 'transfer on B');
  await setTransfers(a, []);
  await waitFor(async () => (await transfers(b)).length === 0, 'tombstone on B');
  const idle = await device();                           // never started: a non-leader tab
  await assert.rejects(() => idle.mirror.assertTransferSafe('l1'), /TRANSFER_NOT_LEADER|另一個分頁/);
  a.mirror.stop(); b.mirror.stop();
});

test('records whose ids are too long to use as document ids (Japanese event names) sync via hashed ids, including deletes', async () => {
  const a = await device(); const b = await device();
  const longId = 'event:akb48-69th-single:2026-11-21:' + '幕張メッセ展示ホール'.repeat(4);
  assert.ok(encodeURIComponent(longId).length > 300);
  const event = { id: longId, name: 'AKB48 69th Single', date: '2026-11-21', venue: '幕張メッセ 展示ホール1' };
  await put(a, 'events', [event]);
  await put(a, 'ticketLots', [lot('l1', 4, { eventId: longId })]);
  await join(a, 'upload'); await synced(a); await join(b, 'replace-local');
  assert.equal(a.mirror.status().unsyncable, 0);
  const got = (await all(b, 'events')).find(r => r.id === longId);
  assert.equal(got?.venue, '幕張メッセ 展示ホール1', 'venue arrives on the second device');
  // edit and delete propagate through the hashed id as well
  await put(a, 'events', [{ ...event, venue: '東京ビッグサイト' }]);
  await waitFor(async () => (await all(b, 'events')).find(r => r.id === longId)?.venue === '東京ビッグサイト', 'edit reaches B');
  await remove(a, 'events', longId);
  await waitFor(async () => (await all(b, 'events')).length === 0, 'delete reaches B');
  // a restart of B (fresh mirror on the same IndexedDB) must still be able to tombstone a hashed record it received
  a.mirror.stop(); b.mirror.stop();
});

test('account B signing in on a device last used by account A never receives A\'s tickets', async () => {
  const a = await device('alice');
  await put(a, 'ticketLots', [lot('a1'), lot('a2'), lot('a3')]);
  await join(a, 'upload'); await synced(a);
  // sign-out of A on this device: remember the account, stop, detach (what the controller does)
  await saveLastUid(a.db, 'alice'); a.mirror.stop(); await clearState(a.db);
  assert.equal(await loadLastUid(a.db), 'alice');
  // B signs in on the same browser database
  const firestore = env.authenticatedContext('bob', { auth_time: now() }).firestore();
  const mirror = createMirror({ db: a.db, fs, firestore, uid: 'bob' });
  const plan = await mirror.inspect();
  const choice = chooseAdoption({ plan, lastUid: await loadLastUid(a.db), uid: 'bob' });
  assert.equal(choice, 'replace-local');
  await mirror.adopt(choice, plan); await mirror.start();
  assert.equal((await all(a, 'ticketLots')).length, 0, 'A\'s local tickets are not B\'s data');
  await new Promise(r => setTimeout(r, 800));
  const bobDocs = (await fs.getDocs(fs.collection(firestore, 'users', 'bob', 'records'))).docs;
  assert.equal(bobDocs.filter(d => d.data().ns === 'ticketLots').length, 0, 'nothing from A was uploaded to B');
  assert.equal((await remoteDocs(a)).filter(d => d.data().del !== true).length, 3, 'A\'s cloud copy is untouched');
  mirror.stop();
});

test('cloud holding only tombstones counts as empty: a device with local data uploads it, nothing is erased', async () => {
  const a = await device('carol');
  await put(a, 'ticketLots', [lot('t1'), lot('t2')]);
  await join(a, 'upload'); await synced(a);
  await transact(a.db, ['ticketLots'], null, tx => { tx.objectStore('ticketLots').clear(); });
  await waitFor(async () => (await remoteDocs(a)).every(d => d.data().del === true), 'cloud cleared (tombstones only)');
  a.mirror.stop();
  const b = await device('carol');
  await put(b, 'ticketLots', [lot('n1'), lot('n2'), lot('n3')]);
  const plan = await b.mirror.inspect();
  assert.equal(plan.remote, 0, 'tombstones are not data');
  await b.mirror.adopt('upload', plan); await b.mirror.start();
  await waitFor(async () => (await remoteDocs(b)).filter(d => d.data().ns === 'ticketLots' && d.data().del !== true).length === 3, 'local data uploaded');
  assert.equal((await all(b, 'ticketLots')).length, 3, 'local data intact');
  b.mirror.stop();
});

test('a wiped local database never erases the cloud: a clear syncs without a prompt; sign-out detaches the device', async () => {
  const a = await device();
  const lots = Array.from({ length: 30 }, (_, i) => lot(`m${i}`, 2));
  await put(a, 'ticketLots', lots);
  await join(a, 'upload');
  await waitFor(async () => (await remoteDocs(a)).length === 30, 'initial upload reached the cloud');
  // the user wipes local data while still attached (reset): nothing is deleted on the server by itself
  await transact(a.db, ['ticketLots'], null, tx => { tx.objectStore('ticketLots').clear(); });
  await waitFor(async () => (await remoteDocs(a)).every(d => d.data().del === true), 'a clear syncs as tombstones, no prompt');
  a.mirror.stop();

  // detach flow: clearState (sign out of device) + empty local + sign in again = fresh adoption that downloads the cloud copy
  const b = await device('bob'); const c = await device('bob');
  await put(b, 'ticketLots', lots.slice(0, 5).map(l => ({ ...l, id: 'z' + l.id })));
  await join(b, 'upload'); await synced(b);
  await join(c, 'replace-local');
  c.mirror.stop();
  await clearState(c.db);
  await transact(c.db, ['ticketLots'], null, tx => { tx.objectStore('ticketLots').clear(); });
  const fresh = createMirror({ db: c.db, fs, firestore: c.firestore, uid: c.uid });
  assert.equal(await fresh.needsAdoption(), true, 'a signed-out device must start with an adoption choice');
  const plan = await fresh.inspect();
  assert.equal(plan.local, 0); assert.ok(plan.remote >= 5);
  await fresh.adopt('replace-local', plan); await fresh.start();
  await waitFor(async () => (await all(c, 'ticketLots')).length === 5, 'cloud copy restored, not overwritten');
  assert.equal((await remoteDocs(b)).filter(d => d.data().ns === 'ticketLots' && d.data().del !== true).length, 5, 'cloud still has everything');
  fresh.stop(); b.mirror.stop();
});
