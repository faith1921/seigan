'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// All synthetic: the 2024 date and time exercise the historical WithLIVE
// shape without storing a real member's private ticket/nickname.
const headerless = [
  'テスト有紀', 'サイン会', '2024-06-15', '振替部',
  '16:00~17:15（日本時間）', '1枚',
].join('\n');
const withHeader = '予約済みイベント一覧\n参加済\n' + headerless;
const secondSession = headerless.replace('16:00~17:15', '18:00~19:15');

test('headerless WithLIVE 振替部 imports without inventing a numeric part', async () => {
  const { detectImportSource, parseSource, prepareImport } = await import('../src/import/pipeline.mjs');
  assert.equal(detectImportSource(headerless).source, 'withlive_online');
  const parsed = parseSource(headerless);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.records.length, 1);
  const row = parsed.records[0];
  assert.deepEqual([row.memberName, row.eventName, row.eventDate, row.part, row.partLabel,
    row.sessionTime, row.totalQuantity, row.format],
  ['テスト有紀', 'サイン会', '2024-06-15', null, '振替部', '16:00–17:15', 1, 'online']);
  const imported = await prepareImport(headerless);
  assert.equal(imported.records.length, 1);
  assert.equal(imported.records[0].valid, true, JSON.stringify(imported.records[0].validationErrors));
  assert.equal(imported.records[0].ticketLot.part, null);
  assert.equal(imported.records[0].ticketLot.partLabel, '振替部');
  assert.equal(imported.records[0].ticketLot.sessionTime, '16:00–17:15');
  const alreadyStored = imported.records.map(record => record.ticketLot);
  assert.equal((await prepareImport(headerless, { existingRecords: alreadyStored })).duplicates.length, 1);
  const differentTime = await prepareImport(secondSession, { existingRecords: alreadyStored });
  assert.equal(differentTime.duplicates.length, 0, 'different time is a separate unnumbered slot');
});

test('headered attended 振替部 has correct attendance and safe reconciliation', async () => {
  const { parseSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const { prepareReconcile } = await import('../src/services/withlive-reconcile.mjs');
  const parsed = parseSource(withHeader);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.records[0].participationStatus, 'attended');
  const prepared = await prepareImport(withHeader);
  const row = prepared.records[0];
  assert.equal(row.valid, true);
  assert.equal(row.ticketLot.attendedQuantity, 1);
  const empty = { events: [], members: [], ticketLots: [], applications: [], sourceLinks: [], deletedRecords: [], transfers: [], revision: 0 };
  const preview = prepareReconcile(withHeader, empty);
  assert.equal(preview.ok, true, JSON.stringify(preview.warnings || preview.error));
  assert.equal(preview.recordCount, 1);
  assert.equal(preview.items.length, 1);
  assert.equal(preview.items[0].slot.part, null);
  assert.equal(preview.items[0].slot.partLabel, '振替部');
  assert.equal(preview.items[0].observed, 1);
});

test('unknown part remains invalid, and regular numeric 振替2部 stays valid', async () => {
  const { detectImportSource, parseSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const unknown = headerless.replace('振替部', '部別不明');
  assert.equal(detectImportSource(unknown).source, null, 'a headerless unknown part must not be guessed as WithLIVE');
  assert.match(parseSource(unknown, 'withlive_online').warnings.join(' '), /無法辨識部別/);
  assert.equal((await prepareImport(unknown, { source: 'withlive_online' })).records[0].valid, false);
  const numbered = headerless.replace('振替部', '振替2部 サイン会');
  const parsed = parseSource(numbered, 'withlive_online');
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.records[0].part, 2);
  assert.equal(parsed.records[0].partLabel, undefined);
});
