'use strict';
// Chromium acceptance for WithLIVE reconcile mode, transfers and acquisition statistics.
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
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const snapshotMembers = JSON.parse(fs.readFileSync(path.join(root, 'snapshots/member-roster.json'), 'utf8')).members;

async function startServer({ rosterOk = true } = {}) {
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url.pathname);
    if (url.pathname === '/api/members/roster') {
      if (!rosterOk) { res.writeHead(503, headers); return res.end('down'); }
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8', 'x-ticketly-fetched-at': new Date().toISOString() });
      return res.end(JSON.stringify(snapshotMembers));
    }
    if (url.pathname.startsWith('/api/')) { res.writeHead(503, headers); return res.end('{}'); }
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!isPublicSitePath(url.pathname) || !file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, requests, origin: 'http://127.0.0.1:' + server.address().port };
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
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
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
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, label, tries = 200) => {
    for (let i = 0; i < tries; i += 1) {
      try {
        if (await evaluate(expression)) return;
      } catch (error) {
        // CDP may briefly lose the execution context while Page.reload replaces the document.
        if (!/context.*destroyed|Cannot find context|navigat/i.test(error.message)) throw error;
      }
      await sleep(100);
    }
    throw new Error('timeout: ' + label);
  };
  const reloadReady = async () => {
    // appReady may still be true in the OLD document when Page.reload returns.
    // A window-scoped marker survives until that document is actually replaced.
    await evaluate("window.__reconcileReloadMarker = true; true");
    await send('Page.reload');
    await waitFor("document.documentElement?.dataset.appReady === 'true' && window.__reconcileReloadMarker !== true", 'new document ready', 300);
  };
  await waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready', 300);
  return { send, evaluate, waitFor, reloadReady, problems, external, close: () => ws.close() };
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

