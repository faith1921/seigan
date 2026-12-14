'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const modelOf = ({ members = [], days = [], todayJapan = '2026-12-11', monthlyNotes = {} } = {}) => ({
  year: 2026, todayJapan, members, days, monthlyNotes,
});

test('12-grid always has 12 cells for full, empty, single-month, and mixed histories', async () => {
  const { buildMonthGrid } = await import('../src/services/year-review/month-grid.mjs');
  const members = [{ id: 'm:a', name: '合成甲' }, { id: 'm:b', name: '合成乙' }];
  const full = modelOf({ members, days: Array.from({ length: 12 }, (_, index) => ({
    date: `2026-${String(index + 1).padStart(2, '0')}-05`, dateBasis: 'event', activityMemberIds: ['m:a'],
  })) });
  const empty = modelOf({ members });
  const single = modelOf({ members, days: [{ date: '2026-07-04', dateBasis: 'event', activityMemberIds: ['m:b'] }] });
  const mixed = modelOf({ members, days: [
    { date: '2026-01-03', dateBasis: 'event', activityMemberIds: ['m:a', 'm:b'] },
    { date: '2026-01-05', dateBasis: 'event', activityMemberIds: ['m:a', 'm:b'] },
    { date: '2026-01-08', dateBasis: 'event', activityMemberIds: ['m:a', 'm:b'] },
    { date: '2026-04-04', dateBasis: 'event', activityMemberIds: ['m:b'] },
    { date: '2026-12-30', dateBasis: 'event', activityMemberIds: ['m:b'] },
  ] });

  for (const candidate of [full, empty, single, mixed]) assert.equal(buildMonthGrid(candidate).length, 12);
  assert.ok(buildMonthGrid(full).every(month => month.member?.id === 'm:a'));
  assert.ok(buildMonthGrid(empty).every(month => month.empty && month.note), 'all empty months have an editable note candidate');
  assert.deepEqual(buildMonthGrid(single).filter(month => month.member).map(month => month.month), [7]);
  assert.equal(buildMonthGrid(mixed)[0].member.name, '合成乙', 'equal dates break ties by stable name code-point order');
  assert.equal(buildMonthGrid(mixed)[3].member.name, '合成乙');
  assert.equal(buildMonthGrid(mixed)[11].empty, true, 'future event is excluded using the review cutoff');
});

test('monthly representative uses distinct event dates, ignores ticket quantities and is input-order stable', async () => {
  const { buildMonthGrid } = await import('../src/services/year-review/month-grid.mjs');
  const members = [{ id: 'm:z', name: '合成乙' }, { id: 'm:a', name: '合成甲' }];
  const days = [
    { date: '2026-03-03', dateBasis: 'event', members: [{ id: 'm:z', count: 15033 }, { id: 'm:a', count: 1 }] },
    { date: '2026-03-05', dateBasis: 'event', members: [{ id: 'm:z', count: 1 }, { id: 'm:a', count: 15033 }] },
    { date: '2026-03-08', dateBasis: 'event', members: [{ id: 'm:z', count: 1 }, { id: 'm:a', count: 1 }] },
  ];
  const normal = buildMonthGrid(modelOf({ members, days }))[2];
  const reversed = buildMonthGrid(modelOf({ members: [...members].reverse(), days: [...days].reverse() }))[2];
  assert.equal(normal.member.id, 'm:z');
  assert.deepEqual([normal.member.id, normal.visitDays], [reversed.member.id, reversed.visitDays]);
  assert.equal(normal.visitDays, 3, 'a date counts once per member regardless of quantity');
});

test('only actual event dates qualify; import-only and future dates stay out, and notes can be cleared', async () => {
  const { buildMonthGrid } = await import('../src/services/year-review/month-grid.mjs');
  const members = [{ id: 'm:a', name: '合成甲' }, { id: 'm:b', name: '合成乙' }];
  const model = modelOf({ members, days: [
    { date: '2026-02-02', dateBasis: 'imported', activityMemberIds: ['m:a'] },
    { date: '2026-02-05', dateBasis: 'event', activityMemberIds: ['m:b'] },
    { date: '2026-12-29', dateBasis: 'event', activityMemberIds: ['m:a'] },
  ], monthlyNotes: { 2: '本人改寫', 3: '' } });
  const months = buildMonthGrid(model);
  assert.equal(months[1].member.id, 'm:b');
  assert.equal(months[1].note, '本人改寫');
  assert.equal(months[2].note, '', 'an explicit empty value remains cleared');
  assert.equal(months[11].empty, true);
});

