'use strict';
// Regression: when something closes the app's IndexedDB connection (here: another request deletes the database),
// 確認完整還原 must still succeed on the first press instead of "The database connection is closing".
const { assert, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const backupData = {
  members: [{ id: 'm:a', name: '星野あかり', group: '', aliases: [] }],
  events: [{ id: 'ev:1', name: '合成お話し会', date: '2026-03-01', venue: '', format: 'online' }],
  ticketLots: [{ id: 'ticket:1', eventId: 'ev:1', eventDate: '2026-03-01', memberId: 'm:a', part: 1, format: 'online', ownedQuantity: 3,
    attendedQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', source: { kind: 'withlive_online' }, deletedAt: null, userEdits: {} }],
};

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    const pickBackup = () => tab.evaluate(`(async () => {
      const backup = await import('/src/services/backup.mjs');
      const stores = { applications: [], deletedRecords: [], events: [], importBatches: [], members: [], participation: [], settings: [], sourceLinks: [], ticketLots: [], ...${JSON.stringify(backupData)} };
      const file = new File([backup.serializeJsonBackup(backup.buildJsonBackup(stores))], 'backup.json', { type: 'application/json' });
      document.querySelector('[data-app-tab=data]').click();
      const picker = document.querySelector('.backup-import-view input[type=file]');
      const transfer = new DataTransfer();
      transfer.items.add(file);
      picker.files = transfer.files;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await pickBackup();
    await tab.waitFor("document.querySelector('[data-import-action=restore]')", 'backup preview', 100);

    // Close the app's connection from outside, after the preview and before the confirmation.
    await tab.evaluate(`new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase('ticketly-v2');
      request.onsuccess = () => resolve(true); request.onerror = () => reject(request.error); })`);
    await sleep(500);
    await tab.evaluate("document.querySelector('[data-import-action=restore]').click(); true");
    await tab.waitFor("/完整備份已還原|connection is closing|無法/.test(document.querySelector('.backup-import-view').textContent)", 'restore finished', 100);
    const status = await tab.evaluate("document.querySelector('.backup-import-view [role=status]').textContent");
    assert.equal(status, '完整備份已還原。', 'first press succeeds');
    const owned = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const tickets = await import('/src/services/tickets.mjs');
      const db = await idb.openTicketlyDb(); const snapshot = await tickets.loadTicketSnapshot(db); db.close(); return snapshot.ticketLots.length; })()`);
    assert.equal(owned, 1);

    // 清資料庫 → 完整還原: the app now holds data (revision > 0). Wipe the database underneath it, then restore.
    await tab.evaluate(`new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase('ticketly-v2');
      request.onsuccess = () => resolve(true); request.onerror = () => reject(request.error); })`);
    await sleep(800);
    await pickBackup();
    await tab.waitFor("document.querySelector('[data-import-action=restore]')", 'second backup preview', 100);
    await tab.evaluate("document.querySelector('[data-import-action=restore]').click(); true");
    await tab.waitFor("/完整備份已還原|connection is closing|無法|其他分頁/.test(document.querySelector('.backup-import-view [role=status]').textContent)", 'second restore finished', 100);
    assert.equal(await tab.evaluate("document.querySelector('.backup-import-view [role=status]').textContent"), '完整備份已還原。', 'wiped database: first press succeeds');
    assert.equal(await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const tickets = await import('/src/services/tickets.mjs');
      const db = await idb.openTicketlyDb(); const snapshot = await tickets.loadTicketSnapshot(db); db.close(); return snapshot.ticketLots.length; })()`), 1);
    assert.deepEqual(tab.problems, []);
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', checks: ['connection closed after preview: first press succeeds', 'database with data wiped, then full restore: first press succeeds', 'data restored'] }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
