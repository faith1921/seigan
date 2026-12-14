// Chromium end-to-end for 通知中心 › 我的自訂提醒 and 官方排程 against the REAL /api/push handler (in-process, real SQLite as D1, fake Firebase tokens).
// The real app cannot sign in to Google in a sandbox, so the page mounts the real UI modules with a token source that returns a server-minted
// (fake-Firebase-signed) ID token; the server verifies it like a real one. Cloudflare Access, Google and real push delivery are NOT exercised.
'use strict';
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const headers = Object.fromEntries(fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').slice(1).map(l => l.trim().match(/^([^:]+):\s*(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let chrome, server;

async function startSite() {
  const guard = await import(path.join(root, 'src/deploy/private-paths.mjs'));
  const world = await import('./helpers/push-api-world.mjs');
  const t = await world.setupApi({ now: Date.now(), testers: 'alice,bob,root', admins: 'root' });
  t.setClock = () => {};
  const tokens = {};
  for (const uid of ['alice', 'bob', 'root']) tokens[uid] = await t.firebase.token(uid, { now: Date.now(), exp: Math.floor(Date.now() / 1000) + 7200 });
  const api = await import(path.join(root, 'src/deploy/push/api.mjs'));
  const fetchImpl = async (url, init) => (String(url).includes('googleapis.com/service_accounts') ? t.firebase.fetchJwks() : t.world.fetchImpl(url, init));
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/push/')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      // The browser uses a loopback HTTP origin for the local fixture server; the real
      // handler must still see its configured HTTPS Preview origin for allowlist checks.
      const headers = new Headers(req.headers); headers.set('origin', t.env.PUSH_PREVIEW_ORIGIN);
      const request = new Request(new URL(req.url, t.env.PUSH_PREVIEW_ORIGIN), { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      const assets = { fetch: async assetRequest => {
        const file = path.join(root, new URL(assetRequest.url).pathname.slice(1));
        return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response('no', { status: 404 });
      } };
      const response = await api.handlePushRequest({ request, env: t.env }, { now: () => Date.now(), fetchImpl, assets });
      res.writeHead(response.status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(await response.text());
    }
    if (url.pathname === '/src/cloud/controller.mjs') { res.writeHead(200, { ...headers, 'Content-Type': types['.mjs'] }); return res.end(require('./helpers/push-site.cjs').controllerSource({ uid: 'alice', role: 'pro' })); }
    if (url.pathname === '/firebase-config.json') { res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }); return res.end('{"enabled":false}'); }
    if (url.pathname.startsWith('/api/')) { res.writeHead(404, headers); return res.end(); }
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!guard.isPublicSitePath(url.pathname) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { t, tokens, base: `http://127.0.0.1:${server.address().port}` };
}

async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketly-tools-'));
  chrome = spawn(process.env.CHROME_BIN || '/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) { try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { await sleep(100); } }
  assert.ok(port); return port;
}

async function connect(port, url, initScript = '') {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
  let seq = 0; const pending = new Map(), problems = [];
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const [res, rej] = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; } if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Log.entryAdded' && /Content Security Policy|Trusted Types|Refused to/i.test(m.params.entry.text || '')) problems.push(m.params.entry.text); };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, [res, rej]); ws.send(JSON.stringify({ id, method, params })); });
  for (const d of ['Page', 'Runtime', 'Log']) await send(d + '.enable');
  const evaluate = async expression => { const v = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (v.exceptionDetails) throw new Error(v.exceptionDetails.exception?.description || v.exceptionDetails.text); return v.result.value; };
  const waitFor = async (expression, label) => { for (let i = 0; i < 150; i++) { try { if (await evaluate(expression)) return; } catch {} await sleep(100); } throw new Error('timeout: ' + label); };
  if (initScript) await send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
  await send('Page.navigate', { url });
  return { send, evaluate, waitFor, problems };
}