test('Japanese tags switch at the lower-third boundary and post templates never read ticket totals', async () => {
  const { buildMonthReviewPost, defaultMonthReviewTag, japanToday, MONTH_REVIEW_TAGS } = await import('../src/services/year-review/share-copy.mjs');
  assert.equal(defaultMonthReviewTag('2026-12-20'), MONTH_REVIEW_TAGS.early);
  assert.equal(defaultMonthReviewTag('2026-12-21'), MONTH_REVIEW_TAGS.late);
  assert.equal(japanToday(new Date('2026-12-20T15:00:00Z')), '2026-12-21');
  const japanese = buildMonthReviewPost({ language: 'ja', year: 2026, eventDays: 7, tag: MONTH_REVIEW_TAGS.late });
  assert.match(japanese, /7日/);
  assert.match(japanese, /#2026年振り返り/);
  assert.match(japanese, /#星願2026/);
  assert.doesNotMatch(japanese, /15033|張/);
  const chinese = buildMonthReviewPost({ language: 'zh', year: 2026, eventDays: 7 });
  assert.match(chinese, /7 天/);
  assert.doesNotMatch(chinese, /#|簽名連續落空/);
  assert.match(buildMonthReviewPost({ language: 'zh', year: 2026, eventDays: 7, addDryLine: true }), /簽名連續落空/);
  assert.doesNotMatch(buildMonthReviewPost({ language: 'zh', year: 2026, eventDays: 0 }), /0 天/);
});

test('hand-picked faces win over the automatic one, fill empty months, and never touch the statistics', async () => {
  const { buildMonthGrid, memberFromPick, monthNoteCandidates, EMPTY_MONTH_NOTES } = await import('../src/services/year-review/month-grid.mjs');
  const members = [{ id: 'm:a', name: '合成 甲' }, { id: 'm:b', name: '合成乙' }];
  const days = [{ date: '2026-01-03', dateBasis: 'event', activityMemberIds: ['m:a'] }, { date: '2026-01-05', dateBasis: 'event', activityMemberIds: ['m:a'] }];
  const base = modelOf({ members, days });
  assert.equal(buildMonthGrid(base)[0].member.id, 'm:a');
  // A month with a record: the pick replaces the automatic face. The name matches however it is spaced.
  const changed = { ...base, monthlyPicks: { 1: { id: null, name: '合成乙' } } };
  assert.equal(buildMonthGrid(changed)[0].member.id, 'm:b');
  assert.equal(buildMonthGrid(changed)[0].manual, true);
  // An empty month: the face fills it, the "stay in" suggestion is not offered, and it is no longer "empty".
  const filled = { ...base, monthlyPicks: { 5: { id: null, name: '別團的某某' } } };
  const may = buildMonthGrid(filled)[4];
  assert.equal(may.empty, false);
  assert.equal(may.member.name, '別團的某某', 'someone who is not in the records at all can be placed');
  assert.equal(may.note, '', 'a filled month has no suggestion text');
  assert.ok(EMPTY_MONTH_NOTES.includes(buildMonthGrid(base)[4].note), 'an empty month still has one');
  // Back to automatic.
  assert.equal(buildMonthGrid({ ...changed, monthlyPicks: {} })[0].member.id, 'm:a');
  assert.equal(buildMonthGrid({ ...base, monthlyPicks: {} })[4].empty, true);
  // A hand-picked face is not "the person you met first that month".
  assert.ok(!monthNoteCandidates({ ...changed, todayJapan: '2026-12-11' })[0].some(value => value.includes('去了')), 'no candidate claims a visit for a hand-picked person');
  assert.equal(memberFromPick(base, null), null);
});
