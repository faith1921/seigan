// Transfer integrity against the Firestore EMULATOR with the real security rules (never a stub that accepts every batch).
// Covers: P1-A (same-source lock in flight), P1-C (a transfer must not be submitted on a lock revision it was not validated
// against), and the "no UX regression" counters (no extra reads, no extra screen rebuilds).
// Category when green: EMULATOR PASS. Not a real-Firebase verification.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMirror, docIdFor } from '../../src/cloud/mirror.mjs';
import { stopAll, fs, makeEnv, makeDevice, lot, xfer, put, setTransfers, localTransfers, serverTransfers, serverDocs, waitFor, settled, join, sleep, getAll } from './helpers.mjs';

let env;
before(async () => { env = await makeEnv('demo-transfer-integrity'); });
after(async () => { await env?.cleanup(); });
afterEach(() => stopAll());
beforeEach(async () => { await env.clearFirestore(); });

const lockId = src => docIdFor('locks', src);
const ids = list => list.map(t => t.id).sort();
const lockRev = async (dev, src) => (await serverDocs(dev)).find(d => d.id === lockId(src))?.data().rev ?? 0;

async function synced(devs, lots) {
  const [a, ...rest] = devs;
  await put(a, 'ticketLots', lots);
  await join(a, 'upload'); await settled(a);
  for (const dev of rest) await join(dev, 'replace-local');
}

test('P1-A: 8 transfers from one source (two lock batches) — the second batch never reuses the first one\'s lock revision; drain() is ok only when all 8 are on the server', async () => {
  const a = await makeDevice(env);
  await synced([a], [lot('l1', 20)]);
  await fs.disableNetwork(a.firestore);                     // keeps the first lock batch in flight while the next flushes run
  await setTransfers(a, Array.from({ length: 8 }, (_, i) => xfer(`t${i}`, 'l1')));
  await a.mirror.flush(); await a.mirror.flush(); await a.mirror.flush();
  assert.equal(a.mirror.trace.filter(entry => entry[1] === 'submit' && /locks:l1@1(,|$)/.test(entry[3])).length, 1, 'lock revision 1 was submitted twice');
  const queued = await a.mirror.drain(300);
  assert.equal(queued.ok, false, 'drain must not report ok while transfers wait behind an in-flight lock');
  await fs.enableNetwork(a.firestore);
  const result = await a.mirror.drain(20000);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(ids(await serverTransfers(a)), ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'], 'drain said ok before every transfer reached the cloud');
  assert.equal((await localTransfers(a)).length, 8, 'the sync layer deleted local transfers');
  assert.equal(await lockRev(a, 'l1'), 2, 'two lock batches (5 + 3), each one bump, never the same revision twice');
  a.mirror.stop();
});

test('P1-A: two commits to one source while offline, then reconnect — both survive, the second waits for the first lock batch', async () => {
  const a = await makeDevice(env);
  await synced([a], [lot('l1', 20)]);
  await fs.disableNetwork(a.firestore);
  await setTransfers(a, [xfer('t0', 'l1')]); await a.mirror.flush();
  await setTransfers(a, [xfer('t0', 'l1'), xfer('t1', 'l1')]); await a.mirror.flush();
  const lockSubmits = a.mirror.trace.filter(entry => entry[1] === 'submit' && /locks:l1@1(,|$)/.test(entry[3])).length;
  assert.equal(lockSubmits, 1, 'the same lock revision was submitted twice while the first batch was still in flight');
  await fs.enableNetwork(a.firestore);
  await waitFor(async () => (await serverTransfers(a)).length === 2, 'both transfers on the server');
  assert.deepEqual(ids(await localTransfers(a)), ['t0', 't1']);
  assert.equal((await a.mirror.drain(10000)).ok, true);
  assert.equal(a.dropped.length, 0, 'nothing was dropped');
  a.mirror.stop();
});

test('P1-A: a rejected batch for a reason other than a competing device keeps the data and reports a rejected state (drain is not ok)', async () => {
  const a = await makeDevice(env);
  await synced([a], [lot('l1', 20)]);
  // 210k characters: the rules cap the canonical payload at 200000, so the server refuses it
  await setTransfers(a, [xfer('t0', 'l1', 1, { note: 'x'.repeat(210000) })]);
  await waitFor(() => a.mirror.status().phase === 'error', 'rejected state shown');
  assert.equal((await localTransfers(a)).length, 1, 'a refusal that is not a lost race must never delete the user\'s transfer');
  const written = a.mirror.status().metrics.docsWritten;
  const result = await a.mirror.drain(1500);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'rejected');
  assert.ok(a.mirror.status().metrics.docsWritten - written <= 2, 'a refused batch is not resubmitted in a loop');
  assert.equal((await serverTransfers(a)).length, 0);
  a.mirror.stop();
});

