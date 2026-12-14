// Firebase cost MODEL (arithmetic, NOT measurement). Record counts/sizes come from tools/measure-granularity.mjs (MEASURED).
// Prices: Firestore Standard listed default rates (cloud.google.com/firestore/pricing, fetched 2026-10-15).
// Billing rules used (official docs): min 1 read per query; listener bills a read per doc added/updated into the result set;
// persistence on + listener disconnected >30 min => billed as a brand-new query; count() = 1 read per 1000 index entries (min 1).
// UNKNOWN (no official statement found): whether a fresh page load re-attaching a listener resumes without re-billing;
// whether reads served from the local cache are billed. These are modeled as LOW (resume works) and HIGH (every session re-reads).
export const PRICE = { readPer100k: 0.03, writePer100k: 0.09, freeReadsDay: 50000, freeWritesDay: 20000, storagePerGiBMonth: 0.000205479 * 730, freeStorageGiB: 1 };
export const MEASURED = {
  100: { records: 310, buckets: 12, kb: 143.7 }, 1000: { records: 2740, buckets: 102, kb: 1394.7 },
  2000: { records: 4520, buckets: 122, kb: 2278.5 }, 5000: { records: 13340, buckets: 302, kb: 6875.9 },
};
export const A = {
  sessions: { 10: 4, 30: 8 }, // sessions per day separated by >30 min (ASSUMPTION)
  editTickets: 5, recPerTicket: 2.7, // records touched per ticket edit (from MEASURED ratio)
  bigEdit: 100, bigEditBuckets: 10, dailyAdds: 5, dailyDeletes: 1,
};
const recs = n => Math.round(n * A.recPerTicket);
// per user per day. otherDevice=true => the second device receives the edit once.
export const DESIGNS = {
  'A-hi  per-record docs, SDK cache + collection listener, every session re-reads (UNKNOWN worst)': (m, o, S) => ({ reads: S * m.records + recs(A.editTickets), writes: recs(A.editTickets), first: m.records }),
  'A-lo  per-record docs, SDK cache + collection listener, resume works (UNKNOWN best)': (m, o, S) => ({ reads: S * 1 + recs(A.editTickets), writes: recs(A.editTickets), first: m.records }),
  'B     per-record docs + ua cursor listener + count() audit per session': (m, o, S) => ({ reads: S * (1 + Math.max(1, Math.ceil(m.records / 1000))) + recs(A.editTickets), writes: recs(A.editTickets), first: m.records }),
  'C     day-bucket docs + head doc': (m, o, S) => ({ reads: o * 1 + 1 + 2, writes: 3, first: m.buckets + 1 }),
};
export function perUser(name, tickets, opens) { const m = MEASURED[tickets]; return DESIGNS[name](m, opens, A.sessions[opens]); }
export const money = (r, w) => +(Math.max(0, r - PRICE.freeReadsDay) / 1e5 * PRICE.readPer100k * 30 + Math.max(0, w - PRICE.freeWritesDay) / 1e5 * PRICE.writePer100k * 30).toFixed(2);
// Scenario table helpers
export function bigEdit(name, tickets) {
  const m = MEASURED[tickets];
  if (name.startsWith('C')) return { writes: A.bigEditBuckets + 1, otherDeviceReads: A.bigEditBuckets + 1 };
  return { writes: recs(A.bigEdit), otherDeviceReads: recs(A.bigEdit) };
}
export function firstLoginWrites(name, tickets) { const m = MEASURED[tickets]; return name.startsWith('C') ? m.buckets + 1 : m.records; }
if (process.argv[1] === new URL(import.meta.url).pathname) {
  console.log('| design | tickets | opens | users | reads/day | writes/day | %free reads | %free writes | $/mo over free |\n|---|---|---|---|---|---|---|---|---|');
  for (const name of Object.keys(DESIGNS)) for (const t of [1000, 2000, 5000]) for (const o of [10, 30]) for (const u of [10, 100, 1000]) {
    const p = perUser(name, t, o), r = p.reads * u, w = p.writes * u;
    console.log(`| ${name.slice(0, 5).trim()} | ${t} | ${o} | ${u} | ${r.toLocaleString()} | ${w.toLocaleString()} | ${(100 * r / PRICE.freeReadsDay).toFixed(0)}% | ${(100 * w / PRICE.freeWritesDay).toFixed(0)}% | ${money(r, w)} |`);
  }
  console.log('\nFIRST LOGIN reads=writes per user'); for (const name of Object.keys(DESIGNS)) for (const t of [100, 1000, 2000, 5000]) console.log(name.slice(0, 5), t, perUser(name, t, 10).first, 'reads;', firstLoginWrites(name, t), 'writes');
  console.log('\nEDIT 100 TICKETS'); for (const name of Object.keys(DESIGNS)) console.log(name.slice(0, 5), JSON.stringify(bigEdit(name, 2000)));
  console.log('\nSTORAGE payload GiB (index overhead UNKNOWN)'); for (const t of [1000, 2000, 5000]) for (const u of [10, 100, 1000]) console.log(t, u, (MEASURED[t].kb * u / 1048576).toFixed(2));
}
