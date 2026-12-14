// An in-memory stand-in for the app that drives the REAL parsing, guard, reconcile, transfer and statistics code.
// Only the IndexedDB writes are mimicked (confirmImport semantics: add if absent, never revive tombstones).
import { prepareImport } from '../src/import/pipeline.mjs';
import { normalizeImportedRecord } from '../src/domain/model.mjs';
import { calculateStatistics } from '../src/services/statistics.mjs';
import { buildTransferEntry } from '../src/services/tickets.mjs';
import { applyReconcile, defaultDecisions, prepareReconcile, undoLatestUpdate } from '../src/services/withlive-reconcile.mjs';
import { calculateAcquisitionStats } from '../src/services/withlive-stats.mjs';

let guardModule = null;
try { guardModule = await import('../src/services/withlive-import-guard.mjs'); } catch { guardModule = null; }

const MUTABLE = ['ticketLots', 'events', 'members', 'applications', 'deletedRecords', 'sourceLinks', 'transfers'];
export class World {
  constructor() {
    this.snapshot = { events: [], members: [], applications: [], ticketLots: [], deletedRecords: [], sourceLinks: [], transfers: [], revision: 0, withliveLedger: null };
    this.clock = 0;
  }
  now() { this.clock += 1; return new Date(Date.UTC(2026, 9, 14, 0, 0, this.clock)).toISOString(); }
  bump() { this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }; }
  clone() { return JSON.parse(JSON.stringify(this.snapshot)); }
  restore(copy) { this.snapshot = JSON.parse(JSON.stringify(copy)); }

  /** The unchanged "匯入券數" path (plus the safety guard when one exists). Returns what was saved. */
  async normalImport(text, source, { guard = true } = {}) {
    const prepared = await prepareImport(text, { source, existingRecords: this.snapshot.ticketLots });
    const duplicateIds = new Set((prepared.duplicates || []).map(row => row.sourceRecordId));
    let blocked = [];
    let reflected = [];
    let wanted = prepared.records.filter(record => record.valid && !duplicateIds.has(record.sourceRecordId));
    if (guard && guardModule) {
      const verdict = guardModule.guardNormalImport(prepared, this.snapshot);
      blocked = verdict.blocked; reflected = verdict.reflected;
      const skip = new Set([...verdict.blocked, ...verdict.reflected].map(row => row.sourceRecordId));
      wanted = wanted.filter(record => !skip.has(record.sourceRecordId));
    }
    const tombstoned = new Set(this.snapshot.deletedRecords.filter(row => row.status !== 'restored').map(row => String(row.originalId)));
    let savedLots = 0;
    const next = this.clone();
    for (const record of wanted) {
      if (!record.event || !record.member) continue;
      if (!next.members.some(m => m.id === record.member.id)) next.members.push(record.member);
      if (!next.events.some(e => e.id === record.event.id)) next.events.push(record.event);
      if (!record.ticketLot) continue;
      if (next.ticketLots.some(lot => lot.id === record.ticketLot.id) || tombstoned.has(record.ticketLot.id)) continue;
      next.ticketLots.push(record.ticketLot); savedLots += 1;
    }
    this.snapshot = { ...next, revision: this.snapshot.revision + (savedLots ? 1 : 0) };
    return { savedLots, blocked, reflected, prepared };
  }

  previewReconcile(text, options = {}) { return prepareReconcile(text, this.snapshot, options); }
  /** Confirm a reconcile. `pick(item)` -> true/false/undefined overrides; default: accept every change. */
  reconcile(text, { complete = false, pick = () => true, reasons = {}, transfers = false, expectNoChange = false } = {}) {
    const preview = this.previewReconcile(text, { complete });
    if (!preview.ok) return { preview, applied: false };
    const decisions = defaultDecisions(preview);
    for (const item of preview.items) {
      const actionable = ['increase', 'new', 'decrease', 'absent', 'usage'].includes(item.status);
      if (actionable) { const verdict = pick(item); if (verdict !== undefined) decisions.include[item.id] = Boolean(verdict); }
      if (reasons[item.slot.memberName]) decisions.reason[item.id] = reasons[item.slot.memberName];
    }
    if (transfers) for (const s of preview.suggestions) decisions.transfers[s.id] = true;
    const result = applyReconcile(this.snapshot, preview, decisions, this.now());
    if (!result.noChange) this.snapshot = { ...result.snapshot, revision: this.snapshot.revision + 1 };
    return { preview, result, applied: !result.noChange };
  }
  undo() {
    const result = undoLatestUpdate(this.snapshot, this.now());
    this.snapshot = { ...this.snapshot, withliveLedger: result.ledger, transfers: result.transfers, revision: this.snapshot.revision + 1 };
  }
  transfer({ fromName, part, toName, toPart, quantity }) {
    const row = this.rows().find(r => r.memberName === fromName && r.part === part && !r.transferId);
    if (!row) throw new Error(`no source row ${fromName}/${part}`);
    const dest = this.snapshot.members.find(m => m.name === toName);
    const { entry, createdMember } = buildTransferEntry(this.snapshot, {
      sourceId: row.id, destinationMemberId: dest ? dest.id : '__new__', destinationMemberName: toName, destinationPart: toPart, quantity });
    const members = createdMember ? [...this.snapshot.members, createdMember] : this.snapshot.members;
    this.snapshot = { ...this.snapshot, members, transfers: [...this.snapshot.transfers, entry], revision: this.snapshot.revision + 1 };
    return entry;
  }
  reverseTransfer(id) {
    this.snapshot = { ...this.snapshot, transfers: this.snapshot.transfers.map(t => t.id === id ? { ...t, reversedAt: this.now() } : t), revision: this.snapshot.revision + 1 };
  }
  /** Recycle bin: same shape the real softDeleteTicket writes. */
  recycle(lotId) {
    const at = this.now();
    this.snapshot = { ...this.snapshot,
      ticketLots: this.snapshot.ticketLots.map(l => l.id === lotId ? { ...l, deletedAt: at } : l),
      deletedRecords: [...this.snapshot.deletedRecords, { id: `del-${lotId}`, originalId: lotId, status: 'deleted', deletedAt: at }],
      revision: this.snapshot.revision + 1 };
  }
  /** Synthetic Official Shop win (never a real application). */
  shopWin({ m, part, qty, date, venue = 'テスト会場', name = '2ショット写真会', format = 'physical', activity = 'photo', id }) {
    const recordId = id || `shop-${m}-${part}-${date}-${qty}`;
    const record = normalizeImportedRecord({ memberName: m, part, eventDate: date, eventDateText: date, eventDateConfidence: 'confirmed', eventName: name, venue,
      format, activityType: activity, wonQuantity: qty, appliedQuantity: qty, ownedQuantity: null, paymentStatus: 'paid' }, { kind: 'official_shop_details', sourceRecordId: recordId });
    const next = this.clone();
    if (!next.members.some(x => x.id === record.member.id)) next.members.push(record.member);
    if (!next.events.some(x => x.id === record.event.id)) next.events.push(record.event);
    if (record.ticketLot && !next.ticketLots.some(l => l.id === record.ticketLot.id)) next.ticketLots.push(record.ticketLot);
    if (record.application && !next.applications.some(a => a.id === record.application.id)) next.applications.push(record.application);
    this.snapshot = { ...next, revision: this.snapshot.revision + 1 };
    return record;
  }

  /** The real Official Shop 応募詳細 parser + the unchanged save semantics. */
  async shopImport(text) { return this.normalImport(text, 'official_shop_details'); }

  stats(filters) { return calculateStatistics(this.snapshot, filters); }
  rows() { return this.stats().rows; }
  total() { return this.stats().summary.ownedQuantity; }
  /** owned/attended/remaining by "date|member|part" (transfers and adjustments included). */
  byslot() {
    const out = {};
    for (const row of this.rows()) {
      const key = `${row.eventDate}|${row.memberName}|${row.part}`;
      const cur = out[key] || { owned: 0, attended: 0, remaining: 0 };
      cur.owned += row.ownedQuantity || 0; cur.attended += row.attendedQuantity || 0; cur.remaining += row.remainingQuantity ?? ((row.ownedQuantity || 0) - (row.attendedQuantity || 0));
      out[key] = cur;
    }
    return out;
  }
  owned(date, name, part) { return this.byslot()[`${date}|${name}|${part}`]?.owned || 0; }
  acquisition(filters) { return calculateAcquisitionStats(this.snapshot, filters); }
}
export { MUTABLE };
