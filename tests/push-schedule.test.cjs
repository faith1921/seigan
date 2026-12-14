'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const load = () => Promise.all([import('../src/deploy/push/schedule.mjs'), import('./helpers/push-world.mjs')]);

test('Japan wall-clock parsing and Tokyo/Taipei formatting across day, month and year boundaries', async () => {
  const [s, w] = await load();
  assert.equal(s.parseJstWallClock('2026-10-15 13:00:00'), Date.UTC(2026, 9, 15, 4, 0));
  assert.equal(s.parseJstWallClock('2026-02-30 10:00:00'), null);
  assert.equal(s.parseJstWallClock('2026-10-15 24:00:00'), null);
  assert.equal(s.parseJstWallClock('15/10/2026'), null);
  assert.equal(s.formatBothZones(w.JST('2030-01-17 13:00:00')), '日本時間 1/17 13:00（台灣時間 12:00）');
  // Taipei is one hour behind Tokyo, so JST 00:30 on the 1st is still 23:30 on the 31st in Taipei.
  assert.equal(s.formatBothZones(w.JST('2030-02-01 00:30:00')), '日本時間 2/1 00:30（台灣時間 1/31 23:30）');
  assert.equal(s.formatBothZones(w.JST('2031-01-01 00:15:00')), '日本時間 1/1 00:15（台灣時間 12/31 23:15）');
  assert.equal(s.formatBothZones(w.JST('2028-03-01 00:00:00')), '日本時間 3/1 00:00（台灣時間 2/29 23:00）');   // leap day
  assert.equal(s.parseIsoWithZone('2030-01-17T13:00:00+09:00'), s.parseIsoWithZone('2030-01-17T12:00:00+08:00'));
  assert.equal(s.parseIsoWithZone('2030-01-17T13:00:00'), null, 'a time without a zone is ambiguous and rejected');
  assert.equal(s.parseIsoWithZone('2030-13-17T13:00:00+09:00'), null);
});

test('start / 3h reminder / end fire exactly in their windows and carry stable idempotency keys', async () => {
  const [s, w] = await load();
  const r = w.round();
  const due = now => s.deriveDueEvents({ rounds: [r], now: w.JST(now) }).map(event => event.eventKey).sort();
  assert.deepEqual(due('2030-01-10 09:59:59'), []);
  assert.deepEqual(due('2030-01-10 10:00:00'), ['lottery_start:test:round:1']);
  assert.deepEqual(due('2030-01-11 10:00:00'), [], 'a start notice is not sent a day late');
  assert.deepEqual(due('2030-01-17 09:59:59'), []);
  assert.deepEqual(due('2030-01-17 10:00:00'), ['lottery_soon:test:round:1'], 'default lead is 3 hours');
  assert.deepEqual(due('2030-01-17 12:59:59'), ['lottery_soon:test:round:1']);
  assert.deepEqual(due('2030-01-17 13:00:00'), ['lottery_end:test:round:1']);
  assert.deepEqual(due('2030-01-18 12:59:00'), ['lottery_end:test:round:1']);
  assert.deepEqual(due('2030-01-18 13:00:00'), []);
  // The lead time is fixed at 3 hours: a per-round or per-call override changes nothing.
  assert.deepEqual(s.deriveDueEvents({ rounds: [w.round({ leadMinutes: 60 })], now: w.JST('2030-01-17 09:59:00') }), []);
  assert.deepEqual(s.deriveDueEvents({ rounds: [w.round({ leadMinutes: 60 })], now: w.JST('2030-01-17 10:00:00') }).map(event => event.eventKey), ['lottery_soon:test:round:1']);
  assert.equal(s.deriveDueEvents({ rounds: [r], now: w.JST('2030-01-17 09:59:00'), leadMinutes: 30 }).length, 0);
});

