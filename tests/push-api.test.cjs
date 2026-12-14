'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const NOW = Date.UTC(2030, 0, 10, 1, 0);
const ORIGIN = 'https://preview.example.pages.dev';
const DISPATCH_TOKEN = 'dispatch-token-for-tests-0123456789';

async function setup({ envOverrides = {}, testers = 'alice,bob', scheduleTest, salesSnapshot } = {}) {
  const [api, auth, w, ff, ws] = await Promise.all([import('../src/deploy/push/api.mjs'), import('../src/deploy/push/auth.mjs'), import('./helpers/push-world.mjs'), import('./helpers/fake-firebase.mjs'), import('./helpers/webpush-decrypt.mjs')]);
  auth.resetAuthCacheForTests();
  const world = await w.createWorld();
  const firebase = await ff.createFirebaseFake('test-project');
  const env = { PUSH_ENV: 'preview', PUSH_PREVIEW_ORIGIN: ORIGIN, PUSH_DB: world.db, VAPID_PUBLIC_KEY: world.vapid.publicKey, VAPID_PRIVATE_KEY: world.vapid.privateKey, VAPID_SUBJECT: world.vapid.subject,
    PUSH_DISPATCH_TOKEN: DISPATCH_TOKEN, PUSH_DISPATCH_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no', PUSH_FIREBASE_PROJECT_ID: 'test-project', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48', ...envOverrides };
  for (const uid of testers.split(',').filter(Boolean)) firebase.setRole(uid, { seiganPro: true, seiganAdmin: false });
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('googleapis.com/service_accounts')) return firebase.fetchJwks();
    return world.fetchImpl(url, init);
  };
  let clock = NOW;
  const assets = { fetch: async request => {
    const path = new URL(request.url).pathname;
    if (path === '/snapshots/akb48-69th.json' && salesSnapshot) return new Response(JSON.stringify(salesSnapshot));
    const fs = require('node:fs');
    const file = path.slice(1);
    return fs.existsSync(file) ? new Response(fs.readFileSync(file, 'utf8')) : new Response('no', { status: 404 });
  } };
  async function call(method, route, { uid, body, headers = {}, token, origin = ORIGIN, rawBody } = {}) {
    const auth = token ?? (uid ? await firebase.token(uid, { now: clock }) : null);
    const request = new Request(`${ORIGIN}/api/push/${route}`, { method, headers: { ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(origin && method !== 'GET' ? { Origin: origin } : {}), ...(body || rawBody ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: rawBody ?? (body ? JSON.stringify(body) : undefined) });
    const response = await api.handlePushRequest({ request, env }, { now: () => clock, fetchImpl, assets, scheduleTest });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }
  async function subscribe(uid, prefs) {
    const subscriber = await ws.makeSubscriber();
    const endpoint = `https://fcm.googleapis.com/fcm/send/api-${Math.random().toString(36).slice(2)}`;
    world.devices.set(endpoint, { subscriber, status: 201, received: [] });
    const response = await call('POST', 'subscribe', { uid, body: { subscription: { endpoint, keys: subscriber.keys }, prefs } });
    return { response, endpoint, fake: world.devices.get(endpoint), id: response.body.device?.id };
  }
  return { api, world, firebase, env, call, subscribe, setClock: value => { clock = value; } };
}

test('without an explicit Preview configuration every endpoint is inert (Production stays untouched)', async () => {
  for (const override of [{ PUSH_ENV: undefined }, { PUSH_ENV: 'production' }, { PUSH_DB: undefined }, { VAPID_PRIVATE_KEY: '' }, { PUSH_DISPATCH_TOKEN: 'short' }, { VAPID_SUBJECT: 'owner' }]) {
    const t = await setup({ envOverrides: override });
    assert.deepEqual((await t.call('GET', 'config')).body, { enabled: false }, JSON.stringify(override));
    const subscribe = await t.call('POST', 'subscribe', { uid: 'alice', body: {} });
    assert.equal(subscribe.status, 503);
    assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM devices').first()).n, 0);
  }
  const t = await setup();
  const config = (await t.call('GET', 'config')).body;
  assert.equal(config.enabled, true);
  assert.equal(config.vapidPublicKey, t.world.vapid.publicKey);
  assert.ok(!JSON.stringify(config).includes(t.world.vapid.privateKey), 'the private key never leaves the server');
});

test('identity: missing, forged, expired, wrong-project and non-allow-listed tokens are all rejected', async () => {
  const t = await setup();
  assert.equal((await t.call('GET', 'me')).status, 401);
  assert.equal((await t.call('GET', 'me', { token: 'not.a.jwt' })).status, 401);
  assert.equal((await t.call('GET', 'me', { token: await t.firebase.token('alice', { now: NOW, exp: Math.floor(NOW / 1000) - 10 }) })).status, 401);
  assert.equal((await t.call('GET', 'me', { token: await t.firebase.token('alice', { now: NOW, aud: 'other-project' }) })).status, 401);
  assert.equal((await t.call('GET', 'me', { token: await t.firebase.token('alice', { now: NOW, iss: 'https://securetoken.google.com/other' }) })).status, 401);
  assert.equal((await t.call('GET', 'me', { token: await t.firebase.token('alice', { now: NOW, key: await t.firebase.otherKey() }) })).status, 401, 'signature from an unknown key');
  assert.equal((await t.call('GET', 'me', { token: await t.firebase.token('alice', { now: NOW, alg: 'none' }) })).status, 401);
  const stranger = await t.call('GET', 'me', { uid: 'mallory' });
  assert.equal(stranger.status, 403); assert.equal(stranger.body.error, 'not-pro');
  assert.equal((await t.call('GET', 'me', { uid: 'alice' })).status, 200);
  assert.equal(t.firebase.jwksFetches <= 2, true, 'signing keys are cached');
});

test('first-time enable: legacy kinds stay enabled while newly added kinds default off', async () => {
  const t = await setup();
  const { response } = await t.subscribe('alice');
  assert.equal(response.status, 201);
  assert.deepEqual(response.body.device.prefs, { lottery_start: 1, lottery_soon: 1, lottery_end: 1, payment_start: 0, payment_soon: 0, payment_end: 0, claim_reminder: 0, claim_notice: 1 });
  assert.ok(!JSON.stringify(response.body).includes('fcm.googleapis.com'), 'the API never echoes the endpoint');
  const devices = (await t.call('GET', 'devices', { uid: 'alice' })).body.devices;
  assert.equal(devices.length, 1);
  assert.equal((await t.call('GET', 'devices', { uid: 'bob' })).body.devices.length, 0);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'AAAA', auth: 'AAAA' } };
  for (const bad of [sub, { endpoint: 'https://evil.example/x', keys: sub.keys }, { endpoint: 'http://fcm.googleapis.com/x', keys: sub.keys }, null, {}]) {
    assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', body: { subscription: bad } })).status, 400);
  }
  assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', body: { subscription: {}, prefs: { lottery_start: 'yes' } } })).status, 400);
  assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', rawBody: '{nope' })).status, 400);
  assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', rawBody: 'x'.repeat(9000) })).status, 413);
  assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', headers: { 'Content-Type': 'text/plain' }, body: { a: 1 } })).status, 415);
});

