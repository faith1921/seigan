'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let model = {};
test.before(async () => {
  model = await import('../src/domain/model.mjs').catch(() => ({}));
});

const shopInput = overrides => ({
  eventName: 'AKB48 69th Official Shop盤',
  eventDate: '2026-04-11',
  eventDateConfidence: 'confirmed',
  venue: '東京ビッグサイト',
  format: 'physical',
  activityType: 'handshake',
  memberName: '秋山 由奈',
  memberGroup: 'AKB48',
  part: 1,
  benefit: '色紙サイン',
  appliedQuantity: 17,
  wonQuantity: 12,
  lostQuantity: 5,
  unitPrice: 1200,
  amount: 14400,
  ...overrides,
});
const shopSource = { kind: 'official_shop', batchId: 'synthetic-batch', sourceRecordId: 'application-1:line-1' };

test('Shop wins default to owned without assuming payment or attendance', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord(shopInput(), shopSource);
  assert.equal(result.application.appliedQuantity, 17);
  assert.equal(result.application.wonQuantity, 12);
  assert.equal(result.application.lostQuantity, 5);
  assert.equal(result.application.amount, 14400);
  assert.equal(result.application.paymentStatus, 'unknown');
  assert.equal(result.ticketLot.wonQuantity, 12);
  assert.equal(result.ticketLot.ownedQuantity, 12);
  assert.equal(result.ticketLot.attendedQuantity, null);
  assert.equal(result.ticketLot.remainingQuantity, null);
  assert.equal(result.ticketLot.participationStatus, 'unknown');
});

test('WithLIVE page total stays nine when component detail also sums to nine', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord({
    eventName: '2026-07-19 オンラインお話し会', eventDate: '2026-07-19',
    eventDateConfidence: 'confirmed', format: 'online', activityType: 'talk',
    memberName: '秋山 由奈', memberGroup: 'AKB48', part: 1,
    totalQuantity: 9, ticketComposition: [
      { type: '抽選済み', quantity: 5 }, { type: '推し増し', quantity: 4 },
    ],
  }, { kind: 'withlive_online', batchId: 'synthetic-batch', sourceRecordId: 'card-1' });
  assert.equal(result.ticketLot.ownedQuantity, 9);
  assert.equal(result.ticketLot.ticketComposition[0].quantity, 5);
  assert.equal(result.ticketLot.ticketComposition[1].quantity, 4);
  assert.deepEqual(result.warnings, []);
  assert.equal(model.summarizeTicketLots([result.ticketLot], []).ownedQuantity, 9);
});

test('unquantified WithLIVE sign labels do not become a zero subtotal or hide the owned total', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord({
    eventName: 'オンラインお話し会', eventDate: '2026-07-19', eventDateConfidence: 'confirmed',
    format: 'online', activityType: 'talk', memberName: '渡邉葵心', memberGroup: 'AKB48', part: 4,
    totalQuantity: 7, ticketComposition: [{ type: 'サインA', quantity: null }],
  }, { kind: 'withlive_online', batchId: 'synthetic-batch', sourceRecordId: 'sign-a-seven' });
  assert.equal(result.ticketLot.ownedQuantity, 7);
  assert.deepEqual(result.ticketLot.ticketComposition, [{ type: 'サインA', quantity: null }]);
  assert.deepEqual(result.warnings, []);
});

test('missing event year stays unknown and unverified member glyphs stay distinct', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const first = model.normalizeImportedRecord({
    eventName: '握手会', eventDate: null, eventDateConfidence: 'unknown',
    memberName: '髙橋 彩音', memberGroup: 'AKB48', part: 2, totalQuantity: 1,
  }, { kind: 'withlive_physical', batchId: 'synthetic-batch', sourceRecordId: 'card-a' });
  const second = model.normalizeImportedRecord({
    eventName: '握手会', eventDate: null, eventDateConfidence: 'unknown',
    memberName: '高橋 彩音', memberGroup: 'AKB48', part: 2, totalQuantity: 1,
  }, { kind: 'withlive_physical', batchId: 'synthetic-batch', sourceRecordId: 'card-b' });
  assert.equal(first.event.date, null);
  assert.equal(first.event.dateConfidence, 'unknown');
  assert.equal(first.member.name, '髙橋 彩音');
  assert.notEqual(first.member.id, second.member.id);
});

test('explicitly inferred legacy event dates remain distinguishable from confirmed dates', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord({
    eventName: '舊版郵件活動', eventDate: '2025-04-11', eventDateText: '4月11日',
    eventDateConfidence: 'inferred', memberName: '秋山 由奈', part: 1,
    appliedQuantity: 1, wonQuantity: 1, lostQuantity: 0,
  }, { kind: 'official_shop_mail', sourceRecordId: 'mail-row' });
  assert.equal(result.event.date, '2025-04-11');
  assert.equal(result.event.dateConfidence, 'inferred');
});

test('zero-win application remains in history without a zero-quantity ticket lot', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord(shopInput({ wonQuantity: 0, lostQuantity: 2, appliedQuantity: 2, amount: 0 }), {
    ...shopSource, sourceRecordId: 'application-1:line-2',
  });
  assert.equal(result.application.wonQuantity, 0);
  assert.equal(result.ticketLot, null);
});

test('normalized ticket lots retain their event date for history and day totals', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord({
    eventName: '個別握手会', eventDate: '2026-09-13', eventDateConfidence: 'confirmed',
    format: 'physical', activityType: 'handshake', memberName: '佐藤 綺星', part: 3,
    totalQuantity: 2, usageStatus: '利用済み',
  }, { kind: 'withlive_physical', batchId: 'synthetic-batch', sourceRecordId: 'dated-card' });
  assert.equal(result.ticketLot.eventDate, '2026-09-13');
  assert.equal(model.summarizeTicketLots([result.ticketLot], []).attendedDays, 1);
});

test('raw Shop application numbers are excluded from normalized source metadata', () => {
  assert.equal(typeof model.normalizeImportedRecord, 'function', 'normalizer must be available');
  const result = model.normalizeImportedRecord({
    eventName: 'Official Shop', memberName: '秋山 由奈', appliedQuantity: 1, wonQuantity: 1,
  }, {
    kind: 'official_shop_details', sourceRecordId: 'safe-source-id',
    applicationNumber: 'PRIVATE-APPLICATION-EXAMPLE',
  });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-APPLICATION-EXAMPLE/);
});

test('weak duplicate candidates do not collapse totals until a link is confirmed', () => {
  assert.equal(typeof model.summarizeTicketLots, 'function', 'summarizer must be available');
  const lots = [
    { id: 'shop-lot', ownedQuantity: 9, attendedQuantity: 0, eventId: 'event-a', memberId: 'member-a', part: 1 },
    { id: 'withlive-lot', ownedQuantity: 9, attendedQuantity: 0, eventId: 'event-a', memberId: 'member-a', part: 1 },
  ];
  const candidate = [{ leftId: 'shop-lot', rightId: 'withlive-lot', status: 'candidate' }];
  const confirmed = [{ leftId: 'shop-lot', rightId: 'withlive-lot', canonicalId: 'withlive-lot', status: 'confirmed' }];
  assert.equal(model.summarizeTicketLots(lots, candidate).ownedQuantity, 18);
  assert.equal(model.summarizeTicketLots(lots, confirmed).ownedQuantity, 9);
});
