'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let calculateStatistics;
test.before(async () => {
  ({ calculateStatistics } = await import('../src/services/statistics.mjs').catch(() => ({})));
});

const snapshot = {
  members: [
    { id: 'member-a', name: '佐藤綺星' },
    { id: 'member-b', name: '山内瑞葵' },
    { id: 'member-c', name: '岡部麟' },
  ],
  events: [],
  applications: [],
  sourceLinks: [],
  deletedRecords: [{ originalId: 'deleted-lot', status: 'active' }],
  ticketLots: [
    {
      id: 'early', eventId: 'event-early', eventDate: '2020-12-31', importedAt: '2026-10-13T08:00:00Z',
      memberId: 'member-a', part: 1, format: 'physical', activityType: 'handshake', source: { kind: 'withlive_physical' },
      wonQuantity: null, ownedQuantity: 5, attendedQuantity: 2, remainingQuantity: 3, participationStatus: 'partial',
    },
    {
      id: 'online', eventId: 'event-online', eventDate: '2021-01-01', importedAt: '2026-10-13T09:00:00Z',
      memberId: 'member-b', part: 1, format: 'online', activityType: 'talk', source: { kind: 'withlive_online' },
      wonQuantity: 3, ownedQuantity: 3, attendedQuantity: 3, remainingQuantity: 0, participationStatus: 'attended',
    },
    {
      id: 'shop-pending', eventId: 'event-shop', eventDate: '2021-01-01', importedAt: '2026-10-13T10:00:00Z',
      memberId: 'member-c', part: 2, format: 'physical', activityType: 'unknown', source: { kind: 'official_shop_details' },
      wonQuantity: 2, ownedQuantity: null, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown',
    },
    {
      id: 'unattended', eventId: 'event-physical', eventDate: '2021-01-02', importedAt: '2026-10-13T11:00:00Z',
      memberId: 'member-b', part: 2, format: 'physical', activityType: 'handshake', source: { kind: 'withlive_physical' },
      wonQuantity: null, ownedQuantity: 4, attendedQuantity: 0, remainingQuantity: 4, participationStatus: 'unattended',
    },
    {
      id: 'unknown-attendance', eventId: 'event-unknown', eventDate: '2021-01-03', importedAt: '2026-10-13T12:00:00Z',
      memberId: 'member-a', part: 2, format: 'online', activityType: 'talk', source: { kind: 'withlive_online' },
      wonQuantity: null, ownedQuantity: 2, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown',
    },
    {
      id: 'deleted-lot', eventId: 'event-deleted', eventDate: '2021-01-04', memberId: 'member-a', part: 3,
      format: 'physical', source: { kind: 'withlive_physical' }, wonQuantity: 99, ownedQuantity: 99,
      attendedQuantity: 99, remainingQuantity: 0, participationStatus: 'attended', deletedAt: '2021-01-05T00:00:00Z',
    },
  ],
};

test('statistics use event dates, retain 2020 history, and distinguish tickets from attended parts', () => {
  assert.equal(typeof calculateStatistics, 'function', 'statistics service must be available');
  const result = calculateStatistics(snapshot);
  assert.deepEqual(result.daily.map(row => row.date), ['2020-12-31', '2021-01-01', '2021-01-02', '2021-01-03']);
  assert.equal(result.summary.wonQuantity, 5);
  assert.equal(result.summary.ownedQuantity, 16);
  assert.equal(result.summary.attendedQuantity, 5);
  assert.equal(result.summary.unattendedQuantity, 7);
  assert.equal(result.summary.pendingConfirmationQuantity, 0);
  assert.equal(result.summary.attendedDays, 2);
  assert.equal(result.summary.attendedMembers, 2);
  assert.equal(result.members.find(row => row.memberId === 'member-a').ownedQuantity, 7);
  assert.deepEqual(result.members.map(row => [row.memberId, row.ownedQuantity]), [
    ['member-b', 7], ['member-a', 7], ['member-c', 2],
  ], 'member totals are ranked by confirmed owned tickets, then name');
  assert.equal(result.members.find(row => row.memberId === 'member-a').participationParts, 1);
  assert.equal(result.daily[0].participationParts, 1, 'five tickets in one attended part count as one part');
  assert.equal(result.daily[0].attendedQuantity, 2);
  assert.equal(result.cumulative[1].wonQuantity, 5);
  assert.equal(result.cumulative[1].attendedQuantity, 5);
  assert.equal(result.monthly.find(row => row.month === '2021-01').ownedQuantity, 11);
  assert.deepEqual(result.memberSeries.map(row => [row.memberId, row.name]), [
    ['member-b', '山内瑞葵'], ['member-a', '佐藤綺星'], ['member-c', '岡部麟'],
  ]);
  assert.deepEqual(result.memberSeries[1].points.map(point => [point.date, point.dailyQuantity, point.cumulativeQuantity]), [
    ['2020-12-31', 5, 5], ['2021-01-01', 0, 5], ['2021-01-02', 0, 5], ['2021-01-03', 2, 7],
  ], 'series share the activity date axis and carry forward cumulative totals');
  assert.deepEqual(result.memberSeries[0].points.map(point => [point.date, point.dailyQuantity, point.cumulativeQuantity]), [
    ['2020-12-31', 0, 0], ['2021-01-01', 3, 3], ['2021-01-02', 4, 7], ['2021-01-03', 0, 7],
  ]);
});