async function main() {
  const h = await import('./withlive-helpers.mjs');
  const chrome = await startChrome();
  const results = [];
  const rows = h.bulkRows(100, { members: 20, date: '2030-03-02' });
  const changed = rows.map(row => ({ ...row }));
  changed[0].qty += 5;
  changed[1].qty -= 3;
  const quickText = h.liveText(rows);
  const reconcileText = h.liveText(changed);

  try {
    const app = await startServer();
    const tab = await openTab(chrome.port, app.origin + '/', app.origin);
    await tab.evaluate("window.confirm = () => true; true");
    await openTab_(tab, 'import');

    // 1. Quick import is exactly as before: the new mode is off, the button says 匯入資料.
    assert.equal(await tab.evaluate("document.querySelector('[data-reconcile-mode]').checked"), false);
    assert.equal(await text(tab, '.import-submit'), '匯入資料');
    assert.equal(await tab.evaluate("document.querySelector('.reconcile-panel').hidden"), true);
    await setPaste(tab, quickText);
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.import-status').textContent.includes('已新增 100 張券')", 'quick import');
    assert.equal(await holdings(tab), 100);
    await setPaste(tab, quickText);
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.import-status').textContent.includes('已更新')", 'refresh instead of duplicate');
    assert.equal(await holdings(tab), 100);
    results.push('quick import unchanged (100 added, re-paste refreshes without adding)');

    // 2. Reconcile mode: official-shop text is refused and nothing is written.
    await tab.evaluate("document.querySelector('[data-reconcile-mode]').click(); true");
    assert.equal(await text(tab, '.import-submit'), '比對 WithLIVE 券數');
    await setPaste(tab, '商品名: テスト\n申込番号: 000');
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.reconcile-panel').textContent.includes('不接受 Official Shop')", 'shop refused');
    assert.equal((await ledgerInfo(tab)).adjustments, 0);

    // 3. Compare, show who increased / decreased, then CANCEL: no change at all.
    const before = await ledgerInfo(tab);
    await setPaste(tab, reconcileText);
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.reconcile-summary')", 'summary');
    const summary = await text(tab, '.reconcile-summary');
    assert.match(summary, /新增券\s*5 張/);
    assert.match(summary, /減少券\s*3 張/);
    assert.match(summary, /無變動\s*18 筆/);
    assert.equal(await tab.evaluate("document.querySelectorAll('.reconcile-row').length"), 2);
    const rowsText = await tab.evaluate("[...document.querySelectorAll('.reconcile-row')].map(r => r.textContent).join('|')");
    assert.match(rowsText, /增加 5 張/);
    assert.match(rowsText, /減少 3 張/);
    assert.equal(await tab.evaluate("document.querySelector('.reconcile-decrease [data-reconcile-include]').checked"), false, 'reductions are not pre-selected');
    assert.equal(await tab.evaluate("document.querySelector('.reconcile-increase [data-reconcile-include]').checked"), true);
    await click(tab, '[data-reconcile-cancel]');
    assert.equal(await holdings(tab), 100);
    assert.deepEqual(await ledgerInfo(tab), before, 'cancel leaves the database untouched');
    assert.match(await text(tab, '.import-status'), /已取消/);
    results.push('shop text refused; preview lists +5 / -3; cancel changes nothing');

    // 4. Mobile layout of the preview.
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await setPaste(tab, reconcileText);
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.reconcile-summary')", 'summary mobile');
    const mobile = await tab.evaluate(`(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth,
      applyHeight: document.querySelector('[data-reconcile-apply]').getBoundingClientRect().height,
      checkbox: document.querySelector('[data-reconcile-include]').getBoundingClientRect().width }))()`);
    assert.ok(mobile.overflow <= 1, 'no horizontal scroll on a 390px phone: ' + mobile.overflow);
    assert.ok(mobile.applyHeight >= 44, 'tap target height ' + mobile.applyHeight);
    await tab.send('Emulation.clearDeviceMetricsOverride');
    results.push('390px phone: no horizontal scroll, 44px+ tap targets');

    // 5. Confirm with reasons: 100 -> 102, then the identical paste is a no-op, ten times.
    await tab.evaluate(`(() => {
      const inc = document.querySelector('.reconcile-increase [data-reconcile-reason]'); inc.value = 'won'; inc.dispatchEvent(new Event('change', { bubbles: true }));
      const dec = document.querySelector('.reconcile-decrease'); dec.querySelector('[data-reconcile-include]').checked = true;
      const reason = dec.querySelector('[data-reconcile-reason]'); reason.value = 'transfer_out'; return true; })()`);
    await click(tab, '[data-reconcile-apply]');
    await tab.waitFor("document.querySelector('.import-status').textContent.includes('已套用')", 'applied');
    assert.equal(await holdings(tab), 102, 'not 202 and not 100');
    assert.equal((await ledgerInfo(tab)).snapshots, 1);
    for (let i = 0; i < 10; i += 1) {
      await setPaste(tab, reconcileText);
      await click(tab, '.import-submit');
      await tab.waitFor("document.querySelector('.reconcile-empty')", 'no difference ' + i);
      await click(tab, '.reconcile-panel button');
    }
    assert.equal(await holdings(tab), 102);
    assert.equal((await ledgerInfo(tab)).snapshots, 1, 'repeated identical pastes record nothing');
    results.push('ACCEPTANCE: 100 -> 102 after confirmation; 10 identical re-pastes stay 102');

    // 6. Quick-import mode still works alongside (mode off).
    await tab.evaluate("document.querySelector('[data-reconcile-mode]').click(); true");
    assert.equal(await text(tab, '.import-submit'), '匯入資料');

    // 7. Transfer from the schedule with the official roster, and the over-limit guard.
    await openTab_(tab, 'schedule');
    await tab.waitFor("document.querySelector('.ticket-transfer-button')", 'transfer button');
    await tab.evaluate("document.querySelector('.ticket-row-details>summary').click(); document.querySelector('.ticket-transfer-button').click(); true");
    await tab.waitFor("document.querySelector('dialog.transfer-dialog[open]')", 'dialog');
    await tab.waitFor("document.querySelector('.transfer-roster-note').textContent.includes('已載入官方名單')", 'official roster loaded');
    assert.match(await text(tab, '.transfer-roster-note'), /50 位/);
    const officialRows=await tab.evaluate("({size:document.querySelectorAll('.transfer-option').length, first:document.querySelector('.transfer-option')?.textContent||''})");
    assert.ok(officialRows.size>=40,'show the complete shared roster, not just the first 12 local rows');
    assert.ok(officialRows.first.length>0,'official name visible');
    assert.ok(await tab.evaluate("![...document.querySelectorAll('.transfer-option')].some(x=>x.querySelector('small'))"),'no AKB48 or local/official subtitle');
    assert.ok(await tab.evaluate("[...document.querySelectorAll('.transfer-option')].every(x=>x.textContent===x.querySelector('strong')?.textContent)"),'each option is just the official name');
    await tab.evaluate(`(() => { const s = document.querySelector('.transfer-dialog input[type=search]'); s.value = '新井彩永'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await tab.waitFor("document.querySelector('.transfer-option')", 'search result');
    assert.match(await text(tab, '.transfer-option'), /新井 彩永/);
    assert.doesNotMatch(await text(tab, '.transfer-option'), /AKB48|本機|官方名單/);
    await click(tab, '.transfer-option');
    const available = await tab.evaluate("Number(document.querySelector('[data-transfer-quantity]').max)");
    await tab.evaluate(`(() => { const q = document.querySelector('[data-transfer-quantity]'); q.value = ${available + 1}; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    assert.equal(await tab.evaluate("document.querySelector('[data-transfer-confirm]').disabled"), true);
    assert.match(await text(tab, '.transfer-error'), /最多只能轉出/);
    await tab.evaluate(`(() => { const q = document.querySelector('[data-transfer-quantity]'); q.value = 1; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    assert.match(await text(tab, '.transfer-preview'), /新井 彩永/);
    const beforeTransfer = await holdings(tab);
    await click(tab, '[data-transfer-confirm]');
    await tab.waitFor("!document.querySelector('dialog.transfer-dialog')", 'dialog closed');
    await tab.waitFor("document.querySelector('#app-message').textContent.includes('已轉出')", 'transfer message');
    assert.equal(await holdings(tab), beforeTransfer, 'a transfer moves tickets, it never creates them');
    assert.equal((await ledgerInfo(tab)).transfers, 1);
    const titles = await tab.evaluate("[...document.querySelectorAll('.ticket-card-title')].map(n => n.textContent).join(',')");
    assert.ok(titles.replace(/\s/g, '').includes('新井彩永'), titles.slice(0, 300));
    results.push('transfer dialog: official roster search, over-limit blocked, total unchanged');

    // 8. Acquisition statistics.
    await openTab_(tab, 'statistics');
    await tab.waitFor("document.querySelector('.statistics-overview-ranking')", 'unified member details');
    const stat = await text(tab, '#statistics-root');
    assert.match(stat, /成員累積券數排行/);
    assert.match(stat, /持券詳細/);
    for (const name of ['持有張數', '未抽選張數', '中選張數', '成員數']) assert.ok(await text(tab, '#statistics-root').then(t => t.includes(name)), name);
    assert.ok(!stat.includes('歷次 WithLIVE 更新紀錄') && !stat.includes('券數異動明細'), 'audit log is not shown in statistics');
    assert.ok(await tab.evaluate("document.querySelector('.statistics-summary-grid')"), 'existing statistics untouched');
    const metrics = await tab.evaluate("({members:document.querySelectorAll('.winning-detail-section .winning-line').length, removed:!!document.querySelector('[data-acquisition-section]'), undo:!!document.querySelector('[data-acquisition-undo]')})");
    assert.equal(metrics.removed, false, 'no duplicate acquisition panel');
    assert.ok(metrics.members > 0, 'member-by-member rows restored');
    assert.equal(metrics.undo, true, 'undo remains available without a history panel');
    assert.ok(await tab.evaluate("Boolean(document.querySelector('.winning-detail-section .winning-filter-bar'))"), 'filters live in the restored row-based detail section');
    assert.equal(await tab.evaluate("document.querySelectorAll('.statistics-month-card').length"),0,'redundant monthly accordion removed');
    results.push('statistics: overview + chart, then extensible member filters and undo');

    // 9. Undo the latest WithLIVE update from history.
    await click(tab, '[data-acquisition-undo]');
    await tab.waitFor("document.querySelector('#app-message').textContent.includes('已撤銷')", 'undo message');
    assert.equal(await holdings(tab), 100);
    assert.equal(await tab.evaluate("document.querySelector('[data-acquisition-undo]')"), null);
    results.push('undo restores 100');

    // 10. Suspected transfer: A -2 / B +2 is suggested, never created unless ticked; then re-paste is a no-op.
    // Take the earlier local transfer back first so this scenario starts from the original 100.
    await tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db);
      const active = snap.transfers.find(entry => !entry.reversedAt); await s.tickets.reverseTransfer(s.db, active.id, snap.revision); s.db.close(); return true; })()`);
    await tab.reloadReady();
    const moved = rows.map(row => ({ ...row }));
    moved[2].qty -= 2;
    moved[3].qty += 2;
    await openTab_(tab, 'import');
    await tab.waitFor("document.querySelector('#import-root [data-reconcile-mode]')", 'reconcile toggle after reload');
    assert.ok(await click(tab, '[data-reconcile-mode]'), 'reconcile toggle must be mounted after reload');
    await setPaste(tab, h.liveText(moved));
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.reconcile-transfers')", 'transfer suggestion');
    assert.match(await text(tab, '.reconcile-summary'), /疑似轉券\s*1 組/);
    assert.equal(await tab.evaluate("document.querySelector('[data-reconcile-transfer]').checked"), false, 'never auto-confirmed');
    const preTransfers = (await ledgerInfo(tab)).transfers;
    await tab.evaluate("document.querySelector('[data-reconcile-transfer]').click(); true");
    assert.equal(await tab.evaluate("[...document.querySelectorAll('[data-reconcile-include]')].every(b => b.checked)"), true);
    await click(tab, '[data-reconcile-apply]');
    await tab.waitFor("document.querySelector('.import-status').textContent.includes('已套用')", 'applied transfer');
    const afterLedger = await ledgerInfo(tab);
    assert.equal(afterLedger.transfers, preTransfers + 1);
    assert.equal(afterLedger.adjustments, 2, 'only the earlier (undone) adjustments remain; the pair added none');
    assert.equal(await holdings(tab), 100);
    await setPaste(tab, h.liveText(moved));
    await click(tab, '.import-submit');
    await tab.waitFor("document.querySelector('.reconcile-empty')", 'no second transfer');
    results.push('suspected transfer confirmed once through the transfer ledger; re-paste is a no-op');

    // 11. Full JSON backup keeps the ledger and restores it.
    const backup = await tab.evaluate(`(async () => {
      const s = await ${SERVICES}; const backup = await import('/src/services/backup.mjs');
      const doc = await backup.exportJsonBackup(s.db); const json = JSON.stringify(doc);
      const hasLedger = doc.data.settings.some(row => row.key === 'ticketly-withlive-v1');
      const prepared = await backup.prepareBackupImport(json);
      const snap = await s.tickets.loadTicketSnapshot(s.db);
      await backup.restoreJsonBackup(s.db, prepared, snap.revision);
      const after = await s.tickets.loadTicketSnapshot(s.db);
      const total = s.stats.calculateStatistics(after).summary.ownedQuantity; s.db.close();
      return { hasLedger, total, snapshots: after.withliveLedger.snapshots.length, transfers: after.transfers.length };
    })()`);
    assert.equal(backup.hasLedger, true);
    assert.equal(backup.total, 100);
    assert.equal(backup.snapshots, 2);
    results.push('JSON backup round-trips the ledger and holdings');

    // 12. No requests left our own origin; only the same-origin roster was read; CSP/Trusted Types clean.
    assert.deepEqual(tab.external, []);
    assert.ok(app.requests.filter(p => p.startsWith('/api/')).every(p => p === '/api/members/roster' || p === '/api/push/config'));   // push/config: the bell's one same-origin capability probe (enabled:false outside Preview)
    assert.deepEqual(tab.problems, []);
    results.push('no external requests; no CSP / Trusted Types violations');
    tab.close();
    app.server.close();

    // 13. Roster unavailable: local members still work and the dialog says so.
    const down = await startServer({ rosterOk: false });
    const tab2 = await openTab(chrome.port, down.origin + '/', down.origin);
    await tab2.evaluate("window.confirm = () => true; true");
    await openTab_(tab2, 'import');
    await setPaste(tab2, quickText);
    await click(tab2, '.import-submit');
    await tab2.waitFor("document.querySelector('.import-status').textContent.includes('已新增 100 張券')", 'import 2');
    await openTab_(tab2, 'schedule');
    await tab2.waitFor("document.querySelector('.ticket-transfer-button')", 'transfer button 2');
    await tab2.evaluate("document.querySelector('.ticket-row-details>summary').click(); document.querySelector('.ticket-transfer-button').click(); true");
    await tab2.waitFor("document.querySelector('.transfer-roster-note').textContent.includes('暫時無法取得')", 'roster fallback note');
    await tab2.evaluate(`(() => { const s = document.querySelector('.transfer-dialog input[type=search]'); s.value = 'テスト'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    assert.equal(await tab2.evaluate("document.querySelectorAll('.transfer-option').length"),0,
      'no local-only selections when official roster is unavailable');
    assert.equal(await tab2.evaluate("document.querySelector('[data-transfer-confirm]').disabled"),true,
      'cannot confirm transfer without the official roster');
    assert.match(await text(tab2,'.transfer-empty'), /官方成員名單載入失敗/);
    assert.deepEqual(tab2.problems, []);
    results.push('roster outage shows error, no local or cached selections');
    tab2.close();
    down.server.close();

    console.log(JSON.stringify({ status: 'PASS', checks: results }));
  } finally { chrome.close(); }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
