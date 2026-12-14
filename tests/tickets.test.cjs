'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let tickets = {};
let schedule = {};
test.before(async () => {
  tickets = await import('../src/services/tickets.mjs').catch(() => ({}));
  schedule = await import('../src/ui/schedule.mjs').catch(() => ({}));
});

const baseLot = {
  id: 'ticket-1', eventId: 'event-1', eventDate: '2026-06-11', eventDateText: '2026-06-11',
  dateConfidence: 'confirmed', memberId: 'member-1', part: 2, benefit: 'お話し会', format: 'online',
  activityType: 'talk', ownedQuantity: 5, attendedQuantity: 1, remainingQuantity: 4,
  participationStatus: 'partial', notes: '', userEdits: {}, source: { kind: 'withlive_online' }, deletedAt: null,
};

const viewRow = {
  ...baseLot,
  event: { id: 'event-1', name: 'AKB48 お話し会', date: '2026-06-11', venue: 'オンライン', activityType: 'talk' },
  member: { id: 'member-1', name: '佐藤綺星', group: 'AKB48' },
};

test('onward transfer A -> B -> C -> A spends only current derived balances and retains total holdings', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const snapshot = {
    members: [
      { id: 'member-1', name: '佐藤綺星' },
      { id: 'member-2', name: '秋山由奈' },
      { id: 'member-3', name: '小栗有以' },
    ],
    events: [{ id: 'event-1', name: 'お話し会', date: '2026-06-11', format: 'online', activityType: 'talk' }],
    ticketLots: [{ ...baseLot }],
    applications: [], sourceLinks: [], deletedRecords: [], transfers: [],
  };
  const balances = () => {
    const result = calculateStatistics(snapshot);
    const byMember = new Map(snapshot.members.map(m => [m.id, 0]));
    for (const row of result.rows) byMember.set(row.memberId,
      (byMember.get(row.memberId) || 0) + (row.ownedQuantity || 0));
    return { byMember, total: result.summary.ownedQuantity, rows: result.rows };
  };
  const transfer = (from, dest, count) => {
    const entry = tickets.buildTransferEntry(snapshot, {
      sourceId: from,
      destinationMemberId: dest,
      destinationPart: 2,
      quantity: count,
    }).entry;
    snapshot.transfers.push(entry);
    return entry;
  };
  const first = transfer('ticket-1', 'member-2', 3);
  assert.equal(first.sourceLotId, 'ticket-1');
  let state = balances();
  assert.equal(state.total, 5);
  assert.deepEqual([...state.byMember.values()], [2, 3, 0]);
  const incoming = state.rows.find(row => row.transferId === first.id);
  assert.equal(incoming?.remainingQuantity, 3);
  const second = transfer(incoming.id, 'member-3', 2);
  assert.equal(second.sourceLotId, 'transfer:' + first.id, 'second hop refers to the received lot');
  state = balances();
  assert.equal(state.total, 5);
  assert.deepEqual([...state.byMember.values()], [2, 1, 2]);
  const afterSecond = state.rows.find(row => row.transferId === first.id);
  assert.equal(afterSecond.remainingQuantity, 1);
  assert.throws(() => transfer(afterSecond.id, 'member-3', 2), /最多只能轉出 1 張/);
  const third = state.rows.find(row => row.transferId === second.id);
  const returnEntry = transfer(third.id, 'member-1', 1);
  assert.equal(returnEntry.sourceLotId, 'transfer:' + second.id);
  state = balances();
  assert.equal(state.total, 5);
  assert.deepEqual([...state.byMember.values()], [3, 1, 1]);
  assert.equal(snapshot.transfers.length, 3);
  assert.equal(state.rows.reduce((sum, row) => sum + (row.ownedQuantity || 0), 0), 5);
  assert.equal(state.rows.find(row => row.transferId === second.id).remainingQuantity, 1);
  assert.equal(state.rows.find(row => row.transferId === returnEntry.id).ownedQuantity, 1);
});

