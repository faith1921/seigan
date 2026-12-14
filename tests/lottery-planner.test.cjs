'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let planner;
let layout;
test.before(async () => {
  planner = await import('../src/services/lottery-planner.mjs');
  layout = await import('../src/ui/lottery-layout-model.mjs');
});

test('selected new members produce the same official availability rows, without ownership inference', () => {
  const items = [
    { id: '1', date: '2026-12-26', venue: '幕張', placeId: '501', memberId: '111', memberName: '新人', sectionNumber: 2, privilege: '通常', status: 'available' },
    { id: '2', date: '2026-12-26', venue: '幕張', placeId: '501', memberId: '111', memberName: '新人', sectionNumber: 2, privilege: '2ショット', status: 'sold_out' },
    { id: '3', date: '2026-12-26', venue: '幕張', placeId: '501', memberId: '222', memberName: '常抽', sectionNumber: 1, privilege: '通常', status: 'remaining_few' },
  ];
  const chosen = planner.listPlanningRows(items, ['111']);
  assert.equal(chosen.length, 2);
  assert.equal(planner.listPlanningRows(items, []).length, 0);
  assert.deepEqual(planner.summarizePlanningRows(chosen), { parts: 1, products: 2, plannable: 1, few: 0, soldOut: 1, unknown: 0 });
  assert.equal(planner.isPlannable(chosen.find(row => row.status === 'available')), true);
  assert.equal(planner.isPlannable(chosen.find(row => row.status === 'sold_out')), false);
  assert.notEqual(planner.lotterySlotKey(chosen[0], 'akb48-69th'), planner.lotterySlotKey(chosen[1], 'akb48-69th'), 'privileges are separate purchasable entries');
});


test('date summaries show distinct official venue names even if only one member is selected', () => {
  const sales = [
    { date: '2027-04-10', venue: '東京ビッグサイト', memberId: '111', sectionNumber: 1, status: 'available' },
    { date: '2027-04-10', venue: '東京ビッグサイト', memberId: '111', sectionNumber: 2, status: 'available' },
    { date: '2027-04-10', venue: '有明GYM-EX', memberId: '222', sectionNumber: 1, status: 'available' },
  ];
  const held = [
    { eventDate: '2027-04-10', venue: '架空場地', memberName: '成員甲', part: 1, ownedQuantity: 2 },
  ];
  const [day] = layout.groupLotteryDays(sales, held, [], [], 'akb48-69th', ['111']);
  assert.equal(day.date, '2027-04-10');
  assert.deepEqual(day.venues, ['有明GYM-EX', '東京ビッグサイト'].sort((a, b) => a.localeCompare(b, 'ja')));
  assert.equal(day.parts.length, 2, 'venues do not create extra selected-member sessions');
  assert.deepEqual(day.parts.flatMap(part => part.held), [], 'unknown user venue does not affect official labels');
  assert.deepEqual(sales.map(row => row.venue), ['東京ビッグサイト', '東京ビッグサイト', '有明GYM-EX'],
    'original official products are never modified');
});

