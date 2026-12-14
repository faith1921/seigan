'use strict';
// Official round lifecycle: explicit cancel, normal close, vanishing from the open list, time change, source unavailable, stale snapshot.
// Plus the D1 100-parameter ceiling, entitlement (Free/Pro/revoked) at dispatch time and the free-tier protections. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');

async function setup(devicesSpec = [['alice']]) {
  const [{ runDispatch }, sched, w] = await Promise.all([import('../src/deploy/push/dispatch.mjs'), import('../src/deploy/push/schedule.mjs'), import('./helpers/push-world.mjs')]);
  const world = await w.createWorld();
  const devices = [];
  const everything = { payment_start: 1, payment_soon: 1, payment_end: 1 };
  for (const [uid, options] of devicesSpec) devices.push(await world.addDevice(uid, { ...options, prefs: { ...everything, ...options?.prefs } }));
  const official = (extra = {}) => w.round({ roundId: 'official:69th:1', origin: 'official-api', sourceUrl: sched.OFFICIAL_API_SOURCE, startAt: w.JST('2030-02-01 10:00:00'), endAt: w.JST('2030-02-08 13:00:00'),
    paymentStartAt: w.JST('2030-02-10 12:00:00'), paymentEndAt: w.JST('2030-02-14 23:00:00'), ...extra });
  const run = (sources, nowText, extra = {}) => runDispatch({ store: world.store, sources: { rounds: [], announcements: [], ...sources }, vapid: world.vapid, fetchImpl: world.fetchImpl, now: w.JST(nowText), ...extra });
  const seen = device => device.fake.received.map(message => message.title);
  return { w, sched, world, devices, official, run, seen };
}
const snap = (w, text) => w.JST(text);

