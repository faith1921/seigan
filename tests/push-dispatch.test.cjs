'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

async function setup(devicesSpec = [['alice']]) {
  const [{ runDispatch }, w] = await Promise.all([import('../src/deploy/push/dispatch.mjs'), import('./helpers/push-world.mjs')]);
  const world = await w.createWorld();
  const devices = [];
  for (const [uid, options] of devicesSpec) devices.push(await world.addDevice(uid, options));
  const run = (sources, nowText, extra = {}) => runDispatch({ store: world.store, sources: { rounds: [], announcements: [], ...sources }, vapid: world.vapid, fetchImpl: world.fetchImpl, now: w.JST(nowText), ...extra });
  return { w, world, devices, run };
}
const titles = device => device.fake.received.map(message => message.title);

test('lottery start is delivered once, however often the schedule is re-run or the same event is triggered again', async () => {
  const { w, devices: [alice], run } = await setup();
  const sources = { rounds: [w.round()] };
  const planned = await run(sources, '2030-01-10 09:00:00');
  assert.equal(planned.sent, 0, 'nothing before the official start time');
  assert.equal(planned.newEvents, 3, 'start, 3-hour reminder and end are planned up front, once');
  const first = await run(sources, '2030-01-10 10:00:05');
  assert.equal(first.newEvents, 0); assert.equal(first.fannedOut, 1); assert.equal(first.sent, 1);
  for (const at of ['2030-01-10 10:00:30', '2030-01-10 10:05:00', '2030-01-10 18:00:00']) {
    const again = await run(sources, at);
    assert.equal(again.newEvents, 0); assert.equal(again.sent, 0);
  }
  assert.deepEqual(titles(alice), ['抽選開始']);
  assert.match(alice.fake.received[0].body, /日本時間 1\/17 13:00（台灣時間 12:00）/);
  assert.equal(alice.fake.received[0].tab, undefined, 'the destination is fixed in the service worker (home), not carried by the payload');
});

test('3-hour reminder fires once; end notice fires after the deadline; nothing leaks outside the windows', async () => {
  const { w, devices: [alice], run } = await setup();
  const sources = { rounds: [w.round({ startAt: null })] };
  await run(sources, '2030-01-17 09:59:00');
  assert.deepEqual(titles(alice), []);
  await run(sources, '2030-01-17 10:00:01');
  await run(sources, '2030-01-17 11:30:00');
  await run(sources, '2030-01-17 12:59:59');
  assert.deepEqual(titles(alice), ['抽選即將截止']);
  await run(sources, '2030-01-17 13:00:02');
  await run(sources, '2030-01-17 14:00:00');
  assert.deepEqual(titles(alice), ['抽選即將截止', '抽選已截止']);
  await run(sources, '2030-01-20 00:00:00');
  assert.equal(alice.fake.received.length, 2);
});

test('payment three-event cadence is opt-in, idempotent and uses the official deadline', async () => {
  const { w, devices: [alice], run } = await setup([['alice', { prefs: { payment_start: 1, payment_soon: 1, payment_end: 1 } }]]);
  const round = w.round({ startAt: null, endAt: null, paymentStartAt: w.JST('2030-01-20 17:00:00'), paymentEndAt: w.JST('2030-01-22 21:00:00') });
  await run({ rounds: [round] }, '2030-01-20 17:00:01');
  assert.deepEqual(titles(alice), ['付款開始']);
  await run({ rounds: [round] }, '2030-01-20 17:05:00');
  assert.equal(alice.fake.received.length, 1, 'same payment event never sends twice');
  await run({ rounds: [round] }, '2030-01-22 18:00:01');
  await run({ rounds: [round] }, '2030-01-22 21:00:01');
  assert.deepEqual(titles(alice), ['付款開始', '付款即將截止', '付款截止']);
});

test('claim reminder is delivered once only while a reviewed source event remains current', async () => {
  const { w, devices: [alice], run } = await setup([['alice', { prefs: { claim_reminder: 1 } }]]);
  const event = { kind: 'claim_reminder', eventKey: 'claim_reminder:place:500', sourceId: 'place:500', title: '領券提醒', body: '五天後活動',
    sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000001', confirmedAt: w.T('2030-01-01T00:00:00Z'), urlTab: 'schedule',
    fireAt: w.JST('2030-01-20 17:00:00'), expiresAt: w.JST('2030-01-23 17:00:00') };
  await run({ claims: [event] }, '2030-01-20 17:00:01');
  await run({ claims: [event] }, '2030-01-20 17:05:00');
  assert.deepEqual(titles(alice), ['領券提醒']);
  alice.fake.status = 503;
  const other = { ...event, eventKey: 'claim_reminder:place:501', sourceId: 'place:501' };
  await run({ claims: [other] }, '2030-01-20 18:00:00');
  alice.fake.status = 201;
  await run({ claims: [] }, '2030-01-20 18:05:00');
  assert.deepEqual(titles(alice), ['領券提醒'], 'a source event removed before retry is skipped');
});

