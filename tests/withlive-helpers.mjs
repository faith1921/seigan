// Synthetic WithLIVE lists and in-memory snapshots. No real tickets, names or serial numbers.
import { prepareImport } from '../src/import/pipeline.mjs';

export function liveText(rows, { online = false } = {}) {
  if (online) {
    return ['Reserved events', ...rows.flatMap(r => [r.used || '未使用', r.m, `${r.title || 'オンラインお話し会'}`, 'サインA', r.date || '2026-12-13', `${r.part}部`, `${r.qty}枚`, '10:30~'])].join('\n');
  }
  return ['電子チケット一覧', '開催前/開催中', '過去分', ...rows.flatMap(r => [
    r.m, `2ショット写真会（${r.venue || '会場A'}/${r.benefit || '色紙サイン'}）`, 'サイン会 × 0', '抽選済み× 1', '未抽選× 0', '推し増し × 0',
    r.date || '2026-12-13', `${r.part}部`, '10:30~', `${r.qty}枚`, r.used || '未使用'])].join('\n');
}

export function emptySnapshot() {
  return { events: [], members: [], applications: [], ticketLots: [], deletedRecords: [], sourceLinks: [], transfers: [], revision: 0, withliveLedger: null };
}

/** What the existing quick import would have stored for these pastes. */
export async function snapshotFromPastes(texts, source = 'withlive_physical') {
  const snapshot = emptySnapshot();
  for (const text of texts) {
    const prepared = await prepareImport(text, { source });
    for (const record of prepared.records) {
      if (!record.valid) continue;
      if (!snapshot.ticketLots.some(lot => lot.id === record.ticketLot.id)) snapshot.ticketLots.push(record.ticketLot);
      if (!snapshot.events.some(event => event.id === record.event.id)) snapshot.events.push(record.event);
      if (!snapshot.members.some(member => member.id === record.member.id)) snapshot.members.push(record.member);
    }
  }
  return snapshot;
}

/** Many synthetic members on one day, summing to exactly `total` tickets. */
export function bulkRows(total, { members = 20, date = '2026-12-13', venue = '会場A' } = {}) {
  const rows = [];
  let left = total;
  for (let i = 0; i < members; i += 1) {
    const qty = i === members - 1 ? left : Math.floor(total / members);
    left -= qty;
    rows.push({ m: `テスト${String.fromCharCode(0x3042 + i)}子`, part: (i % 6) + 1, qty, date, venue });
  }
  return rows;
}
