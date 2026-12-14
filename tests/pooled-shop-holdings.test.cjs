'use strict';
// Regression: Official Shop wins of the same date/member/part/format/perk pool across sales rounds.
// Different perks never merge; transfer and recycle operate on the pooled total. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');

const shop = (id, round, qty, extra = {}) => ({
  id, eventId: 'shop-event', eventDate: '2027-04-11', dateConfidence: 'confirmed',
  memberId: 'm', memberName: '成員甲', part: 5, format: 'online', activityType: 'talk',
  benefit: 'サインA', wonQuantity: qty, ownedQuantity: qty, attendedQuantity: null, remainingQuantity: null,
  participationStatus: 'unknown', paymentStatus: 'unknown', notes: round, userEdits: {}, deletedAt: null,
  source: { kind: 'official_shop_details', sourceRecordId: id }, ...extra,
});
const snapshotOf = lots => ({ ticketLots: lots, members: [{ id: 'm', name: '成員甲' }], events: [], sourceLinks: [], deletedRecords: [], transfers: [] });

test('same perk across sales rounds pools into one holding; different perks stay separate', async () => {
  const { automaticHoldingLinks } = await import('../src/domain/holdings.mjs');
  const pooled = automaticHoldingLinks([shop('r1', '第1販売', 2), shop('r2', '第2販売', 3)]);
  assert.equal(pooled.length, 1);
  // The "追加抽選企画:" prefix is not a different perk.
  assert.equal(automaticHoldingLinks([shop('r1', 'a', 2), shop('r2', 'b', 3, { benefit: '追加抽選企画:サインA' })]).length, 1);
  for (const extra of [{ benefit: 'サインB' }, { part: 4 }, { format: 'physical' }, { eventDate: '2027-04-12' }]) {
    assert.equal(automaticHoldingLinks([shop('r1', 'a', 2), shop('r2', 'b', 3, extra)]).length, 0, JSON.stringify(extra));
  }
});

test('pooled total is counted once in statistics and different perks add up separately', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  assert.equal(calculateStatistics(snapshotOf([shop('r1', 'a', 2), shop('r2', 'b', 3)])).summary.ownedQuantity, 5);
  const split = calculateStatistics(snapshotOf([shop('r1', 'a', 2), shop('r2', 'b', 3, { benefit: 'サインB' })]));
  assert.equal(split.summary.ownedQuantity, 5);
  assert.equal(split.rows.length, 2);
});

test('transfer from the pooled total, and recycling moves every source lot in one revision', async () => {
  const { createFakeIndexedDB } = await import('./fake-idb.mjs');
  const { openTicketlyDb, transact } = await import('../src/storage/indexeddb.mjs');
  const tickets = await import('../src/services/tickets.mjs');
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const db = await openTicketlyDb(createFakeIndexedDB());
  await transact(db, ['ticketLots', 'members'], null, tx => {
    tx.objectStore('members').put({ id: 'm', name: '成員甲' });
    tx.objectStore('members').put({ id: 'dest', name: '成員乙' });
    for (const lot of [shop('r1', 'a', 2), shop('r2', 'b', 3), shop('other', 'c', 4, { benefit: 'サインB' })]) tx.objectStore('ticketLots').put(lot);
  });
  let snap = await tickets.loadTicketSnapshot(db);
  const pool = () => calculateStatistics(snap).rows.find(row => (row.sourceLotIds || []).includes('r1'));
  assert.deepEqual([...pool().sourceLotIds].sort(), ['r1', 'r2']);
  assert.equal(pool().ownedQuantity, 5);

  // Transfer 3 of the pooled 5 (more than either single round holds on its own).
  const sent = await tickets.transferTicket(db, pool().id, 'dest', 2, 3, snap.revision);
  snap = await tickets.loadTicketSnapshot(db);
  assert.equal(calculateStatistics(snap).summary.ownedQuantity, 9);
  // Recycling is refused while the transfer is active; nothing is partially deleted.
  await assert.rejects(tickets.softDeleteTickets(db, ['r1', 'r2'], snap.revision), { code: 'TRANSFER_ACTIVE' });
  snap = await tickets.loadTicketSnapshot(db);
  assert.equal(snap.ticketLots.filter(lot => lot.deletedAt).length, 0);

  await tickets.reverseTransfer(db, sent.transferId, snap.revision);
  snap = await tickets.loadTicketSnapshot(db);
  await tickets.softDeleteTickets(db, ['r1', 'r2'], snap.revision);
  snap = await tickets.loadTicketSnapshot(db);
  assert.deepEqual(snap.ticketLots.filter(lot => lot.deletedAt).map(lot => lot.id).sort(), ['r1', 'r2']);
  assert.equal(snap.deletedRecords.filter(row => row.status === 'active').length, 2);
  assert.equal(snap.ticketLots.find(lot => lot.id === 'other').deletedAt, null, 'a different perk is untouched');
  assert.equal(calculateStatistics(snap).summary.ownedQuantity, 4);
});
