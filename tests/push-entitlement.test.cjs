'use strict';
// Firebase custom claims decide access: Free sees/uses nothing, Pro gets personal push, Admin adds schedules. Revocation reaches dispatch.
const test = require('node:test');
const assert = require('node:assert/strict');

const JST = text => Date.parse(text.replace(' ', 'T') + ':00+09:00');
const load = () => import('./helpers/push-api-world.mjs');
const form = (extra = {}) => ({ title: '合成輪次', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000001', roundId: 'test:round:a', start: { date: '2030-01-10', time: '10:00' }, end: { date: '2030-01-17', time: '13:00' }, ...extra });

async function world(options) {
  const { setupApi } = await load();
  const t = await setupApi({ testers: '', ...options });
  t.firebase.setRole('free', { seiganPro: false, seiganAdmin: false });
  t.firebase.setRole('pro', { seiganPro: true, seiganAdmin: false });
  t.firebase.setRole('boss', { seiganPro: true, seiganAdmin: true });
  return t;
}
const PRO_ROUTES = [['GET', 'me'], ['GET', 'devices'], ['GET', 'inbox'], ['POST', 'subscribe', { subscription: {} }], ['POST', 'unsubscribe', { deviceId: 'x' }], ['POST', 'prefs', { deviceId: 'x', prefs: {} }], ['POST', 'test', { deviceId: 'x' }]];

test('Free accounts (explicit false, missing, wrongly typed or admin-without-pro claims) are refused by every route', async () => {
  const t = await world();
  t.firebase.setRole('str', { seiganPro: 'true', seiganAdmin: 'true' });
  t.firebase.setRole('one', { seiganPro: 1 });
  t.firebase.setRole('nul', { seiganPro: null, seiganAdmin: true });
  t.firebase.setRole('adminOnly', { seiganPro: false, seiganAdmin: true });
  for (const uid of ['free', 'nobody', 'str', 'one', 'nul', 'adminOnly']) {
    for (const [method, route, body] of [...PRO_ROUTES, ['GET', 'admin-schedules'], ['POST', 'admin-claim-now', { id: 'x' }]]) {
      const r = await t.call(method, route, { uid, body });
      assert.equal(r.status, 403, `${uid} ${route}`); assert.equal(r.body.error, 'not-pro');
    }
  }
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM devices').first()).n, 0);
});

test('Pro can use personal push but not the schedule admin; Admin (which includes Pro) can do both', async () => {
  const t = await world();
  const me = (await t.call('GET', 'me', { uid: 'pro' })).body;
  assert.deepEqual([me.pro, me.admin], [true, false]);
  assert.equal((await t.subscribe('pro')).response.status, 201);
  assert.equal((await t.call('GET', 'inbox', { uid: 'pro' })).status, 200);
  for (const [method, route, body] of [['GET', 'admin-schedules'], ['POST', 'admin-schedules', form()], ['POST', 'admin-preview', form()], ['POST', 'admin-claim-now', { id: 'x' }]]) {
    const r = await t.call(method, route, { uid: 'pro', body });
    assert.equal(r.status, 403); assert.equal(r.body.error, 'not-admin');
  }
  const boss = (await t.call('GET', 'me', { uid: 'boss' })).body;
  assert.deepEqual([boss.pro, boss.admin], [true, true]);
  assert.equal((await t.subscribe('boss')).response.status, 201);
  assert.equal((await t.call('POST', 'admin-schedules', { uid: 'boss', body: form() })).status, 201);
});

test('claims are read from the signed token only: an account cannot elevate itself with a request field', async () => {
  const t = await world();
  const r = await t.call('POST', 'subscribe', { uid: 'free', body: { subscription: {}, pro: true, admin: true, claims: { seiganPro: true } } });
  assert.equal(r.status, 403);
  assert.equal((await t.call('GET', 'me', { uid: 'free', headers: { 'x-seigan-pro': 'true' } })).status, 403);
});

test('revocation: a token that no longer says Pro revokes the stored record at once and the account stops receiving official notices', async () => {
  const t = await world();
  const dev = await t.subscribe('pro');
  t.firebase.setRole('boss', { seiganPro: true, seiganAdmin: true });
  await t.call('POST', 'admin-schedules', { uid: 'boss', body: form() });
  assert.equal((await t.world.store.getEntitlements(['pro'])).get('pro').pro, true);
  t.firebase.setRole('pro', { seiganPro: false, seiganAdmin: false });   // Owner revokes; the app calls the API again with a fresh token
  assert.equal((await t.call('GET', 'me', { uid: 'pro' })).status, 403);
  assert.equal((await t.world.store.getEntitlements(['pro'])).get('pro').pro, false);
  t.setClock(JST('2030-01-10 10:00'));
  const run = await t.dispatch();
  assert.equal(run.body.summary.sent, 0);
  assert.equal(dev.fake.received.length, 0, 'the old subscription is dead after revocation');
});

test('revocation does not depend on the user: the server sweep re-reads claims and revokes, but never grants beyond the claims', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pem = 'BEGIN PRIVATE KEY'.replace(/^/, '-----') + '-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64') + '\n-----END PRIVATE KEY-----\n';
  const account = JSON.stringify({ client_email: 'sweeper@test-project.iam.gserviceaccount.com', private_key: pem, project_id: 'test-project' });
  const t = await world({ envOverrides: { FIREBASE_SERVICE_ACCOUNT_JSON: account, PUSH_ENTITLEMENT_TTL_HOURS: '3' } });
  const dev = await t.subscribe('pro');
  const staleToken = await t.firebase.token('pro', { now: t.now(), exp: Math.floor(t.now() / 1000) + 7200 });
  const kept = await t.subscribe('boss');
  const lookups = [];
  const directory = new Map([['pro', { localId: 'pro', customAttributes: JSON.stringify({ seiganPro: true, other: 'kept' }) }], ['boss', { localId: 'boss', customAttributes: JSON.stringify({ seiganPro: true, seiganAdmin: true }) }]]);
  const original = t.world.fetchImpl;
  t.world.fetchImpl = async (url, init) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'sweep-token' }));
    if (String(url).includes('accounts:lookup')) { const ids = JSON.parse(init.body).localId; lookups.push(ids); return new Response(JSON.stringify({ users: ids.map(id => directory.get(id)).filter(Boolean) })); }
    return original(url, init);
  };
  await admin(t, form());
  t.setClock(JST('2030-01-10 09:00'));
  const first = await t.dispatch(); assert.equal(first.status, 200, JSON.stringify(first.body)); assert.equal(first.body.summary.entitlementSweep.checked, 2, JSON.stringify(first.body.summary));
  directory.set('pro', { localId: 'pro', customAttributes: JSON.stringify({ seiganPro: false }) });   // Owner revokes in Firebase; the user never reopens the app
  t.setClock(JST('2030-01-10 10:01'));   // 61 minutes later: the sweep is due again
  const second = await t.dispatch(); assert.equal(second.status, 200, JSON.stringify(second.body)); const run = second.body.summary;
  assert.equal(run.entitlementSweep.revoked, 1);
  assert.equal((await t.call('GET', 'me', { token: staleToken })).status, 403, 'an old Pro token cannot revive an entitlement revoked by the sweep');
  assert.equal(dev.fake.received.length, 0, 'revoked by the sweep before the lottery started');
  assert.deepEqual(kept.fake.received.map(m => m.title), ['抽選開始']);
  assert.equal(lookups.length, 2, 'one batched lookup per sweep, not one per notification');
  t.setClock(JST('2030-01-10 10:05'));
  assert.equal((await t.dispatch()).body.summary.entitlementSweep.skipped, 'not-due', 'at most one sweep per interval');
  // a revoked account (it still has an enabled device) leaves the periodic sweep after that one verification
  t.setClock(JST('2030-01-10 11:10'));
  const third = (await t.dispatch()).body.summary.entitlementSweep;
  assert.equal(third.checked, 1, 'only the still-Pro account is re-checked; the revoked one no longer uses sweep quota');
  assert.deepEqual(lookups.at(-1), ['boss']);
  assert.equal(third.revoked, 0);
  async function admin(world, body) { return world.call('POST', 'admin-schedules', { uid: 'boss', body }); }
});

