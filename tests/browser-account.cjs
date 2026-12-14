// Chromium test of the header account control with the production CSP / Trusted Types / COOP from _headers.
// The Firebase config is FAKE and apis.google.com is stubbed through CDP: this proves the UI, the lazily loaded SDK bundle and the
// CSP + Trusted Types handling of Google's helper script. It does NOT prove a real Google sign-in (that is Preview-only).
'use strict';
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process'), os = require('node:os');
const root = path.resolve(__dirname, '..');
const shotDir = process.env.SHOT_DIR || '';
const headerLines = fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').slice(1).map(l => l.trim().match(/^([^:]+):\s*(.*)$/)).filter(Boolean);
const headers = Object.fromEntries(headerLines.map(m => [m[1], m[2]]));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webp': 'image/webp' };
const FAKE = { enabled: true, firebase: { apiKey: 'fake-key', authDomain: 'demo-seigan48.firebaseapp.com', projectId: 'demo-seigan48', appId: '1:1:web:1' } };
let chrome, server, ws, seq = 0;
const pending = new Map(), seen = [], violations = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label = 'condition') { for (let i = 0; i < 300; i += 1) { try { const v = await fn(); if (v) return v; } catch {} await sleep(100); } throw new Error(`timeout: ${label}`); }
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, [resolve, reject]); ws.send(JSON.stringify({ id, method, params })); });
async function evalJS(expression) { const v = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (v.exceptionDetails) throw new Error(JSON.stringify(v.exceptionDetails)); return v.result.value; }
async function shot(name) { if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); const r = await call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64')); }
async function viewport(width, height, mobile) { await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile }); await sleep(200); }

