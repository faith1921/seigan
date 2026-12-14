'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../src/cloud/auth-gate.mjs');
const user = (uid, token = 'tok-' + uid) => ({ uid, email: uid + '@example.invalid', getIdToken: async () => token });

test('a token request made before the session is restored waits for it instead of reporting "signed out"', async () => {
  const { createAuthGate } = await load();
  const gate = createAuthGate({ timeoutMs: 1000 });
  const pending = gate.getIdToken();
  let resolved = false; pending.then(() => { resolved = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(resolved, false, 'still waiting for Firebase to restore the session');
  gate.setUser(user('alice'));
  assert.equal(await pending, 'tok-alice');
  assert.deepEqual(gate.current(), { uid: 'alice', email: 'alice@example.invalid' });
});

test('devices that never synced settle immediately as signed out; a slow SDK is bounded by the timeout', async () => {
  const { createAuthGate } = await load();
  const none = createAuthGate();
  none.settle();
  assert.equal(await none.getIdToken(), null);
  const slow = createAuthGate({ timeoutMs: 30 });
  const started = Date.now();
  assert.equal(await slow.getIdToken(), null);
  assert.ok(Date.now() - started < 500);
});

test('sign-in and sign-out notify subscribers; a failing subscriber does not break the others or the sign-in', async () => {
  const { createAuthGate } = await load();
  const gate = createAuthGate();
  const seen = [];
  gate.onChange(() => { throw new Error('bad subscriber'); });
  const off = gate.onChange(state => seen.push(state?.uid ?? null));
  gate.setUser(user('alice'));
  gate.setUser(null);
  gate.setUser(user('bob'));
  off();
  gate.setUser(null);
  assert.deepEqual(seen, ['alice', null, 'bob']);
  assert.equal(await gate.getIdToken(), null);
});

test('a token refresh that fails yields null, never an exception', async () => {
  const { createAuthGate } = await load();
  const gate = createAuthGate();
  gate.setUser({ uid: 'alice', getIdToken: async () => { throw new Error('network'); } });
  assert.equal(await gate.getIdToken(), null);
});

test('controller wiring: the notification center gets token, auth-change, current user and sign-in from the cloud controller', () => {
  const source = require('node:fs').readFileSync('src/cloud/controller.mjs', 'utf8');
  for (const needle of ['getIdToken: options => gate.getIdToken(options)', 'onAuthChange: listener => gate.onChange(listener)', 'signIn: () => signIn()', 'gate.setUser(next)']) assert.ok(source.includes(needle), needle);
  assert.match(source, /if \(!state && !returningFromRedirect\) \{ gate\.settle\(\)/, 'a device that never synced must not leave the gate waiting');
});

test('a home-screen sign-in that returns from Google without a session is reported instead of silently showing the login button', () => {
  const source = require('node:fs').readFileSync('src/cloud/controller.mjs', 'utf8');
  assert.match(source, /if \(!result && !auth\.currentUser\) notify\('登入沒有完成/);
  assert.match(source, /await auth\.authStateReady\?\.\(\)/);
});
