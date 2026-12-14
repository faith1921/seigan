'use strict';
// Startup-performance harness: Chromium over CDP, production headers, synthetic data only, no external network.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const chromeBinary = process.env.CHROME_BIN || '/usr/bin/chromium';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const headers = {};
for (const line of fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').slice(1)) {
  const match = line.trim().match(/^([^:]+):\s*(.*)$/);
  if (match) headers[match[1]] = match[2];
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const rosterMembers = JSON.parse(fs.readFileSync(path.join(root, 'snapshots/member-roster.json'), 'utf8')).members;

/** Static server with the production headers. `salesDelayMs` emulates the same-origin sales API latency. */
async function startServer({ salesDelayMs = 150 } = {}) {
  const { isPublicSitePath } = await import(path.join(root, 'src/deploy/private-paths.mjs'));
  const state = { salesDelayMs, requests: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    state.requests.push(url.pathname);
    if (url.pathname === '/api/members/roster') {
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8', 'x-ticketly-fetched-at': '2026-10-14T12:00:00.000Z' });
      return res.end(JSON.stringify(rosterMembers));
    }
    if (url.pathname.startsWith('/api/sales/akb48-69th/')) {
      const resource = url.pathname.split('/').pop();
      const fixture = path.join(root, 'tests/fixtures/sales', resource + '.json');
      if (!['members', 'places', 'membersecs', 'entmasters'].includes(resource)) { res.writeHead(404, headers); return res.end(); }
      return setTimeout(() => {
        res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8', 'x-ticketly-fetched-at': '2026-10-14T12:00:00.000Z', 'cache-control': 'no-store' });
        res.end(fs.readFileSync(fixture));
      }, state.salesDelayMs);
    }
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!isPublicSitePath(url.pathname) || !file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, state, origin: 'http://127.0.0.1:' + server.address().port };
}

async function startChrome({ mobile = false } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));
  const chrome = spawn(chromeBinary, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i += 1) { try { port = Number(fs.readFileSync(profile + '/DevToolsActivePort', 'utf8').split('\n')[0]); } catch { await sleep(100); } }
  if (!port) throw new Error('Chromium did not start');
  return { port, close: () => { chrome.kill('SIGKILL'); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} } };
}

async function newTab(port) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve => { ws.onopen = resolve; });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { const p = pending.get(message.id); pending.delete(message.id); message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result); }
    else for (const listener of listeners) listener(message);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  for (const domain of ['Runtime', 'Log', 'Network', 'Page']) await send(`${domain}.enable`);
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, label, tries = 400) => { for (let i = 0; i < tries; i += 1) { if (await evaluate(expression).catch(() => false)) return; await sleep(50); } throw new Error('timeout: ' + label); };
  return { send, evaluate, waitFor, listeners, close: () => ws.close() };
}

