'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('./helpers/push-api-world.mjs');
const JST = text => Date.parse(text.replace(' ', 'T') + ':00+09:00');
const form = (extra = {}) => ({
  title: '合成輪次 A', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000001', roundId: 'test:round:a',
  start: { date: '2030-01-10', time: '10:00' }, end: { date: '2030-01-17', time: '13:00' }, ...extra,
});
const admin = (t, route, body, method = 'POST', uid = 'root') => t.call(method, route, { uid, body });

test('ADMIN ONLY: decided on the server from the verified uid; being an allow-listed tester is not enough', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  assert.equal((await t.call('GET', 'me', { uid: 'alice' })).body.admin, false);
  assert.equal((await t.call('GET', 'me', { uid: 'root' })).body.admin, true);
  for (const [route, body, method] of [['admin-schedules', undefined, 'GET'], ['admin-schedules', form(), 'POST'], ['admin-preview', form(), 'POST'], ['admin-schedule-update', { id: 'x', version: 1 }, 'POST'], ['admin-schedule-delete', { id: 'x' }, 'POST'], ['admin-claim-now', { id: 'x' }, 'POST']]) {
    const denied = await admin(t, route, body, method, 'alice');
    assert.equal(denied.status, 403, `${route} for a plain tester`); assert.equal(denied.body.error, 'not-admin');
    assert.equal((await t.call(method, route, { body })).status, 401, `${route} without a token`);
    assert.equal((await admin(t, route, body, method, 'mallory')).status, 403, `${route} for a stranger`);
  }
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM schedules').first()).n, 0, 'nothing was written by the denied calls');
  assert.equal((await admin(t, 'admin-schedules', form(), 'POST', 'root')).status, 201);
  assert.equal((await t.call('POST', 'admin-schedules', { uid: 'root', body: form({ roundId: 'test:round:b' }), origin: 'https://evil.example' })).status, 403, 'CSRF');
  const noAdmins = await setupApi({ admins: '' });
  assert.equal((await noAdmins.call('GET', 'me', { uid: 'root' })).body.admin, false, 'PUSH_ALLOWED_UIDS is never an administrator list');
  assert.equal((await admin(noAdmins, 'admin-schedules', undefined, 'GET', 'root')).status, 403);
  const outsider = await setupApi({ testers: 'alice', admins: 'root' });
  assert.equal((await admin(outsider, 'admin-schedules', undefined, 'GET', 'root')).status, 403, 'an admin must also be a registered Preview tester');
});

test('create: Japan-time input becomes UTC, the view shows Japan and Taiwan time, and the three notifications are generated automatically', async () => {
  const { setupApi } = await load();
  const t = await setupApi({ now: Date.UTC(2030, 0, 9, 3) });
  const created = await admin(t, 'admin-schedules', form({ claim: { date: '2030-01-09', time: '11:00' } }));
  assert.equal(created.status, 201);
  const s = created.body.schedule;
  assert.deepEqual([s.start, s.end, s.claim], [{ date: '2030-01-10', time: '10:00' }, { date: '2030-01-17', time: '13:00' }, { date: '2030-01-09', time: '11:00' }]);
  assert.equal(s.startAt, JST('2030-01-10 10:00')); assert.equal(s.endAt, JST('2030-01-17 13:00'));
  assert.deepEqual(s.events.map(e => e.label), ['領券公告', '抽選開始通知', '截止前提醒', '抽選截止通知'], 'one start/end pair produces all three, no manual entries');
  assert.deepEqual(s.events.map(e => e.fireAt), [JST('2030-01-09 11:00'), JST('2030-01-10 10:00'), JST('2030-01-17 10:00'), JST('2030-01-17 13:00')], 'reminder = 3 hours before the deadline');
  assert.match(s.events[2].when, /日本時間 1\/17 10:00（台灣時間 09:00）/);
  assert.ok(s.events.slice(1).every(e => e.status === 'upcoming'));
  assert.equal(JSON.stringify(created.body).includes('root'), false, 'no uid in the response');
  assert.equal((await admin(t, 'admin-schedules', form())).body.error, 'round-id-exists');
  assert.equal((await admin(t, 'admin-schedules', undefined, 'GET')).body.schedules.length, 1);
});

