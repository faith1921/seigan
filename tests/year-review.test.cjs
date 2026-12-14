const test = require('node:test');
const assert = require('node:assert/strict');

// Synthetic data only (AGENTS.md): invented members, venues and quantities.
const TODAY = '2026-12-11';
const members = [
  { id: 'm:a', name: '星野あかり' }, { id: 'm:b', name: '月島ひかる' },
  { id: 'm:c', name: '花園みどり' }, { id: 'm:d', name: '雪村しずく' },
];
let seq = 0;
const lot = (extra = {}) => ({
  id: `ticket:${++seq}`, eventId: `ev:${extra.eventDate || 'x'}:${extra.format || 'physical'}`, eventDate: '2026-03-01',
  dateConfidence: 'confirmed', memberId: 'm:a', part: 1, format: 'physical', activityType: 'talk',
  wonQuantity: null, ownedQuantity: 2, attendedQuantity: null, remainingQuantity: null,
  participationStatus: 'unknown', paymentStatus: 'unknown', benefit: '', ticketComposition: [],
  source: { kind: 'withlive_physical', batchId: 'batch:1' }, deletedAt: null, userEdits: {}, ...extra,
});
const shopLot = extra => lot({ source: { kind: 'official_shop_details', batchId: 'batch:shop' }, ownedQuantity: null, wonQuantity: 2, ...extra });
const snapshot = (ticketLots, extra = {}) => ({
  ticketLots, members, events: [
    { id: 'ev:venue', name: '個別お話し会', date: '2026-03-01', venue: '幕張メッセ', format: 'physical' },
  ], applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: null, importBatches: [], ...extra,
});
const load = async () => {
  const build = await import('../src/services/year-review/build.mjs');
  const race = await import('../src/services/year-review/race-series.mjs');
  const stats = await import('../src/services/statistics.mjs');
  return { ...build, ...race, ...stats };
};

test('Shop wins and the WithLIVE ticket for the same slot count once; the audit shows the raw double count', async () => {
  const { buildYearReview } = await load();
  const data = snapshot([shopLot({ id: 'ticket:shop', wonQuantity: 5 }), lot({ id: 'ticket:live', ownedQuantity: 5 })]);
  const model = buildYearReview(data, { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 5);
  assert.equal(model.audit.rawLotQuantity, 10);
  assert.equal(model.audit.mergedGroups.length, 1);
  assert.deepEqual(model.audit.mergedGroups[0].lotIds.sort(), ['ticket:live', 'ticket:shop']);
});

test('statistics projection refactor keeps calculateStatistics identical for the same data', async () => {
  const { calculateStatistics, projectStatisticGroups } = await load();
  const data = snapshot([shopLot({ id: 'ticket:s', wonQuantity: 3 }), lot({ id: 'ticket:l', ownedQuantity: 3 }), lot({ memberId: 'm:b', ownedQuantity: 4 })]);
  assert.equal(calculateStatistics(data).summary.ownedQuantity, 7);
  assert.equal(projectStatisticGroups(data).projectedAll.length, 2);
});

test('basis: attended when known, owned when unknown, unattended and cancelled not counted', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ ownedQuantity: 4, attendedQuantity: 3, participationStatus: 'partial' }),
    lot({ eventDate: '2026-03-02', ownedQuantity: 2 }),
    lot({ eventDate: '2026-03-03', ownedQuantity: 6, attendedQuantity: 0, participationStatus: 'unattended' }),
    shopLot({ eventDate: '2026-03-04', wonQuantity: 9, paymentStatus: 'cancelled' }),
    lot({ eventDate: '2026-03-05', ownedQuantity: 9, deletedAt: '2026-04-01' }),
  ]), { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 5);
  assert.deepEqual(model.audit.basisTotals, { attended: 3, owned: 2, 'transfer-holding': 0, unattended: 6 });
});

test('only 2026 dates up to today count; upcoming schedule never appears', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2025-12-30', ownedQuantity: 7 }),
    lot({ eventDate: '2026-12-10', ownedQuantity: 1 }),
    lot({ eventDate: '2026-12-26', ownedQuantity: 4, memberId: 'm:b' }),
    lot({ eventDate: '2027-01-31', ownedQuantity: 3, memberId: 'm:c' }),
  ]), { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 1);
  assert.equal('future' in model, false);
  assert.deepEqual(model.members.map(member => member.id), ['m:a'], 'members only booked for later are not listed');
  assert.deepEqual([model.days.map(day => day.date), model.slots.map(slot => slot.date)], [['2026-12-10'], ['2026-12-10']]);
  assert.equal(model.members[0].priorYearCount, 7, 'pre-2026 history is known for this member');
});

test('an undated row uses its import date in Japan, is marked, and is never the biggest day', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: null, eventId: 'ev:nodate', ownedQuantity: 20, source: { kind: 'withlive_online', batchId: 'batch:late' } }),
    lot({ eventDate: '2026-02-01', ownedQuantity: 3 }),
    lot({ eventDate: null, eventId: 'ev:nobatch', ownedQuantity: 9, source: { kind: 'withlive_online' } }),
  ], { importBatches: [{ id: 'batch:late', createdAt: '2026-05-31T16:30:00Z' }] }), { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 23);
  assert.equal(model.coverage.importedDateTickets, 20);
  assert.equal(model.coverage.undatedExcludedRows, 1);
  assert.equal(model.days.find(day => day.date === '2026-06-01').dateBasis, 'imported');
  assert.equal(model.biggestDay.date, '2026-02-01');
});

