'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const importClient = () => import('../src/push/client.mjs');

test('support detection: iOS needs the Home Screen app, old iOS and missing APIs are explained, nothing is requested', async () => {
  const { describeSupport, SUPPORT_TEXT } = await importClient();
  const base = { ios: false, standalone: false, hasServiceWorker: true, hasPush: true, hasNotification: true, permission: 'default' };
  assert.equal(describeSupport({ ...base, ios: true, iosVersion: 17.4, standalone: false }).reason, 'ios-not-installed');
  assert.equal(describeSupport({ ...base, ios: true, iosVersion: 17.4, standalone: true }).state, 'ready');
  assert.equal(describeSupport({ ...base, ios: true, iosVersion: 15.8, standalone: true }).reason, 'ios-too-old');
  assert.equal(describeSupport({ ...base, ios: true, iosVersion: 17, standalone: true, hasPush: false }).state, 'unsupported');
  assert.equal(describeSupport({ ...base, hasNotification: false }).reason, 'no-api');
  assert.equal(describeSupport({ ...base, permission: 'denied' }).state, 'denied');
  assert.equal(describeSupport({ ...base, permission: 'granted' }).state, 'ready-granted');
  assert.equal(describeSupport(base).state, 'ready');
  for (const reason of ['ios-not-installed', 'ios-too-old', 'no-api', 'permission-denied']) assert.ok(SUPPORT_TEXT[reason].length > 10);
  assert.match(SUPPORT_TEXT['ios-not-installed'], /加入主畫面/);
});

test('environment detection reads iOS, standalone mode and Notification.permission', async () => {
  const { readEnvironment } = await importClient();
  const win = { navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)', standalone: true, serviceWorker: {} }, PushManager: function () {}, Notification: { permission: 'granted' }, matchMedia: () => ({ matches: false }) };
  const env = readEnvironment(win);
  assert.equal(env.ios, true); assert.equal(env.iosVersion, 17.04); assert.equal(env.standalone, true); assert.equal(env.permission, 'granted'); assert.equal(env.hasPush, true);
});

function fakeBrowser({ permissionAnswers = ['granted'], subscribeFails = false } = {}) {
  const storage = new Map();
  const calls = [];
  let subscription = null;
  const answers = [...permissionAnswers];
  const win = {
    location: { href: 'https://preview.test/', origin: 'https://preview.test' },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    navigator: {
      userAgent: 'Chrome', serviceWorker: {
        register: async (url, options) => { calls.push(['register', String(url), options]); return registration; },
        getRegistration: async () => registration, ready: Promise.resolve(),
      },
    },
    PushManager: function () {},
    Notification: { permission: 'default', requestPermission: async () => { calls.push(['permission']); const answer = answers.shift() || 'granted'; win.Notification.permission = answer; return answer; } },
    matchMedia: () => ({ matches: true }),
  };
  const registration = { pushManager: {
    getSubscription: async () => subscription,
    subscribe: async options => {
      calls.push(['subscribe', options.userVisibleOnly, options.applicationServerKey.length]);
      if (subscribeFails) throw new Error('push service unreachable');
      subscription = { toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => { calls.push(['unsubscribe']); subscription = null; return true; } };
      return subscription;
    },
  } };
  registration.update = async () => { calls.push(['update']); };
  return { win, calls, storage };
}

function fakeServer({ enabled = true, subscribeStatus = 201 } = {}) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, init });
    const route = url.replace('/api/push/', '');
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (route === 'config') return json(enabled ? { enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) } : { enabled: false });
    if (route === 'subscribe') return subscribeStatus === 201 ? json({ device: { id: 'dev-1', prefs: {}, enabled: true } }, 201) : json({ error: 'not-pro' }, subscribeStatus);
    if (route === 'unsubscribe') return json({ ok: true });
    if (route === 'me') return json({ allowed: true, devices: [{ id: 'dev-1', enabled: true, prefs: {} }] });
    return json({ ok: true });
  };
  return { requests, fetchImpl };
}

