// Firestore Security Rules adversarial tests. Requires the Firestore emulator:
//   npx firebase emulators:exec --only firestore --project demo-seigan48 "node --test tests/rules/"
// Result category when run: EMULATOR PASS (never a real-Firebase verification).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { writeBatch, doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, collection, collectionGroup, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';

let env;
const now = () => Math.floor(Date.now() / 1000);
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-seigan48', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

const asUser = (uid, claims = {}) => env.authenticatedContext(uid, { auth_time: now(), ...claims }).firestore();
const rec = (ns, e, over = {}) => ({ ns, e, j: JSON.stringify({ id: e }), rev: 1, del: false, ua: serverTimestamp(), v: 1, ...over });
const rid = (ns, e) => `${ns}:${e}`;
const recRef = (db, uid, ns, e) => doc(db, 'users', uid, 'records', rid(ns, e));
const secRef = (db, uid) => doc(db, 'users', uid, 'meta', 'security');
async function seedSecurity(uid, revokedBefore = 0) { await env.withSecurityRulesDisabled(async ctx => { await setDoc(secRef(ctx.firestore(), uid), { revokedBefore, v: 1 }); }); }
async function seedRecord(uid, ns, e, over = {}) { await env.withSecurityRulesDisabled(async ctx => { await setDoc(recRef(ctx.firestore(), uid, ns, e), { ...rec(ns, e), ua: Timestamp.now(), ...over }); }); }

test('unauthenticated users cannot read or write anything', async () => {
  const db = env.unauthenticatedContext().firestore();
  await seedSecurity('alice');
  await assertFails(getDoc(recRef(db, 'alice', 'ticketLots', 'a')));
  await assertFails(setDoc(recRef(db, 'alice', 'ticketLots', 'a'), rec('ticketLots', 'a')));
  await assertFails(getDoc(secRef(db, 'alice')));
  await assertFails(setDoc(secRef(db, 'alice'), { revokedBefore: 0, v: 1 }));
});

test('owner round trip works once the security document exists', async () => {
  const db = asUser('alice');
  await assertSucceeds(setDoc(secRef(db, 'alice'), { revokedBefore: 0, v: 1 }));
  await assertSucceeds(setDoc(recRef(db, 'alice', 'ticketLots', 'a'), rec('ticketLots', 'a')));
  const snap = await assertSucceeds(getDoc(recRef(db, 'alice', 'ticketLots', 'a')));
  assert.equal(snap.data().ns, 'ticketLots');
  await assertSucceeds(getDocs(query(collection(db, 'users', 'alice', 'records'), where('ua', '>', Timestamp.fromMillis(0)))));
});

test('fails closed when the security document is missing', async () => {
  const db = asUser('alice');
  await assertFails(setDoc(recRef(db, 'alice', 'ticketLots', 'a'), rec('ticketLots', 'a')));
  await assertFails(getDoc(recRef(db, 'alice', 'ticketLots', 'a')));
});

test('cross-account isolation: read, write, update, query, collection group', async () => {
  await seedSecurity('alice'); await seedSecurity('bob');
  await seedRecord('bob', 'ticketLots', 'secret');
  const a = asUser('alice');
  await assertFails(getDoc(recRef(a, 'bob', 'ticketLots', 'secret')));
  await assertFails(getDocs(collection(a, 'users', 'bob', 'records')));
  await assertFails(setDoc(recRef(a, 'bob', 'ticketLots', 'x'), rec('ticketLots', 'x')));
  await assertFails(updateDoc(recRef(a, 'bob', 'ticketLots', 'secret'), { rev: 2, j: '{}', ua: serverTimestamp() }));
  await assertFails(getDocs(collectionGroup(a, 'records')));
  await assertFails(setDoc(secRef(a, 'bob'), { revokedBefore: 0, v: 1 }));
  await assertFails(getDoc(secRef(a, 'bob')));
});

test('a client-supplied uid field cannot bypass authorization', async () => {
  await seedSecurity('alice'); await seedSecurity('bob');
  const a = asUser('alice');
  await assertFails(setDoc(recRef(a, 'bob', 'ticketLots', 'x'), { ...rec('ticketLots', 'x'), uid: 'alice' }));
  await assertFails(setDoc(recRef(a, 'alice', 'ticketLots', 'x'), { ...rec('ticketLots', 'x'), uid: 'bob' })); // extra key
});

test('shape validation rejects malformed records', async () => {
  await seedSecurity('alice');
  const db = asUser('alice');
  const put = (over, id = rid('ticketLots', 'a')) => setDoc(doc(db, 'users', 'alice', 'records', id), rec('ticketLots', 'a', over));
  await assertSucceeds(put({}));
  await assertFails(put({ ns: 'bogus' }, 'bogus:a'));
  await assertFails(put({}, 'ticketLots:other'));            // id must equal ns:e
  await assertFails(put({ j: 123 }));
  await assertFails(put({ j: 'x'.repeat(200001) }));
  await assertFails(put({ rev: 0 }));
  await assertFails(put({ rev: 1.5 }));
  await assertFails(put({ rev: '2' }));
  await assertFails(put({ del: 'no' }));
  await assertFails(put({ v: 2 }));
  await assertFails(put({ ua: Timestamp.fromMillis(1) }));    // forged timestamp
  await assertFails(put({ e: '' }, 'ticketLots:'));
  await assertFails(put({ extra: 1 }));
  await assertFails(setDoc(doc(db, 'users', 'alice', 'records', 'ticketLots:a'), { ns: 'ticketLots', e: 'a' })); // missing fields
});

