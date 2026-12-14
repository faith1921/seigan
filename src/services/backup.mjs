import { TICKETLY_STORES, transact } from '../storage/indexeddb.mjs';

export const BACKUP_FORMAT = 'ticketly-v2-json';
export const BACKUP_VERSION = 1;
export const BACKUP_MAX_BYTES = 50_000_000;
const MAX_ROWS_PER_STORE = 100_000;
const MAX_TOTAL_ROWS = 500_000;
const CONTROL_SETTINGS = new Set(['databaseRevision', 'v1Migration', 'cloud:v1', 'cloud:last-uid']);
const PRIVATE_KEY_RE = /serial|nickname|applicationnumber|orderid/i;

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const MAX_NESTING_DEPTH = 32;

function stripPrivateFields(value, depth = 0) {
  if (Array.isArray(value) || isObject(value)) {
    if (depth > MAX_NESTING_DEPTH) throw new RangeError('備份資料巢狀層級過深，已拒絕還原；原有資料未變動');
  }
  if (Array.isArray(value)) return value.map(item => stripPrivateFields(item, depth + 1));
  if (!isObject(value)) return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    // JSON.parse keeps "__proto__" as an own key; assigning it would swap the prototype.
    if (key === '__proto__') throw new TypeError('備份含有不允許的欄位名稱，已拒絕還原；原有資料未變動');
    if (PRIVATE_KEY_RE.test(key) || /^order$/i.test(key)) continue;
    output[key] = stripPrivateFields(item, depth + 1);
  }
  return output;
}