test('first-time enable asks for permission only when enable() is called, then subscribes and registers with the server', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser(), server = fakeServer();
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 'id-token', fetchImpl: server.fetchImpl, win: browser.win });
  assert.equal(await client.status().then(s => s.enabled), true);
  assert.equal(browser.calls.some(call => call[0] === 'permission'), false, 'status checks never prompt');
  assert.equal(browser.calls.some(call => call[0] === 'register'), false, 'nothing is registered before the user opts in');
  const result = await client.enable();
  assert.equal(result.ok, true);
  assert.deepEqual(browser.calls.map(call => call[0]), ['permission', 'register', 'subscribe']);
  assert.match(browser.calls[1][1], /sw\.js$/);
  assert.equal(browser.calls[2][1], true, 'userVisibleOnly');
  assert.equal(browser.calls[2][2], 65);
  const post = server.requests.find(request => request.url.endsWith('/subscribe'));
  assert.equal(post.init.headers.Authorization, 'Bearer id-token');
  assert.equal(post.init.credentials, 'same-origin', 'cookies (e.g. Cloudflare Access) travel with same-origin API calls');
  assert.equal(post.init.redirect, 'manual');
  assert.equal(browser.storage.get('seigan48-push-device:alice'), 'dev-1');
});

test('an existing push service worker is checked for updates on app resume without requesting notification permission', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser();
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => null, fetchImpl: fakeServer({ enabled: false }).fetchImpl, win: browser.win });
  assert.equal(await client.refreshWorker(), browser.win.navigator.serviceWorker.getRegistration() && await browser.win.navigator.serviceWorker.getRegistration());
  assert.deepEqual(browser.calls, [['update']], 'resume checks the installed worker and does not prompt, subscribe, or replace it');
  assert.equal(browser.win.Notification.permission, 'default');
});

test('permission denied: no subscription is made; granting later (after the user fixes settings) works', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser({ permissionAnswers: ['denied', 'granted'] }), server = fakeServer();
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl: server.fetchImpl, win: browser.win });
  const denied = await client.enable();
  assert.deepEqual([denied.ok, denied.code], [false, 'permission-denied']);
  assert.equal(browser.calls.some(call => call[0] === 'subscribe'), false);
  assert.equal(client.support().state, 'denied');
  browser.win.Notification.permission = 'default';        // user re-allowed in system settings
  assert.equal(client.support().state, 'ready');
  assert.equal((await client.enable()).ok, true);
});

test('failed server registration rolls back the browser subscription; signed-out users are not subscribed at all', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser(), server = fakeServer({ subscribeStatus: 403 });
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl: server.fetchImpl, win: browser.win });
  const result = await client.enable();
  assert.deepEqual([result.ok, result.code], [false, 'not-pro']);
  assert.equal(browser.calls.at(-1)[0], 'unsubscribe');
  assert.equal(browser.storage.has('seigan48-push-device:alice'), false);
  const signedOut = createPushClient({ getUid: () => 'alice', getToken: async () => null, fetchImpl: fakeServer().fetchImpl, win: fakeBrowser().win });
  assert.equal((await signedOut.status()).signedIn, false);
});

test('disable unsubscribes in the browser and on the server; a disabled/orphaned device is reported', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser(), server = fakeServer();
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl: server.fetchImpl, win: browser.win });
  await client.enable();
  assert.equal((await client.status()).device.id, 'dev-1');
  assert.equal((await client.disable()).ok, true);
  assert.ok(server.requests.some(request => request.url.endsWith('/unsubscribe')));
  assert.equal(browser.calls.at(-1)[0], 'unsubscribe');
  assert.equal(client.deviceId(), '');
  // browser lost its subscription (user revoked in OS settings) while the server still lists the device
  await client.enable();
  await browser.win.navigator.serviceWorker.getRegistration().then(reg => reg.pushManager.getSubscription()).then(sub => sub.unsubscribe());
  const status = await client.status();
  assert.equal(status.device, null); assert.equal(status.orphaned, true);
});

test('a production-like server (push disabled) keeps the whole feature hidden and unprompted', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser();
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl: fakeServer({ enabled: false }).fetchImpl, win: browser.win });
  assert.deepEqual(await client.status(), { enabled: false, reason: 'disabled' });
  assert.deepEqual(await client.enable(), { ok: false, code: 'not-enabled' });
  assert.deepEqual(browser.calls, []);
});

