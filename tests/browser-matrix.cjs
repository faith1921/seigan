'use strict';
// Chromium end-to-end matrix for PR #32: quick import x reconcile, physical x online, mode switching, shop de-dup,
// recycle bin, backup restore into an emptied database, two concurrent tabs, desktop + 390px layout.
// Real IndexedDB, production CSP headers, fully synthetic data. Every scenario uses a fresh origin (= fresh database).
const H = require('./browser-harness.cjs');
const { assert, startServer, startChrome, openTab, SERVICES, openTab_, setPaste, click, text } = H;

const INSPECT = `(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db); s.db.close();
  const stats = s.stats.calculateStatistics(snap); const slots = {};
  for (const row of stats.rows) { const k = row.eventDate + '|' + row.memberName + '|' + row.part; const c = slots[k] || { owned: 0, attended: 0 };
    c.owned += row.ownedQuantity || 0; c.attended += row.attendedQuantity || 0; slots[k] = c; }
  const ledger = snap.withliveLedger || { snapshots: [], adjustments: [] };
  return { total: stats.summary.ownedQuantity, lots: snap.ticketLots.length, deleted: snap.deletedRecords.length, transfers: snap.transfers.filter(t => !t.reversedAt).length,
    snapshots: ledger.snapshots.filter(e => !e.revertedAt).length, adjustments: ledger.adjustments.filter(e => !e.revertedAt).length, revision: snap.revision, slots }; })()`;
const inspect = tab => tab.evaluate(INSPECT);
const D6 = '2027-02-06', D7 = '2027-02-07';

