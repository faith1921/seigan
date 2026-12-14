'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let backup = {};
test.before(async () => {
  backup = await import('../src/services/backup.mjs').catch(() => ({}));
});

const stores = {
  applications: [{ id: 'application-1', eventId: 'event-1', memberId: 'member-1', appliedQuantity: 2, wonQuantity: 1, amount: 1200 }],
  deletedRecords: [{ id: 'tombstone-1', originalId: 'ticket-removed', deletedAt: '2026-01-10T00:00:00.000Z' }],
  events: [{ id: 'event-1', date: '2026-01-10', name: '握手會' }],
  importBatches: [{ id: 'batch-1', source: 'withlive_online' }],
  members: [{ id: 'member-1', name: '佐藤綺星', group: 'AKB48' }],
  participation: [{ id: 'attendance-1', ticketLotId: 'ticket-1', attendedQuantity: 1 }],
  settings: [
    { key: 'databaseRevision', value: 99 },
    { key: 'v1Migration', value: { sourceDigest: 'private-control-digest' } },
    { key: 'displayMode', value: 'compact' },
  ],
  sourceLinks: [{ id: 'source-link-1', sourceRecordId: 'safe-id', ticketLotId: 'ticket-1' }],
  ticketLots: [{
    id: 'ticket-1', eventId: 'event-1', memberId: 'member-1',
    ownedQuantity: 2, attendedQuantity: 1, remainingQuantity: 1, participationStatus: 'partial', notes: '私人備註',
  }],
};

const v1Row = {
  id: '900000-000001|2026-01-10|東京|佐藤綺星|1|色紙サイン|第1次',
  event: 'AKB48 Official Shop盤', round: '第1販売 第1次', order: '900000-000001',
  date: '2026-01-10', venue: '東京', member: '佐藤綺星', part: 1,
  perk: '色紙サイン', kind: '現地', applied: 1, won: 1, lost: 0, price: 1200, amount: 1200,
};

test('JSON backup preserves all user stores and strips control and private identifiers', async () => {
  assert.equal(typeof backup.buildJsonBackup, 'function', 'JSON backup builder must be available');
  const value = backup.buildJsonBackup({
    ...stores,
    ticketLots: [{ ...stores.ticketLots[0], serialCode: 'SAMPLE_SERIAL_001', nickname: 'SAMPLE_NICKNAME' }],
    applications: [{ ...stores.applications[0], applicationNumber: 'PRIVATE-APPLICATION' }],
  }, '2026-10-13T00:00:00.000Z');
  assert.equal(value.format, 'ticketly-v2-json');
  assert.equal(value.version, 1);
  assert.deepEqual(value.data.settings, [{ key: 'displayMode', value: 'compact' }]);
  for (const name of Object.keys(stores)) assert.ok(Array.isArray(value.data[name]), `backup includes ${name}`);
  assert.equal(value.data.deletedRecords.length, 1);
  assert.equal(value.data.participation.length, 1);
  assert.doesNotMatch(JSON.stringify(value), /SAMPLE_SERIAL|SAMPLE_NICKNAME|PRIVATE-APPLICATION|private-control-digest|databaseRevision/);
});

test('JSON backup imports validate every store and report row counts', async () => {
  assert.equal(typeof backup.buildJsonBackup, 'function', 'JSON backup builder must be available');
  assert.equal(typeof backup.prepareBackupImport, 'function', 'backup importer must be available');
  const document = backup.buildJsonBackup(stores, '2026-10-13T00:00:00.000Z');
  const prepared = await backup.prepareBackupImport(JSON.stringify(document));
  assert.equal(prepared.kind, 'ticketly-v2-json');
  assert.equal(prepared.data.ticketLots.length, 1);
  assert.equal(prepared.data.applications.length, 1);
  assert.equal(prepared.data.deletedRecords.length, 1);
  assert.equal(prepared.summary.recordCount, 9);
});