test('same session and member show one held row with summed tickets, retaining privilege details', () => {
  const sales = [
    { date: '2026-12-26', venue: '幕張', memberId: '247', memberName: '秋山由奈', sectionNumber: 6, privilege: '私物サイン', status: 'available' },
    { date: '2026-12-26', venue: '幕張', memberId: '247', memberName: '秋山由奈', sectionNumber: 6, privilege: '色紙サイン', status: 'available' },
    { date: '2026-12-26', venue: '幕張', memberId: '247', memberName: '秋山由奈', sectionNumber: 5, privilege: '私物サイン', status: 'available' },
  ];
  const held = [
    { eventDate: '2026-12-26', venue: '幕張', part: 6, memberName: '秋山 由奈', benefit: '私物サイン', ownedQuantity: 3 },
    { eventDate: '2026-12-26', venue: '幕張', part: 6, memberName: '秋山由奈', benefit: '色紙サイン', ownedQuantity: 2 },
    { eventDate: '2026-12-26', venue: '幕張', part: 6, memberName: '佐藤綺星', benefit: '私物サイン', ownedQuantity: 1 },
    { eventDate: '2026-12-26', venue: '幕張', part: 5, memberName: '秋山由奈', benefit: '私物サイン', ownedQuantity: 4 },
    { eventDate: '2026-12-26', venue: '幕張', part: 6, memberName: '秋山由奈', benefit: '色紙サイン', ownedQuantity: 9, deletedAt: '2026-10-01' },
    { eventDate: '2026-12-26', venue: '幕張', part: 6, memberName: '秋山由奈', benefit: '色紙サイン', ownedQuantity: 8, paymentStatus: 'cancelled' },
  ];
  const before = JSON.stringify(held);
  const [day] = layout.groupLotteryDays(sales, held, [], [], 'akb48-69th', ['247']);
  const part6 = day.parts.find(part => part.part === 6);
  const part5 = day.parts.find(part => part.part === 5);
  assert.equal(part6.held.length, 3, 'source lots remain separate and excluded lots stay excluded');
  assert.equal(day.heldCount, 3, 'day counter counts distinct member/session cards');
  assert.deepEqual(layout.summarizeHeldTickets(part6.held).slice().sort((a, b) => a.memberName.localeCompare(b.memberName, 'ja')), [
    { memberName: '秋山 由奈', remainingQuantity: 5,
      benefitDetails: ['私物サイン 3 張', '色紙サイン 2 張'] },
    { memberName: '佐藤綺星', remainingQuantity: 1, benefitDetails: ['私物サイン 1 張'] },
  ].sort((a, b) => a.memberName.localeCompare(b.memberName, 'ja')));
  assert.equal(layout.summarizeHeldTickets(part5.held)[0].remainingQuantity, 4,
    'different parts are never combined');
  assert.equal(JSON.stringify(held), before, 'holdings are displayed only, never mutated');
});

test('official online talk section 7 displays start, end and reception cut-off, without guessed times', () => {
  const seven = {
    startTime: '18:00:00', endTime: '19:00:00', receptionTime: '18:50:00',
  };
  assert.equal(layout.formatPartTiming([seven]), '18:00～19:00（受付截止 18:50）');
  assert.equal(layout.formatPartTiming([seven, { ...seven }]), '18:00～19:00（受付截止 18:50）');
  assert.equal(layout.formatPartTiming([{ startTime: '', endTime: '', receptionTime: '' }]), '',
    'unknown official times must not be invented');
  assert.equal(layout.formatPartTiming([{ ...seven }, { ...seven, endTime: '19:30:00' }]), '',
    'conflicting official product times must not be shown as one range');
  assert.equal(layout.formatPartTiming([{ ...seven, startTime: '28:00:00' }]), '',
    'invalid clock values must not appear');
});

test('my schedule shows same-member held tickets, pending applications and different-member slot warnings', () => {
  const plan = { date: '2026-12-26', venue: '幕張', memberName: '八木愛月', sectionNumber: 1 };
  const tickets = [
    { eventDate: '2026-12-26', venue: '幕張', part: 1, memberName: '八木 愛月', ownedQuantity: 2 },
    { eventDate: '2026-12-26', venue: '幕張', part: 1, memberName: '小栗有以', ownedQuantity: 4 },
    { eventDate: '2026-12-26', venue: '大阪', part: 1, memberName: '八木愛月', ownedQuantity: 8 },
    { eventDate: '2026-12-26', venue: '幕張', part: 1, memberName: '八木愛月', ownedQuantity: 10, deletedAt: '2026-01-01' },
  ];
  const pending = [
    { eventDate: '2026-12-26', venue: '幕張', part: 1, memberName: '八木愛月', appliedQuantity: 3, wonQuantity: null },
    { eventDate: '2026-12-26', venue: '幕張', part: 1, memberName: '八木愛月', appliedQuantity: 10, wonQuantity: 1 },
  ];
  assert.deepEqual(planner.planningConflicts(plan, tickets, pending),
    { held: 2, pending: 3, otherMembers: ['小栗有以'] });
});