test('a transfer moves the holding to the receiving member', async () => {
  const { buildYearReview } = await load();
  const source = lot({ id: 'ticket:src', eventDate: '2026-04-01', ownedQuantity: 5, part: 2 });
  const model = buildYearReview(snapshot([source], {
    transfers: [{ id: 't1', sourceLotId: 'ticket:src', fromMemberId: 'm:a', fromPart: 2, toMemberId: 'm:b', toPart: 3, quantity: 2, eventDate: '2026-04-01', eventId: source.eventId }],
  }), { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 5);
  assert.deepEqual(model.members.map(member => [member.name, member.count]), [['星野あかり', 3], ['月島ひかる', 2]]);
  assert.equal(model.audit.transferRows.length, 1);
});

test('members: ranking, share, halves; colours are stable and overridable', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', ownedQuantity: 10, benefit: '私物サイン' }),
    lot({ eventDate: '2026-08-01', ownedQuantity: 2, benefit: '色紙サイン' }),
    lot({ eventDate: '2026-08-01', memberId: 'm:b', ownedQuantity: 8, benefit: 'サインA', part: 2 }),
  ]), { todayJapan: TODAY, memberStyles: { 'm:b': { color: '#123456' } } });
  const [a, b] = model.members;
  assert.equal(a.name, '星野あかり'); assert.equal(a.count, 12); assert.equal(a.share, 0.6);
  assert.equal(a.h1, 10); assert.equal(a.h2, 2); assert.equal(a.initial, '星');
  assert.match(a.color, /^#[0-9a-f]{6}$/);
  assert.notEqual(a.color, b.color);
  assert.equal(b.color, '#123456');
  assert.equal(a.priorYearCount, null, 'no pre-2026 data: "first seen" cannot be claimed');
});

test('biggest day: parts and members', async () => {
  const { buildYearReview } = await load();
  const day = extra => lot({ eventDate: '2026-07-20', ...extra });
  const model = buildYearReview(snapshot([
    day({ part: 1, ownedQuantity: 8 }), day({ part: 2, ownedQuantity: 3 }), day({ part: 2, memberId: 'm:b', ownedQuantity: 4 }),
    lot({ eventDate: '2026-07-21', ownedQuantity: 7, part: 1 }),
  ]), { todayJapan: TODAY });
  assert.equal(model.biggestDay.date, '2026-07-20');
  assert.equal(model.biggestDay.count, 15);
  assert.equal(model.biggestDay.partCount, 2);
});

test('campaigns join consecutive days and collapse long gaps', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-03-01' }), lot({ eventDate: '2026-03-02' }),
    lot({ eventDate: '2026-05-10', format: 'online', eventId: 'ev:online' }),
    lot({ eventDate: '2026-05-12' }),
  ]), { todayJapan: TODAY });
  assert.deepEqual(model.campaigns.map(c => [c.from, c.to, c.days, c.gapBeforeDays, c.collapsedGap]), [
    ['2026-03-01', '2026-03-02', 2, null, false],
    ['2026-05-10', '2026-05-10', 1, 68, true],
    ['2026-05-12', '2026-05-12', 1, 1, false],
  ]);
  assert.deepEqual(model.race.gaps, [{ from: '2026-03-02', to: '2026-05-10', days: 68 }], 'race and campaigns both count days with no records');
});

test('part persona is weighted by tickets: all-day, finale, early bird, free', async () => {
  const { buildYearReview } = await load();
  const parts = lots => buildYearReview(snapshot(lots), { todayJapan: TODAY }).parts;
  // One six-part marathon outweighs several small one-part days.
  const marathon = [1, 2, 3, 4, 5, 6].map(part => lot({ eventDate: '2026-06-21', part, ownedQuantity: 10 }));
  const small = ['2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01'].map(eventDate => lot({ eventDate, part: 3, ownedQuantity: 5 }));
  const heavy = parts([...marathon, ...small]);
  assert.equal(heavy.persona, 'allday');
  assert.equal(heavy.ratios.allDayShare, 0.75);
  assert.equal(parts([lot({ part: 3, ownedQuantity: 1 }), lot({ part: 5, ownedQuantity: 4 })]).persona, 'finale');
  assert.equal(parts([lot({ part: 1, ownedQuantity: 4 }), lot({ part: 3, ownedQuantity: 1 }), lot({ part: 5, ownedQuantity: 1 }),
    lot({ eventDate: '2026-04-01', part: 2, ownedQuantity: 4 }), lot({ eventDate: '2026-04-01', part: 3, ownedQuantity: 3 }), lot({ eventDate: '2026-04-01', part: 6, ownedQuantity: 1 })]).persona, 'early');
  assert.equal(parts([lot({ part: 3, ownedQuantity: 3 }), lot({ part: 4, ownedQuantity: 3 }), lot({ part: 5, ownedQuantity: 2 }),
    lot({ eventDate: '2026-04-01', part: 2, ownedQuantity: 1 }), lot({ eventDate: '2026-04-01', part: 4, ownedQuantity: 3 }), lot({ eventDate: '2026-04-01', part: 6, ownedQuantity: 1 })]).persona, 'free');
});

test('free part persona is only a model value; no persona page exists', async () => {
  const { buildYearReview } = await load();
  const free = buildYearReview(snapshot([
    lot({ part: 3, ownedQuantity: 10 }), lot({ part: 4, ownedQuantity: 10 }), lot({ part: 5, ownedQuantity: 10 }),
  ]), { todayJapan: TODAY });
  assert.equal(free.parts.persona, 'free');
});

test('part persona counts finale only from day maximum part 4+, and early wins an equal ratio', async () => {
  const { buildYearReview } = await load();
  const parts = lots => buildYearReview(snapshot(lots), { todayJapan: TODAY }).parts;
  const firstTwo = parts([lot({ part: 1, ownedQuantity: 5 }), lot({ part: 2, ownedQuantity: 5 })]);
  const firstOnly = parts([lot({ part: 1, ownedQuantity: 10 })]);
  assert.equal(firstTwo.evidence.finaleTickets, 0);
  assert.equal(firstOnly.evidence.finaleTickets, 0);
  assert.notEqual(firstTwo.persona, 'finale');
  assert.notEqual(firstOnly.persona, 'finale');
  const tie = parts([lot({ part: 1, ownedQuantity: 4 }), lot({ part: 5, ownedQuantity: 4 })]);
  assert.equal(tie.ratios.earlyShare, tie.ratios.finaleShare);
  assert.equal(tie.persona, 'early');
});

test('場 means consecutive days', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-14' }), lot({ eventDate: '2026-02-15', memberId: 'm:b' }), lot({ eventDate: '2026-02-17' }),
  ]), { todayJapan: TODAY });
  assert.deepEqual(model.campaigns.map(item => [item.from, item.to]), [['2026-02-14', '2026-02-15'], ['2026-02-17', '2026-02-17']]);
});