function isValidDate(value) {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validQuantity(value) {
  return value === null || value === undefined
    || (Number.isSafeInteger(value) && value >= 0);
}

/** `source` is read as `row.source?.kind` / `.kind.startsWith(...)` across the UI; a wrong type must never reach IndexedDB. */
function validateSource(store, value, index) {
  const source = value.source;
  if (source === undefined || source === null) return;
  if (!isObject(source)) throw new TypeError(`${store} 第 ${index + 1} 筆來源格式無效`);
  if ('kind' in source && (typeof source.kind !== 'string' || source.kind.length > 100)) {
    throw new TypeError(`${store} 第 ${index + 1} 筆來源類型無效`);
  }
  if ('sourceRecordId' in source && source.sourceRecordId !== null
    && (typeof source.sourceRecordId !== 'string' || source.sourceRecordId.length > 1000)) {
    throw new TypeError(`${store} 第 ${index + 1} 筆來源識別碼無效`);
  }
}

function validateRecord(store, value, index) {
  if (!isObject(value)) throw new TypeError(`${store} 第 ${index + 1} 筆不是物件`);
  const key = store === 'settings' ? value.key : value.id;
  if (typeof key !== 'string' || !key || key.length > 1000) {
    throw new TypeError(`${store} 第 ${index + 1} 筆缺少有效識別碼`);
  }
  if (store === 'events') {
    if (typeof value.name !== 'string' || value.name.length > 1500 || !isValidDate(value.date)) {
      throw new TypeError(`活動第 ${index + 1} 筆格式不正確`);
    }
    if (!['confirmed', 'inferred', 'unknown'].includes(value.dateConfidence || 'unknown')) {
      throw new TypeError(`活動第 ${index + 1} 筆日期可信度無效`);
    }
  }
  if (store === 'members' && (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 1500)) {
    throw new TypeError(`成員第 ${index + 1} 筆格式不正確`);
  }
  if (store === 'ticketLots' || store === 'applications') validateSource(store, value, index);
  if (store === 'ticketLots') {
    if (typeof value.eventId !== 'string' || typeof value.memberId !== 'string') {
      throw new TypeError(`券紀錄第 ${index + 1} 筆缺少活動或成員`);
    }
    for (const field of ['appliedQuantity', 'wonQuantity', 'ownedQuantity', 'attendedQuantity', 'remainingQuantity']) {
      if (!validQuantity(value[field])) throw new TypeError(`券紀錄第 ${index + 1} 筆張數無效`);
    }
    if (!['attended', 'unattended', 'partial', 'unknown'].includes(value.participationStatus || 'unknown')) {
      throw new TypeError(`券紀錄第 ${index + 1} 筆參加狀態無效`);
    }
    if (!Array.isArray(value.ticketComposition || [])) throw new TypeError(`券紀錄第 ${index + 1} 筆券種分項無效`);
    const owned = value.ownedQuantity;
    const attended = value.attendedQuantity;
    const remaining = value.remainingQuantity;
    if (owned !== null && owned !== undefined && attended !== null && attended !== undefined) {
      if (attended > owned) throw new TypeError(`券紀錄第 ${index + 1} 筆已參加張數不可超過持券張數`);
      if (remaining !== null && remaining !== undefined && remaining !== owned - attended) {
        throw new TypeError(`券紀錄第 ${index + 1} 筆剩餘張數必須等於持券減已參加張數`);
      }
    }
    const status = value.participationStatus || 'unknown';
    if (owned !== null && owned !== undefined) {
      if (status === 'partial' && (attended === null || attended === undefined || !(attended > 0 && attended < owned))) {
        throw new TypeError(`券紀錄第 ${index + 1} 筆部分參加狀態與張數不符`);
      }
      if (status === 'unattended' && attended !== 0) {
        throw new TypeError(`券紀錄第 ${index + 1} 筆未參加狀態與張數不符`);
      }
      if (status === 'attended' && attended !== owned) {
        throw new TypeError(`券紀錄第 ${index + 1} 筆已參加狀態與張數不符`);
      }
    }
  }
  if (store === 'applications') {
    for (const field of ['appliedQuantity', 'wonQuantity', 'lostQuantity', 'unitPrice', 'amount']) {
      if (!validQuantity(value[field])) throw new TypeError(`申請第 ${index + 1} 筆數值無效`);
    }
  }
  if (store === 'deletedRecords' && typeof value.originalId !== 'string') {
    throw new TypeError(`回收桶第 ${index + 1} 筆缺少原始識別碼`);
  }
  if (store === 'sourceLinks' && !['candidate', 'confirmed'].includes(value.status || 'confirmed')) {
    throw new TypeError(`來源對應第 ${index + 1} 筆狀態無效`);
  }
  if (store === 'settings' && CONTROL_SETTINGS.has(value.key)) {
    throw new TypeError('備份不可包含資料庫控制設定');
  }
  return value;
}


function validTimestamp(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

/**
 * Cross-store recycle-bin contract. A ticket is in the recycle bin exactly when it has
 * `deletedAt` AND one active tombstone naming it. Tombstones whose ticket row no longer
 * exists (legacy "tombstone-only" records that still block re-import) remain valid.
 * Nothing here repairs or drops data: contradictory archives are rejected as a whole.
 */
export function validateRecycleBinConsistency(data) {
  const activeByOriginal = new Map();
  const seenIds = new Set();
  for (const [index, row] of data.deletedRecords.entries()) {
    const label = `回收桶第 ${index + 1} 筆`;
    const status = row.status === undefined ? 'active' : row.status;
    if (!['active', 'restored'].includes(status)) throw new TypeError(`${label}狀態無效`);
    if (typeof row.originalId !== 'string' || !row.originalId) throw new TypeError(`${label}缺少原始識別碼`);
    if (row.deletedAt !== undefined && row.deletedAt !== null && !validTimestamp(row.deletedAt)) {
      throw new TypeError(`${label}刪除時間無效`);
    }
    if (status === 'restored') {
      if (!validTimestamp(row.restoredAt)) throw new TypeError(`${label}已復原但缺少有效的復原時間`);
    } else {
      if (row.restoredAt !== undefined && row.restoredAt !== null) {
        throw new TypeError(`${label}仍為有效刪除狀態，卻帶有復原時間`);
      }
      if (activeByOriginal.has(row.originalId)) {
        throw new TypeError(`同一張券有多筆有效回收桶紀錄（${row.originalId.slice(0, 40)}）`);
      }
      activeByOriginal.set(row.originalId, row);
    }
    if (seenIds.has(row.id)) throw new TypeError('回收桶存在重複識別碼');
    seenIds.add(row.id);
  }
  for (const [index, lot] of data.ticketLots.entries()) {
    const deleted = lot.deletedAt !== undefined && lot.deletedAt !== null && lot.deletedAt !== '';
    if (deleted && !validTimestamp(lot.deletedAt)) throw new TypeError(`券紀錄第 ${index + 1} 筆刪除時間無效`);
    const hasActive = activeByOriginal.has(lot.id);
    if (deleted && !hasActive) {
      throw new TypeError(`券紀錄第 ${index + 1} 筆已標記刪除，但回收桶沒有對應紀錄；備份矛盾，已拒絕還原`);
    }
    if (!deleted && hasActive) {
      throw new TypeError(`券紀錄第 ${index + 1} 筆未標記刪除，但回收桶有對應的有效紀錄；備份矛盾，已拒絕還原`);
    }
  }
}

function normalizedData(snapshot, { consistency = false } = {}) {
  const data = {};
  for (const store of TICKETLY_STORES) {
    const rows = Array.isArray(snapshot?.[store]) ? snapshot[store] : [];
    if (rows.length > MAX_ROWS_PER_STORE) throw new RangeError(`${store} 資料超過備份上限`);
    data[store] = stripPrivateFields(rows).filter(row => !(store === 'settings' && CONTROL_SETTINGS.has(row.key)));
    const seen = new Set();
    data[store] = data[store].map((row, index) => {
      validateRecord(store, row, index);
      const key = store === 'settings' ? row.key : row.id;
      if (seen.has(key)) throw new TypeError(`${store} 存在重複識別碼`);
      seen.add(key);
      return row;
    });
  }
  const count = Object.values(data).reduce((sum, rows) => sum + rows.length, 0);
  if (count > MAX_TOTAL_ROWS) throw new RangeError('備份資料列總數超過安全上限');

  const eventIds = new Set(data.events.map(row => row.id));
  const memberIds = new Set(data.members.map(row => row.id));
  const applicationIds = new Set(data.applications.map(row => row.id));
  const ticketIds = new Set(data.ticketLots.map(row => row.id));
  const tombstonedTicketIds = new Set(data.deletedRecords.map(row => row.originalId));
  const hasTicket = id => ticketIds.has(id) || tombstonedTicketIds.has(id);
  for (const [index, row] of data.ticketLots.entries()) {
    if (!eventIds.has(row.eventId) || !memberIds.has(row.memberId)) {
      throw new TypeError(`券紀錄第 ${index + 1} 筆參照了不存在的活動或成員`);
    }
  }
  for (const [index, row] of data.applications.entries()) {
    if (row.eventId && !eventIds.has(row.eventId)) throw new TypeError(`申請第 ${index + 1} 筆參照了不存在的活動`);
    if (row.memberId && !memberIds.has(row.memberId)) throw new TypeError(`申請第 ${index + 1} 筆參照了不存在的成員`);
  }
  for (const [index, row] of data.participation.entries()) {
    if (row.ticketLotId && !hasTicket(row.ticketLotId)) throw new TypeError(`參加紀錄第 ${index + 1} 筆參照了不存在的券紀錄`);
    if (row.eventId && !eventIds.has(row.eventId)) throw new TypeError(`參加紀錄第 ${index + 1} 筆參照了不存在的活動`);
    if (row.memberId && !memberIds.has(row.memberId)) throw new TypeError(`參加紀錄第 ${index + 1} 筆參照了不存在的成員`);
  }
  for (const [index, row] of data.sourceLinks.entries()) {
    if (row.ticketLotId && !hasTicket(row.ticketLotId)) throw new TypeError(`來源對應第 ${index + 1} 筆參照了不存在的券紀錄`);
    if (row.applicationId && !applicationIds.has(row.applicationId)) throw new TypeError(`來源對應第 ${index + 1} 筆參照了不存在的申請`);
    for (const field of ['leftId', 'rightId', 'canonicalId']) {
      if (row[field] && !hasTicket(row[field])) throw new TypeError(`來源對應第 ${index + 1} 筆參照了不存在的券紀錄`);
    }
  }
  if (consistency) validateRecycleBinConsistency(data);
  return data;
}

export function buildJsonBackup(snapshot, exportedAt = new Date().toISOString()) {
  let data;
  try {
    // Never emit a file this same version would refuse to restore.
    data = normalizedData(snapshot, { consistency: true });
  } catch (error) {
    if (/備份矛盾|回收桶|刪除時間|復原時間/.test(error?.message || '')) {
      error.code = 'RECYCLE_BIN_INCONSISTENT';
      error.message = `${error.message.replace('，已拒絕還原', '')}。請先到「資料設定 → 回收桶」使用「修復回收桶一致性」，再下載備份；原有資料沒有被修改。`;
    }
    throw error;
  }
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt, data };
}

/** Serialize once using the exact format downloaded by the UI and enforce the matching import cap. */
export function serializeJsonBackup(document) {
  const serialized = JSON.stringify(document, null, 2);
  if (new TextEncoder().encode(serialized).byteLength > BACKUP_MAX_BYTES) {
    throw new RangeError('完整 JSON 備份超過安全容量；未產生無法還原的檔案');
  }
  return serialized;
}

function snapshotFromDb(db) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(TICKETLY_STORES, 'readonly');
    const snapshot = {};
    let pending = TICKETLY_STORES.length;
    for (const store of TICKETLY_STORES) {
      const request = transaction.objectStore(store).getAll();
      request.onsuccess = () => {
        snapshot[store] = request.result;
        pending -= 1;
        if (pending === 0) resolve(snapshot);
      };
      request.onerror = () => reject(request.error || new Error('無法讀取本機備份資料'));
    }
    transaction.onerror = () => reject(transaction.error || new Error('無法讀取本機備份資料'));
  });
}

