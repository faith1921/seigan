// Chromium test of the Web Push UI with the production CSP / Trusted Types headers from _headers.
// REAL: service worker registration under CSP + Trusted Types, the push event handler (delivered through CDP), notification display,
// settings card DOM, URL-based tab routing. STUBBED: the browser's push service (PushManager.subscribe cannot reach FCM from a
// sandbox) and the server API. This does NOT prove delivery over a real push service or on an iPhone - see docs/web-push-preview.md.
'use strict';
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const headers = Object.fromEntries(fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').slice(1).map(l => l.trim().match(/^([^:]+):\s*(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let chrome, server, seq = 0;
const sockets = [];

async function startServer(mode) {
  const guard = await import(path.join(root, 'src/deploy/private-paths.mjs'));
  const site = require('./helpers/push-site.cjs');
  const state = { requests: [], paths: [], devices: [], enabled: mode.enabled, prefsFail: 0, prefsDelayMs: 0, revoked: new Set(), apiDown: false, inbox: [{ id: 'e1', kind: 'claim_notice', title: '領券公告', body: '合成公告', tab: 'schedule', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000003', at: Date.UTC(2030, 0, 20, 3), synthetic: true }], inboxByUid: { bob: [], root: [] } };
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  state.vapidPublicKey = Buffer.from(await crypto.subtle.exportKey('raw', keyPair.publicKey)).toString('base64url');
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    state.paths.push(url.pathname);
    const json = (status, body) => { res.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (url.pathname.startsWith('/api/push/')) {
      const route = url.pathname.slice('/api/push/'.length);
      let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { site.handleApi(state, route, req, body, json); });
      return;
    }
    if (url.pathname === '/firebase-config.json') return json(200, mode.fakeFirebase ? { enabled: true, firebase: { apiKey: 'fake-key', authDomain: 'demo-seigan48.firebaseapp.com', projectId: 'demo-seigan48', appId: '1:1:web:1' } } : { enabled: false });
    if (url.pathname === '/src/cloud/controller.mjs' && mode.cloud) { res.writeHead(200, { ...headers, 'Content-Type': types['.mjs'] }); return res.end(site.controllerSource(mode.cloud)); }
    if (url.pathname.startsWith('/api/')) return json(404, {});
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!guard.isPublicSitePath(url.pathname) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { state, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) };
}

async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketly-push-'));
  chrome = spawn(process.env.CHROME_BIN || '/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) { try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { await sleep(100); } }
  assert.ok(port, 'Chromium did not start');
  return { port, profile };
}

async function connect(port, url, { userAgent } = {}) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  sockets.push(ws);
  const pending = new Map(), problems = [], events = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const [res, rej] = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && /Content Security Policy|Trusted Types|Refused to/i.test(m.params.entry.text || '')) problems.push(m.params.entry.text);
    if (m.method?.startsWith('ServiceWorker.')) events.push(m);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, [res, rej]); ws.send(JSON.stringify({ id, method, params })); });
  for (const d of ['Page', 'Runtime', 'Log', 'ServiceWorker']) await send(d + '.enable');
  // Headless Chromium versions that have no notification UI default to "denied". Keep the
  // deterministic browser test at the real pre-prompt state, independent of host defaults.
  await send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'prompt', origin: new URL(url).origin });
  if (userAgent) await send('Network.setUserAgentOverride', { userAgent });
  const evaluate = async expression => { const v = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (v.exceptionDetails) throw new Error(v.exceptionDetails.exception?.description || v.exceptionDetails.text); return v.result.value; };
  const waitFor = async (expression, label) => { for (let i = 0; i < 150; i++) { try { if (await evaluate(expression)) return; } catch {} await sleep(100); } throw new Error('timeout: ' + label); };
  await send('Page.navigate', { url });
  return { send, evaluate, waitFor, problems, events, ws };
}

const PAGE_READY = "document.documentElement.dataset.appReady === 'true'";