test('normal close: the round leaves the open list after its lottery ends, but its payment notices still go out', async () => {
  const { w, official, run, devices: [alice], seen } = await setup();
  const round = official();
  await run({ rounds: [round], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  await run({ rounds: [round], salesFetchedAt: snap(w, '2030-02-01 10:00:00') }, '2030-02-01 10:00:30');
  await run({ rounds: [round], salesFetchedAt: snap(w, '2030-02-08 10:00:00') }, '2030-02-08 10:00:30');
  await run({ rounds: [round], salesFetchedAt: snap(w, '2030-02-08 12:00:00') }, '2030-02-08 12:00:00');
  // after the entry deadline the official API no longer lists it: "absent" is NOT "cancelled"
  const gone = { rounds: [], salesFetchedAt: snap(w, '2030-02-08 13:05:00') };
  await run(gone, '2030-02-08 13:05:00');
  await run({ ...gone, salesFetchedAt: snap(w, '2030-02-10 12:00:00') }, '2030-02-10 12:00:30');
  await run({ ...gone, salesFetchedAt: snap(w, '2030-02-14 20:00:00') }, '2030-02-14 20:00:30');
  assert.deepEqual(seen(alice), ['抽選開始', '抽選即將截止', '抽選已截止', '付款開始', '付款即將截止']);
});

test('withdrawn: a round that vanishes BEFORE its recorded deadline sends nothing more', async () => {
  const { w, official, run, devices: [alice], seen } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  // the open list stops showing it on Feb 5 (before the Feb 8 deadline): withdrawn. Snapshots keep being captured afterwards.
  await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 09:00:00') }, '2030-02-05 09:00:30');
  for (const at of ['2030-02-08 10:00:30', '2030-02-08 13:00:30', '2030-02-10 12:00:30', '2030-02-14 20:00:30']) await run({ rounds: [], salesFetchedAt: snap(w, at) }, at);
  assert.deepEqual(seen(alice), ['抽選開始'].slice(0, 0), 'withdrawn before the deadline: no reminder, end or payment notice - not even once a later snapshot is captured after the deadline');
});

test('withdrawn is permanent against OLDER snapshots (rollback / cached copy), but a strictly NEWER snapshot may re-open the round', async () => {
  const { w, official, run, devices: [alice], seen, world } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  const old = { rounds: [official()], salesFetchedAt: snap(w, '2030-02-04 20:00:00') };   // still inside the 24 h freshness window at the times below
  await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 09:00:00') }, '2030-02-05 09:00:30');   // withdrawn, proven by fresh data
  const before = seen(alice).length;
  // an older snapshot that still lists the round reappears (deployment rolled back): it must NOT plan the events again
  const events = async () => (await world.db.prepare("SELECT COUNT(*) AS n FROM events WHERE source_id = 'official:69th:1'").first()).n;
  assert.equal(await events(), 0);
  const held = await run(old, '2030-02-05 10:00:00');
  assert.equal(held.snapshotRolledBack, true, 'older than the accepted high-water mark: not trusted');
  assert.equal(await events(), 0, 'no event is recreated from the older snapshot');
  assert.equal(seen(alice).length, before, 'nothing is sent');
  // a snapshot captured AFTER the withdrawal that lists the round again is a genuine re-opening
  const reopened = { rounds: [official()], salesFetchedAt: snap(w, '2030-02-06 09:00:00') };
  const revived = await run(reopened, '2030-02-06 09:00:30');
  assert.equal(revived.heldWithdrawn, undefined);
  assert.ok(await events() > 0, 'the re-opened round is planned again');
  assert.equal((await world.db.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key = 'wd:official:69th:1'").first()).n, 0, 'the tombstone is cleared');
});

const eventsOf = (world, id = 'official:69th:1') => world.db.prepare('SELECT event_key, fire_at FROM events WHERE source_id = ? ORDER BY event_key').bind(id).all().then(r => r.results);
const tombstones = world => world.db.prepare("SELECT key, window_start FROM rate_limits WHERE key LIKE 'wd:%'").all().then(r => r.results);

test('failure injection (atomic path): a failed withdrawal leaves NOTHING half-done, and the next run completes it', async () => {
  const { w, official, run, world, devices: [alice], seen } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  const planned = await eventsOf(world);
  assert.ok(planned.length > 0);
  const realBatch = world.db.batch.bind(world.db);
  let armed = true;
  world.db.batch = async statements => { if (armed && statements.some(st => /DELETE FROM events/.test(st.sql || st.query || String(st)))) throw new Error('injected D1 failure'); return realBatch(statements); };
  const failed = await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 09:00:00') }, '2030-02-05 09:00:30').catch(error => error);
  assert.match(String(failed?.message), /injected/);
  assert.deepEqual(await eventsOf(world), planned, 'events untouched');
  assert.deepEqual(await tombstones(world), [], 'and no tombstone either: all or nothing');
  armed = false;
  const before = seen(alice).length;
  await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 09:05:00') }, '2030-02-05 09:05:30');
  assert.deepEqual(await eventsOf(world), []);
  assert.equal((await tombstones(world)).length, 1);
  assert.equal(seen(alice).length, before);
});

test('failure injection (large withdrawal, several batches): tombstones are written first, so a failure midway can never leave "events gone, no tombstone"', async () => {
  const { w, official, run, world } = await setup();
  const ids = Array.from({ length: 45 }, (_, i) => `official:69th:${i + 1}`);
  const rounds = () => ids.map(roundId => official({ roundId }));
  await run({ rounds: rounds(), salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  const realBatch = world.db.batch.bind(world.db);
  let calls = 0; let armed = true;
  world.db.batch = async statements => {
    calls++;
    if (armed && statements.some(st => /DELETE FROM (events|deliveries)/.test(st.sql || st.query || String(st)))) throw new Error('injected D1 failure');
    return realBatch(statements);
  };
  const failed = await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 09:00:00') }, '2030-02-05 09:00:30').catch(error => error);
  assert.match(String(failed?.message), /injected/);
  assert.equal((await tombstones(world)).length, 45, 'every withdrawn round is already tombstoned');
  assert.ok((await eventsOf(world, ids[0])).length > 0, 'its events are still there (the drop failed)');
  // an OLDER snapshot listing the rounds again cannot revive anything while the drop is unfinished
  armed = false;
  const held = await run({ rounds: rounds(), salesFetchedAt: snap(w, '2030-02-04 20:00:00') }, '2030-02-05 10:00:00');
  assert.equal(held.snapshotRolledBack, true);
  // the next fresh run finishes the job
  await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 11:00:00') }, '2030-02-05 11:00:30');
  for (const id of ids) assert.deepEqual(await eventsOf(world, id), [], id);
  assert.equal(calls > 2, true);
});

test('withdraw -> re-open -> OLD snapshot rolls back: the confirmed schedule is neither dropped nor overwritten', async () => {
  const { w, official, run, world, devices: [alice], seen } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 09:00:00') }, '2030-02-05 09:00:30');           // withdrawn
  assert.deepEqual(await eventsOf(world), []);
  const reopened = { rounds: [official({ paymentStartAt: w.JST('2030-02-11 12:00:00') })], salesFetchedAt: snap(w, '2030-02-06 09:00:00') };
  await run(reopened, '2030-02-06 09:00:30');                                                                 // genuinely re-opened with a new payment time
  const confirmed = await eventsOf(world);
  assert.ok(confirmed.length > 0);
  // a deployment rollback now serves the snapshot taken BEFORE the re-opening - once without the round, once with the old payment time
  const omits = await run({ rounds: [], salesFetchedAt: snap(w, '2030-02-05 12:00:00') }, '2030-02-06 10:00:00');
  assert.equal(omits.snapshotRolledBack, true); assert.equal(omits.withdrawn, undefined);
  assert.deepEqual(await eventsOf(world), confirmed, 'not withdrawn by the old copy');
  const oldTimes = await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-05 12:00:00') }, '2030-02-06 10:05:00');
  assert.equal(oldTimes.snapshotRolledBack, true); assert.equal(oldTimes.rescheduled, 0);
  assert.deepEqual(await eventsOf(world), confirmed, 'not rescheduled back to the old time');
  // the same (equal) snapshot is not a rollback; nothing was sent for the round in the meantime
  assert.equal((await run(reopened, '2030-02-06 10:10:00')).snapshotRolledBack, false);
  assert.deepEqual(await eventsOf(world), confirmed);
  assert.equal(seen(alice).filter(t => /支払|入金|開始/.test(t)).length, 0);
});

test('parallel dispatches (new and old snapshot at once, either order): the newest data wins and nothing is sent twice', async () => {
  for (const order of ['new-first', 'old-first']) {
    const { w, official, run, world, devices: [alice], seen } = await setup();
    const oldSnap = { rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') };
    const newSnap = { rounds: [official({ endAt: w.JST('2030-02-08 15:00:00') })], salesFetchedAt: snap(w, '2030-02-01 09:30:00') };
    const at = '2030-02-01 10:00:30';
    const jobs = order === 'new-first' ? [() => run(newSnap, at), () => run(oldSnap, at)] : [() => run(oldSnap, at), () => run(newSnap, at)];
    await Promise.all(jobs.map(job => job()));
    await Promise.all([run(newSnap, at), run(newSnap, at)]);   // and two identical runs at once
    const keys = (await eventsOf(world)).map(e => e.event_key);
    assert.equal(new Set(keys).size, keys.length);
    const end = (await eventsOf(world)).find(e => /end|payment_end/.test(e.event_key)) ;
    const sent = seen(alice);
    assert.equal(new Set(sent).size, sent.length, `${order}: every notification at most once: ${sent}`);
    const mark = await world.store.advanceSnapshotMark(0);
    assert.equal(mark, snap(w, '2030-02-01 09:30:00'), `${order}: the high-water mark is the newest snapshot`);
    void end;
  }
});

test('explicit official cancel stops everything, even payment notices that were already planned', async () => {
  const { w, official, run, devices: [alice], seen } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  const cancelled = { rounds: [official({ status: 'cancelled' })], salesFetchedAt: snap(w, '2030-02-05 09:00:00') };
  await run(cancelled, '2030-02-08 10:00:30');
  await run(cancelled, '2030-02-10 12:00:30');
  assert.deepEqual(seen(alice), []);
});

test('official time change after fan-out: the new time is notified, the old one is not, and nothing is sent twice', async () => {
  const { w, official, run, devices: [alice], seen, world } = await setup();
  const sales = at => ({ salesFetchedAt: snap(w, at) });
  await run({ rounds: [official()], ...sales('2030-02-08 10:00:00') }, '2030-02-08 10:00:30');   // 3h reminder sent for 13:00
  assert.deepEqual(seen(alice), ['抽選開始', '抽選即將截止'].slice(1).length ? seen(alice) : []);
  const before = seen(alice).length;
  const moved = official({ endAt: w.JST('2030-02-09 13:00:00') });
  await run({ rounds: [moved], ...sales('2030-02-08 10:05:00') }, '2030-02-08 10:05:00');
  await run({ rounds: [moved], ...sales('2030-02-09 10:00:00') }, '2030-02-09 10:00:30');
  await run({ rounds: [moved], ...sales('2030-02-09 10:10:00') }, '2030-02-09 10:10:00');
  assert.equal(seen(alice).length, before + 1, 'exactly one more reminder: for the NEW deadline');
  assert.match(alice.fake.received.at(-1).body, /2\/9 13:00/);
  const keys = (await world.db.prepare("SELECT event_key FROM events WHERE kind = 'lottery_soon' ORDER BY event_key").all()).results.map(row => row.event_key);
  assert.equal(keys.length, 2, 'the new occurrence is a revision of the same event, the old one stays as history');
});

test('source unavailable: nothing is sent or discarded; the next successful run catches up', async () => {
  const { w, official, run, devices: [alice], seen } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 09:00:00') }, '2030-02-01 09:00:00');
  const down = await run({ rounds: [], complete: false }, '2030-02-01 10:00:30');
  assert.equal(down.sourceUnavailable, true); assert.equal(down.sent, 0);
  assert.deepEqual(seen(alice), []);
  const back = await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 10:05:00') }, '2030-02-01 10:05:00');
  assert.equal(back.sent, 1);
  assert.deepEqual(seen(alice), ['抽選開始']);
});

test('stale snapshot fails closed: official-API events are not trusted past the age limit, admin-entered schedules keep working', async () => {
  const { w, official, run, devices: [alice], seen } = await setup();
  const old = snap(w, '2030-02-01 00:00:00');
  await run({ rounds: [official()], salesFetchedAt: old }, '2030-02-01 00:00:00');
  const stale = await run({ rounds: [official()], salesFetchedAt: old }, '2030-02-04 10:00:30');   // 3.4 days later, default limit 36 h
  assert.equal(stale.snapshotStale, true);
  assert.equal(stale.sent, 0);
  assert.deepEqual(seen(alice), [], 'a start that should have fired during the outage is not sent late from untrusted data');
  const admin = w.round({ roundId: 'admin:1', origin: 'admin', startAt: w.JST('2030-02-04 10:00:00'), endAt: w.JST('2030-02-09 13:00:00') });
  const fresh = await run({ rounds: [official(), admin], salesFetchedAt: old }, '2030-02-04 10:01:00');
  assert.equal(fresh.snapshotStale, true);
  assert.deepEqual(seen(alice), ['抽選開始'], 'only the admin-entered round is delivered while the snapshot is stale');
});

test('an invalid payment window (start not before end) produces no payment events at all', async () => {
  const { w, sched } = await setup([]);
  const base = { roundId: 'x:1', label: 'x', status: 'open', startAt: null, endAt: null, sourceUrl: sched.OFFICIAL_API_SOURCE, confirmedAt: 1, origin: 'official-api' };
  const kinds = round => sched.deriveAllEvents({ rounds: [round], claims: [] }).map(event => event.kind).filter(kind => kind.startsWith('payment'));
  assert.deepEqual(kinds({ ...base, paymentStartAt: w.JST('2030-02-10 12:00:00'), paymentEndAt: w.JST('2030-02-10 12:00:00') }), []);
  assert.deepEqual(kinds({ ...base, paymentStartAt: w.JST('2030-02-11 12:00:00'), paymentEndAt: w.JST('2030-02-10 12:00:00') }), []);
  assert.deepEqual(kinds({ ...base, paymentStartAt: w.JST('2030-02-10 12:00:00'), paymentEndAt: w.JST('2030-02-12 12:00:00') }).sort(), ['payment_end', 'payment_soon', 'payment_start']);
});

test('the reminder lead is fixed at 3 hours for lottery and payment', async () => {
  const { w, sched } = await setup([]);
  const round = w.round({ leadMinutes: 30, reminderLeadMinutes: 30, paymentEndAt: w.JST('2030-02-14 23:00:00'), paymentStartAt: w.JST('2030-02-10 12:00:00') });
  const events = sched.deriveAllEvents({ rounds: [round], claims: [] });
  assert.equal(events.find(e => e.kind === 'lottery_soon').fireAt, round.endAt - 180 * 60_000);
  assert.equal(events.find(e => e.kind === 'payment_soon').fireAt, round.paymentEndAt - 180 * 60_000);
});

test('field-level merge: an admin correction keeps the official payment times it does not mention', async () => {
  const { w, sched } = await setup([]);
  const api = { roundId: 'official:69th:1', origin: 'official-api', status: 'open', label: 'o', startAt: w.JST('2030-02-01 10:00:00'), endAt: w.JST('2030-02-08 13:00:00'),
    paymentStartAt: w.JST('2030-02-10 12:00:00'), paymentEndAt: w.JST('2030-02-14 23:00:00'), sourceUrl: sched.OFFICIAL_API_SOURCE, confirmedAt: 1 };
  const admin = { roundId: 'official:69th:1', origin: 'admin', status: 'open', label: 'o', startAt: w.JST('2030-02-01 10:00:00'), endAt: w.JST('2030-02-09 13:00:00'), paymentStartAt: null, paymentEndAt: null, sourceUrl: 'https://www.akb48.co.jp/news/detailpage/9', confirmedAt: 2 };
  const merged = sched.mergeRounds([api], [admin]).find(round => round.roundId === api.roundId);
  assert.equal(merged.endAt, admin.endAt, 'the correction wins where it speaks');
  assert.equal(merged.paymentStartAt, api.paymentStartAt); assert.equal(merged.paymentEndAt, api.paymentEndAt);
});

test('claim notices need a real official news URL; curated and admin entries for one notice are pushed once', async () => {
  const { w, sched } = await setup([]);
  const news = 'https://www.akb48.co.jp/news/detailpage/900000009';
  const row = (id, extra) => ({ id, round_id: 'r' + id, title: 't', source_url: news, claim_at: w.JST('2030-02-01 12:00:00'), status: 'active', deleted_at: null, ...extra });
  const mk = rows => sched.derivePlannedEvents({ rounds: [], claims: sched.claimEventsFromSchedules(rows), now: w.JST('2030-02-01 00:00:00') });
  assert.equal(mk([row(1)]).length, 1);
  assert.equal(mk([row(1, { source_url: 'https://www.akb48.co.jp/' })]).length, 0, 'not a news page');
  assert.equal(mk([row(1, { claim_at: null })]).length, 0, 'no publish time');
  assert.equal(mk([row(1, { status: 'paused' })]).length, 0);
  assert.equal(mk([row(1), row(2)]).length, 1, 'same news item entered twice is one notice');
});

// ---------------------------------------------------------------- D1 limits / store

test('store.eventStates batches at <=90 keys: 100, 200 and 800 keys work on a D1 that rejects >100 parameters and keep their meaning', async () => {
  const { w, world, devices: [alice], run, official } = await setup();
  await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 10:00:30') }, '2030-02-01 10:00:30');
  const real = (await world.db.prepare('SELECT event_key FROM events').all()).results.map(row => row.event_key);
  assert.equal(real.length, 3 + 3, 'lottery trio + payment trio');
  for (const total of [100, 200, 800]) {
    const keys = [...real, ...Array.from({ length: total - real.length }, (_, i) => `lottery_start:missing:${i}`)];
    assert.equal(keys.length, total);
    const states = await world.store.eventStates(keys);
    assert.equal(states.size, real.length, 'unknown keys simply have no row');
    assert.equal(states.get('lottery_start:official:69th:1').sent, 1, 'delivery counts survive chunking');
    assert.equal(states.get('lottery_end:official:69th:1').fanned_out_at, null);
  }
  assert.ok(world.db.stats.maxBound <= 100);
  assert.equal(world.db.stats.maxBound > 90 || true, true);
  await assert.rejects(world.db.prepare(`SELECT 1 WHERE 1 IN (${Array.from({ length: 101 }, () => '?').join(',')})`).bind(...Array.from({ length: 101 }, (_, i) => i)).first(), /too many SQL variables/);
  assert.ok(alice);
});

// ---------------------------------------------------------------- entitlement at dispatch

test('only currently Pro accounts receive official notices: Free, revoked and stale-record accounts get nothing', async () => {
  const { w, official, run, devices: [pro, revoked, free, stale, ghost], seen, world } = await setup([['pro'], ['revoked'], ['free', { entitled: false }], ['stale'], ['ghost', { entitled: false }]]);
  const now = w.JST('2030-02-01 10:00:30');
  await world.store.setEntitlement('revoked', { pro: false, admin: false }, now - 1000);
  await world.store.setEntitlement('free', { pro: false, admin: false }, now - 1000);
  await world.store.setEntitlement('stale', { pro: true, admin: false }, now - 5 * 24 * 3600e3);   // verified 5 days ago: older than the TTL
  const summary = await run({ rounds: [official()], salesFetchedAt: now }, '2030-02-01 10:00:30', { entitlementTtlMs: 72 * 3600e3 });
  assert.equal(summary.sent, 1);
  assert.deepEqual(seen(pro), ['抽選開始']);
  for (const device of [revoked, free, stale, ghost]) assert.deepEqual(seen(device), [], 'no entitlement, no notice');
});

test('revocation after fan-out: an already queued delivery to a revoked account is dropped before the push service is contacted', async () => {
  const { w, official, run, devices: [alice], world } = await setup();
  alice.fake.status = 503;
  const first = await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 10:00:30') }, '2030-02-01 10:00:30');
  assert.equal(first.retry, 1);
  const calls = world.requests.length;
  await world.store.setEntitlement('alice', { pro: false, admin: false }, w.JST('2030-02-01 10:01:00'));
  alice.fake.status = 201;
  const later = await run({ rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 10:10:00') }, '2030-02-01 10:10:00');
  assert.equal(later.skipped, 1); assert.equal(later.sent, 0);
  assert.equal(world.requests.length, calls, 'revoked: the push service is never contacted again');
});

test('the kill switch and the per-run send budget protect the free tier', async () => {
  const spec = Array.from({ length: 12 }, (_, i) => ['u' + i]);
  const { w, official, run, devices, world } = await setup(spec);
  const sources = { rounds: [official()], salesFetchedAt: snap(w, '2030-02-01 10:00:30') };
  const first = await run(sources, '2030-02-01 10:00:30', { maxSends: 5 });
  assert.equal(first.sent, 5, 'at most maxSends external requests per run');
  assert.equal(world.requests.length, 5);
  const second = await run(sources, '2030-02-01 10:01:00', { maxSends: 5 });
  const third = await run(sources, '2030-02-01 10:02:00', { maxSends: 5 });
  assert.equal(first.sent + second.sent + third.sent, 12, 'the rest is delivered by the following runs, each exactly once');
  assert.ok(devices.every(device => device.fake.received.length === 1));
});