export async function exportJsonBackup(db) {
  return buildJsonBackup(await snapshotFromDb(db));
}

async function readInput(input, maxBytes) {
  if (typeof input === 'string') {
    if (new TextEncoder().encode(input).byteLength > maxBytes) throw new RangeError(`備份檔容量超過安全上限（${Math.round(maxBytes / 1_000_000)} MB）`);
    return input;
  }
  if (input instanceof Uint8Array) {
    if (input.byteLength > maxBytes) throw new RangeError(`備份檔容量超過安全上限（${Math.round(maxBytes / 1_000_000)} MB）`);
    return new TextDecoder().decode(input);
  }
  if (input && Number.isSafeInteger(input.size) && input.size > maxBytes) {
    throw new RangeError(`備份檔容量超過安全上限（${Math.round(maxBytes / 1_000_000)} MB）`);
  }
  if (input && typeof input.text === 'function') {
    const text = await input.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new RangeError(`備份檔容量超過安全上限（${Math.round(maxBytes / 1_000_000)} MB）`);
    return text;
  }
  return null;
}

function prepareBackupDocument(document) {
  if (document.format !== BACKUP_FORMAT) throw new TypeError('備份格式不支援');
  if (document.version !== BACKUP_VERSION) throw new TypeError('備份版本不支援；請使用相同或較新版本還原');
  if (!isObject(document.data)) throw new TypeError('備份資料表格式不正確');
  let declaredRows = 0;
  for (const store of TICKETLY_STORES) {
    if (!Array.isArray(document.data[store])) throw new TypeError(`備份缺少資料表：${store}`);
    if (document.data[store].length > MAX_ROWS_PER_STORE) {
      throw new RangeError(`${store} 資料超過備份上限（${MAX_ROWS_PER_STORE.toLocaleString('en-US')} 筆）`);
    }
    declaredRows += document.data[store].length;
  }
  // Reject oversized archives before any per-row validation or cloning is attempted.
  if (declaredRows > MAX_TOTAL_ROWS) throw new RangeError('備份資料列總數超過安全上限');
  const data = normalizedData(document.data, { consistency: true });
  const recordCount = Object.values(data).reduce((sum, rows) => sum + rows.length, 0);
  return {
    kind: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    data,
    warnings: [],
    summary: {
      recordCount,
      byStore: Object.fromEntries(TICKETLY_STORES.map(store => [store, data[store].length])),
    },
  };
}