test('validation: official sources only, sane ids and times', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  for (const [extra, code] of [
    [{ sourceUrl: 'https://evil.example/news/1' }, 'bad-source-url'], [{ sourceUrl: 'http://www.akb48.co.jp/x' }, 'bad-source-url'], [{ sourceUrl: '' }, 'bad-source-url'],
    [{ roundId: 'Bad Id' }, 'bad-round-id'], [{ roundId: 'ab' }, 'bad-round-id'], [{ title: '' }, 'bad-title'],
    [{ end: { date: '2030-01-09', time: '10:00' } }, 'end-before-start'], [{ start: { date: '2030-02-30', time: '10:00' } }, 'bad-start'], [{ end: { date: '2030-01-17', time: '25:00' } }, 'bad-end'],
    [{ start: undefined, end: undefined }, 'no-times'], [{ leadMinutes: 1 }, 'bad-lead'], [{ leadMinutes: 60 }, 'bad-lead'], [{ claim: { date: '2030-02-01', time: '10:00' } }, 'claim-in-future'], [{ sourceUrl: 'https://www.akb48.co.jp/', claim: { date: '2030-01-09', time: '09:00' } }, 'claim-needs-news-url'], [{ notes: 'x'.repeat(201) }, 'bad-notes'], [{ status: 'weird' }, 'bad-status'],
  ]) {
    const r = await admin(t, 'admin-schedules', form(extra));
    assert.equal(r.status, 400, JSON.stringify(extra)); assert.equal(r.body.error, code, JSON.stringify(extra));
  }
  const preview = await admin(t, 'admin-preview', form());
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.events.map(e => e.label), ['抽選開始通知', '截止前提醒', '抽選截止通知']);
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM schedules').first()).n, 0, 'previewing writes nothing');
});

test('the schedule drives real notifications: start, 3-hour reminder, end and claim - each once, to opted-in devices, per D1', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  const other = await t.subscribe('bob', { lottery_start: false, lottery_soon: true, lottery_end: true, claim_notice: false });
  assert.equal((await admin(t, 'admin-schedules', form())).status, 201);
  const at = text => { t.setClock(JST(text)); return t.dispatch(); };
  assert.equal((await at('2030-01-10 09:59')).body.summary.sent, 0);
  assert.equal((await at('2030-01-10 10:00')).body.summary.sent, 1, 'start: bob opted out');
  await at('2030-01-10 10:05'); await at('2030-01-10 15:00');
  assert.deepEqual(dev.fake.received.map(m => m.title), ['抽選開始']);
  await at('2030-01-17 10:00'); await at('2030-01-17 11:00');
  await at('2030-01-17 13:00'); await at('2030-01-17 13:05');
  assert.deepEqual(dev.fake.received.map(m => m.title), ['抽選開始', '抽選即將截止', '抽選已截止']);
  assert.deepEqual(other.fake.received.map(m => m.title), ['抽選即將截止', '抽選已截止']);
  assert.match(dev.fake.received[1].body, /日本時間 1\/17 13:00（台灣時間 12:00）/);
  const states = (await admin(t, 'admin-schedules', undefined, 'GET')).body.schedules[0].events;
  assert.deepEqual(states.map(e => e.status), ['sent', 'sent', 'sent']);
  assert.deepEqual(states.map(e => e.devices), [1, 2, 2]);
});

test('editing the time: the old time never fires, a changed deadline moves the reminder, an already-sent start is not repeated', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  const { schedule } = (await admin(t, 'admin-schedules', form())).body;
  const at = text => { t.setClock(JST(text)); return t.dispatch(); };
  await at('2030-01-10 10:00');
  assert.equal(dev.fake.received.length, 1);
  // deadline extended by a day BEFORE the original reminder time
  const edit = await admin(t, 'admin-schedule-update', { ...form({ end: { date: '2030-01-18', time: '13:00' } }), id: schedule.id, version: schedule.version });
  assert.equal(edit.status, 200); assert.equal(edit.body.schedule.version, 2);
  await at('2030-01-17 10:30'); await at('2030-01-17 13:30');
  assert.equal(dev.fake.received.length, 1, 'neither the old reminder time nor the old deadline fires');
  await at('2030-01-18 10:00'); await at('2030-01-18 13:00');
  assert.deepEqual(dev.fake.received.map(m => m.title), ['抽選開始', '抽選即將截止', '抽選已截止']);
  assert.match(dev.fake.received[1].body, /1\/18 13:00/);
  // moving the start AFTER it was sent does not send another start notice
  const latest = (await admin(t, 'admin-schedules', undefined, 'GET')).body.schedules[0];
  await admin(t, 'admin-schedule-update', { ...form({ start: { date: '2030-01-11', time: '10:00' }, end: { date: '2030-01-18', time: '13:00' } }), id: latest.id, version: latest.version });
  await at('2030-01-19 10:00');
  assert.equal(dev.fake.received.length, 3, 'a corrected start never produces a second start notice');
});

