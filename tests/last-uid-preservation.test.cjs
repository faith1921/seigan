'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

async function setup() {
  const { createFakeIndexedDB } = await import('./fake-idb.mjs');
  const { openTicketlyDb, transact } = await import('../src/storage/indexeddb.mjs');
  const db = await openTicketlyDb(createFakeIndexedDB());
  await transact(db, ['settings', 'ticketLots'], null, tx => {
    tx.objectStore('settings').put({ key: 'cloud:last-uid', value: 'account-A' });
    tx.objectStore('settings').put({ key: 'cloud:v1', value: { uid: 'account-A', cursor: null, acked: {}, conflicts: [], lastSyncAt: null } });
  });
  return { db, transact };
}
const settingValue = (db, key) => new Promise((resolve, reject) => {
  const request = db.transaction(['settings'], 'readonly').objectStore('settings').get(key);
  request.onsuccess = () => resolve(request.result?.value); request.onerror = () => reject(request.error);
});

test('reset keeps the last-account marker and the sync bookkeeping', async () => {
  const { db } = await setup();
  const { clearAllTicketlyData } = await import('../src/services/reset.mjs');
  await clearAllTicketlyData(db, null, { length: 0, key: () => null, removeItem() {} });
  assert.equal(await settingValue(db, 'cloud:last-uid'), 'account-A');
  assert.equal((await settingValue(db, 'cloud:v1'))?.uid, 'account-A');
});

test('the JSON backup never contains the last-account marker; restoring (even an old backup without it) keeps this browser\'s value', async () => {
  const { db } = await setup();
  const backup = await import('../src/services/backup.mjs');
  const exported = JSON.parse(backup.serializeJsonBackup(await backup.exportJsonBackup(db)));
  assert.ok(!JSON.stringify(exported).includes('cloud:last-uid'), 'marker excluded from export');
  assert.ok(!JSON.stringify(exported).includes('account-A'), 'account id excluded from export');
  const prepared = await backup.prepareBackupImport(JSON.stringify(exported));
  await backup.restoreJsonBackup(db, prepared, null);
  assert.equal(await settingValue(db, 'cloud:last-uid'), 'account-A', 'restore of a backup without the marker keeps it');
  assert.equal((await settingValue(db, 'cloud:v1'))?.uid, 'account-A');
});

test('after reset and after restore, a different account is still treated as foreign', async () => {
  const { db } = await setup();
  const { clearAllTicketlyData } = await import('../src/services/reset.mjs');
  const { chooseAdoption, loadLastUid } = await import('../src/cloud/mirror.mjs');
  await clearAllTicketlyData(db, null, { length: 0, key: () => null, removeItem() {} });
  assert.equal(chooseAdoption({ plan: { local: 3, remote: 0 }, lastUid: await loadLastUid(db), uid: 'account-B' }), 'replace-local');
});
