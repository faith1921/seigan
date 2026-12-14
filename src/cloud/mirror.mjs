// Thin mirror between the local IndexedDB (what the UI reads and writes) and Cloud Firestore (shared truth).
//
// What the Firebase SDK already does and we do NOT re-implement: offline cache, durable offline write queue,
// reconnects, change notification (onSnapshot / docChanges), batches, server-side rule enforcement.
// What is seigan48-specific and lives here (and nothing else):
//   * codec: IndexedDB rows <-> one Firestore document per business record (codec.mjs)
//   * which side wins when both changed (deletes beat edits, local dirty edits are rebased, the loser is kept in a list)
//   * transfer entries are written together with a rev bump of a per-source lock document (firestore.rules enforces it)
//   * the first-login / account-switch decision (a device never donates another account's data to this one)
//   * transfer integrity: a transfer is only ever submitted on the lock revision it was validated against (see applyRemote)
//
// Direction is fixed: local commit -> flush() -> Firestore; Firestore snapshot (not our own pending write) -> IndexedDB.
// `acked` remembers, per document, the server revision and content hash we last agreed on. A record is "dirty" iff its
// current hash differs from the acked hash. There is no outbox, no version vector and no polling.

import { explode, implode, canonical, recordId, validateRemotePayload, sha256Hex } from './codec.mjs';
import { TICKETLY_STORES, transact, onLocalCommit } from '../storage/indexeddb.mjs';

export const STATE_KEY = 'cloud:v1';
const MAX_BATCH = 100;                 // small commits keep the page responsive while a large first upload runs
const PLAIN_BATCHES_PER_FLUSH = 2;     // the rest follow on the next flush (every ack schedules one), so uploads are paced
const MAX_BATCH_CHARS = 2_500_000;     // stay well below the 10 MiB commit limit
const MAX_TRANSFERS_PER_LOCK = 5;      // rules allow ~20 document accesses per batched write; each transfer costs a few
const ENCODED_KEY_MAX = 200;           // longer (percent-encoded) keys are stored under a SHA-256 id instead of being skipped
const HASHED = 'h~';                    // id prefix of a hashed key (the real key lives in the payload id, and must hash back to the document id)
const FLUSH_DEBOUNCE_MS = 400;
const MAX_CONFLICTS = 2000;
const DELETED = 'deleted';

/** The document-id part for a key: percent-encoded text, or `h~<sha256>` when that would be too long (Japanese ids are 9 bytes/char).
 *  Returns null for keys that cannot be encoded (lone surrogates). The real key always travels inside the payload `id`. */
export function encodedKeyFor(key) {
  let enc;
  try { enc = encodeURIComponent(key); } catch { return null; }
  return enc.length <= ENCODED_KEY_MAX ? enc : HASHED + sha256Hex(key);
}
export const docIdFor = (ns, key) => { const e = encodedKeyFor(key); return e === null ? null : `${ns}:${e}`; };
const encodedKey = encodedKeyFor;

async function sha(text) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 10)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function readAll(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TICKETLY_STORES, 'readonly');
    const stores = {};
    let left = TICKETLY_STORES.length;
    for (const name of TICKETLY_STORES) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => { stores[name] = request.result; if (--left === 0) resolve(stores); };
      request.onerror = () => reject(request.error);
    }
    tx.onabort = () => reject(tx.error || new Error('read aborted'));
  });
}

const revisionOf = stores => {
  const row = (stores.settings || []).find(item => item.key === 'databaseRevision');
  return Number.isSafeInteger(row?.value) ? row.value : 0;
};

const ownerOfStores = stores => {
  const value = (stores.settings || []).find(row => row.key === STATE_KEY)?.value;
  return typeof value?.uid === 'string' ? value.uid : null;
};

const lastUidOfStores = stores => {
  const value = (stores.settings || []).find(row => row.key === LAST_UID_KEY)?.value;
  return typeof value === 'string' ? value : null;
};
const ownerMismatchError = () => Object.assign(new Error('這台裝置上的資料屬於另一個帳號'), { code: 'OWNER_MISMATCH' });
const abortedError = () => Object.assign(new Error('帳號已切換，這次採用已取消'), { code: 'ADOPT_ABORTED' });
/** A lock's `last` is `${transferKey}:${contentHash}` of the newest transfer it was written for. It is OUR write if that exact
 *  record is in this database with that exact content AND it was never acknowledged or received through the server: a transfer that
 *  arrived from another device is in `acked` (applying it records it there), one of ours that an earlier page load handed to the
 *  SDK is not. Without the second condition a rival whose entries were delivered first would pass for us. */
function isOwnLast(last, hashes, acked) {
  const cut = typeof last === 'string' ? last.lastIndexOf(':') : -1;
  if (cut <= 0) return false;
  const key = last.slice(0, cut);
  const docId = docIdFor('transfers', key);
  return docId !== null && !acked[docId] && hashes.get(recordId('transfers', key)) === last.slice(cut + 1);
}

/** Write this mirror's sync state ONLY while this database still belongs to `uid` and the caller is still alive.
 *  Both are decided inside the one IndexedDB transaction that writes (read of the owner row, then the put), so there is no gap in
 *  which another account can take the database over: a late callback of a stopped mirror can never put its old state back. */
export function writeStateIfOwner(db, uid, value, alive = () => true) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings'], 'readwrite');
    const store = tx.objectStore('settings');
    const read = store.get(STATE_KEY);
    let wrote = false;
    read.onsuccess = () => {
      if (alive() && read.result?.value?.uid === uid) { store.put({ key: STATE_KEY, value }); wrote = true; }
    };
    read.onerror = () => reject(read.error);
    tx.oncomplete = () => resolve(wrote);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('write failed'));
  });
}