test('schedule selector includes dated activities with unknown quantities and excludes cancelled or used tickets', () => {
  assert.equal(typeof tickets.selectScheduleLots, 'function', 'schedule selector must be available');
  const rows = [
    baseLot,
    { ...baseLot, id: 'invalid-date', eventDate: '2026-02-30' },
    { ...baseLot, id: 'inferred', dateConfidence: 'inferred' },
    { ...baseLot, id: 'unknown-date', eventDate: null, dateConfidence: 'unknown' },
    { ...baseLot, id: 'unknown-owned', ownedQuantity: null, remainingQuantity: null },
    { ...baseLot, id: 'empty', remainingQuantity: 0 },
    { ...baseLot, id: 'attended', remainingQuantity: 0, participationStatus: 'attended' },
    { ...baseLot, id: 'cancelled', paymentStatus: 'cancelled' },
    { ...baseLot, id: 'deleted', deletedAt: '2026-06-12T00:00:00.000Z' },
  ];
  assert.deepEqual(tickets.selectScheduleLots(rows, { today: '2026-01-01' }).map(row => row.id), ['ticket-1', 'inferred', 'unknown-owned']);
});

test('history retains uncertain dates but excludes soft-deleted lots', () => {
  assert.equal(typeof tickets.selectHistoryLots, 'function', 'history selector must be available');
  const rows = [
    baseLot,
    { ...baseLot, id: 'inferred', dateConfidence: 'inferred' },
    { ...baseLot, id: 'unknown-date', eventDate: null, dateConfidence: 'unknown' },
    { ...baseLot, id: 'deleted', deletedAt: '2026-06-12T00:00:00.000Z' },
  ];
  assert.deepEqual(tickets.selectHistoryLots(rows).map(row => row.id), ['ticket-1', 'inferred', 'unknown-date']);
});

test('manual attendance edits derive partial status, remaining quantity, and audit values', () => {
  assert.equal(typeof tickets.applyTicketPatch, 'function', 'ticket edit logic must be available');
  const updated = tickets.applyTicketPatch(baseLot, {
    attendedQuantity: 3,
    notes: '由使用者補上的備註',
  }, '2026-10-13T12:00:00.000Z');
  assert.equal(updated.attendedQuantity, 3);
  assert.equal(updated.remainingQuantity, 2);
  assert.equal(updated.participationStatus, 'partial');
  assert.equal(updated.notes, '由使用者補上的備註');
  assert.equal(updated.userEdits.attendedQuantity.previous, 1);
  assert.equal(updated.userEdits.attendedQuantity.value, 3);
  assert.equal(updated.userEdits.notes.value, '由使用者補上的備註');
});

test('status controls set quantities consistently and invalid values are rejected', () => {
  assert.equal(typeof tickets.applyTicketPatch, 'function', 'ticket edit logic must be available');
  const attended = tickets.applyTicketPatch(baseLot, { participationStatus: 'attended' }, '2026-10-13T12:00:00.000Z');
  assert.equal(attended.attendedQuantity, 5);
  assert.equal(attended.remainingQuantity, 0);
  const unattended = tickets.applyTicketPatch(baseLot, { participationStatus: 'unattended' }, '2026-10-13T12:00:00.000Z');
  assert.equal(unattended.attendedQuantity, 0);
  assert.equal(unattended.remainingQuantity, 5);
  assert.throws(() => tickets.applyTicketPatch(baseLot, { attendedQuantity: 6 }, '2026-10-13T12:00:00.000Z'), /持券/);
  assert.throws(() => tickets.applyTicketPatch(baseLot, { source: { kind: 'forged' } }, '2026-10-13T12:00:00.000Z'), /不可修改/);
});

test('history search matches member, date, and activity details', () => {
  assert.equal(typeof tickets.filterHistoryRows, 'function', 'history filters must be available');
  const rows = [
    viewRow,
    { ...viewRow, id: 'physical-1', format: 'physical', activityType: 'photo', eventDate: '2025-04-11', event: { ...viewRow.event, name: '幕張メッセ 2ショット写真会', venue: '幕張メッセ', activityType: 'photo' } },
  ];
  assert.deepEqual(tickets.filterHistoryRows(rows, { query: '佐藤綺星' }).map(row => row.id), ['ticket-1', 'physical-1']);
  assert.deepEqual(tickets.filterHistoryRows(rows, { query: '2025-04-11' }).map(row => row.id), ['physical-1']);
  assert.deepEqual(tickets.filterHistoryRows(rows, { query: '2ショット' }).map(row => row.id), ['physical-1']);
  assert.deepEqual(tickets.filterHistoryRows(rows, { query: '線上' }).map(row => row.id), ['ticket-1']);
  assert.deepEqual(tickets.filterHistoryRows(rows, { format: 'online', status: 'partial' }).map(row => row.id), ['ticket-1']);
});

