'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('migration 0002 is non-destructive: existing devices, events and deliveries (the registered iPhone) survive and are back-filled', async () => {
  const { createD1 } = await import('./helpers/d1-sqlite.mjs');
  const db = createD1(':memory:', { upTo: 1 });                         // the schema that is already live in the Preview database
  const raw = db.raw;
  raw.prepare(`INSERT INTO devices (id, uid, endpoint, endpoint_hash, p256dh, auth, prefs, enabled, created_at, updated_at) VALUES ('iphone-1', 'uid-owner', 'https://web.push.apple.com/Qx', 'h1', 'p', 'a', '{"lottery_start":1}', 1, 100, 100)`).run();
  raw.prepare(`INSERT INTO events (event_key, kind, source_id, title, body, url_tab, fire_at, expires_at, created_at) VALUES ('lottery_start:r1', 'lottery_start', 'r1', 't', 'b', 'lottery', 1, 2, 3)`).run();
  raw.prepare(`INSERT INTO deliveries (event_key, device_id, state, attempts, next_attempt_at, created_at, updated_at) VALUES ('lottery_start:r1', 'iphone-1', 'sent', 1, 0, 3, 4)`).run();
  raw.prepare(`INSERT INTO deliveries (event_key, device_id, state, attempts, next_attempt_at, created_at, updated_at) VALUES ('lottery_start:r1', 'removed-device', 'skipped', 0, 0, 3, 4)`).run();
  const counts = () => Object.fromEntries(['devices', 'events', 'deliveries', 'rate_limits', 'push_log'].map(name => [name, raw.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n]));
  const before = counts();
  raw.exec(fs.readFileSync('migrations/push/0002_history_reminders_schedules.sql', 'utf8'));
  raw.exec(fs.readFileSync('migrations/push/0003_schedule_tombstones.sql', 'utf8'));
  assert.deepEqual(counts(), before, 'no row was removed');
  const device = raw.prepare("SELECT id, uid, endpoint, prefs, enabled FROM devices WHERE id = 'iphone-1'").get();
  assert.deepEqual({ ...device }, { id: 'iphone-1', uid: 'uid-owner', endpoint: 'https://web.push.apple.com/Qx', prefs: '{"lottery_start":1}', enabled: 1 }, 'the subscription is untouched');
  assert.equal(raw.prepare("SELECT scope FROM events WHERE event_key = 'lottery_start:r1'").get().scope, 'global', 'existing events stay official/global');
  assert.equal(raw.prepare("SELECT uid FROM deliveries WHERE device_id = 'iphone-1'").get().uid, 'uid-owner', 'deliveries are back-filled with the owner');
  assert.equal(raw.prepare("SELECT uid FROM deliveries WHERE device_id = 'removed-device'").get().uid, null, 'orphaned rows are left as they were');
  for (const table of ['reminders', 'schedules', 'schedule_audit']) assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  // the history already works for the existing iPhone delivery
  const { createStore } = await import('../src/deploy/push/store.mjs');
  const items = await createStore(db).inbox('uid-owner');
  assert.deepEqual(items.map(i => [i.event_key, i.status]), [['lottery_start:r1', 'sent']]);
  assert.deepEqual(await createStore(db).inbox('someone-else'), []);
});

test('the migration only adds: no DROP, no DELETE, no table rebuild', () => {
  for (const migration of ['0002_history_reminders_schedules.sql', '0003_schedule_tombstones.sql']) {
    const sql = fs.readFileSync('migrations/push/' + migration, 'utf8').replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, /\bDROP\b|\bDELETE\b|\bTRUNCATE\b|\bRENAME\b/i);
    if (migration.startsWith('0002')) assert.match(sql, /ALTER TABLE events ADD COLUMN scope/);
    else assert.match(sql, /ALTER TABLE schedules ADD COLUMN deleted_at/);
    for (const statement of sql.split(';').map(text => text.trim()).filter(Boolean)) {
      assert.match(statement, /^(ALTER TABLE \w+ ADD COLUMN|UPDATE deliveries SET uid|CREATE (?:UNIQUE )?INDEX IF NOT EXISTS|CREATE TABLE IF NOT EXISTS)/, statement.slice(0, 60));
    }
  }
});
