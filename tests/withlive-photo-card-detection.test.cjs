'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// Synthetic card: a numbered 振替 part for a one-shot photo event, pasted without the list heading.
const card = ['参加済', 'テスト成員', '1S写真会', '2025-05-17', '振替1部 1ショット写真会',
  '10:30~11:15（日本時間）', '8枚', '※終了時間の10分前までしか入室できません。ご注意ください。', 'ニックネーム:'].join('\n');

test('headerless WithLIVE photo card with a nickname field is detected and imported', async () => {
  const { detectImportSource, parseSource } = await import('../src/import/pipeline.mjs');
  assert.equal(detectImportSource(card).source, 'withlive_online');
  const result = parseSource(card, null);
  assert.equal(result.source, 'withlive_online');
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].part, 1);
  assert.equal(result.records[0].ownedQuantity, 8);
  assert.deepEqual(result.records[0].validationErrors, []);
});

test('unrelated text with a nickname field is still not detected', async () => {
  const { detectImportSource } = await import('../src/import/pipeline.mjs');
  assert.equal(detectImportSource('ニックネーム: テスト\n2025-05-17').source, null);
});

test('headerless online サインA/B cards with a nickname field are detected and imported', async () => {
  const { detectImportSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const card = (label, status = '') => [status, 'テスト結衣', label, '2025-02-02', '5部', '16:00~16:45（日本時間）', '3枚',
    '※終了時間の10分前までしか入室できません。ご注意ください。', 'ニックネーム: ゆい'].filter(Boolean).join('\n');
  for (const label of ['サインA', 'サインB']) {
    assert.equal(detectImportSource(card(label)).source, 'withlive_online', label);
    assert.equal(detectImportSource(card(label, '参加済')).source, 'withlive_online', label + ' attended');
  }
  const imported = await prepareImport(card('サインA', '参加済'));
  assert.equal(imported.records.length, 1);
  assert.equal(imported.records[0].valid, true, JSON.stringify(imported.records[0].validationErrors));
  assert.deepEqual([imported.records[0].memberName, imported.records[0].part, imported.records[0].ticketLot.ownedQuantity,
    imported.records[0].ticketLot.attendedQuantity], ['テスト結衣', 5, 3, 3]);
  assert.equal(detectImportSource(['テスト結衣', 'サインAの説明', '2025-02-02', '3枚', 'ニックネーム: x'].join('\n')).source, null,
    'a longer line that merely contains サインA is not a sign label');
});

test('headerless sign-label detection matches the parser: fullwidth, bare サイン, CRLF, several cards, physical stays physical', async () => {
  const { detectImportSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const card = (label, name = 'テスト結衣', nl = '\n') => ['参加済', name, label, '2025-02-02', '5部', '16:00~16:45（日本時間）', '3枚',
    'ニックネーム: ゆい'].join(nl);
  for (const [label, nl] of [['サインＡ', '\n'], ['サイン', '\n'], ['サインA', '\r\n']]) {
    const text = card(label, 'テスト結衣', nl);
    assert.equal(detectImportSource(text).source, 'withlive_online', label);
    const record = (await prepareImport(text)).records[0];
    assert.deepEqual([record.valid, record.memberName, record.part, record.totalQuantity], [true, 'テスト結衣', 5, 3], label);
  }
  const several = await prepareImport(card('サインA') + '\n' + card('サインB', 'テスト別人'));
  assert.deepEqual(several.records.map(record => [record.valid, record.memberName]), [[true, 'テスト結衣'], [true, 'テスト別人']]);
  assert.equal(detectImportSource(card('サインa')).source, null, 'lowercase is not a sign label for the parser either');
  const physical = ['テスト成員', '2ショット写真会', 'サインA', '2025-05-17', '1部', '10:30~11:15', '2枚', 'ニックネーム: x'].join('\n');
  assert.equal(detectImportSource(physical).source, 'withlive_physical');
});
