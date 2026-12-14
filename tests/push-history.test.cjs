'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('./helpers/push-api-world.mjs');

test('test notifications are recorded in the sender\'s history only, marked 測試, as "accepted by the push service"', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const alice = await t.subscribe('alice'), bob = await t.subscribe('bob');
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id, kind: 'lottery_soon' } })).status, 200);
  const mine = (await t.call('GET', 'inbox', { uid: 'alice' })).body.items;
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].test, mine[0].scope, mine[0].status, mine[0].kind], [true, 'test', 'sent', 'lottery_soon']);
  assert.match(mine[0].title, /^【測試】/);
  assert.deepEqual((await t.call('GET', 'inbox', { uid: 'bob' })).body.items, [], 'another user never sees it');
  assert.equal(JSON.stringify(mine).includes('endpoint'), false);
  void bob;
});

test('a failed test push is recorded as failed, a dead subscription is not shown as a notification', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const device = await t.subscribe('alice');
  device.fake.status = 503;
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: device.id } })).status, 502);
  const [item] = (await t.call('GET', 'inbox', { uid: 'alice' })).body.items;
  assert.equal(item.status, 'failed');
  device.fake.status = 410;
  t.advance(11 * 60_000);
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: device.id } })).status, 410);
  assert.equal((await t.call('GET', 'inbox', { uid: 'alice' })).body.items.length, 1, 'only the real failure remains; the dead-subscription probe is not history');
});

test('official notifications: only users who were actually delivered to see them; one row per event for many devices', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const a1 = await t.subscribe('alice'), a2 = await t.subscribe('alice');
  const off = await t.subscribe('bob', { lottery_start: false, lottery_soon: false, lottery_end: false, claim_notice: false });
  const stranger = await t.subscribe('carol');
  await t.call('POST', 'prefs', { uid: 'carol', body: { deviceId: stranger.id, prefs: { claim_notice: false } } });
  const run = await t.dispatch({ mode: 'synthetic', asOf: '2030-01-20T04:00:00Z' });
  assert.equal(run.body.summary.sent, 2, 'two of alice\'s devices; bob opted out of everything; carol opted out of claim notices');
  const aliceItems = (await t.call('GET', 'inbox', { uid: 'alice' })).body.items;
  assert.equal(aliceItems.length, 1, 'two devices, one history row');
  assert.equal(aliceItems[0].devices, 2);
  assert.equal(aliceItems[0].status, 'sent');
  assert.deepEqual((await t.call('GET', 'inbox', { uid: 'bob' })).body.items, [], 'never delivered to bob: not shown (a global event is not "received")');
  assert.deepEqual((await t.call('GET', 'inbox', { uid: 'carol' })).body.items, []);
  void a1; void a2; void off;
});

test('history states: pending and failed deliveries are shown as such, never as received; newest first', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  dev.fake.status = 503;
  await t.dispatch({ mode: 'synthetic', asOf: '2030-01-10T01:00:00Z' });     // 抽選開始 -> push service down -> retry
  let items = (await t.call('GET', 'inbox', { uid: 'alice' })).body.items;
  assert.deepEqual(items.map(item => item.status), ['pending']);
  dev.fake.status = 201;
  t.setClock(Date.parse('2030-01-10T01:10:00Z'));
  await t.dispatch({ mode: 'synthetic', asOf: '2030-01-10T01:10:00Z' });
  await t.dispatch({ mode: 'synthetic', asOf: '2030-01-17T04:05:00Z' });     // 抽選截止 (and the reminder, expired)
  items = (await t.call('GET', 'inbox', { uid: 'alice' })).body.items;
  assert.equal(items[0].kind, 'lottery_end', 'newest first');
  assert.deepEqual(items.map(item => item.status), ['sent', 'sent']);
});

test('removing a device keeps nothing of it but history stays attributable to the user', async () => {
  const { setupApi } = await load();
  const t = await setupApi();
  const dev = await t.subscribe('alice');
  await t.dispatch({ mode: 'synthetic', asOf: '2030-01-10T01:00:00Z' });
  assert.equal((await t.call('POST', 'unsubscribe', { uid: 'alice', body: { deviceId: dev.id } })).status, 200);
  assert.equal((await t.call('GET', 'inbox', { uid: 'alice' })).body.items.length, 1, 'what was delivered stays in the history');
  assert.deepEqual((await t.call('GET', 'inbox', { uid: 'bob' })).body.items, []);
});
