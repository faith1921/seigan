'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Synthetic data only. Guards for the "complete first screen" performance work.

const root = path.resolve(__dirname, '..');
const sales = {
  members: [{ member_id: 1, member_name: '合成成員' }],
  places: [{ place_id: 10, date: '2030-04-11', place: '合成會場', sections: [{ section: 1, section_name: '第1部' }] }],
  membersecs: [{ id: 1, member_id: 1, place_id: 10, section: 1, soldout_flg: 0, remaining_few: 0 }],
  entmasters: [{ id: 1, no: 'No.1' }],
};
const salesFetch = (calls = []) => async url => {
  calls.push(String(url));
  const resource = new URL(String(url), 'https://ticketly.test').pathname.split('/').pop();
  return new Response(JSON.stringify(sales[resource]), { status: 200, headers: { 'content-type': 'application/json', 'x-ticketly-fetched-at': '2030-01-01T00:00:00.000Z' } });
};

function snapshotOf(revision, overrides = {}) {
  return {
    revision, events: [], members: [{ id: 'm1', name: '合成成員' }], applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: undefined,
    ticketLots: [{ id: 'l1', eventId: 'e1', eventDate: '2030-01-01', memberId: 'm1', part: 1, ownedQuantity: 2, attendedQuantity: 0, participationStatus: 'unattended', format: 'online', source: { kind: 'manual' } }],
    ...overrides,
  };
}

test('index.html preloads exactly the start-up module graph (no drift, Firebase SDK stays lazy)', async () => {
  const { staticGraph, preloadBlock, currentBlock } = await import('../tools/module-preload.mjs');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal(currentBlock(html), preloadBlock(), 'run: node tools/module-preload.mjs');
  const graph = staticGraph();
  assert.ok(graph.includes('src/main.mjs') && graph.includes('src/services/projection-cache.mjs') && graph.includes('src/storage/public-cache.mjs'));
  assert.ok(!graph.some(file => file.startsWith('vendor/')), 'the 600 KB Firebase bundle is imported dynamically and must not be preloaded');
  for (const file of graph) assert.ok(fs.existsSync(path.join(root, file)), file);
});

test('statistics are computed once per data version and recomputed when the data changes', async () => {
  const { statisticsFor, projectionCacheStats, resetProjectionCache } = await import('../src/services/projection-cache.mjs');
  resetProjectionCache();
  const first = snapshotOf(5);
  const a = statisticsFor(first);
  assert.equal(statisticsFor(first), a, 'same snapshot, same version: reused');
  assert.equal(statisticsFor(first, {}), a, 'an empty filter object is the same selection');
  assert.deepEqual(projectionCacheStats(), { hits: 2, misses: 1 });
  const filtered = statisticsFor(first, { memberId: 'm1' });
  assert.notEqual(filtered, a, 'a different filter is a different entry');
  assert.equal(statisticsFor(first, { memberId: 'm1' }), filtered);
  // A reload gives a new snapshot object; an edit replaces the collection and bumps the revision.
  const edited = { ...first, revision: 6, ticketLots: first.ticketLots.map(lot => ({ ...lot, ownedQuantity: 5 })) };
  assert.equal(statisticsFor(edited).summary.ownedQuantity, 5);
  assert.equal(statisticsFor(first).summary.ownedQuantity, 2, 'the old version is still correct for the old snapshot');
  // The app mutates a snapshot in place on a ticket edit (revision + replaced collection): that must invalidate too.
  const live = snapshotOf(7);
  assert.equal(statisticsFor(live).summary.ownedQuantity, 2);
  live.revision = 8; live.ticketLots = live.ticketLots.map(lot => ({ ...lot, ownedQuantity: 4 }));
  assert.equal(statisticsFor(live).summary.ownedQuantity, 4, 'in-place edit with a new revision is never served from the cache');
  live.transfers = [];
  assert.ok(statisticsFor(live), 'replacing any collection with the same revision also misses (identity)');
});

test('data without a numeric revision is never cached, and results never cross snapshots of different accounts', async () => {
  const { statisticsFor, projectionCacheStats, resetProjectionCache } = await import('../src/services/projection-cache.mjs');
  resetProjectionCache();
  const handBuilt = snapshotOf(undefined);
  assert.notEqual(statisticsFor(handBuilt), statisticsFor(handBuilt));
  assert.equal(projectionCacheStats().hits, 0);
  // Two accounts on one browser tab (sign-out, then another sign-in) hold different snapshot objects with possibly the SAME revision number.
  const alice = snapshotOf(3);
  const bob = snapshotOf(3, { ticketLots: [{ ...alice.ticketLots[0], id: 'b1', ownedQuantity: 9 }] });
  assert.equal(statisticsFor(alice).summary.ownedQuantity, 2);
  assert.equal(statisticsFor(bob).summary.ownedQuantity, 9, 'same revision number, different snapshot: no sharing');
  assert.equal(statisticsFor(alice).summary.ownedQuantity, 2);
});