export function emptyState(uid) {
  return { uid, cursor: null, acked: {}, longKeys: {}, conflicts: [], lastSyncAt: null };
}

/** Forget this browser's sync bookkeeping (signing out of the device). The next sign-in starts with a fresh adoption choice.
 *  `rememberUid` records the account that owned the data in the SAME transaction, so the owner is never unknown in between. */
export function clearState(db, rememberUid = null) {
  return transact(db, ['settings'], null, tx => {
    const settings = tx.objectStore('settings');
    if (rememberUid) settings.put({ key: LAST_UID_KEY, value: rememberUid });
    settings.delete(STATE_KEY);
  });
}

/** A drain reply (possibly from another tab) counts as success only if it is an object with ok === true. */
export const isDrainOk = result => Boolean(result) && typeof result === 'object' && result.ok === true;

/** The account this browser's local data belongs to. The committed sync state is written in the same transaction as the data it
 *  describes, so it wins; the last-account marker covers a signed-out device. null = a device that never synced. */
export const ownerOf = ({ savedUid = null, lastUid = null } = {}) => savedUid || lastUid || null;

/** First-sync decision, no questions asked. A device whose data belongs to ANOTHER account never donates it to this one. */
export function chooseAdoption({ plan, lastUid = null, savedUid = null, uid }) {
  const owner = ownerOf({ savedUid, lastUid });
  if (owner && owner !== uid) return 'replace-local';
  if (plan.remote === 0) return 'upload';
  return plan.local === 0 ? 'replace-local' : 'merge';
}

/** First-sync adoption for `uid`, repeatable: a refusal because another account's adoption committed in between (OWNER_MISMATCH)
 *  decides again from the new owner. Returns the choice taken, or null when nothing was adopted (already attached, or cancelled). */
export async function runAdoption({ mirror, db, uid, shouldAbort = () => false, attempts = 3 }) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (shouldAbort() || !(await mirror.needsAdoption())) return null;
    const plan = await mirror.inspect();
    const choice = chooseAdoption({ plan, lastUid: await loadLastUid(db), savedUid: (await loadState(db))?.uid ?? null, uid });
    if (shouldAbort()) return null;
    try { await mirror.adopt(choice, plan, { shouldAbort }); return choice; }
    catch (error) {
      if (error?.code === 'ADOPT_ABORTED') return null;
      if (error?.code === 'OWNER_MISMATCH' && attempt + 1 < attempts) continue;
      throw error;
    }
  }
  return null;
}

