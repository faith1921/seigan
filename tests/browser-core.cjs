'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ticketly-browser-'));
const cspLine = fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n')
  .find(line => line.includes('Content-Security-Policy:'));
if (!cspLine) throw new Error('Content-Security-Policy is missing from _headers');
const csp = cspLine.trim().split('Content-Security-Policy:')[1].trim();
const files = new Map([
  ['/src/domain/holdings.mjs', 'src/domain/holdings.mjs'],
  ['/src/services/year-review/wording.mjs', 'src/services/year-review/wording.mjs'],
  ['/tests/browser-core-page.mjs', 'tests/browser-core-page.mjs'],
  ['/src/domain/model.mjs', 'src/domain/model.mjs'],
  ['/src/domain/part-identity.mjs', 'src/domain/part-identity.mjs'],
  ['/src/import/official-details.mjs', 'src/import/official-details.mjs'],
  ['/src/import/official-mail.mjs', 'src/import/official-mail.mjs'],
  ['/src/import/pipeline.mjs', 'src/import/pipeline.mjs'],
  ['/src/import/withlive.mjs', 'src/import/withlive.mjs'],
  ['/src/services/backup.mjs', 'src/services/backup.mjs'],
  ['/src/services/statistics.mjs', 'src/services/statistics.mjs'],
  ['/src/services/tickets.mjs', 'src/services/tickets.mjs'],
  ['/src/sales/adapter.mjs', 'src/sales/adapter.mjs'],
  ['/src/storage/public-cache.mjs', 'src/storage/public-cache.mjs'],
  ['/src/services/projection-cache.mjs', 'src/services/projection-cache.mjs'],
  ['/src/sales/config.mjs', 'src/sales/config.mjs'],
  ['/src/storage/indexeddb.mjs', 'src/storage/indexeddb.mjs'],
  ['/src/utils/fingerprint.mjs', 'src/utils/fingerprint.mjs'],
  ['/src/services/recycle-bin.mjs', 'src/services/recycle-bin.mjs'],
  ['/src/utils/integers.mjs', 'src/utils/integers.mjs'],
  ['/src/domain/withlive-ledger.mjs', 'src/domain/withlive-ledger.mjs'],
  ['/src/services/member-directory.mjs', 'src/services/member-directory.mjs'],
  ['/src/services/withlive-reconcile.mjs', 'src/services/withlive-reconcile.mjs'],
  ['/src/services/withlive-import-guard.mjs', 'src/services/withlive-import-guard.mjs'],
  ['/src/services/withlive-stats.mjs', 'src/services/withlive-stats.mjs'],
  ['/tests/fixtures/sales/members.json', 'tests/fixtures/sales/members.json'],
  ['/tests/fixtures/sales/places.json', 'tests/fixtures/sales/places.json'],
  ['/tests/fixtures/sales/membersecs.json', 'tests/fixtures/sales/membersecs.json'],
  ['/tests/fixtures/sales/entmasters.json', 'tests/fixtures/sales/entmasters.json'],
  ['/tests/fixtures/official-shop-application.txt', 'tests/fixtures/official-shop-application.txt'],
]);
let chrome;
let server;
let socket;
let requestId = 0;
const pending = new Map();

async function waitFor(read) {
  const started = Date.now();
  while (Date.now() - started <= 45000) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      if (Date.now() - started > 12000) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Chromium test timed out');
}

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Chromium evaluation failed');
  return result.result.value;
}

async function main() {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' });
      res.end('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>Ticketly storage test</title><script type="module" src="/tests/browser-core-page.mjs"></script><body>IndexedDB 測試</body></html>');
      return;
    }
    const file = files.get(pathname);
    if (!file) { res.writeHead(404).end(); return; }
    try {
      const body = fs.readFileSync(path.join(root, file));
      const contentType = file.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/javascript; charset=utf-8';
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => { server.listen(0, '127.0.0.1', resolve); server.on('error', reject); });
  const profile = path.join(temp, 'profile');
  fs.mkdirSync(profile);
  chrome = spawn(process.env.CHROME_BIN || '/usr/bin/google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-background-networking', '--renderer-process-limit=1', '--remote-allow-origins=*',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { detached: process.platform !== 'win32', stdio: 'ignore' });
  const port = await waitFor(() => {
    const activePort = path.join(profile, 'DevToolsActivePort');
    return fs.existsSync(activePort) ? Number(fs.readFileSync(activePort, 'utf8').split('\n')[0]) : 0;
  });
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  };
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await waitFor(async () => {
    const status = await evaluate('window.__v2StorageResult?.status');
    return status && status !== 'running' ? status : null;
  });
  const result = await evaluate('window.__v2StorageResult');
  assert.equal(result.status, 'pass', result.message || 'IndexedDB browser checks failed');
  assert.deepEqual(result.checks, [
    'all nine object stores open',
    'successful transaction increments revision',
    'stale revision rejected without changes',
    'callback failure rolls back every store and revision',
    'cancelled import leaves revision unchanged',
    'invalid import is rejected without writing',
    'confirmed import saves the normalized lot',
    'exact reimport refreshes the stored ticket and never adds a duplicate',
    'soft-delete tombstone blocks reimport',
    'application-only reimport is refreshed, not reported as newly saved',
    'ticket edit recalculates partial attendance and records user edits',
    'soft-delete tombstone blocks reimport and restores the edited ticket',
    'event date confirmation preserves unrelated ticket audit and leaves soft-deleted siblings untouched',
    'later import preserves the confirmed event date and applies it to newly imported tickets',
    'restored sibling adopts the event date previously confirmed by the user',
    'JSON backup round-trip restores edited, deleted, and source records',
    'recycle bin: colliding IDs stay separate, legacy tombstones reused, contradictory backups rejected, races serialize',
    'recycle bin repair: export refuses unrestorable state, additive explicit repair, duplicates refused',
    'backup verification failure rolls back to the prior database state',
    'failed JSON restore leaves the destination database unchanged',
    'event-date statistics preserve 2020 dates and count one attended part separately from five tickets',
    'confirmed source links combine complementary shop and WithLIVE statistics once',
    'sales adapter uses same-origin requests and maps availability without remaining counts',
    'previously confirmed source links still merge the two sources once',
  ]);
  console.log(JSON.stringify({ status: 'PASS', checks: result.checks }));
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  try { socket?.close(); } catch {}
  if (chrome && chrome.exitCode === null) {
    try { process.kill(process.platform === 'win32' ? chrome.pid : -chrome.pid, 'SIGKILL'); }
    catch { chrome.kill('SIGKILL'); }
    await new Promise(resolve => {
      if (chrome.exitCode !== null) { resolve(); return; }
      chrome.once('close', resolve);
      setTimeout(resolve, 2000);
    });
  }
  server?.close();
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }); }
  catch (error) { console.error('Browser profile cleanup:', error.message); }
});
