import { TICKETLY_STORES, transact } from '../storage/indexeddb.mjs';

// Raw data left in this browser by the retired earlier page; "clear all" still removes it, nothing reads it.
const RAW_STORAGE_KEY = 'ticketly-lite-v1';
const RAW_BACKUP_KEY = `${RAW_STORAGE_KEY}-before-v05-reconcile`;
const OWNED_PREFERENCE_PREFIXES = ['ticketly:sales:selected-members:', 'ticketly:lottery-planner:members:', 'ticketly:lottery-planner:dates:'];

/** Remove only Ticketly-owned keys, never use localStorage.clear(). */
export function resetLocalStorageKeys(storage) {
  if (!storage || typeof storage.key !== 'function' || typeof storage.removeItem !== 'function') {
    throw new TypeError('無法存取本機儲存空間，已停止清空');
  }
  const keys = [RAW_STORAGE_KEY, RAW_BACKUP_KEY];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (typeof key === 'string' && OWNED_PREFERENCE_PREFIXES.some(prefix => key.startsWith(prefix))) keys.push(key);
  }
  return [...new Set(keys)];
}

/** Reset all nine IDB stores atomically with revision protection. Keep the DB
 * open so another tab cannot block an indexedDB.deleteDatabase() request.
 */
export async function clearAllTicketlyData(db, expectedRevision, storage) {
  const keys = resetLocalStorageKeys(storage);
  const transaction = await transact(db, TICKETLY_STORES, expectedRevision, tx => {
    for (const name of TICKETLY_STORES) {
      const store = tx.objectStore(name);
      if (name === 'settings') {
        // sync bookkeeping stays so the deletion propagates as tombstones; the last-account marker stays so another account never inherits this device
        const keeps = ['cloud:v1', 'cloud:last-uid'].map(key => store.get(key));
        store.clear();
        for (const keep of keeps) keep.onsuccess = () => { if (keep.result) store.put(keep.result); };
      } else store.clear();
    }
  });
  const failures = [];
  for (const key of keys) {
    try { storage.removeItem(key); }
    catch { failures.push(key); }
  }
  if (failures.length) {
    const error = new Error('券資料已清空，但部分舊版本機資料未能移除。請勿再從舊版匯入，並檢查瀏覽器儲存權限。');
    error.code = 'RESET_LOCAL_STORAGE_PARTIAL';
    error.keys = failures;
    throw error;
  }
  return { revision: transaction.revision, clearedStores: TICKETLY_STORES.length };
}