test('notification intent is one-shot across URL recovery and duplicate service-worker messages', async () => {
  const { tabFromLocation, notificationIntentFromLocation, listenForNotificationClicks } = await importClient();
  for (const href of ['https://x.test/?notify=home', 'https://x.test/?notify=lottery&kind=lottery_start', 'https://x.test/?notify=notifications', 'https://x.test/?notify=']) assert.equal(tabFromLocation({ href }), 'schedule', href);
  assert.deepEqual(notificationIntentFromLocation({ href: 'https://x.test/?notify=click-123' }), { id: 'click-123' });
  assert.equal(notificationIntentFromLocation({ href: 'https://x.test/' }), null, 'normal app-icon restore has no push intent');
  assert.equal(tabFromLocation({ href: 'https://x.test/' }), '');
  assert.equal(tabFromLocation({ href: 'not a url' }), '');
  let handler; let homes = 0;
  const win = { navigator: { serviceWorker: { addEventListener: (type, fn) => { handler = fn; }, removeEventListener() {} } } };
  listenForNotificationClicks(() => { homes++; }, win);
  let ack;
  handler({ data: { type: 'seigan48-notification-click', clickId: 'click-123', home: true }, ports: [{ postMessage: message => { ack = message; } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ack, { type: 'seigan48-notification-click-ack', clickId: 'click-123', routed: true }, 'the page acknowledges after routing before the worker falls back to a reload');
  handler({ data: { type: 'seigan48-notification-click', clickId: 'click-123', home: true } });
  handler({ data: { type: 'seigan48-notification-click', clickId: 'click-124', home: true } });
  handler({ data: { type: 'seigan48-notification-click', tab: 'lottery' } });   // an older worker's message still means home
  handler({ data: { type: 'other' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(homes, 3, 'duplicate delivery of one click is consumed once; distinct clicks and old-worker messages still route');
});

test('notification click is acknowledged only after asynchronous navigation succeeds', async () => {
  const { listenForNotificationClicks } = await importClient();
  let handler;
  let finishNavigation;
  let ack = null;
  let duplicateAck = null;
  let homes = 0;
  const win = { navigator: { serviceWorker: { addEventListener: (_type, fn) => { handler = fn; } } } };
  listenForNotificationClicks(async () => {
    homes++;
    await new Promise(resolve => { finishNavigation = resolve; });
    return true;
  }, win);
  handler({ data: { type: 'seigan48-notification-click', clickId: 'async-click', home: true }, ports: [{ postMessage: message => { ack = message; } }] });
  handler({ data: { type: 'seigan48-notification-click', clickId: 'async-click', home: true }, ports: [{ postMessage: message => { duplicateAck = message; } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(homes, 1);
  assert.equal(ack, null, 'the worker must retain its durable URL fallback while routing is pending');
  finishNavigation();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ack, { type: 'seigan48-notification-click-ack', clickId: 'async-click', routed: true });
  assert.deepEqual(duplicateAck, { type: 'seigan48-notification-click-ack', clickId: 'async-click', routed: true });
  assert.equal(homes, 1, 'duplicate messages share one in-flight navigation');

  let refusedHandler;
  let refusedAck = null;
  const refusedWin = { navigator: { serviceWorker: { addEventListener: (_type, fn) => { refusedHandler = fn; } } } };
  listenForNotificationClicks(() => false, refusedWin);
  refusedHandler({ data: { type: 'seigan48-notification-click', clickId: 'declined-click', home: true }, ports: [{ postMessage: message => { refusedAck = message; } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refusedAck, null, 'declining an unsaved-settings confirmation leaves the intent unconsumed');
});

test('service worker: push shows a notification (always), every click goes home, and it never intercepts fetches', async () => {
  const fs = require('node:fs');
  const source = fs.readFileSync('sw.js', 'utf8');
  assert.doesNotMatch(source, /addEventListener\(\s*['"]fetch['"]/, 'no fetch handler: the app shell is never cached or altered');
  assert.doesNotMatch(source, /caches\.|importScripts|eval\(|new Function/);
  const listeners = {};
  const shown = []; const opened = []; const posted = []; const navigated = []; let focused = 0;
  const scope = 'https://preview.test/';
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting() {}, clients: {
      claim: async () => {}, matchAll: async () => (self.windows), openWindow: async url => { opened.push(url); },
    },
    windows: [],
    registration: { scope, showNotification: async (title, options) => { shown.push({ title, options }); } },
  };
  // Keep the worker's 10-second iOS recovery window short in this deterministic fixture.
  new Function('self', 'setTimeout', 'clearTimeout', source)(self, (callback, delay) => setTimeout(callback, Math.min(delay, 5)), clearTimeout);
  const run = (type, event) => { let pending; listeners[type]({ ...event, waitUntil: p => { pending = p; } }); return pending; };
  await run('push', { data: { json: () => ({ v: 1, kind: 'lottery_soon', title: '抽選即將截止', body: 'b', tab: 'lottery', eventKey: 'lottery_soon:r1' }) } });
  assert.equal(shown[0].title, '抽選即將截止');
  assert.equal(shown[0].options.tag, 'lottery_soon:r1');
  assert.equal(shown[0].options.data.kind, 'lottery_soon');
  assert.equal('tab' in shown[0].options.data, false, 'the destination is fixed, not data-driven');
  await run('push', { data: { json: () => { throw new Error('garbage'); } } });
  await run('push', { data: null });
  await run('push', { data: { json: () => ({ v: 1, title: 'x', tab: 'https://evil.example' }) } });
  assert.equal(shown.length, 4, 'every push produces a visible notification');
  assert.match(shown[1].title, /星願/);
  const click = (data = {}) => run('notificationclick', { notification: { close() { closed++; }, data } });
  let closed = 0;
  // app closed -> cold start straight on the home page, whatever the notification was about
  for (const data of [{ kind: 'lottery_start' }, { kind: 'lottery_soon' }, { kind: 'lottery_end' }, { kind: 'claim_notice' }, { kind: 'reminder' }, { kind: 'lottery_start', test: true }, { tab: 'notifications' }, {}]) await click(data);
  assert.equal(opened.length, 8);
  assert.ok(opened.every(url => /^https:\/\/preview\.test\/\?notify=/.test(url)), 'cold start carries a unique click intent: ' + opened[0]);
  assert.equal(new Set(opened.map(url => new URL(url).searchParams.get('notify'))).size, opened.length, 'each click has a distinct one-shot id');
  assert.equal(closed, 8, 'the system notification is dismissed');
  // several app windows: reuse exactly one (focused first, then visible), never open another
  const win = (name, state, url = 'https://preview.test/lottery') => ({ url, focused: state.focused, visibilityState: state.visible ? 'visible' : 'hidden', navigate: async destination => { navigated.push([name, destination]); return { url: destination }; }, focus: async () => { focusedBy.push(name); }, postMessage: (m, ports = []) => { posted.push([name, m]); ports[0]?.postMessage({ type: 'seigan48-notification-click-ack', clickId: m.clickId, routed: true }); } });
  const focusedBy = [];
  self.windows = [win('hidden', {}), win('visible', { visible: true }), win('focused', { focused: true, visible: true }), { ...win('other-origin', { focused: true }), url: 'https://evil.test/' }];
  await click({ kind: 'claim_notice', tab: 'lottery' });
  assert.deepEqual(focusedBy, ['focused']);
  assert.match(navigated.at(-1)[1], /^https:\/\/preview\.test\/\?notify=/, 'an existing background app gets the durable URL intent immediately');
  assert.equal(posted.length, 0, 'resuming an iOS standalone page does not depend on a postMessage being delivered');
  assert.equal(opened.length, 8, 'an open window is reused instead of opening another');
  self.windows = [win('hidden', {}), win('visible', { visible: true })];
  await click(); assert.deepEqual(focusedBy, ['focused', 'visible']);
  self.windows = [win('only-hidden', {})];
  await click(); assert.deepEqual(focusedBy.at(-1), 'only-hidden');
  // a window that refuses focus() still gets routed
  self.windows = [{ url: 'https://preview.test/lottery', navigate: async () => { throw new Error('no navigation'); }, focus: async () => { throw new Error('no focus'); }, postMessage: m => posted.push(['refuser', m]) }];
  await click(); assert.equal(posted.at(-1)[0], 'refuser');
  self.windows = [{ url: 'https://preview.test/?notify=home', navigate: async () => { throw new Error('must not reload home'); }, focus: async () => {}, postMessage() {} }];
  await click();
  self.windows = [{ url: 'https://preview.test/lottery', focus: async () => {}, postMessage: m => posted.push(['legacy-window', m]) }];
  await click();
  assert.equal(posted.at(-1)[0], 'legacy-window', 'message remains the fallback if a legacy client cannot navigate');
  self.windows = [{ url: 'https://preview.test/lottery', navigate: async () => null, focus: async () => {}, postMessage: m => posted.push(['null-navigation', m]) }];
  await click();
  assert.equal(posted.at(-1)[0], 'null-navigation', 'a rejected WindowClient navigation falls back to the in-document route');
  assert.equal(opened.length, 8, 'no existing-window path opens a second window');
});

test('a rotated browser subscription is re-registered once with the same preferences and the old device is retired', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser(); const requests = [];
  let nextId = 1;
  const fetchImpl = async (url, init = {}) => {
    const route = url.replace('/api/push/', ''); requests.push({ route, body: init.body ? JSON.parse(init.body) : null });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (route === 'config') return json({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) });
    if (route === 'me') return json({ allowed: true, devices: [{ id: 'dev-1', enabled: true, prefs: { lottery_start: 1, lottery_soon: 0, lottery_end: 1, claim_notice: 1 } }] });
    if (route === 'subscribe') return json({ device: { id: 'dev-' + (++nextId), prefs: {}, enabled: true } }, 201);
    return json({ ok: true });
  };
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl, win: browser.win });
  browser.storage.set('seigan48-push-device:alice', 'dev-1');
  await browser.win.navigator.serviceWorker.register('./sw.js');
  await (await browser.win.navigator.serviceWorker.getRegistration()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: new Uint8Array(65) });
  const status = await client.status();
  assert.equal(status.device.id, 'dev-2');
  assert.equal(browser.storage.get('seigan48-push-device:alice'), 'dev-2');
  const resub = requests.find(r => r.route === 'subscribe');
  assert.deepEqual(resub.body.prefs, { lottery_start: true, lottery_soon: false, lottery_end: true, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true });
  assert.deepEqual(requests.find(r => r.route === 'unsubscribe').body, { deviceId: 'dev-1' });
  await client.status();
  assert.equal(requests.filter(r => r.route === 'subscribe').length, 1, 'only once per page session');
});

test('a failed capability probe is reported with its reason and retried; only a real answer is cached', async () => {
  const { createPushClient } = await importClient();
  let mode = 'http';
  const fetchImpl = async () => {
    if (mode === 'http') return new Response('nope', { status: 404 });
    if (mode === 'down') throw new Error('offline');
    return new Response(JSON.stringify({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) }), { status: 200 });
  };
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => null, fetchImpl, win: fakeBrowser().win });
  assert.deepEqual(await client.loadConfig(), { enabled: false, reason: 'http-404' });
  mode = 'down';
  assert.deepEqual(await client.loadConfig(), { enabled: false, reason: 'unreachable' });
  mode = 'ok';
  assert.equal((await client.loadConfig()).enabled, true, 'recovers on the next attempt');
  mode = 'down';
  assert.equal((await client.loadConfig()).enabled, true, 'a real answer stays cached');
});

// ---- Cloudflare Access / failure classification -------------------------------------------------------------------------------------
function accessFetch({ cookie = true, config = { enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) } } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    // Cloudflare Access in front of the site: without the CF_Authorization cookie the request is bounced to the Access login host.
    // The browser reports a followed cross-origin bounce as a network error and a manual one as an opaque redirect.
    const sendsCookie = init.credentials === 'same-origin' || init.credentials === 'include';
    if (!(cookie && sendsCookie)) {
      if (init.redirect === 'manual') return { type: 'opaqueredirect', status: 0, ok: false, redirected: false, json: async () => { throw new Error('opaque'); } };
      throw new TypeError('Failed to fetch');
    }
    const route = url.replace('/api/push/', '');
    const body = route === 'config' ? config : route === 'me' ? { allowed: true, devices: [] } : { items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  fn.calls = calls;
  return fn;
}

test('ROOT CAUSE: with credentials "omit" an Access-protected Preview is reported unreachable; same-origin credentials fix it', async () => {
  const { createPushClient } = await importClient();
  const fetchImpl = accessFetch();
  // what the old client did: no cookie -> Access bounce -> opaque network failure
  await assert.rejects(fetchImpl('/api/push/config', { credentials: 'omit', cache: 'no-store' }), TypeError);
  // the current client
  fetchImpl.calls.length = 0;
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 'tok', fetchImpl, win: fakeBrowser().win });
  const config = await client.loadConfig();
  assert.equal(config.enabled, true);
  assert.ok(fetchImpl.calls.every(call => call.init.credentials === 'same-origin'), 'every /api/push request is same-origin with cookies');
  assert.equal((await client.status()).signedIn, true);
  assert.ok(fetchImpl.calls.filter(call => call.url.includes('/me')).every(call => call.init.headers.Authorization === 'Bearer tok'), 'the Firebase bearer token is still sent');
});

test('an expired Access session is named "access-blocked", not "unreachable", and 重新檢查 really calls the API again', async () => {
  const { createPushClient } = await importClient();
  const fetchImpl = accessFetch({ cookie: false });
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 'tok', fetchImpl, win: fakeBrowser().win });
  assert.deepEqual(await client.loadConfig(), { enabled: false, reason: 'access-blocked' });
  assert.deepEqual(await client.status(), { enabled: false, reason: 'access-blocked' });
  const before = fetchImpl.calls.length;
  await client.recheck();
  assert.equal(fetchImpl.calls.length, before + 1, 'recheck performs a new request');
});

test('failures are classified: network, HTTP status, Access page, non-JSON, disabled - and never served from a stale cache', async () => {
  const { createPushClient } = await importClient();
  const answers = [];
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push(url); const next = answers.shift(); if (next instanceof Error) throw next; return next; };
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 'tok', fetchImpl, win: fakeBrowser().win });
  const probe = async answer => { answers.push(answer); return (await client.recheck()).reason; };
  assert.equal(await probe(new TypeError('Failed to fetch')), 'unreachable');
  assert.equal(await probe(new Response('{"error":"x"}', { status: 404 })), 'http-404');
  assert.equal(await probe(new Response('{"error":"not-enabled"}', { status: 503 })), 'http-503');
  assert.equal(await probe(new Response('<html>Sign in</html>', { status: 200 })), 'bad-response');
  assert.equal(await probe(new Response('<html>Forbidden</html>', { status: 403 })), 'access-blocked');
  assert.equal(await probe(new Response('{"enabled":false}', { status: 200 })), 'disabled');
  assert.equal(await probe({ type: 'opaqueredirect', status: 0, ok: false, json: async () => { throw new Error('x'); } }), 'access-blocked');
  assert.equal(await probe(new Response(JSON.stringify({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) }), { status: 200 })), undefined, 'success has no reason');
  answers.push(new TypeError('offline'));
  assert.equal((await client.loadConfig()).enabled, true, 'a positive answer is cached...');
  assert.equal(answers.length, 1, '...without another request');
  answers.push(new TypeError('offline'));
  assert.equal((await client.recheck()).reason, 'unreachable', '...but recheck always asks again');
  assert.equal(calls.length, 9);
});