/** Validate a JSON archive for preview. */
export async function prepareBackupImport(input, options = {}) {
  const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : BACKUP_MAX_BYTES;
  let document = input;
  if (typeof input === 'string' || input instanceof Uint8Array || (input && typeof input.text === 'function')) {
    const text = await readInput(input, maxBytes);
    if (text === null) throw new TypeError('備份檔案格式不支援');
    try { document = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new TypeError('備份 JSON 格式無法讀取'); }
  }
  if (isObject(document) && document.format === BACKUP_FORMAT) return prepareBackupDocument(document);
  throw new TypeError('找不到有效的 Ticketly JSON 備份');
}

function restoreStores(db, data, expectedRevision) {
  const counts = Object.fromEntries(TICKETLY_STORES.map(store => [store, data[store].length]));
  return transact(db, TICKETLY_STORES, expectedRevision, transaction => {
    for (const name of TICKETLY_STORES) {
      const store = transaction.objectStore(name);
      if (name === 'settings') {
        // this browser's sync bookkeeping (and the account it last synced with) is not part of a backup: keep it across a restore
        const keeps = ['cloud:v1', 'cloud:last-uid'].map(key => store.get(key));
        store.clear();
        for (const keep of keeps) keep.onsuccess = () => { if (keep.result) store.put(keep.result); };
      } else store.clear();
      for (const row of data[name]) store.put(row);
    }
    return counts;
  });
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
}