test('簽名收藏 lists only signatures actually won, and always matches the luck page', async () => {
  const { buildYearReview } = await load();
  const { signCollection } = await import('../src/services/year-review/picks.mjs');
  const won = (eventDate, memberId, benefit, type, quantity, extra = {}) =>
    lot({ eventDate, memberId, benefit, ownedQuantity: 20, ticketComposition: [{ type, quantity }], eventId: `e:${eventDate}:${benefit}:${memberId}`, part: ++seq % 7 + 1, ...extra });
  const model = buildYearReview(snapshot([
    // 私物 2, 色紙 4, サインA 3, サインB 0 = 9
    won('2026-02-01', 'm:a', '私物サイン', '当選', 2),
    won('2026-03-01', 'm:b', '色紙サイン', '当選', 2), won('2026-03-02', 'm:c', '色紙サイン', '当選', 1), won('2026-03-03', 'm:a', '色紙サイン', '当選', 1),
    won('2026-04-01', 'm:d', 'お話し会', 'サインA', 1), won('2026-04-02', 'm:a', 'お話し会', 'サインA', 1), won('2026-04-03', 'm:b', 'お話し会', 'サインA', 1),
    // holding signature-draw tickets without winning is not a signature
    lot({ eventDate: '2026-05-01', benefit: '色紙サイン', ownedQuantity: 200, ticketComposition: [{ type: '抽選済み', quantity: 200 }] }),
    // no composition at all: not recorded, not guessed
    lot({ eventDate: '2026-06-01', benefit: '私物サイン', ownedQuantity: 50 }),
  ]), { todayJapan: TODAY });
  const signs = signCollection(model);
  assert.deepEqual(signs.byType, { 私物サイン: 2, 色紙サイン: 4, サインA: 3 });
  assert.equal(signs.total, 9);
  assert.equal(model.draws.wins, 9);
  assert.equal(signs.entries.length, 7);
  assert.equal(signs.entries[0].count, 2, 'same-day, member and type appear once with a count');
  assert.equal(model.signsUnrecordedRows, 1);
});

test('a same-day signature row shows the combined count', async () => {
  const { buildYearReview } = await load();
  const { signCollection } = await import('../src/services/year-review/picks.mjs');
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-03-01', part: 1, benefit: '色紙サイン', ownedQuantity: 30, ticketComposition: [{ type: '当選', quantity: 1 }] }),
    lot({ eventDate: '2026-03-01', part: 2, benefit: '色紙サイン', ownedQuantity: 30, ticketComposition: [{ type: '当選', quantity: 2 }] }),
  ]), { todayJapan: TODAY });
  const signs = signCollection(model);
  assert.deepEqual([signs.total, signs.entries], [3, [{ memberId: 'm:a', type: '色紙サイン', date: '2026-03-01', count: 3 }]]);
});

test('跑步達人: six records, tie-breaks, part-less rows', async () => {
  const { buildYearReview } = await load();
  const row = (eventDate, part, memberId, ownedQuantity) => lot({ eventDate, part, memberId, ownedQuantity });
  const five = ['m:a', 'm:b', 'm:c', 'm:d', 'm:e'];
  const model = buildYearReview(snapshot([
    // 06-20 part 2: five people, 9 tickets.  06-21 part 2: five people, 14 tickets (wins the tie on tickets).
    ...five.map((id, i) => row('2026-06-20', 2, id, i ? 2 : 1)),
    ...five.map((id, i) => row('2026-06-21', 2, id, i ? 1 : 10)),
    row('2026-06-21', 1, 'm:a', 1), row('2026-06-21', 3, 'm:a', 1),
    // 11-21: m:b in three parts, same part count as m:a on 06-21.
    row('2026-11-21', 1, 'm:b', 1), row('2026-11-21', 2, 'm:b', 1), row('2026-11-21', 3, 'm:b', 1), row('2026-11-21', 4, 'm:c', 1),
    // No part number: counts for people and days, never for parts.
    row('2026-11-22', null, 'm:f', 1), row('2026-11-22', null, 'm:a', 1),
  ]), { todayJapan: TODAY });
  const r = model.records;
  assert.deepEqual([r.mostPeople.value, r.mostPeople.date, r.mostPeople.tickets], [5, '2026-06-21', 16]);
  assert.deepEqual([r.mostPeopleInPart.value, r.mostPeopleInPart.date, r.mostPeopleInPart.part, r.mostPeopleInPart.tickets], [5, '2026-06-21', 2, 14]);
  assert.deepEqual(r.mostPartsOnePerson.holders.map(h => [h.date, h.memberId, h.parts]), [['2026-06-21', 'm:a', [1, 2, 3]], ['2026-11-21', 'm:b', [1, 2, 3]]]);
  assert.deepEqual([r.mostParts.value, r.mostParts.date], [4, '2026-11-21']);
  assert.deepEqual([r.longestCombo.value, r.longestCombo.date, r.longestCombo.part, r.longestCombo.memberId], [10, '2026-06-21', 2, 'm:a']);
  assert.deepEqual([r.busiest.value, r.busiest.date, r.busiest.people, r.busiest.tickets], [4, '2026-06-21', 5, 16]);
  assert.deepEqual(r.mostDays, { days: 3, totalDays: 4, memberIds: ['m:a', 'm:b', 'm:c'], tied: 3 });
});

test('special draws are counted as wins, separate from tickets, with the longest dry run', async () => {
  const { buildYearReview } = await load();
  const comp = (type, quantity) => [{ type, quantity }];
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', ownedQuantity: 5, ticketComposition: comp('サインA', 2) }),
    lot({ eventDate: '2026-03-01', ownedQuantity: 5, ticketComposition: [] }),
    lot({ eventDate: '2026-04-01', ownedQuantity: 5, ticketComposition: [] }),
    lot({ eventDate: '2026-05-01', memberId: 'm:b', ownedQuantity: 1, ticketComposition: comp('当選', 1) }),
  ]), { todayJapan: TODAY });
  assert.equal(model.totals.tickets, 16);
  assert.equal(model.draws.wins, 3);
  assert.equal(model.draws.luckiestMemberId, 'm:a');
  assert.equal(model.draws.longestDrySlots, 2);
  assert.deepEqual(model.draws.drySpan, { from: '2026-03-01', fromPart: 1, to: '2026-04-01', toPart: 1 });
});

