'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let schedule;
test.before(async () => {
  schedule = await import('../src/ui/schedule.mjs');
});

const row = (date, part, format = 'physical', extra = {}) => ({
  eventDate: date, part, format, ...extra,
});

test('2026/11 Makuhari album 2-shot has the official seven session windows', () => {
  const expected = [
    '10:00–11:15', '11:30–12:45', '13:00–14:15', '14:30–15:45',
    '16:00–17:15', '17:30–18:45', '19:00–20:15',
  ];
  for (const date of ['2026-11-21', '2026-11-22'])
    for (let part = 1; part <= expected.length; part++)
      assert.equal(schedule.getScheduleSessionTime(row(date, part)), expected[part - 1]);
});

test('2026/12 Osaka album 2-shot uses different times than Makuhari', () => {
  assert.equal(schedule.getScheduleSessionTime(row('2026-12-19', 1)), '09:45–11:00');
  assert.equal(schedule.getScheduleSessionTime(row('2026-12-19', 7)), '18:45–20:00');
});

test('69th online and 69th offline have separate official timetable', () => {
  assert.equal(schedule.getScheduleSessionTime(row('2026-12-26', 1, 'online')), '10:30–11:30');
  assert.equal(schedule.getScheduleSessionTime(row('2026-12-27', 7, 'online')), '18:00–19:00');
  assert.equal(schedule.getScheduleSessionTime(row('2027-02-06', 1)), '10:30–11:45');
  assert.equal(schedule.getScheduleSessionTime(row('2027-02-07', 5)), '16:30–17:45');
  assert.equal(schedule.getScheduleSessionTime(row('2027-04-10', 6)), '18:00–19:15');
  assert.equal(schedule.getScheduleSessionTime(row('2027-04-11', 2)), '12:00–13:15');
});

test('explicit reliable row or event time overrides official session map', () => {
  assert.equal(schedule.getScheduleSessionTime(row('2027-02-06', 1, 'physical', {sessionTime: '09:30–10:20'})), '09:30–10:20');
  assert.equal(schedule.getScheduleSessionTime(row('2027-02-06', 1, 'physical', {event: {sessionTime: '11:00–12:00'}})), '11:00–12:00');
  assert.equal(schedule.getScheduleSessionTime(row('2027-04-10', 1, 'physical', {sessionTime: '10:30'})), '10:30');
});

test('never infer a time from unrelated release, format or invalid session number', () => {
  assert.equal(schedule.getScheduleSessionTime(row('2026-11-21', 1, 'online')), '');
  assert.equal(schedule.getScheduleSessionTime(row('2027-02-06', 1, 'online')), '');
  assert.equal(schedule.getScheduleSessionTime(row('2026-12-26', 2, 'physical')), '');
  assert.equal(schedule.getScheduleSessionTime(row('2026-11-21', 0)), '');
  assert.equal(schedule.getScheduleSessionTime(row('2027-04-11', 7)), '');
  assert.equal(schedule.getScheduleSessionTime(row('2026-10-31', 1)), '');
  assert.equal(schedule.getScheduleSessionTime(row('2027-02-06', 1.5)), '');
});

test('malformed explicit times do not override official timetable', () => {
  const date = '2027-02-06';
  for (const value of ['nonsense', '<svg/onload=alert(1)>', '99:99', '27:30–28:00'])
    assert.equal(schedule.getScheduleSessionTime(row(date, 1, 'physical', { sessionTime: value })), '10:30–11:45');
});

test('upcoming schedule hides only the extra-drawing prefix, preserving the stored benefit', () => {
  const raw = '追加抽選企画:色紙サイン';
  assert.equal(schedule.displayScheduleBenefit(raw), '色紙サイン');
  assert.equal(schedule.displayScheduleBenefit('追加抽選企画：私物サイン'), '私物サイン');
  assert.equal(schedule.displayScheduleBenefit('色紙サイン'), '色紙サイン');
  assert.equal(schedule.displayScheduleBenefit('追加抽選企画'), '追加抽選企画', 'do not erase unmatched ticket types');
  assert.equal(raw, '追加抽選企画:色紙サイン', 'original imported value is untouched');
});
