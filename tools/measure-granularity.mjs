// Real measurement: synthetic tickets through the REAL import pipeline into IndexedDB (in-memory), then the real
// record mapping. Reports record counts and serialized sizes per granularity option.
import { createFakeIndexedDB } from '../tests/fake-idb.mjs';
import { openTicketlyDb, TICKETLY_STORES } from '../src/storage/indexeddb.mjs';
import { prepareImport, confirmImport } from '../src/import/pipeline.mjs';
import { loadTicketSnapshot } from '../src/services/tickets.mjs';
import { physicalList, shopDetails } from '../tests/withlive-fixtures.mjs';
import { explode } from '../src/cloud/codec.mjs';

const members = Array.from({ length: 40 }, (_, i) => `テスト${String.fromCharCode(0x3042 + (i % 40))}${i}子`);
async function build(totalTickets, days) {
  const db = await openTicketlyDb(createFakeIndexedDB());
  let made = 0, d = 0;
  const t0 = Date.now();
  while (made < totalTickets) {
    const date = new Date(Date.UTC(2026, 0, 3 + (d % days))).toISOString().slice(0, 10); d += 1;
    const rows = [];
    for (let k = 0; k < 10 && made < totalTickets; k += 1) {
      const qty = 1 + (k % 4); rows.push({ m: members[(d * 7 + k) % members.length], part: 1 + (k % 6), qty, date, venue: 'テスト会場' }); made += 1;
    }
    const half = d % 2 === 0;
    const text = half ? physicalList(rows) : shopDetails(rows.map(r => ({ m: r.m, part: r.part, won: r.qty, date: `${date.slice(0,4)}年${+date.slice(5,7)}月${+date.slice(8,10)}日`, venue: r.venue })), { number: 'TEST-' + String(d).padStart(7, '0') });
    const snap = await loadTicketSnapshot(db);
    const prepared = await prepareImport(text, { source: half ? 'withlive_physical' : 'official_shop_details', existingRecords: snap.ticketLots });
    await confirmImport(db, prepared, { recordIds: prepared.records.filter(r => r.valid).map(r => r.sourceRecordId) }, snap.revision);
  }
  const importMs = Date.now() - t0;
  const stores = await new Promise(res => { const tx = db.transaction(TICKETLY_STORES, 'readonly'); const out = {}; let n = TICKETLY_STORES.length;
    for (const s of TICKETLY_STORES) { const r = tx.objectStore(s).getAll(); r.onsuccess = () => { out[s] = r.result; if (--n === 0) res(out); }; } });
  return { stores, importMs };
}
const size = v => Buffer.byteLength(JSON.stringify(v));
for (const [n, days] of [[100, 10], [1000, 100], [2000, 120], [5000, 300]]) {
  const { stores, importMs } = await build(n, days);
  const records = [...explode(stores).values()];
  const byNs = {};
  for (const r of records) { byNs[r.ns] ||= { count: 0, bytes: 0 }; byNs[r.ns].count++; byNs[r.ns].bytes += size(r.payload); }
  const total = records.reduce((s, r) => s + size(r.payload), 0);
  // Bucket by event date: lots carry eventDate; applications/sourceLinks/events follow their lot/event.
  const lotDate = new Map(stores.ticketLots.map(l => [l.id, l.eventDate || 'undated']));
  const eventDate = new Map(stores.events.map(e => [e.id, e.date || 'undated']));
  const bucketOf = r => {
    const p = r.payload;
    if (r.ns === 'ticketLots') return p.eventDate || 'undated';
    if (r.ns === 'events') return p.date || 'undated';
    if (r.ns === 'applications') return eventDate.get(p.eventId) || 'undated';
    if (r.ns === 'sourceLinks') return lotDate.get(p.ticketLotId) || 'undated';
    if (r.ns === 'members') return '#members';
    if (r.ns === 'importBatches') return '#imports';
    return '#other';
  };
  const buckets = new Map();
  for (const r of records) { const b = bucketOf(r); buckets.set(b, (buckets.get(b) || 0) + size(r.payload) + 60); }
  const sizes = [...buckets.values()].sort((a, b) => b - a);
  console.log(JSON.stringify({ tickets: n, eventDays: days, lots: stores.ticketLots.length, records: records.length, totalKB: +(total / 1024).toFixed(1),
    perNs: Object.fromEntries(Object.entries(byNs).map(([k, v]) => [k, `${v.count} / ${(v.bytes / v.count).toFixed(0)}B avg`])),
    dayBuckets: buckets.size, largestBucketKB: +(sizes[0] / 1024).toFixed(1), medianBucketKB: +(sizes[Math.floor(sizes.length / 2)] / 1024).toFixed(1), importMs }));
}