test('drawn slots are distinct date × part; any win in a part breaks the losing streak', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', memberId: 'm:a', part: 1, ticketComposition: [] }),
    lot({ eventDate: '2026-02-01', memberId: 'm:b', part: 1, ticketComposition: [{ type: 'サインA', quantity: 1 }] }),
    lot({ eventDate: '2026-02-02', memberId: 'm:a', part: 1, ticketComposition: [] }),
    lot({ eventDate: '2026-02-02', memberId: 'm:b', part: 1, ticketComposition: [] }),
    lot({ eventDate: '2026-02-03', memberId: 'm:a', part: 2, ticketComposition: [] }),
  ]), { todayJapan: TODAY });
  assert.equal(model.draws.wins, 1);
  assert.equal(model.draws.drawnSlots, 3, 'two rows in the same part count once');
  assert.equal(model.draws.longestDrySlots, 2);
  assert.deepEqual(model.draws.drySpan, { from: '2026-02-02', fromPart: 1, to: '2026-02-03', toPart: 2 });
});

test('dry-span endpoints retain their parts when wins flank a same-day dry segment', async () => {
  const { buildYearReview } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-10-31', part: 1, ticketComposition: [{ type: 'サインA', quantity: 1 }] }),
    lot({ eventDate: '2026-10-31', part: 2, ticketComposition: [] }),
    lot({ eventDate: '2026-11-01', part: 1, ticketComposition: [] }),
    lot({ eventDate: '2026-11-01', part: 2, ticketComposition: [{ type: 'サインB', quantity: 1 }] }),
  ]), { todayJapan: TODAY });
  assert.deepEqual(model.draws.drySpan, { from: '2026-10-31', fromPart: 2, to: '2026-11-01', toPart: 1 });
});

test('pages cut from the review stay cut: no biggest day, glamour, luck, persona or merged records page', async () => {
  const { buildYearReview } = await load();
  const { availablePages, PAGES } = await import('../src/ui/year-review/slides.mjs');
  const lots = Array.from({ length: 24 }, (_, i) => lot({
    eventDate: `2026-01-${String(i + 1).padStart(2, '0')}`, memberId: i % 2 ? 'm:b' : 'm:a', part: 1 + (i % 4), ownedQuantity: 3, ticketComposition: [{ type: '当選', quantity: 1 }],
  }));
  const model = buildYearReview(snapshot(lots), { todayJapan: TODAY });
  const ids = availablePages(model).map(page => page.id);
  for (const gone of ['biggest', 'glamour', 'luck', 'persona', 'records', 'oshi']) {
    assert.equal(PAGES.some(page => page.id === gone), false, `${gone} is not a page`);
    assert.equal(ids.includes(gone), false);
  }
});

test('every page is exportable: no page is marked noExport (#028); the live pages are the posting cards', async () => {
  const { buildYearReview } = await load();
  const { PAGES } = await import('../src/ui/year-review/slides.mjs');
  const noExport = PAGES.filter(page => page.noExport).map(page => page.id).sort();
  assert.deepEqual(noExport, []);
  const live = PAGES.filter(page => page.live).map(page => page.id).sort();
  assert.deepEqual(live, ['best', 'duel', 'lastday', 'newface', 'nextyear', 'qa', 'share']);
  assert.equal(typeof PAGES.find(page => page.id === 'signs').renderExport, 'function');
  assert.ok(buildYearReview);
});

test('race: cumulative series per member, leader change and top-3 events, slow finish', async () => {
  const { buildYearReview, buildRaceTimeline, valuesAt } = await load();
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-01-10', ownedQuantity: 5 }),
    lot({ eventDate: '2026-01-10', memberId: 'm:b', ownedQuantity: 2 }),
    lot({ eventDate: '2026-06-01', memberId: 'm:b', ownedQuantity: 6 }),
    lot({ eventDate: '2026-06-02', memberId: 'm:c', ownedQuantity: 1 }),
    lot({ eventDate: '2026-06-03', memberId: 'm:d', ownedQuantity: 2 }),
  ]), { todayJapan: TODAY });
  assert.deepEqual(model.race.series['m:b'], [2, 8, 8, 8]);
  assert.deepEqual(model.race.gaps.map(gap => gap.days), [141]);
  const timeline = buildRaceTimeline(model.race);
  assert.deepEqual(timeline.steps[1].events.find(event => event.type === 'leader-change'), { type: 'leader-change', from: 'm:a', to: 'm:b' });
  assert.ok(timeline.steps[2].events.some(event => event.type === 'enter-top3' && event.memberId === 'm:c'));
  assert.equal(timeline.champion, 'm:b');
  assert.ok(timeline.steps.at(-1).slowMotion && timeline.steps.at(-1).durationMs > timeline.steps[0].durationMs);
  assert.equal(valuesAt(timeline, timeline.totalMs).values['m:b'], 8);
  assert.equal(valuesAt(timeline, 0).values['m:a'], 5, 'the race opens on the first date\'s bars, not on an empty chart');
});

test('race sprint eligibility uses the gap before the last two activity dates', async () => {
  const { hasCloseFinish } = await load();
  const dates = ['1', '2', '3', '4'].map(day => `2026-01-0${day}`);
  assert.equal(hasCloseFinish({ dates, series: { a: [100, 100, 200, 300], b: [90, 95, 199, 250] } }), true,
    'a 5% gap entering the final two days stays a sprint even if the final gap widens');
  assert.equal(hasCloseFinish({ dates, series: { a: [100, 100, 200, 300], b: [60, 60, 180, 295] } }), false,
    'a 40% gap entering the final two days is not a sprint even if the final totals become close');
  assert.equal(hasCloseFinish({ dates: dates.slice(0, 3), series: { a: [100, 200, 300], b: [85, 250, 299] } }), true, '15% is included at entry');
  assert.equal(hasCloseFinish({ dates: dates.slice(0, 3), series: { a: [100, 200, 300], b: [84, 250, 299] } }), false, 'more than 15% is excluded at entry');
  assert.equal(hasCloseFinish({ dates: dates.slice(0, 2), series: { a: [100, 200], b: [100, 200] } }), false, 'fewer than three activity days has no pre-sprint comparison');
  assert.equal(hasCloseFinish({ dates: dates.slice(0, 3), series: { a: [100, 200, 300] } }), false, 'a one-person race has no sprint');
});

