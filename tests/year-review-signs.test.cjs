const test = require('node:test');
const assert = require('node:assert/strict');

// 簽名／中選 spec: the only source of a win is specialDrawingForRow, and only state 'drawn' counts. Synthetic data only.
const TODAY = '2026-12-11';
const members = [{ id: 'm:a', name: '星野あかり' }, { id: 'm:b', name: '月島ひかる' }];
let seq = 0;
const lot = (extra = {}) => ({
  id: `ticket:${++seq}`, eventId: `ev:${extra.eventDate || 'x'}`, eventDate: '2026-03-01', dateConfidence: 'confirmed',
  memberId: 'm:a', part: 1, format: 'physical', activityType: 'talk', wonQuantity: null, ownedQuantity: 2, attendedQuantity: null,
  remainingQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit: '', ticketComposition: [],
  source: { kind: 'withlive_physical', batchId: 'batch:1' }, deletedAt: null, userEdits: {}, ...extra,
});
const shopLot = extra => lot({ source: { kind: 'official_shop_details', batchId: 'batch:shop' }, ownedQuantity: null, wonQuantity: 2, ...extra });
const snapshot = (ticketLots, extra = {}) => ({
  ticketLots, members, events: [{ id: 'ev:venue', name: '個別お話し会', date: '2026-03-01', venue: '幕張メッセ', format: 'physical' }],
  applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: null, importBatches: [], ...extra,
});
const load = async () => ({
  ...(await import('../src/services/year-review/build.mjs')),
  ...(await import('../src/services/year-review/picks.mjs')),
  ...(await import('../src/ui/year-review/slides.mjs')),
  ...(await import('../src/ui/year-review/share-policy.mjs')),
  ledger: await import('../src/domain/withlive-ledger.mjs'),
});
const win = (type, quantity) => [{ type, quantity }];

/** The three counts the owner's spec ties together. */
function threeCounts(api, model) {
  const listed = api.signCollection(model).total;
  const qaSigns = api.qaItems(model, api.sharePolicy(false)).find(item => item.q === '今年拿到幾個簽名？');
  const qaDraws = api.qaItems(model, api.sharePolicy(false)).find(item => item.q === '額外抽選中了幾次？');
  return { page: listed, qa: qaSigns ? Number(qaSigns.a.replace(/\D/g, '')) : 0, wins: model.draws.wins, qaWins: qaDraws ? Number(qaDraws.a.replace(/\D/g, '')) : 0,
    listedFromRows: model.signs.reduce((sum, sign) => sum + sign.count, 0) };
}

test('1. a drawn 当選 on a 私物 ticket is one 私物サイン', async () => {
  const api = await load();
  const model = api.buildYearReview(snapshot([lot({ benefit: '私物サイン', ticketComposition: win('当選', 1) })]), { todayJapan: TODAY });
  assert.deepEqual(model.signs.map(sign => [sign.type, sign.count]), [['私物サイン', 1]]);
  assert.equal(model.draws.wins, 1);
});

test('2. an inferred (projected) draw is not a win, not a signature, and not a drawn slot', async () => {
  const api = await load();
  const model = api.buildYearReview(snapshot([shopLot({ benefit: '私物サイン' })]), { todayJapan: TODAY });
  assert.equal(model.signs.length, 0);
  assert.equal(model.draws.wins, 0);
  assert.equal(model.draws.drawnSlots, 0, 'an inferred row is not an observed draw');
  assert.deepEqual(model.inferredDraws, { rows: 1, wins: 0 }, 'it only shows up for the audit page');
});