test('full JSON export round-trips at the supported maximum note size', async () => {
  const ticketLots = Array.from({ length: 5_000 }, (_, index) => ({
    ...stores.ticketLots[0], id: `large-ticket-${index}`, notes: '測'.repeat(2_000),
  }));
  const document = backup.buildJsonBackup({ ...stores, ticketLots, participation: [], sourceLinks: [] });
  const serialized = backup.serializeJsonBackup(document);
  assert.ok(new TextEncoder().encode(serialized).byteLength <= backup.BACKUP_MAX_BYTES);
  const prepared = await backup.prepareBackupImport(serialized);
  assert.equal(prepared.data.ticketLots.length, 5_000);
});

test('future, incomplete, duplicate-key, and oversized backups fail before restore', async () => {
  assert.equal(typeof backup.prepareBackupImport, 'function', 'backup importer must be available');
  const valid = backup.buildJsonBackup(stores, '2026-10-13T00:00:00.000Z');
  await assert.rejects(() => backup.prepareBackupImport({ ...valid, version: 99 }), /版本/);
  await assert.rejects(() => backup.prepareBackupImport({ ...valid, data: { ticketLots: [] } }), /資料表/);
  const duplicate = structuredClone(valid);
  duplicate.data.events.push({ id: 'event-1', date: '2026-01-11', name: '重複' });
  await assert.rejects(() => backup.prepareBackupImport(duplicate), /重複/);
  await assert.rejects(() => backup.prepareBackupImport(JSON.stringify(valid), { maxBytes: 8 }), /容量/);
});

test('backups reject broken references and inconsistent ticket quantities', async () => {
  const valid = backup.buildJsonBackup(stores, '2026-10-13T00:00:00.000Z');
  const missingEvent = structuredClone(valid);
  missingEvent.data.ticketLots[0].eventId = 'missing-event';
  await assert.rejects(() => backup.prepareBackupImport(missingEvent), /券紀錄.*不存在的活動/);

  const overAttended = structuredClone(valid);
  overAttended.data.ticketLots[0].attendedQuantity = 3;
  await assert.rejects(() => backup.prepareBackupImport(overAttended), /已參加張數不可超過持券張數/);

  const inconsistentRemainder = structuredClone(valid);
  inconsistentRemainder.data.ticketLots[0].remainingQuantity = 2;
  await assert.rejects(() => backup.prepareBackupImport(inconsistentRemainder), /剩餘張數必須等於持券減已參加張數/);

  const missingAttendance = structuredClone(valid);
  missingAttendance.data.ticketLots[0].attendedQuantity = null;
  missingAttendance.data.ticketLots[0].remainingQuantity = null;
  await assert.rejects(() => backup.prepareBackupImport(missingAttendance), /部分參加狀態與張數不符/);
});

test('backup import rejects wrong-typed source on tickets and applications (no pollution of IndexedDB)', async () => {
  const document = backup.buildJsonBackup(stores, '2026-10-13T00:00:00.000Z');
  const variants = [
    ['ticketLots', { kind: 5 }], ['ticketLots', { kind: { a: 1 } }], ['ticketLots', { kind: ['x'] }], ['ticketLots', { kind: true }],
    ['ticketLots', { kind: 'x'.repeat(101) }], ['ticketLots', { kind: 'ok', sourceRecordId: 7 }], ['ticketLots', 'string'], ['ticketLots', 5], ['ticketLots', ['a']],
    ['applications', { kind: 5 }], ['applications', { kind: 'ok', sourceRecordId: {} }], ['applications', 'string'],
  ];
  for (const [store, source] of variants) {
    const bad = structuredClone(document);
    bad.data[store][0].source = source;
    await assert.rejects(() => backup.prepareBackupImport(JSON.stringify(bad)), TypeError, `${store}.source=${JSON.stringify(source)}`);
  }
  const good = structuredClone(document);
  good.data.ticketLots[0].source = { kind: 'official_shop_details', sourceRecordId: 'shop-abc' };
  good.data.applications[0].source = { kind: 'withlive_online' };
  await assert.doesNotReject(() => backup.prepareBackupImport(JSON.stringify(good)));
});