test('audit route only matches the explicit audit hash', async () => {
  const { auditYearFromHash } = await import('../src/ui/year-review/audit.mjs');
  assert.equal(auditYearFromHash('#review/2026?audit'), 2026);
  assert.equal(auditYearFromHash('#review/2026/audit'), 2026);
  assert.equal(auditYearFromHash('#review/2026'), null);
  assert.equal(auditYearFromHash('#statistics'), null);
});

test('pages: thin data skips pages; changes name a riser and newcomers, never anyone who dropped off', async () => {
  const { buildYearReview } = await load();
  const { yearChanges } = await import('../src/services/year-review/picks.mjs');
  const { availablePages } = await import('../src/ui/year-review/slides.mjs');
  const single = buildYearReview(snapshot([lot({ ownedQuantity: 2, format: 'unknown', part: null })]), { todayJapan: TODAY });
  assert.deepEqual(availablePages(single).map(page => page.id), ['cover', 'campaigns', 'share', 'months']);
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', ownedQuantity: 9, part: 1 }),
    lot({ eventDate: '2026-02-01', memberId: 'm:b', ownedQuantity: 1 }),
    lot({ eventDate: '2026-08-01', memberId: 'm:b', ownedQuantity: 12 }),
    lot({ eventDate: '2026-09-01', memberId: 'm:c', ownedQuantity: 2 }),
  ]), { todayJapan: TODAY });
  const changes = yearChanges(model);
  assert.equal(changes.riser.id, 'm:b');
  assert.equal('fader' in changes, false);
  const { firstAppearances } = await import('../src/services/year-review/picks.mjs');
  const first = firstAppearances(model);
  assert.deepEqual(first.members.map(item => [item.member.id, item.month]), [['m:c', 9]], 'newcomers keep their first month');
  assert.equal(first.subtitleKey, 'newface.subtitleFirstSeen', 'no earlier history: the honest wording');
  assert.equal(availablePages(model).some(page => page.id === 'oshi'), false, '本命揭曉 is gone');
  assert.equal(availablePages(model).some(page => page.id === 'signs'), false, 'no wins, no signature page');
});

test('year changes uses the 10-or-5% riser threshold', async () => {
  const { buildYearReview } = await load();
  const { yearChanges } = await import('../src/services/year-review/picks.mjs');
  const model = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', memberId: 'm:a', ownedQuantity: 30 }),
    lot({ eventDate: '2026-02-01', memberId: 'm:b', ownedQuantity: 1 }),
    lot({ eventDate: '2026-07-01', memberId: 'm:b', ownedQuantity: 20 }),
    lot({ eventDate: '2026-08-01', memberId: 'm:c', ownedQuantity: 15 }),
  ]), { todayJapan: TODAY });
  const changes = yearChanges(model);
  assert.equal(changes.riser.id, 'm:b');
  assert.equal('newcomers' in changes, false, 'newcomers moved to their own card');
  const small = buildYearReview(snapshot([
    lot({ eventDate: '2026-02-01', ownedQuantity: 10, memberId: 'm:b' }),
    lot({ eventDate: '2026-07-01', ownedQuantity: 19, memberId: 'm:b' }),
  ]), { todayJapan: TODAY });
  assert.equal(yearChanges(small).riser, null, 'nine extra tickets is below the minimum ten');
});

test('video export is only offered when the browser can actually record a canvas', async () => {
  const { supportedVideoType } = await import('../src/ui/year-review/race.mjs');
  assert.equal(supportedVideoType({}), '');
  const canvas = { prototype: { captureStream() {} } };
  assert.equal(supportedVideoType({ MediaRecorder: { isTypeSupported: type => type === 'video/webm' }, HTMLCanvasElement: canvas }), 'video/webm');
  assert.equal(supportedVideoType({ MediaRecorder: { isTypeSupported: () => true }, HTMLCanvasElement: { prototype: {} } }), '');
});

test('every sentence lives in wording.mjs: review modules contain no display text of their own', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const files = ['ui/year-review/slides.mjs', 'ui/year-review/duel.mjs', 'ui/year-review/race.mjs', 'ui/year-review/shell.mjs', 'ui/year-review/export.mjs', 'ui/year-review/svg.mjs', 'services/year-review/picks.mjs', 'services/year-review/showdown.mjs'];
  const allowed = /^(サインA|サインB|星願_)/;   // data values and the download file prefix
  for (const file of files) {
    const code = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const literals = [...code.matchAll(/'([^'\n]*)'|`([^`]*)`/g)].map(match => (match[1] ?? match[2]).replace(/\$\{[^}]*\}/g, ''))
      .filter(value => /[\u3040-\u30ff\u4e00-\u9fff]/.test(value) && !allowed.test(value) && !/^(ui|services)\//.test(value));
    assert.deepEqual(literals, [], file);
  }
});

test('the running-around record is called 部內換隊列 below six and 趕場王 from six', async () => {
  const { buildYearReview } = await load();
  const { queueRecordName } = await import('../src/services/year-review/picks.mjs');
  const modelFor = target => {
    const lots = [];
    const groups = target === 5 ? [[1, ['m:a', 'm:b', 'm:c']], [2, ['m:a', 'm:b']], [3, ['m:a', 'm:b', 'm:c']]]
      : [[1, ['m:a', 'm:b', 'm:c', 'm:d']], [2, ['m:a', 'm:b']], [3, ['m:a', 'm:b', 'm:c']]];
    for (const [part, ids] of groups) for (const memberId of ids) lots.push(lot({ eventDate: '2026-06-21', part, memberId, ownedQuantity: 1 }));
    return buildYearReview(snapshot(lots), { todayJapan: TODAY });
  };
  assert.equal(queueRecordName(modelFor(5).records.busiest.value), '部內換隊列');
  assert.equal(queueRecordName(modelFor(6).records.busiest.value), '趕場王');
});

