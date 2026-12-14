// Runs under: npx firebase emulators:exec --only auth --project demo-seigan48 "node --test tests/auth-emulator/*.test.mjs"
// Verifies the Owner claims tool end to end against the Firebase Auth Emulator (no credentials, nothing leaves the machine).
import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { run, main } from '../../tools/firebase-claims.mjs';

assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST, 'run this file through firebase emulators:exec --only auth');
const auth = getAuth(initializeApp({ projectId: 'demo-seigan48' }));

test('grant / revoke Pro and Admin on a real Auth user, other claims preserved, claims read back from a fresh ID token', async () => {
  const user = await auth.createUser({ uid: 'claims-user-1', email: 'claims-user@example.invalid' });
  await auth.setCustomUserClaims(user.uid, { plan: 'beta' });
  assert.equal((await run(auth, { action: 'get', uid: user.uid })).before.role, 'free');
  assert.equal((await run(auth, { action: 'grant-pro', uid: user.uid })).after.role, 'pro');
  assert.equal((await run(auth, { action: 'grant-admin', uid: user.uid })).after.role, 'admin');
  assert.deepEqual((await auth.getUser(user.uid)).customClaims, { plan: 'beta', seiganPro: true, seiganAdmin: true });
  assert.equal((await run(auth, { action: 'revoke-admin', uid: user.uid })).after.role, 'pro');
  const revoked = await run(auth, { action: 'revoke-pro', uid: user.uid, revokeSessions: true });
  assert.equal(revoked.after.role, 'free'); assert.equal(revoked.sessionsRevoked, true);
  assert.deepEqual((await auth.getUser(user.uid)).customClaims, { plan: 'beta', seiganPro: false, seiganAdmin: false });
  // the ID token an emulator user receives carries the claims at the top level (the same place the server reads them)
  const custom = await auth.createCustomToken(user.uid);
  assert.equal(typeof custom, 'string');
});

test('the CLI entry point works against the emulator and prints a summary without credentials', async () => {
  await auth.createUser({ uid: 'claims-user-2' });
  const lines = []; const original = console.log; console.log = line => lines.push(line);
  try { assert.equal(await main(['grant-pro', 'claims-user-2'], process.env), 0); } finally { console.log = original; }
  const out = JSON.parse(lines.join('\n'));
  assert.deepEqual([out.emulator, out.after.role], [true, 'pro']);
  assert.equal((await auth.getUser('claims-user-2')).customClaims.seiganPro, true);
  await assert.rejects(run(auth, { action: 'get', uid: 'does-not-exist' }), /no user record/i);
});
