// Chromium: Web Push calls on a site protected by Cloudflare Access (the Preview). The server below behaves like Access: an API request
// without the CF_Authorization cookie is bounced (302) to a login host on ANOTHER origin that has no CORS headers.
// This reproduces the reported "unreachable" and proves the root cause: fetch(..., { credentials: 'omit' }) never carries the cookie.
// The Access login itself and real Google sign-in are NOT exercised (no Access / Google in a sandbox).
'use strict';
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const headers = Object.fromEntries(fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').slice(1).map(l => l.trim().match(/^([^:]+):\s*(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let chrome; const servers = [];

async function startSite() {
  const guard = await import(path.join(root, 'src/deploy/private-paths.mjs'));
  const state = { sessionValid: true, configMode: 'ok', requests: [] };
  const login = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>Cloudflare Access login</html>'); });   // no CORS headers
  await new Promise(r => login.listen(0, '127.0.0.1', r));
  const loginUrl = `http://127.0.0.1:${login.address().port}/cdn-cgi/access/login`;
  const vapid = Buffer.from(crypto.getRandomValues(new Uint8Array(65))).toString('base64url');
  const site = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, body) => { res.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (url.pathname.startsWith('/api/')) {
      const hasCookie = /(?:^|;\s*)CF_Authorization=ok(?:;|$)/.test(req.headers.cookie || '');
      state.requests.push({ path: url.pathname, cookie: hasCookie, auth: !!req.headers.authorization, mode: req.headers['sec-fetch-mode'] });
      if (!hasCookie || !state.sessionValid) { res.writeHead(302, { Location: loginUrl }); return res.end(); }   // Cloudflare Access
      if (url.pathname === '/api/push/config') {
        if (state.configMode === 'html') { res.writeHead(200, { ...headers, 'Content-Type': 'text/html' }); return res.end('<html>Sign in</html>'); }
        if (state.configMode === '404') return json(404, { error: 'not-found' });
        if (state.configMode === '503') return json(503, { error: 'not-enabled' });
        if (state.configMode === 'disabled') return json(200, { enabled: false });
        return json(200, { enabled: true, vapidPublicKey: vapid });
      }
      if (url.pathname === '/api/push/me') return json(200, { allowed: true, pro: true, admin: false, uid: 'alice', devices: [] });
      if (url.pathname === '/api/push/inbox') return json(200, { items: [] });
      return json(404, {});
    }
    if (url.pathname === '/firebase-config.json') return json(200, { enabled: false });
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!guard.isPublicSitePath(url.pathname) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Set-Cookie': 'CF_Authorization=ok; Path=/; HttpOnly; SameSite=Lax' });   // the logged-in Access session
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  servers.push(site, login);
  return { state, base: `http://127.0.0.1:${site.address().port}` };
}

async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketly-access-'));
  chrome = spawn(process.env.CHROME_BIN || '/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) { try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { await sleep(100); } }
  assert.ok(port, 'Chromium did not start');
  return port;
}

async function connect(port, url) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let seq = 0; const pending = new Map(), problems = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const [res, rej] = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, [res, rej]); ws.send(JSON.stringify({ id, method, params })); });
  for (const d of ['Page', 'Runtime']) await send(d + '.enable');
  // Headless Chromium may default notifications to "denied" when it has no prompt UI.
  await send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'prompt', origin: new URL(url).origin });
  const evaluate = async expression => { const v = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (v.exceptionDetails) throw new Error(v.exceptionDetails.exception?.description || v.exceptionDetails.text); return v.result.value; };
  const waitFor = async (expression, label) => { for (let i = 0; i < 150; i++) { try { if (await evaluate(expression)) return; } catch {} await sleep(100); } throw new Error('timeout: ' + label); };
  await send('Page.navigate', { url });
  return { send, evaluate, waitFor, problems, ws };
}