test('P1-A: after a restart the SDK still holds an older pending batch for the same lock revision — nothing is lost', async () => {
  const a = await makeDevice(env);
  await synced([a], [lot('l1', 20)]);
  await fs.disableNetwork(a.firestore);
  await setTransfers(a, [xfer('t0', 'l1')]); await a.mirror.flush();      // pending write of the previous page load
  a.mirror.stop();
  // new page load: same IndexedDB, same persistent write queue, no memory of what was in flight
  const second = createMirror({ db: a.db, fs, firestore: a.firestore, uid: 'alice' });
  await setTransfers(a, [xfer('t0', 'l1'), xfer('t1', 'l1')]);
  await second.start(); await second.flush();
  await fs.enableNetwork(a.firestore);
  await waitFor(async () => (await serverTransfers(a)).length === 2, 'both transfers reached the server');
  assert.deepEqual(ids(await localTransfers(a)), ['t0', 't1'], 'the restarted mirror mistook its own earlier batch for a rival and deleted t1');
  assert.equal((await second.drain(10000)).ok, true);
  second.stop();
});

/** A second page load on the same IndexedDB and the same SDK write queue; its timers are parked so the test decides when it flushes. */
function reloadedMirror(dev) {
  const held = []; const dropped = [];
  const mirror = createMirror({ db: dev.db, fs, firestore: dev.firestore, uid: dev.uid, setTimer: fn => (held.push(fn), 0), onTransfersDropped: list => dropped.push(...list) });
  return { mirror, dropped, held };
}

test('A.5: after a restart the device\'s OWN older pending lock batch is not mistaken for a rival — the newer transfer survives and goes out on the next revision', async () => {
  const a = await makeDevice(env);
  await synced([a], [lot('l1', 20)]);
  await fs.disableNetwork(a.firestore);
  await setTransfers(a, [xfer('t0', 'l1')]); await a.mirror.flush();         // lock@1 + t0 pending in the SDK queue of the previous page load
  a.mirror.stop();
  const second = reloadedMirror(a);
  await second.mirror.start();
  await setTransfers(a, [xfer('t0', 'l1'), xfer('t1', 'l1')]);              // created after the reload; its flush has not run yet
  await fs.enableNetwork(a.firestore);
  await waitFor(async () => (await serverTransfers(a)).some(t => t.id === 't0'), 'the older batch reached the server');
  await sleep(1500);                                                         // its echo has been applied by now
  assert.deepEqual(ids(await localTransfers(a)), ['t0', 't1'], 'the device cancelled its own legitimate transfer');
  assert.deepEqual(second.dropped, [], 'the user must not be told that a transfer did not take effect');
  await second.mirror.flush();
  await waitFor(async () => (await serverTransfers(a)).length === 2, 'the newer transfer reached the server');
  assert.equal((await second.mirror.drain(10000)).ok, true);
  assert.equal(await lockRev(a, 'l1'), 2, 'exactly one lock bump per batch');
  const submits = second.mirror.trace.filter(entry => entry[1] === 'submit').map(entry => entry[3]);
  assert.ok(!submits.some(text => /locks:l1@1(,|$)/.test(text)), `the restarted mirror re-submitted lock revision 1: ${submits}`);
  second.mirror.stop();
});

test('A.5: a REAL rival that wins the lock while the older batch is pending — the unsent transfer is still cancelled (P1-C stays closed)', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env);
  await synced([a, b], [lot('l1', 2)]);
  await fs.disableNetwork(a.firestore);
  await setTransfers(a, [xfer('ta', 'l1', 2)]); await a.mirror.flush();     // a's lock@1 batch waits for the network
  a.mirror.stop();
  const second = reloadedMirror(a);
  await second.mirror.start();
  await setTransfers(a, [xfer('ta', 'l1', 2), xfer('tb2', 'l1', 1)]);       // created after the reload, not sent
  await setTransfers(b, [xfer('tb', 'l1', 2)]); await settled(b);            // the rival is acknowledged first
  await fs.enableNetwork(a.firestore);
  await waitFor(async () => ids(await localTransfers(a)).join() === 'tb', 'a converged on the rival\'s transfer', 25000);
  await sleep(1500);
  assert.deepEqual(ids(await serverTransfers(b)), ['tb'], 'two exclusive transfers were accepted');
  assert.deepEqual(ids(await localTransfers(a)), ['tb'], 'the losing device must converge on the rival\'s transfer');
  assert.ok(second.dropped.length >= 1 || a.dropped.length >= 1, 'the user is told');
  second.mirror.stop();
});