test('default colours never repeat within a review; hand-picked ones are left alone', async () => {
  const { assignColors, colorDistance } = await import('../src/services/year-review/colors.mjs');
  const { memberIdFor } = await import('../src/domain/model.mjs');
  const list = n => Array.from({ length: n }, (_, i) => ({ id: `member::${i}` }));
  for (const size of [2, 18, 49, 80]) {
    const colors = assignColors(list(size)).map(member => member.color);
    assert.equal(new Set(colors).size, size, `${size} members get ${size} colours`);
  }
  // The pair that collided on real data.
  const pair = assignColors([{ id: memberIdFor('長友彩海') }, { id: memberIdFor('佐藤綺星') }]);
  assert.ok(colorDistance(pair[0].color, pair[1].color) >= 170, 'champion and runner-up are clearly different');
  assert.deepEqual(assignColors(list(18)).map(m => m.color), assignColors(list(18)).map(m => m.color), 'stable');
  const picked = assignColors(list(3), { 'member::1': { color: '#ff4f9a' }, 'member::2': { color: '#ff4f9a' } });
  assert.deepEqual([picked[1].color, picked[2].color], ['#ff4f9a', '#ff4f9a'], 'manual collisions are the user\'s choice');
  assert.notEqual(picked[0].color, '#ff4f9a', 'automatic colours stay away from manual ones');
});

test('official photos: every table entry is a bundled 400px file, names match across spaces and kanji variants', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { MEMBER_PHOTOS } = await import('../src/ui/year-review/photo-manifest.mjs');
  const { officialPhotoPath, photoKey } = await import('../src/ui/year-review/photos.mjs');
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  const names = Object.keys(MEMBER_PHOTOS);
  assert.ok(names.length >= 49);
  assert.equal(new Set(names.map(photoKey)).size, names.length, 'no two members share a lookup key');
  let bytes = 0;
  for (const name of names) {
    const file = path.join(__dirname, '..', 'assets/members', MEMBER_PHOTOS[name]);
    bytes += fs.statSync(file).size;
    assert.match(MEMBER_PHOTOS[name], /^[0-9]+\.jpg$/);
    assert.equal(isPublicSitePath(officialPhotoPath(name)), true, name);
  }
  assert.ok(bytes < 4 * 1024 * 1024, `all photos together stay small (${bytes})`);
  // #023: three official photos supplied by the owner (not on the current official page, so their file ids are local).
  for (const name of ['白鳥沙怜', '向井地美音', '大盛真歩']) {
    assert.ok(officialPhotoPath(name), name);
    const buffer = fs.readFileSync(path.join(__dirname, '..', 'assets/members', path.basename(officialPhotoPath(name))));
    assert.deepEqual([buffer[0], buffer[1]], [0xff, 0xd8], `${name} is a JPEG`);
    let offset = 2; let size = null;
    while (offset < buffer.length) { const marker = buffer[offset + 1]; if (marker >= 0xc0 && marker <= 0xc3) { size = [buffer.readUInt16BE(offset + 7), buffer.readUInt16BE(offset + 5)]; break; } offset += 2 + buffer.readUInt16BE(offset + 2); }
    assert.deepEqual(size, [400, 400], `${name} is 400×400`);
  }
  for (const [written, official] of [['山﨑空', '山﨑 空'], ['山崎 空', '山﨑 空'], ['森川優', '森川 優'], ['高橋彩音', '髙橋 彩音'], ['渡辺　葵心', '渡邉 葵心']]) {
    assert.equal(officialPhotoPath(written), officialPhotoPath(official), written);
    assert.ok(officialPhotoPath(written), written);
  }
  assert.equal(officialPhotoPath('星野あかり'), null);
  for (const blocked of ['/assets/members/../../AGENTS.md', '/assets/members/a.jpg', '/assets/members/1.png', '/assets/members/', '/assets/other/1.jpg']) {
    assert.equal(isPublicSitePath(blocked), false, blocked);
  }
});

test('the ending follows the gap between first and second and never claims a close win otherwise', async () => {
  const { buildYearReview } = await load();
  const { verdict } = await import('../src/services/year-review/showdown.mjs');
  const of = (...counts) => verdict(buildYearReview(snapshot(counts.map((ownedQuantity, i) => lot({ memberId: ['m:a', 'm:b', 'm:c'][i], ownedQuantity }))), { todayJapan: TODAY }));
  assert.equal(of(108, 93), '今年的修羅場，星野あかり險勝。');
  assert.equal(of(100, 85), '今年的修羅場，星野あかり險勝。', '15% is still close');
  assert.equal(of(100, 80), '今年的修羅場，早早就分出勝負了。');
  assert.equal(of(100, 65), '今年沒有修羅場，只有星野あかり。', '35% and above');
  assert.match(of(50, 50), /^今年的修羅場，(星野あかり和月島ひかる|月島ひかる和星野あかり)打成平手。$/);
  assert.equal(of(50, 50, 50), '今年的修羅場，3 個人打成平手。');
  assert.equal(of(10, 9), '今年的第一名是星野あかり。', 'under 20, use a plain sentence');
  assert.equal(of(19), '今年的第一名是星野あかり。', 'single-person winner under 20 is also plain');

  const { showdownOf } = await import('../src/services/year-review/showdown.mjs');
  const tie = buildYearReview(snapshot(['m:a', 'm:b', 'm:c', 'm:d'].flatMap(memberId => [
    lot({ memberId, eventDate: '2026-03-01', ownedQuantity: 10 }),
    lot({ memberId, eventDate: '2026-04-01', ownedQuantity: 10 }),
  ])), { todayJapan: TODAY });
  assert.equal(verdict(tie), '今年的修羅場，前三位同分，還有 1 人同分。');
  assert.equal(showdownOf(tie).contenders.length, 3, 'the page shows at most three tied members');
});

test('至高無上的單推 needs 30 tickets and 90% (or a single member), and never rounds up to 100', async () => {
  const { buildYearReview } = await load();
  const { supremeOf, isSupreme, showdownOf } = await import('../src/services/year-review/showdown.mjs');
  const of = (first, rest = 0) => buildYearReview(snapshot([lot({ ownedQuantity: first }), ...(rest ? [lot({ memberId: 'm:b', ownedQuantity: rest })] : [])]), { todayJapan: TODAY });
  assert.deepEqual([of(29), of(30), of(5)].map(isSupreme), [false, true, false]);
  assert.deepEqual([of(90, 10), of(89, 11)].map(isSupreme), [true, false]);
  assert.equal(supremeOf(of(200)).purity, 100);
  assert.equal(supremeOf(of(200)).line, '其他成員的隊列長什麼樣，你不知道。');
  const nearly = supremeOf(of(999, 1));
  assert.deepEqual([nearly.purity, nearly.pure, nearly.line], [99, false, '其餘 1，分給了其他成員。']);
  assert.equal(showdownOf(of(90, 10)), null, 'the showdown is replaced');
});