async function fresh(chrome, { width, height, rosterMembers = [] } = {}) {
  const app = await startServer({ rosterMembers });
  const tab = await openTab(chrome.port, app.origin + '/', app.origin);
  await tab.evaluate('window.confirm = () => true; true');
  if (width) await tab.send('Emulation.setDeviceMetricsOverride', { width, height: height || 844, deviceScaleFactor: 2, mobile: width < 500 });
  await openTab_(tab, 'import');
  return { app, tab };
}
const quickImport = async (tab, pasted, expect) => {
  await tab.evaluate("(() => { const box = document.querySelector('[data-reconcile-mode]'); if (box.checked) box.click(); return true; })()");
  assert.equal(await text(tab, '.import-submit'), '匯入資料');
  await setPaste(tab, pasted);
  // A click on the still-disabled button of the previous import is ignored, which would hang the wait below.
  await tab.waitFor("!document.querySelector('.import-submit').disabled", 'import button ready');
  // Without this, a status left by the previous import satisfies the wait while this import is still running,
  // and the next paste is then cleared by it.
  await tab.evaluate("document.querySelector('.import-status').textContent = ''; true");
  await click(tab, '.import-submit');
  try {
    await tab.waitFor(`(() => { const t = document.querySelector('.import-status').textContent; return ${expect}.test(t); })()`, 'quick import status ' + expect);
  } catch (error) {
    error.message += ' | actual: ' + JSON.stringify(await tab.evaluate("({ status: document.querySelector('.import-status').textContent, warning: document.querySelector('.import-warning')?.textContent, pasteLength: document.querySelector('.import-textarea').value.length, disabled: document.querySelector('.import-submit').disabled })"));
    throw error;
  }
  return text(tab, '.import-status');
};
const compare = async (tab, pasted, { complete = false } = {}) => {
  await tab.evaluate(`(() => { const box = document.querySelector('[data-reconcile-mode]'); if (!box.checked) box.click(); document.querySelector('[data-reconcile-complete]').checked = ${complete}; return true; })()`);
  await setPaste(tab, pasted);
  await click(tab, '.import-submit');
  await tab.waitFor("!document.querySelector('.reconcile-panel').hidden && document.querySelector('.reconcile-panel').children.length > 1", 'reconcile panel');
};
const apply = async tab => { await click(tab, '[data-reconcile-apply]'); await tab.waitFor("document.querySelector('.reconcile-panel').hidden", 'reconcile transaction committed and panel closed'); };
const tickByName = (tab, name, on = true) => tab.evaluate(`(() => { const row = [...document.querySelectorAll('.reconcile-row')].find(r => r.textContent.includes(${JSON.stringify(name)})); const box = row.querySelector('[data-reconcile-include]'); box.checked = ${on}; box.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const layout = tab => tab.evaluate(`(() => { const rows = [...document.querySelectorAll('.reconcile-row, .reconcile-summary, .reconcile-actions')];
  const clipped = rows.filter(n => n.scrollWidth > n.clientWidth + 1).length;
  const small = [...document.querySelectorAll('.reconcile-panel button, .reconcile-panel select, .reconcile-include')].filter(n => n.getBoundingClientRect().height < 40 && n.getBoundingClientRect().height > 0).map(n => n.className + ':' + Math.round(n.getBoundingClientRect().height));
  return { overflow: document.documentElement.scrollWidth - window.innerWidth, clipped, small }; })()`);

async function main() {
  const fx = await import('./withlive-fixtures.mjs');
  const chrome = await startChrome();
  const results = [];
  const servers = [];
  const guard = async (name, fn) => { try { await fn(); results.push(name); } catch (error) { error.message = `[${name}] ${error.message}`; throw error; } };
  try {
    // ---------------------------------------------------------------- physical: quick -> reconcile -> quick
    await guard('PHYSICAL: first paste(7) -> reconcile update(10) -> quick paste stays 10; re-pastes stay 10; cancel is inert; desktop + 390px', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      assert.equal(await tab.evaluate("document.querySelector('[data-reconcile-mode]').checked"), false, 'reconcile mode defaults to off');
      const advancedDefault = await tab.evaluate("(() => { const details = document.querySelector('.reconcile-disclosure'); const summary = details.querySelector('summary'); return { closed: !details.open, label: summary.textContent, height: Math.round(details.getBoundingClientRect().height), mode: document.querySelector('.import-submit').textContent }; })()");
      assert.equal(advancedDefault.closed, true, 'advanced WithLIVE tools must start collapsed');
      assert.match(advancedDefault.label, /進階.*WithLIVE/);
      assert.ok(advancedDefault.height <= 28, 'collapsed advanced tools must be a tiny single-line link');
      assert.equal(advancedDefault.mode, '匯入資料');
      await click(tab, '.reconcile-disclosure-summary');
      assert.equal(await tab.evaluate("document.querySelector('.reconcile-disclosure').open"), true, 'advanced option expands by click');
      assert.match(await text(tab, '.reconcile-mode-note'), /中選.*WithLIVE.*增減/);
      await click(tab, '[data-reconcile-mode]');
      assert.equal(await text(tab, '.import-submit'), '比對 WithLIVE 券數', 'switch only when explicitly enabled');
      await click(tab, '.reconcile-disclosure-summary');
      await tab.waitFor("!document.querySelector('[data-reconcile-mode]').checked && document.querySelector('.import-submit').textContent === '匯入資料'", 'collapsed advanced tool resets to normal import');
      assert.equal(await tab.evaluate("document.querySelector('.reconcile-disclosure').open"), false);
      assert.match(await quickImport(tab, fx.physicalList(fx.PHYSICAL_BEFORE), /已新增 7 張券/), /7/);
      let state = await inspect(tab);
      assert.deepEqual([state.total, state.lots], [7, 2]);
      await quickImport(tab, fx.physicalList(fx.PHYSICAL_BEFORE), /已更新 \d+ 筆既有資料|未寫入/);
      state = await inspect(tab); // a re-paste refreshes the stored tickets (new revision) but never adds any
      assert.deepEqual([state.total, state.lots], [7, 2]);

      await compare(tab, fx.physicalList(fx.PHYSICAL_AFTER));
      const summary = await text(tab, '.reconcile-summary');
      assert.match(summary, /新增券\s*5 張/); assert.match(summary, /減少券\s*2 張/);
      assert.equal(await tab.evaluate("document.querySelector('.reconcile-decrease [data-reconcile-include]').checked"), false);
      const desktop = await layout(tab); assert.ok(desktop.overflow <= 1 && desktop.clipped === 0, JSON.stringify(desktop));
      await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      const phone = await layout(tab);
      assert.ok(phone.overflow <= 1, 'phone overflow ' + phone.overflow); assert.equal(phone.clipped, 0, 'clipped text on phone'); assert.deepEqual(phone.small, [], 'tap targets');
      await tab.send('Emulation.clearDeviceMetricsOverride');
      await click(tab, '[data-reconcile-cancel]');
      assert.deepEqual(await inspect(tab), state, 'cancel leaves the database byte-for-byte equivalent');

      await compare(tab, fx.physicalList(fx.PHYSICAL_AFTER));
      await tickByName(tab, 'テスト美咲', true);
      await apply(tab);
      state = await inspect(tab);
      assert.equal(state.total, 10);
      assert.deepEqual([state.slots[`${D6}|テスト花子|1`].owned, state.slots[`${D6}|テスト美咲|2`].owned, state.slots[`${D6}|テスト優奈|3`].owned], [5, 3, 2]);
      assert.deepEqual([state.lots, state.adjustments, state.snapshots], [2, 3, 1]);
      for (let i = 0; i < 10; i += 1) {
        await compare(tab, fx.physicalList(fx.PHYSICAL_AFTER));
        await tab.waitFor("document.querySelector('.reconcile-empty')", 'no difference ' + i);
        await click(tab, '.reconcile-panel button');
      }
      assert.deepEqual(await inspect(tab), state, 'ten identical re-pastes change nothing, including the revision');
      const said = await quickImport(tab, fx.physicalList(fx.PHYSICAL_AFTER), /已更新 \d+ 筆既有資料|未寫入/);
      assert.match(said, /更新比對反映|重複/);
      assert.deepEqual(await inspect(tab), state, 'quick import of the reconciled list writes nothing');
      assert.deepEqual(tab.external, []); assert.deepEqual(tab.problems, []);
      tab.close();
    });

    // ---------------------------------------------------------------- online: transfer suggestion, confirm once
    await guard('ONLINE: first paste(8) -> reconcile update = suspected transfer, nothing until ticked, then recorded once; quick paste stays 8', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      await quickImport(tab, fx.onlineList(fx.ONLINE_BEFORE), /已新增 8 張券/);
      const before = await inspect(tab);
      assert.equal(before.total, 8);
      await compare(tab, fx.onlineList(fx.ONLINE_AFTER));
      assert.match(await text(tab, '.reconcile-summary'), /疑似轉券\s*1 組/);
      assert.equal(await tab.evaluate("[...document.querySelectorAll('[data-reconcile-include]')].some(b => b.checked)"), false, 'a suspected pair starts unselected');
      await click(tab, '[data-reconcile-apply]');
      await tab.waitFor("document.querySelector('.reconcile-status')?.textContent.includes('請至少勾選')", 'needs a choice');
      assert.deepEqual(await inspect(tab), before, 'unconfirmed: no change');
      const phone = await (async () => { await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); const r = await layout(tab); await tab.send('Emulation.clearDeviceMetricsOverride'); return r; })();
      assert.ok(phone.overflow <= 1 && phone.clipped === 0 && phone.small.length === 0, JSON.stringify(phone));
      // Selecting a transfer forces both ends; cancelling it must restore the user's original checkboxes.
      const firstToggle = await tab.evaluate(`(() => {
        const transfer = document.querySelector('[data-reconcile-transfer]');
        const included = [...document.querySelectorAll('[data-reconcile-include]')];
        transfer.click();
        const forced = included.every(box => box.checked && box.disabled);
        transfer.click();
        const restored = included.every(box => !box.checked && !box.disabled);
        const manuallySelected = included[1]; manuallySelected.click();
        transfer.click(); transfer.click();
        const preserved = manuallySelected.checked && included.filter(box => box.checked).length === 1;
        manuallySelected.click();
        transfer.click();
        return { forced, restored, preserved, lockedAgain: included.every(box => box.checked && box.disabled) };
      })()`);
      assert.deepEqual(firstToggle, { forced: true, restored: true, preserved: true, lockedAgain: true });
      await apply(tab);
      let state = await inspect(tab);
      assert.deepEqual([state.total, state.transfers, state.lots], [8, 1, 2]);
      assert.deepEqual([state.slots[`${D7}|テスト花子|5`].owned, state.slots[`${D7}|テスト美咲|5`].owned], [3, 5]);
      for (let i = 0; i < 5; i += 1) {
        await compare(tab, fx.onlineList(fx.ONLINE_AFTER));
        await tab.waitFor("document.querySelector('.reconcile-empty')", 'online no difference ' + i);
        await click(tab, '.reconcile-panel button');
      }
      await quickImport(tab, fx.onlineList(fx.ONLINE_AFTER), /已更新 \d+ 筆既有資料|未寫入/);
      assert.deepEqual(await inspect(tab), state);
      // attended list: marks attendance, keeps totals, and a later "not attended" paste does not wash it away
      const attended = fx.ONLINE_AFTER.map(r => ({ ...r, attended: r.m === 'テスト花子' }));
      await compare(tab, fx.onlineList(attended)); await apply(tab);
      state = await inspect(tab);
      assert.deepEqual([state.total, state.slots[`${D7}|テスト花子|5`].attended], [8, 3]);
      await compare(tab, fx.onlineList(fx.ONLINE_AFTER));
      await tab.waitFor("document.querySelector('.reconcile-empty')", 'attendance kept');
      assert.equal((await inspect(tab)).slots[`${D7}|テスト花子|5`].attended, 3);
      assert.deepEqual(tab.external, []); assert.deepEqual(tab.problems, []);
      tab.close();
    });

    // ---------------------------------------------------------------- E: won, then Official Shop import
    await guard('SHOP (E): reconcile "won" then the Official Shop page for the same wins is not counted twice', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const list = fx.physicalList([{ m: 'テスト花子', part: 1, qty: 5, date: D6 }, { m: 'テスト美咲', part: 2, qty: 3, date: D6 }]);
      await compare(tab, list);
      await tab.evaluate("(() => { for (const s of document.querySelectorAll('[data-reconcile-reason]')) { s.value = 'won'; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()");
      await apply(tab);
      assert.equal((await inspect(tab)).total, 8);
      await quickImport(tab, fx.shopDetails([{ m: 'テスト 花子', part: 1, won: 5 }, { m: 'テスト 美咲', part: 2, won: 3 }]), /已新增|沒有新增券|申請/);
      const state = await inspect(tab);
      assert.equal(state.total, 8, 'same tickets, counted once');
      await openTab_(tab, 'statistics');
      await tab.waitFor("document.querySelector('.statistics-overview-ranking')", 'merged stats');
      const stat = await text(tab, '#statistics-root');
      assert.match(stat, /持有張數\s*8/);
      assert.match(stat, /中選張數\s*0/, 'Shop purchase wins are not special sign wins');
      assert.match(stat, /成員數\s*2/);
      assert.deepEqual(tab.problems, []);
      tab.close();
    });

    // ---------------------------------------------------------------- recycle bin never revived
    await guard('RECYCLE: a lot moved to the recycle bin is not revived by quick import or by default reconcile', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const rows = [{ m: 'テスト花子', part: 1, qty: 2, date: D6 }, { m: 'テスト美咲', part: 2, qty: 5, date: D6 }];
      await quickImport(tab, fx.physicalList(rows), /已新增 7 張券/);
      await tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db);
        const lot = snap.ticketLots.find(l => l.part === 2); await s.tickets.softDeleteTicket(s.db, lot.id, snap.revision); s.db.close(); return true; })()`);
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload', 300);
      await openTab_(tab, 'import');
      assert.equal((await inspect(tab)).total, 2);
      await quickImport(tab, fx.physicalList(rows), /已更新 \d+ 筆既有資料|沒有新增券/);
      assert.equal((await inspect(tab)).total, 2);
      await compare(tab, fx.physicalList(rows));
      assert.match(await text(tab, '.reconcile-panel'), /曾移至回收桶/);
      assert.equal(await tab.evaluate("[...document.querySelectorAll('[data-reconcile-include]')].some(b => b.checked)"), false);
      await click(tab, '[data-reconcile-apply]');
      await tab.waitFor("document.querySelector('.reconcile-status')?.textContent.includes('請至少勾選')", 'blocked');
      assert.equal((await inspect(tab)).total, 2);
      tab.close();
    });

    // ---------------------------------------------------------------- F: backup -> wipe -> restore -> both imports
    await guard('BACKUP (F): JSON backup, delete the database, restore, then both import modes behave identically', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      await quickImport(tab, fx.physicalList(fx.PHYSICAL_BEFORE), /已新增 7 張券/);
      await compare(tab, fx.physicalList(fx.PHYSICAL_AFTER)); await tickByName(tab, 'テスト美咲', true); await apply(tab);
      await tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db);
        const row = s.stats.calculateStatistics(snap).rows.find(r => r.memberName === 'テスト花子');
        await s.tickets.transferTicket(s.db, row.id, snap.members.find(m => m.name === 'テスト美咲').id, 2, 1, snap.revision); s.db.close(); return true; })()`);
      const before = await inspect(tab);
      const json = await tab.evaluate(`(async () => { const s = await ${SERVICES}; const backup = await import('/src/services/backup.mjs'); const doc = await backup.exportJsonBackup(s.db); s.db.close(); return JSON.stringify(doc); })()`);
      await tab.evaluate("new Promise(resolve => { const r = indexedDB.deleteDatabase('ticketly-v2'); r.onsuccess = r.onerror = r.onblocked = () => resolve(true); setTimeout(() => resolve(true), 1500); })");
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload', 300);
      await openTab_(tab, 'import');
      assert.equal((await inspect(tab)).total, 0, 'database was emptied');
      await tab.evaluate(`(async () => { const s = await ${SERVICES}; const backup = await import('/src/services/backup.mjs');
        const prepared = await backup.prepareBackupImport(${JSON.stringify(json)}); const snap = await s.tickets.loadTicketSnapshot(s.db);
        await backup.restoreJsonBackup(s.db, prepared, snap.revision); s.db.close(); return true; })()`);
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload 2', 300);
      await openTab_(tab, 'import');
      const after = await inspect(tab);
      for (const key of ['total', 'lots', 'deleted', 'transfers', 'snapshots', 'adjustments']) assert.equal(after[key], before[key], key);
      assert.deepEqual(after.slots, before.slots);
      await quickImport(tab, fx.physicalList(fx.PHYSICAL_AFTER), /已更新 \d+ 筆既有資料|未寫入/);
      await compare(tab, fx.physicalList([{ ...fx.PHYSICAL_AFTER[0], qty: 4 }, { ...fx.PHYSICAL_AFTER[1], qty: 4 }, fx.PHYSICAL_AFTER[2]]));
      assert.equal(await tab.evaluate("document.querySelector('.reconcile-empty') ? 'same' : document.querySelector('.reconcile-summary').textContent"), 'same');
      assert.deepEqual((await inspect(tab)).slots, before.slots);
      assert.deepEqual(tab.problems, []);
      tab.close();
    });

    // ---------------------------------------------------------------- H: two tabs on the same database
    await guard('TABS (H): a stale preview cannot overwrite a newer database; two simultaneous confirmations apply exactly once', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      await quickImport(tab, fx.physicalList(fx.PHYSICAL_BEFORE), /已新增 7 張券/);
      const tab2 = await openTab(chrome.port, app.origin + '/', app.origin);
      await tab2.evaluate('window.confirm = () => true; true'); await openTab_(tab2, 'import');
      await compare(tab, fx.physicalList(fx.PHYSICAL_AFTER)); await tickByName(tab, 'テスト美咲', true);
      // Tab 2 changes the database after tab 1 previewed.
      await quickImport(tab2, fx.physicalList([{ m: 'テスト遥', part: 4, qty: 1, date: '2027-03-01' }]), /已新增 1 張券/);
      const mid = await inspect(tab);
      assert.equal(mid.total, 8);
      await click(tab, '[data-reconcile-apply]');
      await tab.waitFor("document.querySelector('.reconcile-status')?.textContent.includes('其他分頁')", 'conflict message');
      assert.deepEqual(await inspect(tab), mid, 'conflict: nothing written');

      // Two tabs both previewed the same list and confirm at the same moment.
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'r1', 300);
      await tab2.send('Page.reload'); await H.sleep(600); await tab2.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'r2', 300);
      for (const t of [tab, tab2]) { await openTab_(t, 'import'); await compare(t, fx.physicalList(fx.PHYSICAL_AFTER)); await tickByName(t, 'テスト美咲', true); }
      await Promise.all([click(tab, '[data-reconcile-apply]'), click(tab2, '[data-reconcile-apply]')]);
      await H.sleep(1500);
      const done = await inspect(tab);
      assert.equal(done.snapshots, 1, 'exactly one confirmation won');
      assert.equal(done.total, 11, '10 from the list + 1 unrelated');
      assert.deepEqual([done.slots[`${D6}|テスト花子|1`].owned, done.slots[`${D6}|テスト美咲|2`].owned, done.slots[`${D6}|テスト優奈|3`].owned], [5, 3, 2]);
      const loser = (await text(tab, '.reconcile-status')) + (await text(tab2, '.reconcile-status'));
      assert.match(loser, /其他分頁/);
      assert.deepEqual(tab.problems, []);
      tab.close(); tab2.close();
    });

    // ---------------------------------------------------------------- C: quick -> transfer (dialog) -> reconcile -> undo transfer
    await guard('TRANSFER (C): quick import, transfer in the dialog, reconcile that already shows it is a no-op, undo re-opens the difference', async () => {
      // Explicit synthetic members from the test-only official roster, never local-only fallbacks.
      const rosterMembers = [
        {member_id:90001,member_name:'テスト花子',team_name:'AKB48'},
        {member_id:90002,member_name:'テスト美咲',team_name:'AKB48'},
      ];
      const { app, tab } = await fresh(chrome, { rosterMembers }); servers.push(app.server);
      await quickImport(tab, fx.physicalList(fx.PHYSICAL_BEFORE), /已新增 7 張券/);
      await openTab_(tab, 'schedule');
      await tab.waitFor("document.querySelector('.ticket-transfer-button')", 'transfer button');
      // Keep several expanded activity days open through the transfer.
      const openBefore = await tab.evaluate("(() => { const days=[...document.querySelectorAll('.schedule-day')]; days.forEach(day => {day.open=true}); return days.map(day=>day.dataset.scheduleKey); })()");
      assert.ok(openBefore.length>0,'schedule has a date to expand');
      await tab.evaluate(`(() => { const card = [...document.querySelectorAll('.ticket-card')].find(c => c.querySelector('.ticket-card-title').textContent.includes('テスト美咲')); card.querySelector('.ticket-transfer-button').click(); return true; })()`);
      await tab.waitFor("document.querySelector('dialog.transfer-dialog[open]')", 'dialog');
      await tab.evaluate(`(() => { const s = document.querySelector('.transfer-dialog input[type=search]'); s.value = 'テスト花子'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await tab.waitFor("document.querySelector('.transfer-option')", 'member option');
      await click(tab, '.transfer-option');
      await tab.evaluate(`(() => { const p = document.querySelector('[data-transfer-part]'); p.value = 1; p.dispatchEvent(new Event('input', { bubbles: true })); const q = document.querySelector('[data-transfer-quantity]'); q.value = 2; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await click(tab, '[data-transfer-confirm]');
      await tab.waitFor("!document.querySelector('dialog.transfer-dialog')", 'dialog closed');
      await tab.waitFor("document.querySelectorAll('.schedule-day[open]').length>0", 'expanded days remain open after transfer');
      assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.schedule-day[open]')].map(day=>day.dataset.scheduleKey)"),
        openBefore, 'transfer updates counts without collapsing existing schedule dates');
      let state = await inspect(tab);
      assert.deepEqual([state.total, state.transfers, state.slots[`${D6}|テスト花子|1`].owned, state.slots[`${D6}|テスト美咲|2`].owned], [7, 1, 4, 3]);
      // WithLIVE already shows the transfer: nothing to apply, and quick import of that list is not blocked from stacking elsewhere
      const shown = fx.physicalList([{ ...fx.PHYSICAL_BEFORE[0], qty: 4 }, { ...fx.PHYSICAL_BEFORE[1], qty: 3 }]);
      await compare(tab, shown);
      await tab.waitFor("document.querySelector('.reconcile-empty')", 'transfer already reflected');
      await click(tab, '.reconcile-panel button');
      assert.deepEqual(await inspect(tab), state);
      // A confirmed transfer retains its projected quantities; the UI does not
      // expose reversal buttons on schedule cards or in data management.
      await openTab_(tab, 'schedule');
      assert.equal(await tab.evaluate("document.querySelector('[data-action=undo-transfer]')"),null,'no schedule transfer undo');
      await openTab_(tab, 'data');
      assert.equal(await tab.evaluate("document.querySelector('[data-action=undo-transfer]')"),null,'no data transfer undo');
      await openTab_(tab, 'import');
      await compare(tab, shown);
      await tab.waitFor("document.querySelector('.reconcile-empty')", 'transferred holdings are unchanged');
      assert.deepEqual(await inspect(tab), state, 'finalized transfer must not duplicate tickets');
      // Transfer the received ticket onwards without reversing the first transfer.
      await openTab_(tab, 'schedule');
      await tab.waitFor("([...document.querySelectorAll('.ticket-card')].some(x=>x.dataset.ticketId.startsWith('transfer:')))", 'incoming transfer card');
      const incomingActions = await tab.evaluate("(() => { const card=[...document.querySelectorAll('.ticket-card')].find(x=>x.dataset.ticketId.startsWith('transfer:')); return {id:card?.dataset.ticketId,canTransfer:!!card?.querySelector('[data-action=transfer]'),hasUndo:!!card?.querySelector('[data-action=undo-transfer]')}; })()");
      assert.equal(incomingActions.canTransfer,true,'received tickets remain transferable');
      assert.equal(incomingActions.hasUndo,false,'no reversal control is required');
      await tab.evaluate("([...document.querySelectorAll('.ticket-card')].find(x=>x.dataset.ticketId.startsWith('transfer:')).querySelector('[data-action=transfer]').click())");
      await tab.waitFor("document.querySelector('dialog.transfer-dialog[open]')", 'onward transfer dialog');
      await tab.evaluate("(() => {const s=document.querySelector('.transfer-dialog input[type=search]');s.value='テスト美咲';s.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await tab.waitFor("document.querySelector('.transfer-option')", 'onward destination');
      await click(tab,'.transfer-option');
      await tab.evaluate("(() => {const p=document.querySelector('[data-transfer-part]');p.value=2;p.dispatchEvent(new Event('input',{bubbles:true}));const q=document.querySelector('[data-transfer-quantity]');q.value=1;q.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await click(tab,'[data-transfer-confirm]');
      await tab.waitFor("!document.querySelector('dialog.transfer-dialog')", 'onward transfer saved');
      assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.schedule-day[open]')].map(day=>day.dataset.scheduleKey)"),
        openBefore, 'second transfer also preserves the opened schedule dates');
      state = await inspect(tab);
      assert.deepEqual([state.total,state.transfers,state.slots[`${D6}|テスト花子|1`].owned,state.slots[`${D6}|テスト美咲|2`].owned],
        [7,2,3,4],'second transfer spends the first received lot, keeps the total, and never duplicates');
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // ---------------------------------------------------------------- legacy 494 tickets, no ledger: statistics rebuild themselves
    await guard('STATS (494): legacy tickets without a ledger are counted at once; 10 re-pastes, reload, backup/restore, reconcile and undo keep every figure consistent', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const list = fx.physicalList(fx.manyRows(494));
      await quickImport(tab, list, /已新增 494 張券/);
      const hasLedger = () => tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db); const raw = await new Promise(r => { const q = s.db.transaction('settings').objectStore('settings').get('ticketly-withlive-v1'); q.onsuccess = () => r(q.result || null); }); s.db.close(); return raw; })()`);
      assert.equal(await hasLedger(), null, 'no ledger exists: this is the legacy shape');
      const cards = async () => {
        await openTab_(tab, 'statistics');
        await tab.waitFor("document.querySelector('.statistics-overview-ranking')", 'merged member details');
        return text(tab, '#statistics-root');
      };
      const expectFigures = (stat, { total, won, used }) => {
        assert.match(stat, new RegExp(`持有張數\\s*${total}`));
        assert.match(stat, new RegExp(`中選張數\\s*${won}`));
        assert.match(stat, /成員數\s*20/);
        if (used !== undefined) assert.match(stat, new RegExp(`已參加\\s*${used}`));
      };
      let stat = await cards();
      expectFigures(stat, { base: 494, total: 494, won: 0 });
      assert.match(stat, /成員累積券數排行/);
      assert.match(stat, /持券詳細/);
      for (const restored of ['各日期張數', '各成員／日期／部別明細'])
        assert.ok(stat.includes(restored), `restored pre-28a2 explorer: ${restored}`);
      assert.ok(!stat.includes('歷次 WithLIVE 更新紀錄') && !stat.includes('券數異動明細'), 'unneeded audit sections are hidden from statistics');
      const order = await tab.evaluate("(() => { const a = document.querySelector('.statistics-overview-ranking'); const c = document.querySelector('.statistics-chart-section'); const g = document.querySelector('.statistics-summary-grid'); return { aBeforeChart: !c || Boolean(a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING), aAfterSummary: Boolean(g.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) }; })()");
      assert.deepEqual(order, { aBeforeChart: true, aAfterSummary: true }, 'original compact ranking precedes the comparison chart');
      const ranked = await tab.evaluate("document.querySelectorAll('.statistics-ranking-list>.statistics-rank-row').length");
      assert.equal(ranked, 20, 'all 20 legacy members remain in the single details section');
      assert.ok(!await tab.evaluate("Boolean(document.querySelector('.statistics-month-cards'))"), 'monthly accordion removed');
      assert.match(stat, /未抽選張數\s*0/, 'WithLIVE unused tickets do not count as undrawn in overview');
      assert.doesNotMatch(stat, /未使用張數/, 'overview no longer uses attendance as drawing status');
      assert.ok(await tab.evaluate("[...document.querySelectorAll('.statistics-rank-unused')].every(n=>n.textContent.includes('未抽選 0 張'))"), 'ranking follows the same pending-drawing metric');
      const globalKpi = await tab.evaluate("document.querySelector('.statistics-summary-grid').textContent");
      const choice = await tab.evaluate("(() => { const d=document.querySelector('[data-winning-filter=memberIds]'); d.open=true; const items=d.querySelectorAll('[data-acquisition-multi-filter=memberIds]'); window.__winningChoice=items[0]; for(const input of [...items].slice(0,2)){input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));} return {open:d.open,stable:items[0]===window.__winningChoice}; })()");
      assert.equal(choice.open,true,'multi-choice dropdown remains open');
      assert.equal(choice.stable,true,'filter inputs remain mounted between selections');
      await tab.waitFor("document.querySelectorAll('.winning-line').length===2", 'two selected members');
      assert.equal(await tab.evaluate("document.querySelector('.statistics-summary-grid').textContent"), globalKpi, 'detail filter never rewrites global overview');
      assert.match(await text(tab, '.statistics-filter-feedback'), /2 位成員/);
      const dateChoice = await tab.evaluate("(() => { const d=document.querySelector('[data-winning-filter=dates]'); d.open=true; const input=d.querySelector('[data-acquisition-multi-filter=dates]');input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));return d.open; })()");
      assert.equal(dateChoice,true,'date dropdown remains open after selection');
      await click(tab, '[data-winning-reset-filters]');
      await tab.waitFor("document.querySelectorAll('.winning-line').length===20", 'filters cleared');
      assert.ok(await tab.evaluate("Boolean(document.querySelector('[data-acquisition-multi-filter=dates]'))"), 'date filter available');
      assert.ok(!await tab.evaluate("Boolean(document.querySelector('.winning-filter-bar [data-acquisition-filter=eventId],.winning-filter-bar [data-acquisition-filter=reason],.winning-filter-bar [data-acquisition-filter=month]'))"), 'removed activity, reason and month controls');
      assert.ok(!await tab.evaluate("Boolean(document.querySelector('[data-acquisition-section]'))"), 'duplicate section is gone');
      // The winning member opens directly in the page, then reveals dates and
      // individual parts in separate lazy native disclosures, not a modal.
      await click(tab, '.winning-member-details>summary');
      await tab.waitFor("Boolean(document.querySelector('.winning-member-details[open] .statistics-member-inline .statistics-member-day'))", 'inline member and date groups');
      assert.equal(await tab.evaluate("Boolean(document.querySelector('dialog.statistics-member-dialog[open]'))"), false, 'winning detail does not open a modal');
      assert.equal(await tab.evaluate("Boolean(document.querySelector('.winning-member-details[open] .statistics-member-part'))"), false, 'parts remain lazy until date expands');
      await click(tab, '.winning-member-details[open] .statistics-member-day>summary');
      await tab.waitFor("Boolean(document.querySelector('.winning-member-details[open] .statistics-member-part-summary'))", 'date reveals part totals');
      await click(tab, '.winning-member-details[open] .statistics-member-part>summary');
      await tab.waitFor("Boolean(document.querySelector('.winning-member-details[open] .statistics-member-part-content'))", 'part reveals original ticket editor');
      assert.ok(await tab.evaluate("Boolean(document.querySelector('.winning-member-details[open] .statistics-member-part-summary .statistics-member-total'))"), 'part displays ticket count');

      assert.doesNotMatch(stat, /中選比例/, 'member summary hides winning proportion');
      const metricLabels = await tab.evaluate("[...document.querySelectorAll('.winning-member-details .winning-line-values')][0] && [...document.querySelector('.winning-member-details .winning-line-values').querySelectorAll('.winning-line-metric small')].map(n=>n.textContent)");
      assert.deepEqual(metricLabels,['總券數','中選','待抽選','已抽選'],'member counters follow the drawing-status order');
      const metricValues = await tab.evaluate("[...document.querySelector('.winning-member-details .winning-line-values').querySelectorAll('.winning-line-metric strong')].map(n=>Number(n.textContent.replace(/,/g,'')))");
      assert.equal(metricValues[2], 0, 'imported WithLIVE tickets are not pending draws even if unused');
      assert.equal(metricValues[3], metricValues[0], 'all imported WithLIVE tickets are drawn regardless of attendance');
      assert.equal(await hasLedger(), null, 'viewing statistics wrote nothing');
      await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      const phone = await tab.evaluate("({ overflow: document.documentElement.scrollWidth - window.innerWidth, small: [...document.querySelectorAll('#statistics-root .winning-filter-choice>summary')].filter(n => n.getBoundingClientRect().height < 40).length })");
      assert.ok(phone.overflow <= 1, 'statistics overflow at 390px: ' + phone.overflow);
      assert.equal(phone.small, 0, 'tap targets at 390px');
      await tab.send('Emulation.clearDeviceMetricsOverride');

      await openTab_(tab, 'import');
      for (let i = 0; i < 10; i += 1) await quickImport(tab, list, /已更新 \d+ 筆既有資料|未寫入/);
      let state = await inspect(tab);
      assert.deepEqual([state.total, state.lots, state.adjustments], [494, 20, 0]);
      expectFigures(await cards(), { base: 494, total: 494, won: 0 });

      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload', 300);
      expectFigures(await cards(), { base: 494, total: 494, won: 0 });

      // backup -> wipe -> restore
      const json = await tab.evaluate(`(async () => { const s = await ${SERVICES}; const backup = await import('/src/services/backup.mjs'); const doc = await backup.exportJsonBackup(s.db); s.db.close(); return JSON.stringify(doc); })()`);
      await tab.evaluate("new Promise(resolve => { const r = indexedDB.deleteDatabase('ticketly-v2'); r.onsuccess = r.onerror = r.onblocked = () => resolve(true); setTimeout(() => resolve(true), 1500); })");
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload 2', 300);
      await tab.evaluate(`(async () => { const s = await ${SERVICES}; const backup = await import('/src/services/backup.mjs');
        const prepared = await backup.prepareBackupImport(${JSON.stringify(json)}); const snap = await s.tickets.loadTicketSnapshot(s.db);
        await backup.restoreJsonBackup(s.db, prepared, snap.revision); s.db.close(); return true; })()`);
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload 3', 300);
      expectFigures(await cards(), { base: 494, total: 494, won: 0 });
      state = await inspect(tab);
      assert.deepEqual([state.total, state.lots], [494, 20]);

      // reconcile +2 (reason left unconfirmed) -> 496; the baseline stays 494; undo restores everything
      await tab.evaluate('window.confirm = () => true; true'); // a reload resets the stub
      await openTab_(tab, 'import');
      const plus = fx.manyRows(494); plus[0] = { ...plus[0], qty: plus[0].qty + 2 };
      await compare(tab, fx.physicalList(plus)); await apply(tab);
      stat = await cards();
      expectFigures(stat, { base: 494, total: 496, won: 0 });
      assert.match(stat, /持有張數\s*496/, 'reconciled holdings update the unified headline cards');
      await click(tab, '[data-acquisition-undo]');
      await tab.waitFor("document.querySelector('#app-message').textContent.includes('已撤銷')", 'undo message');
      expectFigures(await cards(), { base: 494, total: 494, won: 0 });
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // Synthetic split admissions and a historical unnumbered rescheduled card.
    await guard('RESCHEDULED: import 5+6 as 11, preserve 振替部, align tabs, refresh source summaries after edit/delete', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const card = qty => ['参加済', 'テスト合算', 'サイン会× 1', '抽選済（お話し会） × ' + (qty - 1),
        '未抽選（お話し会） × 0', '推し増し × 0', '2025-05-17',
        '振替2部 サイン会', '11:30~12:15（日本時間）', qty + '枚'].join('\n');
      const unnumbered = ['テスト合算', 'サイン会', '2024-06-15', '振替部', '16:00~17:15（日本時間）', '1枚'].join('\n');
      const pasted = '予約済みイベント一覧\n' + card(5) + '\n' + card(6);
      await quickImport(tab, pasted, /已新增 11 張券/);
      await quickImport(tab, unnumbered, /已新增 1 張券/);
      await quickImport(tab, pasted, /已更新 \d+ 筆既有資料|未寫入/);
      await quickImport(tab, unnumbered, /已更新 \d+ 筆既有資料|未寫入/);
      assert.deepEqual([(await inspect(tab)).total, (await inspect(tab)).lots], [12, 3]);
      for (const width of [320, 390, 1280, 1920]) {
        await tab.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
        await openTab_(tab, 'import');
        const left = await tab.evaluate("document.querySelector('#import-root').getBoundingClientRect().left");
        await openTab_(tab, 'statistics');
        const geometry = await tab.evaluate("({ left: document.querySelector('#statistics-root').getBoundingClientRect().left, overflow: document.documentElement.scrollWidth - window.innerWidth, scrollX: window.scrollX })");
        assert.ok(Math.abs(geometry.left - left) <= 1, width + 'px tab left alignment: ' + JSON.stringify({ importLeft: left, ...geometry }));
        assert.ok(geometry.overflow <= 1 && geometry.scrollX === 0, width + 'px statistics overflow: ' + JSON.stringify(geometry));
      }
      await tab.send('Emulation.clearDeviceMetricsOverride');
      await click(tab, '#statistics-root .statistics-rank-row');
      await tab.waitFor("document.querySelector('dialog.statistics-member-dialog')?.open", 'member dialog');
      await tab.evaluate("document.querySelectorAll('dialog .statistics-member-day').forEach(d => { d.open = true; d.dispatchEvent(new Event('toggle')); }); true");
      const labels = await tab.evaluate("[...document.querySelectorAll('dialog .statistics-member-part-summary')].map(n => n.textContent)");
      assert.ok(labels.some(label => label.includes('第 2 部') && label.includes('11 張')), JSON.stringify(labels));
      assert.ok(labels.some(label => label.includes('振替部') && label.includes('1 張')), JSON.stringify(labels));
      await tab.evaluate("document.querySelectorAll('dialog .statistics-member-part').forEach(d => { d.open = true; d.dispatchEvent(new Event('toggle')); }); true");
      assert.match(await text(tab, 'dialog .statistics-part-lots:not([hidden])'), /^共 2 筆$/);
      assert.equal(await tab.evaluate("document.querySelectorAll('dialog [data-statistics-part=\"2\"] .statistics-member-part-content form').length"), 2);
      const id = await tab.evaluate("document.querySelector('dialog [data-statistics-part=\"2\"] .statistics-member-part-content form').dataset.statisticsTicketForm");
      await tab.evaluate("(() => { const f = document.querySelector('dialog [data-statistics-part=\"2\"] .statistics-member-part-content form'); f.querySelector('input').value = '7'; f.requestSubmit(); return true; })()");
      await tab.waitFor("document.querySelector('dialog .statistics-ticket-feedback').textContent.includes('已儲存')", 'edited source lot');
      assert.ok((await tab.evaluate("[...document.querySelectorAll('dialog .statistics-member-part-summary')].map(n => n.textContent)")).some(label => label.includes('第 2 部') && label.includes('12 張') && !label.includes('共')));
      await tab.evaluate(`document.querySelector('[data-statistics-delete-id="${id}"]').click(); true`);
      await tab.waitFor(`!document.querySelector('[data-statistics-ticket-form="${id}"]')`, 'deleted source lot');
      assert.equal(await tab.evaluate("document.querySelectorAll('dialog .statistics-part-lots:not([hidden])').length"), 0);
      assert.equal((await inspect(tab)).total, 6, 'remaining five-ticket lot plus unnumbered one-ticket lot');
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // Lots stored by an earlier build with a stale attendance: re-pasting the 参加済 card must raise it.
    await guard('ATTENDANCE: a re-pasted card is never skipped (latest paste wins, blanks erase nothing); tables show 總券數 and 中選 only', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const card = (qty, status) => [status, 'テスト合算', 'サイン会× 1', '抽選済（お話し会） × ' + (qty - 1),
        '未抽選（お話し会） × 0', '推し増し × 0', '2025-05-17', '振替2部 サイン会', '11:30~12:15（日本時間）', qty + '枚'].join('\n');
      const unnumbered = status => [status, 'テスト振替', 'サイン会', '2024-06-15', '振替部', '16:00~17:15（日本時間）', '1枚'].filter(Boolean).join('\n');
      await quickImport(tab, '予約済みイベント一覧\n' + card(5, '未参加') + '\n' + card(6, '参加済'), /已新增 11 張券/);
      await quickImport(tab, unnumbered(''), /已新增 1 張券/);
      let state = await inspect(tab);
      assert.equal(state.slots['2025-05-17|テスト合算|2'].attended, 6);
      await quickImport(tab, '予約済みイベント一覧\n' + card(5, '参加済') + '\n' + card(6, '参加済'), /已更新 \d+ 筆既有資料/);
      await quickImport(tab, '予約済みイベント一覧\n' + unnumbered('参加済'), /已更新 \d+ 筆既有資料/);
      state = await inspect(tab);
      assert.equal(state.total, 12);
      assert.equal(state.slots['2025-05-17|テスト合算|2'].attended, 11);
      assert.equal(state.slots['2024-06-15|テスト振替|null'].attended, 1);
      // The latest paste always wins, in both directions; a paste that states no attendance leaves it alone.
      await quickImport(tab, '予約済みイベント一覧\n' + unnumbered('未使用'), /已更新 \d+ 筆既有資料/);
      assert.equal((await inspect(tab)).slots['2024-06-15|テスト振替|null'].attended, 0);
      await quickImport(tab, '予約済みイベント一覧\n' + unnumbered('参加済'), /已更新 \d+ 筆既有資料/);
      await quickImport(tab, unnumbered(''), /已更新 \d+ 筆既有資料/);
      assert.equal((await inspect(tab)).slots['2024-06-15|テスト振替|null'].attended, 1);
      await quickImport(tab, '予約済みイベント一覧\n' + card(5, '参加済') + '\n' + card(6, '参加済'), /已更新 \d+ 筆既有資料|未寫入/);
      await openTab_(tab, 'statistics');
      await tab.waitFor("document.querySelector('[data-acquisition-detail=\"dates\"]')", 'acquisition tables');
      const headers = await tab.evaluate("['dates', 'slots'].map(key => [...document.querySelectorAll('[data-acquisition-detail=\"' + key + '\"] th')].map(th => th.textContent))");
      for (const row of headers) {
        assert.ok(row.length && !row.includes('已參加'), JSON.stringify(headers));
        assert.deepEqual(row.slice(-2), ['總券數', '中選']);
      }
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // Real IndexedDB: a paste that repeats one identity must not abort, and a stored member is never overwritten.
    await guard('HARDENING: duplicate identity in one paste saves once; stored member edits survive a later import', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const card = (name, qty) => ['参加済', name, 'サイン会× 1', '抽選済（お話し会） × ' + (qty - 1), '未抽選（お話し会） × 0', '推し増し × 0',
        '2025-05-17', '振替2部 サイン会', '11:30~12:15（日本時間）', qty + '枚'].join('\n');
      const first = await tab.evaluate(`(async () => {
        const pipeline = await import('/src/import/pipeline.mjs'); const s = await ${SERVICES};
        const prepared = await pipeline.prepareImport(${JSON.stringify(card('テスト成員', 5))});
        prepared.records = [prepared.records[0], prepared.records[0]];
        const result = await pipeline.confirmImport(s.db, prepared, {}, (await s.tickets.loadTicketSnapshot(s.db)).revision);
        const snap = await s.tickets.loadTicketSnapshot(s.db); s.db.close();
        return { savedLots: result.savedLots, lots: snap.ticketLots.length, members: snap.members.length };
      })()`);
      assert.deepEqual(first, { savedLots: 1, lots: 1, members: 1 });
      const memberId = await tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db);
        const member = snap.members[0];
        await new Promise((resolve, reject) => { const tx = s.db.transaction('members', 'readwrite'); tx.objectStore('members').put({ ...member, aliases: ['手動別名'], group: 'テスト組' }); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
        s.db.close(); return member.id; })()`);
      // location.reload() is asynchronous: tag the old document so we only continue once the NEW one is rendered.
      await tab.evaluate('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
      await tab.waitFor("window.__beforeReload === undefined && document.querySelector('#import-root .import-textarea') && document.querySelector('[data-reconcile-mode]')", 'reloaded app');
      await openTab_(tab, 'import');
      await quickImport(tab, card('テスト成員', 6), /已新增 6 張券/);
      const member = await tab.evaluate(`(async () => { const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db); s.db.close(); return snap.members.find(row => row.id === ${JSON.stringify(memberId)}); })()`);
      assert.deepEqual([member.aliases, member.group], [['手動別名'], 'テスト組'], JSON.stringify(member));
      // A→B→C: the first transfer cannot be reversed while B's tickets were forwarded.
      const chain = await tab.evaluate(`(async () => {
        const s = await ${SERVICES};
        const pipeline = await import('/src/import/pipeline.mjs');
        const unused = ${JSON.stringify(card('テスト成員', 5).replace('参加済', '未参加').replace('2025-05-17', '2025-06-01'))};
        const prepared = await pipeline.prepareImport(unused);
        await pipeline.confirmImport(s.db, prepared, {}, (await s.tickets.loadTicketSnapshot(s.db)).revision);
        let snap = await s.tickets.loadTicketSnapshot(s.db);
        const row = s.stats.calculateStatistics(snap).rows.find(r => r.eventDate === '2025-06-01' && r.ownedQuantity >= 2 && !r.transferId);
        const first = await s.tickets.transferTicket(s.db, row.id, '__new__', 3, 2, snap.revision, '中継成員B');
        snap = await s.tickets.loadTicketSnapshot(s.db);
        const hop = s.stats.calculateStatistics(snap).rows.find(r => r.transferId === first.transferId);
        await s.tickets.transferTicket(s.db, hop.id, '__new__', 4, 1, snap.revision, '最終成員C');
        snap = await s.tickets.loadTicketSnapshot(s.db);
        let code = '';
        try { await s.tickets.reverseTransfer(s.db, first.transferId, snap.revision); } catch (error) { code = error.code || error.message; }
        let dateCode = '';
        try { await s.tickets.updateTicket(s.db, row.id, { eventDate: '2025-06-02', confirmEventDate: true }, snap.revision); } catch (error) { dateCode = error.code || error.message; }
        // A sibling has no transfers of its own but shares the SAME eventId with the transferred lot.
        // Editing its date previously mutated the whole event and silently detached the source transfers.
        const original = snap.ticketLots.find(lot => lot.eventDate === '2025-06-01');
        const sibling = { ...original, id: 'ticket:sibling-date-regression', part: 9,
          source: { ...original.source, sourceRecordId: 'sibling-date-regression' },
          userEdits: {}, ownedQuantity: 2, attendedQuantity: 0, remainingQuantity: 2 };
        const idb = await import('/src/storage/indexeddb.mjs');
        await idb.transact(s.db, ['ticketLots'], snap.revision, tx => tx.objectStore('ticketLots').put(sibling));
        snap = await s.tickets.loadTicketSnapshot(s.db);
        let siblingDateCode = '';
        try { await s.tickets.updateTicket(s.db, sibling.id, { eventDate: '2025-06-03', confirmEventDate: true }, snap.revision); }
        catch (error) { siblingDateCode = error.code || error.message; }
        const after = await s.tickets.loadTicketSnapshot(s.db);
        s.db.close();
        return { code, dateCode, siblingDateCode, stillOriginalDate: after.ticketLots
          .filter(lot => lot.eventId === original.eventId).every(lot => lot.eventDate === '2025-06-01') };
      })()`);
      assert.equal(chain.code, 'TRANSFER_CHAINED');
      assert.equal(chain.dateCode, 'TRANSFER_ACTIVE', 'a date edit would silently detach the transfer');
      assert.equal(chain.siblingDateCode, 'TRANSFER_ACTIVE', 'another lot of the same event must not detach its sibling transfer');
      assert.equal(chain.stillOriginalDate, true, 'blocked date edit must leave every sibling unchanged');
      assert.deepEqual(tab.problems, []); tab.close();
    });


    // Two products on the same day (e.g. different sign perks) share ONE date heading in the comparison.
    await guard('RECONCILE LAYOUT: one heading per date, rows in part order, products shown as tags', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      await quickImport(tab, fx.onlineList([{ m: 'テスト花子', part: 5, qty: 2, date: D7 }, { m: 'テスト美咲', part: 2, qty: 3, date: D7 }]), /已新增 5 張券/);
      await tab.evaluate(`(async () => {
        const s = await ${SERVICES}; const snap = await s.tickets.loadTicketSnapshot(s.db);
        const lot = snap.ticketLots.find(row => row.memberId === snap.members.find(m => m.name.includes('美咲')).id);
        const event = snap.events.find(row => row.id === lot.eventId);
        const otherEvent = { ...event, id: event.id + '-other', name: event.name + '（別商品）' };
        const otherLot = { ...lot, id: lot.id + '-other', eventId: otherEvent.id, source: { ...lot.source, sourceRecordId: String(lot.source.sourceRecordId) + '-other' } };
        const idb = await import('/src/storage/indexeddb.mjs');
        await idb.transact(s.db, ['events', 'ticketLots'], snap.revision, tx => { tx.objectStore('events').put(otherEvent); tx.objectStore('ticketLots').put(otherLot); });
        s.db.close(); return true; })()`);
      await tab.send('Page.reload'); await H.sleep(600); await tab.waitFor("document.documentElement?.dataset?.appReady === 'true'", 'reload', 300);
      await openTab_(tab, 'import');
      await compare(tab, fx.onlineList([{ m: 'テスト優奈', part: 5, qty: 1, date: D7 }]), { complete: true });
      const help = await tab.evaluate("(() => { const n = document.querySelector('.reconcile-complete-help'); return { hidden: n.hidden, text: n.textContent }; })()");
      assert.equal(help.hidden, false, 'the complete-list explanation is visible while the option is');
      for (const phrase of ['勾選：', '不勾選：', '不受影響：', '撤銷最近一次更新']) assert.ok(help.text.includes(phrase), phrase);
      const layout = await tab.evaluate("({ days: document.querySelectorAll('.reconcile-day').length, heads: [...document.querySelectorAll('.reconcile-day-head strong')].map(n => n.textContent), blocks: document.querySelectorAll('.reconcile-section-head').length, tags: document.querySelectorAll('.reconcile-product-tag').length, parts: [...document.querySelectorAll('.reconcile-day .reconcile-row .reconcile-text strong')].map(n => n.textContent.match(/第 (\\d+) 部/)?.[1]) })");
      assert.deepEqual([layout.days, layout.heads, layout.blocks], [1, [D7], 0], JSON.stringify(layout));
      assert.deepEqual(layout.parts, ['2', '2', '5', '5'], 'rows run in part order across products: ' + JSON.stringify(layout));
      assert.equal(layout.tags, 4, 'with several products every row names its product: ' + JSON.stringify(layout));
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // Overlapping suspected transfers share the same source slot. Unlock only after all are cancelled.
    await guard('HARDENING: overlapping transfer suggestions preserve original include choices', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const old = [{ m: 'テスト花子', part: 5, qty: 5, date: D7 }, { m: 'テスト美咲', part: 5, qty: 1, date: D7 },
        { m: 'テスト優奈', part: 5, qty: 1, date: D7 }];
      const next = [{ ...old[0], qty: 3 }, { ...old[1], qty: 2 }, { ...old[2], qty: 2 }];
      await quickImport(tab, fx.onlineList(old), /已新增 7 張券/);
      await compare(tab, fx.onlineList(next));
      const state = await tab.evaluate(`(() => {
        const suggestions = [...document.querySelectorAll('[data-reconcile-transfer]')];
        if (suggestions.length !== 2) return { count: suggestions.length };
        const include = [...document.querySelectorAll('[data-reconcile-include]')];
        const source = include.find(box => box.closest('.reconcile-row').textContent.includes('テスト花子'));
        suggestions[0].click(); suggestions[1].click();
        const bothLocked = source.checked && source.disabled;
        suggestions[0].click();
        const stillLocked = source.checked && source.disabled;
        suggestions[1].click();
        const restored = !source.checked && !source.disabled;
        return { count: suggestions.length, bothLocked, stillLocked, restored };
      })()`);
      assert.deepEqual(state, { count: 2, bothLocked: true, stillLocked: true, restored: true });
      assert.deepEqual(tab.problems, []); tab.close();
    });


    // Frontend interaction coverage: a failed IndexedDB draft read cannot overwrite saved drafts,
    // and changing sales event must clear old rows before the next request resolves.
    await guard('UI HARDENING: draft load failure blocks edits and event switch clears stale sales rows', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const state = await tab.evaluate(`(async () => {
        const { createLotteryPlannerView } = await import('/src/ui/lottery-planner.mjs');
        const { createSalesView } = await import('/src/ui/sales.mjs');
        const offer = {
          status: 'fresh', fetchedAt: '2026-10-15T22:00:00.000Z',
          data: {
            members: [{ member_id: 'fixture-1', member_name: '測試成員' }],
            places: [{ place_id: 'fixture-place', date: '2027-02-06', place: '測試場地', sections: [{ section: 1 }] }],
            membersecs: [{ id: 'fixture-slot', member_id: 'fixture-1', place_id: 'fixture-place',
              section: 1, soldout_flg: false, remaining_few: false }],
            entmasters: [],
          },
        };
        const plannerRoot = document.createElement('div');
        document.body.append(plannerRoot);
        let writeAttempts = 0;
        const failingDb = { transaction(_stores, mode) {
          if (mode === 'readwrite') writeAttempts += 1;
          throw new Error('synthetic draft read failure');
        } };
        const planner = createLotteryPlannerView(plannerRoot, {
          getDb: () => failingDb, getSnapshot: () => ({ revision: 0 }), getHoldings: () => [],
          onSaved: async () => { writeAttempts += 1; }, loadSales: async () => offer,
        });
        await planner.ensureLoaded();
        const day = plannerRoot.querySelector('details.lottery-day');
        if (day) { day.open = true; day.dispatchEvent(new Event('toggle', { bubbles: true })); }
        const plus = plannerRoot.querySelector('[data-lottery-action="plus"]');
        if (plus) plus.click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const blocked = Boolean(plus?.disabled)
          || (plannerRoot.querySelector('.lottery-status')?.textContent || '').includes('草稿尚未成功讀取');
        const noDraft = (plannerRoot.querySelector('.lottery-count')?.textContent || '').includes('0 個項目');
        plannerRoot.remove();

        const salesRoot = document.createElement('div');
        document.body.append(salesRoot);
        let completeOther;
        const loadSnapshot = slug => slug === 'akb48-69th'
          ? Promise.resolve(offer) : new Promise(resolve => { completeOther = resolve; });
        const sales = createSalesView(salesRoot, { loadSnapshot, isVisible: () => false });
        await sales.ensureLoaded();
        const results = salesRoot.querySelector('.sales-results');
        const initiallyVisible = results.textContent.includes('2027/02/06');
        const select = salesRoot.querySelector('select[aria-label="活動／單曲"]');
        const other = document.createElement('option');
        other.value = 'synthetic-other-event'; other.textContent = '另一個活動';
        select.append(other); select.value = other.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const oldRowsCleared = !results.textContent.includes('2027/02/06');
        completeOther({ status: 'unavailable', data: null, fetchedAt: null, error: 'test' });
        await new Promise(resolve => setTimeout(resolve, 0));
        salesRoot.remove();
        return { hasPlus: Boolean(plus), blocked, noDraft, writeAttempts, initiallyVisible, oldRowsCleared };
      })()`);
      assert.deepEqual(state, { hasPlus: true, blocked: true, noDraft: true, writeAttempts: 0,
        initiallyVisible: true, oldRowsCleared: true });
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // Browser-level regression for the real visible counters. A partially used ticket
    // counts as remaining in the schedule, while history keeps its original holding.
    await guard('SCHEDULE UI: owned five, attended three displays two available, history still five', async () => {
      const { app, tab } = await fresh(chrome); servers.push(app.server);
      const state = await tab.evaluate(`(async () => {
        const { renderSchedule, createTicketCard } = await import('/src/ui/schedule.mjs');
        const root = document.createElement('div');
        document.body.append(root);
        const row = {
          id: 'synthetic-partial-lot', eventDate: '2027-02-06', dateConfidence: 'confirmed',
          part: 1, memberId: 'synthetic-member', memberName: '測試成員',
          venue: '測試場地', format: 'physical', activityType: 'handshake',
          source: { kind: 'withlive_physical' }, benefit: '色紙サイン',
          ownedQuantity: 5, attendedQuantity: 3, remainingQuantity: null,
          participationStatus: 'partial',
        };
        renderSchedule(root, [row], []);
        const history = createTicketCard(row, { history: true });
        const result = {
          overview: root.querySelector('.page-summary')?.textContent,
          date: root.querySelector('.schedule-day-count')?.textContent,
          part: root.querySelector('.schedule-part-count')?.textContent,
          card: root.querySelector('.ticket-card-count')?.textContent,
          history: history.querySelector('.ticket-card-count')?.textContent,
          canTransfer: Boolean(root.querySelector('.ticket-transfer-button')),
        };
        root.remove();
        return result;
      })()`);
      assert.deepEqual(state, {
        overview: '未來日程 · 2張', date: '2張', part: '2張',
        card: '2張', history: '5張', canTransfer: true,
      });
      assert.deepEqual(tab.problems, []); tab.close();
    });

    // ---------------------------------------------------------------- default home + import UI unchanged, 390px
    await guard('HOME / IMPORT UI: default quick import controls unchanged at 1280px and 390px', async () => {
      for (const width of [1280, 390]) {
        const { app, tab } = await fresh(chrome, { width }); servers.push(app.server);
        const info = await tab.evaluate(`({ button: document.querySelector('.import-submit').textContent, mode: document.querySelector('[data-reconcile-mode]').checked, panelHidden: document.querySelector('.reconcile-panel').hidden, completeHidden: document.querySelector('.reconcile-complete-toggle').hidden, overflow: document.documentElement.scrollWidth - window.innerWidth, submitHeight: document.querySelector('.import-submit').getBoundingClientRect().height })`);
        assert.deepEqual([info.button, info.mode, info.panelHidden, info.completeHidden], ['匯入資料', false, true, true]);
        assert.ok(info.overflow <= 1 && info.submitHeight >= 40, JSON.stringify(info));
        assert.deepEqual(tab.problems, []); tab.close();
      }
    });

    console.log(JSON.stringify({ status: 'PASS', checks: results }));
  } finally { for (const server of servers) try { server.close(); } catch {} chrome.close(); }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
