'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('second-sale first round closes at JST 13:00, then the UI previews round two without inventing a deadline', async () => {
  const { formatSalesRound } = await import('../src/ui/sales.mjs');
  const first = { no: '第2販売 第1次', entry_end_date: '2026-10-20 13:00:00' };
  const before = Date.parse('2026-10-20T12:59:59+09:00');
  const exactly = Date.parse('2026-10-20T13:00:00+09:00');
  assert.equal(formatSalesRound(first, 'akb48-69th', before),
    '目前販售：第2販売 第1次 · 應募截止 2026-10-20 13:00:00');
  assert.equal(formatSalesRound(first, 'akb48-69th', exactly),
    '下一輪：第2販売 第2次 · 尚未開放');
  assert.equal(formatSalesRound(first, 'akb48-69th', Date.parse('2026-10-20T12:15:00+08:00')),
    '下一輪：第2販売 第2次 · 尚未開放');
});

test('an authoritative official next-round record always wins over the preview', async () => {
  const { formatSalesRound } = await import('../src/ui/sales.mjs');
  const next = { no: '第2販売 第2次', entry_end_date: '2026-10-21 13:00:00' };
  assert.equal(formatSalesRound(next, 'akb48-69th', Date.parse('2026-10-20T17:00:00+09:00')),
    '目前販售：第2販売 第2次 · 應募截止 2026-10-21 13:00:00');
  assert.equal(formatSalesRound({ no: '第2販売 第3次' }, 'akb48-69th', Date.parse('2026-10-23T13:00:00+09:00')),
    '目前販售：第2販売 第3次');
});

test('no fabricated data for unknown events, missing rounds, or invalid deadlines', async () => {
  const { formatSalesRound } = await import('../src/ui/sales.mjs');
  const now = Date.parse('2026-10-20T15:00:00+09:00');
  assert.equal(formatSalesRound(null, 'akb48-69th', now), '');
  assert.equal(formatSalesRound({ no: '第2販売 第1次', entry_end_date: 'unknown' }, 'akb48-69th', now),
    '目前販售：第2販売 第1次 · 應募截止 unknown');
  assert.equal(formatSalesRound({ no: '第2販売 第1次', entry_end_date: '2026-10-20 13:00:00' }, 'other-event', now),
    '目前販售：第2販売 第1次 · 應募截止 2026-10-20 13:00:00');
});
