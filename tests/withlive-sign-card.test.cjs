'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Sign-event cards are read from their body (member / 活動種類 / date / N部 / time range / N枚); the serial-code header,
// 参加済 and nickname lines in front are optional. Synthetic text only.
const read = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const row = r => ({
  valid: r.valid, member: r.memberName, event: r.eventName, date: r.eventDate, part: r.part, quantity: r.totalQuantity, activity: r.activityType,
  status: r.participationStatus, attended: r.ticketLot?.attendedQuantity ?? null, composition: r.ticketComposition.length, errors: r.validationErrors,
});

test('(a) the body alone, no header: detected, read field by field, attendance unknown', async () => {
  const { detectImportSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const { specialDrawing } = await import('../src/domain/withlive-ledger.mjs');
  const text = read('withlive-subject-sign.txt');
  assert.deepEqual(detectImportSource(text), { source: 'withlive_online', confidence: 'high' });
  const prepared = await prepareImport(text);
  assert.equal(prepared.source, 'withlive_online');
  assert.deepEqual(prepared.warnings, []);
  assert.deepEqual(prepared.records.map(row), [
    { valid: true, member: '西川怜', event: 'サイン会', date: '2020-11-28', part: 4, quantity: 2, activity: 'sign', status: 'unknown', attended: null, composition: 0, errors: [] },
    { valid: true, member: '西川怜', event: 'サイン会', date: '2020-11-28', part: 3, quantity: 3, activity: 'sign', status: 'unknown', attended: null, composition: 0, errors: [] },
  ]);
  for (const record of prepared.records) {
    assert.deepEqual(specialDrawing(record.ticketComposition), { wins: 0, pending: 0, state: 'drawn', byType: {} });
    assert.match(record.member.id, /^member:unknown:/, 'a member the roster does not know keeps the name and an unknown id');
    assert.equal(record.member.name, '西川怜');
  }
});

test('(b) a header with 参加済 stuck on it adds the status, the body is read the same', async () => {
  const { detectImportSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const text = read('withlive-serial-sign.txt');
  assert.equal(detectImportSource(text).source, 'withlive_online');
  const prepared = await prepareImport(text);
  assert.deepEqual(prepared.records.map(row), [
    { valid: true, member: '西川怜', event: 'サイン会', date: '2020-11-28', part: 4, quantity: 2, activity: 'sign', status: 'attended', attended: 2, composition: 0, errors: [] },
    { valid: true, member: '西川怜', event: 'サイン会', date: '2020-11-28', part: 3, quantity: 3, activity: 'sign', status: 'attended', attended: 3, composition: 0, errors: [] },
  ]);
  assert.ok(!JSON.stringify(prepared).includes('シリアルコード'), 'the header text is not kept');
  // 件 is a serial count, never the quantity
  assert.deepEqual(prepared.records.map(record => record.totalQuantity), [2, 3]);
});

test('(c) header and 参加済 on separate lines, お話し会 body: read exactly as before this work (regression)', async () => {
  const { detectImportSource, prepareImport } = await import('../src/import/pipeline.mjs');
  const text = read('withlive-serial-split-status.txt');
  assert.equal(detectImportSource(text).source, 'withlive_online');
  const { records } = await prepareImport(text);
  assert.deepEqual(records.map(row), [
    { valid: true, member: '西川怜', event: 'オンライン個別お話し会', date: '2020-12-05', part: 2, quantity: 4, activity: 'talk', status: 'attended', attended: 4, composition: 0, errors: [] },
  ]);
});

test('near-misses are not taken for a sign card: each of the six body parts is needed', async () => {
  const { detectImportSource } = await import('../src/import/pipeline.mjs');
  const body = ['西川怜', 'ｻｲﾝ会', '2020-11-28', '4部', '13:30~14:20（日本時間）', '2枚'];
  assert.equal(detectImportSource(body.join('\n')).source, 'withlive_online', 'the complete body is detected');
  const without = index => body.filter((_, i) => i !== index).join('\n');
  assert.equal(detectImportSource(without(0)).source, null, 'no member line');
  assert.equal(detectImportSource(without(1)).source, null, 'no activity-type line');
  assert.equal(detectImportSource(without(2)).source, null, 'no date');
  assert.equal(detectImportSource(without(3)).source, null, 'no part');
  assert.equal(detectImportSource(without(4)).source, null, 'no time range');
  assert.equal(detectImportSource(without(5)).source, null, 'no quantity');
  assert.equal(detectImportSource(['西川怜', '2020-11-28', '4部', '13:30~14:20（日本時間）', '2枚', 'サイン会の感想です'].join('\n')).source, null, 'ordinary prose');
  assert.equal(detectImportSource(['シリアルコード 2件参加済', '西川怜', '2020-11-28', '4部', '2枚'].join('\n')).source, null, 'a serial header alone is not enough');
  assert.equal(detectImportSource(body.slice().reverse().join('\n')).source, null, 'the order matters');
});

test('a mixed paste (modern blocks, a サインA-only lot, sign cards with and without a header) reads the old rows exactly as before', async () => {
  const { prepareImport, detectImportSource } = await import('../src/import/pipeline.mjs');
  const { specialDrawing } = await import('../src/domain/withlive-ledger.mjs');
  const modern = read('withlive-online-ja.txt');
  const alone = await prepareImport(modern);
  assert.equal(alone.records.length, 49);
  const lines = modern.split('\n');
  const mixedText = [lines[0], read('withlive-serial-sign.txt').trim(), read('withlive-subject-sign.txt').trim(), ...lines.slice(1)].join('\n');
  assert.equal(detectImportSource(mixedText).source, 'withlive_online');
  const mixed = await prepareImport(mixedText);
  const signCards = mixed.records.filter(record => record.eventDate === '2020-11-28');
  assert.equal(signCards.length, 4);
  assert.deepEqual(signCards.map(record => record.participationStatus), ['attended', 'attended', 'unknown', 'unknown']);
  const rest = mixed.records.filter(record => record.eventDate !== '2020-11-28');
  assert.deepEqual(rest.map(row), alone.records.map(row), 'the 49 modern rows read identically, row by row');
  assert.deepEqual(rest.map(record => record.sourceRecordId), alone.records.map(record => record.sourceRecordId));
  const wins = records => records.map(record => specialDrawing(record.ticketComposition).wins);
  assert.deepEqual(wins(rest), wins(alone.records), 'wins come only from ×N compositions');
  assert.ok(wins(alone.records).some(value => value > 0));
  const signAOnly = alone.records.filter(record => record.ticketComposition.length === 1 && record.ticketComposition[0].quantity === null);
  assert.ok(signAOnly.length >= 1);
  assert.ok(signAOnly.every(record => specialDrawing(record.ticketComposition).wins === 0 && specialDrawing(record.ticketComposition).state === 'drawn'));
});

test('half-width katakana is normalised and nothing else is changed', async () => {
  const { normalizeHalfwidthKana } = await import('../src/import/withlive.mjs');
  assert.equal(normalizeHalfwidthKana('ｻｲﾝ会 ﾊﾟｼﾌｨｺ'), 'サイン会 パシフィコ');
  assert.equal(normalizeHalfwidthKana('２部 （横浜）~'), '２部 （横浜）~');
});

test('an older online サイン会 card that is not the full body (振替 part) keeps its long-standing reading', async () => {
  const { prepareImport } = await import('../src/import/pipeline.mjs');
  const text = ['予約済みイベント一覧', '参加済', 'テスト合算', 'サイン会× 1', '抽選済（お話し会） × 4', '未抽選（お話し会） × 0', '推し増し × 0', '2025-05-17', '振替2部 サイン会', '11:30~12:15（日本時間）', '5枚'].join('\n');
  const { records } = await prepareImport(text);
  assert.equal(records.length, 1);
  assert.equal(records[0].activityType, 'talk');
  assert.equal(records[0].eventName, 'サイン会');
});