test('claim notices are delivered when first published, not again when the notice is re-fetched or retitled', async () => {
  const { w, devices: [alice], run } = await setup();
  await run({ announcements: [] }, '2030-01-20 11:00:00');
  assert.equal(alice.fake.received.length, 0);
  await run({ announcements: [w.notice()] }, '2030-01-20 12:10:00');
  assert.equal(alice.fake.received.length, 1);
  assert.equal(alice.fake.received[0].url, 'https://www.akb48.co.jp/news/detailpage/900000003');
  assert.equal(alice.fake.received[0].tab, undefined);
  await run({ announcements: [w.notice()] }, '2030-01-20 12:20:00');
  await run({ announcements: [w.notice({ title: '標題已修改' })] }, '2030-01-20 13:00:00');
  assert.equal(alice.fake.received.length, 1);
});

test('official correction before the moment: reminder follows the NEW deadline and the old time sends nothing', async () => {
  const { w, devices: [alice], run } = await setup();
  const original = { rounds: [w.round({ startAt: null })] };
  const extended = { rounds: [w.round({ startAt: null, endAt: w.JST('2030-01-18 13:00:00'), confirmedAt: w.T('2030-01-12T00:00:00Z') })] };
  await run(original, '2030-01-16 12:00:00');
  await run(extended, '2030-01-17 10:30:00');      // the old reminder time has passed, but the corrected deadline is a day away
  await run(extended, '2030-01-17 13:30:00');      // the old deadline has passed: no "closed" notice
  assert.equal(alice.fake.received.length, 0);
  await run(extended, '2030-01-18 10:00:00');
  assert.deepEqual(titles(alice), ['抽選即將截止']);
  assert.match(alice.fake.received[0].body, /1\/18 13:00/);
});

test('a due correction refreshes pending event content when the stable event key is unchanged', async () => {
  const { w, devices: [alice], run } = await setup();
  alice.fake.status = 503;
  const original = { rounds: [w.round({ startAt: null })] };
  await run(original, '2030-01-17 10:00:00');
  alice.fake.status = 201;
  const corrected = { rounds: [w.round({ startAt: null, endAt: w.JST('2030-01-17 15:00:00'), confirmedAt: w.T('2030-01-17T03:00:00Z') })] };
  await run(corrected, '2030-01-17 12:00:00');
  assert.equal(alice.fake.received.length, 1);
  assert.match(alice.fake.received[0].body, /1\/17 15:00/, 'pending notification reflects the corrected deadline');
  assert.doesNotMatch(alice.fake.received[0].body, /1\/17 13:00/);
});

test('a temporary official-source failure leaves queued official deliveries untouched for the next Cron run', async () => {
  const { w, world, devices: [alice], run } = await setup();
  alice.fake.status = 503;
  const sources = { rounds: [w.round({ startAt: null })] };
  await run(sources, '2030-01-17 10:00:00');
  alice.fake.status = 201;
  const before = (await world.store.deliveryStates('lottery_soon:test:round:1'))[0];
  const unavailable = await run({ rounds: [], complete: false }, '2030-01-17 10:05:00');
  assert.equal(unavailable.sourceUnavailable, true);
  assert.equal(alice.fake.received.length, 0);
  const after = (await world.store.deliveryStates('lottery_soon:test:round:1'))[0];
  assert.equal(after.state, before.state);
  assert.equal(after.attempts, before.attempts);
});