test('API errors from the app keep their code; a non-JSON answer on a push call means access-blocked / bad-response', async () => {
  const { createPushClient } = await importClient();
  const make = response => createPushClient({ getUid: () => 'alice', getToken: async () => 'tok', fetchImpl: async url => (url.endsWith('/config') ? new Response(JSON.stringify({ enabled: true, vapidPublicKey: 'B' + 'A'.repeat(86) })) : response()), win: fakeBrowser().win });
  assert.deepEqual(await make(() => new Response('{"error":"not-pro"}', { status: 403 })).status(), { enabled: true, signedIn: true, allowed: false });
  assert.deepEqual(await make(() => new Response('{"error":"unauthenticated"}', { status: 401 })).status(), { enabled: true, signedIn: false });
  assert.deepEqual(await make(() => new Response('<html>login</html>', { status: 403 })).status(), { enabled: true, signedIn: true, allowed: true, unavailable: 'access-blocked' });
  assert.deepEqual(await make(() => new Response('<html>oops</html>', { status: 200 })).status(), { enabled: true, signedIn: true, allowed: true, unavailable: 'bad-response' });
  assert.deepEqual(await make(() => new Response('{}', { status: 503 })).status(), { enabled: true, signedIn: true, allowed: true, unavailable: 'http-503' });
});