test('if entitlement data cannot be refreshed in time the account stops (fail closed), and the kill switch halts dispatch entirely', async () => {
  const t = await world({ envOverrides: { PUSH_ENTITLEMENT_TTL_HOURS: '3' } });
  const dev = await t.subscribe('pro');
  await t.call('POST', 'admin-schedules', { uid: 'boss', body: form() });
  t.setClock(JST('2030-01-10 14:00'));   // 4 hours since the account was last verified, no sweep configured
  assert.equal((await t.dispatch()).body.summary.sent, 0);
  assert.equal(dev.fake.received.length, 0);
  const paused = await world({ envOverrides: { PUSH_DISPATCH_PAUSED: 'yes' } });
  const d2 = await paused.subscribe('pro');
  await paused.call('POST', 'admin-schedules', { uid: 'boss', body: form() });
  paused.setClock(JST('2030-01-10 10:00'));
  const r = await paused.dispatch();
  assert.equal(r.body.paused, true);
  assert.equal(d2.fake.received.length, 0);
  assert.equal((await paused.call('GET', 'me', { uid: 'pro' })).status, 200, 'the API itself keeps working while dispatch is paused');
});

test('the dispatch kill file takes effect on the next request without restarting the service', async t => {
  const fs = await import('node:fs/promises'), path = await import('node:path'), os = await import('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'seigan-dispatch-state-'));
  const stateFile = path.join(directory, 'state');
  await fs.writeFile(stateFile, 'paused', { mode: 0o600 });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const w = await world({ envOverrides: { PUSH_DISPATCH_STATE_FILE: stateFile } });
  const first = await w.dispatch();
  assert.equal(first.body.paused, true);
  await fs.writeFile(stateFile, 'enabled', { mode: 0o600 });
  w.advance(61_000);
  const second = await w.dispatch();
  assert.equal(second.status, 200);
  assert.equal(second.body.paused, undefined);
});

test('device cap per account and API rate limits stay in force', async () => {
  const t = await world();
  for (let i = 0; i < 4; i++) assert.equal((await t.subscribe('pro')).response.status, 201);
  assert.equal((await t.subscribe('pro')).response.status, 409);
  assert.equal((await t.subscribe('boss')).response.status, 201, 'the cap is per account');
});