test('legacy stored preference JSON is preserved and safely gains disabled new kinds', async () => {
  const t = await setup();
  const { id } = await t.subscribe('alice');
  await t.world.db.prepare('UPDATE devices SET prefs = ? WHERE id = ?').bind(JSON.stringify({ lottery_start: 1, lottery_soon: 0, lottery_end: 1, claim_notice: 0 }), id).run();
  const listed = (await t.call('GET', 'me', { uid: 'alice' })).body.devices[0].prefs;
  assert.deepEqual(listed, { lottery_start: 1, lottery_soon: 0, lottery_end: 1, payment_start: 0, payment_soon: 0, payment_end: 0, claim_reminder: 0, claim_notice: 0 });
  const saved = await t.call('POST', 'prefs', { uid: 'alice', body: { deviceId: id, prefs: { payment_start: true } } });
  assert.equal(saved.body.prefs.payment_start, 1);
  assert.equal(saved.body.prefs.lottery_soon, 0, 'partial save retains legacy choices');
  assert.equal(saved.body.prefs.claim_notice, 0, 'partial save retains existing notice preference');
});

test('mutating calls need a same-origin Origin header (CSRF) and re-subscribing the same browser is idempotent', async () => {
  const t = await setup();
  const first = await t.subscribe('alice');
  const sub = { endpoint: first.endpoint, keys: first.fake.subscriber.keys };
  assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', origin: 'https://evil.example', body: { subscription: sub } })).status, 403);
  assert.equal((await t.call('POST', 'subscribe', { uid: 'alice', origin: null, body: { subscription: sub } })).status, 403);
  const again = await t.call('POST', 'subscribe', { uid: 'alice', body: { subscription: sub } });
  assert.equal(again.body.device.id, first.id);
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM devices').first()).n, 1);
});