test('member ranking includes Shop wins and is independent of attendance', () => {
  const result = calculateStatistics({
    members: [{ id: 'first', name: '一位' }, { id: 'second', name: '二位' }, { id: 'pending', name: '待確認' }],
    events: [], applications: [], sourceLinks: [], deletedRecords: [],
    ticketLots: [
      { id: 'first-lot', eventDate: '2025-01-01', memberId: 'first', ownedQuantity: 12, attendedQuantity: 0, source: { kind: 'withlive_online' } },
      { id: 'second-lot', eventDate: '2025-01-01', memberId: 'second', ownedQuantity: 4, attendedQuantity: 4, source: { kind: 'withlive_online' } },
      { id: 'pending-lot', eventDate: '2025-01-01', memberId: 'pending', ownedQuantity: null, wonQuantity: 20, attendedQuantity: null, source: { kind: 'official_shop_details' } },
    ],
  });
  assert.deepEqual(result.rankedMembers.map(row => [row.memberId, row.ownedQuantity]), [['pending', 20], ['first', 12], ['second', 4]]);
  assert.deepEqual(result.memberSeries.map(row => row.memberId), ['pending', 'first', 'second']);
});

test('date, member, format, source, and participation status filters constrain statistics', () => {
  assert.equal(typeof calculateStatistics, 'function', 'statistics service must be available');
  assert.equal(calculateStatistics(snapshot, { from: '2021-01-01', to: '2021-01-02', format: 'physical' }).summary.ownedQuantity, 6);
  assert.equal(calculateStatistics(snapshot, { memberId: 'member-a' }).summary.ownedQuantity, 7);
  assert.equal(calculateStatistics(snapshot, { source: 'withlive_online' }).summary.attendedQuantity, 3);
  assert.equal(calculateStatistics(snapshot, { status: 'unknown' }).summary.pendingConfirmationQuantity, 0);
  assert.equal(calculateStatistics(snapshot, { year: 2020 }).summary.attendedQuantity, 2);
  assert.equal(calculateStatistics(snapshot, { month: '2021-01' }).summary.unattendedQuantity, 4);
});

test('unknown event dates stay in unfiltered totals but do not invent chart dates or survive date filters', () => {
  assert.equal(typeof calculateStatistics, 'function', 'statistics service must be available');
  const fixture = {
    events: [], members: [{ id: 'undated-member', name: '日期待確認' }],
    deletedRecords: [{ originalId: 'tombstoned', status: 'active' }],
    ticketLots: [
      { id: 'undated', memberId: 'undated-member', eventDate: null, part: 1, format: 'physical', source: { kind: 'withlive_physical' }, ownedQuantity: 2, attendedQuantity: 0, remainingQuantity: 2, participationStatus: 'unattended' },
      { id: 'tombstoned', memberId: 'undated-member', eventDate: '2021-01-01', part: 1, format: 'physical', source: { kind: 'withlive_physical' }, ownedQuantity: 100, attendedQuantity: 0, remainingQuantity: 100, participationStatus: 'unattended' },
    ],
  };
  const result = calculateStatistics(fixture);
  assert.equal(result.summary.ownedQuantity, 2);
  assert.equal(result.summary.unattendedQuantity, 2);
  assert.deepEqual(result.daily, []);
  assert.equal(calculateStatistics(fixture, { from: '2020-01-01' }).summary.ownedQuantity, 0);
});

test('manual edits remain authoritative in totals after source records are linked', () => {
  assert.equal(typeof calculateStatistics, 'function', 'statistics service must be available');
  const row = {
    id: 'edited-lot', eventDate: '2024-06-01', memberId: 'member-a', part: 1,
    ownedQuantity: 5, attendedQuantity: 2, remainingQuantity: 3, participationStatus: 'partial',
    userEdits: { attendedQuantity: { previous: 2, value: 4, editedAt: '2026-10-13T12:00:00Z' } },
  };
  const result = calculateStatistics({ events: [], members: [], ticketLots: [row], sourceLinks: [], deletedRecords: [] });
  assert.equal(result.summary.attendedQuantity, 4);
  assert.equal(result.summary.unattendedQuantity, 1);
});

