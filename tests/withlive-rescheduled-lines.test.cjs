'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const paste = [
  '予約済みイベント一覧',
  '参加済', 'テスト花子',
  'サインA× 0', '抽選済（お話し会） × 5', '未抽選（お話し会） × 0', '推し増し × 0',
  '2026-08-16', '5部', '15:30~16:30（日本時間）', '5枚',
  '※終了時間の10分前までしか入室できません。ご注意ください。',
  'ニックネーム: TEST-ONLY',
  '参加済', 'テスト美咲',
  'サイン会× 1', '抽選済（お話し会） × 4', '未抽選（お話し会） × 0', '推し増し × 0',
  '2025-05-17', '振替2部 サイン会', '11:30~12:15（日本時間）', '5枚',
  '※終了時間の10分前までしか入室できません。ご注意ください。',
  'ニックネーム: TEST-ONLY',
  '参加済', 'テスト美咲',
  'サイン会× 1', '抽選済（お話し会） × 5', '未抽選（お話し会） × 0', '推し増し × 0',
  '2025-05-17', '振替2部 サイン会', '11:30~12:15（日本時間）', '6枚',
  '※終了時間の10分前までしか入室できません。ご注意ください。',
  'ニックネーム: TEST-ONLY',
].join('\n');

test('WithLIVE split-line 振替 entries import and keep separate five-/six-ticket lots', async () => {
  const { detectImportSource, parseSource, prepareImport } = await import('../src/import/pipeline.mjs');
  assert.equal(detectImportSource(paste).source, 'withlive_online');
  const parsed = parseSource(paste);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.records.length, 3);
  assert.deepEqual(parsed.records.map(row => [
    row.memberName, row.eventDate, row.part, row.eventName, row.totalQuantity, row.participationStatus,
  ]), [
    ['テスト花子', '2026-08-16', 5, 'オンラインお話し会', 5, 'attended'],
    ['テスト美咲', '2025-05-17', 2, 'サイン会', 5, 'attended'],
    ['テスト美咲', '2025-05-17', 2, 'サイン会', 6, 'attended'],
  ]);
  assert.deepEqual(parsed.records[1].ticketComposition, [
    { type: 'サイン会', quantity: 1 },
    { type: '抽選済（お話し会）', quantity: 4 },
    { type: '未抽選（お話し会）', quantity: 0 },
    { type: '推し増し', quantity: 0 },
  ]);
  const first = await prepareImport(paste);
  assert.equal(first.records.every(row => row.valid), true, JSON.stringify(first.warnings));
  assert.equal(first.records.reduce((sum, row) => sum + row.ticketLot.ownedQuantity, 0), 16);
  assert.notEqual(first.records[1].sourceRecordId, first.records[2].sourceRecordId,
    'different ticket counts must remain independent records');
  assert.equal(first.records[1].ticketLot.attendedQuantity, 5);
  assert.equal(first.records[2].ticketLot.attendedQuantity, 6);
  const existing = first.records.map(row => row.ticketLot);
  assert.equal((await prepareImport(paste, { existingRecords: existing })).duplicates.length, 3);
  const withoutRescheduledPrefix = paste.replaceAll('振替2部 サイン会', '2部 サイン会');
  assert.equal((await prepareImport(withoutRescheduledPrefix, { existingRecords: existing })).duplicates.length, 3,
    'the label 振替 does not create a duplicate ticket identity');
});

test('split-line 振替 variants parse without inventing an event title', async () => {
  const { parseSource } = await import('../src/import/pipeline.mjs');
  for (const partLabel of ['振替2部', '振替 2部', '振替第2部', '振替2部 サイン会']) {
    const text = ['予約済みイベント一覧', '参加済', 'テスト花子', '2025-05-17',
      partLabel, '11:30~12:15（日本時間）', '1枚'].join('\n');
    const result = parseSource(text);
    assert.deepEqual(result.warnings, [], partLabel);
    assert.equal(result.records[0].part, 2, partLabel);
    assert.equal(result.records[0].eventName,
      partLabel.endsWith('サイン会') ? 'サイン会' : 'オンラインお話し会', partLabel);
  }
});