test('preferences: each kind toggles independently; other users cannot read or change a device', async () => {
  const t = await setup();
  const { id } = await t.subscribe('alice');
  const changed = await t.call('POST', 'prefs', { uid: 'alice', body: { deviceId: id, prefs: { lottery_soon: false } } });
  assert.deepEqual(changed.body.prefs, { lottery_start: 1, lottery_soon: 0, lottery_end: 1, payment_start: 0, payment_soon: 0, payment_end: 0, claim_reminder: 0, claim_notice: 1 });
  assert.equal((await t.call('POST', 'prefs', { uid: 'alice', body: { deviceId: id, prefs: { claim_notice: false } } })).body.prefs.lottery_soon, 0, 'a partial update keeps the other choices');
  assert.equal((await t.call('POST', 'prefs', { uid: 'bob', body: { deviceId: id, prefs: { lottery_soon: true } } })).status, 404);
  assert.equal((await t.call('POST', 'prefs', { uid: 'alice', body: { deviceId: id, prefs: { unknown_kind: true } } })).status, 400);
  assert.equal(JSON.parse((await t.world.store.getDevice(id)).prefs).lottery_soon, 0);
});

test('test notification: delivered to the caller\'s own device only, encrypted, labelled, and rate limited', async () => {
  const t = await setup();
  const alice = await t.subscribe('alice'), bob = await t.subscribe('bob');
  const ok = await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id, kind: 'claim_notice' } });
  assert.equal(ok.status, 200);
  assert.equal(alice.fake.received.length, 1);
  assert.match(alice.fake.received[0].title, /^【測試】領券公告/);
  assert.equal(alice.fake.received[0].tab, undefined);
  assert.equal(alice.fake.received[0].test, true);
  assert.equal(bob.fake.received.length, 0);
  // ownership: bob cannot push to alice's device, and unknown ids look the same as foreign ids
  assert.equal((await t.call('POST', 'test', { uid: 'bob', body: { deviceId: alice.id } })).status, 404);
  assert.equal((await t.call('POST', 'test', { uid: 'bob', body: { deviceId: 'nope' } })).status, 404);
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id, kind: 'bogus' } })).status, 400);
  assert.equal((await t.call('POST', 'test', { uid: 'mallory', body: { deviceId: alice.id } })).status, 403);
  assert.equal((await t.call('POST', 'test', { body: { deviceId: alice.id } })).status, 401);
  // rate limit: 3 per device per 10 minutes
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } })).status, 200);
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } })).status, 200);
  const limited = await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } });
  assert.equal(limited.status, 429);
  assert.equal(alice.fake.received.length, 3);
  t.setClock(NOW + 11 * 60_000);
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } })).status, 200, 'window resets');
});

