'use strict';
// P2: a WithLIVE reconcile that moves tickets between members (transfers) follows the same cloud transfer checks as a manual
// transfer; every other reconcile stays purely local (no check, no network, works offline). The check runs BEFORE any write.
const test = require('node:test');
const assert = require('node:assert/strict');

let h, rec, tickets, idb, fake;
test.before(async () => {
  h = await import('./withlive-helpers.mjs');
  rec = await import('../src/services/withlive-reconcile.mjs');
  tickets = await import('../src/services/tickets.mjs');
  idb = await import('../src/storage/indexeddb.mjs');
  fake = await import('./fake-idb.mjs');
});

async function setup(rows) {
  const snapshot = await h.snapshotFromPastes([h.liveText(rows)]);
  const db = await idb.openTicketlyDb(fake.createFakeIndexedDB());
  await idb.transact(db, ['events', 'members', 'ticketLots'], null, tx => {
    for (const name of ['events', 'members', 'ticketLots']) for (const row of snapshot[name]) tx.objectStore(name).put(row);
  });
  return { db, before: await tickets.loadTicketSnapshot(db) };
}
function decide(preview, { transfers }) {
  const decisions = rec.defaultDecisions(preview);
  for (const item of preview.items) decisions.include[item.id] = true;
  if (transfers) for (const suggestion of preview.suggestions) decisions.transfers[suggestion.id] = true;
  return decisions;
}
const A = { m: '八木愛月', part: 3, qty: 4 }; const B = { m: '秋山由奈', part: 5, qty: 1 };
const C = { m: '佐藤綺星', part: 6, qty: 3 }; const D = { m: '小栗有以', part: 7, qty: 1 };
const transfersOf = async db => (await tickets.loadTicketSnapshot(db)).transfers;

test('an adjustments-only reconcile never calls the cloud check (offline and signed-in tabs keep working)', async () => {
  const { db, before } = await setup([A]);
  const preview = rec.prepareReconcile(h.liveText([{ ...A, qty: 6 }]), before);
  let called = 0;
  const outcome = await rec.confirmReconcile(db, preview, decide(preview, { transfers: false }), { preflight: async () => { called += 1; throw new Error('offline'); } });
  assert.equal(called, 0);
  assert.equal(outcome.noChange, false);
});

test('a reconcile with transfers asks the check once, with every distinct source, before it writes', async () => {
  const { db, before } = await setup([A, B, C, D]);
  const preview = rec.prepareReconcile(h.liveText([{ ...A, qty: 2 }, { ...B, qty: 3 }, { ...C, qty: 2 }, { ...D, qty: 2 }]), before);
  assert.ok(preview.suggestions.length >= 2, 'two independent transfer pairs');
  const calls = [];
  await rec.confirmReconcile(db, preview, decide(preview, { transfers: true }), { preflight: async ids => { calls.push([...ids]); } });
  assert.equal(calls.length, 1, 'one batched check, not one per transfer');
  const written = await transfersOf(db);
  assert.equal(written.length, preview.suggestions.length);
  assert.deepEqual([...calls[0]].sort(), [...new Set(written.map(entry => entry.sourceLotId))].sort(), 'exactly the sources that are spent');
});

test('a refused check writes nothing at all (no half-applied reconcile) and the revision is untouched', async () => {
  const { db, before } = await setup([A, B, C, D]);
  const preview = rec.prepareReconcile(h.liveText([{ ...A, qty: 2 }, { ...B, qty: 3 }, { ...C, qty: 2 }, { ...D, qty: 2 }]), before);
  await assert.rejects(
    rec.confirmReconcile(db, preview, decide(preview, { transfers: true }), { preflight: async () => { throw Object.assign(new Error('轉券需要連線並完成同步後才能進行，請稍後再試'), { code: 'TRANSFER_OFFLINE' }); } }),
    error => error.code === 'TRANSFER_OFFLINE');
  const after = await tickets.loadTicketSnapshot(db);
  assert.equal(after.revision, before.revision);
  assert.equal(after.transfers.length, 0);
  assert.equal(after.withliveLedger?.adjustments?.length ?? 0, 0, 'no adjustment was written either');
});

test('signed out (no check supplied) behaves exactly as before', async () => {
  const { db, before } = await setup([A, B]);
  const preview = rec.prepareReconcile(h.liveText([{ ...A, qty: 2 }, { ...B, qty: 3 }]), before);
  const outcome = await rec.confirmReconcile(db, preview, decide(preview, { transfers: true }));
  assert.equal(outcome.noChange, false);
  assert.equal((await transfersOf(db)).length, 1);
});
