'use strict';
// Client side of Free / Pro / Admin: scoped storage, entitlement lookup with one forced token refresh, fail-closed UI gate.
const test = require('node:test');
const assert = require('node:assert/strict');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function browserWin(initial = {}) {
  const storage = new Map(Object.entries(initial));
  return { storage, win: { location: { href: 'https://preview.test/', origin: 'https://preview.test' }, localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }, navigator: {}, matchMedia: () => ({ matches: false }) } };
}
function makeClient({ roles, initialStorage = {}, uidRef = { value: 'alice' } } = {}) {
  const { win, storage } = browserWin(initialStorage);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const route = url.replace('/api/push/', '');
    calls.push({ route, auth: init.headers?.Authorization });
    if (route === 'config') return json({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) });
    const token = (init.headers?.Authorization || '').replace('Bearer ', '');
    const role = roles(token, uidRef.value);
    if (!role.pro) return json({ error: 'not-pro' }, 403);
    if (route === 'me') return json({ allowed: true, pro: true, admin: role.admin, uid: uidRef.value, devices: role.devices || [] });
    return json({}, 404);
  };
  return import('../src/push/client.mjs').then(({ createPushClient }) => {
    const refreshes = [];
    const client = createPushClient({ getUid: () => uidRef.value, getToken: async ({ forceRefresh } = {}) => { if (forceRefresh) refreshes.push(uidRef.value); return forceRefresh ? 'fresh' : 'stale'; }, fetchImpl, win });
    return { client, storage, calls, refreshes, uidRef };
  });
}

test('entitlement: Free is refused after exactly ONE forced token refresh; a just-granted Pro is picked up by it', async () => {
  const free = await makeClient({ roles: () => ({ pro: false }) });
  assert.deepEqual((await free.client.entitlement()).pro, false);
  assert.equal(free.refreshes.length, 1);
  await free.client.entitlement(); await free.client.entitlement();
  assert.equal(free.refreshes.length, 1, 'no refresh loop for a Free account');
  const granted = await makeClient({ roles: token => ({ pro: token === 'fresh', admin: false }) });
  const access = await granted.client.entitlement();
  assert.deepEqual([access.pro, access.admin, access.uid], [true, false, 'alice']);
  const admin = await makeClient({ roles: () => ({ pro: true, admin: true }) });
  assert.equal((await admin.client.entitlement()).admin, true);
  assert.equal(admin.refreshes.length, 0, 'an entitled account never forces a refresh');
});

test('entitlement fails closed: signed out, server down, malformed answers and a disabled deployment all mean no access', async () => {
  const { createPushClient } = await import('../src/push/client.mjs');
  const mk = (fetchImpl, token = 't') => createPushClient({ getUid: () => 'alice', getToken: async () => token, fetchImpl, win: browserWin().win });
  const cfg = { enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) };
  assert.equal((await mk(async url => (url.endsWith('config') ? json(cfg) : json({}, 401)), null).entitlement()).pro, false);
  assert.equal((await mk(async url => { if (url.endsWith('config')) return json(cfg); throw new Error('offline'); }).entitlement()).pro, false);
  assert.equal((await mk(async url => (url.endsWith('config') ? json(cfg) : new Response('<html>', { status: 200 }))).entitlement()).pro, false);
  assert.equal((await mk(async url => (url.endsWith('config') ? json(cfg) : json({ pro: 'true', admin: true }))).entitlement()).pro, false, 'only boolean true counts');
  assert.equal((await mk(async () => json({ enabled: false })).entitlement()).pro, false);
});

