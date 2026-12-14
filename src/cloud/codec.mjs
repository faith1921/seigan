// Sync record codec: maps the local IndexedDB stores to the record space that is synchronised, and back.
//
// A sync record is (ns, key) -> payload. Row stores map 1:1. The three settings blobs that PR #32 and the lottery
// planner keep (transfer ledger, WithLIVE ledger, lottery drafts) are EXPLODED into one record per entry, so a single
// transfer, a single WithLIVE confirmation or a single draft is the unit of sync and conflict detection. A whole blob
// is never shipped or overwritten as one value.
//
// Pure module: no IndexedDB, no network. Shared by the browser engine and the Node tests.

export const TRANSFERS_KEY = 'ticketly-transfers-v1';
export const WITHLIVE_KEY = 'ticketly-withlive-v1';
export const LOTTERY_DRAFTS_KEY = 'ticketly:lottery-planner:drafts:v1';
export const LOTTERY_RECEIPTS_PREFIX = 'ticketly:lottery-planner:receipt-checks:v1:';

/** Row stores synchronised one row per record (keyPath `id`). */
export const ROW_NAMESPACES = Object.freeze([
  'applications', 'deletedRecords', 'events', 'importBatches', 'members', 'participation', 'sourceLinks', 'ticketLots',
]);
/** Namespaces exploded out of settings blobs. */
export const ENTRY_NAMESPACES = Object.freeze(['transfers', 'wlAdjustments', 'wlSnapshots', 'lotteryDrafts', 'lotteryReceipts']);
export const SYNC_NAMESPACES = Object.freeze([...ROW_NAMESPACES, ...ENTRY_NAMESPACES]);

/** Settings that describe this browser only (revision counter, V1 migration marker). Never leave the device. */
export const LOCAL_ONLY_SETTINGS = Object.freeze(['databaseRevision', 'v1Migration', 'cloud:v1', 'cloud:last-uid']);
const BLOB_SETTINGS = new Set([TRANSFERS_KEY, WITHLIVE_KEY]);

export const MAX_KEY_LENGTH = 1024;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Deterministic JSON: sorted object keys, `undefined` dropped (as JSON.stringify does). */
export function canonical(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item) ?? 'null').join(',') + ']';
  const parts = [];
  for (const key of Object.keys(value).sort()) {
    const text = canonical(value[key]);
    if (text !== undefined) parts.push(JSON.stringify(key) + ':' + text);
  }
  return '{' + parts.join(',') + '}';
}

export const same = (left, right) => canonical(left ?? null) === canonical(right ?? null);

export const recordId = (ns, key) => `${ns}\u0001${key}`;
export function splitRecordId(id) {
  const index = String(id).indexOf('\u0001');
  return { ns: id.slice(0, index), key: id.slice(index + 1) };
}

function validKey(key) {
  return typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LENGTH;
}

/** Strip a value down to plain JSON (what the server will hand back), so local and remote compare equal. */
export function plain(value) {
  return value === undefined ? null : JSON.parse(canonical(value) ?? 'null');
}

/**
 * Explode raw store rows ({ storeName: rows[] }) into Map(recordId -> { ns, key, payload }).
 * Rows without a usable string key are skipped (they cannot exist in a valid V2 database).
 */
export function explode(stores) {
  const records = new Map();
  const add = (ns, key, payload) => { if (validKey(key) && isObject(payload)) records.set(recordId(ns, key), { ns, key, payload: plain(payload) }); };
  for (const ns of ROW_NAMESPACES) for (const row of stores[ns] || []) add(ns, row?.id, row);
  const settings = new Map((stores.settings || []).filter(row => row && typeof row.key === 'string').map(row => [row.key, row.value]));
  const transfers = settings.get(TRANSFERS_KEY);
  if (Array.isArray(transfers)) for (const entry of transfers) add('transfers', entry?.id, entry);
  const ledger = settings.get(WITHLIVE_KEY);
  if (isObject(ledger)) {
    for (const entry of Array.isArray(ledger.adjustments) ? ledger.adjustments : []) add('wlAdjustments', entry?.id, entry);
    for (const entry of Array.isArray(ledger.snapshots) ? ledger.snapshots : []) add('wlSnapshots', entry?.id, entry);
  }
  // Lottery drafts stay on this device: syncing every +/- tap made the quantity jump back when an older echo arrived.
  // One cloud document per receipt, not a single unbounded settings blob.
  // Event slug lives in each payload, so restored receipts reconstruct the same per-event settings keys.
  for (const [settingKey, rows] of settings) {
    if (!settingKey.startsWith(LOTTERY_RECEIPTS_PREFIX) || !Array.isArray(rows)) continue;
    const slug = settingKey.slice(LOTTERY_RECEIPTS_PREFIX.length);
    for (const receipt of rows) if (receipt?.eventSlug === slug) add('lotteryReceipts', receipt.id, receipt);
  }
  return records;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);   // code-unit order: identical on every device and locale
