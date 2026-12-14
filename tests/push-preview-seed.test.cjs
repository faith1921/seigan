'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const SQL = readFileSync(join(__dirname, '../migrations/push/preview_test_seed.sql'), 'utf8');

test('Preview-only SQL seeds official schedule UI without creating personal reminders or fake push history', async () => {
  const { createD1 } = await import('./helpers/d1-sqlite.mjs');
  const db = createD1();
  const raw = db.raw;
  const addDevice = (id, uid, enabled) => raw.prepare(`INSERT INTO devices
    (id, uid, endpoint, endpoint_hash, p256dh, auth, prefs, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'p', 'a', ?, ?, 100, 100)`).run(
      id, uid, `https://web.push.apple.com/${id}`, id, '{"lottery_start":1}', enabled,
    );
  addDevice('a', 'owner-test-uid', 1);
  addDevice('a2', 'owner-test-uid', 1);
  addDevice('b', 'other-test-uid', 0);
  addDevice('c', 'another-active-test-uid', 1);
  raw.prepare(`INSERT INTO reminders (id, uid, title, body, fire_at, timezone, enabled, status, created_at, updated_at)
    VALUES ('historical-reminder', 'owner-test-uid', 'existing row', '', 500, 'Asia/Taipei', 0, 'cancelled', 100, 100)`).run();
  const beforeReminders = raw.prepare('SELECT * FROM reminders').all();
  const beforeDevices = raw.prepare('SELECT * FROM devices ORDER BY id').all();
  const beforeEvents = raw.prepare('SELECT COUNT(*) AS n FROM events').get().n;

  raw.exec(SQL);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM schedules').get().n, 3);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM schedule_audit').get().n, 3);
  assert.deepEqual(
    raw.prepare('SELECT status FROM schedules ORDER BY id').all().map(x => x.status),
    ['active', 'cancelled', 'paused'],
  );
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM reminders').get().n, 1, 'the seeder creates no reminders');
  assert.deepEqual(raw.prepare('SELECT * FROM reminders').all(), beforeReminders, 'existing personal reminder data is untouched');
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM events').get().n, beforeEvents);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM deliveries').get().n, 0, 'no fake push status created');
  assert.deepEqual(raw.prepare('SELECT * FROM devices ORDER BY id').all(), beforeDevices);

  // Re-running must not duplicate fixtures or change existing reminder rows.
  raw.exec(SQL);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM schedules').get().n, 3);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM schedule_audit').get().n, 3);
  assert.deepEqual(raw.prepare('SELECT * FROM reminders').all(), beforeReminders);
  assert.deepEqual(raw.prepare('SELECT * FROM devices ORDER BY id').all(), beforeDevices);
});

test('Preview fixture does not mutate subscriptions or delete user data', () => {
  const statements = SQL.replace(/--.*$/gm, '').split(';').map(x => x.trim()).filter(Boolean);
  assert.equal(statements.length, 4);
  for (const statement of statements) {
    assert.match(statement, /^INSERT (?:OR IGNORE )?INTO (?:schedules|schedule_audit)\b/i);
  }
  assert.doesNotMatch(SQL.replace(/--.*$/gm, ''), /\b(?:DROP|DELETE|ALTER|UPDATE|REPLACE)\b/i);
});