test('records cannot be deleted (tombstone only)', async () => {
  await seedSecurity('alice'); await seedRecord('alice', 'ticketLots', 'a');
  await assertFails(deleteDoc(recRef(asUser('alice'), 'alice', 'ticketLots', 'a')));
});

test('stale device cannot overwrite a newer record or resurrect a tombstone', async () => {
  await seedSecurity('alice');
  await seedRecord('alice', 'ticketLots', 'a', { rev: 5, j: '{"v":"new"}' });
  await seedRecord('alice', 'ticketLots', 'dead', { rev: 5, del: true, j: '{"id":"dead"}' });
  const db = asUser('alice');
  const upd = (e, over) => setDoc(recRef(db, 'alice', 'ticketLots', e), rec('ticketLots', e, over));
  await assertFails(upd('a', { rev: 3, j: '{"v":"stale"}' }));
  await assertFails(upd('a', { rev: 5, j: '{"v":"same-rev-different"}' }));
  await assertFails(upd('dead', { rev: 3, del: false }));               // zombie from an old device
  await assertFails(upd('dead', { rev: 5, del: false }));
  await assertSucceeds(upd('a', { rev: 6, j: '{"v":"next"}' }));
  await assertSucceeds(upd('dead', { rev: 6, del: false }));            // deliberate restore from the recycle bin
});

test('exact idempotent replay of a stored record is accepted, a regression of rev is not', async () => {
  await seedSecurity('alice');
  await seedRecord('alice', 'ticketLots', 'a', { rev: 4, j: '{"id":"a"}', del: false });
  const db = asUser('alice');
  await assertSucceeds(setDoc(recRef(db, 'alice', 'ticketLots', 'a'), rec('ticketLots', 'a', { rev: 4, j: '{"id":"a"}' })));
  await assertFails(setDoc(recRef(db, 'alice', 'ticketLots', 'a'), rec('ticketLots', 'a', { rev: 2, j: '{"id":"a"}' })));
});

test('sign out everywhere: tokens issued before revokedBefore are denied, new sign-ins work', async () => {
  const t = now();
  await seedSecurity('alice', t);
  await seedRecord('alice', 'ticketLots', 'a');
  const old = asUser('alice', { auth_time: t - 60 });
  await assertFails(getDoc(recRef(old, 'alice', 'ticketLots', 'a')));
  await assertFails(setDoc(recRef(old, 'alice', 'ticketLots', 'b'), rec('ticketLots', 'b')));
  const fresh = asUser('alice', { auth_time: t });
  await assertSucceeds(getDoc(recRef(fresh, 'alice', 'ticketLots', 'a')));
});

test('revocation mark: only a recent session, only up to its own auth_time, never backwards, no un-revoke by old device', async () => {
  const t = now();
  await seedSecurity('alice', 0);
  const fresh = asUser('alice', { auth_time: t - 5 });
  await assertFails(updateDoc(secRef(fresh, 'alice'), { revokedBefore: t + 100 }));    // future mark would lock out the caller too
  await assertSucceeds(updateDoc(secRef(fresh, 'alice'), { revokedBefore: t - 5 }));
  await assertFails(updateDoc(secRef(fresh, 'alice'), { revokedBefore: t - 100 }));    // backwards
  const stale = asUser('alice', { auth_time: t - 3600 });
  await assertFails(updateDoc(secRef(stale, 'alice'), { revokedBefore: t - 3600 }));   // not recent, and below existing
  await assertFails(updateDoc(secRef(fresh, 'alice'), { revokedBefore: t - 5, extra: 1 }));
  await assertFails(updateDoc(secRef(fresh, 'alice'), { revokedBefore: '5' }));
  await assertFails(deleteDoc(secRef(fresh, 'alice')));
});

test('security document creation is limited to the initial value', async () => {
  const db = asUser('alice');
  await assertFails(setDoc(secRef(db, 'alice'), { revokedBefore: now(), v: 1 }));
  await assertFails(setDoc(secRef(db, 'alice'), { revokedBefore: 0, v: 1, x: 1 }));
  await assertSucceeds(setDoc(secRef(db, 'alice'), { revokedBefore: 0, v: 1 }));
});

test('everything outside the two allowed paths is denied', async () => {
  await seedSecurity('alice');
  const db = asUser('alice');
  await assertFails(setDoc(doc(db, 'users', 'alice'), { x: 1 }));
  await assertFails(setDoc(doc(db, 'users', 'alice', 'other', 'x'), { x: 1 }));
  await assertFails(setDoc(doc(db, 'users', 'alice', 'meta', 'profile'), { x: 1 }));
  await assertFails(setDoc(doc(db, 'public', 'x'), { x: 1 }));
  await assertFails(getDoc(doc(db, 'public', 'x')));
});