/** Injected before any page script runs: samples what the visitor can see on every frame and records each change. */
const RECORDER = `(() => {
  const log = { t0: performance.now(), frames: [], shifts: 0, shiftCount: 0, fcp: null, errors: [] };
  window.__perf = log;
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) { if (!e.hadRecentInput) { log.shifts += e.value; log.shiftCount += 1; } } }).observe({ type: 'layout-shift', buffered: true }); } catch {}
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') log.fcp = e.startTime; }).observe({ type: 'paint', buffered: true }); } catch {}
  addEventListener('error', e => log.errors.push(String(e.message)));
  const visible = el => { if (!el) return false; const s = getComputedStyle(el); return !el.hidden && s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0; };
  let last = '';
  const sample = () => {
    const root = document.documentElement;
    const slot = document.querySelector('#account-slot');
    const shown = selector => visible(document.querySelector(selector));
    const count = (panel, selector) => (shown(panel) ? document.querySelectorAll(selector).length : -1);
    const textOf = (panel, selector) => (shown(panel) ? ((document.querySelector(selector) || {}).textContent || '').slice(0, 48) : '');
    const sig = {
      ready: root.dataset.appReady || '',
      header: shown('header') ? 1 : 0,
      headerH: Math.round(document.querySelector('header')?.getBoundingClientRect().height || 0),
      footer: shown('.footer') ? 1 : 0,
      // On mobile, the navigation drawer is off-screen and the header trigger is visible.
      nav: (shown('.app-tabs') || shown('#nav-trigger')) ? 1 : 0,
      scheduleCards: count('#schedule-panel', '#schedule-list .schedule-day'),
      scheduleSummary: shown('#schedule-panel') && !!document.querySelector('#schedule-list .page-summary'),
      slot: !slot ? 'none' : visible(slot) ? (visible(slot.querySelector('.account-login')) ? 'login' : visible(slot.querySelector('.account-avatar')) ? 'avatar' : 'blank') : (slot.hidden ? 'hidden' : 'pending'),
      statsCards: count('#statistics-panel', '#statistics-root .statistics-card, #statistics-root .statistics-rank-row'),
      salesRows: count('#sales-panel', '#sales-root .sales-date-accordion'),
      salesStatus: textOf('#sales-panel', '#sales-root .sales-status-message'),
      lotteryDays: count('#lottery-panel', '#lottery-root .lottery-day'),
      lotteryStatus: textOf('#lottery-panel', '#lottery-root .lottery-status'),
      tab: (document.querySelector('#records-app') || {}).dataset?.activeTab || '',
    };
    const text = JSON.stringify(sig);
    if (text !== last) { last = text; log.frames.push({ t: Math.round(performance.now() * 10) / 10, sig }); }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
})()`;

const SEED = size => `(async () => {
  const idb = await import('/src/storage/indexeddb.mjs');
  const tickets = await import('/src/services/tickets.mjs');
  const db = await idb.openTicketlyDb();
  const snap = await tickets.loadTicketSnapshot(db);
  const members = Array.from({ length: 48 }, (_, i) => ({ id: 'pm' + i, name: '合成成員' + String(i).padStart(2, '0'), group: 'AKB48' }));
  const dates = Array.from({ length: 160 }, (_, i) => { const d = new Date(Date.UTC(i % 2 ? 2030 : 2020, 0, 1 + Math.floor(i / 2))); return d.toISOString().slice(0, 10); });
  const events = dates.map((date, i) => ({ id: 'pe' + i, date, name: '合成活動' + i, venue: '合成會場' + (i % 6), format: i % 3 ? 'online' : 'physical', activityType: 'talk', dateConfidence: 'confirmed' }));
  await idb.transact(db, ['events', 'members', 'ticketLots'], snap.revision, tx => {
    for (const m of members) tx.objectStore('members').put(m);
    for (const e of events) tx.objectStore('events').put(e);
    const lots = tx.objectStore('ticketLots');
    for (let n = 0; n < ${size}; n += 1) {
      const e = events[n % events.length], m = members[(n * 7) % members.length], part = 1 + Math.floor(n / events.length) % 7;
      lots.put({ id: 'plot' + n, eventId: e.id, eventDate: e.date, dateConfidence: 'confirmed', memberId: m.id, memberName: m.name, part, format: e.format, activityType: 'talk',
        wonQuantity: 1 + n % 3, ownedQuantity: 1 + n % 3, attendedQuantity: e.date < '2026' ? (n % 2 ? 1 : 0) : null, remainingQuantity: null,
        participationStatus: e.date < '2026' ? (n % 2 ? 'attended' : 'unattended') : 'unknown', paymentStatus: 'unknown',
        source: { kind: 'official_shop_details', sourceRecordId: 'psrc' + n } });
    }
  });
  db.close();
  return true;
})()`;
const WIPE = `(async () => { const dbs = await indexedDB.databases(); for (const d of dbs) await new Promise(r => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; }); localStorage.clear(); return true; })()`;


module.exports = { root, sleep, startServer, startChrome, newTab, RECORDER, SEED, WIPE };