test('test notification to a dead subscription reports it and cleans the device up; push-service outages are a 502', async () => {
  const t = await setup();
  const alice = await t.subscribe('alice');
  alice.fake.status = 503;
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } })).status, 502);
  assert.equal((await t.world.store.getDevice(alice.id)).enabled, 1);
  alice.fake.status = 410;
  const gone = await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } });
  assert.equal(gone.status, 410); assert.equal(gone.body.error, 'subscription-gone');
  const row = await t.world.store.getDevice(alice.id);
  assert.equal(row.enabled, 0); assert.equal(row.endpoint, '');
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } })).status, 404, 'a disabled device can no longer be targeted');
});

test('unsubscribe removes the device and its queued deliveries; users cannot unsubscribe each other', async () => {
  const t = await setup();
  const alice = await t.subscribe('alice');
  assert.equal((await t.call('POST', 'unsubscribe', { uid: 'bob', body: { deviceId: alice.id } })).status, 404);
  assert.equal((await t.call('POST', 'unsubscribe', { uid: 'alice', body: { deviceId: alice.id } })).status, 200);
  assert.equal(await t.world.store.getDevice(alice.id), null);
  assert.equal((await t.call('GET', 'devices', { uid: 'alice' })).body.devices.length, 0);
});

test('a user can register at most 4 devices', async () => {
  const t = await setup();
  for (let i = 0; i < 4; i++) assert.equal((await t.subscribe('alice')).response.status, 201);
  const ninth = await t.subscribe('alice');
  assert.equal(ninth.response.status, 409);
  assert.equal(ninth.response.body.error, 'too-many-devices');
});

test('an endpoint presented by a different account is re-homed (browser account switch) and the old owner loses it', async () => {
  const t = await setup();
  const alice = await t.subscribe('alice');
  const sub = { endpoint: alice.endpoint, keys: alice.fake.subscriber.keys };
  const moved = await t.call('POST', 'subscribe', { uid: 'bob', body: { subscription: sub } });
  assert.equal(moved.status, 201);
  assert.equal((await t.call('GET', 'devices', { uid: 'alice' })).body.devices.length, 0);
  assert.equal((await t.call('GET', 'devices', { uid: 'bob' })).body.devices.length, 1);
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: alice.id } })).status, 404);
});

test('dispatch endpoint: secret token only, constant-time compare, synthetic mode may time-travel but live mode may not', async () => {
  const t = await setup();
  const alice = await t.subscribe('alice');
  const dispatch = (token, body) => t.call('POST', 'dispatch', { token, origin: null, body });
  assert.equal((await dispatch(null, {})).status, 401);
  assert.equal((await dispatch('wrong-token-wrong-token-wrong', {})).status, 401);
  assert.equal((await dispatch(await t.firebase.token('alice', { now: NOW }), {})).status, 401, 'a user ID token is not a dispatch credential');
  assert.equal((await dispatch(DISPATCH_TOKEN, { mode: 'live', asOf: '2030-01-10T01:00:00Z' })).status, 400);
  assert.equal((await dispatch(DISPATCH_TOKEN, { mode: 'bogus' })).status, 400);
  const live = await dispatch(DISPATCH_TOKEN, { mode: 'live' });
  assert.equal(live.status, 200);
  assert.equal(live.body.summary.sent, 0, 'the real schedule has nothing due');
  assert.equal(alice.fake.received.length, 0);

  const demo = await dispatch(DISPATCH_TOKEN, { mode: 'synthetic', asOf: '2030-01-10T01:00:00Z' });
  assert.equal(demo.body.summary.sent, 1);
  assert.match(alice.fake.received[0].title, /^【Preview 合成資料】抽選開始/);
  assert.equal((await dispatch(DISPATCH_TOKEN, { mode: 'synthetic', asOf: '2030-01-10T01:00:00Z' })).body.summary.sent, 0, 'same schedule again: no duplicate');
  assert.equal((await dispatch(DISPATCH_TOKEN, { mode: 'synthetic', asOf: '2030-01-17T01:30:00Z' })).body.summary.sent, 1, '3-hour reminder at JST 10:30');
});

