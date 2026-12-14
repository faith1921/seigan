import { observeWithLive, normalizeLedger, slotFields, slotKey, slotsCompatible } from '../domain/withlive-ledger.mjs';

/**
 * Safety net for the unchanged "匯入券數" path once WithLIVE reconcile has taken over a slot.
 * Quick import identifies a ticket lot by its content (including the quantity), so pasting a list that reconcile
 * already folded in would add the same tickets a second time. For WithLIVE pastes only:
 *   - a slot whose pasted total equals what the latest confirmed reconcile observed is `reflected` (already counted);
 *   - a slot that reconcile manages but whose total differs is `blocked` (the user must use reconcile to change it);
 *   - everything else is untouched, so quick import behaves exactly as before for users who never used reconcile.
 * Exact duplicates of stored lots are left to the importer's normal duplicate handling.
 */
export function guardNormalImport(prepared, snapshot) {
  const verdict = { reflected: [], blocked: [], messages: [] };
  if (!prepared || !String(prepared.source || '').startsWith('withlive_')) return verdict;
  const ledger = normalizeLedger(snapshot?.withliveLedger);
  const latest = [];
  for (const entry of ledger.snapshots) {
    if (entry.revertedAt) continue;
    for (const count of entry.counts || []) latest.push({ fields: slotFields(count.slot), count: count.count });
  }
  // Slots that reconcile changed without ever "observing" them (e.g. removed by a complete paste) are managed too.
  const adjusted = ledger.adjustments.filter(entry => !entry.revertedAt).map(entry => slotFields({ ...entry.slot, date: entry.slot.date }));
  if (!latest.length && !adjusted.length) return verdict;

  const storedIds = new Set((snapshot.ticketLots || []).map(lot => lot.id));
  const candidates = (prepared.records || []).filter(record => record.valid && record.ticketLot);
  const observed = observeWithLive(candidates.map(record => ({ ...record, eventDate: record.eventDate, totalQuantity: record.totalQuantity })));
  for (const item of observed.values()) {
    // The most recent confirmed observation that covers this slot wins.
    const match = [...latest].reverse().find(entry => slotsCompatible(item.fields, entry.fields));
    if (!match && !adjusted.some(fields => slotsCompatible(item.fields, fields))) continue;
    const records = candidates.filter(record => slotKey(slotFields({ ...record, date: record.eventDate })) === item.key);
    const fresh = records.filter(record => !storedIds.has(record.ticketLot.id));
    if (!fresh.length) continue;
    if (match && item.count === match.count) verdict.reflected.push(...fresh);
    else verdict.blocked.push(...fresh);
  }
  if (verdict.reflected.length) verdict.messages.push(`${verdict.reflected.length} 筆已由「WithLIVE 更新比對」反映，已略過以免重複計券。`);
  if (verdict.blocked.length) verdict.messages.push(`${verdict.blocked.length} 筆屬於已由「WithLIVE 更新比對」管理的券位，張數與上次確認不同；請開啟更新比對模式確認差異，一般匯入不會寫入這些券。`);
  return verdict;
}