test('transfer entries must touch their source lock in the same batch (server-side double-transfer guard)', async () => {
  await seedSecurity('alice');
  const db = asUser('alice');
  const lock = (rev, last) => rec('locks', 'src1', { rev, j: JSON.stringify({ id: 'src1', last }) });
  const xfer = (e, over = {}) => rec('transfers', e, { src: 'src1', ...over });
  // 1. transfer alone (no lock touch) is rejected, as is one without src, and src on a non-transfer
  await assertFails(setDoc(recRef(db, 'alice', 'transfers', 't1'), xfer('t1')));
  await assertFails(setDoc(recRef(db, 'alice', 'transfers', 't1'), rec('transfers', 't1')));
  await assertFails(setDoc(recRef(db, 'alice', 'ticketLots', 'x'), rec('ticketLots', 'x', { src: 'src1' })));
  // 2. first transfer from a source: lock created (rev 1) + entry in one batch
  const b1 = writeBatch(db);
  b1.set(recRef(db, 'alice', 'locks', 'src1'), lock(1, 't1'));
  b1.set(recRef(db, 'alice', 'transfers', 't1'), xfer('t1'));
  await assertSucceeds(b1.commit());
  // 3. second transfer by a device that knows rev 1 -> rev 2
  const b2 = writeBatch(db);
  b2.set(recRef(db, 'alice', 'locks', 'src1'), lock(2, 't2'));
  b2.set(recRef(db, 'alice', 'transfers', 't2'), xfer('t2'));
  await assertSucceeds(b2.commit());
  // 4. a stale device still on rev 1 also writes rev 2 for a different transfer -> rejected, nothing written
  const stale = writeBatch(db);
  stale.set(recRef(db, 'alice', 'locks', 'src1'), lock(2, 't3'));
  stale.set(recRef(db, 'alice', 'transfers', 't3'), xfer('t3'));
  await assertFails(stale.commit());
  assert.equal((await getDoc(recRef(db, 'alice', 'transfers', 't3'))).exists(), false);
  // 5. a transfer claiming a lock that is not part of the write is rejected
  const ghost = writeBatch(db);
  ghost.set(recRef(db, 'alice', 'transfers', 't4'), xfer('t4', { src: 'never-locked' }));
  await assertFails(ghost.commit());
  // 6. reversing a transfer (update) is guarded the same way
  await assertFails(setDoc(recRef(db, 'alice', 'transfers', 't1'), xfer('t1', { rev: 2, j: '{"id":"t1","reversedAt":"x"}' })));
  const rev = writeBatch(db);
  rev.set(recRef(db, 'alice', 'locks', 'src1'), lock(3, 'rev-t1'));
  rev.set(recRef(db, 'alice', 'transfers', 't1'), xfer('t1', { rev: 2, j: '{"id":"t1","reversedAt":"x"}' }));
  await assertSucceeds(rev.commit());
  // 7. another account's lock cannot satisfy the guard
  await seedSecurity('bob'); await seedRecord('bob', 'locks', 'only-bob', { rev: 1 });
  const cross = writeBatch(db);
  cross.set(recRef(db, 'alice', 'transfers', 't5'), xfer('t5', { src: 'only-bob' }));
  await assertFails(cross.commit());
});

test('a transfer tombstone needs no lock and carries no src; encoded source ids work', async () => {
  await seedSecurity('alice');
  const db = asUser('alice');
  const src = 'transfer:abc def';                       // contains ':' and a space -> percent-encoded in ids
  const enc = encodeURIComponent(src);
  const b = writeBatch(db);
  b.set(recRef(db, 'alice', 'locks', enc), rec('locks', enc, { rev: 1 }));
  b.set(recRef(db, 'alice', 'transfers', 't1'), rec('transfers', 't1', { src: enc }));
  await assertSucceeds(b.commit());
  // tombstone alone (no lock bump) succeeds; with src it is refused
  await assertFails(setDoc(recRef(db, 'alice', 'transfers', 't1'), rec('transfers', 't1', { rev: 2, del: true, src: enc })));
  await assertSucceeds(setDoc(recRef(db, 'alice', 'transfers', 't1'), rec('transfers', 't1', { rev: 2, del: true })));
  // and a stale rev cannot resurrect it
  await assertFails(setDoc(recRef(db, 'alice', 'transfers', 't1'), rec('transfers', 't1', { rev: 2, del: false, src: enc })));
});

test('hashed ids (h~ + 64 hex) are accepted as document ids, malformed ones are not', async () => {
  await seedSecurity('alice');
  const db = asUser('alice');
  const e = 'h~' + 'a'.repeat(64);
  await assertSucceeds(setDoc(recRef(db, 'alice', 'events', e), rec('events', e)));
  await assertFails(setDoc(recRef(db, 'alice', 'events', e), rec('events', 'something-else', { rev: 2 })));
});