test('Production dispatch rejects synthetic and time-travel payloads even with an authorized dispatch token', async t => {
  const [{ handlePushRequest }, { setupApi }] = await Promise.all([import('../src/deploy/push/api.mjs'), import('./helpers/push-api-world.mjs')]);
  const world = await setupApi();
  const fs = await import('node:fs/promises'), path = await import('node:path'), os = await import('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'seigan-dispatch-gate-'));
  const stateFile = path.join(directory, 'dispatch-state');
  await fs.writeFile(stateFile, 'enabled', { mode: 0o600 });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const env = {
    ...world.env, PUSH_ENV: 'production', PUSH_PREVIEW_ORIGIN: undefined, PUSH_PRODUCTION_ORIGIN: 'https://seigan.example',
    PUSH_PRODUCTION_ENABLED: 'yes', PUSH_FIREBASE_PROJECT_ID: 'seigan48', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'push@seigan48.iam.gserviceaccount.com', private_key: 'test-only', project_id: 'seigan48' }),
    PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: 's'.repeat(40), PUSH_DISPATCH_STATE_FILE: stateFile,
  };
  const send = async body => {
    const request = new Request('https://seigan.example/api/push/dispatch', { method: 'POST', headers: { authorization: `Bearer ${world.env.PUSH_DISPATCH_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return handlePushRequest({ request, env }, { now: () => world.now(), fetchImpl: async () => new Response('{}') });
  };
  assert.equal((await send({ mode: 'synthetic', asOf: '2030-01-10T01:00:00Z' })).status, 403);
  assert.equal((await send({ mode: 'live', asOf: '2030-01-10T01:00:00Z' })).status, 403);
});

test('notification center: lists recent events newest first for signed-in testers only', async () => {
  const t = await setup();
  await t.subscribe('alice');
  await t.call('POST', 'dispatch', { token: DISPATCH_TOKEN, origin: null, body: { mode: 'synthetic', asOf: '2030-01-20T04:00:00Z' } });
  const inbox = await t.call('GET', 'inbox', { uid: 'alice' });
  assert.equal(inbox.status, 200);
  assert.ok(inbox.body.items.some(item => item.kind === 'claim_notice' && item.sourceUrl.startsWith('https://www.akb48.co.jp/') && item.synthetic));
  assert.ok(inbox.body.items.every(item => !('endpoint' in item)));
  assert.equal((await t.call('GET', 'inbox')).status, 401);
});

test('API responses are never cacheable', async () => {
  const t = await setup();
  const response = await t.call('GET', 'me', { uid: 'alice' });
  assert.equal(response.headers.get('cache-control'), 'no-store');
});


test('official sales Preview: only Admin can see derived timetable, test-send is only to own device without Cron', async () => {
  const salesSnapshot = { schemaVersion: 1, slug: 'akb48-69th', fetchedAt: '2026-10-20T01:00:00.000Z', data: { entmasters: [
    { id: 'preview-payment', no: 'synthetic preview row', payment_start_date: '2026-10-20 12:00:00', payment_end_date: '2026-10-21 21:00:00' },
  ] } };
  const t = await setup({ salesSnapshot });
  const clock = Date.parse('2026-10-20T01:30:00Z');
  t.setClock(clock);
  t.firebase.setRole('alice', { seiganPro: true, seiganAdmin: true });
  const free = await t.call('GET', 'admin-source-preview', { uid: 'mallory' });
  assert.equal(free.status, 403);
  const pro = await t.call('GET', 'admin-source-preview', { uid: 'bob' });
  assert.equal(pro.status, 403);
  const preview = await t.call('GET', 'admin-source-preview', { uid: 'alice' });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.complete, true);
  assert.equal(typeof preview.body.fetchedAt, 'string');
  assert.equal(preview.body.cronEnabled, false);
  assert.ok(preview.body.events.some(e => e.kind === 'payment_start'), 'existing official entmasters produces payment_start');
  const event = preview.body.events.find(e => e.kind === 'payment_start');
  assert.ok(event.eventKey.startsWith('payment_start:akb48-69th:ent:'));
  assert.ok(event.sourceUrl.startsWith('https://api-official-cd.akb48.co.jp/'));
  const { id } = await t.subscribe('alice');
  const other = await t.subscribe('bob');
  assert.equal((await t.call('POST', 'test', { uid: 'bob', body: { deviceId: other.id, kind: event.kind, sourceEventKey: event.eventKey } })).status, 403,
    'Pro may never test from the admin schedule');
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { deviceId: other.id, kind: event.kind, sourceEventKey: event.eventKey } })).status, 404,
    'Admin cannot deliver to a different account device');
  const testPush = await t.call('POST', 'test', { uid: 'alice', body: { deviceId: id, kind: event.kind, sourceEventKey: event.eventKey } });
  assert.equal(testPush.status, 200);
  assert.equal(testPush.body.accepted, true);
  const inbox = await t.call('GET', 'inbox', { uid: 'alice' });
  assert.ok(inbox.body.items.some(i => i.test && i.title.includes('【測試】付款開始')));
  const otherInbox = await t.call('GET', 'inbox', { uid: 'bob' });
  assert.equal(otherInbox.body.items.some(i => i.test), false);
  assert.equal((await t.call('GET', 'admin-source-preview', { uid: 'alice' })).body.events.length, preview.body.events.length,
    'test send cannot consume or enqueue official schedule events');
});

test('Admin Preview schedules one server-side two-minute test without an immediate push or global Cron', async () => {
  const scheduled = [];
  const salesSnapshot = { schemaVersion: 1, slug: 'akb48-69th', fetchedAt: '2026-10-20T01:00:00.000Z', data: { entmasters: [
    { id: 'preview-payment', no: 'synthetic preview row', payment_start_date: '2026-10-20 12:00:00', payment_end_date: '2026-10-21 21:00:00' },
  ] } };
  const t = await setup({ salesSnapshot, scheduleTest: job => { scheduled.push(job); return { ok: true, scheduledFor: new Date(NOW + 120_000).toISOString() }; } });
  t.setClock(Date.parse('2026-10-20T01:30:00Z'));
  t.firebase.setRole('alice', { seiganPro: true, seiganAdmin: true });
  const own = await t.subscribe('alice');
  const other = await t.subscribe('bob');
  const source = await t.call('GET', 'admin-source-preview', { uid: 'alice' });
  assert.equal(source.status, 200);
  const event = source.body.events.find(x => x.kind === 'payment_start');
  assert.ok(event, 'payment source event exists');
  const body = { deviceId: own.id, kind: event.kind, sourceEventKey: event.eventKey, delaySeconds: 120 };
  assert.equal((await t.call('POST', 'test', { uid: 'bob', body: { ...body, deviceId: other.id } })).status, 403, 'Pro cannot schedule a push test');
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { ...body, deviceId: other.id } })).status, 404, 'Admin cannot use someone else\'s device');
  assert.equal((await t.call('POST', 'test', { uid: 'alice', body: { ...body, delaySeconds: 30 } })).status, 403, 'only fixed 2-minute delay permitted');
  const result = await t.call('POST', 'test', { uid: 'alice', body });
  assert.equal(result.status, 202);
  assert.equal(result.body.scheduled, true);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].uid, 'alice');
  assert.equal(scheduled[0].deviceId, own.id);
  assert.equal(scheduled[0].delayMs, 120000);
  assert.equal(typeof scheduled[0].token, 'string');
  assert.equal(own.fake.received.length, 0, 'the event has not yet been sent, not an immediate-send illusion');
  assert.equal(other.fake.received.length, 0, 'the other user receives nothing');
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM events').first()).n, 0,
    'one-shot test does not queue official notification events');
});
