'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 「ご注文完了のご案内」 (Official Shop order confirmation). Synthetic mail only.
const read = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const mail = () => read('official-shop-order-complete.txt');

test('the order-complete mail is an Official Shop mail, not WithLIVE, and gives the five product rows', async () => {
  const { detectImportSource, prepareImport } = await import('../src/import/pipeline.mjs');
  assert.deepEqual(detectImportSource(mail()), { source: 'official_shop_mail', confidence: 'high' });
  const prepared = await prepareImport(mail());
  assert.equal(prepared.source, 'official_shop_mail');
  assert.deepEqual(prepared.warnings, []);
  assert.equal(prepared.records.length, 5, 'delivery address and the money lines are not rows');
  const view = row => [row.valid, row.memberName, row.eventDate, row.part, row.wonQuantity, row.benefit, row.format, row.venue];
  assert.deepEqual(prepared.records.map(view), [
    [true, '川村結衣', '2026-12-26', 6, 3, 'サインA', 'online', 'オンラインお話し会'],
    [true, '長友彩海', '2026-12-26', 5, 5, 'サインA', 'online', 'オンラインお話し会'],
    [true, '渡邉葵心', '2026-12-26', 6, 3, 'サインA', 'online', 'オンラインお話し会'],
    [true, '長友彩海', '2026-12-27', 5, 5, 'サインA', 'online', 'オンラインお話し会'],
    [true, '渡邉葵心', '2026-12-27', 6, 3, 'サインA', 'online', 'オンラインお話し会'],
  ]);
  assert.equal(prepared.records.reduce((sum, row) => sum + row.ticketLot.ownedQuantity, 0), 19);
  assert.deepEqual([prepared.summary.orderCount, prepared.summary.detailCount, prepared.summary.wonQuantity, prepared.summary.totalAmount], [1, 5, 19, 22800]);
  // same shape as the application mail's rows
  for (const row of prepared.records) {
    assert.match(row.sourceRecordId, /^mail-/);
    assert.equal(row.eventDateConfidence, 'inferred');
    assert.equal(row.ticketLot.source.kind, 'official_shop_mail');
    assert.deepEqual(row.ticketLot.ticketComposition, [], 'サインA is the benefit label; no win is implied');
    assert.deepEqual([row.appliedQuantity, row.lostQuantity, row.ticketLot.attendedQuantity], [row.wonQuantity, 0, null]);
  }
  assert.ok(!JSON.stringify(prepared).includes('5011309'), 'the order number is not kept');
});

test('the date comes from the mail date: 12月26日 / 12月27日 follow 2026-12-05, and a mail from a year earlier means the earlier year', async () => {
  const { prepareImport } = await import('../src/import/pipeline.mjs');
  const earlier = mail().replace('2026/12/05', '2025/12/05');
  const rows = (await prepareImport(earlier)).records;
  assert.deepEqual([...new Set(rows.map(row => row.eventDate))], ['2025-12-26', '2025-12-27']);
});

test('importing the same mail again changes nothing: the rows keep their ids and nothing is added or recounted', async () => {
  const { prepareImport, confirmImport } = await import('../src/import/pipeline.mjs');
  const { openTicketlyDb } = await import('../src/storage/indexeddb.mjs');
  const { createFakeIndexedDB } = await import('./fake-idb.mjs');
  const { loadTicketSnapshot } = await import('../src/services/tickets.mjs');
  const db = await openTicketlyDb(createFakeIndexedDB());
  const run = async () => confirmImport(db, await prepareImport(mail()), {}, (await loadTicketSnapshot(db)).revision);
  const first = await run();
  const after1 = await loadTicketSnapshot(db);
  assert.equal(first.savedLots, 5);
  assert.equal(first.savedTicketQuantity, 19);
  assert.equal(after1.ticketLots.length + after1.applications.length, 10, 'five lots and five applications');
  const second = await run();
  const after2 = await loadTicketSnapshot(db);
  assert.equal(second.savedLots, 0);
  assert.equal(second.savedApplications, 0);
  assert.equal(after2.ticketLots.length + after2.applications.length, 10);
  assert.deepEqual(after2.ticketLots.map(lot => [lot.id, lot.ownedQuantity]).sort(), after1.ticketLots.map(lot => [lot.id, lot.ownedQuantity]).sort());
});

test('an order confirmation never decides a win: the draw reading stays the usual one for shop-only tickets', async () => {
  const { prepareImport } = await import('../src/import/pipeline.mjs');
  const { specialDrawingForRow } = await import('../src/domain/withlive-ledger.mjs');
  const { records } = await prepareImport(mail());
  const lot = records[0].ticketLot;
  const result = specialDrawingForRow({ sourceLotIds: [lot.id], ownedQuantity: lot.ownedQuantity, eventDate: lot.eventDate, part: lot.part, format: 'online', source: lot.source }, new Map([[lot.id, lot]]), null, { todayJapan: '2026-12-13' });
  assert.equal(result.wins, 0);
  assert.notEqual(result.state, 'drawn', 'not a confirmed draw: it waits for WithLIVE');
});

test('detection stays apart: no mail goes to WithLIVE, no WithLIVE text goes to the shop, the older Shop shapes are unchanged', async () => {
  const { detectImportSource } = await import('../src/import/pipeline.mjs');
  assert.equal(detectImportSource(mail()).source, 'official_shop_mail', 'お話し会 inside the product names does not pull it to WithLIVE');
  assert.equal(detectImportSource(read('withlive-online-ja.txt')).source, 'withlive_online');
  assert.equal(detectImportSource(read('withlive-physical-ja.txt')).source, 'withlive_physical');
  assert.equal(detectImportSource(read('withlive-subject-sign.txt')).source, 'withlive_online');
  // WithLIVE text that happens to say ご注文 / 商品名 without the mail's shape is not a shop mail
  assert.equal(detectImportSource(`${read('withlive-online-ja.txt')}\nご注文はお済みです\n商品名はありません`).source, 'withlive_online');
  assert.equal(detectImportSource('ご注文番号：123\nお問い合わせ先').source, null, 'an order number alone is not enough');
  // the application-result mail (申込番号) and the 応募詳細 page keep their detection
  assert.equal(detectImportSource('申込番号：000000-0000000\n商品名：【4月11日 東京ビッグサイト】秋山 由奈 第1部 【色紙サイン】\n申込数：2\n当選数：2\n落選数：0').source, 'official_shop_mail');
  assert.equal(detectImportSource(read('official-shop-application.txt')).source, 'official_shop_details');
  assert.equal(detectImportSource(read('official-shop-application-markdown.md')).source, 'official_shop_details');
});

test('a product line that cannot be read is reported, never turned into a guessed row', async () => {
  const { prepareImport } = await import('../src/import/pipeline.mjs');
  const broken = mail().replace('【12月26日 オンラインお話し会】川村 結衣　第6部　【サインA】', '川村 結衣の何か');
  const prepared = await prepareImport(broken);
  assert.equal(prepared.records.length, 4);
  assert.equal(prepared.warnings.length, 1);
});
