'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let auth = {};
let sync = {};
test.before(async () => {
  [auth, sync] = await Promise.all([
    import('../src/providers/auth.mjs').catch(() => ({})),
    import('../src/providers/sync.mjs').catch(() => ({})),
  ]);
});

test('local-only authentication is explicit and never requests credentials', async () => {
  assert.equal(typeof auth.LocalOnlyProvider, 'function');
  const provider = new auth.LocalOnlyProvider();
  assert.equal(await provider.getCurrentUser(), null);
  await assert.rejects(provider.signIn(), /免登入|未啟用/);
  assert.equal(await provider.signOut(), null);
});

test('Google authentication remains an unconfigured interface', async () => {
  assert.equal(typeof auth.GoogleAuthProvider, 'function');
  const provider = new auth.GoogleAuthProvider();
  await assert.rejects(provider.getCurrentUser(), /尚未啟用/);
  await assert.rejects(provider.signIn(), /尚未啟用/);
  await assert.rejects(provider.signOut(), /尚未啟用/);
});

test('local sync provider reports local storage without transmitting user data', async () => {
  assert.equal(typeof sync.LocalSyncProvider, 'function');
  const provider = new sync.LocalSyncProvider();
  assert.deepEqual(await provider.getStatus(), { mode: 'local-only', connected: false, remoteEnabled: false });
  assert.deepEqual(await provider.sync({ ticketLots: [{ id: 'synthetic-ticket' }] }), {
    mode: 'local-only', synced: false, transmitted: false, recordCount: 1,
  });
});

test('Google Drive AppData sync remains a stable but unconfigured provider boundary', async () => {
  assert.equal(typeof sync.GoogleDriveAppDataSyncProvider, 'function');
  const provider = new sync.GoogleDriveAppDataSyncProvider();
  assert.deepEqual(await provider.getStatus(), { mode: 'google-drive-appdata', connected: false, configured: false });
  await assert.rejects(provider.sync({ ticketLots: [] }), /尚未啟用/);
});