test('unverified or inconsistent times never produce events', async () => {
  const [s, w] = await load();
  const now = w.JST('2030-01-17 11:00:00');
  assert.deepEqual(s.deriveDueEvents({ rounds: [w.round({ startAt: null, endAt: null })], now }), []);
  assert.deepEqual(s.deriveDueEvents({ rounds: [w.round({ endAt: w.JST('2030-01-09 10:00:00') })], now }), [], 'end before start is rejected as a whole');
  assert.deepEqual(s.deriveDueEvents({ rounds: [w.round({ status: 'cancelled' })], now }), []);
  assert.equal(s.deriveDueEvents({ rounds: [w.round({ startAt: null })], now }).length, 1, 'with only a verified end, only the reminder is possible');
  const parsed = s.parseCuratedSchedule({ schemaVersion: 1, rounds: [
    { roundId: 'a:b:c', status: 'open', endAt: '2030-01-17T13:00:00+09:00', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/1', confirmedAt: '2030-01-01T00:00:00Z' },
    { roundId: 'no:source', status: 'open', endAt: '2030-01-17T13:00:00+09:00', confirmedAt: '2030-01-01T00:00:00Z' },
    { roundId: 'bad:host', status: 'open', endAt: '2030-01-17T13:00:00+09:00', sourceUrl: 'https://evil.example/x', confirmedAt: '2030-01-01T00:00:00Z' },
    { roundId: 'no:confirm', status: 'open', endAt: '2030-01-17T13:00:00+09:00', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/1' },
    { roundId: 'bad:time', status: 'open', endAt: '2030-01-17 13:00', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/1', confirmedAt: '2030-01-01T00:00:00Z' },
  ] });
  assert.deepEqual(parsed.rounds.map(round => round.roundId), ['a:b:c', 'bad:time'], 'bad:time survives only as a round with unknown (null) times');
  assert.equal(parsed.rounds[1].endAt, null);
  assert.equal(parsed.problems.length, 3);
});

test('claim notices need a real official notice; estimated claim dates can never trigger', async () => {
  const [s, w] = await load();
  const file = { schemaVersion: 1, rounds: [], announcements: [
    { kind: 'withlive-claim', title: '領券公告', url: 'https://www.akb48.co.jp/news/detailpage/486379999', publishedAt: '2030-01-20T12:00:00+09:00', confirmedAt: '2030-01-20T12:30:00+09:00' },
    { kind: 'withlive-claim-estimate', title: '預計領券日 2030-01-25', url: 'https://www.akb48.co.jp/news/detailpage/486379998', publishedAt: '2030-01-20T12:00:00+09:00', confirmedAt: '2030-01-20T12:30:00+09:00' },
    { kind: 'withlive-claim', title: '推算', expectedClaimDate: '2030-01-25', confirmedAt: '2030-01-20T12:30:00+09:00' },
    { kind: 'withlive-claim', title: '非官方', url: 'https://example.com/news/detailpage/486379997', publishedAt: '2030-01-20T12:00:00+09:00', confirmedAt: '2030-01-20T12:30:00+09:00' },
  ] };
  const parsed = s.parseCuratedSchedule(file);
  assert.deepEqual(parsed.announcements.map(item => item.announcementId), ['486379999']);
  assert.equal(s.deriveDueEvents({ announcements: parsed.announcements, now: w.JST('2030-01-20 11:59:59') }).length, 0, 'not before publication');
  const [event] = s.deriveDueEvents({ announcements: parsed.announcements, now: w.JST('2030-01-20 12:00:01') });
  assert.equal(event.eventKey, 'claim_notice:486379999');
  assert.equal(event.sourceUrl, 'https://www.akb48.co.jp/news/detailpage/486379999');
  assert.equal(s.deriveDueEvents({ announcements: parsed.announcements, now: w.JST('2030-01-24 12:00:00') }).length, 0, 'an old notice is never replayed');
  const retitled = s.parseCuratedSchedule({ schemaVersion: 1, announcements: [{ ...file.announcements[0], title: '標題已修改' }] });
  assert.equal(s.deriveDueEvents({ announcements: retitled.announcements, now: w.JST('2030-01-20 13:00:00') })[0].eventKey, event.eventKey, 'a re-fetched/retitled notice keeps the same key');
});

test('official corrections: the most recently confirmed record replaces older data, ties prefer curated', async () => {
  const [s, w] = await load();
  const merged = s.mergeRounds([w.round({ origin: 'official-api', confirmedAt: 100, endAt: w.JST('2030-01-17 13:00:00') })], [w.round({ origin: 'curated', confirmedAt: 200, endAt: w.JST('2030-01-18 13:00:00') })]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].endAt, w.JST('2030-01-18 13:00:00'));
  const tie = s.mergeRounds([w.round({ origin: 'curated', confirmedAt: 5, label: 'curated' })], [w.round({ origin: 'official-api', confirmedAt: 5, label: 'api' })]);
  assert.equal(tie[0].label, 'curated');
  const stale = s.mergeRounds([w.round({ confirmedAt: 300, endAt: w.JST('2030-01-18 13:00:00') })], [w.round({ confirmedAt: 100, endAt: w.JST('2030-01-17 13:00:00') })]);
  assert.equal(stale[0].endAt, w.JST('2030-01-18 13:00:00'), 'an older re-published snapshot cannot undo a newer correction');
});

test('source authority beats snapshot recency: admin pause/cancel and curated corrections cannot be revived by a refetch', async () => {
  const [s, w] = await load();
  const api = w.round({ origin: 'official-api', confirmedAt: 900, status: 'open', label: 'fresh snapshot' });
  const curated = w.round({ origin: 'curated', confirmedAt: 100, status: 'cancelled', label: 'reviewed cancellation' });
  const adminPaused = w.round({ origin: 'admin', confirmedAt: 1, status: 'cancelled', label: 'admin pause' });
  assert.equal(s.mergeRounds([api], [curated])[0].label, 'reviewed cancellation');
  assert.equal(s.mergeRounds([api], [adminPaused])[0].label, 'admin pause');
  assert.equal(s.mergeRounds([adminPaused], [api])[0].status, 'cancelled');
});

test('official sales snapshot (entmasters) becomes rounds with Japan wall-clock times and a traceable source', async () => {
  const [s] = await load();
  const rounds = s.roundsFromSalesSnapshot({ fetchedAt: '2030-01-05T00:00:00.000Z', data: { entmasters: [{ id: '12', no: '第1販売 第6次', entry_start_date: '2030-01-10 10:00:00', entry_end_date: '2030-01-17 13:00:00' }, { id: '13', no: '未定', entry_start_date: null, entry_end_date: null }] } });
  assert.equal(rounds[0].roundId, 'akb48-69th:ent:12');
  assert.equal(rounds[0].startAt, Date.UTC(2030, 0, 10, 1, 0));
  assert.equal(rounds[0].endAt, Date.UTC(2030, 0, 17, 4, 0));
  assert.match(rounds[0].sourceUrl, /^https:\/\/api-official-cd\.akb48\.co\.jp\//);
  assert.equal(rounds[0].confirmedAt, Date.parse('2030-01-05T00:00:00Z'));
  assert.equal(rounds[1].startAt, null);
  const collision = s.roundsFromSalesSnapshot({ fetchedAt: '2030-01-05T00:00:00.000Z', data: { entmasters: [
    { id: '123456789012345678901', no: '第1次', entry_start_date: '2030-01-10 10:00:00', entry_end_date: '2030-01-17 13:00:00' },
    { id: '123456789012345678902', no: '第2次', entry_start_date: '2030-01-10 10:00:00', entry_end_date: '2030-01-17 13:00:00' },
  ] } });
  assert.equal(new Set(collision.map(round => round.roundId)).size, 2, 'distinct official IDs never collide after normalization');
  const real = JSON.parse(fs.readFileSync('snapshots/akb48-69th.json', 'utf8'));
  const published = s.roundsFromSalesSnapshot(real);
  const officialRows = real.data.entmasters.filter(row => /^akb48-69th:ent:[A-Za-z0-9_-]{1,64}$/.test(`akb48-69th:ent:${String(row.id ?? '')}`));
  assert.equal(published.length, officialRows.length, 'every currently published official round is retained');
  for (const [index, row] of officialRows.entries()) {
    assert.equal(published[index].roundId, `akb48-69th:ent:${row.id}`);
    assert.equal(published[index].label, `akb48-69th ${row.no}`);
    assert.equal(published[index].status, 'open');
    assert.equal(published[index].confirmedAt, Date.parse(real.fetchedAt));
    assert.match(published[index].sourceUrl, /^https:\/\/api-official-cd\.akb48\.co\.jp\//);
  }
});

test('official payment window creates start, three-hour warning and end from official Japan times', async () => {
  const [s, w] = await load();
  const [round] = s.roundsFromSalesSnapshot({ fetchedAt: '2030-01-05T00:00:00Z', data: { entmasters: [{ id: 77, no: '第2次',
    entry_start_date: null, entry_end_date: null, payment_start_date: '2030-01-20 17:00:00', payment_end_date: '2030-01-22 21:00:00' }] } });
  const events = s.deriveAllEvents({ rounds: [round] });
  assert.deepEqual(events.map(e => [e.kind, e.fireAt]), [
    ['payment_start', w.JST('2030-01-20 17:00:00')], ['payment_soon', w.JST('2030-01-22 18:00:00')], ['payment_end', w.JST('2030-01-22 21:00:00')],
  ]);
  assert.equal(s.roundsFromSalesSnapshot({ fetchedAt: '2030-01-05T00:00:00Z', data: { entmasters: [{ id: 78, payment_end_date: 'bad' }] } })[0].paymentEndAt, null);
});

test('claim reminders require reviewed exact place mapping and use five Taipei calendar days at 17:00', async () => {
  const [s] = await load();
  const snapshot = { fetchedAt: '2030-01-01T00:00:00Z', data: { places: [
    { place_id: 10, date: '2030-02-03', place: 'verified-online' }, // Sunday -> Tuesday 17:00
    { place_id: 11, date: '2030-02-03', place: 'unknown' },
    { place_id: 12, date: '2030-02-30', place: 'verified-online' },
  ] } };
  assert.deepEqual(s.claimEventsFromSalesSnapshot(snapshot), [], 'place id and date alone are not claim eligibility evidence');
  const reviewed = s.parseCuratedSchedule({ schemaVersion: 1, claimPlaceTypes: [
    { place: 'verified-online', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/486379999', confirmedAt: '2030-01-01T00:00:00Z', basis: 'official source confirms WithLIVE ticket claim flow' },
    { place: 'unverified', sourceUrl: 'https://example.invalid/not-official', confirmedAt: '2030-01-01T00:00:00Z', basis: 'guess' },
  ] });
  assert.equal(reviewed.claimPlaceTypes.length, 1, 'only exact labels with official evidence metadata can be enabled');
  assert.equal(reviewed.problems.length, 1);
  const mapping = reviewed.claimPlaceTypes;
  const [event] = s.claimEventsFromSalesSnapshot(snapshot, mapping);
  assert.equal(event.eventKey, 'claim_reminder:place:10');
  assert.equal(event.fireAt, Date.UTC(2030, 0, 29, 9), 'Sunday Feb 3 -> Tuesday Jan 29 at 17:00 Taipei');
  const saturday = s.claimEventsFromSalesSnapshot({ fetchedAt: snapshot.fetchedAt, data: { places: [{ place_id: 13, date: '2030-02-02', place: 'verified-online' }] } }, mapping)[0];
  assert.equal(saturday.fireAt, Date.UTC(2030, 0, 28, 9), 'Saturday Feb 2 -> Monday Jan 28 at 17:00 Taipei');
});

test('shipped schedule files are valid: real file only contains the officially sourced round, synthetic file is clearly fake', async () => {
  const [s] = await load();
  const real = s.parseCuratedSchedule(JSON.parse(fs.readFileSync('snapshots/push-schedule.json', 'utf8')));
  assert.deepEqual(real.problems, []);
  assert.equal(real.rounds.length, 1);
  assert.equal(real.rounds[0].startAt, null, 'the start time was never officially confirmed, so it stays unknown');
  assert.equal(real.rounds[0].endAt, Date.UTC(2026, 9, 15, 4, 0));
  assert.equal(s.deriveDueEvents({ rounds: real.rounds, now: Date.parse('2026-10-17T00:00:00Z') }).length, 0);
  const fake = s.parseCuratedSchedule(JSON.parse(fs.readFileSync('snapshots/push-schedule.synthetic.json', 'utf8')));
  assert.deepEqual(fake.problems, []);
  assert.ok(fake.rounds.every(round => round.roundId.startsWith('synthetic:') && round.endAt > Date.UTC(2029, 0, 1)));
});