test('a queued-but-unsent notification is dropped when the schedule is corrected, paused, cancelled or deleted', async () => {
  const { setupApi } = await load();
  for (const change of ['edit', 'pause', 'cancel', 'delete']) {
    const t = await setupApi();
    const dev = await t.subscribe('alice');
    const { schedule } = (await admin(t, 'admin-schedules', form())).body;
    dev.fake.status = 503;
    t.setClock(JST('2030-01-10 10:00'));
    assert.equal((await t.dispatch()).body.summary.retry, 1, 'queued for retry while the push service is down');
    dev.fake.status = 201;
    if (change === 'edit') await admin(t, 'admin-schedule-update', { ...form({ start: { date: '2030-01-12', time: '10:00' }, end: { date: '2030-01-17', time: '13:00' } }), id: schedule.id, version: schedule.version });
    if (change === 'pause') await admin(t, 'admin-schedule-update', { id: schedule.id, version: schedule.version, action: 'pause' });
    if (change === 'cancel') await admin(t, 'admin-schedule-update', { id: schedule.id, version: schedule.version, action: 'cancel' });
    if (change === 'delete') await admin(t, 'admin-schedule-delete', { id: schedule.id });
    t.setClock(JST('2030-01-10 10:10'));
    await t.dispatch();
    assert.equal(dev.fake.received.length, 0, `${change}: the stale start notice must not be delivered`);
  }
});

test('pause / resume / cancel / delete; status is explicit; paused rounds produce nothing, resumed ones continue; deleting cannot recall what was sent', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  const { schedule } = (await admin(t, 'admin-schedules', form())).body;
  const paused = await admin(t, 'admin-schedule-update', { id: schedule.id, version: schedule.version, action: 'pause' });
  assert.equal(paused.body.schedule.status, 'paused'); assert.ok(paused.body.schedule.events.every(e => e.status === 'paused'));
  t.setClock(JST('2030-01-10 10:00')); await t.dispatch();
  assert.equal(dev.fake.received.length, 0);
  const resumed = await admin(t, 'admin-schedule-update', { id: schedule.id, version: paused.body.schedule.version, action: 'resume' });
  assert.equal(resumed.body.schedule.status, 'active');
  t.setClock(JST('2030-01-10 11:00')); await t.dispatch();
  assert.equal(dev.fake.received.length, 1, 'resumed within the start window: sent');
  const del = await admin(t, 'admin-schedule-delete', { id: schedule.id });
  assert.equal(del.status, 200); assert.match(del.body.note, /無法撤回/);
  assert.equal(dev.fake.received.length, 1);
  assert.equal((await admin(t, 'admin-schedule-delete', { id: schedule.id })).status, 404);
  const audit = (await t.world.db.prepare('SELECT action FROM schedule_audit ORDER BY id').all()).results.map(r => r.action);
  assert.deepEqual(audit, ['create', 'pause', 'resume', 'delete'], 'every change is recorded (who, what, before/after)');
});

test('cancel is terminal, and deletion leaves a source tombstone that hides the same round from refreshed snapshots', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const { schedule } = (await admin(t, 'admin-schedules', form())).body;
  const cancelled = await admin(t, 'admin-schedule-update', { id: schedule.id, version: schedule.version, action: 'cancel' });
  assert.equal(cancelled.status, 200);
  assert.equal((await admin(t, 'admin-schedule-update', { id: schedule.id, version: cancelled.body.schedule.version, action: 'resume' })).status, 409);
  assert.equal((await admin(t, 'admin-schedule-update', { id: schedule.id, version: cancelled.body.schedule.version, ...form(), status: 'active' })).status, 409);

  const deleted = await admin(t, 'admin-schedule-delete', { id: schedule.id });
  assert.equal(deleted.status, 200);
  assert.equal((await admin(t, 'admin-schedules', undefined, 'GET')).body.schedules.length, 0);
  const tombstone = await t.world.db.prepare('SELECT round_id, status, deleted_at FROM schedules WHERE id = ?').bind(schedule.id).first();
  assert.deepEqual({ round_id: tombstone.round_id, status: tombstone.status, deleted: Number.isFinite(tombstone.deleted_at) }, { round_id: 'test:round:a', status: 'cancelled', deleted: true });
  assert.equal((await admin(t, 'admin-schedule-delete', { id: schedule.id })).status, 404);
});