test('device, draft and unsaved choices are scoped to the signed-in account; legacy global keys are discarded and only adopted when the server lists the device', async () => {
  const uidRef = { value: 'alice' };
  const legacy = { 'seigan48-push-device': 'dev-A', 'seigan48-push-prefs-draft': JSON.stringify({ lottery_start: false }), 'seigan48-push-prefs-unsaved': JSON.stringify({ lottery_start: false }) };
  const t = await makeClient({ roles: () => ({ pro: true, admin: false, devices: [{ id: 'dev-A', enabled: true, prefs: {} }] }), initialStorage: legacy, uidRef });
  assert.deepEqual([...t.storage.keys()], [], 'legacy global keys are gone');
  assert.equal(t.client.deviceId(), '');
  await t.client.status();
  assert.equal(t.storage.get('seigan48-push-device:alice'), 'dev-A', 'adopted by the account the server lists it under');
  t.client.setDraftPrefs({ lottery_start: false, lottery_soon: true }); t.client.setUnsavedPrefs({ lottery_start: false });
  assert.ok(t.storage.has('seigan48-push-prefs-draft:alice') && t.storage.has('seigan48-push-prefs-unsaved:alice'));
  uidRef.value = 'bob';
  assert.equal(t.client.deviceId(), ''); assert.equal(t.client.unsavedPrefs(), null);
  assert.equal(t.client.draftPrefs().lottery_start, true, 'bob starts from defaults, not from alice');
  t.client.setDraftPrefs({ lottery_start: false }); t.client.setUnsavedPrefs({ lottery_end: false });
  uidRef.value = null;
  assert.equal(t.client.deviceId(), ''); t.client.setDraftPrefs({ lottery_start: false });
  assert.deepEqual([...t.storage.keys()].sort(), ['seigan48-push-device:alice', 'seigan48-push-prefs-draft:alice', 'seigan48-push-prefs-draft:bob', 'seigan48-push-prefs-unsaved:alice', 'seigan48-push-prefs-unsaved:bob'], 'signed out: nothing is written');
  uidRef.value = 'alice';
  assert.equal(t.client.deviceId(), 'dev-A'); assert.equal(t.client.unsavedPrefs().lottery_start, false);
});

test('a legacy device id is NOT adopted by an account that does not own it', async () => {
  const t = await makeClient({ roles: () => ({ pro: true, admin: false, devices: [] }), initialStorage: { 'seigan48-push-device': 'dev-A' } });
  await t.client.status();
  assert.equal(t.client.deviceId(), '');
});

test('an answer for a token fetched while the account changed is discarded', async () => {
  const uidRef = { value: 'alice' };
  const { createPushClient } = await import('../src/push/client.mjs');
  const client = createPushClient({ getUid: () => uidRef.value, getToken: async () => { uidRef.value = 'bob'; return 'token-of-alice'; }, fetchImpl: async () => json({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) }), win: browserWin().win });
  assert.equal((await client.entitlement()).pro, false);
});

// ---- the UI gate ----
function fakeNode() {
  const attrs = new Set();
  return { hidden: false, attrs, toggleAttribute(name, on) { on ? attrs.add(name) : attrs.delete(name); }, setAttribute(name) { attrs.add(name); }, removeAttribute(name) { attrs.delete(name); } };
}
function gate({ answers }) {
  const bell = fakeNode(), tab = fakeNode(), panel = fakeNode();
  let listener = null, lost = null;
  const client = { entitlement: async () => answers.shift(), resetSession() {}, onAccessLost(fn) { lost = fn; } };
  const changes = [];
  return import('../src/ui/push-access.mjs').then(({ createPushAccess }) => {
    const access = createPushAccess({ client, targets: [bell, tab], panels: [panel], onAuthChange: fn => { listener = fn; }, onChange: (next, previous) => changes.push([previous.pro, next.pro, next.admin]), minRefreshGapMs: 0, listen: null });
    return { access, bell, tab, panel, signal: user => listener(user), lose: () => lost(), changes };
  });
}