test('Official Shop application parser stores only pending applications with complete year and no winning results', () => {
  const text = [
    '応募詳細', '申込番号：TEST-0000123',
    '【2026年12月26日 幕張】八木愛月 第1部【通常】',
    '申込数：3', '単価：1200',
    '【2026年12月26日 幕張】伊藤百花 第2部【2ショット】',
    '申込数：1',
  ].join('\n');
  const result = planner.parseOfficialApplication(text);
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.rows.map(r => [r.date, r.memberName, r.part, r.appliedQuantity]),
    [['2026-12-26', '八木愛月', 1, 3], ['2026-12-26', '伊藤百花', 2, 1]]);
  assert.ok(result.rows.every(r => !('applicationNumber' in r) && !('wonQuantity' in r)));
  assert.deepEqual(planner.parseOfficialApplication(text).rows, result.rows, 'same paste creates stable IDs');
  assert.equal(planner.parseOfficialApplication(text.replace('申込数：1', '当選数：1')).rows.length, 0);
  assert.equal(planner.parseOfficialApplication(text.replaceAll('2026年', '')).rows.length, 0, 'missing year must not be inferred');
});

test('pasted application preview reconciles planned quantities without writing tickets', () => {
  const rows = [{ date: '2026-12-26', memberName: '八木 愛月', part: 1, privilege: '通常', appliedQuantity: 3 },
    { date: '2026-12-26', memberName: '伊藤百花', part: 2, privilege: '通常', appliedQuantity: 2 }];
  const drafts = [{ date: '2026-12-26', memberName: '八木愛月', sectionNumber: 1, privilege: '通常', quantity: 1 }];
  assert.deepEqual(planner.reconcileApplication(rows, drafts).map(r => [r.match, r.plannedQuantity]),
    [['quantity_changed', 1], ['not_planned', null]]);
});


test('separate application numbers and identical items retain separate stable submission IDs', () => {
  const content = [
    '申込番号：ORDER-A', '【2026年12月26日 幕張】八木愛月 第1部【通常】', '申込数：1',
    '【2026年12月26日 幕張】八木愛月 第1部【通常】', '申込数：1',
    '申込番号：ORDER-B', '【2026年12月26日 幕張】八木愛月 第1部【通常】', '申込数：1',
  ].join('\n');
  const parsed = planner.parseOfficialApplication(content);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.rows.length, 3);
  assert.equal(new Set(parsed.rows.map(r => r.sourceRecordId)).size, 3);
  assert.deepEqual(planner.parseOfficialApplication(content).rows, parsed.rows);
});


function receiptMail(order, quantity, { round = '第1販売 第5次', member = '成員甲',
  benefit = 'サインA', date = '1月31日(日)', venue = 'オンラインお話し会' } = {}) {
  return [
    '【AKB48 Official Shop盤】' + round + '申込受付のご連絡',
    '本メールは申込内容確認ご案内です。抽選結果ではございません。',
    '【抽選申込/' + round + '】AKB48 69thシングル',
    '申込番号：' + order,
    '合計枚数：' + quantity + '枚',
    '■商品内訳',
    '商品名：【' + date + ' ' + venue + '】 AKB48 ' + member + ' 第1部 【' + benefit + '】',
    '数量：' + quantity + '枚（単価1,200円）',
  ].join('\n');
}

test('real-world 申込受付 layout matches a published date and bracketed special perk, without storing private order numbers', () => {
  const official = [{ date: '2027-01-31', venue: 'オンラインお話し会' }];
  const parsed = planner.parseOfficialReceipt(receiptMail('TEST-001', 5), official);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.receipts.length, 1);
  assert.deepEqual(parsed.receipts[0].rows, [
    { date: '2027-01-31', venue: 'オンラインお話し会',
      memberName: '成員甲', part: 1, privilege: 'サインA', quantity: 5 },
  ]);
  assert.equal(parsed.receipts[0].round, '第1販売 第5次');
  assert.match(parsed.receipts[0].id, /^lottery-receipt-[a-f0-9]{16}$/);
  assert.doesNotMatch(JSON.stringify(parsed), /TEST-001|申込番号/);
});

