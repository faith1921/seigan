import { calculateStatistics } from './statistics.mjs';

/**
 * Reuse of derived statistics for ONE data version.
 *
 * A snapshot's data version is its IndexedDB `revision` plus the identity and length of every collection the
 * projection reads. The app replaces a collection (never edits one in place) when it changes, and every commit bumps
 * `revision`, so any data change gives a different version and the cache simply misses. A snapshot without a numeric
 * `revision` (hand-built in tests, imports in flight) is never cached. Entries live in memory only and hold a weak
 * reference to the snapshot: nothing is persisted, and another account's data can never be served for this one.
 * Cached results are shared: callers must treat them as read-only.
 */
const COLLECTIONS = ['events', 'members', 'applications', 'ticketLots', 'deletedRecords', 'sourceLinks', 'confirmedLinks', 'transfers', 'withliveLedger'];
const MAX_ENTRIES = 12;
const caches = new Map();   // kind -> Map(filterKey -> { version, value })
const counters = { hits: 0, misses: 0 };

function versionOf(snapshot) {
  if (!snapshot || !Number.isSafeInteger(snapshot.revision)) return null;
  return {
    snapshot: new WeakRef(snapshot),
    revision: snapshot.revision,
    parts: COLLECTIONS.map(name => [snapshot[name], Array.isArray(snapshot[name]) ? snapshot[name].length : -1]),
  };
}

function sameVersion(a, b) {
  if (!a || !b || a.revision !== b.revision || a.snapshot.deref() !== b.snapshot.deref()) return false;
  return a.parts.every(([ref, length], index) => ref === b.parts[index][0] && length === b.parts[index][1]);
}

export function memoizeForSnapshot(kind, snapshot, filters, compute) {
  const version = versionOf(snapshot);
  if (!version) return compute();
  if (!caches.has(kind)) caches.set(kind, new Map());
  const bucket = caches.get(kind);
  const key = JSON.stringify(filters ?? {});
  const hit = bucket.get(key);
  if (hit && sameVersion(hit.version, version)) {
    counters.hits += 1;
    bucket.delete(key); bucket.set(key, hit);   // most recently used last
    return hit.value;
  }
  counters.misses += 1;
  const value = compute();
  bucket.delete(key);
  bucket.set(key, { version, value });
  while (bucket.size > MAX_ENTRIES) bucket.delete(bucket.keys().next().value);
  return value;
}

/** calculateStatistics(snapshot, filters), computed once per data version and filter set. */
export function statisticsFor(snapshot, filters = {}) {
  return memoizeForSnapshot('statistics', snapshot, filters, () => calculateStatistics(snapshot, filters));
}

export function projectionCacheStats() { return { ...counters }; }
export function resetProjectionCache() { caches.clear(); counters.hits = 0; counters.misses = 0; }