test('3. a pending draw lists nothing', async () => {
  const api = await load();
  const row = { eventDate: '2026-12-20', sourceLotIds: [], source: { kind: 'official_shop_details' }, sources: ['official_shop_details'], ownedQuantity: 2, part: 1, memberId: 'm:a' };
  const drawing = api.ledger.specialDrawingForRow(row, new Map(), null, { todayJapan: TODAY });
  assert.equal(drawing.state, 'pending');
  assert.equal(drawing.wins, 0);
  const model = api.buildYearReview(snapshot([shopLot({ eventDate: '2026-12-20' })]), { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 0, 'a later date is not in the review at all');
});

test('4. a 私物サイン benefit with no recorded win lists nothing (owning the ticket is not winning)', async () => {
  const api = await load();
  const model = api.buildYearReview(snapshot([lot({ benefit: '私物サイン', ticketComposition: [] })]), { todayJapan: TODAY });
  assert.equal(model.signs.length, 0);
  assert.equal(model.draws.wins, 0);
});

test('5. drawn 当選 ×2 on a 色紙 ticket is 色紙サイン ×2 and N is 2', async () => {
  const api = await load();
  const model = api.buildYearReview(snapshot([lot({ benefit: '色紙サイン', ticketComposition: win('当選', 2) })]), { todayJapan: TODAY });
  assert.deepEqual(model.signs.map(sign => [sign.type, sign.count]), [['色紙サイン', 2]]);
  assert.equal(api.signCollection(model).total, 2);
});

test('6. a transferred row never counts a win of its own', async () => {
  const api = await load();
  const source = lot({ benefit: '私物サイン', ticketComposition: win('当選', 1), part: 2 });
  const withTransfer = snapshot([source], {
    transfers: [{ id: 't1', sourceLotId: source.id, fromMemberId: 'm:a', fromPart: 2, toMemberId: 'm:b', toPart: 3, quantity: 1, eventDate: '2026-03-01', eventId: source.eventId }],
  });
  const model = api.buildYearReview(withTransfer, { todayJapan: TODAY });
  assert.ok(model.audit.transferRows.length >= 1);
  assert.equal(model.signs.reduce((sum, sign) => sum + sign.count, 0), model.draws.wins, 'the signature is listed once, on the row that was drawn');
  assert.ok(model.draws.wins <= 1, 'the transfer does not duplicate the win');
});

test('7. composition above wins is cut to wins; wins that cannot be typed leave the row out and are flagged', async () => {
  const api = await load();
  // Two lots in one row, 3 recorded wins in total on a single-slot row: the total is whatever the drawing says.
  const model = api.buildYearReview(snapshot([lot({ benefit: '色紙サイン', ticketComposition: [...win('当選', 1), ...win('サインA', 1)] })]), { todayJapan: TODAY });
  assert.equal(model.signs.reduce((sum, sign) => sum + sign.count, 0), model.draws.wins);
  assert.deepEqual(model.signs.map(sign => sign.type).sort(), ['サインA', '色紙サイン']);
  assert.deepEqual(model.signsMismatchRows, []);
  // A confirmed ledger snapshot with wins but no mark type: nothing to assign, so the row is flagged and left out.
  const ledger = {
    snapshots: [{ id: 's1', confirmedAt: '2026-03-02T00:00:00Z',
      counts: [{ slot: { date: '2026-03-01', memberName: '星野あかり', part: 1, format: 'physical', activity: 'talk', venue: '幕張メッセ' }, special: { wins: 2, byType: {} } }] }],
    adjustments: [],
  };
  const flagged = api.buildYearReview(snapshot([lot({ benefit: '私物サイン', ticketComposition: [] })], { withliveLedger: ledger }), { todayJapan: TODAY });
  assert.equal(flagged.draws.wins, 2, 'the confirmed snapshot says two wins');
  assert.equal(flagged.signs.length, 0, 'wins without a type are not listed');
  assert.equal(flagged.signsMismatchRows.length, 1, 'and the audit page is told which row');
});

test('three counts agree: signature page = Q&A signature answer = listed signatures; wins differ only by non-signature marks', async () => {
  const api = await load();
  const model = api.buildYearReview(snapshot([
    lot({ benefit: '私物サイン', ticketComposition: win('当選', 1), eventDate: '2026-03-01' }),
    lot({ benefit: '色紙サイン', ticketComposition: win('当選', 2), eventDate: '2026-04-01', memberId: 'm:b' }),
    lot({ eventDate: '2026-05-01', ticketComposition: win('サインA', 1) }),
    lot({ eventDate: '2026-06-01', ticketComposition: win('サイン会', 1) }),
    lot({ eventDate: '2026-07-01', benefit: '私物サイン' }),
    lot({ eventDate: '2026-08-01', ticketComposition: [] }),
  ]), { todayJapan: TODAY });
  const counts = threeCounts(api, model);
  assert.equal(counts.page, 4);
  assert.equal(counts.qa, counts.page, 'Q&A signature answer = the signature page total');
  assert.equal(counts.listedFromRows, counts.page);
  assert.equal(counts.wins, 5, 'draw wins include the one non-signature mark (サイン会)');
  assert.equal(counts.qaWins, counts.wins, 'Q&A draw answer = drawn wins');
  assert.equal(counts.wins - counts.page, model.signsOtherWinMarks, 'the difference is exactly the non-signature drawn marks');
  assert.equal(model.signsOtherWinMarks, 1);
});

test('對帳: 統計中心全期間 = 回顧當年度 + 年份範圍排除，逐筆列出；沒到場的券中選照樣算', async () => {
  const api = await load();
  const stats = await import('../src/services/withlive-stats.mjs');
  const data = snapshot([
    lot({ eventDate: '2025-12-14', benefit: '私物サイン', ticketComposition: win('当選', 1) }),
    lot({ eventDate: '2025-12-14', part: 2, benefit: '色紙サイン', ticketComposition: win('当選', 1) }),
    lot({ eventDate: '2026-03-01', memberId: 'm:b', benefit: '色紙サイン', ticketComposition: win('当選', 2) }),
    // The ticket was not used (attended 0): it adds no ticket to the year, but its win is still a win in the statistics center.
    lot({ eventDate: '2026-05-01', attendedQuantity: 0, participationStatus: 'unattended', benefit: '私物サイン', ticketComposition: win('当選', 1) }),
    lot({ eventDate: '2026-06-01', ticketComposition: [] }),
  ]);
  const model = api.buildYearReview(data, { todayJapan: TODAY });
  const rec = model.audit.reconcile;
  assert.equal(rec.statsCenterTotal, 5, '2 in 2025 + 2 + 1 in 2026');
  assert.equal(rec.reviewTotal, 3, 'the review keeps the year only');
  assert.equal(model.draws.wins, 3);
  assert.equal(rec.excludedWins, 2);
  assert.deepEqual(rec.excluded.map(entry => [entry.date, entry.wins, Object.keys(entry.types)[0]]), [['2025-12-14', 1, '当選'], ['2025-12-14', 1, '当選']]);
  assert.ok(rec.excluded.every(entry => entry.reason.includes('年份範圍外')));
  assert.equal(rec.balanced, true);
  // Same function, same rows: the center's number for the year's rows equals the review's.
  const { projectStatisticGroups } = await import('../src/services/statistics.mjs');
  const rows = projectStatisticGroups(data).projectedAll.map(group => group.row).filter(row => String(row.eventDate).startsWith('2026'));
  assert.equal(stats.calculateSpecialWinsForRows(data, rows, { todayJapan: TODAY }).total, model.draws.wins);
  assert.deepEqual(model.signs.map(sign => [sign.date, sign.type, sign.count]), [['2026-03-01', '色紙サイン', 2], ['2026-05-01', '私物サイン', 1]]);
});

test('簽名收藏 is one row per person with her wins added up; the picker stays per signature', async () => {
  const api = await load();
  const model = api.buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', benefit: '私物サイン', ticketComposition: win('当選', 1) }),
    lot({ eventDate: '2026-03-01', benefit: '色紙サイン', ticketComposition: win('当選', 1) }),
    lot({ eventDate: '2026-04-01', benefit: '私物サイン', ticketComposition: win('当選', 1) }),
    lot({ eventDate: '2026-01-15', memberId: 'm:b', benefit: '色紙サイン', ticketComposition: win('当選', 2) }),
    lot({ eventDate: '2026-05-01', memberId: 'm:b', benefit: '私物サイン', ticketComposition: win('当選', 1) }),
  ]), { todayJapan: TODAY });
  const { total, byPerson, entries } = api.signCollection(model);
  assert.equal(byPerson.length, 2, 'two people, not five rows');
  assert.deepEqual(byPerson.map(person => [person.memberId, person.count]), [['m:b', 3], ['m:a', 3]], 'most first; a tie goes to whoever appeared first (m:b on 1/15)');
  assert.equal(byPerson.reduce((sum, person) => sum + person.count, 0), total, 'the rows add up to the page total');
  assert.ok(entries.length > byPerson.length, 'the keepsake picker still lists each signature on its own');
  assert.equal(api.treasureChoices(model).length, entries.length);
});
