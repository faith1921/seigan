import test from 'node:test';
import assert from 'node:assert/strict';
import { groupWinningSlotsByDate } from '../src/ui/acquisition-stats.mjs';

test('held-ticket ordering groups newest date first, then numbered parts, then members', () => {
  const groups = groupWinningSlotsByDate([
    {date:'2025-05-17',part:2,memberId:'z',memberName:'佐藤',owned:3,specialWins:1},
    {date:'2026-11-21',part:3,memberId:'a',memberName:'秋山',owned:2,specialWins:2},
    {date:'2026-11-21',part:1,memberId:'b',memberName:'小栗',owned:1,specialWins:0},
    {date:'2026-11-21',part:3,memberId:'a',memberName:'秋山',owned:1,specialWins:0},
    {date:'日期待確認',part:1,memberId:'x',memberName:'山内',owned:4},
    {date:'2026-11-21',part:5,memberId:'q',memberName:'無票',owned:0},
  ]);
  assert.deepEqual(groups.map(x=>x.date),['2026-11-21','2025-05-17','日期待確認']);
  assert.deepEqual(groups[0].parts.map(x=>x.id),['1','3']);
  assert.equal(groups[0].owned,4);
  assert.equal(groups[0].parts[1].owned,3);
  assert.equal(groups[0].parts[1].members[0].owned,3);
  assert.equal(groups[0].parts[1].members[0].specialWins,2);
});

test('unnumbered rescheduled parts with distinct times stay separate', () => {
  const groups=groupWinningSlotsByDate([
    {date:'2025-05-17',partLabel:'振替部',sessionTime:'11:30–12:15',memberId:'a',memberName:'A',owned:2},
    {date:'2025-05-17',partLabel:'振替部',sessionTime:'16:00–17:15',memberId:'a',memberName:'A',owned:1},
    {date:'2025-05-17',part:2,memberId:'b',memberName:'B',owned:3},
  ]);
  assert.deepEqual(groups[0].parts.map(x=>x.id),['2','振替部@11:30–12:15','振替部@16:00–17:15']);
  assert.equal(groups[0].owned,6);
});