function matchesSnapshot(actual, expected) {
  try {
    const cleanActual = normalizedData(actual, { consistency: true });
    return TICKETLY_STORES.every(store => {
      const key = store === 'settings' ? 'key' : 'id';
      const sortRows = rows => [...rows].sort((left, right) => left[key].localeCompare(right[key]));
      return JSON.stringify(sortRows(cleanActual[store]).map(stableValue))
        === JSON.stringify(sortRows(expected[store]).map(stableValue));
    });
  } catch { return false; }
}

function matchesRawSnapshot(actual, expected) {
  return TICKETLY_STORES.every(store => {
    const key = store === 'settings' ? 'key' : 'id';
    const rows = snapshot => (Array.isArray(snapshot?.[store]) ? snapshot[store] : [])
      .filter(row => !(store === 'settings' && row.key === 'databaseRevision'))
      .sort((left, right) => String(left[key]).localeCompare(String(right[key])));
    return JSON.stringify(rows(actual).map(stableValue)) === JSON.stringify(rows(expected).map(stableValue));
  });
}

export async function restoreJsonBackup(db, prepared, expectedRevision, options = {}) {
  if (prepared?.kind !== BACKUP_FORMAT || !prepared.data) throw new TypeError('請先預覽有效的 JSON 備份');
  const clean = normalizedData(prepared.data, { consistency: true });
  const before = await snapshotFromDb(db);
  const result = await restoreStores(db, clean, expectedRevision);
  const readSnapshot = typeof options.snapshotReader === 'function' ? options.snapshotReader : snapshotFromDb;
  let verified = false;
  try { verified = matchesSnapshot(await readSnapshot(db), clean); }
  catch { verified = false; }
  if (!verified) {
    let rolledBack = false;
    try {
      await restoreStores(db, before, result.revision);
      rolledBack = matchesRawSnapshot(await readSnapshot(db), before);
    } catch { rolledBack = false; }
    const error = new Error(rolledBack
      ? 'JSON 備份還原後核對失敗；原有資料已復原，請保留備份檔並重試。'
      : 'JSON 備份還原後核對失敗；無法確認原有資料已復原，請勿關閉此頁並保留備份檔。');
    error.code = 'BACKUP_RESTORE_VERIFICATION_FAILED';
    error.rolledBack = rolledBack;
    throw error;
  }
  return {
    restored: true,
    revision: result.revision,
    counts: result.result,
    verified,
  };
}

export const BACKUP_MAX_ROWS_PER_STORE = MAX_ROWS_PER_STORE;
