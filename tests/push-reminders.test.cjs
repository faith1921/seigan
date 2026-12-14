'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setupApi } = require('./helpers/push-api-world.mjs');

test('retired reminder API rejects reads and writes while existing records stay intact', async () => {
  const t = await setupApi();
  const id = await t.world.store.createReminder({ uid: 'alice', title: '保留資料', body: '不得刪除', fireAt: t.now() + 60_000, timezone: 'Asia/Taipei', enabled: true, now: t.now() });
  const before = await t.world.store.listReminders('alice');
  const cases = [
    ['GET', 'reminders'], ['POST', 'reminders'], ['POST', 'reminder-update'], ['POST', 'reminder-delete'],
  ];
  for (const [method, route] of cases) {
    const response = await t.call(method, route, { uid: 'alice', ...(method === 'GET' ? {} : { body: { id, title: '不得寫入' } }) });
    assert.equal(response.status, 410, `${method} ${route} is retired`);
    assert.equal(response.body.error, 'reminders-retired');
  }
  assert.deepEqual(await t.world.store.listReminders('alice'), before, 'rows and user content remain unchanged');
});

test('old personal reminder rows and queued deliveries are never sent after retirement', async () => {
  const t = await setupApi();
  const { id: deviceId, fake } = await t.subscribe('alice', { lottery_start: false, lottery_soon: false, lottery_end: false, claim_notice: false });
  const fireAt = t.now();
  const reminderId = await t.world.store.createReminder({ uid: 'alice', title: '舊提醒', body: '不可派送', fireAt, timezone: 'Asia/Taipei', enabled: true, now: fireAt - 1000 });
  const row = await t.world.store.getReminder(reminderId, 'alice');
  const event = { eventKey: `reminder:${reminderId}:${fireAt}`, kind: 'reminder', sourceId: reminderId, title: row.title,
    body: row.body, urlTab: 'schedule', fireAt, expiresAt: fireAt + 86_400_000 };
  await t.world.store.claimReminder(row, fireAt, event);
  await t.world.store.fanOut(await t.world.store.getEvent(event.eventKey), fireAt);
  const response = await t.dispatch({ mode: 'synthetic' });
  assert.equal(response.status, 200);
  assert.deepEqual(fake.received, []);
  assert.equal((await t.world.store.listReminders('alice')).length, 1, 'existing reminder data remains');
  assert.equal((await t.world.store.getEvent(event.eventKey)).kind, 'reminder');
  assert.equal(deviceId, (await t.world.store.listDevices('alice'))[0].id);
});