export const LAST_UID_KEY = 'cloud:last-uid';
/** The account this device last synced with: survives sign-out so a different account never inherits this device's data. */
export async function loadLastUid(db) {
  const row = await new Promise((resolve, reject) => {
    const request = db.transaction(['settings'], 'readonly').objectStore('settings').get(LAST_UID_KEY);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return typeof row?.value === 'string' ? row.value : null;
}
export async function saveLastUid(db, uid) {
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['settings'], 'readwrite');
    tx.objectStore('settings').put({ key: LAST_UID_KEY, value: uid });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}

export async function loadState(db) {
  const row = await new Promise((resolve, reject) => {
    const request = db.transaction(['settings'], 'readonly').objectStore('settings').get(STATE_KEY);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const value = row?.value;
  if (!value || typeof value !== 'object' || typeof value.uid !== 'string') return null;
  return { cursor: null, acked: {}, longKeys: {}, conflicts: [], lastSyncAt: null, ...value };
}

/** Decode a Firestore snapshot document. Never trusts cloud data more than a backup file. */
function decode(snapshot) {
  const data = snapshot.data();
  const out = { docId: snapshot.id, ns: data.ns, rev: data.rev, del: data.del === true, ua: data.ua, bad: null, key: null, payload: null };
  try {
    if (typeof data.e === 'string' && data.e.startsWith(HASHED)) {
      // hashed id: the real key is the payload id, and must hash back to this very document id (no spoofed collisions)
      const parsed = JSON.parse(data.j);
      out.key = typeof parsed?.id === 'string' ? parsed.id : '';
      if (docIdFor(out.ns, out.key) !== snapshot.id) out.bad = 'key-mismatch';
      else if (out.ns === 'locks') { out.last = typeof parsed?.last === 'string' ? parsed.last : null; return out; }
      else if (!out.del) { out.payload = parsed; out.bad = validateRemotePayload(out.ns, out.key, parsed); }
      return out;
    }
    out.key = decodeURIComponent(data.e);
    if (out.ns === 'locks') { try { const last = JSON.parse(data.j)?.last; out.last = typeof last === 'string' ? last : null; } catch { out.last = null; } return out; }
    if (!out.del) {
      out.payload = JSON.parse(data.j);
      out.bad = validateRemotePayload(out.ns, out.key, out.payload);
    } else if (!out.key) out.bad = 'bad-key';
  } catch {
    out.bad = 'undecodable';
  }
  return out;
}

const maxUa = (current, ua) => {
  if (!ua || typeof ua.seconds !== 'number') return current;
  if (!current || ua.seconds > current.s || (ua.seconds === current.s && ua.nanoseconds > current.n)) return { s: ua.seconds, n: ua.nanoseconds };
  return current;
};

const isRejection = error => ['permission-denied', 'failed-precondition', 'aborted', 'invalid-argument', 'already-exists'].includes(error?.code);

/**
 * @param fs   the Firestore functions used: collection, doc, query, where, onSnapshot, writeBatch, serverTimestamp,
 *             Timestamp, getDocs, getDoc, getDocFromServer, getCountFromServer, setDoc
 */
export function createMirror({ db, fs, firestore, uid, onStatus = () => {}, onRemoteApplied = () => {}, onTransfersDropped = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const col = fs.collection(firestore, 'users', uid, 'records');
  const refOf = docId => fs.doc(firestore, 'users', uid, 'records', docId);
  const securityRef = fs.doc(firestore, 'users', uid, 'meta', 'security');

  let state = emptyState(uid);
  let queue = Promise.resolve();
  let unsubscribe = null;
  let unhook = null;
  let timer = null;
  let stopped = true;
  let started = false;
  let applying = false;
  let unsyncable = 0;
  let auditDone = false;
  let pending = 0;               // ops handed to the SDK and not yet acknowledged by the server
  const docInflight = new Map(); // docId -> {rev, hash}: at most ONE write per document is in flight, so revs never collide with ourselves
  let offline = false;
  let phase = 'off';
  let lastError = null;
  let serverSeen = false;      // a snapshot that really came from the server arrived since the listener (re)started
  let listenerFailed = false;  // the listener reported an error (permission-denied, network, ...) and has not recovered
  const refused = new Set();   // `${docId}@${hash}` the server refused for a reason that is not a lost race: kept locally, never resubmitted unchanged
  let rejectedCount = 0;       // how many local records are currently in `refused` (any > 0 means "not synced", never "synced")
  let lifecycle = 0;           // bumped by stop(): a start() that was already waiting must not bring a stopped mirror back
  let ownerChanged = false;    // another account took over this browser's database: this mirror must not upload or apply anything

  const serial = fn => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
  const metrics = { docsReceived: 0, docsWritten: 0 };   // what the listener delivered / what we sent: the billable unit (reads, writes)
  const idle = () => (rejectedCount || ownerChanged ? 'error' : pending ? 'pending' : offline ? 'offline' : 'synced');
  const status = () => ({ phase, pending, conflicts: state.conflicts.length, unsyncable, rejected: rejectedCount, lastSyncAt: state.lastSyncAt, offline, error: lastError, metrics: { ...metrics } });
  /** A job (callback, timer, queued task) belongs to the start() it was created in: after stop() it must neither write nor report. */
  const liveAt = life => life === lifecycle && !stopped;
  const stoppedError = () => Object.assign(new Error('mirror stopped'), { code: 'MIRROR_STOPPED' });
  const emit = next => { if (stopped && next !== 'off') return; if (next) phase = next; try { onStatus(status()); } catch { /* UI errors never affect sync */ } };

  async function localIndex() {
    const stores = await readAll(db);
    const records = explode(stores);
    const hashes = new Map();
    await Promise.all([...records].map(async ([id, rec]) => { hashes.set(id, await sha(canonical(rec.payload))); }));
    return { stores, records, hashes };
  }

  const ackedHash = docId => state.acked[docId]?.[1] ?? DELETED;

  /** Apply remote documents to IndexedDB (and the sync state) in one local transaction. */
  async function applyRemote(changes, { replaceLocal = false, forceRemote = false, keepLocal = false, rollbackTransfers = new Set(), cursorUa = null,
    adopting = false, dropStale = true, staleLocks = new Set(), shouldAbort = null, live = () => !stopped } = {}) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (shouldAbort?.()) throw abortedError();
      if (!adopting && !live()) throw stoppedError();
      const { stores, records, hashes } = await localIndex();
      // The owner is judged on the SAME read that the commit below is bound to (the transaction fails with REVISION_CONFLICT if any
      // other write - e.g. an overlapping adoption of another account - committed since, and the loop reads again).
      if (adopting) {
        // adopting may change the owner, but never donate another account's data: only a full replacement is allowed then
        const owner = ownerOf({ savedUid: ownerOfStores(stores), lastUid: lastUidOfStores(stores) });
        if (owner && owner !== uid && !replaceLocal) throw ownerMismatchError();
      } else if (ownerOfStores(stores) !== uid) throw ownerMismatchError();   // cloud documents of THIS account never enter another account's database
      const revision = revisionOf(stores);
      const lockAdvanced = new Set(staleLocks);   // source locks that a rival moved past what our unsent transfers were validated against
      const rejectedTransfers = [];
      const desired = replaceLocal ? new Map() : new Map(records);
      const acked = { ...state.acked };
      const longKeys = { ...state.longKeys };
      const conflicts = [...state.conflicts];
      let cursor = state.cursor;
      const stash = (kind, id, local, remote) => conflicts.unshift({ at: new Date().toISOString(), kind, id, local, remote });
      for (const change of changes) {
        cursor = maxUa(cursor, change.ua);
        if (change.bad) { stash('invalid-remote', change.docId, null, change.bad); continue; }
        const known = acked[change.docId];
        if (!forceRemote && !replaceLocal && known && known[0] >= change.rev) continue;
        // Lottery drafts are device-local. Old (or manually saved) cloud draft documents are only remembered here, so the audit
        // count stays right and they are never applied to this device nor deleted by it ('-' is skipped by the delete scan).
        if (change.ns === 'lotteryDrafts') { acked[change.docId] = [change.rev, '-']; continue; }
        if (change.ns === 'locks') {
          const own = docInflight.get(change.docId);
          // The snapshot of OUR OWN lock write: either a batch of this page load that is still in flight, or one that an earlier page
          // load handed to the SDK (recognised by the transfer it was written for: same key AND same content as our local record).
          const ourEcho = (own && own.rev === change.rev && own.last === change.last) || isOwnLast(change.last, hashes, state.acked);
          if (dropStale && !ourEcho && (!known || known[0] < change.rev)) lockAdvanced.add(change.docId);
          acked[change.docId] = [change.rev, '-'];
          continue;
        }
        const id = recordId(change.ns, change.key);
        if (change.docId.includes(`:${HASHED}`)) longKeys[change.docId] = change.key;
        if (keepLocal && change.del) { acked[change.docId] = [change.rev, DELETED]; continue; }   // empty cloud: old tombstones never delete local data
        const local = records.get(id);
        const localHash = local ? hashes.get(id) : DELETED;
        const baseHash = known ? known[1] : DELETED;
        const dirty = !replaceLocal && localHash !== baseHash;
        const remoteHash = change.del ? DELETED : await sha(canonical(change.payload));
        const mine = docInflight.get(change.docId);
        if (mine && mine.rev === change.rev && mine.hash === remoteHash) continue;   // echo of our own write; ackOps records it
        if (rollbackTransfers.has(change.docId)) {
          // the server refused our transfer: take the server's view of this entry (usually "does not exist")
          stash('transfer-rejected', change.docId, local?.payload ?? null, change.del ? null : change.payload);
          if (local && (change.del || localHash !== remoteHash)) rejectedTransfers.push(change.key);
        } else if (dirty && localHash !== remoteHash) {
          // Both sides changed: the cloud always wins (owner decision). The local edit is dropped, no conflict list kept.
          stash('local-lost', change.docId, local?.payload ?? null, change.del ? null : change.payload);
        }
        if (change.del) desired.delete(id); else desired.set(id, { ns: change.ns, key: change.key, payload: change.payload });
        acked[change.docId] = [change.rev, remoteHash];
      }
      // A transfer that has never reached the server was checked against the holdings as they were BEFORE the rival's transfer
      // arrived. The server would accept it on the new lock revision, so we never offer it: it is removed here, atomically with the
      // data that explains why, and reported. Edits of acknowledged transfers (reversals) are not affected: they rebase.
      if (lockAdvanced.size && !replaceLocal) {
        const provided = new Set(changes.map(change => change.docId));
        for (const [id, record] of records) {
          if (record.ns !== 'transfers' || typeof record.payload?.sourceLotId !== 'string' || !record.payload.sourceLotId) continue;
          const docId = docIdFor('transfers', record.key);
          const lockId = docIdFor('locks', record.payload.sourceLotId);
          if (!docId || !lockId || !lockAdvanced.has(lockId) || provided.has(docId) || docInflight.has(docId)) continue;
          if (acked[docId] && acked[docId][1] !== DELETED) continue;
          desired.delete(id); rejectedTransfers.push(record.key);
        }
      }
      const { puts, deletes } = implode(stores, desired);
      const next = { ...state, acked, longKeys, conflicts: [], cursor: cursorUa ?? cursor, lastSyncAt: new Date().toISOString() };
      const touched = [...new Set([...Object.keys(puts), ...Object.keys(deletes)])].filter(name => name !== 'settings');
      applying = true;
      try {
        // Nothing but sync bookkeeping (cursor / acknowledged revisions) changed: that is not a change of the user's data, so it must
        // not move the database revision. A bumped revision made every open screen stale and the next save hit REVISION_CONFLICT.
        if (!adopting && !Object.keys(puts).length && !Object.keys(deletes).length && !rejectedTransfers.length) {
          if (shouldAbort?.()) throw abortedError();
          if (!live()) throw stoppedError();
          const wrote = await writeStateIfOwner(db, uid, next, live);
          if (!wrote) throw (live() ? ownerMismatchError() : stoppedError());
          state = next;
          return;
        }
        await transact(db, touched.length ? touched : ['settings'], revision, tx => {
          if (shouldAbort?.()) throw abortedError();   // checked INSIDE the transaction: a cancelled adoption commits nothing
          if (!adopting && !live()) throw stoppedError();   // ... and a stopped mirror's late apply commits nothing either
          for (const [store, rows] of Object.entries(puts)) for (const row of rows) tx.objectStore(store).put(row);
          for (const [store, keys] of Object.entries(deletes)) for (const key of keys) tx.objectStore(store).delete(key);
          tx.objectStore('settings').put({ key: STATE_KEY, value: next });
          // The owner marker is committed WITH the data it describes: there is no durable state "data of B, marker still A".
          if (adopting) tx.objectStore('settings').put({ key: LAST_UID_KEY, value: uid });
        });
        state = next;
        if (rejectedTransfers.length) { try { onTransfersDropped([...new Set(rejectedTransfers)]); } catch { /* UI must not break sync */ } }
        if (Object.keys(puts).length || Object.keys(deletes).length) { try { onRemoteApplied(); } catch { /* UI refresh must not break sync */ } }
        return;
      } catch (error) {
        if (error?.code !== 'REVISION_CONFLICT') throw error;
      } finally {
        applying = false;
      }
    }
    throw new Error('本機資料持續變動，無法套用雲端更新，稍後會自動重試');
  }

  /** The rules deny everything until users/{uid}/meta/security exists (fail closed), so create it first. */
  async function ensureSecurity() {
    const snapshot = await fs.getDoc(securityRef);
    if (!snapshot.exists()) await fs.setDoc(securityRef, { revokedBefore: 0, v: 1 });
  }

  const saveState = (life = lifecycle) => writeStateIfOwner(db, uid, state, () => liveAt(life)).then(wrote => {
    // still alive but the stored sync state no longer names this account: another account took the database over - stop writing
    if (!wrote && liveAt(life)) { ownerChanged = true; lastError = 'account-changed'; emit('error'); }
    return wrote;
  });
  let queuedOps = 0;   // differences found by the last flush that were not handed to the SDK yet (paced uploads, lock-group overflow)


  /** Push local changes. Nothing here waits for the server: the SDK queues writes durably and acks arrive via promises. */
  async function flushNow() {
    note('flush', offline, stopped, started);
    if (stopped || !started) return;
    const life = lifecycle;
    const { stores, records, hashes } = await localIndex();
    if (!liveAt(life) || !started) return;   // stopped while reading: submit nothing
    // Fail closed: if another account has taken over this browser's database, nothing in it may go to this account's cloud.
    if (ownerOfStores(stores) !== uid) { ownerChanged = true; lastError = 'account-changed'; emit('error'); return; }
    const ops = [];
    let skipped = 0;
    let refusedNow = 0;
    for (const [id, rec] of records) {
      const docId = docIdFor(rec.ns, rec.key);
      if (docId === null) { skipped += 1; continue; }
      if (docId.slice(rec.ns.length + 1).startsWith(HASHED) && state.longKeys[docId] !== rec.key) state.longKeys[docId] = rec.key;
      const hash = hashes.get(id);
      const known = state.acked[docId];
      if (known && known[1] === hash) continue;
      if (docInflight.has(docId)) continue;            // one write per document at a time; the ack re-triggers a flush
      if (refused.has(`${docId}@${hash}`)) { refusedNow += 1; continue; }   // refused as it is: waits for an edit, not a retry loop
      ops.push({ docId, ns: rec.ns, key: rec.key, payload: rec.payload, hash, rev: (known ? known[0] : 0) + 1, del: false });
    }
    unsyncable = skipped;
    for (const [docId, [rev, hash]] of Object.entries(state.acked)) {
      if (hash === DELETED || hash === '-' || docId.startsWith('locks:')) continue;
      const sep = docId.indexOf(':');
      const ns = docId.slice(0, sep);
      const encoded = docId.slice(sep + 1);
      if (ns === 'lotteryDrafts') continue;   // device-local now: documents acknowledged before that are left alone, not tombstoned
      const key = encoded.startsWith(HASHED) ? state.longKeys[docId] : decodeURIComponent(encoded);
      if (typeof key !== 'string') continue;
      if (records.has(recordId(ns, key)) || docInflight.has(docId)) continue;
      if (refused.has(`${docId}@${DELETED}`)) { refusedNow += 1; continue; }
      ops.push({ docId, ns, key, payload: { id: key }, hash: DELETED, rev: rev + 1, del: true });
    }
    // No mass-delete guard (owner's explicit decision): deletes sync like any other edit.
    queuedOps = 0;
    rejectedCount = refusedNow;
    if (!ops.length) { if (refusedNow) lastError = lastError || 'rejected'; emit(idle()); return; }
    const totalOps = ops.length;

    // A unit is an indivisible set of writes: a transfer entry travels with a bump of its source lock (firestore.rules
    // rejects a transfer without it); every other record is a unit of one. Units are what we can retry independently.
    const lockGroups = new Map();
    const units = [];
    for (const op of ops) {
      if (op.ns === 'transfers' && !op.del && typeof op.payload.sourceLotId === 'string' && op.payload.sourceLotId) {
        const lockId = docIdFor('locks', op.payload.sourceLotId);
        // One batch per lock at a time: a second batch on the same lock revision can only lose against the first one, and the
        // loser would then look like a refused transfer. It waits for the acknowledgement (which schedules the next flush).
        if (docInflight.has(lockId)) continue;
        if (!lockGroups.has(lockId)) lockGroups.set(lockId, { src: op.payload.sourceLotId, ops: [] });
        const group = lockGroups.get(lockId);
        if (group.ops.length < MAX_TRANSFERS_PER_LOCK) group.ops.push(op);   // the rest follow on the next flush
      } else units.push({ lock: false, writes: [op], ops: [op] });
    }
    const batches = [];
    for (const [lockId, group] of lockGroups) {
      const known = state.acked[lockId];
      const lockOp = { docId: lockId, ns: 'locks', key: group.src, hash: '-', rev: (known ? known[0] : 0) + 1, lock: true,
        lastTransfer: group.ops.map(op => `${op.key}:${op.hash}`).sort().pop() };
      batches.push({ units: [{ lock: true }], writes: [lockOp, ...group.ops.map(op => ({ ...op, src: group.src }))], ops: [lockOp, ...group.ops] });
    }
    let current = null; let chars = 0;
    for (const unit of units) {
      const size = canonical(unit.writes[0].payload).length;
      if (!current || current.writes.length + 1 > MAX_BATCH || chars + size > MAX_BATCH_CHARS) { current = { units: [], writes: [], ops: [] }; batches.push(current); chars = 0; }
      current.units.push(unit); current.writes.push(...unit.writes); current.ops.push(...unit.ops); chars += size;
    }
    const lockBatches = batches.filter(batch => batch.units[0]?.lock).length;
    let handed = 0;
    for (const batch of batches.slice(0, lockBatches + PLAIN_BATCHES_PER_FLUSH)) { handed += batch.ops.filter(op => !op.lock).length; submit(batch); }
    queuedOps = Math.max(0, totalOps - handed);
  }

  const trace = [];
  const note = (...a) => { trace.push([Date.now() % 100000, ...a]); if (trace.length > 60) trace.shift(); };
  function submit(batch) {
    note('submit', offline, batch.writes.map(w => `${w.docId}@${w.rev}`).join(','));
    const wb = fs.writeBatch(firestore);
    for (const w of batch.writes) {
      const base = { ns: w.ns, e: encodedKey(w.key), rev: w.rev, ua: fs.serverTimestamp(), v: 1 };
      if (w.lock) wb.set(refOf(w.docId), { ...base, j: canonical({ id: w.key, last: w.lastTransfer }), del: false });
      else wb.set(refOf(w.docId), { ...base, j: canonical(w.payload), del: w.del, ...(w.src ? { src: encodedKey(w.src) } : {}) });
    }
    for (const op of batch.ops) docInflight.set(op.docId, { rev: op.rev, hash: op.hash, last: op.lastTransfer });
    pending += batch.ops.length;
    metrics.docsWritten += batch.writes.length;
    emit('pending');
    const life = lifecycle;   // the callbacks below belong to THIS start(): after stop() they may clear bookkeeping but never write
    wb.commit().then(
      () => serial(() => ackOps(batch.ops, life)).catch(() => {}),
      error => serial(() => rejectBatch(batch, error, life)).catch(() => {}));
  }

  async function ackOps(ops, life) {
    for (const op of ops) docInflight.delete(op.docId);
    pending = Math.max(0, pending - ops.length);
    if (!liveAt(life)) return;                         // the mirror was stopped: the server has the write, nothing of ours is saved or shown
    for (const op of ops) {
      const known = state.acked[op.docId];
      if (!known || known[0] < op.rev) state.acked[op.docId] = [op.rev, op.hash];   // unless a snapshot already moved it further
    }
    state.lastSyncAt = new Date().toISOString();
    await saveState(life);
    if (!liveAt(life)) return;
    emit(idle());
    scheduleFlush(0);                                  // edits made while this write was in flight, deferred transfers, ...
  }

  /** The server refused a batch. Retry its units one by one so a single bad record cannot revert its neighbours; only a
   *  unit that is refused on its own is reconciled with the server. And only when the server answers: a refusal caused by
   *  a revoked session or an outage must never touch local data. */
  async function rejectBatch(batch, error, life) {
    note('reject', error?.code, batch.ops.map(o => o.docId).join(','));
    for (const op of batch.ops) docInflight.delete(op.docId);
    pending = Math.max(0, pending - batch.ops.length);
    if (!liveAt(life)) return;
    if (!isRejection(error)) { lastError = error?.code || String(error); emit('error'); return; }
    if (batch.units.length > 1) {
      for (const unit of batch.units) submit({ units: [unit], writes: unit.writes, ops: unit.ops });
      return;
    }
    await reconcileRefused(batch.ops, error, life);
  }

  async function reconcileRefused(ops, error, life) {
    const authoritative = [];
    try {
      for (const op of ops) {
        const snapshot = await fs.getDocFromServer(refOf(op.docId));
        authoritative.push(snapshot.exists() ? decode(snapshot) : { docId: op.docId, ns: op.ns, key: op.key, rev: 0, del: true, ua: null, bad: null, payload: null, missing: true });
      }
    } catch (readError) {
      if (!liveAt(life)) return;
      lastError = readError?.code || 'blocked';
      emit('blocked');
      return;
    }
    if (!liveAt(life)) return;   // stopped while waiting for the server: whatever this account's refusal meant, it no longer concerns this database
    const lockIdOf = op => (op.ns === 'transfers' && !op.del && typeof op.payload?.sourceLotId === 'string' ? docIdFor('locks', op.payload.sourceLotId) : null);
    // Was the refusal a LOST RACE? Only then is the transfer really not valid any more. A lock the server already holds at (or past)
    // the revision we tried means somebody else got there first - unless the winner is one of OUR OWN earlier writes (the same page
    // reloaded while the SDK still held an older batch), which is recognised by the transfer the lock was written for.
    const { hashes } = await localIndex();
    if (!liveAt(life)) return;
    const ownWinner = lock => isOwnLast(lock.last, hashes, state.acked);
    const contended = new Set();
    const ownLocks = new Set();    // the lock was taken by an earlier write of OURS: what is still missing is simply sent again on the next revision
    for (const op of ops) {
      if (!op.lock) continue;
      const server = authoritative.find(item => item.docId === op.docId);
      if (!server || server.missing || server.rev < op.rev) continue;
      if (ownWinner(server)) ownLocks.add(op.docId); else contended.add(op.docId);
    }
    const rollback = new Set(ops.filter(op => contended.has(lockIdOf(op))).map(op => op.docId));
    // Anything else the server refused (payload rules, revoked session, ...) is NOT evidence that the record should disappear:
    // the local copy is kept, marked refused (never resubmitted unchanged) and reported.
    const retryOwn = new Set(ops.filter(op => ownLocks.has(lockIdOf(op))).map(op => op.docId));
    const unexplained = authoritative.filter(change => change.missing && change.ns !== 'locks' && !rollback.has(change.docId) && !retryOwn.has(change.docId));
    for (const change of unexplained) { const op = ops.find(item => item.docId === change.docId); if (op) refused.add(`${op.docId}@${op.hash}`); }
    if (unexplained.length) { rejectedCount = Math.max(rejectedCount, unexplained.length); lastError = `rejected:${error?.code}`; emit('error'); }
    const changes = authoritative.filter(change => change.ns !== 'locks' && !(change.missing && !rollback.has(change.docId))).map(change => (
      change.missing ? { ...change, del: true, rev: (state.acked[change.docId]?.[0] ?? 0) } : change));
    // A contended lock is NOT learned here: its transfer entries arrive with it through the listener, in one snapshot. Learning the
    // lock alone would let a new transfer pass the preflight against holdings that do not yet contain the rival's transfer.
    const lockChanges = authoritative.filter(change => change.ns === 'locks' && !change.missing && !contended.has(change.docId));
    await applyRemote([...changes, ...lockChanges], { forceRemote: true, rollbackTransfers: rollback, staleLocks: contended, live: () => liveAt(life) });
    if (!unexplained.length) emit(idle());
    if (retryOwn.size) scheduleFlush(0);
  }

  function scheduleFlush(delay = FLUSH_DEBOUNCE_MS) {
    if (stopped) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; serial(flushNow).catch(error => { lastError = error?.code || error?.message; emit('error'); }); }, delay);
  }

  /** Apply remote changes; if the local database keeps changing underneath us, try again later instead of dropping them. */
  function applyWithRetry(changes, attempt = 0, life = lifecycle) {
    return serial(() => (liveAt(life) ? applyRemote(changes, { live: () => liveAt(life) }) : undefined)).then(() => { if (liveAt(life)) { emit(idle()); scheduleFlush(); } }, error => {
      if (error?.code === 'MIRROR_STOPPED' || !liveAt(life)) return;   // a stopped mirror neither retries nor reports
      lastError = error?.code || error?.message;
      if (error?.code === 'OWNER_MISMATCH') { ownerChanged = true; emit('error'); return; }   // never retried: this mirror no longer owns the database
      if (attempt < 5) setTimer(() => { if (liveAt(life)) applyWithRetry(changes, attempt + 1, life); }, 2000 * (attempt + 1));
      else emit('error');
    });
  }

  function listen() {
    if (unsubscribe) unsubscribe();
    serverSeen = false; listenerFailed = false;
    const filters = state.cursor ? [fs.where('ua', '>', new fs.Timestamp(state.cursor.s, state.cursor.n))] : [];
    const q = fs.query(col, ...filters);
    const life = lifecycle;
    unsubscribe = fs.onSnapshot(q, { includeMetadataChanges: true }, snapshot => {
      if (!liveAt(life)) return;   // a snapshot that was already on its way when stop() ran
      const fromCache = snapshot.metadata.fromCache;
      if (!fromCache) { serverSeen = true; listenerFailed = false; }
      if (offline !== fromCache) { offline = fromCache; emit(idle()); }
      if (!fromCache && !auditDone) { auditDone = true; setTimer(() => { auditOnce(life).catch(() => {}); }, 1500); }
      const changes = [];
      let cursor = state.cursor;
      for (const change of snapshot.docChanges()) {
        if (change.type === 'removed' || change.doc.metadata.hasPendingWrites) continue;
        if (!change.doc.metadata.fromCache) metrics.docsReceived += 1;
        const decoded = decode(change.doc);
        cursor = maxUa(cursor, decoded.ua);
        changes.push(decoded);
      }
      if (!changes.length && cursor === state.cursor) return;
      if (changes.length) { applyWithRetry(changes, 0, life); return; }
      serial(async () => { if (!liveAt(life)) return; state.cursor = cursor; await saveState(life); }).catch(() => {});
    }, error => {
      if (!liveAt(life)) return;
      listenerFailed = true; serverSeen = false;
      lastError = error?.code || String(error);
      emit(error?.code === 'permission-denied' ? 'blocked' : 'error');
      if (error?.code !== 'permission-denied') setTimer(() => { if (liveAt(life)) listen(); }, 5000);   // a dead listener must not stay dead
    });
  }

  /** Once per session: the number of documents on the server must match what we know about. A mismatch means we missed
   *  documents (or rules refused some): re-read from scratch once. Costs 1 read per 1000 index entries. */
  async function auditOnce(life = lifecycle) {
    if (!liveAt(life) || offline) return;
    const count = (await fs.getCountFromServer(col)).data().count;
    if (!liveAt(life)) return;                         // stopped while counting: no state write, no new listener
    const known = Object.keys(state.acked).length;
    if (count === known) return;
    if (state.cursor) { await serial(async () => { if (!liveAt(life)) return; state.cursor = null; await saveState(life); }); if (liveAt(life)) listen(); }
    else { lastError = `audit-mismatch:${count}/${known}`; emit(); }
  }

  return {
    status,
    get state() { return state; },

    /** Look at both sides without changing anything. Reads the whole remote set once (the unavoidable first download). */
    /** True when this device has no saved sync agreement with this account (first login or account switch). */
    async needsAdoption() { const saved = await loadState(db); return !saved || saved.uid !== uid; },

    async inspect() {
      await ensureSecurity();
      const snapshot = await fs.getDocs(col);
      const remote = snapshot.docs.map(decode);
      const { records, hashes } = await localIndex();
      const remoteById = new Map();
      for (const item of remote) if (item.ns !== 'locks' && !item.bad) remoteById.set(recordId(item.ns, item.key), item);
      let onlyLocal = 0; let same = 0; let different = 0; let onlyRemote = 0; let remoteDeleted = 0;
      for (const [id] of records) {
        const r = remoteById.get(id);
        if (!r) onlyLocal += 1;
        else if (r.del) remoteDeleted += 1;
        else if (await sha(canonical(r.payload)) === hashes.get(id)) same += 1; else different += 1;
      }
      for (const [id, r] of remoteById) if (!records.has(id) && !r.del) onlyRemote += 1;
      const remoteLive = [...remoteById.values()].filter(r => !r.del).length;
      return { local: records.size, remote: remoteLive, onlyLocal, onlyRemote, same, different, remoteDeleted, remoteDocs: remote };
    },

    /** Adopt an account for the first time on this device. choice: 'upload' | 'merge' | 'replace-local'. */
    async adopt(choice, inspected, { shouldAbort = null } = {}) {
      if (!['upload', 'merge', 'replace-local'].includes(choice)) throw new TypeError('unknown choice');
      await ensureSecurity();
      return serial(async () => {
        // Defence in depth behind chooseAdoption(): data that belongs to another account is only ever REPLACED, never uploaded or merged.
        const owner = ownerOf({ savedUid: (await loadState(db))?.uid ?? null, lastUid: await loadLastUid(db) });
        if (owner && owner !== uid && choice !== 'replace-local') throw ownerMismatchError();
        if (shouldAbort?.()) throw abortedError();
        state = emptyState(uid);
        const docs = inspected?.remoteDocs || (await fs.getDocs(col)).docs.map(decode);
        let cursor = null;
        for (const d of docs) cursor = maxUa(cursor, d.ua);
        const changes = docs.filter(d => !d.bad || d.ns === 'locks');
        if (choice === 'upload' && changes.some(d => d.ns !== 'locks' && !d.del)) throw new Error('雲端已有資料，請選擇合併或以雲端取代本機');
        // data, sync state and the owner marker commit in ONE IndexedDB transaction (adopting: true); a failure commits none of them
        await applyRemote(changes, { replaceLocal: choice === 'replace-local', forceRemote: choice === 'merge', keepLocal: choice === 'upload', cursorUa: cursor, adopting: true, dropStale: false, shouldAbort });
      });
    },

    async start() {
      const life = lifecycle;
      const saved = await loadState(db);
      if (life !== lifecycle) return;
      if (!saved || saved.uid !== uid) throw Object.assign(new Error('此裝置尚未選擇如何與這個帳號同步'), { code: 'ADOPT_REQUIRED' });
      state = saved;
      stopped = false; ownerChanged = false; refused.clear(); rejectedCount = 0;
      await ensureSecurity();
      if (life !== lifecycle) return;   // stop() ran while start() was waiting for the network: the account changed, do not come back to life
      started = true;
      // Every commit schedules a diff, including our own remote applies (their diff is empty): ignoring commits while
      // applying would drop a user's edit that lands in that window.
      unhook = onLocalCommit(detail => { if (detail.db === db) scheduleFlush(); });
      listen();
      scheduleFlush(0);
      emit('syncing');
    },

    /** Count audit: the number of documents on the server must equal what we know about. Costs 1 read per 1000 entries. */
    async audit() {
      const count = (await fs.getCountFromServer(col)).data().count;
      const known = Object.keys(state.acked).length;
      return { server: count, known, ok: count === known };
    },

    flush: () => serial(flushNow),
    /** Resolves {ok:true} only when IndexedDB and the cloud agree: nothing is queued, nothing is waiting for an ack, and a fresh
     *  diff finds no difference. Any other outcome (offline, timeout, stopped, error) is {ok:false}: never "probably synced". */
    async drain(timeoutMs = 20_000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        if (stopped || !started) return { ok: false, reason: 'not-running', pending, queued: queuedOps };
        try { await serial(flushNow); } catch { return { ok: false, reason: 'error', pending, queued: queuedOps }; }
        if (unsyncable > 0) return { ok: false, reason: 'unsyncable', unsyncable, pending, queued: queuedOps };   // local data that can never be uploaded
        if (ownerChanged) return { ok: false, reason: 'account-changed', pending, queued: queuedOps };
        if (rejectedCount > 0) return { ok: false, reason: 'rejected', rejected: rejectedCount, pending, queued: queuedOps };   // refused by the server and kept
        if (phase === 'blocked' || phase === 'error' || listenerFailed) return { ok: false, reason: listenerFailed ? 'listener-error' : phase, pending, queued: queuedOps };
        if (pending === 0 && queuedOps === 0 && !offline && serverSeen) return { ok: true, pending: 0, queued: 0 };
        if (Date.now() >= end) return { ok: false, reason: offline ? 'offline' : (!serverSeen ? 'no-server-snapshot' : 'timeout'), pending, queued: queuedOps };
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    },
    trace,
    /** A local commit happened in another tab of this browser: re-check what needs pushing. */
    kick: () => scheduleFlush(),
    /** Re-create the listener (e.g. after an auth token refresh following an error). */
    restart: () => { if (started && !stopped) { refused.clear(); listen(); scheduleFlush(0); } },

    /** Preflight for transfers: must be online, fully synced and every source lock must still be at the revision we know.
     *  One server read per DISTINCT source, all in parallel (a WithLIVE reconcile with many transfers is one round trip, not N). */
    async assertTransfersSafe(sourceLotIds) {
      const sources = [...new Set((sourceLotIds || []).filter(id => typeof id === 'string' && id))];
      if (!sources.length) return;
      if (!started) throw Object.assign(new Error('同步由另一個分頁負責，請在該分頁進行轉券，或關閉其他分頁後重試'), { code: 'TRANSFER_NOT_LEADER' });
      const offlineError = () => Object.assign(new Error('轉券需要連線並完成同步後才能進行，請稍後再試'), { code: 'TRANSFER_OFFLINE' });
      if (offline || pending > 0 || queuedOps > 0 || rejectedCount > 0 || ownerChanged || listenerFailed || phase === 'blocked' || phase === 'error') throw offlineError();
      const reads = await Promise.all(sources.map(async source => {
        const lockId = docIdFor('locks', source);
        if (lockId === null) return null;
        const snapshot = await fs.getDocFromServer(refOf(lockId)).catch(() => { throw offlineError(); });
        return { lockId, serverRev: snapshot.exists() ? snapshot.data().rev : 0 };
      }));
      for (const read of reads) {
        if (read && read.serverRev !== (state.acked[read.lockId]?.[0] ?? 0)) {
          // Not learned here: the rival's transfer entries arrive together with its lock through the listener.
          throw Object.assign(new Error('這筆券剛被其他裝置轉出，資料同步中，請稍後再試'), { code: 'TRANSFER_STALE' });
        }
      }
    },
    assertTransferSafe(sourceLotId) { return this.assertTransfersSafe([sourceLotId]); },

    stop() {
      lifecycle += 1;
      stopped = true;
      started = false;
      if (timer) clearTimer(timer);
      if (unsubscribe) unsubscribe();
      if (unhook) unhook();
      unsubscribe = unhook = null;
      emit('off');
    },
  };
}