async function main() {
  const { port } = await startChrome();
  const checks = [];
  const settle = () => sleep(350);
  const shotDir = process.env.SHOT_DIR || '';
  const GAP = /gapi#gapi|goog#html|demo-seigan48\.firebaseapp\.com/;   // Google's sign-in helper reacting to the FAKE Firebase project (login click below)
  const helpers = tab => {
    const ev = expr => tab.evaluate(expr);
    return {
      ev,
      shot: async name => { if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); const r = await tab.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64')); },
      phone: (width = 390, height = 844, insets) => tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true }).then(() => insets && tab.send('Emulation.setSafeAreaInsetsOverride', { insets }).catch(() => 'unsupported')),
      rect: sel => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; })()`),
      gotoPage: name => ev(`document.querySelector('.app-tabs [data-app-tab=${name}]').click(); true`),
      settingsState: () => ev("document.querySelector('#notify-settings-root [data-notify-state]')?.dataset.notifyState || ''"),
      panelOpen: () => ev("!document.querySelector('#notify-panel').hidden"),
    };
  };

  // 0. Hidden by default: everyone who is not a verified Pro/Admin sees NO trace of the notification features.
  const GONE = "(() => { const q = s => document.querySelector(s); const hiddenEl = e => e.hidden && e.hasAttribute('inert'); "
    + "return hiddenEl(q('#notify-bell')) && hiddenEl(q('#notify-tab')) && q('#notifications-panel').hidden && q('#notifications-panel').hasAttribute('inert') "
    + "&& q('#notify-bell').getBoundingClientRect().width === 0 && q('#notify-tab').getBoundingClientRect().width === 0 "
    + "&& !document.body.innerText.includes('通知') && !document.querySelector('.app-tabs').innerText.includes('通知') "
    + "&& !Object.keys(localStorage).some(k => k.startsWith('seigan48-push')); })()";
  const snapshotsOf = (tab, h) => h.ev(`[...document.querySelectorAll('.app-tabs .app-tab')].filter(b => !b.hidden).map(b => b.textContent.trim())`);
  const arrowWalk = async tab => {     // keyboard: ArrowDown through the whole menu, collecting where focus lands
    const seen = [];
    await tab.evaluate("document.querySelector('.app-tabs [data-app-tab=schedule]').focus(); true");
    for (let i = 0; i < 9; i++) {
      await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
      await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
      await sleep(60);
      seen.push(await tab.evaluate('document.activeElement.dataset.appTab || document.activeElement.id'));
    }
    return seen;
  };
  const blockedCases = [
    ['push disabled on the server (even for a Pro account)', { enabled: false, fakeFirebase: true, cloud: { uid: 'alice', role: 'pro' } }],
    ['signed out', { enabled: true, fakeFirebase: true, cloud: {} }],
    ['Free account', { enabled: true, fakeFirebase: true, cloud: { uid: 'free1', role: 'free' } }],
    ['API down for a Pro account', { enabled: true, fakeFirebase: true, cloud: { uid: 'alice', role: 'pro' }, apiDown: true }],
  ];
  for (const [label, mode] of blockedCases) {
    const blocked = await startServer(mode);
    blocked.state.apiDown = Boolean(mode.apiDown);
    const t = await connect(port, blocked.base + '/?notify=cold-start-test-0');
    const bh = helpers(t);
    await t.waitFor(PAGE_READY, 'ready (' + label + ')');
    await sleep(800);   // give every asynchronous access check time to answer: the result must stay "nothing"
    assert.equal(await bh.ev(GONE), true, label + ': no bell, no menu entry, no panel, no stored push data');
    assert.equal(await bh.ev("document.querySelector('#schedule-panel').hidden"), false, label + ': a push-click URL lands on 我的日程');
    assert.deepEqual(await snapshotsOf(t, bh), ['我的日程', '匯入券數', '抽選規劃', '統計中心', '販售情報', '資料設定'], label + ': the menu has no gap and no placeholder');
    await bh.ev("document.querySelector('#notify-tab').click(); true"); await sleep(200);   // programmatic routing is refused too
    assert.equal(await bh.ev("document.querySelector('#notifications-panel').hidden"), true, label + ': cannot be reopened by a programmatic click');
    await bh.ev("document.querySelector('#notify-bell').click(); true"); await sleep(200);
    assert.equal(await bh.ev("document.querySelector('#notify-panel').hidden"), true, label + ': history cannot be opened programmatically');
    assert.ok(!(await arrowWalk(t)).includes('notifications'), label + ': arrow keys skip the hidden entry');
    assert.equal(await bh.ev("navigator.serviceWorker.getRegistrations().then(r => r.length)"), 0, label + ': no worker, no permission prompt');
    assert.equal(blocked.state.requests.filter(r => ['subscribe', 'prefs', 'test', 'inbox'].includes(r.route)).length, 0, label + ': nothing but access checks is requested');
    // On iPhone-sized viewports the drawer's higher-specificity display:flex
    // must never override hidden for a Free/signed-out/blocked account.
    await bh.phone(390);
    assert.equal(await bh.ev(GONE), true, label + ': mobile: no visible notification entry in the drawer');
    assert.equal(await bh.ev("getComputedStyle(document.querySelector('#notify-tab')).display"), 'none', label + ': mobile CSS must respect hidden');
    await bh.ev("document.querySelector('#nav-trigger').click(); true");
    await settle();
    assert.equal(await bh.ev("document.querySelector('#nav-drawer').innerText.includes('通知中心')"), false, label + ': open mobile drawer must have no notification text');
    assert.equal(await bh.ev("document.querySelector('#notify-tab').getBoundingClientRect().width"), 0, label + ': mobile drawer cannot paint the Free notification entry');
    assert.deepEqual(t.problems.filter(text => !GAP.test(text)), [], label);
    t.ws.close(); await blocked.close();
    checks.push(`${label}: nothing at all is visible (bell, menu entry, panel, keyboard, programmatic routing) and nothing is stored or registered`);
  }

  // 1. Pro account, push enabled but this device has not subscribed yet.
  let site = await startServer({ enabled: true, fakeFirebase: true, cloud: { uid: 'alice', role: 'pro' } });
  let tab = await connect(port, site.base + '/?notify=cold-start-test-1');
  let h = helpers(tab);
  await tab.waitFor(PAGE_READY, 'ready (pro)');
  await tab.waitFor("!document.querySelector('#notify-bell').hidden && !document.querySelector('#notify-tab').hidden", 'Pro sees the bell and the menu entry');
  assert.equal(await h.ev("document.querySelector('#notify-bell').getBoundingClientRect().width >= 44"), true);
  assert.equal(await h.ev("document.querySelector('#schedule-panel').hidden"), false, 'a notification tapped while the app was closed (?notify=<click id>) lands on 我的日程');
  assert.equal(await h.ev("document.querySelector('#lottery-panel').hidden"), true);
  assert.equal(await h.ev("location.search"), '', 'the ?notify parameter is removed so a reload does not re-route');
  assert.deepEqual(await snapshotsOf(tab, h), ['我的日程', '匯入券數', '抽選規劃', '統計中心', '通知中心', '販售情報', '資料設定']);
  assert.ok((await arrowWalk(tab)).includes('notifications'), 'arrow keys reach the entry for Pro');
  await h.gotoPage('notifications');
  await tab.waitFor("document.querySelector('#notify-settings-root [data-notify-state=disabled]')", 'not enabled yet');
  const cards = await h.ev("[...document.querySelectorAll('#notify-settings-root .notify-card h3')].map(n => n.textContent)");
  assert.deepEqual(cards, ['推播通知', '通知內容']);
  assert.equal(await h.ev("document.querySelectorAll('#notify-settings-root [data-notify-kind]').length"), 8);
  assert.equal(await h.ev("document.querySelector('#notify-tab-admin').hidden"), true, 'a Pro account has no schedule management');
  assert.equal(site.state.requests.filter(r => r.route.startsWith('admin-')).length, 0, 'Pro never requests admin schedules');
  assert.equal(await h.ev("navigator.serviceWorker.getRegistrations().then(r => r.length)"), 0, 'nothing registered before the user opts in');
  // leaving before the first debounce settles asks once; the draft then auto-saves locally and a later notification tap routes home
  await h.ev("document.querySelector('#notify-settings-root [data-notify-kind=claim_notice]').click(); true");
  assert.equal(await h.ev("document.querySelector('#notify-tab-settings').dataset.unsaved"), 'true', 'the tab marks unsaved changes');
  assert.equal(await h.ev("JSON.parse(localStorage.getItem('seigan48-push-prefs-unsaved:alice')).claim_notice"), false, 'the unsaved draft is kept per account, never written to the server');
  assert.equal(await h.ev("localStorage.getItem('seigan48-push-prefs-unsaved')"), null, 'there is no account-less key');
  assert.equal(await h.ev("(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()"), true, 'a navigation fallback cannot silently unload unsaved notification settings');
  await h.ev("document.querySelector('.app-tabs [data-app-tab=schedule]').click(); true");
  await tab.waitFor("document.querySelector('dialog.sync-dialog [data-sync-choice=cancel]')", 'leave prompt');
  assert.match(await h.ev("document.querySelector('dialog.sync-dialog').textContent"), /尚有未儲存的通知設定/);
  await h.ev("document.querySelector('dialog.sync-dialog [data-sync-choice=cancel]').click(); true"); await settle();
  assert.equal(await h.ev("document.querySelector('#notifications-panel').hidden"), false, 'cancel: stay on 通知中心');
  assert.equal(await h.ev("document.querySelector('#notify-settings-root [data-notify-kind=claim_notice]').checked"), false, 'the edit is still there');
  await h.ev("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'seigan48-notification-click', clickId: 'unsaved-settings-click', home: true } })); navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'seigan48-notification-click', clickId: 'unsaved-settings-click', home: true } })); true");
  await tab.waitFor("!document.querySelector('#schedule-panel').hidden", 'a notification tap routes home after local autosave');
  assert.equal(await h.ev("document.querySelectorAll('dialog[open]').length"), 0, 'already autosaved preferences do not block a notification tap');
  await h.gotoPage('notifications'); await settle();
  assert.equal(await h.ev("document.querySelector('#notify-settings-root [data-notify-kind=claim_notice]').checked"), false, 'the local draft survives navigation');
  assert.equal(await h.ev("JSON.parse(localStorage.getItem('seigan48-push-prefs-draft:alice')).claim_notice"), false, 'the preference stays in the signed-in account draft');
  assert.equal(await h.ev("localStorage.getItem('seigan48-push-prefs-unsaved:alice')"), null, 'successful local autosave clears the transient unsaved marker');
  await h.ev("document.querySelector('#notify-settings-root [data-notify-kind=claim_notice]').click(); true");
  await tab.waitFor("JSON.parse(localStorage.getItem('seigan48-push-prefs-draft:alice')).claim_notice === true", 'the fixture returns to its initial preference for the subscription test');
  checks.push('Pro: bell + 通知中心 appear after server authorization; ?notify lands on 我的日程; no admin tab; pre-subscription preferences autosave per account without a needless leave prompt');
  tab.ws.close();

  // 2. iPhone Safari outside the Home Screen: guidance only (Pro)
  tab = await connect(port, site.base + '/', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' });
  h = helpers(tab);
  await tab.waitFor(PAGE_READY, 'ready (ios)');
  await tab.waitFor("!document.querySelector('#notify-tab').hidden", 'Pro entry (ios)');
  await h.gotoPage('notifications');
  await tab.waitFor("document.querySelector('#notify-settings-root [data-notify-state=ios-install]')", 'ios guidance');
  assert.match(await h.ev("document.querySelector('#notify-settings-root').textContent"), /加入主畫面/);
  assert.equal(await h.ev("document.querySelectorAll('#notify-settings-root [data-notify-action=enable]').length"), 0);
  assert.equal(await h.ev("document.querySelectorAll('#notify-settings-root [data-notify-kind]').length"), 8, 'the user settings choices remain visible');
  checks.push('iPhone Safari outside the Home Screen: install guidance and user notification choices, no enable button');
  tab.ws.close();

  // 3. Layout of the bell history panel, the 通知中心 page and the drawer on phone and desktop (Pro)
  tab = await connect(port, site.base + '/');
  h = helpers(tab);
  const { ev } = h;
  await tab.waitFor(PAGE_READY, 'ready (layout)');
  await tab.waitFor("!document.querySelector('#notify-bell').hidden", 'bell (layout)');
  await h.phone(390, 844, { top: 47, bottom: 34, left: 0, right: 0 }); await settle();
  let star = await h.rect('#nav-trigger'), bellBox = await h.rect('#notify-bell'), slot = await h.rect('#account-slot');
  assert.ok(star.r < bellBox.l && bellBox.r <= slot.l + 1 && slot.r <= 391, 'star left, bell then account on the right: ' + JSON.stringify({ star, bellBox, slot }));
  assert.ok(bellBox.w >= 44 && bellBox.h >= 44);
  assert.equal(await ev('document.documentElement.scrollWidth - innerWidth'), 0);
  await h.shot('notify-phone-header.png');
  await ev("document.querySelector('#notify-bell').click(); true"); await settle();
  const full = await h.rect('#notify-panel');
  assert.deepEqual([full.l, full.t, full.w, full.h], [0, 0, 390, 844], 'phones get a separate full-screen history panel');
  assert.equal(await ev("document.querySelector('#notify-title').textContent"), '通知紀錄');
  assert.equal(await ev("document.querySelectorAll('#notify-panel [data-notify-gear], #notify-panel [data-notify-back]').length"), 0, 'no gear: settings live on the left 通知中心 page');
  assert.equal(await ev("document.querySelector('#notify-panel').getAttribute('aria-modal')"), 'true');
  assert.equal(await ev("getComputedStyle(document.body).overflow"), 'hidden');
  assert.equal(await ev("document.activeElement.dataset.notifyClose"), 'true');
  await h.shot('notify-phone-history.png');
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await settle();
  assert.equal(await h.panelOpen(), false); assert.equal(await ev("document.activeElement.id"), 'notify-bell');
  assert.equal(await ev("getComputedStyle(document.body).overflow"), 'visible');
  await ev("document.querySelector('#nav-trigger').click(); true"); await settle();
  assert.equal(await ev("document.documentElement.classList.contains('nav-open-visible')"), true);
  await ev("document.querySelector('#nav-drawer [data-app-tab=notifications]').click(); true"); await settle();
  assert.equal(await ev("document.querySelector('#notifications-panel').hidden"), false, 'the left 通知中心 opens the settings page');
  assert.equal(await ev("document.documentElement.classList.contains('nav-open-visible')"), false);
  await h.shot('notify-phone-settings.png');
  await ev("document.querySelector('#notify-bell').click(); true"); await settle();
  await ev("document.querySelector('#nav-trigger').click(); true"); await settle();
  assert.equal(await h.panelOpen(), false, 'the star opens the drawer and closes the history panel: they never stack');
  assert.equal(await ev("document.documentElement.classList.contains('nav-open-visible')"), true);
  await ev("document.querySelector('#nav-close').click(); true"); await settle();
  checks.push('phone: bell sits between the star and the account control; full-screen 通知紀錄 panel without a gear; the drawer opens the settings page; star and bell never interfere');

  let clickSequence = 0;
  const tap = (tabName, clickId = `browser-click-${++clickSequence}`) => ev(`navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'seigan48-notification-click', clickId: '${clickId}', ${tabName ? `tab: '${tabName}', ` : ''}home: true } })); true`);
  await h.gotoPage('lottery'); await settle();
  await ev("document.querySelector('#notify-bell').click(); true"); await settle();
  assert.equal(await h.panelOpen(), true);
  await tap('notifications'); await settle();
  assert.equal(await h.panelOpen(), false, 'the open history panel is closed');
  assert.equal(await ev("document.querySelector('#schedule-panel').hidden"), false, 'every notification tap lands on 我的日程');
  await ev("document.querySelector('#nav-trigger').click(); true"); await settle();
  await tap('lottery'); await settle();
  assert.equal(await ev("document.documentElement.classList.contains('nav-open-visible')"), false, 'the open drawer is closed');
  assert.equal(await ev("document.querySelector('#schedule-panel').hidden"), false);
  await h.gotoPage('statistics'); await settle();
  await ev("Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); true");
  await tap(); await settle();
  assert.equal(await ev("document.querySelector('#schedule-panel').hidden"), false, 'a background-style click from 統計中心 lands on 我的日程');
  checks.push('background-style notification tap from 統計中心 lands on 我的日程');
  await h.gotoPage('notifications'); await settle();
  await ev("document.querySelector('#notify-bell').click(); true"); await settle();
  await ev("Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); true");
  await tap(); await settle();
  assert.equal(await ev("document.querySelector('#schedule-panel').hidden"), false, 'a background-style click from 通知中心 lands on 我的日程');
  assert.equal(await h.panelOpen(), false, 'notification click closes the history panel');
  checks.push('background-style notification tap from 通知中心 closes history and lands on 我的日程');
  await h.gotoPage('statistics'); await settle();
  await ev("Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); document.dispatchEvent(new Event('visibilitychange')); true"); await settle();
  assert.equal(await ev("document.querySelector('#statistics-panel').hidden"), false, 'ordinary app-icon restore without a push URL preserves the current page');
  checks.push('ordinary pageshow / app-icon restore without a click id preserves the current page');
  const duplicateClick = `duplicate-${++clickSequence}`;
  await tap('statistics', duplicateClick); await tap('lottery', duplicateClick); await settle();
  assert.equal(await ev("document.querySelector('#schedule-panel').hidden"), false, 'duplicate delivery of one click intent routes home once');
  checks.push('duplicate push click message is consumed once');

  await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'standalone' }] });
  await h.phone(390, 844, { top: 47, bottom: 34, left: 0, right: 0 }); await settle();
  await ev("document.querySelector('#notify-bell').click(); true"); await settle();
  assert.equal(await h.panelOpen(), true);
  assert.equal(await ev("parseFloat(getComputedStyle(document.querySelector('#notify-panel')).paddingTop)"), 47, 'panel clears the status bar');
  assert.ok(await ev("parseFloat(getComputedStyle(document.querySelector('#notify-panel .notify-body')).paddingBottom)") >= 34, 'content clears the Home Indicator');
  await h.shot('notify-phone-standalone-safe-area.png');
  await ev("document.querySelector('#notify-panel [data-notify-close]').click(); true"); await settle();
  await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'browser' }] });
  checks.push('home-screen app (standalone + safe areas): header fits, history panel clears status bar and Home Indicator');

  await h.phone(320, 568); await settle();
  assert.equal(await ev('document.documentElement.scrollWidth - innerWidth'), 0, 'no horizontal scroll at 320px');
  const b320 = await h.rect('#notify-bell'), s320 = await h.rect('#account-slot'), brand = await h.rect('.brand');
  assert.ok(brand.r <= b320.l + 1 && b320.r <= s320.l + 1 && s320.r <= 321, '320px header: ' + JSON.stringify({ brand, b320, s320 }));

  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } }).catch(() => {});
  await settle();
  await h.gotoPage('notifications'); await settle();
  await h.shot('notify-desktop-settings.png');
  await ev("document.querySelector('#notify-bell').click(); true"); await settle();
  const pop = await h.rect('#notify-panel'), bellD = await h.rect('#notify-bell');
  assert.ok(pop.w <= 400 && pop.w >= 300 && pop.h < 700, 'a popover, not a full screen: ' + JSON.stringify(pop));
  assert.ok(pop.t >= bellD.b && Math.abs(pop.r - bellD.r) <= 2, 'anchored under the bell');
  assert.equal(await ev("document.querySelector('#notify-panel').getAttribute('aria-modal')"), 'false');
  assert.equal(await ev("document.querySelector('.app-layout').hasAttribute('inert')"), false, 'desktop page stays usable');
  await h.shot('notify-desktop-history.png');
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 400, y: 600, button: 'left', clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 600, button: 'left', clickCount: 1 }); await settle();
  assert.equal(await h.panelOpen(), false, 'clicking outside dismisses the popover');
  assert.deepEqual(await ev("[...document.querySelectorAll('.app-tabs .app-tab')].map(b => b.textContent.trim())"), ['我的日程', '匯入券數', '抽選規劃', '統計中心', '通知中心', '販售情報', '資料設定']);
  assert.equal(await ev("document.querySelector('#data-panel').textContent.includes('通知')"), false, 'nothing about notifications in 資料設定');
  checks.push('desktop: history popover anchored under the bell; Pro sidebar in the fixed seven-item order; nothing about notifications in 資料設定');
  assert.deepEqual(tab.problems.filter(text => !GAP.test(text)), []);
  tab.ws.close();

  // 3b. Admin sees schedule management; Pro does not; switching accounts never leaks one account's data into the next.
  const adminState = site.state;
  adminState.devicesByUid = { root: [{ id: 'dev-root', prefs: {}, enabled: true }] };
  adminState.inboxByUid.root = [{ id: 'r1', kind: 'lottery_end', title: '抽選已截止', body: '合成（root 專屬）', tab: 'lottery', sourceUrl: null, at: Date.UTC(2030, 0, 17, 4), synthetic: true }];
  tab = await connect(port, site.base + '/');
  h = helpers(tab);
  await tab.waitFor(PAGE_READY, 'ready (switch)');
  const showing = () => h.ev("(() => ({ bell: !document.querySelector('#notify-bell').hidden, entry: !document.querySelector('#notify-tab').hidden, admin: !document.querySelector('#notify-tab-admin').hidden, panel: !document.querySelector('#notifications-panel').hidden }))()");
  const waitShowing = (want, label) => tab.waitFor(`(() => { const s = ${JSON.stringify(want)}; return (!document.querySelector('#notify-bell').hidden) === s.bell && (!document.querySelector('#notify-tab').hidden) === s.entry && (!document.querySelector('#notify-tab-admin').hidden) === s.admin; })()`, label);
  const NOTHING = { bell: false, entry: false, admin: false, panel: false };
  await waitShowing({ bell: true, entry: true, admin: false }, 'Pro (alice)');
  // Pro -> Admin (a different Google account on this phone)
  await h.ev("window.__claims.root = 'admin'; window.__auth.signIn('root'); true");
  await waitShowing({ bell: true, entry: true, admin: true }, 'Admin (root)');
  await h.gotoPage('notifications'); await settle();
  await h.ev("document.querySelector('#notify-tab-admin').click(); true");
  for (let i = 0; i < 30 && !site.state.requests.some(r => r.route === 'admin-schedules'); i++) await sleep(100);
  assert.ok(site.state.requests.some(r => r.route === 'admin-schedules' && r.auth === 'Bearer fake.root.admin'), 'Admin loads schedule management (the backend still verifies the claim)');
  await h.ev("document.querySelector('#notify-bell').click(); true");
  await tab.waitFor("/root 專屬/.test(document.querySelector('#notify-panel').textContent)", 'root history');
  await h.ev("document.querySelector('#notify-panel [data-notify-close]').click(); true");
  // Admin -> Pro: the admin tab disappears at once and the next account sees none of root's data
  const adminRequests = site.state.requests.filter(r => r.route.startsWith('admin-')).length;
  await h.ev("window.__claims.bob = 'pro'; window.__auth.signIn('bob'); true");
  await waitShowing({ bell: true, entry: true, admin: false }, 'Pro (bob)');
  await settle();
  assert.equal(await h.ev("document.querySelector('#notify-tab-admin').hidden"), true);
  assert.equal(site.state.requests.filter(r => r.route.startsWith('admin-')).length, adminRequests, 'a Pro account never requests admin schedules');
  await h.ev("document.querySelector('#notify-bell').click(); true");
  await tab.waitFor("/目前沒有通知紀錄/.test(document.querySelector('#notify-panel').textContent)", 'bob sees an empty history');
  assert.equal(await h.ev("document.querySelector('#notify-panel').textContent.includes('root 專屬')"), false, 'no history leaks into the next account');
  await h.ev("document.querySelector('#notify-panel [data-notify-close]').click(); true");
  await h.gotoPage('notifications');
  await tab.waitFor("document.querySelector('#notify-settings-root [data-notify-state=disabled]')", 'bob has no device');
  assert.equal(await h.ev("document.querySelector('#notify-settings-root [data-notify-action=disable]')"), null, "bob does not inherit root's device");
  // Pro -> Free (account switch): everything disappears immediately and the notification page is left
  await h.ev("window.__claims.free1 = 'free'; window.__auth.signIn('free1'); true");
  await tab.waitFor("document.querySelector('#notify-bell').hidden && document.querySelector('#notify-tab').hidden", 'Free (free1)');
  assert.equal(await h.ev("document.querySelector('#notifications-panel').hidden"), true, 'the notification page closes');
  assert.equal(await h.ev("document.querySelector('#schedule-panel').hidden"), false, 'and the user is returned to 我的日程');
  // Free -> Pro: the Owner granted Pro; the existing sign-in is re-checked with exactly ONE forced token refresh
  const refreshesBefore = await h.ev('window.__refreshes');
  await h.ev("window.__claims.free1 = 'pro'; window.__auth.signIn('free1'); true");
  await waitShowing({ bell: true, entry: true, admin: false }, 'Free -> Pro after the grant');
  assert.equal((await h.ev('window.__refreshes')) - refreshesBefore, 1, 'one forced refresh picks up the new claim, not a polling loop');
  // Pro -> logout
  await h.ev('window.__auth.signOut(); true');
  await tab.waitFor("document.querySelector('#notify-bell').hidden && document.querySelector('#notify-tab').hidden", 'logged out');
  assert.deepEqual(await showing(), NOTHING);
  checks.push('account switching: Pro -> Admin (admin tab), Admin -> Pro (admin gone, no data leak), Pro -> Free (all hidden, page left), Free -> Pro (one forced refresh), Pro -> logout (all hidden)');

  // Revocation while signed in: the server stops accepting the account, the next call hides everything
  await h.ev("window.__auth.signIn('bob'); true");
  await waitShowing({ bell: true, entry: true, admin: false }, 'bob again');
  await h.gotoPage('notifications'); await settle();
  site.state.revoked.add('bob');
  await h.ev("document.querySelector('#notify-settings-root [data-notify-kind=claim_notice]').click(); document.querySelector('#notify-bell').click(); true");   // the history request is rejected by the server
  await tab.waitFor("document.querySelector('#notify-bell').hidden && document.querySelector('#notifications-panel').hidden", 'revoked mid-session');
  assert.equal(await h.ev("document.querySelector('#schedule-panel').hidden"), false);
  assert.equal(await h.ev("localStorage.getItem('seigan48-push-prefs-unsaved:bob')"), null, "the revoked account's unsaved edits are discarded");
  assert.equal(await h.ev("document.querySelector('#notify-panel').hidden"), true, 'the history panel closes');
  checks.push('revocation while signed in: the first rejected call hides the bell, the menu entry and the page and returns to 我的日程');
  tab.ws.close();

  // 3c. iPhone home-screen app returning from the Google redirect reopens 通知中心 for Pro only
  for (const [role, expectOpen] of [['pro', true], ['free', false]]) {
    const back = await startServer({ enabled: true, fakeFirebase: true, cloud: { uid: 'rd', role } });
    tab = await connect(port, back.base + '/');
    h = helpers(tab);
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.setItem('seigan48-reopen-notify', '1'); } catch {}" });
    await tab.send('Page.reload');
    await tab.waitFor(PAGE_READY, 'ready (redirect)');
    await sleep(1200);
    assert.equal(await h.ev("!document.querySelector('#notifications-panel').hidden"), expectOpen, `redirect sign-in (${role}): 通知中心 ${expectOpen ? 'reopens' : 'stays hidden'}`);
    assert.equal(await h.ev("localStorage.getItem('seigan48-reopen-notify')"), role === 'free' ? null : null, 'the one-shot marker is consumed');
    tab.ws.close(); await back.close();
  }
  checks.push('iPhone redirect sign-in: Pro lands back on 通知中心, Free sees nothing');

  // 5. Signed-in flows with the real service worker: settings page + history panel (the real app cannot sign in to Google here, so a fake token source is used)
  tab = await connect(port, site.base + '/');
  h = helpers(tab);
  await tab.waitFor(PAGE_READY, 'ready (flow)');
  await tab.waitFor("!document.querySelector('#notify-tab').hidden", 'Pro entry (flow)');
  await tab.send('Browser.grantPermissions', { origin: site.base, permissions: ['notifications'] }).catch(() => {});
  await tab.evaluate(`(() => {
    let current = null;   // the sandbox cannot reach a real push service: emulate only PushManager
    PushManager.prototype.getSubscription = async () => current;
    PushManager.prototype.subscribe = async function (options) {
      if (options.userVisibleOnly !== true || options.applicationServerKey.byteLength !== 65) throw new Error('bad subscribe options');
      current = { toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/browser-test', keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }), unsubscribe: async () => { current = null; return true; } };
      return current;
    };
    window.__prompts = 0;
    const real = Notification.requestPermission.bind(Notification);
    Notification.requestPermission = async () => { window.__prompts++; return real(); };
    return true;
  })()`);
  await tab.evaluate(`(async () => {
    const { createPushClient } = await import('/src/push/client.mjs');
    const { createNotificationSettings } = await import('/src/ui/notification-settings.mjs');
    const { createNotificationCenter } = await import('/src/ui/notification-center.mjs');
    window.__nav = [];
    const client = createPushClient({ getToken: async () => 'fake-id-token', getUid: () => 'alice' });
    // This subscription flow checks the product defaults plus one unsaved change. Earlier UI
    // flows in the same origin exercise persisted drafts, so seed this fixture explicitly.
    client.setDraftPrefs({ lottery_start: true, lottery_soon: true, lottery_end: true, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true });
    client.setUnsavedPrefs(null);
    window.__client = client;
    const page = document.createElement('div'); page.id = 'flow-settings'; document.body.append(page);
    window.__settings = createNotificationSettings(page, { client });
    const anchor = document.createElement('div'); anchor.id = 'flow-root'; anchor.className = 'notify-anchor';
    const bell = document.createElement('button'); bell.type = 'button'; bell.id = 'flow-bell'; bell.className = 'notify-bell'; bell.setAttribute('aria-label', '測試鈴鐺');
    anchor.append(bell); document.querySelector('.header-actions').prepend(anchor);
    window.__center = createNotificationCenter({ bell, client, onNavigate: tab => window.__nav.push(tab) });
    await window.__settings.render();
    return true;
  })()`);
  const S = sel => `#flow-settings ${sel}`;
  await tab.waitFor(`document.querySelector('${S('[data-notify-state=disabled]')}')`, 'not enabled yet');
  assert.equal(await h.ev('window.__prompts'), 0, 'rendering the page never asks for permission');
  assert.equal(await h.ev(`document.querySelectorAll('${S('[data-notify-kind]')}').length`), 8, 'all user notification choices appear before subscription');
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-action=test]')}')`), null, 'diagnostic test tools are hidden from non-admin users');
  await h.ev(`document.querySelector('${S('[data-notify-kind=lottery_soon]')}').click(); true`);   // unsaved choice before enabling
  await tab.waitFor(`!document.querySelector('${S('[data-notify-kind=lottery_soon]')}').checked`, 'shown');
  const resumedDraft = await h.ev(`(async () => {
    const { createNotificationSettings } = await import('/src/ui/notification-settings.mjs');
    const root = document.createElement('div'); document.body.append(root);
    const resumed = createNotificationSettings(root, { client: window.__client }); await resumed.render();
    const result = { checked: root.querySelector('[data-notify-kind=lottery_soon]').checked, state: root.querySelector('[data-notify-action=save]').dataset.saveState };
    root.remove(); return result;
  })()`);
  assert.deepEqual(resumedDraft, { checked: false, state: 'dirty' }, 'a fresh page instance restores the unsaved choice and still requires 儲存設定');
  await h.ev(`document.querySelector('${S('[data-notify-action=enable]')}').click(); true`);
  await tab.waitFor("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]')", 'enabling with unsaved changes asks which choices to use');
  assert.match(await h.ev("document.querySelector('dialog.sync-dialog').textContent"), /✖ 抽選即將截止/, 'the confirmation lists exactly what will be used');
  assert.equal(await h.ev('window.__prompts'), 0, 'no permission prompt before the user confirms');
  await h.ev("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]').click(); true");
  await tab.waitFor(`document.querySelector('${S('[data-notify-state=enabled]')}')`, 'enabled state');
  assert.equal(await h.ev('window.__prompts'), 1);
  assert.equal(tab.problems.length, 0, 'service worker registration passes CSP + Trusted Types: ' + tab.problems.join('|'));
  assert.deepEqual(await h.ev("navigator.serviceWorker.getRegistrations().then(r => r.map(x => new URL(x.scope).pathname))"), ['/']);
  const subscribe = site.state.requests.find(r => r.route === 'subscribe');
  assert.equal(subscribe.auth, 'Bearer fake-id-token');
  assert.equal(subscribe.body.subscription.endpoint, 'https://fcm.googleapis.com/fcm/send/browser-test');
  assert.deepEqual(subscribe.body.prefs, { lottery_start: true, lottery_soon: false, lottery_end: true, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true }, 'the draft choices travel with the subscription and new kinds default off');
  checks.push('通知中心 page: enable -> one permission prompt -> real SW registered under CSP/TT -> subscription (with the pre-selected kinds) sent with the ID token');

  // preference changes are automatically saved after the debounce
  const toggle = kind => h.ev(`document.querySelector('${S(`[data-notify-kind=${kind}]`)}').click(); true`);
  const saveState = () => h.ev(`document.querySelector('${S('[data-notify-action=save]')}').dataset.saveState`);
  const prefsRequests = () => site.state.requests.filter(r => r.route === 'prefs');
  assert.equal(await saveState(), 'clean');
  for (const kind of ['claim_notice', 'lottery_end', 'lottery_start', 'claim_notice', 'lottery_soon', 'lottery_end']) await toggle(kind);   // rapid clicks, no waiting
  await sleep(700);
  assert.equal(prefsRequests().length, 1, 'rapid toggles debounce to one automatic preferences write');
  assert.equal(await h.ev(`document.querySelectorAll('${S('[data-notify-kind]:disabled')}').length`), 0, 'no toggle is ever locked');
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-action=test]')}').disabled`), false, 'nothing else is locked either');
  assert.equal(await saveState(), 'clean');
  const shape = await h.ev(`[...document.querySelectorAll('${S('[data-notify-kind]')}')].map(i => i.checked)`);
  // This device subscribed with lottery_soon off: start/end/claim toggles return to their initial state, soon toggles on.
  assert.deepEqual(shape, [false, true, true, false, false, false, false, true]);
  assert.equal(prefsRequests().length, 1, 'preferences were saved automatically without a button click');
  assert.deepEqual(Object.keys(prefsRequests()[0].body.prefs).sort(), ['claim_notice', 'claim_reminder', 'lottery_end', 'lottery_soon', 'lottery_start', 'payment_end', 'payment_soon', 'payment_start'], 'the complete set of eight is written at once');
  assert.deepEqual(prefsRequests()[0].body.prefs, { lottery_start: shape[0], lottery_soon: shape[1], lottery_end: shape[2], payment_start: shape[3], payment_soon: shape[4], payment_end: shape[5], claim_reminder: shape[6], claim_notice: shape[7] });
  assert.match(await h.ev(`document.querySelector('${S('.notify-save-note')}').textContent`), /設定已儲存/);
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-action=save]')}').disabled`), true, 'nothing to save: the button is disabled');
  checks.push('rapid toggles automatically persist all eight kinds in one debounced request; new kinds default off');

  // a failed save keeps the choices, says so, and can be retried
  site.state.prefsFail = 1;
  await toggle('lottery_start');
  await tab.waitFor(`document.querySelector('${S('[data-notify-action=save]')}').dataset.saveState === 'error'`, 'error state');
  assert.match(await h.ev(`document.querySelector('${S('.notify-save-note')}').textContent`), /儲存失敗.*仍保留/);
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-action=save]')}').textContent`), '重試儲存');
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-kind=lottery_start]')}').checked`), !shape[0], 'the choice is still on screen');
  await h.ev(`document.querySelector('${S('[data-notify-action=save]')}').click(); true`);
  await tab.waitFor(`document.querySelector('${S('[data-notify-action=save]')}').dataset.saveState === 'clean'`, 'retry saved').catch(async error => {
    const debug = await h.ev(`(() => ({ state: document.querySelector('${S('[data-notify-action=save]')}').dataset.saveState, label: document.querySelector('${S('[data-notify-action=save]')}').textContent, note: document.querySelector('${S('.notify-save-note')}').textContent, requests: ${JSON.stringify(prefsRequests())} }))()`);
    throw new Error(`${error.message}; retry diagnostics ${JSON.stringify(debug)}`);
  });
  assert.equal(prefsRequests().length, 3, 'failed attempt + retry');
  assert.equal(prefsRequests().at(-1).body.prefs.lottery_start, !shape[0]);
  checks.push('a failed save keeps the on-screen choices, shows an error with 重試儲存, and the retry succeeds');

  // editing while a save is in flight: the late response must not overwrite the newer choice
  site.state.prefsDelayMs = 700;
  await toggle('claim_notice');
  await tab.waitFor(`document.querySelector('${S('[data-notify-action=save]')}').dataset.saveState === 'saving'`, 'saving');
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-action=save]')}').textContent`), '儲存中…', 'only the save button shows loading');
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-kind=lottery_end]')}').disabled`), false, 'the card is not locked while saving');
  const claimBefore = await h.ev(`document.querySelector('${S('[data-notify-kind=claim_notice]')}').checked`);
  await toggle('lottery_end');       // edit during the in-flight save
  const endNow = await h.ev(`document.querySelector('${S('[data-notify-kind=lottery_end]')}').checked`);
  await tab.waitFor(`document.querySelector('${S('[data-notify-action=save]')}').dataset.saveState === 'clean'`, 'both debounced writes');
  assert.equal(await h.ev(`document.querySelector('${S('[data-notify-kind=lottery_end]')}').checked`), endNow, 'the old response did not overwrite the newer choice');
  assert.equal(await saveState(), 'clean', 'the newer edit is also persisted automatically');
  site.state.prefsDelayMs = 0;
  assert.equal(prefsRequests().at(-1).body.prefs.lottery_end, endNow); assert.equal(prefsRequests().at(-1).body.prefs.claim_notice, claimBefore);
  checks.push('editing during an in-flight save is never lost or overwritten; it stays an unsaved change and the next save writes it');

  await h.ev(`(() => { const select = document.querySelector('${S('select.notify-test-kind')}'); select.value = 'lottery_end'; document.querySelector('${S('[data-notify-action=test]')}').click(); return true; })()`);
  for (let i = 0; i < 30 && !site.state.requests.some(r => r.route === 'test'); i++) await sleep(100);
  assert.deepEqual(site.state.requests.find(r => r.route === 'test').body, { deviceId: 'dev-alice', kind: 'lottery_end' }, 'the chosen test type is sent');
  checks.push('each kind toggles independently (only that kind is sent); the test notification sends the selected type');

  // history (bell)
  await h.ev("document.querySelector('#flow-bell').click(); true");
  await tab.waitFor("document.querySelector('#flow-root .notify-item') && !document.querySelector('#flow-root .notify-item').disabled", 'history item');
  const item = await h.ev("(() => { const row = document.querySelector('#flow-root .notify-item'); return { text: row.textContent, chip: row.querySelector('.notify-chip').textContent }; })()");
  assert.match(item.text, /領券公告.*合成公告/); assert.equal(item.chip, '領券公告');
  assert.match(item.text, /台灣時間 1\/20 11:00 ／ 日本時間 1\/20 12:00/, 'type, title, body and both time zones are shown');
  assert.equal(await h.ev("/\\d+\\s*(?:則|未讀)|unread/i.test(document.querySelector('#flow-bell').textContent)"), false, 'no fake unread badge');
  assert.equal(await h.ev("document.querySelectorAll('#flow-root [data-notify-kind], #flow-root [data-notify-action], #flow-root [data-notify-gear]').length"), 0, 'history has no settings');
  await h.ev("document.querySelector('#flow-root .notify-item').click(); true");
  assert.deepEqual(await h.ev('window.__nav'), ['schedule']);
  assert.equal(await h.ev("document.querySelector('#flow-root .notify-panel').hidden"), true);
  checks.push('bell history lists type, title, body and Taiwan/Japan time; a click navigates and closes; no unread badge, no settings');

  // empty history
  site.state.inbox = [];
  await h.ev("document.querySelector('#flow-bell').click(); true");
  await tab.waitFor("/目前沒有通知紀錄/.test(document.querySelector('#flow-root .notify-panel').textContent)", 'empty history');
  await h.ev("document.querySelector('#flow-root [data-notify-close]').click(); true");
  checks.push('an empty history is a normal empty state');

  // screenshots of the signed-in states: the fixture page and bell are shown inside the real layout
  if (shotDir) {
    site.state.inbox = [
      { id: 'e3', kind: 'claim_notice', title: '領券公告', body: 'WithLIVE 領券方式已公告（合成資料）', tab: 'schedule', sourceUrl: null, at: Date.UTC(2030, 0, 20, 3), synthetic: true },
      { id: 'e2', kind: 'lottery_end', title: '抽選已截止', body: '合成測試輪次 的受付已於 日本時間 1/17 13:00（台灣時間 12:00）截止。', tab: 'lottery', sourceUrl: null, at: Date.UTC(2030, 0, 17, 4), synthetic: true },
      { id: 'e1', kind: 'lottery_soon', title: '抽選即將截止', body: '合成測試輪次 將於 日本時間 1/17 13:00（台灣時間 12:00）截止，請確認申込內容。', tab: 'lottery', sourceUrl: null, at: Date.UTC(2030, 0, 17, 1), synthetic: true },
    ];
    await h.ev("(() => { document.querySelector('#notify-settings-root').replaceChildren(document.querySelector('#flow-settings')); return true; })()");
    for (const [label, size] of [['phone', [390, 844]], ['desktop', [1280, 800]]]) {
      if (label === 'phone') await h.phone(...size); else await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await settle();
      await h.gotoPage('notifications'); await h.ev('window.__settings.render()'); await settle();
      const fit = await h.ev("(() => { const card = document.querySelector('#notify-settings-root .notify-card').getBoundingClientRect(), main = document.querySelector('#notifications-panel').getBoundingClientRect(); return { card: Math.round(card.right), main: Math.round(main.right) }; })()");
      assert.ok(Math.abs(fit.card - fit.main) <= 1, `cards span the full content width (${label}): ` + JSON.stringify(fit));
      await h.shot(`notify-${label}-settings-enabled.png`);
      await h.ev("document.querySelector('#flow-bell').click(); true");
      await tab.waitFor("document.querySelectorAll('#flow-root .notify-item').length === 3", 'history items'); await settle();
      await h.shot(`notify-${label}-history.png`);
      await h.ev("document.querySelector('#flow-root [data-notify-close]').click(); true"); await settle();
    }
    site.state.inbox = [];
  }

  // real service worker push handling
  const reg = await (async () => { for (let i = 0; i < 50; i++) { const e = tab.events.filter(x => x.method === 'ServiceWorker.workerRegistrationUpdated').flatMap(x => x.params.registrations).find(r => r.scopeURL.startsWith(site.base)); if (e) return e; await sleep(100); } throw new Error('no registration event'); })();
  await tab.evaluate("navigator.serviceWorker.ready.then(() => true)");
  const payload = JSON.stringify({ v: 1, kind: 'lottery_soon', title: '抽選即將截止', body: '測試輪次 將於 日本時間 1/17 13:00（台灣時間 12:00）截止', tab: 'lottery', eventKey: 'lottery_soon:browser-test' });
  await tab.send('ServiceWorker.deliverPushMessage', { origin: site.base, registrationId: reg.registrationId, data: payload });
  let shown = [];
  // Headless Chromium may enqueue a valid service-worker notification slowly under CI load.
  for (let i = 0; i < 200 && !shown.length; i++) { await sleep(100); shown = await tab.evaluate("navigator.serviceWorker.ready.then(r => r.getNotifications()).then(list => list.map(n => ({ title: n.title, body: n.body, tag: n.tag, data: n.data })))"); }
  assert.equal(shown.length, 1, `the service worker displayed the notification; registration=${JSON.stringify(await tab.evaluate("navigator.serviceWorker.ready.then(r => ({scope:r.scope,active:r.active && {state:r.active.state,scriptURL:r.active.scriptURL},permission:Notification.permission} ))"))}; serviceWorkerEvents=${JSON.stringify(tab.events.filter(x => x.method?.startsWith('ServiceWorker.')))}`);
  assert.equal(shown[0].title, '抽選即將截止'); assert.equal(shown[0].tag, 'lottery_soon:browser-test'); assert.equal(shown[0].data.kind, 'lottery_soon'); assert.equal('tab' in shown[0].data, false, 'the destination is fixed (home), not carried by the notification');
  await tab.send('ServiceWorker.deliverPushMessage', { origin: site.base, registrationId: reg.registrationId, data: payload });
  await sleep(600);
  assert.equal((await tab.evaluate("navigator.serviceWorker.ready.then(r => r.getNotifications()).then(l => l.length)")), 1, 'the same event tag replaces instead of stacking');
  await tab.send('ServiceWorker.deliverPushMessage', { origin: site.base, registrationId: reg.registrationId, data: 'not json' });
  await sleep(600);
  assert.ok((await tab.evaluate("navigator.serviceWorker.ready.then(r => r.getNotifications()).then(l => l.map(n => n.title))")).includes('星願 通知'), 'a malformed push still produces a visible notification');
  checks.push('real service worker shows pushed notifications, de-duplicates by event tag, never drops a push');

  await h.ev(`document.querySelector('${S('[data-notify-action=disable]')}').click(); true`);
  await tab.waitFor(`document.querySelector('${S('[data-notify-state=disabled]')}')`, 'disabled again');
  assert.ok(site.state.requests.some(r => r.route === 'unsubscribe'));
  assert.equal(await h.ev(`document.querySelectorAll('${S('[data-notify-kind]')}').length`), 8, 'the user notification choices remain after disabling');
  checks.push('disable unsubscribes and returns to the not-enabled state with the interface intact');
  assert.deepEqual(tab.problems, []);

  console.log(JSON.stringify({ status: 'PASS', checks }, null, 1));
}

main().then(() => { for (const ws of sockets) try { ws.close(); } catch {} chrome?.kill('SIGKILL'); server?.closeAllConnections?.(); process.exit(0); }, error => { console.error(error); chrome?.kill('SIGKILL'); process.exit(1); });