test('UI gate: hidden and inert by default; Free / error / signed-out stay hidden; Pro shows bell + tab; Admin adds admin', async () => {
  const t = await gate({ answers: [{ pro: false }, { pro: true, admin: false, uid: 'a' }, { pro: true, admin: true, uid: 'a' }, null] });
  for (const node of [t.bell, t.tab]) { assert.equal(node.hidden, true); assert.ok(node.attrs.has('inert')); }
  assert.equal(t.panel.hidden, true);
  await t.access.refresh({ force: true });
  assert.equal(t.access.canUse(), false); assert.equal(t.bell.hidden, true);
  await t.access.refresh({ force: true });
  assert.deepEqual([t.access.canUse(), t.access.isAdmin(), t.bell.hidden, t.tab.hidden], [true, false, false, false]);
  assert.ok(!t.bell.attrs.has('inert') && !t.panel.attrs.has('inert'));
  assert.equal(t.panel.hidden, true, 'the page router, not the gate, decides when the panel shows');
  await t.access.refresh({ force: true });
  assert.equal(t.access.isAdmin(), true);
  await t.access.refresh({ force: true });   // the lookup failed -> fail closed
  assert.deepEqual([t.access.canUse(), t.bell.hidden, t.tab.hidden, t.panel.hidden], [false, true, true, true]);
});

test('UI gate: logout, account switch and a server "not-pro" hide everything immediately; a stale answer cannot re-show it', async () => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const t = await gate({ answers: [{ pro: true, admin: true, uid: 'a' }] });
  await t.access.refresh({ force: true });
  assert.equal(t.access.isAdmin(), true);
  t.signal(null);                                           // logout
  assert.deepEqual([t.access.canUse(), t.bell.hidden, t.panel.hidden, t.access.isAdmin()], [false, true, true, false]);
  const t2 = await gate({ answers: [{ pro: true, admin: false, uid: 'a' }] });
  await t2.access.refresh({ force: true });
  t2.lose();                                                // any call answered 403 not-pro
  assert.deepEqual([t2.access.canUse(), t2.tab.hidden], [false, true]);
  // account switch while an old answer is still in flight
  const t3 = await gate({ answers: [] });
  let resolveOld;
  const entitlements = [new Promise(resolve => { resolveOld = resolve; }), Promise.resolve({ pro: false })];
  const { createPushAccess } = await import('../src/ui/push-access.mjs');
  const bell = fakeNode(); let listener;
  const access = createPushAccess({ client: { entitlement: () => entitlements.shift(), resetSession() {}, onAccessLost() {} }, targets: [bell], onAuthChange: fn => { listener = fn; }, minRefreshGapMs: 0, listen: null });
  const first = access.refresh({ force: true });
  listener({ uid: 'b' });                                   // switch to a Free account
  resolveOld({ pro: true, admin: true, uid: 'a' });         // the OLD account's answer arrives late
  await first;
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(access.canUse(), false); assert.equal(bell.hidden, true);
  void slow; void release; void t3;
});

test('a stale in-flight entitlement check cannot consume the next sign-in\'s single forced refresh, and a probe\'s own not-pro is not an "access lost" event', async () => {
  const { createPushClient } = await import('../src/push/client.mjs');
  const { win } = browserWin();
  let release; const gate = new Promise(resolve => { release = resolve; });
  let granted = false, lost = 0, slow = true;
  const refreshes = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('config')) return json({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) });
    if (slow) { slow = false; await gate; }   // the FIRST account check is still in flight when the account signs in again
    const pro = (init.headers.Authorization || '').endsWith('fresh') && granted;
    return pro ? json({ allowed: true, pro: true, admin: false, uid: 'alice', devices: [] }) : json({ error: 'not-pro' }, 403);
  };
  const client = createPushClient({ getUid: () => 'alice', getToken: async ({ forceRefresh } = {}) => { if (forceRefresh) refreshes.push(1); return forceRefresh ? 'fresh' : 'stale'; }, fetchImpl, win });
  client.onAccessLost(() => { lost++; });
  const first = client.entitlement();              // old session, stuck on the network
  await new Promise(resolve => setTimeout(resolve, 10));
  client.resetSession(); granted = true;           // same account signs in again after the Owner granted Pro
  const second = client.entitlement();
  release();
  const [stale, fresh] = await Promise.all([first, second]);
  assert.equal(stale.pro, false, 'the stale check reports no access and does not take the forced refresh');
  assert.equal(fresh.pro, true, 'the new session still gets its one forced refresh');
  assert.equal(lost, 0, 'entitlement probes never raise "access lost"');
});