test('confirmed and unambiguous automatic source links combine complementary metrics', () => {
  assert.equal(typeof calculateStatistics, 'function', 'statistics service must be available');
  const lots = [
    {
      id: 'shop-lot', eventId: 'shared-event', eventDate: '2025-05-01', memberId: 'member-a', part: 1,
      format: 'physical', source: { kind: 'official_shop_details' }, wonQuantity: 5,
      ownedQuantity: 5, attendedQuantity: 0, remainingQuantity: 5, participationStatus: 'unattended',
    },
    {
      id: 'live-lot', eventId: 'shared-event', eventDate: '2025-05-01', memberId: 'member-a', part: 1,
      format: 'physical', source: { kind: 'withlive_physical' }, wonQuantity: null,
      ownedQuantity: 5, attendedQuantity: 2, remainingQuantity: 3, participationStatus: 'partial',
    },
  ];
  const link = { leftId: 'shop-lot', rightId: 'live-lot', canonicalId: 'live-lot', status: 'confirmed' };
  const linked = calculateStatistics({ ...snapshot, ticketLots: lots, sourceLinks: [link] });
  assert.equal(linked.summary.wonQuantity, 5);
  assert.equal(linked.summary.ownedQuantity, 5);
  assert.equal(linked.summary.attendedQuantity, 2);
  assert.equal(linked.summary.unattendedQuantity, 3);
  assert.equal(linked.summary.lots, 1);

  const candidate = calculateStatistics({ ...snapshot, ticketLots: lots, sourceLinks: [{ ...link, status: 'candidate' }] });
  assert.equal(candidate.summary.wonQuantity, 5);
  assert.equal(candidate.summary.ownedQuantity, 5);
  assert.equal(candidate.summary.lots, 1);
});

test('audited same-day transfer conserves unique Shop/WithLIVE holdings and reverses without source edits', () => {
  const raw = {
    events: [{ id: 'event', name: '演出', date: '2027-04-11', dateConfidence: 'confirmed', format: 'physical' }],
    members: [{ id: 'member-a', name: 'A' }, { id: 'member-b', name: 'B' }],
    applications: [], sourceLinks: [], deletedRecords: [],
    ticketLots: [
      { id: 'shop', eventId: 'event', eventDate: '2027-04-11', memberId: 'member-a',
        part: 3, format: 'physical', benefit: '通常', wonQuantity: 3, ownedQuantity: 3,
        attendedQuantity: null, participationStatus: 'unknown', source: { kind: 'official_shop_details' } },
      { id: 'live', eventId: 'event', eventDate: '2027-04-11', memberId: 'member-a',
        part: 3, format: 'physical', benefit: '通常', ownedQuantity: 3, attendedQuantity: null,
        participationStatus: 'unknown', source: { kind: 'withlive_physical' } },
    ],
  };
  const before = JSON.stringify(raw);
  const ledger = { id: 'move-1', sourceLotId: 'shop', eventDate: '2027-04-11',
    fromMemberId: 'member-a', toMemberId: 'member-b', fromPart: 3, toPart: 2,
    quantity: 1, createdAt: '2026-10-14T12:00:00Z' };
  const original = calculateStatistics(raw);
  assert.equal(original.summary.ownedQuantity, 3);
  const transferred = calculateStatistics({ ...raw, transfers: [ledger] });
  assert.equal(transferred.summary.ownedQuantity, 3);
  assert.equal(transferred.rows.find(row => row.memberId === 'member-a').ownedQuantity, 2);
  assert.equal(transferred.rows.find(row => row.memberId === 'member-b').ownedQuantity, 1);
  assert.equal(transferred.rows.find(row => row.memberId === 'member-b').part, 2);
  assert.equal(transferred.monthly[0].ownedQuantity, 3);
  assert.deepEqual(transferred.memberSeries.map(row => [row.memberId, row.points.at(-1).cumulativeQuantity]),
    [['member-a', 2], ['member-b', 1]]);
  assert.equal(JSON.stringify(raw), before, 'transfer projection must not mutate original sources');
  const reverted = calculateStatistics({ ...raw, transfers: [{ ...ledger, reversedAt: '2026-10-14T13:00:00Z' }] });
  assert.equal(reverted.summary.ownedQuantity, 3);
  assert.equal(reverted.rows.some(row => row.memberId === 'member-b'), false);
  const allMoved = calculateStatistics({ ...raw, transfers: [{ ...ledger, quantity: 3 }] });
  assert.equal(allMoved.summary.ownedQuantity, 3);
  assert.equal(allMoved.rows.find(row => row.memberId === 'member-b').ownedQuantity, 3);
});

