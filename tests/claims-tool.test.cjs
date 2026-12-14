'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../tools/firebase-claims.mjs');

test('role transitions preserve other claims and never create Admin without Pro', async () => {
  const { applyRole, roleOf } = await load();
  const other = { plan: 'x', n: 3 };
  assert.deepEqual(applyRole({ ...other }, 'grant-pro'), { ...other, seiganPro: true, seiganAdmin: false });
  assert.deepEqual(applyRole({ ...other, seiganPro: true, seiganAdmin: true }, 'grant-pro'), { ...other, seiganPro: true, seiganAdmin: true }, 'granting Pro does not demote an Admin');
  assert.deepEqual(applyRole({ ...other }, 'grant-admin'), { ...other, seiganPro: true, seiganAdmin: true });
  assert.deepEqual(applyRole({ ...other, seiganPro: true, seiganAdmin: true }, 'revoke-admin'), { ...other, seiganPro: true, seiganAdmin: false });
  assert.deepEqual(applyRole({ ...other, seiganPro: true, seiganAdmin: true }, 'revoke-pro'), { ...other, seiganPro: false, seiganAdmin: false });
  assert.deepEqual(applyRole({ seiganPro: false, seiganAdmin: true }, 'revoke-admin'), { seiganPro: false, seiganAdmin: false }, 'revoke-admin on a Free account stays Free');
  assert.deepEqual(applyRole(undefined, 'grant-pro'), { seiganPro: true, seiganAdmin: false });
  assert.deepEqual(applyRole('garbage', 'revoke-pro'), { seiganPro: false, seiganAdmin: false });
  assert.throws(() => applyRole({}, 'delete-user'));
  assert.deepEqual([{}, { seiganPro: true }, { seiganPro: true, seiganAdmin: true }, { seiganAdmin: true }, { seiganPro: 'true' }].map(roleOf), ['free', 'pro', 'admin', 'free', 'free']);
});

test('run() validates the uid, writes only for changes, and reports claim KEYS (not values) of unrelated claims', async () => {
  const { run } = await load();
  const calls = [];
  const auth = { getUser: async uid => ({ customClaims: { secret: 'v', seiganPro: true } }), setCustomUserClaims: async (uid, claims) => calls.push(['set', uid, claims]), revokeRefreshTokens: async uid => calls.push(['revoke', uid]) };
  await assert.rejects(run(auth, { action: 'grant-pro', uid: '../x' }), /invalid uid/);
  const info = await run(auth, { action: 'get', uid: 'u1' });
  assert.deepEqual(calls, []); assert.deepEqual(info.before.otherClaimKeys, ['secret']); assert.ok(!JSON.stringify(info).includes('"v"'));
  await run(auth, { action: 'grant-admin', uid: 'u1', revokeSessions: true });
  assert.deepEqual(calls, [['set', 'u1', { secret: 'v', seiganPro: true, seiganAdmin: true }], ['revoke', 'u1']]);
});

test('role downgrades revoke refresh sessions by default', async () => {
  const { run } = await load();
  const calls = [];
  const auth = { getUser: async () => ({ customClaims: { seiganPro: true } }), setCustomUserClaims: async () => calls.push('set'), revokeRefreshTokens: async () => calls.push('revoke') };
  const result = await run(auth, { action: 'revoke-pro', uid: 'u1' });
  assert.deepEqual(calls, ['set', 'revoke']);
  assert.equal(result.sessionsRevoked, true);
});

test('writing to a real project needs --confirm <uid>; the tool never contains a key', async () => {
  const { main } = await load();
  const errors = []; const original = console.error; console.error = message => errors.push(String(message));
  try { assert.equal(await main(['grant-pro', 'u1'], {}), 2); assert.match(errors.join(' '), /--confirm u1/); } finally { console.error = original; }
  const text = require('node:fs').readFileSync('tools/firebase-claims.mjs', 'utf8');
  assert.ok(!/BEGIN PRIVATE KEY|private_key/.test(text));
});

test('the claims CLI refuses to guess a Firebase project outside the emulator', async () => {
  const { main } = await load();
  const errors = []; const original = console.error; console.error = message => errors.push(String(message));
  try { assert.equal(await main(['get', 'u1'], {}), 2); assert.match(errors.join(' '), /--project/); } finally { console.error = original; }
});