// ---- remembered Pro answer (first-frame bell) ----
function memoryStore(initial = null) {
  let value = initial;
  return { read: () => value, write: next => { value = { uid: next.uid, pro: true, admin: next.admin === true }; }, clear: () => { value = null; }, peek: () => value };
}
async function rememberedGate({ answers, remembered }) {
  const { createPushAccess } = await import('../src/ui/push-access.mjs');
  const bell = fakeNode(); const memory = memoryStore(remembered);
  let listener = null, lost = null;
  const client = { entitlement: async () => answers.shift(), resetSession() {}, onAccessLost(fn) { lost = fn; } };
  const access = createPushAccess({ client, targets: [bell], onAuthChange: fn => { listener = fn; }, minRefreshGapMs: 0, listen: null, memory });
  return { access, bell, memory, signal: user => listener(user), lose: () => lost() };
}

test('remembered Pro: the bell shows before any server answer, and the same account restoring its session keeps it up', async () => {
  const t = await rememberedGate({ remembered: { uid: 'a', pro: true, admin: true }, answers: [{ pro: true, admin: true, uid: 'a' }] });
  assert.deepEqual([t.bell.hidden, t.access.canUse(), t.access.isAdmin()], [false, true, true], 'visible with the first frame');
  t.signal({ uid: 'a' });
  assert.equal(t.bell.hidden, false, 'the restored session of the same account does not flicker the bell');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual([t.access.canUse(), t.memory.peek()?.uid], [true, 'a']);
});

test('remembered Pro is only a hint: Free answer, logout, another account and a 403 hide it and forget it', async () => {
  const free = await rememberedGate({ remembered: { uid: 'a', pro: true }, answers: [{ pro: false }] });
  await free.access.refresh({ force: true });
  assert.deepEqual([free.bell.hidden, free.memory.peek()], [true, null], 'a revoked Pro is hidden and forgotten');
  const out = await rememberedGate({ remembered: { uid: 'a', pro: true }, answers: [] });
  out.signal(null);
  assert.deepEqual([out.bell.hidden, out.memory.peek()], [true, null], 'logout clears it at once (shared device)');
  const other = await rememberedGate({ remembered: { uid: 'a', pro: true }, answers: [{ pro: false }] });
  other.signal({ uid: 'b' });
  assert.deepEqual([other.bell.hidden, other.memory.peek()], [true, null], 'another account never sees the previous account\'s bell');
  const lost = await rememberedGate({ remembered: { uid: 'a', pro: true }, answers: [] });
  lost.lose();
  assert.deepEqual([lost.bell.hidden, lost.memory.peek()], [true, null]);
  const fresh = await rememberedGate({ remembered: null, answers: [{ pro: true, admin: false, uid: 'c' }] });
  assert.equal(fresh.bell.hidden, true, 'nothing remembered: hidden until the server says Pro');
  await fresh.access.refresh({ force: true });
  assert.deepEqual(fresh.memory.peek(), { uid: 'c', pro: true, admin: false }, 'a confirmed Pro answer is remembered');
});

test('localAccessMemory stores only uid + booleans and rejects anything malformed', async () => {
  const { localAccessMemory } = await import('../src/ui/push-access.mjs');
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  const memory = localAccessMemory(() => storage);
  memory.write({ uid: 'a', pro: true, admin: true, token: 'secret', me: { devices: [] } });
  assert.deepEqual(JSON.parse(map.get('seigan48-push-access')), { uid: 'a', pro: true, admin: true });
  assert.deepEqual(memory.read(), { uid: 'a', pro: true, admin: true });
  for (const raw of ['{', 'null', '{"uid":"a","pro":"true"}', '{"pro":true}', '{"uid":"","pro":true}']) { map.set('seigan48-push-access', raw); assert.equal(memory.read(), null, raw); }
  memory.clear(); assert.equal(map.has('seigan48-push-access'), false);
  assert.equal(localAccessMemory(() => { throw new Error('blocked'); }).read(), null, 'blocked storage is just "nothing remembered"');
});
