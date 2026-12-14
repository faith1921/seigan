'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createSqlitePushDb } = require('../src/deploy/push/sqlite-db.mjs');

async function withServer(t, override = {}) {
  const db = createSqlitePushDb(':memory:');
  const config = {
    PUSH_ENV: 'preview', PUSH_PREVIEW_ORIGIN: 'https://notify-preview.seigan.pages.dev', PUSH_FIREBASE_PROJECT_ID: 'notify-preview-project', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    PUSH_DB: db, VAPID_PUBLIC_KEY: 'public-vapid', VAPID_PRIVATE_KEY: 'private-vapid', VAPID_SUBJECT: 'mailto:preview@example.invalid',
    PUSH_DISPATCH_TOKEN: 'dispatch-token-that-is-long-enough-123',
    PUSH_DISPATCH_PAUSED: 'yes', ...override,
  };
  const { createPushServer } = await import('../src/deploy/push/node-server.mjs');
  const server = createPushServer(config);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('Preview node service reports health and refuses API requests outside its Pages proxy', async t => {
  const base = await withServer(t);
  const live = await fetch(base + '/health/live');
  assert.equal(live.status, 200);
  const ready = await fetch(base + '/health/ready');
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).environment, 'preview');
  const direct = await fetch(base + '/api/push/config');
  assert.equal(direct.status, 403);
});

test('the exact Preview Origin can read public push configuration, while protected API still requires Firebase login', async t => {
  const base = await withServer(t);
  const headers = { origin: 'https://notify-preview.seigan.pages.dev' };
  const config = await fetch(base + '/api/push/config', { headers });
  assert.equal(config.status, 200);
  assert.equal((await config.json()).vapidPublicKey, 'public-vapid');
  const me = await fetch(base + '/api/push/me', { headers });
  assert.equal(me.status, 401);
});

test('an incomplete Preview service fails readiness without exposing configuration values', async t => {
  const base = await withServer(t, { VAPID_PRIVATE_KEY: '', PUSH_DISPATCH_TOKEN: '' });
  const response = await fetch(base + '/health/ready');
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ready, false);
  assert.equal(JSON.stringify(body).includes('private-vapid'), false);
});