test('concurrent edits are detected (version check) instead of silently overwriting', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const { schedule } = (await admin(t, 'admin-schedules', form())).body;
  assert.equal((await admin(t, 'admin-schedule-update', { ...form({ title: '先改的' }), id: schedule.id, version: schedule.version })).status, 200);
  const stale = await admin(t, 'admin-schedule-update', { ...form({ title: '後改的（過期版本）' }), id: schedule.id, version: schedule.version });
  assert.equal(stale.status, 409); assert.equal(stale.body.error, 'conflict');
  assert.equal((await admin(t, 'admin-schedules', undefined, 'GET')).body.schedules[0].title, '先改的');
});

test('publish the 領券公告 immediately: sent once, never again, and never for a paused schedule', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  const noEvidence = (await admin(t, 'admin-schedules', form({ roundId: 'test:round:n' }))).body.schedule;
  assert.equal((await admin(t, 'admin-claim-now', { id: noEvidence.id })).body.error, 'no-claim-evidence', 'no official publish time recorded: nothing is stamped "now"');
  const { schedule } = (await admin(t, 'admin-schedules', form({ notes: 'WithLIVE 領券方式已公告', claim: { date: '2030-01-10', time: '10:00' } }))).body;
  t.setClock(JST('2030-01-12 15:00'));
  const first = await admin(t, 'admin-claim-now', { id: schedule.id });
  assert.equal(first.status, 200); assert.equal(first.body.summary.sent, 1);
  assert.deepEqual(dev.fake.received.map(m => [m.title, m.body]), [['領券公告', 'WithLIVE 領券方式已公告']]);
  assert.equal((await admin(t, 'admin-claim-now', { id: schedule.id })).body.summary.sent, 0, 'pressing it again delivers nothing new');
  await t.dispatch(); t.advance(600_000); await t.dispatch();
  assert.equal(dev.fake.received.length, 1);
  const other = (await admin(t, 'admin-schedules', form({ roundId: 'test:round:p' }))).body.schedule;
  await admin(t, 'admin-schedule-update', { id: other.id, version: other.version, action: 'pause' });
  assert.equal((await admin(t, 'admin-claim-now', { id: other.id })).body.error, 'not-active');
});

test('kill switch (PUSH_DISPATCH_PAUSED) also blocks 立即發布; nothing is sent and nothing is consumed', async () => {
  const { setupApi } = await load();
  const t = await setupApi({ envOverrides: { PUSH_DISPATCH_PAUSED: 'yes' } });
  const dev = await t.subscribe('alice');
  const { schedule } = (await admin(t, 'admin-schedules', form({ notes: 'WithLIVE 領券方式已公告', claim: { date: '2030-01-10', time: '10:00' } }))).body;
  t.setClock(JST('2030-01-12 15:00'));
  const r = await admin(t, 'admin-claim-now', { id: schedule.id });
  assert.equal(r.status, 503); assert.equal(r.body.error, 'dispatch-paused');
  assert.equal(dev.fake.received.length, 0);
});

test('Cron-style cadence: every 5 minutes, retries with back-off, no duplicates after a worker restart, expired events never go out late', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  await admin(t, 'admin-schedules', form());
  dev.fake.status = 503;
  let when = JST('2030-01-17 10:00');
  const attempts = [];
  for (let i = 0; i < 6; i++) { t.setClock(when); attempts.push((await t.dispatch()).body.summary); when += 5 * 60_000; }
  assert.ok(attempts.reduce((n, s) => n + s.retry, 0) >= 3, 'retries with back-off across ticks');
  assert.equal(dev.fake.received.length, 0);
  assert.ok(attempts.every(s => s.sent === 0));
  dev.fake.status = 201;
  for (let i = 0; i < 40; i++) { t.setClock(when); await t.dispatch(); when += 5 * 60_000; }   // 10:30 .. 13:45
  assert.deepEqual(dev.fake.received.map(m => m.title), ['抽選即將截止', '抽選已截止'], 'delivered once the service recovers; the end notice follows; nothing doubled');
  for (let i = 0; i < 5; i++) { t.setClock(when); await t.dispatch(); when += 5 * 60_000; }
  assert.equal(dev.fake.received.length, 2, 'restarting / re-running the worker never repeats anything');
  const down = await setupApi();
  const d2 = await down.subscribe('alice');
  await admin(down, 'admin-schedules', form());
  d2.fake.status = 503;
  down.setClock(JST('2030-01-17 10:00')); await down.dispatch();
  d2.fake.status = 201;
  down.setClock(JST('2030-01-17 13:30')); await down.dispatch();
  assert.deepEqual(d2.fake.received.map(m => m.title), ['抽選已截止'], 'the stale reminder expired at the deadline; only the end notice arrives');
});