test('three independent 5-ticket receipts accumulate to 15; duplicate pastes count once', () => {
  const official = [{ date: '2027-01-31' }];
  const receipts = ['TEST-001', 'TEST-002', 'TEST-003']
    .map(order => planner.parseOfficialReceipt(receiptMail(order, 5), official).receipts[0]);
  const draft = { id: 'draft1', eventSlug: 'akb48-69th', date: '2027-01-31',
    venue: 'オンラインお話し会', memberName: '成員甲', sectionNumber: 1,
    privilege: '【サインA】', quantity: 15 };
  const compared = planner.compareOfficialReceipts([draft], [...receipts, receipts[0]], 'akb48-69th');
  assert.deepEqual(compared.items, [{
    draftId: 'draft1', planned: 15, submitted: 15, missing: 0, extra: 0,
    submittedSplits: 3, status: 'matched',
  }]);
  assert.equal(compared.orders, 3);
  assert.equal(compared.submitted, 15);
  assert.equal(compared.unexpected.length, 0);
  assert.equal(planner.compareOfficialReceipts([draft], receipts.slice(0, 1), 'akb48-69th').items[0].status, 'short');
  assert.equal(planner.compareOfficialReceipts([draft], [], 'akb48-69th').items[0].status, 'unchecked');
});

test('wrong members, perks and venues are never counted as matching planned applications', () => {
  const official = [{ date: '2027-01-31' }];
  const draft = { id: 'draft1', eventSlug: 'akb48-69th', date: '2027-01-31',
    venue: 'オンラインお話し会', memberName: '成員甲', sectionNumber: 1,
    privilege: '【サインB】', quantity: 2 };
  const mismatch = planner.parseOfficialReceipt(receiptMail('TEST-001', 5), official);
  const compared = planner.compareOfficialReceipts([draft], mismatch.receipts, 'akb48-69th');
  assert.equal(compared.items[0].status, 'missing');
  assert.equal(compared.items[0].submitted, 0);
  assert.equal(compared.unexpected.length, 1);
  assert.equal(compared.unexpected[0].quantity, 5);
  assert.equal(planner.compareOfficialReceipts([{ ...draft, privilege: '【サインA】', quantity: 2 }],
    mismatch.receipts, 'akb48-69th').items[0].status, 'extra');
  assert.equal(planner.compareOfficialReceipts([{ ...draft, privilege: '【サインA】', quantity: 5, venue: '幕張メッセ' }],
    mismatch.receipts, 'akb48-69th').items[0].status, 'missing');
});

test('receipt parser rejects incomplete/wrong-round/ambiguous mail rather than silently accepting partial data', () => {
  const official = [{ date: '2027-01-31' }];
  const mail = receiptMail('TEST-001', 5);
  assert.ok(planner.parseOfficialReceipt(mail.replace('合計枚数：5枚', '合計枚数：8枚'), official).warnings.length);
  assert.ok(planner.parseOfficialReceipt(mail.replace('1月31日(日)', '1月31日(土)'), official).warnings.length);
  assert.ok(planner.parseOfficialReceipt(mail.replace('数量：5枚', '当選数：5枚'), official).warnings.length);
  assert.ok(planner.parseOfficialReceipt(mail.replaceAll('第1販売 第5次', '第1販売 第4次')
    + '\n第1販売 第5次', official).warnings.length);
  assert.ok(planner.parseOfficialReceipt(mail, [{ date: '2027-01-31' }, { date: '2038-01-31' }]).warnings.length);
  assert.ok(planner.parseOfficialReceipt(mail.replace('69thシングル', '68thシングル'), official).warnings.length);
  assert.deepEqual(planner.parseOfficialReceipt(mail, []).receipts, []);
});