test('P1-C: a transfer that was validated before a rival device\'s transfer arrived is NOT submitted on the newer lock revision', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env, 'alice', { hold: true });
  await synced([a, b], [lot('l1', 2)]);                     // source holds 2 tickets
  await setTransfers(b, [xfer('tb', 'l1', 2)]);             // B passed its checks and wrote locally; its flush is still waiting
  await setTransfers(a, [xfer('ta', 'l1', 2)]);             // A transfers the same 2 tickets and is acknowledged
  await waitFor(async () => (await serverTransfers(a)).some(t => t.id === 'ta'), 'A accepted');
  await waitFor(() => b.mirror.state.acked[lockId('l1')]?.[0] === 1, 'B learned A\'s lock revision');
  b.release();                                              // now B flushes
  await sleep(1500); await b.mirror.drain(10000).catch(() => {});
  const accepted = await serverTransfers(a);
  assert.deepEqual(ids(accepted), ['ta'], 'two mutually exclusive transfers were both accepted by the server');
  assert.deepEqual(ids(await localTransfers(b)), ['ta'], 'B keeps a transfer the server never accepted');
  assert.deepEqual(b.dropped, ['tb'], 'B is told which transfer did not take effect');
  assert.equal(await lockRev(a, 'l1'), 1);
  a.mirror.stop(); b.mirror.stop();
});

test('P1-C: a refused transfer never comes back to life when the first one is reversed later', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env, 'alice', { hold: true });
  await synced([a, b], [lot('l1', 2)]);
  await setTransfers(b, [xfer('tb', 'l1', 2)]);
  await setTransfers(a, [xfer('ta', 'l1', 2)]);
  await waitFor(() => b.mirror.state.acked[lockId('l1')]?.[0] === 1, 'B learned A\'s lock revision');
  b.release(); await sleep(800);
  await setTransfers(a, [xfer('ta', 'l1', 2, { reversedAt: new Date().toISOString() })]);   // A undoes its transfer
  await waitFor(async () => (await localTransfers(b)).find(t => t.id === 'ta')?.reversedAt, 'reversal reaches B');
  await sleep(800);
  assert.deepEqual(ids(await serverTransfers(a)), ['ta'], 'tb must not appear on the server');
  assert.deepEqual(ids(await localTransfers(b)), ['ta'], 'tb must not appear on B');
  assert.deepEqual(ids(await localTransfers(a)), ['ta']);
  a.mirror.stop(); b.mirror.stop();
});

test('P1-C: a real race (both flush before hearing from each other) — exactly one wins, the loser is removed locally and reported', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env);
  await synced([a, b], [lot('l1', 2)]);
  await fs.disableNetwork(a.firestore); await fs.disableNetwork(b.firestore);
  await setTransfers(a, [xfer('ta', 'l1', 2)]); await setTransfers(b, [xfer('tb', 'l1', 2)]);
  await a.mirror.flush(); await b.mirror.flush();
  await fs.enableNetwork(a.firestore); await sleep(300); await fs.enableNetwork(b.firestore);
  await waitFor(async () => (await serverTransfers(a)).length === 1, 'one transfer on the server');
  const winner = (await serverTransfers(a))[0].id;
  const loser = winner === 'ta' ? b : a;
  await waitFor(async () => (await localTransfers(loser)).length === 1 && (await localTransfers(loser))[0].id === winner, 'loser converged on the winner');
  await sleep(1000);
  assert.equal((await serverTransfers(a)).length, 1);
  assert.equal(loser.dropped.length, 1);
  a.mirror.stop(); b.mirror.stop();
});