test('application history shows unrepresented applications without duplicating ticket lots', () => {
  assert.equal(typeof tickets.joinApplicationHistoryRows, 'function', 'application history joiner must be available');
  const application = {
    id: 'application-zero-win', eventId: 'event-1', memberId: 'member-1', part: 1,
    appliedQuantity: 2, wonQuantity: 0, lostQuantity: 2, paymentStatus: 'unknown',
    source: { kind: 'official_shop_details', sourceRecordId: 'shop-source-1' },
  };
  const snapshot = {
    applications: [application],
    events: [{ id: 'event-1', name: 'AKB48 Official Shop 申込記録', date: null, format: 'physical' }],
    members: [{ id: 'member-1', name: '佐藤 綺星' }],
    ticketLots: [],
  };
  const rows = tickets.joinApplicationHistoryRows(snapshot);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].recordType, 'application');
  assert.equal(rows[0].event.name, 'AKB48 Official Shop 申込記録');
  assert.equal(rows[0].member.name, '佐藤 綺星');
  assert.deepEqual(tickets.joinApplicationHistoryRows({
    ...snapshot,
    ticketLots: [{ ...baseLot, source: { kind: 'official_shop_details', sourceRecordId: 'shop-source-1' } }],
  }), [], 'an application already represented by a ticket lot must not appear twice');
});

test('recycled ticket lots do not hide their application or count as active representations', () => {
  assert.equal(typeof tickets.representedApplicationSourceIds, 'function', 'shared active-ticket source selector must be available');
  const source = { kind: 'official_shop_details', sourceRecordId: 'shop-recycled-source' };
  const application = {
    id: 'application-recycled', eventId: 'event-1', memberId: 'member-1', part: 1,
    appliedQuantity: 2, wonQuantity: 1, lostQuantity: 1, source,
  };
  const snapshot = {
    applications: [application],
    events: [{ id: 'event-1', name: 'AKB48 Official Shop 申込記錄', date: null, format: 'physical' }],
    members: [{ id: 'member-1', name: '佐藤 綺星' }],
    ticketLots: [{ ...baseLot, id: 'recycled-shop-ticket', source, deletedAt: '2026-10-14T00:00:00.000Z' }],
  };
  assert.deepEqual([...tickets.representedApplicationSourceIds(snapshot)], []);
  const rows = tickets.joinApplicationHistoryRows(snapshot);
  assert.equal(rows.length, 1, 'the application must remain visible after its ticket lot is recycled');
  assert.equal(rows[0].id, 'history:application-recycled');
  assert.deepEqual([...tickets.representedApplicationSourceIds({
    ...snapshot,
    ticketLots: [{ ...snapshot.ticketLots[0], deletedAt: null }],
  })], ['shop-recycled-source']);
});

test('delete confirmation names the ticket and explains the recoverable action', () => {
  assert.equal(typeof schedule.getDeleteConfirmationText, 'function', 'delete confirmation copy must be available');
  const message = schedule.getDeleteConfirmationText(viewRow);
  assert.match(message, /佐藤綺星/);
  assert.match(message, /2026-06-11/);
  assert.match(message, /第 2 部/);
  assert.match(message, /回收桶/);
});

test('Excel schedule includes upcoming Shop wins with unknown attendance and keeps cross-source dedup', async () => {
  const { mapUnattendedScheduleRows } = await import('../src/services/schedule-export.mjs');
  const snapshot = {
    events: [{ id: 'e', name: '活動', date: '2030-04-11', dateConfidence: 'confirmed', format: 'physical' }],
    members: [{ id: 'a', name: '佐藤綺星' }], applications: [], sourceLinks: [], deletedRecords: [],
    ticketLots: [
      { id: 'shop', eventId: 'e', eventDate: '2030-04-11', memberId: 'a', part: 1,
        format: 'physical', benefit: '通常', wonQuantity: 5, ownedQuantity: null,
        participationStatus: 'unknown', source: { kind: 'official_shop_details' } },
      { id: 'live', eventId: 'e', eventDate: '2030-04-11', memberId: 'a', part: 1,
        format: 'physical', benefit: '通常', ownedQuantity: 5,
        participationStatus: 'unknown', source: { kind: 'withlive_physical' } },
      { id: 'partial', eventId: 'e', eventDate: '2030-04-11', memberId: 'a', part: 2,
        format: 'physical', ownedQuantity: 4, attendedQuantity: 2, remainingQuantity: 2,
        participationStatus: 'partial', source: { kind: 'manual' } },
    ],
  };
  const rows = mapUnattendedScheduleRows(snapshot, { today: '2026-10-14' });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.won).sort(), [2, 5]);
  assert.equal(rows.every(row => row.order === '' && row.id === ''), true);
});
