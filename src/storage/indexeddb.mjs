const DATABASE_NAME = 'ticketly-v2';
const DATABASE_VERSION = 1;
const REVISION_KEY = 'databaseRevision';

const STORE_INDEXES = Object.freeze({
  applications: [['eventId', 'eventId'], ['memberId', 'memberId'], ['paymentStatus', 'paymentStatus']],
  deletedRecords: [['originalId', 'originalId'], ['deletedAt', 'deletedAt']],
  events: [['date', 'date'], ['format', 'format']],
  importBatches: [['createdAt', 'createdAt'], ['source', 'source']],
  members: [['name', 'name'], ['group', 'group']],
  participation: [['ticketLotId', 'ticketLotId'], ['eventId', 'eventId'], ['memberId', 'memberId']],
  settings: [],
  sourceLinks: [['sourceRecordId', 'sourceRecordId'], ['ticketLotId', 'ticketLotId']],
  ticketLots: [
    ['eventId', 'eventId'], ['memberId', 'memberId'], ['participationStatus', 'participationStatus'],
    ['deletedAt', 'deletedAt'],
  ],
});

export const TICKETLY_STORES = Object.freeze(Object.keys(STORE_INDEXES));

const commitListeners = new Set();
/** Notify after every committed transact() (used by the optional cloud mirror). Returns an unsubscribe function. */
export function onLocalCommit(listener) {
  commitListeners.add(listener);
  return () => commitListeners.delete(listener);
}
function notifyCommit(detail) {
  for (const listener of commitListeners) {
    try { listener(detail); } catch { /* observers must never break a local save */ }
  }
}

function requestError(request, fallback) {
  return request.error || new Error(fallback);
}

/**
 * Open the local database and create its stores and lookup indexes on first use.
 * `onClosed` runs when this connection is closed from outside (site data cleared, an upgrade elsewhere, or the
 * browser dropping it), so the caller can open a new one instead of failing on the dead handle.
 */
export function openTicketlyDb(factory = globalThis.indexedDB, { onClosed } = {}) {
  if (!factory || typeof factory.open !== 'function') {
    return Promise.reject(new Error('此瀏覽器不支援本機資料庫'));
  }

  return new Promise((resolve, reject) => {
    let request;
    try {
      request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      reject(error);
      return;
    }

    request.onupgradeneeded = event => {
      const db = request.result;
      for (const [name, indexes] of Object.entries(STORE_INDEXES)) {
        const store = db.objectStoreNames.contains(name)
          ? request.transaction.objectStore(name)
          : db.createObjectStore(name, { keyPath: name === 'settings' ? 'key' : 'id' });
        for (const [indexName, keyPath] of indexes) {
          if (!store.indexNames.contains(indexName)) store.createIndex(indexName, keyPath, { unique: false });
        }
      }
      if (event.oldVersion > DATABASE_VERSION) request.transaction.abort();
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); onClosed?.(); };
      db.onclose = () => onClosed?.();
      resolve(db);
    };
    request.onerror = () => reject(requestError(request, '無法開啟本機資料庫'));
    request.onblocked = () => reject(new Error('資料庫正在被其他分頁使用，請關閉舊分頁後重試'));
  });
}

/** False once a connection is closing or closed: any new transaction on it would throw. */
export function isDbOpen(db) {
  try {
    db.transaction(['settings'], 'readonly');
    return true;
  } catch (error) {
    if (error?.name === 'InvalidStateError') return false;
    throw error;
  }
}

function revisionConflict(expected, actual) {
  const error = new Error(`資料已由其他分頁更新（預期版本 ${expected}，目前版本 ${actual}）`);
  error.code = 'REVISION_CONFLICT';
  error.expectedRevision = expected;
  error.actualRevision = actual;
  return error;
}

/**
 * Run a synchronous transaction callback with an optimistic revision guard.
 * The callback must enqueue IndexedDB requests synchronously and must not await.
 */
export function transact(db, stores, expectedRevision, callback) {
  if (!db || typeof db.transaction !== 'function') return Promise.reject(new TypeError('資料庫無效'));
  if (!Array.isArray(stores) || stores.length === 0) return Promise.reject(new TypeError('交易至少需要一個資料表'));
  if (typeof callback !== 'function') return Promise.reject(new TypeError('交易 callback 必須是函式'));
  if (expectedRevision !== null && expectedRevision !== undefined
      && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    return Promise.reject(new TypeError('資料版本必須是非負整數'));
  }

  const names = [...new Set([...stores, 'settings'])];
  for (const name of names) {
    if (!TICKETLY_STORES.includes(name) || !db.objectStoreNames.contains(name)) {
      return Promise.reject(new TypeError(`未知的資料表：${name}`));
    }
  }

  return new Promise((resolve, reject) => {
    let transaction;
    let callbackResult;
    let nextRevision;
    let failure;
    try {
      transaction = db.transaction(names, 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }

    const settings = transaction.objectStore('settings');
    const revisionRequest = settings.get(REVISION_KEY);
    revisionRequest.onsuccess = () => {
      const currentRevision = Number.isSafeInteger(revisionRequest.result?.value)
        ? revisionRequest.result.value
        : 0;
      if (expectedRevision !== null && expectedRevision !== undefined && currentRevision !== expectedRevision) {
        failure = revisionConflict(expectedRevision, currentRevision);
        transaction.abort();
        return;
      }

      try {
        callbackResult = callback(transaction, currentRevision);
        if (callbackResult && typeof callbackResult.then === 'function') {
          throw new TypeError('IndexedDB 交易 callback 不可使用非同步函式');
        }
        nextRevision = currentRevision + 1;
        settings.put({ key: REVISION_KEY, value: nextRevision });
      } catch (error) {
        failure = error;
        try { transaction.abort(); } catch {}
      }
    };
    revisionRequest.onerror = () => {
      failure = requestError(revisionRequest, '無法讀取資料版本');
      try { transaction.abort(); } catch {}
    };
    transaction.oncomplete = () => { resolve({ result: callbackResult, revision: nextRevision }); notifyCommit({ revision: nextRevision, db }); };
    transaction.onabort = () => reject(failure || transaction.error || new Error('資料庫交易已回滾'));
    transaction.onerror = () => {
      if (!failure) failure = transaction.error || new Error('資料庫交易失敗');
    };
  });
}

export const TICKETLY_DATABASE_VERSION = DATABASE_VERSION;