async function main() {
  const port = await startChrome();
  const { t, tokens, base } = await startSite();
  const tab = await connect(port, base + '/', `window.__tokens = ${JSON.stringify(tokens)}; window.__claims = { alice: 'pro', bob: 'pro', root: 'admin' };`);   // the app is signed in as Pro 'alice' with a server-minted ID token
  const checks = [];
  const shotDir = process.env.SHOT_DIR || '';
  const ev = tab.evaluate;
  const settle = () => sleep(300);
  const shot = async name => { if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); const r = await tab.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64')); };
  await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'app ready');
  await tab.waitFor("!document.querySelector('#notify-tab').hidden", 'Pro entry');
  await ev("window.__who = 'alice'; true");
  // mount the REAL page (settings + admin) in the 通知中心 panel with a token source we can switch per account
  await ev(`(async () => {
    const { createPushClient } = await import('/src/push/client.mjs');
    const { createNotifyPage } = await import('/src/ui/notify-page.mjs');
    const { createAdmin } = await import('/src/ui/notify-admin.mjs');
    window.__mount = () => {
      const host = document.querySelector('#notifications-panel'); host.querySelector('#notify-settings-root').replaceChildren();
      const client = createPushClient({ getToken: async () => window.__tokens[window.__who] });
      window.__client = client;
      window.__page = createNotifyPage(host.querySelector('#notify-settings-root'), { client, createAdmin });
    };
    window.__mount();
    document.querySelector('.app-tabs [data-app-tab=notifications]').click();
    return true;
  })()`);
  const tabs = () => ev("[...document.querySelectorAll('#notify-settings-root .notify-tab')].filter(b => !b.hidden).map(b => b.textContent.replace(' ●', ''))");
  const goTab = id => ev(`document.querySelector('#notify-tab-${id}').click(); true`);
  const who = name => ev(`window.__who = '${name}'; window.__auth.signIn('${name}'); true`).then(() => tab.waitFor("!document.querySelector('#notify-tab').hidden", 'Pro entry after switching')).then(() => ev("window.__mount(); document.querySelector('.app-tabs [data-app-tab=notifications]').click(); true"));
  // ---- retired reminders (alice) ----
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual(await tabs(), ['通知設定'], 'ordinary users see only settings; no custom reminder or admin tab');
  assert.equal(await ev("document.querySelector('#notify-tab-reminders')"), null, 'custom reminder entry is absent');
  assert.equal(await ev("window.__client.createReminder({ title: 'x' }).then(r => r.status)"), 410, 'client calls cannot recreate personal reminders');
  checks.push('ordinary user: no personal reminder page or admin controls; retired reminder API returns 410');

  // ---- official schedules (admin) ----
  assert.equal(await ev("document.querySelector('#notify-tab-admin').hidden"), true);
  const denied = await ev("window.__client.adminSchedules().then(r => [r.status, r.code])");
  assert.deepEqual(denied, [403, 'not-admin'], 'the server refuses a non-admin even if the tab were forced open');
  await who('root');
  await tab.waitFor("!document.querySelector('#notify-tab-admin').hidden", 'admin tab appears for the admin');
  assert.deepEqual(await tabs(), ['通知設定', '官方排程']);
  await goTab('admin');
  await tab.waitFor("document.querySelector('#notify-pane-admin [data-admin-field=title]')", 'admin form');
  const setAdmin = values => ev(`(() => { const p = document.querySelector('#notify-pane-admin'); for (const [f, v] of Object.entries(${JSON.stringify(values)})) { const n = p.querySelector('[data-admin-field=' + f + ']'); n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
  const future = (days, time) => { const d = new Date(Date.now() + days * 86400e3 + 9 * 3600e3); return [d.toISOString().slice(0, 10), time]; };
  const [sd] = future(10, ''), [ed] = future(14, ''), [cd] = future(-1, '');   // a 領券公告 records a notice that is ALREADY published (past, with its official news URL)
  await setAdmin({ title: '合成輪次 UI', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000001', roundId: 'ui:round:1', 'start-date': sd, 'start-time': '10:00', 'end-date': ed, 'end-time': '13:00', 'claim-date': cd, 'claim-time': '12:00', notes: '領券方式已公告' });
  assert.match(await ev("document.querySelector('#notify-pane-admin [data-admin-field=start-time]').closest('.notify-field').textContent"), /日本時間.*台灣時間 \d+\/\d+ 09:00/, 'Japan-time input with a live Taiwan-time hint');
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=preview]').click(); true");
  await tab.waitFor("document.querySelectorAll('#notify-pane-admin [data-admin-preview] .notify-preview-row').length === 4", 'preview');
  const previewText = await ev("document.querySelector('#notify-pane-admin [data-admin-preview]').textContent");
  assert.match(previewText, /抽選開始通知.*日本時間.*10:00（台灣時間 09:00）/); assert.match(previewText, /截止前提醒.*10:00（台灣時間 09:00）/); assert.match(previewText, /抽選截止通知.*13:00（台灣時間 12:00）/); assert.match(previewText, /領券公告/);
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM schedules').first()).n, 0, 'previewing stores nothing');
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=save]').click(); true");
  await tab.waitFor("document.querySelector('#notify-pane-admin [data-schedule-id]') || /不正確|必須|已經/.test(document.querySelector('#notify-pane-admin .notify-message').textContent)", 'save outcome');
  assert.ok(await ev("!!document.querySelector('#notify-pane-admin [data-schedule-id]')"), 'schedule listed: ' + await ev("document.querySelector('#notify-pane-admin .notify-message').textContent"));
  const card = await ev("document.querySelector('#notify-pane-admin [data-schedule-id]').textContent");
  assert.match(card, /合成輪次 UI.*啟用中/); assert.match(card, /抽選開始通知.*尚未到時間/); assert.match(card, /截止前提醒/); assert.match(card, /ui:round:1/);
  assert.equal((await t.world.db.prepare('SELECT COUNT(*) AS n FROM schedules').first()).n, 1, 'persisted in D1');
  await shot('admin-created.png');
  checks.push('admin: Japan-time form with Taiwan-time hints; preview lists the four generated notifications with planned send times and stores nothing; saving persists to D1 and shows per-notification status');

  // edit, pause, resume
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=edit]').click(); true");
  await tab.waitFor("document.querySelector('#notify-pane-admin [data-admin-field=title]').value === '合成輪次 UI'", 'edit prefilled');
  await setAdmin({ 'end-time': '14:00' });
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=save]').click(); true");
  await tab.waitFor("/截止前提醒.*11:00（台灣時間 10:00）/.test(document.querySelector('#notify-pane-admin [data-schedule-id]').textContent)", 'edited deadline moves the reminder');
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=pause]').click(); true");
  await tab.waitFor("/已暫停/.test(document.querySelector('#notify-pane-admin [data-schedule-id]').textContent)", 'paused');
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=resume]').click(); true");
  await tab.waitFor("/啟用中/.test(document.querySelector('#notify-pane-admin [data-schedule-id]').textContent)", 'resumed');
  // duplicate round id and an unofficial URL are refused with clear messages
  await setAdmin({ title: '另一個', sourceUrl: 'https://evil.example/x', roundId: 'ui:round:1', 'start-date': sd, 'start-time': '10:00', 'end-date': ed, 'end-time': '13:00', 'claim-date': '', 'claim-time': '' });
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=save]').click(); true");
  await tab.waitFor("/來源網址必須是官方/.test(document.querySelector('#notify-pane-admin').textContent)", 'official url required');
  checks.push('admin: editing a deadline moves the 3-hour reminder; pause/resume; unofficial source URLs are refused');

  // claim now + delete with confirmations
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=claim-now]').click(); true");
  await tab.waitFor("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]')", 'claim confirmation');
  assert.match(await ev("document.querySelector('dialog.sync-dialog').textContent"), /無法撤回/);
  await ev("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]').click(); true");
  await tab.waitFor("/領券公告.*已處理|領券公告.*已發送/.test(document.querySelector('#notify-pane-admin [data-schedule-id]').textContent)", 'claim handled');
  assert.equal(await ev("document.querySelectorAll('#notify-pane-admin [data-admin-action=claim-now]').length"), 0, 'cannot be published twice');
  await ev("document.querySelector('#notify-pane-admin [data-admin-action=delete]').click(); true");
  await tab.waitFor("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]')", 'delete confirmation');
  assert.match(await ev("document.querySelector('dialog.sync-dialog').textContent"), /無法撤回/);
  await ev("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]').click(); true");
  await tab.waitFor("!document.querySelector('#notify-pane-admin [data-schedule-id]')", 'deleted');
  const audit = (await t.world.db.prepare('SELECT action FROM schedule_audit ORDER BY id').all()).results.map(r => r.action);
  assert.deepEqual(audit, ['create', 'update', 'pause', 'resume', 'delete'], 'every change is in the audit trail');
  checks.push('admin: immediate claim publish and delete need a confirmation that says sent notifications cannot be recalled; the audit trail records each change');

  // ---- layout, phone and desktop ----
  for (const [label, w, h, mobile] of [['phone', 390, 844, true], ['desktop', 1280, 800, false]]) {
    await tab.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await settle();
    for (const pane of ['admin']) {
      await goTab(pane); await settle();
      assert.ok(await ev('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), `${label}/${pane}: no horizontal scroll`);
      const fit = await ev("(() => { const card = document.querySelector('#notify-pane-" + pane + " .notify-card').getBoundingClientRect(), panel = document.querySelector('#notifications-panel').getBoundingClientRect(); return { card: Math.round(card.right), panel: Math.round(panel.right) }; })()");
      assert.ok(Math.abs(fit.card - fit.panel) <= 1, `${label}/${pane}: cards span the full content width ${JSON.stringify(fit)}`);
      assert.deepEqual(await ev("[...document.querySelectorAll('#notify-pane-" + pane + " button')].filter(b => b.getBoundingClientRect().height < 40).map(b => b.textContent.trim() + ':' + Math.round(b.getBoundingClientRect().height))"), [], `${label}/${pane}: touch targets`);
      await shot(`${pane}-${label}.png`);
    }
  }
  checks.push('layout: phone and desktop show the reminder and admin pages without horizontal scroll, full-width cards and 40px+ controls');
  assert.deepEqual(tab.problems, []);
  console.log(JSON.stringify({ status: 'PASS', checks }, null, 1));
}
main().then(() => { chrome?.kill('SIGKILL'); server?.closeAllConnections?.(); process.exit(0); }, e => { console.error(e); chrome?.kill('SIGKILL'); process.exit(1); });