async function main() {
  const port = await startChrome();
  const { state, base } = await startSite();
  const tab = await connect(port, base + '/');
  const checks = [];
  const ev = tab.evaluate;
  await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'app ready');
  const count = () => state.requests.filter(r => r.path === '/api/push/config').length;

  // ROOT CAUSE, independent of the app: the old request options against an Access-protected origin
  const omit = await ev("fetch('/api/push/config', { credentials: 'omit', cache: 'no-store' }).then(r => 'resolved:' + r.status, e => e.name + ':' + e.message)");
  assert.match(omit, /^TypeError:/, 'credentials "omit" = no Access cookie = bounce to a cross-origin login = opaque network failure: ' + omit);
  assert.equal(await ev("fetch('/api/push/config', { credentials: 'omit', redirect: 'manual' }).then(r => r.type)"), 'opaqueredirect');
  assert.equal(await ev("fetch('/api/push/config', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json()).then(j => j.enabled)"), true, 'same-origin credentials carry the cookie');
  checks.push('ROOT CAUSE reproduced: with credentials "omit" the Access bounce surfaces as a TypeError (the "unreachable" the user saw); same-origin credentials succeed');

  // the real app, signed out, behind a valid Access session: the probe passes through Access and the (Pro-only) notification UI stays hidden
  const gone = "document.querySelector('#notify-bell').hidden && document.querySelector('#notify-tab').hidden && document.querySelector('#notifications-panel').hidden";
  state.requests.length = 0;
  await ev("document.documentElement.dataset.appReady = 'false'"); await tab.send('Page.reload');
  await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'app ready (valid session)');
  await sleep(600);
  assert.ok(state.requests.filter(r => r.path.startsWith('/api/push/')).length >= 1 && state.requests.filter(r => r.path.startsWith('/api/push/')).every(r => r.cookie), 'every /api/push request carried the Access cookie');
  assert.equal(await ev(gone), true, 'signed out: nothing is shown');
  checks.push('real app behind Access: the config probe carries the Access cookie; signed-out visitors see no notification UI');

  const probe = (mode = 'ok') => ev(`(async () => {
    const { createPushClient } = await import('/src/push/client.mjs');
    const client = createPushClient({ getToken: async () => 'fake-id-token', getUid: () => 'alice' });
    const status = await client.status();
    const access = await client.entitlement();
    return JSON.stringify({ status, pro: access.pro, reason: access.reason });
  })()`).then(JSON.parse);

  // the session expires: Access bounces the request. Client names it (not "unreachable") and the UI stays hidden (fail closed).
  state.sessionValid = false;
  const before = count();
  await ev("document.documentElement.dataset.appReady = 'false'");
  await tab.send('Page.reload');
  await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'app ready again');
  await sleep(600);
  assert.ok(count() > before, 'the reopened app probed again');
  assert.equal(await ev(gone), true, 'expired Access session: no notification UI');
  assert.deepEqual((await probe()).status, { enabled: false, reason: 'access-blocked' }, 'named as an Access interception, not a network outage');
  checks.push('expired Access session: classified as access-blocked (not "unreachable"); the UI fails closed');
  const mid = count();
  state.sessionValid = true;
  assert.equal((await probe()).status.enabled, true, 'recovers as soon as the session is valid again (no stale negative answer)');
  assert.ok(count() > mid, 'every status check is a real request');
  checks.push('the next check recovers as soon as the Access session is valid again');

  // other failure shapes are told apart (client level); none of them shows anything to the user
  for (const [mode, expected] of [['html', 'bad-response'], ['404', 'http-404'], ['503', 'http-503'], ['disabled', 'disabled']]) {
    state.configMode = mode;
    assert.deepEqual((await probe()).status, { enabled: false, reason: expected }, mode);
    await ev("document.documentElement.dataset.appReady = 'false'");
    await tab.send('Page.reload');
    await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'ready ' + mode);
    await sleep(400);
    assert.equal(await ev(gone), true, mode + ': nothing shown');
  }
  state.configMode = 'ok';
  checks.push('non-JSON page, HTTP 404, HTTP 503 and "not enabled" are classified separately and never show the notification UI');

  // signed-in calls (fake token source) pass through Access with the cookie AND the bearer token
  await ev(`(async () => {
    const { createPushClient } = await import('/src/push/client.mjs');
    window.__client = createPushClient({ getToken: async () => 'fake-id-token', getUid: () => 'alice' });
    return true;
  })()`);
  state.requests.length = 0;
  assert.equal(await ev("window.__client.status().then(s => s.signedIn + ':' + s.allowed)"), 'true:true');
  assert.equal(await ev("window.__client.inbox().then(r => r.ok)"), true);
  assert.ok(state.requests.length >= 3 && state.requests.every(r => r.cookie), 'cookie on every call');
  assert.ok(state.requests.filter(r => r.path !== '/api/push/config').every(r => r.auth), 'bearer token on every authenticated call');
  state.sessionValid = false;
  assert.deepEqual(await ev("window.__client.status()"), { enabled: true, signedIn: true, allowed: true, unavailable: 'access-blocked' }, 'an authenticated call bounced by Access is named too');
  state.sessionValid = true;
  checks.push('signed-in calls carry both the Access cookie and the Firebase bearer token; a bounce on them is classified as access-blocked');

  assert.deepEqual(tab.problems, []);
  console.log(JSON.stringify({ status: 'PASS', checks }, null, 1));
}

main().then(() => { chrome?.kill('SIGKILL'); for (const s of servers) s.closeAllConnections?.(); process.exit(0); }, error => { console.error(error); chrome?.kill('SIGKILL'); process.exit(1); });