test('修羅場: lead changes, key moments, daily wins, meetings and play styles', async () => {
  const { buildYearReview } = await load();
  const { showdownOf } = await import('../src/services/year-review/showdown.mjs');
  const day = (eventDate, a, b, c) => [a, b, c].flatMap((ownedQuantity, i) => (ownedQuantity ? [lot({ eventDate, memberId: ['m:a', 'm:b', 'm:c'][i], ownedQuantity, part: 1 })] : []));
  const data = showdownOf(buildYearReview(snapshot([
    ...day('2026-01-10', 0, 0, 9), ...day('2026-02-10', 10, 14, 0), ...day('2026-03-10', 5, 12, 0),
    ...day('2026-04-10', 30, 2, 1), ...day('2026-05-10', 6, 5, 23),
  ]), { todayJapan: TODAY }));
  const [a, b, c] = data.contenders;
  assert.deepEqual([a.count, b.count, c.count], [51, 33, 33]);
  assert.deepEqual(data.changes.map(change => change.date), ['2026-02-10', '2026-04-10']);
  const moment = key => data.moments.find(item => item.key === key)?.value;
  assert.equal(moment('deficit'), '3/10 落後 11（15 vs 26）');
  assert.equal(moment('swing'), `4/10 ${a.name} 30，另兩人 1、2`);   // rivals in ranking order
  assert.deepEqual(data.moments.map(item => item.key), ['deficit', 'swing', 'overtake'], 'three blocks; the closest day stays on the check page');
  assert.match(moment('overtake'), /^4\/10 /);
  assert.deepEqual([a.wins, a.days, a.bestDay.count], [1, 4, 30]);
  assert.equal(a.style.label, '逆轉型');
  assert.equal(data.meetings, 2);
});

test('play styles call 100% attendance 全勤型 and 85%–under 100% 安定型', async () => {
  const { buildYearReview } = await load();
  const { showdownOf } = await import('../src/services/year-review/showdown.mjs');
  const full = [];
  full.push(lot({ eventDate: '2026-01-01', memberId: 'm:a', ownedQuantity: 9 }), lot({ eventDate: '2026-01-01', memberId: 'm:b', ownedQuantity: 18 }));
  for (let day = 2; day <= 5; day += 1) full.push(lot({ eventDate: `2026-01-0${day}`, memberId: 'm:a', ownedQuantity: 9 }), lot({ eventDate: `2026-01-0${day}`, memberId: 'm:b', ownedQuantity: 1 }));
  const fullModel = buildYearReview(snapshot(full), { todayJapan: TODAY });
  assert.equal(showdownOf(fullModel).contenders[0].style.label, '全勤型');

  const steady = [];
  for (let day = 1; day <= 20; day += 1) {
    const eventDate = `2026-01-${String(day).padStart(2, '0')}`;
    if (day > 3) steady.push(lot({ eventDate, memberId: 'm:a', ownedQuantity: 2 }));
    else steady.push(lot({ eventDate, memberId: 'm:b', ownedQuantity: 1 }), lot({ eventDate, memberId: 'm:c', ownedQuantity: 1 }));
  }
  const steadyModel = buildYearReview(snapshot(steady), { todayJapan: TODAY });
  const a = showdownOf(steadyModel).contenders.find(item => item.id === 'm:a');
  assert.equal(a.days / steadyModel.race.dates.length, 0.85);
  assert.equal(a.style.label, '安定型');
});

test('records: ties on the main value are decided by 級別加權 (S×10 A×6 B×3 C×1, once per person); the main value still comes first', async () => {
  const { recordsOf } = await import('../src/services/year-review/records.mjs');
  const row = (date, part, name, count = 1) => ({ dateBasis: 'event', date, part, memberId: `m:${name}`, memberName: name, reviewCount: count, id: `${date}|${part}|${name}` });
  // Same-part tie, five people each. Low: S+A+B+C+C = 21 (earlier date, more tickets). High: S+S+A+A... = 10+10+6+3+1 = 30.
  const low = ['小栗有以', '秋山由奈', '川村結衣', '星野あかり', '月島みお'].map(name => row('2026-06-20', 2, name, 3));
  const high = ['佐藤綺星', '伊藤百花', '山内瑞葵', '水島美結', '日向ことり'].map(name => row('2026-09-13', 5, name, 1));
  const tie = recordsOf([...low, ...high]);
  assert.deepEqual([tie.mostPeopleInPart.value, tie.mostPeopleInPart.weight, tie.mostPeopleInPart.date, tie.mostPeopleInPart.part], [5, 30, '2026-09-13', 5], 'higher 加權 wins the tie');
  assert.equal(tie.mostPeopleInPart.tied, 2, 'both parts still reach the value');
  assert.deepEqual(tie.mostPeopleInPart.days, ['2026-06-20', '2026-09-13']);
  // A person counts once however many tickets they have in the part.
  const doubled = recordsOf([...low, row('2026-06-20', 2, '小栗有以', 5), ...high]);
  assert.equal(doubled.mostPeopleInPart.date, '2026-09-13');
  // Main value first: six low-weight people (6 points) still beat five high-weight people (30 points).
  const six = ['星野あかり', '月島みお', '日向ことり', '風間れん', '空野ひな', '森下まい'].map(name => row('2026-03-01', 1, name));
  const main = recordsOf([...six, ...high]);
  assert.deepEqual([main.mostPeopleInPart.value, main.mostPeopleInPart.date, main.mostPeopleInPart.weight], [6, '2026-03-01', 6]);
  // 一日最多人 uses the same order.
  const day = recordsOf([...low, ...high]);
  assert.equal(day.mostPeople.date, '2026-09-13');
  assert.equal(recordsOf([...six, ...high]).mostPeople.date, '2026-03-01');
  // Without any weight difference the old order (tickets, then date) is unchanged.
  const equal = recordsOf(['星野あかり', '月島みお'].map(name => row('2026-01-01', 1, name)).concat(['日向ことり', '風間れん'].map(name => row('2026-02-01', 1, name, 2))));
  assert.equal(equal.mostPeopleInPart.date, '2026-02-01');
});