test('a stale published snapshot cannot release retained official notifications after a round closes', async () => {
  const { w, devices: [alice], run } = await setup([['alice', { prefs: { payment_start: 1 } }]]);
  const round = w.round({ roundId: 'akb48-69th:ent:12', origin: 'official-api', sourceUrl: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open', startAt: null, endAt: w.JST('2030-01-17 13:00:00'), paymentStartAt: w.JST('2030-01-19 10:00:00'), paymentEndAt: w.JST('2030-01-21 17:00:00') });
  await run({ rounds: [round], salesFetchedAt: w.T('2030-01-10T00:00:00Z'), complete: true }, '2030-01-10 09:00:00');
  const stale = await run({ rounds: [], salesFetchedAt: w.T('2030-01-18T00:00:00Z'), complete: true }, '2030-01-20 09:00:00');
  assert.equal(stale.snapshotStale, true);
  assert.equal(stale.sent, 0);
  assert.deepEqual(titles(alice), [], 'no official notification can be released using a stale last-known-good snapshot');
});

test('a stale sales snapshot defers queued delivery without consuming attempts, then recovery rechecks cancellation', async () => {
  const { w, world, devices: [alice], run } = await setup();
  const publishedAt = w.T('2030-01-01T04:30:00Z'); // Taiwan 12:30
  const round = w.round({ roundId: 'akb48-69th:ent:retry', origin: 'official-api', sourceUrl: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open',
    startAt: w.JST('2030-01-02 12:00:00'), endAt: w.JST('2030-01-02 17:00:00') });
  const first = { rounds: [round], salesFetchedAt: publishedAt, complete: true };
  await run(first, '2030-01-01 12:30:00'); // persist future events before their start
  alice.fake.status = 503;
  assert.equal((await run(first, '2030-01-02 12:00:01')).retry, 1);
  alice.fake.status = 201;
  const before = (await world.store.deliveryStates('lottery_start:akb48-69th:ent:retry'))[0];
  const stale = await run({ rounds: [], salesFetchedAt: publishedAt, complete: true }, '2030-01-02 15:01:00');
  const held = (await world.store.deliveryStates('lottery_start:akb48-69th:ent:retry'))[0];
  assert.equal(stale.snapshotStale, true);
  assert.equal(stale.deferred, true, 'untrusted source state defers dispatch instead of superseding queued deliveries');
  assert.equal(held.state, 'retry');
  assert.equal(held.attempts, before.attempts, 'a freshness hold does not consume a push retry attempt');
  assert.deepEqual(titles(alice), []);

  const cancelled = { ...round, status: 'cancelled', startAt: null, endAt: null };
  const recovered = await run({ rounds: [cancelled], salesFetchedAt: w.T('2030-01-02T06:02:00Z'), complete: true }, '2030-01-02 15:02:01');
  const final = (await world.store.deliveryStates('lottery_start:akb48-69th:ent:retry'))[0];
  assert.equal(recovered.snapshotStale, false);
  assert.equal(alice.fake.received.length, 0, 'a cancellation confirmed after recovery suppresses the delayed push');
  assert.equal(final.state, 'skipped', 'fresh cancellation evidence resolves the held retry');
});

test('a stale hold lets a recovered corrected deadline reschedule and deliver only the current event', async () => {
  const { w, world, devices: [alice], run } = await setup();
  const publishedAt = w.T('2030-01-01T04:30:00Z');
  const original = w.round({ roundId: 'akb48-69th:ent:corrected', origin: 'official-api', sourceUrl: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open',
    startAt: null, endAt: w.JST('2030-01-02 15:00:00') });
  const sources = { rounds: [original], salesFetchedAt: publishedAt, complete: true };
  await run(sources, '2030-01-01 12:30:00');
  alice.fake.status = 503;
  assert.equal((await run(sources, '2030-01-02 12:00:01')).retry, 1);
  alice.fake.status = 201;
  const stale = await run(sources, '2030-01-02 15:01:00');
  assert.equal(stale.deferred, true);
  const correctedRound = { ...original, endAt: w.JST('2030-01-03 13:00:00'), confirmedAt: w.T('2030-01-02T06:02:00Z') };
  const correctedSources = { rounds: [correctedRound], salesFetchedAt: w.T('2030-01-02T06:02:00Z'), complete: true };
  const recovered = await run(correctedSources, '2030-01-02 15:02:01');
  assert.equal(recovered.snapshotStale, false);
  assert.ok(recovered.rescheduled > 0, 'fresh official correction moves outstanding deliveries to the corrected time');
  await run(correctedSources, '2030-01-03 10:00:01');
  assert.deepEqual(titles(alice), ['抽選即將截止']);
  assert.match(alice.fake.received[0].body, /1\/3 13:00/);
  assert.doesNotMatch(alice.fake.received[0].body, /1\/2 15:00/);
});

test('a stale hold rechecks entitlement on recovery before any delayed delivery', async () => {
  const { w, world, devices: [alice], run } = await setup();
  const publishedAt = w.T('2030-01-01T04:30:00Z');
  const round = w.round({ roundId: 'akb48-69th:ent:revoked', origin: 'official-api', sourceUrl: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open',
    startAt: w.JST('2030-01-02 12:00:00'), endAt: w.JST('2030-01-02 17:00:00') });
  const sources = { rounds: [round], salesFetchedAt: publishedAt, complete: true };
  await run(sources, '2030-01-01 12:30:00');
  alice.fake.status = 503;
  await run(sources, '2030-01-02 12:00:01');
  alice.fake.status = 201;
  await run(sources, '2030-01-02 15:01:00');
  await world.store.setEntitlement('alice', { pro: false, admin: false }, w.T('2030-01-02T06:02:00Z'));
  const result = await run({ ...sources, salesFetchedAt: w.T('2030-01-02T06:02:00Z') }, '2030-01-02 15:02:01');
  assert.equal(result.sent, 0);
  assert.equal(alice.fake.received.length, 0, 'current server-side entitlement is checked after the source recovers');
  assert.equal((await world.store.deliveryStates('lottery_start:akb48-69th:ent:revoked'))[0].state, 'skipped');
});

test('a multi-day source outage preserves official retry state, then recovery never sends an expired event', async () => {
  const { w, world, devices: [alice], run } = await setup();
  const capturedAt = w.T('2030-01-01T04:30:00Z');
  const round = w.round({ roundId: 'akb48-69th:ent:long-outage', origin: 'official-api', sourceUrl: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open',
    startAt: w.JST('2030-01-02 12:00:00'), endAt: w.JST('2030-01-02 17:00:00') });
  const original = { rounds: [round], salesFetchedAt: capturedAt, complete: true };
  await run(original, '2030-01-01 12:30:00');
  alice.fake.status = 503;
  await run(original, '2030-01-02 12:00:01');
  alice.fake.status = 201;
  const before = (await world.store.deliveryStates('lottery_start:akb48-69th:ent:long-outage'))[0];
  const held = await run({ rounds: [], salesFetchedAt: capturedAt, complete: true }, '2030-01-10 12:30:00');
  const after = (await world.store.deliveryStates('lottery_start:akb48-69th:ent:long-outage'))[0];
  assert.equal(held.deferred, true);
  assert.equal(after.state, 'retry');
  assert.equal(after.attempts, before.attempts, 'a long source outage does not consume retry budget or terminally skip the row');

  const recovered = await run({ rounds: [round], salesFetchedAt: w.T('2030-01-10T03:30:00Z'), complete: true }, '2030-01-10 12:35:00');
  assert.equal(recovered.snapshotStale, false);
  assert.equal(alice.fake.received.length, 0, 'the expired start is never sent late after recovery');
  assert.equal((await world.store.deliveryStates('lottery_start:akb48-69th:ent:long-outage'))[0].state, 'skipped');
});

test('a wholly missing curated schedule blocks dispatch until its cancellation evidence returns', async () => {
  const { w, devices: [alice], run } = await setup();
  const result = await run({ curatedMissing: true, rounds: [w.round()], salesFetchedAt: w.T('2030-01-10T00:00:00Z') }, '2030-01-10 10:00:01');
  assert.equal(result.curatedUnavailable, true);
  assert.equal(alice.fake.received.length, 0, 'unknown curated cancellation state must not fail open');
});

// Sales-derived claim reminders carry a reviewed official NEWS url (not OFFICIAL_API_SOURCE) but their date still comes from the sales snapshot.
const claimReminder = w => ({ kind: 'claim_reminder', eventKey: 'claim_reminder:place:700', sourceId: 'place:700', title: '領券提醒', body: '五天後活動',
  sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000001', confirmedAt: w.T('2030-01-01T00:00:00Z'), urlTab: 'schedule',
  fireAt: w.JST('2030-01-20 17:00:00'), expiresAt: w.JST('2030-01-23 17:00:00') });
const reminderSetup = () => setup([['alice', { prefs: { claim_reminder: 1 } }]]);
const reminderState = (world, event) => world.store.deliveryStates(event.eventKey).then(rows => rows[0]);

test('stale or future-dated sales snapshot plans, fans out and sends no claim reminder even with fresh curated evidence', async () => {
  const { w, world, devices: [alice], run } = await reminderSetup();
  const event = claimReminder(w);
  const stale = await run({ claims: [event], curatedFresh: true, salesFetchedAt: w.JST('2030-01-18 12:30:00'), complete: true }, '2030-01-20 17:00:01');
  assert.equal(stale.snapshotStale, true);
  assert.equal(stale.deferred, true);
  assert.equal(stale.events, 0, 'a sales-derived reminder is not even planned from an untrusted snapshot');
  assert.equal(stale.sent, 0);
  const future = await run({ claims: [event], curatedFresh: true, salesFetchedAt: w.JST('2030-01-20 17:30:00'), complete: true }, '2030-01-20 17:00:02');
  assert.equal(future.snapshotStale, true, 'a capture time beyond the allowed clock skew is untrusted too');
  assert.equal(future.sent, 0);
  assert.deepEqual(titles(alice), []);
  assert.deepEqual(await world.store.deliveryStates(event.eventKey), []);
});

test('an already queued claim reminder is deferred by a stale snapshot without consuming attempts, then sent exactly once after recovery', async () => {
  const { w, world, devices: [alice], run } = await reminderSetup();
  const event = claimReminder(w);
  alice.fake.status = 503;
  assert.equal((await run({ claims: [event], salesFetchedAt: w.JST('2030-01-20 12:30:00'), complete: true }, '2030-01-20 17:00:01')).retry, 1);
  alice.fake.status = 201;
  const before = await reminderState(world, event);
  assert.equal(before.state, 'retry');

  const held = await run({ claims: [event], salesFetchedAt: w.JST('2030-01-20 12:30:00'), complete: true }, '2030-01-21 14:30:00');
  const after = await reminderState(world, event);
  assert.equal(held.snapshotStale, true);
  assert.equal(held.deferred, true);
  assert.equal(held.sent, 0);
  assert.equal(after.state, 'retry', 'the held delivery is neither sent nor terminally skipped');
  assert.equal(after.attempts, before.attempts, 'the freshness hold consumes no retry attempt');
  assert.deepEqual(titles(alice), []);

  const recovered = await run({ claims: [event], salesFetchedAt: w.JST('2030-01-21 12:30:00'), complete: true }, '2030-01-21 14:31:00');
  assert.equal(recovered.snapshotStale, false);
  assert.equal(recovered.sent, 1);
  await run({ claims: [event], salesFetchedAt: w.JST('2030-01-21 12:30:00'), complete: true }, '2030-01-21 14:40:00');
  assert.deepEqual(titles(alice), ['領券提醒'], 'recovery delivers once; deduplication prevents a second send');
});

test('after recovery a held claim reminder is revalidated: removed, corrected and unentitled cases never send the old delivery', async () => {
  const held = async () => {
    const ctx = await reminderSetup();
    const event = claimReminder(ctx.w);
    ctx.alice = ctx.devices[0];
    ctx.alice.fake.status = 503;
    await ctx.run({ claims: [event], salesFetchedAt: ctx.w.JST('2030-01-20 12:30:00'), complete: true }, '2030-01-20 17:00:01');
    ctx.alice.fake.status = 201;
    assert.equal((await ctx.run({ claims: [event], salesFetchedAt: ctx.w.JST('2030-01-20 12:30:00'), complete: true }, '2030-01-21 14:30:00')).deferred, true);
    return { ...ctx, event, fresh: ctx.w.JST('2030-01-21 12:30:00') };
  };

  const removed = await held();
  await removed.run({ claims: [], salesFetchedAt: removed.fresh, complete: true }, '2030-01-21 14:31:00');
  assert.equal(removed.alice.fake.received.length, 0, 'a reminder the fresh data no longer lists is never sent');
  assert.equal((await reminderState(removed.world, removed.event)).state, 'skipped');

  const corrected = await held();
  const moved = { ...corrected.event, fireAt: corrected.w.JST('2030-01-22 17:00:00'), expiresAt: corrected.w.JST('2030-01-25 17:00:00') };
  const rescheduled = await corrected.run({ claims: [moved], salesFetchedAt: corrected.fresh, complete: true }, '2030-01-21 14:31:00');
  assert.ok(rescheduled.rescheduled > 0, 'the corrected official time replaces the queued one');
  assert.equal(corrected.alice.fake.received.length, 0, 'nothing is sent at the old time');
  await corrected.run({ claims: [moved], salesFetchedAt: corrected.w.JST('2030-01-22 12:30:00'), complete: true }, '2030-01-22 17:00:01');
  assert.deepEqual(titles(corrected.alice), ['領券提醒']);

  const revoked = await held();
  await revoked.world.store.setEntitlement('alice', { pro: false, admin: false }, revoked.w.JST('2030-01-21 14:00:00'));
  await revoked.run({ claims: [revoked.event], salesFetchedAt: revoked.fresh, complete: true }, '2030-01-21 14:31:00');
  assert.equal(revoked.alice.fake.received.length, 0, 'current entitlement is checked after recovery');
  assert.equal((await reminderState(revoked.world, revoked.event)).state, 'skipped');
});

test('a rolled-back sales snapshot defers queued claim reminders the same way, then a newer snapshot releases them', async () => {
  const { w, world, devices: [alice], run } = await reminderSetup();
  const event = claimReminder(w);
  alice.fake.status = 503;
  await run({ claims: [event], salesFetchedAt: w.JST('2030-01-20 12:30:00'), complete: true }, '2030-01-20 17:00:01');
  alice.fake.status = 201;
  const before = await reminderState(world, event);

  const rolledBack = await run({ claims: [event], salesFetchedAt: w.JST('2030-01-20 12:00:00'), complete: true }, '2030-01-20 17:10:00');
  const after = await reminderState(world, event);
  assert.equal(rolledBack.snapshotStale, false, 'the rolled-back copy is recent; only the high-water mark exposes it');
  assert.equal(rolledBack.snapshotRolledBack, true);
  assert.equal(rolledBack.deferred, true);
  assert.equal(rolledBack.sent, 0);
  assert.equal(after.state, 'retry');
  assert.equal(after.attempts, before.attempts);
  assert.deepEqual(titles(alice), []);

  const recovered = await run({ claims: [event], salesFetchedAt: w.JST('2030-01-20 17:20:00'), complete: true }, '2030-01-20 17:21:00');
  assert.equal(recovered.snapshotRolledBack, false);
  assert.equal(recovered.sent, 1);
  assert.deepEqual(titles(alice), ['領券提醒']);
});

test('an expired curated cancellation also suppresses retained events for its matching official round', async () => {
  const { w, devices: [alice], run } = await setup([['alice', { prefs: { payment_start: 1 } }]]);
  const round = w.round({ roundId: 'akb48-69th:ent:13', origin: 'official-api', sourceUrl: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open', startAt: null,
    endAt: w.JST('2030-01-17 13:00:00'), paymentStartAt: w.JST('2030-01-19 10:00:00'), paymentEndAt: w.JST('2030-01-21 17:00:00') });
  await run({ rounds: [round], salesFetchedAt: w.T('2030-01-10T00:00:00Z') }, '2030-01-10 09:00:00');
  const held = await run({ rounds: [], heldRoundIds: [round.roundId], salesFetchedAt: w.T('2030-01-20T00:00:00Z') }, '2030-01-20 10:00:00');
  assert.equal(held.snapshotStale, false);
  assert.equal(held.sent, 0);
  assert.deepEqual(titles(alice), [], 'a stale cancellation cannot be bypassed by the closed-round LKG retention path');
});

test('a pending/retrying reminder is dropped if the deadline is corrected before it is sent, and cancelled rounds send nothing', async () => {
  const { w, world, devices: [alice], run } = await setup();
  alice.fake.status = 503;
  const sources = { rounds: [w.round({ startAt: null })] };
  assert.equal((await run(sources, '2030-01-17 10:00:00')).retry, 1);
  alice.fake.status = 201;
  const moved = { rounds: [w.round({ startAt: null, endAt: w.JST('2030-01-19 13:00:00'), confirmedAt: w.T('2030-01-17T00:30:00Z') })] };
  const later = await run(moved, '2030-01-17 10:10:00');
  assert.equal(later.rescheduled, 1, 'the unsent reminder moves to the new deadline');
  assert.equal(alice.fake.received.length, 0);
  assert.deepEqual(await world.store.deliveryStates('lottery_soon:test:round:1'), [], 'the queued retry for the old time is dropped');
  await run(moved, '2030-01-19 10:00:30');
  assert.deepEqual(titles(alice), ['抽選即將截止'], 'and it fires 3 hours before the NEW deadline');

  const cancelled = await setup();
  await cancelled.run({ rounds: [cancelled.w.round()] }, '2030-01-10 10:00:00');
  assert.equal(cancelled.devices[0].fake.received.length, 1);
  const stop = await cancelled.run({ rounds: [cancelled.w.round({ status: 'cancelled', confirmedAt: cancelled.w.T('2030-01-11T00:00:00Z') })] }, '2030-01-17 11:00:00');
  assert.equal(stop.events, 0);
  assert.equal(cancelled.devices[0].fake.received.length, 1, 'no reminder or closing notice for a cancelled round');
});

test('users and devices are isolated: only opted-in kinds, only enabled devices, each device exactly once', async () => {
  const { w, devices: [a1, a2, b1, c1], run } = await setup([['alice'], ['alice'], ['bob', { prefs: { lottery_start: 0 } }], ['carol', { prefs: { lottery_start: 0, lottery_soon: 0, lottery_end: 0, claim_notice: 0 } }]]);
  const r = await run({ rounds: [w.round()], announcements: [w.notice()] }, '2030-01-10 10:00:00');
  assert.equal(r.sent, 2);
  assert.equal(a1.fake.received.length, 1); assert.equal(a2.fake.received.length, 1);
  assert.equal(b1.fake.received.length, 0); assert.equal(c1.fake.received.length, 0);
  await run({ rounds: [w.round()], announcements: [w.notice()] }, '2030-01-20 12:05:00');
  assert.deepEqual([a1, a2, b1, c1].map(d => d.fake.received.length), [2, 2, 1, 0]);
  // each device's ciphertext was sent only to its own endpoint (a different key could not decrypt it)
  assert.equal(new Set(world_endpoints(a1, a2, b1)).size, 3);
});
function world_endpoints(...devices) { return devices.map(device => device.endpoint); }

test('turning a kind off, or removing the device, stops delivery - even for a delivery that was already queued', async () => {
  const { w, world, devices: [alice, bob], run } = await setup([['alice'], ['bob']]);
  alice.fake.status = 503; bob.fake.status = 503;
  const sources = { rounds: [w.round({ startAt: null })] };
  await run(sources, '2030-01-17 10:00:00');
  assert.equal(world.requests.length, 2);
  alice.fake.status = 201; bob.fake.status = 201;
  await world.store.setPrefs(alice.id, 'alice', { lottery_start: 1, lottery_soon: 0, lottery_end: 1, claim_notice: 1 }, 1);
  assert.equal(await world.store.removeDevice(bob.id, 'bob'), true);
  const r = await run(sources, '2030-01-17 10:06:00');
  assert.equal(r.sent, 0);
  assert.equal(alice.fake.received.length + bob.fake.received.length, 0);
  assert.equal(await world.store.removeDevice(bob.id, 'alice'), false, 'cannot remove someone else\'s device');
});

test('a preference changed after a delivery was claimed is rechecked before contacting the push service', async () => {
  const { w, world, devices: [alice] } = await setup();
  const now = w.JST('2030-01-17 10:00:00');
  const [{ deriveDueEvents }, { deliverOne }] = await Promise.all([import('../src/deploy/push/schedule.mjs'), import('../src/deploy/push/dispatch.mjs')]);
  const event = deriveDueEvents({ rounds: [w.round({ startAt: null })], now })[0];
  await world.store.insertEvent(event, now);
  await world.store.fanOut(await world.store.getEvent(event.eventKey), now, { entitledSince: 0 });
  // queued while the kind was on; switched off before the delivery is claimed: the claim reads the CURRENT preferences (no cached copy)
  await world.store.setPrefs(alice.id, 'alice', { lottery_start: 1, lottery_soon: 0, lottery_end: 1, claim_notice: 1 }, now + 1);
  const [claimed] = await world.store.claimDue(now + 1, 1);
  const result = await deliverOne(claimed, { store: world.store, vapid: world.vapid, fetchImpl: world.fetchImpl, now: now + 2, current: { rounds: [w.round({ startAt: null })], announcements: [] }, entitlements: await world.store.getEntitlements(['alice']), entitledSince: 0 });
  assert.deepEqual([result.result, result.error], ['skipped', 'preference-off']);
  assert.equal(world.requests.length, 0);
});

test('dead subscriptions (404/410) are disabled, scrubbed and never contacted again; other devices still get the message', async () => {
  const { w, world, devices: [dead, gone, live], run } = await setup([['alice'], ['bob', { status: 410 }], ['carol']]);
  dead.fake.status = 404;
  const r = await run({ rounds: [w.round()] }, '2030-01-10 10:00:00');
  assert.equal(r.gone, 2); assert.equal(r.sent, 1);
  for (const device of [dead, gone]) {
    const row = await world.store.getDevice(device.id);
    assert.equal(row.enabled, 0); assert.equal(row.endpoint, ''); assert.equal(row.p256dh, ''); assert.equal(row.auth, '');
    assert.equal(row.disabled_reason, 'subscription-gone');
  }
  const calls = world.requests.length;
  await run({ rounds: [w.round()] }, '2030-01-10 11:00:00');
  assert.equal(world.requests.length, calls, 'no further requests to dead endpoints');
  assert.equal(live.fake.received.length, 1);
  const logs = (await world.db.prepare('SELECT detail, code FROM push_log').all()).results;
  assert.ok(logs.every(entry => !String(entry.detail).includes('fcm.googleapis.com')), 'logs never contain endpoints');
});

test('transient failures retry with back-off, honour Retry-After, and give up after the attempt limit', async () => {
  const { w, world, devices: [alice], run } = await setup();
  alice.fake.status = 503;
  const sources = { rounds: [w.round({ startAt: null })] };
  assert.equal((await run(sources, '2030-01-17 10:00:00')).retry, 1);
  assert.equal((await run(sources, '2030-01-17 10:00:30')).retry + (await run(sources, '2030-01-17 10:00:31')).sent, 0, 'not retried before the back-off elapses');
  alice.fake.status = 'throw';
  assert.equal((await run(sources, '2030-01-17 10:01:01')).retry, 1);   // 2nd attempt after 60s
  assert.deepEqual((await world.store.deliveryStates('lottery_soon:test:round:1'))[0].attempts, 2);
  alice.fake.status = 201;
  assert.equal((await run(sources, '2030-01-17 10:05:00')).sent, 0, 'second back-off is 5 minutes');
  assert.equal((await run(sources, '2030-01-17 10:06:10')).sent, 1);
  assert.equal(alice.fake.received.length, 1);

  const limited = await setup();
  limited.devices[0].fake.status = 429; limited.devices[0].fake.retryAfter = 1800;
  const s2 = { rounds: [limited.w.round({ startAt: null })] };
  await limited.run(s2, '2030-01-17 10:00:00');
  assert.equal((await limited.run(s2, '2030-01-17 10:20:00')).retry, 0, 'Retry-After is respected');
  assert.equal((await limited.run(s2, '2030-01-17 10:31:00')).retry, 1);

  const doomed = await setup();
  doomed.devices[0].fake.status = 500;
  const s3 = { rounds: [doomed.w.round({ startAt: null })] };
  let totals = { retry: 0, failed: 0 };
  for (const at of ['10:00:00', '10:02:00', '10:10:00', '10:45:00', '12:50:00', '12:55:00']) {
    const r = await doomed.run(s3, '2030-01-17 ' + at);
    totals.retry += r.retry; totals.failed += r.failed;
  }
  assert.deepEqual(totals, { retry: 4, failed: 1 });
  assert.equal((await doomed.world.store.deliveryStates('lottery_soon:test:round:1'))[0].state, 'failed');
  assert.equal(doomed.world.requests.length, 5);
});

test('a fatal push-service answer (bad VAPID / payload) is not retried; an expired event is never delivered late', async () => {
  const { w, world, devices: [alice], run } = await setup();
  alice.fake.status = 403;
  const sources = { rounds: [w.round({ startAt: null })] };
  const r = await run(sources, '2030-01-17 10:00:00');
  assert.equal(r.failed, 1);
  assert.equal(world.requests.length, 1);
  assert.equal((await world.store.getDevice(alice.id)).enabled, 1, 'a configuration error must not disable the user\'s device');

  const late = await setup();
  late.devices[0].fake.status = 503;
  const s = { rounds: [late.w.round({ startAt: null })] };
  await late.run(s, '2030-01-17 12:00:00');
  late.devices[0].fake.status = 201;
  await late.run(s, '2030-01-17 13:30:00');
  assert.deepEqual(late.devices[0].fake.received.map(m => m.title), ['抽選已截止'], 'the stale reminder expired at the deadline; only the end notice arrives');
});

test('concurrent dispatchers (several workers at once) deliver every message exactly once', async () => {
  const { w, world, devices, run } = await setup([['u1'], ['u2'], ['u3'], ['u4'], ['u5']]);
  const sources = { rounds: [w.round()], announcements: [] };
  const results = await Promise.all(Array.from({ length: 6 }, () => run(sources, '2030-01-10 10:00:00')));
  assert.equal(results.reduce((n, r) => n + r.sent, 0), 5);
  for (const device of devices) assert.equal(device.fake.received.length, 1);
  assert.equal(world.requests.length, 5);
  const events = (await world.db.prepare('SELECT COUNT(*) AS n FROM events').first()).n;
  assert.equal(events, 3, 'start, reminder and end are recorded once each however many workers race');
});

test('a worker that dies mid-send is recovered after its lease expires, without double sending to others', async () => {
  const { w, world, devices: [alice, bob], run } = await setup([['alice'], ['bob']]);
  const sources = { rounds: [w.round()] };
  // simulate a crash: events are recorded and fanned out, one delivery is claimed (leased) but never finished
  const [{ deriveDueEvents }] = [await import('../src/deploy/push/schedule.mjs')];
  const now = w.JST('2030-01-10 10:00:00');
  for (const event of deriveDueEvents({ rounds: sources.rounds, now })) await world.store.insertEvent(event, now);
  for (const event of await world.store.pendingFanOut(now)) await world.store.fanOut(event, now, { entitledSince: 0 });
  const claimed = await world.store.claimDue(now, 1);
  assert.equal(claimed.length, 1);
  const during = await run(sources, '2030-01-10 10:00:20');
  assert.equal(during.sent, 1, 'only the unclaimed delivery is sent while the lease is live');
  const after = await run(sources, '2030-01-10 10:02:00');
  assert.equal(after.sent, 1, 'the abandoned delivery is retaken after the lease');
  assert.equal(alice.fake.received.length, 1); assert.equal(bob.fake.received.length, 1);
});

test('a stale claimant cannot finish a delivery after a later Worker acquired its expired lease', async () => {
  const { w, world, run } = await setup();
  const sources = { rounds: [w.round()] };
  const now = w.JST('2030-01-10 10:00:00');
  const [{ deriveDueEvents }] = [await import('../src/deploy/push/schedule.mjs')];
  for (const event of deriveDueEvents({ rounds: sources.rounds, now })) await world.store.insertEvent(event, now);
  for (const event of await world.store.pendingFanOut(now)) await world.store.fanOut(event, now, { entitledSince: 0 });
  const first = await world.store.claimDue(now, 1);
  const second = await world.store.claimDue(now + 60_001, 1);
  assert.equal(first[0].attempts, 1);
  assert.equal(second[0].attempts, 2);
  assert.equal(await world.store.finishDelivery(first[0].event_key, first[0].device_id, { attempt: first[0].attempts, state: 'sent', now: now + 60_002 }), false);
  const state = (await world.store.deliveryStates(first[0].event_key))[0];
  assert.equal(state.state, 'sending');
  assert.equal(state.attempts, 2);
});

test('a device registered after an event was announced does not receive that old event', async () => {
  const { w, world, devices: [early], run } = await setup([['alice', { now: 0 }]]);
  const sources = { rounds: [w.round()] };
  await run(sources, '2030-01-10 10:00:00');
  const late = await world.addDevice('bob', { now: w.JST('2030-01-10 12:00:00') });
  await run(sources, '2030-01-10 12:30:00');
  assert.equal(early.fake.received.length, 1);
  assert.equal(late.fake.received.length, 0);
});

test('synthetic events are labelled so they cannot be mistaken for real announcements', async () => {
  const { w, devices: [alice], run } = await setup();
  await run({ rounds: [w.round()] }, '2030-01-10 10:00:00', { synthetic: true });
  assert.match(alice.fake.received[0].title, /^【Preview 合成資料】/);
});
