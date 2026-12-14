'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('share type suggestions use the published ratio boundaries and remain editable', async () => {
  const { recommendedShareType, selectedShareType } = await import('../src/ui/year-review/share-policy.mjs');
  const model = (counts) => ({
    totals: { tickets: counts.reduce((sum, value) => sum + value, 0) },
    members: counts.map((count, index) => ({ id: `synthetic:${index}`, count })),
  });
  assert.equal(recommendedShareType(model([90, 10])), 'solo');
  assert.equal(recommendedShareType(model([70, 30])), 'lean');
  assert.equal(recommendedShareType(model([40, 60])), 'dd');
  assert.equal(recommendedShareType(model([25, 25, 25, 25])), 'box');
  const candidate = model([80, 20]);
  assert.equal(selectedShareType(candidate, 'auto'), 'lean');
  assert.equal(selectedShareType(candidate, 'box'), 'box', 'a manual selection stays selected');
  assert.equal(selectedShareType(candidate, 'off'), null, 'the player can hide the type label');
  assert.equal(recommendedShareType({ totals: { tickets: 0 }, members: [] }), null);
});

test('share footer counts actual activity dates and date/part visits, not import-only dates', async () => {
  const { shareActivityStats } = await import('../src/ui/year-review/share-policy.mjs');
  const stats = shareActivityStats({
    days: [
      { date: '2026-01-03', activityMemberIds: ['synthetic:a', 'synthetic:b'] },
      { date: '2026-01-04', activityMemberIds: [] },
      { date: '2026-02-05', activityMemberIds: ['synthetic:b'] },
      { date: '2026-03-08', activityMemberIds: ['synthetic:c'] },
    ],
    slots: [
      { date: '2026-01-03', part: 1 },
      { date: '2026-01-03', part: 2 },
    ],
  });
  assert.deepEqual(stats, { days: 3, visits: 4, people: 3 });
});

test('share quote is one line, trimmed, and safely bounded for the saved draft', async () => {
  const { normalizeShareQuote } = await import('../src/ui/year-review/share-policy.mjs');
  assert.equal(normalizeShareQuote('  今年も会えて\nうれしかった  '), '今年も会えて うれしかった');
  assert.equal(Array.from(normalizeShareQuote('あ'.repeat(50))).length, 36);
  assert.equal(normalizeShareQuote(' \n\t '), '');
});