test('acquisition statistics reuse the same projection and stay equal to the uncached calculation', async () => {
  const { acquisitionFor, calculateAcquisitionStats } = await import('../src/services/withlive-stats.mjs');
  const { resetProjectionCache, projectionCacheStats } = await import('../src/services/projection-cache.mjs');
  resetProjectionCache();
  const snap = snapshotOf(11);
  const cached = acquisitionFor(snap, {});
  assert.equal(acquisitionFor(snap, {}), cached);
  assert.deepEqual(JSON.parse(JSON.stringify(cached)), JSON.parse(JSON.stringify(calculateAcquisitionStats(snap, {}))));
  assert.ok(projectionCacheStats().hits >= 1);
  const another = acquisitionFor(snap, { memberIds: ['m1'] });
  assert.notEqual(another, cached);
});

test('the public sales cache survives a reload, is validated, and never holds ticket data', async () => {
  const { createFakeIndexedDB } = await import('./fake-idb.mjs');
  globalThis.indexedDB = createFakeIndexedDB();
  try {
    const adapter = await import('../src/sales/adapter.mjs');
    const calls = [];
    const t0 = Date.parse('2030-01-01T00:10:00.000Z');
    const live = await adapter.getSalesSnapshot('akb48-69th', salesFetch(calls), () => t0);
    assert.equal(live.status, 'fresh');
    assert.equal(calls.length, 4);
    await new Promise(resolve => setTimeout(resolve, 20));       // the persist is fire-and-forget
    // "Reload": a fresh in-memory cache must still serve the persisted copy, with no request.
    const cold = new Map();
    const cached = await adapter.readCachedSalesSnapshot('akb48-69th', { now: () => t0 + 60_000, cache: cold });
    assert.equal(cached.status, 'fresh');
    assert.equal(cached.fromCache, true);
    assert.deepEqual(cached.data, live.data);
    assert.equal(calls.length, 4, 'reading the cache makes no request');
    const later = await adapter.readCachedSalesSnapshot('akb48-69th', { now: () => t0 + 40 * 60_000, cache: new Map() });
    assert.equal(later.status, 'stale', 'past the refresh window it is shown as stale with its true fetch time');
    assert.equal(later.fetchedAt, '2030-01-01T00:00:00.000Z');
    assert.equal(await adapter.readCachedSalesSnapshot('akb48-69th', { now: () => t0 + 25 * 3600_000, cache: new Map() }), null, 'older than a day: not used');
    assert.equal(await adapter.readCachedSalesSnapshot('unknown-event', { cache: new Map() }), null);
    // Only the public database exists: the ticket database was never created.
    const names = [...globalThis.indexedDB.databases.keys()];
    assert.deepEqual(names, ['ticketly-public-cache']);
  } finally { delete globalThis.indexedDB; }
});

test('a damaged or foreign persisted sales entry is ignored', async () => {
  const { createFakeIndexedDB } = await import('./fake-idb.mjs');
  globalThis.indexedDB = createFakeIndexedDB();
  try {
    const { writePublic } = await import('../src/storage/public-cache.mjs');
    const adapter = await import('../src/sales/adapter.mjs');
    const now = Date.parse('2030-01-01T01:00:00.000Z');
    const entry = patch => ({ schema: 1, slug: 'akb48-69th', fetchedAt: now - 1000, readAt: now - 1000, data: sales, ...patch });
    for (const bad of [
      entry({ data: { ...sales, members: [{ nope: true }] } }), entry({ schema: 2 }), entry({ slug: 'other' }), entry({ fetchedAt: now + 10_000 }),
      entry({ data: { ...sales, membersecs: 'x' } }), 'text', null,
    ]) {
      await writePublic('sales:v1:akb48-69th', bad);
      assert.equal(await adapter.readCachedSalesSnapshot('akb48-69th', { now: () => now, cache: new Map() }), null, JSON.stringify(bad)?.slice(0, 60));
    }
    await writePublic('sales:v1:akb48-69th', entry({}));
    assert.ok(await adapter.readCachedSalesSnapshot('akb48-69th', { now: () => now, cache: new Map() }));
  } finally { delete globalThis.indexedDB; }
});

test('public cache failures degrade to "no cache", never to an error', async () => {
  const { readPublic, writePublic } = await import('../src/storage/public-cache.mjs');
  const broken = { open() { throw new Error('SecurityError'); } };
  assert.equal(await readPublic('x', broken), null);
  assert.equal(await writePublic('x', { a: 1 }, broken), false);
  assert.equal(await readPublic('x', undefined), null);
});

test('the sales and lottery views paint cached data once and only then revalidate silently', () => {
  const sales = fs.readFileSync(path.join(root, 'src/ui/sales.mjs'), 'utf8');
  const lottery = fs.readFileSync(path.join(root, 'src/ui/lottery-planner.mjs'), 'utf8');
  assert.match(sales, /readCached\(requestSlug\)/);
  assert.match(sales, /refresh\(\{ silent: true \}\)/);
  assert.match(lottery, /refresh\(false, \{ silent: hadCache \}\)/);
  assert.match(lottery, /Promise\.all\(\[\s*loadLotteryPlannerState/, 'version-bound drafts and receipts are read atomically alongside cached sales');
});
