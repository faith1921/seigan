'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('the Preview SQLite adapter applies migrations and persists device preferences across reopen', async t => {
  const { createSqlitePushDb } = await import('../src/deploy/push/sqlite-db.mjs');
  const { createStore } = await import('../src/deploy/push/store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seigan-push-db-'));
  const file = path.join(dir, 'preview.sqlite');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let db = createSqlitePushDb(file);
  const store = createStore(db);
  const input = { uid: 'synthetic-pro-user', endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-endpoint', p256dh: 'synthetic-p256dh', auth: 'synthetic-auth', prefs: { lottery_start: true }, now: 100 };
  await store.upsertDevice(input);
  const first = (await store.listDevices(input.uid))[0];
  assert.equal(first.prefs, JSON.stringify({ lottery_start: true }));
  await store.setPrefs(first.id, input.uid, { lottery_start: false, lottery_soon: true }, 200);
  db.close();

  db = createSqlitePushDb(file);
  assert.deepEqual((await createStore(db).listDevices(input.uid))[0].prefs, JSON.stringify({ lottery_start: false, lottery_soon: true }));
  db.close();
});

test('Preview SQLite batches roll back all statements when one statement fails', async () => {
  const { createSqlitePushDb } = await import('../src/deploy/push/sqlite-db.mjs');
  const db = createSqlitePushDb(':memory:');
  try {
    await assert.rejects(db.batch([
      db.prepare("INSERT INTO push_log (at, code) VALUES (?, 'test')").bind(1),
      db.prepare('INSERT INTO table_that_does_not_exist (value) VALUES (?)').bind('fail'),
    ]));
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM push_log').first()).count, 0);
  } finally { db.close(); }
});

test('scheduler reads the next pending official event deadline from SQLite', async () => {
  const { createSqlitePushDb } = await import('../src/deploy/push/sqlite-db.mjs');
  const { createStore } = await import('../src/deploy/push/store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seigan-push-deadline-'));
  const file = path.join(dir, 'push.sqlite');
  let db = createSqlitePushDb(file);
  try {
    const store = createStore(db);
    const event = (eventKey, fireAt, expiresAt, extra = {}) => ({ eventKey, kind: 'lottery_end', sourceId: eventKey, title: '合成提醒', body: '合成內容', urlTab: 'schedule', sourceUrl: 'https://www.akb48.co.jp/news/1', fireAt, expiresAt, ...extra });
    await store.insertEvent(event('future-later', 5000, 9000), 0);
    await store.insertEvent(event('future-first-pending', 3000, 9000), 0);
    await store.insertEvent(event('future-first-sent', 2500, 9000), 0);
    await store.insertEvent(event('synthetic', 2000, 9000), 0, true);
    await store.insertEvent(event('expired', 1000, 2000), 0);
    await store.insertEvent(event('test-scope', 1500, 9000), 0, false, { scope: 'test' });
    await db.prepare("UPDATE events SET fanned_out_at = 1 WHERE event_key = 'future-first-sent'").run();
    db.close(); // Simulate process restart: the pending future event must survive in SQLite.

    db = createSqlitePushDb(file);
    const restartedStore = createStore(db);
    assert.equal(await restartedStore.nextOfficialFireAt(1000), 3000, 'returns the earliest among multiple pending official events');
    assert.equal(await restartedStore.nextOfficialFireAt(4000), 5000, 'skips events whose deadlines have passed');
    assert.equal(await restartedStore.nextOfficialFireAt(6000), null);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an offline SQLite volume backup can be restored with device preferences and notification history intact', async t => {
  const { createSqlitePushDb } = await import('../src/deploy/push/sqlite-db.mjs');
  const { createStore } = await import('../src/deploy/push/store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seigan-push-restore-'));
  const live = path.join(dir, 'push-production.sqlite');
  const backup = path.join(dir, 'backup.sqlite');
  const restored = path.join(dir, 'restored.sqlite');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = createSqlitePushDb(live);
  const store = createStore(db);
  const input = { uid: 'synthetic-admin', endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-backup', p256dh: 'synthetic-p256dh', auth: 'synthetic-auth', prefs: { lottery_end: true }, now: 100 };
  const device = await store.upsertDevice(input);
  await store.recordTest({ uid: input.uid, deviceId: device.device.id, kind: 'lottery_end', title: '【測試】抽選已截止', body: '合成資料', state: 'sent', now: 200 });
  db.close(); // offline volume copy after SQLite closes/checkpoints WAL
  fs.copyFileSync(live, backup);
  fs.copyFileSync(backup, restored);
  const recovery = createSqlitePushDb(restored);
  assert.equal((await createStore(recovery).listDevices(input.uid))[0].prefs, JSON.stringify({ lottery_end: true }));
  assert.equal((await recovery.prepare("SELECT COUNT(*) AS count FROM events e JOIN deliveries d ON d.event_key = e.event_key WHERE e.scope = 'test' AND d.uid = ?").bind(input.uid).first()).count, 1);
  recovery.close();
});