test('P1-C: legitimate partial transfers keep working — sequential, chained A→B→C, and a reversal that rebases onto a rival\'s lock bump', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env, 'alice', { hold: true });
  await synced([a, b], [lot('l1', 6)]);
  // sequential partial transfers from one source on one device, each acknowledged before the next
  for (let i = 0; i < 3; i += 1) { await setTransfers(a, [...(await localTransfers(a)), xfer(`t${i}`, 'l1', 1)]); await settled(a); }
  assert.deepEqual(ids(await serverTransfers(a)), ['t0', 't1', 't2']);
  // chain: forward what t0 delivered (its own lock id)
  await setTransfers(a, [...(await localTransfers(a)), xfer('t3', 'transfer:t0', 1)]); await settled(a);
  assert.equal((await serverTransfers(a)).length, 4);
  // B has an unsent REVERSAL of t1; A meanwhile transfers again from l1 (lock moves). The reversal is an edit of an
  // acknowledged transfer, so it rebases onto the new lock revision instead of being dropped.
  await waitFor(async () => (await localTransfers(b)).length === 4, 'B has the four transfers');
  await setTransfers(b, (await localTransfers(b)).map(t => (t.id === 't1' ? { ...t, reversedAt: new Date().toISOString() } : t)));
  await setTransfers(a, [...(await localTransfers(a)), xfer('t4', 'l1', 1)]); await settled(a);
  await waitFor(() => b.mirror.state.acked[lockId('l1')]?.[0] >= 4, 'B learned the new lock revision');
  b.release();
  await waitFor(async () => (await serverTransfers(a)).find(t => t.id === 't1')?.reversedAt, 'the reversal reached the server');
  assert.equal(b.dropped.length, 0, 'an edit of an acknowledged transfer is never dropped');
  assert.deepEqual(ids(await serverTransfers(a)), ['t0', 't1', 't2', 't3', 't4']);
  a.mirror.stop(); b.mirror.stop();
});

test('UX: ordinary edits cost no extra reads, no screen rebuilds and no dialogs; a transfer is one batch', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env);
  await synced([a, b], [lot('l1', 6), lot('l2', 3)]);
  const applied = { a: a.remoteApplied, b: b.remoteApplied };
  const written = a.mirror.status().metrics.docsWritten;
  await put(a, 'ticketLots', [lot('l2', 5)]);                                // an ordinary edit
  await waitFor(async () => (await getAll(b, 'ticketLots')).find(r => r.id === 'l2')?.ownedQuantity === 5, 'edit reaches B');
  await settled(a);
  assert.equal(a.reads.getDocFromServer, 0, 'an edit must not read anything from the server');
  assert.equal(a.mirror.status().metrics.docsWritten - written, 1, 'one record = one write');
  assert.equal(a.remoteApplied, applied.a, 'the writer does not rebuild its own screen');
  assert.equal(b.remoteApplied - applied.b, 1, 'the other device rebuilds once');
  await setTransfers(a, [xfer('t0', 'l1', 1)]); await settled(a);          // a transfer: lock + entry in one batch
  assert.equal(a.mirror.status().metrics.docsWritten - written, 3);
  assert.equal(a.reads.getDocFromServer, 0, 'writing a transfer reads nothing either');
  assert.equal(a.dropped.length + b.dropped.length, 0);
  a.mirror.stop(); b.mirror.stop();
});

test('UX: the preflight for many sources reads each distinct source once, in one parallel round', async () => {
  const a = await makeDevice(env);
  await synced([a], [lot('s1', 5), lot('s2', 5), lot('s3', 5)]);
  const before = a.reads.getDocFromServer;
  const started = Date.now();
  await a.mirror.assertTransfersSafe(['s1', 's2', 's3', 's1', 's2', 's1']);
  assert.equal(a.reads.getDocFromServer - before, 3, 'one read per distinct source');
  assert.ok(Date.now() - started < 3000);
  await setTransfers(a, [xfer('t0', 's2', 1)]); await settled(a);          // s2's lock moved on this device: still known, still safe
  await a.mirror.assertTransfersSafe(['s2']);
  a.mirror.stop();
});

test('preflight refuses a source whose lock moved elsewhere without touching the local lock record', async () => {
  const a = await makeDevice(env);
  const b = await makeDevice(env, 'alice', { hold: true });
  await synced([a, b], [lot('l1', 4)]);
  await fs.disableNetwork(b.firestore);
  await setTransfers(a, [xfer('ta', 'l1', 1)]); await settled(a);
  await fs.enableNetwork(b.firestore);
  await assert.rejects(() => b.mirror.assertTransfersSafe(['l1']), e => e.code === 'TRANSFER_STALE' || e.code === 'TRANSFER_OFFLINE');
  assert.equal(b.mirror.state.acked[lockId('l1')]?.[0] ?? 0, 0, 'the lock must only be learned together with the transfer entries that explain it');
  a.mirror.stop(); b.mirror.stop();
});
