'use strict';
// Shared Chromium harness (static server with production headers, CDP tab, IndexedDB helpers). Synthetic data only.
// Real IndexedDB + the production CSP/Trusted Types headers. Synthetic data only; no network beyond 127.0.0.1.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const chromeBinary = process.env.CHROME_BIN || '/usr/bin/chromium';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const headers = {};
for (const line of fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').slice(1)) {
  const match = line.trim().match(/^([^:]+):\s*(.*)$/);
  if (match) headers[match[1]] = match[2];
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };
const snapshotMembers = JSON.parse(fs.readFileSync(path.join(root, 'snapshots/member-roster.json'), 'utf8')).members;

// `push`: { uid, role } serves a signed-in test session (stub cloud controller + role-aware /api/push), so the Pro-only notification UI can be exercised.
async function startServer({ rosterOk = true, rosterMembers = [], push = null } = {}) {
  const pushSite = push ? require('./helpers/push-site.cjs') : null;
  const pushState = push ? { requests: [], enabled: true, devices: [], revoked: new Set(), inbox: [], vapidPublicKey: 'B' + 'A'.repeat(86) } : null;
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url.pathname);
    if (url.pathname === '/api/members/roster') {
      if (!rosterOk) { res.writeHead(503, headers); return res.end('down'); }
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8', 'x-ticketly-fetched-at': new Date().toISOString() });
      return res.end(JSON.stringify([...snapshotMembers, ...rosterMembers]));
    }
    if (pushSite && url.pathname.startsWith('/api/push/')) {
      let body = ''; req.on('data', chunk => { body += chunk; });
      req.on('end', () => pushSite.handleApi(pushState, url.pathname.slice('/api/push/'.length), req, body, (status, payload) => { res.writeHead(status, { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(payload)); }));
      return;
    }
    if (pushSite && url.pathname === '/src/cloud/controller.mjs') { res.writeHead(200, { ...headers, 'content-type': mime['.mjs'] }); return res.end(pushSite.controllerSource(push)); }
    if (url.pathname.startsWith('/api/')) { res.writeHead(503, headers); return res.end('{}'); }
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!isPublicSitePath(url.pathname) || !file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, requests, pushState, origin: 'http://127.0.0.1:' + server.address().port };
}

async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-ui-'));
  const chrome = spawn(chromeBinary, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i += 1) { try { port = Number(fs.readFileSync(profile + '/DevToolsActivePort', 'utf8').split('\n')[0]); } catch { await sleep(100); } }
  assert.ok(port, 'Chromium did not start');
  return { port, close: () => { chrome.kill('SIGKILL'); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} } };
}

async function openTab(port, url, origin) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve => { ws.onopen = resolve; });
  let id = 0;
  const pending = new Map();
  const problems = [];
  const external = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { const p = pending.get(message.id); pending.delete(message.id); message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result); }
    else if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    else if (message.method === 'Log.entryAdded' && /Content Security Policy|Trusted Types/i.test(message.params.entry.text || '')) problems.push(message.params.entry.text);
    else if (message.method === 'Network.requestWillBeSent' && /^https?:/.test(message.params.request.url) && !message.params.request.url.startsWith(origin)) external.push(message.params.request.url);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  for (const domain of ['Runtime', 'Log', 'Network', 'Page']) await send(`${domain}.enable`);
  // Chrome 151 can return a blank target for /json/new?url; navigate explicitly across builds.
  const navigation = await send('Page.navigate', { url });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  // During navigation Chromium briefly has no document or default execution context.
  // Only those transient CDP errors may be retried; real application exceptions still fail the test.
  const waitFor = async (expression, label, tries = 200) => {
    for (let i = 0; i < tries; i += 1) {
      try { if (await evaluate(expression)) return; }
      catch (error) {
        if (!/Cannot find default execution context|Cannot find context with specified id|Execution context was destroyed/.test(error.message)) throw error;
      }
      await sleep(100);
    }
    throw new Error('timeout: ' + label);
  };
  await waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready', 300);
  return { send, evaluate, waitFor, problems, external, close: () => ws.close() };
}

const IMPORT_PANEL = "document.querySelector('#import-root')";
const SERVICES = `(async () => {
  const idb = await import('/src/storage/indexeddb.mjs');
  const tickets = await import('/src/services/tickets.mjs');
  const stats = await import('/src/services/statistics.mjs');
  return { db: await idb.openTicketlyDb(), tickets, stats };
})()`;
const holdings = tab => tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db); const total = s.stats.calculateStatistics(snap).summary.ownedQuantity; s.db.close(); return total; })()`);
const ledgerInfo = tab => tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db); s.db.close();
  return { snapshots: snap.withliveLedger.snapshots.length, adjustments: snap.withliveLedger.adjustments.length, transfers: snap.transfers.length, revision: snap.revision }; })()`);
const openTab_ = (tab, name) => tab.evaluate(`document.querySelector('[data-app-tab=${name}]').click(); true`);
const setPaste = (tab, text) => tab.evaluate(`(() => { const area = document.querySelector('#import-root .import-textarea'); area.value = ${JSON.stringify(text)}; return true; })()`);
const click = (tab, selector) => tab.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.click(); return true; })()`);
const text = (tab, selector) => tab.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);


const driveReconcile = async (tab, pasted, { complete = false, decide } = {}) => {
  await tab.evaluate(`(() => { const box = document.querySelector('[data-reconcile-mode]'); if (!box.checked) box.click(); document.querySelector('[data-reconcile-complete]').checked = ${complete}; return true; })()`);
  await setPaste(tab, pasted);
  await click(tab, '.import-submit');
  await tab.waitFor("document.querySelector('.reconcile-panel') && !document.querySelector('.reconcile-panel').hidden && document.querySelector('.reconcile-panel').children.length > 1", 'reconcile panel');
};
module.exports = { assert, fs, os, path, root, sleep, startServer, startChrome, openTab, SERVICES, holdings, ledgerInfo, openTab_, setPaste, click, text, driveReconcile };