test('preferences chosen before subscribing are kept locally and sent with the subscription', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser(), server = fakeServer();
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl: server.fetchImpl, win: browser.win });
  assert.deepEqual(client.draftPrefs(), { lottery_start: true, lottery_soon: true, lottery_end: true, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true });
  client.setDraftPref('lottery_end', false);
  assert.equal(client.draftPrefs().lottery_end, false);
  await client.enable();
  assert.deepEqual(server.requests.find(request => request.url.endsWith('/subscribe')).init.body && JSON.parse(server.requests.find(request => request.url.endsWith('/subscribe')).init.body).prefs, { lottery_start: true, lottery_soon: true, lottery_end: false, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true });
});

test('legacy local preference drafts retain their four choices and default new kinds off', async () => {
  const { createPushClient } = await importClient();
  const browser = fakeBrowser();
  browser.win.localStorage.setItem('seigan48-push-prefs-draft:alice', JSON.stringify({ lottery_start: false, lottery_soon: true, lottery_end: false, claim_notice: true }));
  const client = createPushClient({ getUid: () => 'alice', getToken: async () => 't', fetchImpl: fakeServer().fetchImpl, win: browser.win });
  assert.deepEqual(client.draftPrefs(), { lottery_start: false, lottery_soon: true, lottery_end: false, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true });
});
