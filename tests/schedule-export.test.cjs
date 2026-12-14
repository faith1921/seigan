'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let schedule = {};
test.before(async () => { schedule = await import('../src/services/schedule-export.mjs').catch(() => ({})); });

test('Excel matches upcoming schedule, including unknown attendance and inferred dates', () => {
  assert.equal(typeof schedule.mapUnattendedScheduleRows, 'function');
  const snapshot = {
    events: [{ id: 'event-1', date: '2026-06-01', dateConfidence: 'confirmed', venue: '幕張メッセ' }],
    members: [{ id: 'member-1', name: '測試成員' }],
    deletedRecords: [{ originalId: 'deleted-lot' }],
    ticketLots: [
      { id: 'unattended', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'confirmed', part: 2, ownedQuantity: 5, attendedQuantity: 0, remainingQuantity: 5, participationStatus: 'unattended', source: { kind: 'withlive_physical', sourceRecordId: 'PRIVATE-SOURCE' } },
      { id: 'partial', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'confirmed', part: 3, ownedQuantity: 4, attendedQuantity: 1, remainingQuantity: 3, participationStatus: 'partial' },
      { id: 'attended', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'confirmed', part: 4, ownedQuantity: 2, attendedQuantity: 2, remainingQuantity: 0, participationStatus: 'attended' },
      { id: 'unknown-status', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'confirmed', part: 5, ownedQuantity: 2, attendedQuantity: null, remainingQuantity: 2, participationStatus: 'unknown' },
      { id: 'cancelled', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'confirmed', part: 9, ownedQuantity: 2, attendedQuantity: 0, remainingQuantity: 2, participationStatus: 'unattended', paymentStatus: 'cancelled' },
      { id: 'unconfirmed-date', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'inferred', part: 6, ownedQuantity: 2, remainingQuantity: 2, participationStatus: 'unattended' },
      { id: 'deleted-lot', eventId: 'event-1', memberId: 'member-1', eventDate: '2026-06-01', dateConfidence: 'confirmed', part: 7, ownedQuantity: 3, remainingQuantity: 3, participationStatus: 'unattended' },
      { id: 'past-lot', eventId: 'event-1', memberId: 'member-1', eventDate: '2025-12-31', dateConfidence: 'confirmed', part: 8, ownedQuantity: 1, remainingQuantity: 1, participationStatus: 'unattended' },
    ],
  };
  const rows = schedule.mapUnattendedScheduleRows(snapshot, { today: '2026-05-01' });
  assert.deepEqual(rows.map(row => row.won), [5, 3, 2, 2]);
  assert.deepEqual(rows.map(row => row.part), [2, 3, 5, 6]);
  assert.ok(rows.every(row => row.order === '' && !JSON.stringify(row).includes('PRIVATE-SOURCE')));
});