test('automatic Preview dispatch stays off until data isolation is confirmed and the kill switch is released', async () => {
  const { startPreviewScheduler } = await import('../src/deploy/push/node-server.mjs');
  let scheduled, cleared = false, calls = 0;
  const setIntervalImpl = (fn, interval) => { scheduled = { fn, interval, unref() {} }; return scheduled; };
  const clearIntervalImpl = () => { cleared = true; };
  const dispatch = async () => { calls++; };
  const preview = { PUSH_ENV: 'preview', PUSH_PREVIEW_ORIGIN: 'https://notify-preview.seigan.pages.dev', PUSH_FIREBASE_PROJECT_ID: 'notify-preview-project', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48', PUSH_DB: { prepare() {} }, VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:preview@example.com', PUSH_DISPATCH_TOKEN: 'd'.repeat(32), PUSH_DISPATCH_ENABLED: 'yes' };
  assert.equal(startPreviewScheduler({ ...preview, PUSH_CRON_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no' }, { dispatch, setIntervalImpl, clearIntervalImpl }).enabled, false);
  assert.equal(startPreviewScheduler({ ...preview, PUSH_CRON_ENABLED: 'yes', PUSH_PREVIEW_ISOLATION_VERIFIED: 'yes', PUSH_DISPATCH_PAUSED: 'yes' }, { dispatch, setIntervalImpl, clearIntervalImpl }).enabled, false);
  const scheduler = startPreviewScheduler({ ...preview, PUSH_CRON_ENABLED: 'yes', PUSH_PREVIEW_ISOLATION_VERIFIED: 'yes', PUSH_DISPATCH_PAUSED: 'no', PUSH_CRON_INTERVAL_MS: '60000' }, { dispatch, setIntervalImpl, clearIntervalImpl });
  assert.equal(scheduler.enabled, true);
  assert.equal(scheduled.interval, 60000);
  await scheduled.fn();
  assert.equal(calls, 1);
  scheduler.stop();
  assert.equal(cleared, true);
});

test('Production scheduler remains fail-closed until both explicit gates are set', async () => {
  const { startPreviewScheduler } = await import('../src/deploy/push/node-server.mjs');
  let scheduled, calls = 0;
  const setIntervalImpl = (fn, interval) => { scheduled = { fn, interval, unref() {} }; return scheduled; };
  const dispatch = async () => { calls++; };
  const assets = { refresh: async () => ({ updated: 0, failed: 0, failedSources: [] }) };
  const common = { PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes', PUSH_PRODUCTION_ORIGIN: 'https://seigan.example', PUSH_FIREBASE_PROJECT_ID: 'seigan48', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48', FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'push@seigan48.iam.gserviceaccount.com', private_key: 'not-used-by-runtime', project_id: 'seigan48' }), PUSH_DISPATCH_STATE_FILE: '/tmp/state', PUSH_DB: { prepare() {} }, VAPID_PUBLIC_KEY: 'public', VAPID_PRIVATE_KEY: 'private', VAPID_SUBJECT: 'mailto:ops@example.com', PUSH_DISPATCH_TOKEN: 'd'.repeat(32), PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: 's'.repeat(40), PUSH_DISPATCH_ENABLED: 'yes', PUSH_CRON_INTERVAL_MS: '300000' };
  assert.equal(startPreviewScheduler({ ...common, PUSH_DISPATCH_ENABLED: undefined, PUSH_CRON_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no' }, { dispatch, setIntervalImpl }).enabled, false, 'without dispatch opt-in the scheduler itself stays off');
  assert.equal(startPreviewScheduler({ ...common, PUSH_CRON_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'yes' }, { dispatch, setIntervalImpl }).enabled, false);
  assert.equal(startPreviewScheduler({ ...common, PUSH_CRON_ENABLED: 'no', PUSH_DISPATCH_PAUSED: 'no' }, { dispatch, setIntervalImpl }).enabled, false);
  assert.equal(startPreviewScheduler({ ...common, PUSH_CRON_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no' }, { dispatch, assets, setIntervalImpl }).enabled, true);
  assert.equal(scheduled.interval, 300000);
  await scheduled.fn();
  assert.equal(calls, 1);
});

test('Production scheduler restores the next SQLite deadline and keeps the five-minute snapshot poll', async () => {
  const { startPushScheduler } = await import('../src/deploy/push/node-server.mjs');
  const intervals = [], timeouts = [], cleared = [];
  const setIntervalImpl = (fn, ms) => { const timer = { fn, ms, unref() {} }; intervals.push(timer); return timer; };
  const setTimeoutImpl = (fn, ms) => { const timer = { fn, ms, unref() {} }; timeouts.push(timer); return timer; };
  const clearIntervalImpl = timer => cleared.push(timer);
  const clearTimeoutImpl = timer => cleared.push(timer);
  let now = 1000, deadlines = [5000, 9000, 10000, 11000, 15000], dispatches = 0, refreshes = 0, dbReads = [], effects = [];
  const store = { nextOfficialFireAt: async at => { dbReads.push(at); return deadlines.shift(); } };
  let refreshResult = { updated: 2, failed: 0, failedSources: [] };
  const assets = { refresh: async () => { refreshes++; effects.push('refresh'); return refreshResult; } };
  const common = { PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes', PUSH_PRODUCTION_ORIGIN: 'https://seigan.example', PUSH_FIREBASE_PROJECT_ID: 'seigan48', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48', FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'push@seigan48.iam.gserviceaccount.com', private_key: 'not-used-by-runtime', project_id: 'seigan48' }), PUSH_DISPATCH_STATE_FILE: '/tmp/state', PUSH_DB: { prepare() {} }, VAPID_PUBLIC_KEY: 'public', VAPID_PRIVATE_KEY: 'private', VAPID_SUBJECT: 'mailto:ops@example.com', PUSH_DISPATCH_TOKEN: 'd'.repeat(32), PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: 's'.repeat(40), PUSH_DISPATCH_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no', PUSH_CRON_ENABLED: 'yes', PUSH_CRON_INTERVAL_MS: '300000' };
  const scheduler = startPushScheduler(common, { dispatch: async () => { dispatches++; effects.push('dispatch'); }, store, assets, nowImpl: () => now, setIntervalImpl, clearIntervalImpl, setTimeoutImpl, clearTimeoutImpl });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.enabled, true);
  assert.equal(intervals[0].ms, 300000);
  assert.equal(timeouts[0].ms, 4000, 'startup recovers the next fire_at from SQLite');

  now = 5000;
  await timeouts[0].fn();
  assert.equal(dispatches, 1, 'the one-shot deadline triggers dispatch immediately');
  assert.deepEqual(effects, ['refresh', 'dispatch'], 'the deadline refreshes the published schedule before dispatch');
  assert.equal(timeouts[1].ms, 4000, 'dispatch rebuilds the next deadline');

  now = 6000;
  await intervals[0].fn();
  assert.equal(refreshes, 2, 'the deadline and five-minute fallback synchronize the published snapshot');
  assert.equal(dispatches, 2);
  assert.deepEqual(effects, ['refresh', 'dispatch', 'refresh', 'dispatch']);
  assert.equal(timeouts[2].ms, 4000, 'the fallback poll rebuilds the one-shot timer');

  now = 10000;
  refreshResult = { updated: 0, failed: 1, failedSources: ['akb48-69th.json'] };
  await timeouts[2].fn();
  assert.equal(refreshes, 3);
  assert.equal(dispatches, 2, 'a deadline is held when the published schedule could not be refreshed');
  assert.deepEqual(effects, ['refresh', 'dispatch', 'refresh', 'dispatch', 'refresh']);
  assert.equal(timeouts[3].ms, 1000, 'a skipped deadline still rebuilds the next timer');

  now = 11000;
  refreshResult = { updated: 1, failed: 1, failedSources: ['push-schedule.json'] };
  await timeouts[3].fn();
  assert.equal(dispatches, 3, 'fresh sales can dispatch while stale curated notices remain suppressed by the source loader');
  assert.deepEqual(effects, ['refresh', 'dispatch', 'refresh', 'dispatch', 'refresh', 'refresh', 'dispatch']);

  now = 12000;
  refreshResult = { updated: 1, failed: 0 };
  await intervals[0].fn();
  assert.equal(dispatches, 3, 'an incomplete per-source refresh report remains fail-closed');

  now = 13000;
  refreshResult = { updated: 0, failed: 1, failedSources: ['unrecognized-source.json'] };
  await intervals[0].fn();
  assert.equal(dispatches, 3, 'an unrecognized failed source remains fail-closed');
  scheduler.stop();
  assert.ok(cleared.includes(intervals[0]));
  assert.ok(cleared.includes(timeouts[4]));
  assert.ok(dbReads.includes(1000));
});

test('the public Node tunnel adapter does not expose the internal global dispatch route', async t => {
  const base = await withServer(t);
  const response = await fetch(base + '/api/push/dispatch', { method: 'POST', headers: { origin: 'https://notify-preview.seigan.pages.dev' }, body: '{}' });
  assert.equal(response.status, 404);
});

test('Production readiness reports published snapshot age and fails when it is stale', async t => {
  const db = createSqlitePushDb(':memory:');
  const fs = await import('node:fs/promises'), path = await import('node:path'), os = await import('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'seigan-prod-health-'));
  const stateFile = path.join(directory, 'state');
  await fs.writeFile(stateFile, 'paused', { mode: 0o600 });
  t.after(async () => { db.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const env = {
    PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes', PUSH_PRODUCTION_ORIGIN: 'https://seigan.example',
    PUSH_FIREBASE_PROJECT_ID: 'seigan48', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'push@seigan48.iam.gserviceaccount.com', private_key: 'not-used', project_id: 'seigan48' }),
    PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: 's'.repeat(40), PUSH_DISPATCH_STATE_FILE: stateFile,
    PUSH_DB: db, VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com', PUSH_DISPATCH_TOKEN: 'd'.repeat(32),
  };
  const { createPushServer } = await import('../src/deploy/push/node-server.mjs');
  const { DEFAULT_MAX_SNAPSHOT_AGE_MS } = await import('../src/deploy/push/dispatch.mjs');
  let snapshotStatus = () => ({ fresh: false, ageMs: DEFAULT_MAX_SNAPSHOT_AGE_MS + 1, maxAgeMs: DEFAULT_MAX_SNAPSHOT_AGE_MS, fetchedAt: '2030-01-01T00:00:00.000Z', sales: { fresh: false }, curated: { fresh: false } });
  const server = createPushServer(env, { assets: { fetch: async () => new Response('no', { status: 404 }), status: () => snapshotStatus() } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/health/ready`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ready, false);
  assert.equal(body.snapshot.fresh, false);
  assert.ok(body.snapshot.ageMs > body.snapshot.maxAgeMs);
  assert.ok(body.problems.includes('production-snapshot-stale'));

  snapshotStatus = () => ({ fresh: true, ageMs: 0, maxAgeMs: DEFAULT_MAX_SNAPSHOT_AGE_MS, fetchedAt: '2030-01-01T00:00:00.000Z', sales: { fresh: true }, curated: { fresh: false } });
  const curatedStale = await fetch(`http://127.0.0.1:${server.address().port}/health/ready`);
  assert.equal(curatedStale.status, 200, 'expired curated notices do not block fresh official sales events');
  const curatedBody = await curatedStale.json();
  assert.ok(curatedBody.problems.includes('production-curated-events-suppressed'));
  assert.equal(curatedBody.ready, true);
  assert.equal(curatedBody.problems.includes('production-sales-snapshot-stale'), false, 'curated staleness is not misreported as sales staleness');
});