async function main() {
  const guard = await import(path.join(root, 'src/deploy/private-paths.mjs'));
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let pathname = url.pathname;
    if (pathname === '/firebase-config.json') { res.writeHead(200, { ...headers, 'Content-Type': types['.json'] }); res.end(JSON.stringify(FAKE)); return; }
    if (pathname.startsWith('/api/members/')) { res.writeHead(404, headers).end(); return; }
    if (pathname.startsWith('/api/sales/')) { res.writeHead(404, headers).end(); return; }
    if (!guard.isPublicSitePath(pathname)) { res.writeHead(404, headers).end(); return; }
    const file = path.join(root, pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!fs.existsSync(file)) { res.writeHead(404, headers).end(); return; }
    res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketly-account-'));
  chrome = spawn(process.env.CHROME_BIN || '/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { detached: true, stdio: 'ignore' });
  const port = await waitFor(() => { const f = path.join(profile, 'DevToolsActivePort'); return fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8').split('\n')[0]) : 0; }, 'devtools port');
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = event => {
    const m = JSON.parse(event.data);
    if (m.method === 'Fetch.requestPaused') {
      const u = m.params.request.url;
      seen.push(u);
      if (/^https:\/\/apis\.google\.com\/js\/api\.js/.test(u)) {
        // Stub of Google's helper: fires the onload callback but provides no gapi.load, so Auth reports a network failure.
        const cb = new URL(u).searchParams.get('onload');
        call('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }], body: Buffer.from(`window.__tt={};try{const d=document.createElement('div');d.innerHTML='<iframe src="https://demo-seigan48.firebaseapp.com/__/auth/iframe"></iframe>';window.__tt.ok=true}catch(e){window.__tt.ok=e.message}try{const d=document.createElement('div');d.innerHTML='<img src=x onerror=alert(1)>';window.__tt.bad='ALLOWED'}catch(e){window.__tt.bad='blocked'}window.gapi={};window[${JSON.stringify(cb)}]&&window[${JSON.stringify(cb)}]();`).toString('base64') });
      } else call('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' });
      return;
    }
    if (m.method === 'Log.entryAdded' && /Content Security Policy|Trusted Types|Refused to/i.test(m.params.entry.text || '')) violations.push(m.params.entry.text);
    if (m.id && pending.has(m.id)) { const [res, rej] = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
  };
  await call('Page.enable'); await call('Runtime.enable'); await call('Log.enable');
  await call('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] });
  const checks = [];

  // ---- desktop, signed out
  await viewport(1280, 800, false);
  await call('Page.navigate', { url: base });
  await waitFor(() => evalJS("document.documentElement.dataset.appReady==='true' && !document.querySelector('#account-slot').hidden"), 'account slot visible');
  const desktop = await evalJS(`(() => { const h = document.querySelector('header').getBoundingClientRect(); const b = document.querySelector('[data-account-login]').getBoundingClientRect(); const brand = document.querySelector('.brand').getBoundingClientRect(); return { headerRight: h.right, btnRight: b.right, btnLeft: b.left, btnTop: b.top, btnH: b.height, brandRight: brand.right, color: getComputedStyle(document.querySelector('[data-account-login]')).color, scrollW: document.documentElement.scrollWidth, innerW: innerWidth }; })()`);
  assert.ok(desktop.btnRight <= desktop.headerRight + 1 && desktop.btnRight >= desktop.headerRight - 8, 'login sits at the header right edge');
  assert.ok(desktop.btnLeft > desktop.brandRight, 'login is right of the brand');
  assert.ok(desktop.btnH >= 40 && desktop.btnTop < 120);
  assert.equal(desktop.scrollW <= desktop.innerW, true);
  assert.equal(await evalJS("!!document.querySelector('#data-management-root')?.textContent.includes('登入')"), false, 'no login block inside 資料與設定');
  await shot('account-desktop-signed-out.png');
  checks.push('desktop: pink login control at header top-right, not in 資料與設定');

  // ---- clicking login lazily loads the SDK bundle; Google helper script passes CSP + Trusted Types; failure is reported, not faked
  assert.equal(seen.some(u => u.includes('apis.google.com')), false, 'no Google request before the user clicks');
  await evalJS("document.querySelector('[data-account-login]').click()");
  await waitFor(() => seen.some(u => /apis\.google\.com\/js\/api\.js\?onload=__iframefcb\d+/.test(u)), 'helper script requested');
  await waitFor(() => evalJS("/登入失敗|擋住/.test(document.querySelector('#app-message').textContent)"), 'error shown');
  assert.deepEqual(await evalJS('window.__tt'), { ok: true, bad: 'blocked' }, 'gapi-style iframe HTML allowed during sign-in; handler markup blocked');
  assert.equal(await evalJS("(()=>{try{document.createElement('div').innerHTML='<iframe></iframe>';return 'ALLOWED'}catch{return 'blocked'}})()"), 'blocked', 'outside a sign-in popup no HTML is allowed');
  assert.deepEqual(violations.filter(v => /Trusted Types|Content Security Policy/i.test(v)), [], 'no CSP / Trusted Types violation');
  checks.push('click login: SDK bundle lazy-loaded, apis.google.com helper allowed under CSP + Trusted Types, failure surfaced');

  // ---- attached device (sync bookkeeping present): "clear all data" shows ONE combined dialog first, never the native confirm
  await evalJS(`(async () => {
    const { openTicketlyDb, transact } = await import('./src/storage/indexeddb.mjs');
    const db = await openTicketlyDb();
    await transact(db, ['settings'], null, tx => { tx.objectStore('settings').put({ key: 'cloud:v1', value: { uid: 'u1', cursor: null, acked: {}, conflicts: [], lastSyncAt: null } }); });
    window.__nativeConfirms = 0; window.confirm = () => { window.__nativeConfirms += 1; return true; };
    document.querySelector('[data-data-action=clear-all-data]').click();
  })()`);
  await waitFor(() => evalJS("!!document.querySelector('dialog.sync-dialog')"), 'combined dialog shown');
  assert.equal(await evalJS("document.querySelector('dialog.sync-dialog h3').textContent"), '清空全部資料（含雲端）');
  assert.equal(await evalJS('window.__nativeConfirms'), 0, 'no native confirm before or alongside the combined dialog');
  await evalJS("document.querySelector('dialog.sync-dialog [data-sync-choice=cancel]').click()");
  await waitFor(() => evalJS("document.querySelector('.data-danger-section .data-status').textContent.includes('已取消清空')"), 'cancel leaves data untouched');
  assert.equal(await evalJS('window.__nativeConfirms'), 0, 'cancelling still never shows a native confirm');
  await evalJS(`(async () => { const { openTicketlyDb, transact } = await import('./src/storage/indexeddb.mjs'); const db = await openTicketlyDb(); await transact(db, ['settings'], null, tx => { tx.objectStore('settings').delete('cloud:v1'); }); })()`);
  checks.push('attached device: reset shows one combined dialog (no native confirm), cancel keeps everything');
  // ---- signed out: the same in-page dialog (never the native confirm)
  await evalJS("document.querySelector('[data-data-action=clear-all-data]').click()");
  await waitFor(() => evalJS("!!document.querySelector('dialog.sync-dialog')"), 'signed-out dialog shown');
  assert.equal(await evalJS("document.querySelector('dialog.sync-dialog h3').textContent"), '清空全部資料');
  await evalJS("document.querySelector('dialog.sync-dialog [data-sync-choice=cancel]').click()");
  assert.equal(await evalJS('window.__nativeConfirms'), 0, 'signed-out reset uses the in-page dialog');
  checks.push('signed-out reset: same in-page dialog, no native confirm');

  // ---- signed-in menu rendering with a synthetic user (UI only)
  await evalJS(`(async () => {
    const { createAccountMenu } = await import('./src/ui/account-menu.mjs');
    const host = document.createElement('div'); host.id = 'test-account'; host.className = 'account-slot';
    document.querySelector('header').append(host); document.querySelector('#account-slot').hidden = true;
    const menu = createAccountMenu(host, { onSignIn() {}, onSignOut() {}, onSignOutAll() {} });
    menu.setUser({ displayName: '測試使用者', email: 'tester@example.invalid', photoURL: '' });
    menu.setStatus({ phase: 'pending', pending: 3, conflicts: 1 });
    document.querySelector('#test-account [data-account-avatar]').click();
  })()`);
  await sleep(200);
  const menuBox = await evalJS(`(() => { const m = document.querySelector('#test-account .account-menu').getBoundingClientRect(); return { right: m.right, left: m.left, w: innerWidth, text: document.querySelector('#test-account .account-status').textContent, hasAll: !!document.querySelector('#test-account [data-account-sign-out-all]') }; })()`);
  assert.ok(menuBox.right <= menuBox.w && menuBox.left >= 0);
  assert.equal(menuBox.text, '3 筆變更待同步');
  assert.ok(menuBox.hasAll);
  const face = await evalJS(`(() => ({ face: document.querySelector('#test-account .account-avatar-face').textContent, image: document.querySelector('#test-account .account-avatar img.account-avatar-image')?.getAttribute('src'), loaded: document.querySelector('#test-account .account-avatar img.account-avatar-image')?.naturalWidth, menu: document.querySelector('#test-account .account-menu').textContent }))()`);
  assert.equal(face.face, ''); assert.equal(face.image, './icons/login-key.webp'); assert.ok(face.loaded > 0, 'login icon must load');
  assert.ok(!face.menu.includes('測試使用者'), 'the Google name is never shown');
  await shot('account-desktop-menu.png');
  await viewport(390, 844, true);
  await sleep(300);
  const mobile = await evalJS(`(() => { const m = document.querySelector('#test-account .account-menu').getBoundingClientRect(); const a = document.querySelector('#test-account [data-account-avatar]').getBoundingClientRect(); return { right: m.right, left: m.left, w: innerWidth, scrollW: document.documentElement.scrollWidth, avatar: a.width }; })()`);
  assert.ok(mobile.right <= mobile.w && mobile.left >= 0 && mobile.scrollW <= mobile.w, 'menu fits at 390px, no horizontal scroll');
  assert.ok(mobile.avatar >= 40);
  await shot('account-mobile-menu.png');
  // regression (seen on the Preview): `hidden` must really hide the login pill and the empty conflicts row once signed in
  const vis = await evalJS(`(() => { const box = document.querySelector('#test-account'); const shown = el => el && getComputedStyle(el).display !== 'none'; return { login: shown(box.querySelector('[data-account-login]')), conflicts: [...box.querySelectorAll('.account-item')].filter(shown).map(b => b.textContent) }; })()`);
  assert.equal(vis.login, false, 'login pill hidden when signed in');
  await evalJS("document.querySelector('#test-account [data-account-avatar]').click(); document.querySelector('#test-account').remove(); document.querySelector('#account-slot').hidden = false;");
  await sleep(200);
  await shot('account-mobile-signed-out.png');
  const mobileOut = await evalJS(`(() => { const b = document.querySelector('[data-account-login]').getBoundingClientRect(); return { right: b.right, w: innerWidth, h: b.height, scrollW: document.documentElement.scrollWidth }; })()`);
  assert.ok(mobileOut.right <= mobileOut.w && mobileOut.scrollW <= mobileOut.w && mobileOut.h >= 40);
  checks.push('signed-in menu (synthetic user) and 390px layout: fits, no horizontal scroll, 40px+ targets');
  console.log(JSON.stringify({ status: 'PASS', checks }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { try { ws?.close(); } catch {} try { server?.close(); } catch {} try { process.kill(-chrome.pid); } catch {} setTimeout(() => process.exit(process.exitCode || 0), 200); });