test('one order with two product items is counted by item, not as two duplicate orders', () => {
  const mail = receiptMail('TEST-009', 5)
    .replace('合計枚数：5枚', '合計枚数：8枚')
    + '\n商品名：【1月31日(日) オンラインお話し会】 AKB48 成員乙 第2部 【サインB】\n数量：3枚（単価1,200円）';
  const parsed = planner.parseOfficialReceipt(mail, [{ date: '2027-01-31' }]);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.receipts.length, 1);
  assert.equal(parsed.receipts[0].total, 8);
  assert.equal(parsed.receipts[0].rows.length, 2);
});



test('published official snapshot stays private and contains all 69th dates and products', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const snapshot = JSON.parse(fs.readFileSync(path.join(__dirname, '../snapshots/akb48-69th.json'), 'utf8'));
  const { mapSalesRows } = await import('../src/sales/adapter.mjs');
  const mapped = mapSalesRows({ data: snapshot.data });
  assert.equal(mapped.length, 3545);
  assert.equal(new Set(mapped.map(item => item.date)).size, 16);
  assert.equal(snapshot.data.members.length, 50);
  const routes = JSON.parse(fs.readFileSync(path.join(__dirname, '../_routes.json'), 'utf8'));
  assert.ok(!routes.exclude.includes('/snapshots/akb48-69th.json'),
    'the publication must be served only by the Pages Function, not a public static route');
  assert.ok(!routes.exclude.includes('/src/sales/preview-publication.mjs'),
    'do not leak a complete duplicate publication to visitors as a static module');
  assert.equal(fs.existsSync(path.join(__dirname, '../src/sales/preview-publication.mjs')), false);
});


test('actual submission counts track distinct receipt numbers per product even with multiple lines in an order', () => {
  const slot = {date:'2027-01-31',venue:'オンラインお話し会',memberName:'佐藤 綺星',part:1,privilege:'【サインA】'};
  const draft = {...slot,id:'planned',eventSlug:'akb48-69th',sectionNumber:1,quantity:15};
  const receipts = [
    {id:'a',eventSlug:'akb48-69th',round:'第1販売 第5次',rows:[
      {...slot,quantity:2},{...slot,quantity:3},
    ]},
    {id:'b',eventSlug:'akb48-69th',round:'第1販売 第5次',rows:[{...slot,quantity:5}]},
    {id:'c',eventSlug:'other-event',round:'第1販売 第5次',rows:[{...slot,quantity:5}]},
  ];
  let result = planner.compareOfficialReceipts([draft],[...receipts,receipts[0]],'akb48-69th');
  assert.equal(result.orders,2);
  assert.equal(result.items[0].submitted,10);
  assert.equal(result.items[0].submittedSplits,2);
  assert.equal(result.items[0].missing,5);
  assert.equal(result.items[0].status,'short');

  result = planner.compareOfficialReceipts([draft],receipts.slice(0,1),'akb48-69th');
  assert.equal(result.items[0].submittedSplits,1,'two matching lines within one order are one split');
  assert.equal(result.items[0].submitted,5);

  result = planner.compareOfficialReceipts([draft],[],'akb48-69th');
  assert.equal(result.items[0].status,'unchecked');
  assert.equal(result.items[0].submittedSplits,0);
  assert.equal(result.items[0].missing,15);

  result = planner.compareOfficialReceipts([{...draft,quantity:3}],[receipts[0]],'akb48-69th');
  assert.equal(result.items[0].status,'extra');
  assert.equal(result.items[0].missing,0);
  assert.equal(result.items[0].extra,2);
  assert.equal(result.items[0].submittedSplits,1);
});