test('share percentages of a whole partition add up to 100 and never show 0% for a non-empty item (#029)', async () => {
  const { sharePercents, ticketTexts, sharePolicy } = await import('../src/ui/year-review/share-policy.mjs');
  // The reported campaign counts: independent floors gave 10/12/0/12/32/13/17 = 96.
  const counts = [31, 37, 1, 37, 97, 40, 52];
  assert.deepEqual(counts.map(value => Math.floor(value / 295 * 100)), [10, 12, 0, 12, 32, 13, 17], 'the old per-item floor reproduces the report');
  const grouped = sharePercents(counts, 295);
  assert.deepEqual(grouped, [10, 12, 1, 12, 33, 14, 18], "floors 10/12/1/12/32/13/17 (97) plus the 3 leftover points to the largest remainders: 97, 52, 40");
  assert.equal(grouped.reduce((a, b) => a + b, 0), 100);
  assert.equal(Math.min(...grouped), 1, 'the smallest campaign (1 ticket) shows 1%, not 0%');
  const model = { totals: { tickets: 295 } };
  assert.deepEqual(ticketTexts(model, counts, sharePolicy(false)), grouped.map(value => `${value}%`));
  assert.deepEqual(ticketTexts(model, counts, sharePolicy(true)), ['31', '37', '1', '37', '97', '40', '52'], 'opt-in shows the real counts');
  assert.deepEqual(ticketTexts({ totals: { tickets: 20 } }, [10, 10], sharePolicy(false)), ['', ''], 'small samples still publish nothing');
  // Properties over many shapes: sum 100, no 0% for a non-empty item, nothing negative, a largest item never loses to a smaller one.
  let seed = 7; const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let round = 0; round < 300; round += 1) {
    const values = Array.from({ length: 1 + Math.floor(next() * 14) }, () => 1 + Math.floor(next() * next() * 200));
    const total = values.reduce((a, b) => a + b, 0);
    const result = sharePercents(values, total);
    assert.equal(result.reduce((a, b) => a + b, 0), 100, JSON.stringify(values));
    assert.ok(result.every(value => value >= 1), JSON.stringify(values));
    values.forEach((a, i) => values.forEach((b, j) => { if (a > b) assert.ok(result[i] >= result[j], JSON.stringify(values)); }));
  }
  // Only some of the group on the page: the values stay those worked out for the whole group.
  assert.deepEqual(sharePercents([50, 30, 20], 100), [50, 30, 20]);
});

test('the race video: MP4 muxer layout, even sample table, and what counts as a supported browser (#032)', async () => {
  const { muxMp4 } = await import('../src/services/year-review/race-series.mjs');
  const { supportedVideoType, canEncodeFrames, videoFrameCount } = await import('../src/ui/year-review/race.mjs');
  const chunk = (key, size, timestamp) => ({ key, data: Uint8Array.from({ length: size }, (_, i) => (i === 3 ? 1 : 0)), timestamp });
  const chunks = Array.from({ length: 65 }, (_, i) => chunk(i % 30 === 0, 10 + i, Math.round(i * 1e6 / 30)));
  const file = muxMp4({ chunks, description: Uint8Array.from([1, 66, 0, 42, 255, 225, 0, 0, 1, 0, 0]), width: 1080, height: 1920, fps: 30 });
  const view = new DataView(file.buffer);
  const top = []; for (let at = 0; at + 8 <= file.length;) { top.push(String.fromCharCode(...file.slice(at + 4, at + 8))); at += view.getUint32(at); }
  assert.deepEqual(top, ['ftyp', 'moov', 'mdat'], 'moov before mdat, boxes tile the file exactly');
  const text = String.fromCharCode(...file);
  for (const name of ['mvhd', 'tkhd', 'mdhd', 'hdlr', 'vmhd', 'stsd', 'avc1', 'avcC', 'stts', 'stss', 'stsc', 'stsz', 'stco']) assert.ok(text.includes(name), name);
  const at = name => text.indexOf(name) - 4;
  assert.equal(view.getUint32(at('stts') + 12), 1, 'one entry: every frame lasts the same');
  assert.deepEqual([view.getUint32(at('stts') + 16), view.getUint32(at('stts') + 20)], [65, 1000]);
  assert.deepEqual([view.getUint32(at('stss') + 12), view.getUint32(at('stss') + 16), view.getUint32(at('stss') + 20), view.getUint32(at('stss') + 24)], [3, 1, 31, 61], 'key frames are listed 1-based');
  assert.equal(view.getUint32(at('stsz') + 16), 65);
  const dataStart = view.getUint32(at('stco') + 16);
  assert.equal(String.fromCharCode(...file.slice(dataStart - 4, dataStart)), 'mdat', 'chunk offset points just after the mdat header');
  assert.equal(file.length - dataStart, chunks.reduce((sum, item) => sum + item.data.length, 0));
  assert.throws(() => muxMp4({ chunks: [chunk(true, 4, 100), chunk(false, 4, 50)], description: Uint8Array.from([1]), width: 2, height: 2 }), /display order/);
  assert.throws(() => muxMp4({ chunks: [chunk(false, 4, 0)], description: Uint8Array.from([1]), width: 2, height: 2 }), /key frame/);
  assert.throws(() => muxMp4({ chunks, description: new Uint8Array(0), width: 2, height: 2 }), /avcC/);
  // The button is offered when either way of making a video exists; nothing that could make a video before is lost.
  const canvas = { prototype: { captureStream() {} } };
  assert.equal(supportedVideoType({ VideoEncoder() {}, VideoFrame() {} }), 'video/mp4', 'WebCodecs alone is enough');
  assert.equal(supportedVideoType({ MediaRecorder: { isTypeSupported: type => type === 'video/webm' }, HTMLCanvasElement: canvas }), 'video/webm', 'MediaRecorder alone still works');
  assert.equal(supportedVideoType({ MediaRecorder: { isTypeSupported: type => type === 'video/webm' }, HTMLCanvasElement: canvas, VideoEncoder() {}, VideoFrame() {} }), 'video/webm');
  assert.equal(canEncodeFrames({}), false);
  assert.equal(videoFrameCount(1000), Math.ceil(2500 / (1000 / 30)) + 1, 'the race, then the 1.5 s hold, at 30 fps');
});