const byCreated = (left, right) => cmp(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
  || cmp(String(left.id), String(right.id));

/**
 * Turn the merged record set back into store writes.
 * `current` is the raw stores as read in the same transaction; `records` is the complete desired record map.
 * Returns { puts: {store: rows[]}, deletes: {store: keys[]} } containing only what actually changes.
 * Blob entry order is canonical (createdAt, id): projections that depend on order (transfers drawing on the same
 * source) then behave identically on every device.
 */
export function implode(current, records) {
  const puts = {};
  const deletes = {};
  const push = (bucket, store, value) => { (bucket[store] ||= []).push(value); };
  const desired = new Map(SYNC_NAMESPACES.map(ns => [ns, new Map()]));
  for (const { ns, key, payload } of records.values()) desired.get(ns)?.set(key, payload);

  for (const ns of ROW_NAMESPACES) {
    const existing = new Map((current[ns] || []).filter(row => validKey(row?.id)).map(row => [row.id, row]));
    for (const [key, payload] of desired.get(ns)) if (!existing.has(key) || !same(existing.get(key), payload)) push(puts, ns, payload);
    for (const key of existing.keys()) if (!desired.get(ns).has(key)) push(deletes, ns, key);
  }

  const settings = new Map((current.settings || []).filter(row => row && typeof row.key === 'string').map(row => [row.key, row.value]));
  const entries = ns => [...desired.get(ns).values()];
  const putSetting = (key, value, hadValue) => {
    if (!hadValue && (Array.isArray(value) ? value.length === 0 : false)) return;
    if (!same(settings.get(key), value)) push(puts, 'settings', { key, value });
  };

  putSetting(TRANSFERS_KEY, entries('transfers').sort(byCreated), settings.has(TRANSFERS_KEY));

  const ledgerBefore = settings.get(WITHLIVE_KEY);
  const adjustments = entries('wlAdjustments').sort(byCreated);
  const snapshots = entries('wlSnapshots').sort(byCreated);
  if (settings.has(WITHLIVE_KEY) || adjustments.length || snapshots.length) {
    const ledger = { ...(isObject(ledgerBefore) ? ledgerBefore : {}), schemaVersion: 1, snapshots, adjustments };
    if (!same(ledgerBefore, ledger)) push(puts, 'settings', { key: WITHLIVE_KEY, value: ledger });
  }

  // Local drafts are never touched by a remote apply (old cloud draft documents are ignored).
  const groupedReceipts = new Map();
  for (const receipt of desired.get('lotteryReceipts').values()) {
    if (typeof receipt.eventSlug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(receipt.eventSlug)) continue;
    const key = LOTTERY_RECEIPTS_PREFIX + receipt.eventSlug;
    if (!groupedReceipts.has(key)) groupedReceipts.set(key, new Map());
    groupedReceipts.get(key).set(receipt.id, receipt);
  }
  const keys = new Set([...settings.keys()].filter(key => key.startsWith(LOTTERY_RECEIPTS_PREFIX)));
  for (const key of groupedReceipts.keys()) keys.add(key);
  for (const key of keys) {
    const wanted = groupedReceipts.get(key) || new Map();
    const original = Array.isArray(settings.get(key)) ? settings.get(key) : [];
    const kept = original.filter(item => wanted.has(item?.id)).map(item => wanted.get(item.id));
    const present = new Set(kept.map(item => item.id));
    const receipts = [...kept, ...[...wanted.values()].filter(item => !present.has(item.id)).sort((a,b) => cmp(a.id,b.id))];
    // Replacing an account with an empty cloud MUST clear the old account's receipts in the same commit.
    putSetting(key, receipts, settings.has(key));
  }
  return { puts, deletes };
}

export function isSyncedSetting(key) {
  return BLOB_SETTINGS.has(key) || key.startsWith(LOTTERY_RECEIPTS_PREFIX);
}

/** Shape check for a payload arriving from the server. Never trust cloud data more than a backup file. */
export function validateRemotePayload(ns, key, payload) {
  if (!SYNC_NAMESPACES.includes(ns)) return 'unknown-namespace';
  if (!validKey(key)) return 'bad-key';
  if (!isObject(payload)) return 'not-an-object';
  if (payload.id !== key) return 'key-mismatch';
  const text = canonical(payload);
  if (new TextEncoder().encode(text).length > MAX_PAYLOAD_BYTES) return 'too-large';
  if (ns === 'lotteryReceipts') {
    if (!/^lottery-receipt-[a-f0-9]{16}$/.test(key)
      || typeof payload.eventSlug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(payload.eventSlug)
      || !/^第\d{1,3}販売 第\d{1,3}次$/.test(payload.round)
      || !Array.isArray(payload.rows) || !payload.rows.length || payload.rows.length > 2000
      || !Number.isSafeInteger(payload.total) || payload.total < 1 || payload.total > 200000000) return 'bad-receipt';
  }
  if (ns === 'ticketLots') {
    for (const field of ['appliedQuantity', 'wonQuantity', 'ownedQuantity', 'attendedQuantity', 'remainingQuantity']) {
      const value = payload[field];
      if (value !== null && value !== undefined && !(Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000)) return 'bad-quantity';
    }
  }
  if (ns === 'transfers' && !(Number.isSafeInteger(payload.quantity) && payload.quantity > 0 && payload.quantity <= 100_000)) return 'bad-quantity';
  if (ns === 'wlAdjustments' && !(Number.isSafeInteger(payload.delta) && payload.slot && typeof payload.slot === 'object')) return 'bad-adjustment';
  return null;
}

/** Synchronous SHA-256 (hex) of a string's UTF-8 bytes. Used for document ids of very long keys. */
export function sha256Hex(text) {
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const bytes = new TextEncoder().encode(text);
  const length = bytes.length;
  const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
  padded.set(bytes); padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((length * 8) / 0x100000000));
  view.setUint32(padded.length - 4, (length * 8) >>> 0);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map(word => word.toString(16).padStart(8, '0')).join('');
}