test('actual application counts match date/member/part/privilege and unexpected records stay separate', () => {
  const draft = {
    id:'p',eventSlug:'akb48-69th',date:'2027-01-31',venue:'オンラインお話し会',
    memberName:'秋山 由奈',sectionNumber:2,privilege:'【色紙サイン】',quantity:5,
  };
  const result = planner.compareOfficialReceipts([draft],[
    {id:'order1',eventSlug:'akb48-69th',round:'第1販売 第5次',rows:[{
      date:'2027-01-31',venue:'オンラインお話し会',memberName:'秋山由奈',part:2,
      privilege:'【私物サイン】',quantity:2,
    }]},
  ],'akb48-69th');
  assert.equal(result.items[0].submitted,0);
  assert.equal(result.items[0].submittedSplits,0);
  assert.equal(result.items[0].missing,5);
  assert.equal(result.unexpected.length,1);
  assert.equal(result.unexpected[0].submittedSplits,1);
});

test('order numbers are never silently truncated: hyphen variants dedupe, other separators fail closed', () => {
  const official = [{ date: '2027-01-31' }];
  const ids = ['900000-111111', '900000‐111111', '900000‑111111', '900000−111111']
    .map(order => planner.parseOfficialReceipt(receiptMail(order, 5), official));
  ids.forEach(parsed => assert.deepEqual(parsed.warnings, []));
  assert.equal(new Set(ids.map(parsed => parsed.receipts[0].id)).size, 1,
    'the same order written with any hyphen variant is one stable order');
  const first = planner.parseOfficialReceipt(receiptMail('900000‑111111', 5), official).receipts[0];
  const second = planner.parseOfficialReceipt(receiptMail('900000‑222222', 5), official).receipts[0];
  assert.notEqual(first.id, second.id, 'different orders must not collapse onto a truncated number');
  const draft = { id: 'd', eventSlug: 'akb48-69th', date: '2027-01-31', venue: 'オンラインお話し会',
    memberName: '成員甲', sectionNumber: 1, privilege: '【サインA】', quantity: 10 };
  const compared = planner.compareOfficialReceipts([draft], [first, second], 'akb48-69th');
  assert.equal(compared.orders, 2);
  assert.equal(compared.items[0].submitted, 10);
  for (const separator of ['_', '/', '.', '・']) {
    const parsed = planner.parseOfficialReceipt(receiptMail('900000' + separator + '111111', 5), official);
    assert.deepEqual(parsed.receipts, [], 'order number with ' + separator + ' must not be truncated to 900000');
    assert.equal(parsed.warnings.length, 1);
  }
});

test('missing official total refuses all receipt persistence, even when product lines look complete', () => {
  const official = [{ date: '2027-01-31' }];
  const mail = receiptMail('TEST-001', 5);
  const withTotal = planner.parseOfficialReceipt(mail, official);
  assert.deepEqual(withTotal.warnings, []);
  assert.equal(withTotal.receipts.length, 1);
  const incomplete = planner.parseOfficialReceipt(mail.replace('合計枚数：5枚\n', ''), official);
  assert.deepEqual(incomplete.receipts, []);
  assert.match(incomplete.warnings.join(' '), /合計枚数/);
});

test('pasted 69th and 68th confirmations never cross-count in the same batch', () => {
  const official = [{date:'2027-01-31'}];
  const first = receiptMail('ORDER-A', 5);
  const second = receiptMail('ORDER-B', 3);
  const good = planner.parseOfficialReceipt(first + '\n' + second, official);
  assert.equal(good.receipts.length, 2);
  assert.deepEqual(good.warnings, []);
  const mixed = planner.parseOfficialReceipt(first + '\n' + second.replace('69thシングル','68thシングル'), official);
  assert.deepEqual(mixed.receipts, [], 'reject the whole batch, not only the conflicting order');
  assert.ok(mixed.warnings.length > 0);
  const missing = planner.parseOfficialReceipt(first + '\n' + second.replace('AKB48 69thシングル','AKB48 Single'), official);
  assert.deepEqual(missing.receipts, []);
  assert.ok(missing.warnings.length > 0);
});
