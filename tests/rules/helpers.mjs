// Shared helpers for the emulator tests: two "devices" = two fake IndexedDB databases + two Firestore clients.
// Every test file uses its OWN emulator projectId, so a file's clearFirestore() can never wipe another file's data.
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { createFakeIndexedDB } from '../fake-idb.mjs';
import { openTicketlyDb, transact } from '../../src/storage/indexeddb.mjs';
import { createMirror } from '../../src/cloud/mirror.mjs';

export { fs };
export const now = () => Math.floor(Date.now() / 1000);
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function makeEnv(projectId) {
  return initializeTestEnvironment({ projectId, firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
}

/** hold:true parks the mirror's timers (flush debounce, retries) until release(): lets a test decide WHEN a flush happens. */
export async function makeDevice(env, uid = 'alice', { hold = false, onTransfersDropped, onRemoteApplied, dbWrap, fsPatch = {} } = {}) {
  const raw = await openTicketlyDb(createFakeIndexedDB());
  const db = dbWrap ? dbWrap(raw) : raw;
  const firestore = env.authenticatedContext(uid, { auth_time: now() }).firestore();
  const reads = { getDocFromServer: 0 };
  const counted = { ...fs, getDocFromServer: (...args) => { reads.getDocFromServer += 1; return fs.getDocFromServer(...args); }, ...fsPatch };
  const held = [];
  const dev = { db, raw, firestore, uid, reads, held, holding: hold, remoteApplied: 0, dropped: [] };
  const setTimer = (fn, ms) => (dev.holding ? (held.push(fn), 0) : setTimeout(fn, ms));
  dev.mirror = createMirror({
    db, fs: counted, firestore, uid, setTimer,
    onRemoteApplied: () => { dev.remoteApplied += 1; onRemoteApplied?.(); },
    onTransfersDropped: ids => { dev.dropped.push(...ids); onTransfersDropped?.(ids); },
  });
  created.push(dev.mirror);
  dev.release = () => { dev.holding = false; for (const fn of held.splice(0)) fn(); };
  return dev;
}

export const lot = (id, owned = 2, extra = {}) => ({ id, eventId: 'e1', memberId: 'm1', part: 1, ownedQuantity: owned, appliedQuantity: owned, wonQuantity: owned, ...extra });
export const xfer = (id, src, qty = 1, extra = {}) => ({ id, sourceLotId: src, quantity: qty, createdAt: new Date(2026, 0, 1, 0, Number(String(id).replace(/\D/g, '')) || 0).toISOString(), eventId: 'e1', toMemberId: 'm2', toPart: 1, reversedAt: null, ...extra });

export const put = (dev, store, rows) => transact(dev.db, [store], null, tx => { for (const row of rows) tx.objectStore(store).put(row); });
export const setTransfers = (dev, entries) => transact(dev.db, ['settings'], null, tx => { tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: entries }); });
export const getAll = (dev, store) => new Promise((resolve, reject) => { const r = dev.db.transaction([store], 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
export const localTransfers = async dev => (await getAll(dev, 'settings')).find(r => r.key === 'ticketly-transfers-v1')?.value || [];
export const serverDocs = async dev => (await fs.getDocs(fs.collection(dev.firestore, 'users', dev.uid, 'records'))).docs;
export const serverTransfers = async dev => (await serverDocs(dev)).filter(d => d.data().ns === 'transfers' && d.data().del !== true).map(d => JSON.parse(d.data().j));

export async function waitFor(fn, label, ms = 20000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (error) { last = error; } await sleep(60); }
  throw new Error(`timeout: ${label} (${last?.message || last})`);
}
/** Everything written so far has really reached the server (drain() is the same check sign-out uses). */
export const settled = async dev => { const result = await (dev.mirror ?? dev).drain(20000); if (!result.ok) throw new Error(`not settled: ${JSON.stringify(result)}`); };
const created = [];
/** Stop every mirror a test started (a failing test must not leave writers running against the next test). */
export const stopAll = () => { for (const mirror of created.splice(0)) { try { mirror.stop(); } catch { /* already stopped */ } } };
export async function join(dev, choice) { const plan = await dev.mirror.inspect(); await dev.mirror.adopt(choice, plan); await dev.mirror.start(); return plan; }
