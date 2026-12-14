import { calculateStatistics } from './statistics.mjs';
import { buildTransferEntry, loadTicketSnapshot } from './tickets.mjs';
import { detectImportSource, parseSource } from '../import/pipeline.mjs';
import { normalizeImportedRecord } from '../domain/model.mjs';
import { transact } from '../storage/indexeddb.mjs';
import { hashText } from '../utils/fingerprint.mjs';
import {
  MAX_SNAPSHOT_HISTORY, NEGATIVE_REASONS, POSITIVE_REASONS, WITHLIVE_LEDGER_KEY,
  compactName, diffHoldings, normalizeLedger, observeWithLive, shopQuantity, slotFields, slotKey, snapshotFingerprint, suggestTransfers, specialDrawingForRow,
} from '../domain/withlive-ledger.mjs';

const TRANSFERS_KEY = 'ticketly-transfers-v1';
const MAX_QUANTITY = 100_000;

function fail(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** Transfers silently stop applying when their source loses tickets; never let a ledger change cause that unnoticed. */
function assertTransfersIntact(before, after, message) {
  const ids = snapshot => new Set(calculateStatistics(snapshot).rows.map(row => row.transferId).filter(Boolean));
  const now = ids(after);
  for (const id of ids(before)) if (!now.has(id)) throw fail(message, 'TRANSFER_BROKEN');
}

function failure(error, extra = {}) {
  return { ok: false, error, blocked: true, items: [], suggestions: [], summary: null, warnings: [], ...extra };
}

/**
 * Parse a pasted WithLIVE list and compare it with the holdings Starwish already projects.
 * Nothing is written. `complete` means "this paste is the whole list for the dates it covers", which is the
 * only situation in which a slot missing from the paste may be proposed as reduced.
 */
export function prepareReconcile(text, snapshot, { complete = false, todayJapan } = {}) {
  if (typeof text !== 'string' || !text.trim()) return failure('請先貼上 WithLIVE 券清單。');
  const detected = detectImportSource(text);
  if (!['withlive_physical', 'withlive_online'].includes(detected.source)) {
    return failure(detected.source?.startsWith('official_shop')
      ? 'WithLIVE 更新比對模式只接受 WithLIVE 電子券清單，不接受 Official Shop 資料；請關閉此模式後用一般匯入。'
      : '無法辨識為 WithLIVE 電子券清單，請貼上完整內容。');
  }
  let parsed;
  try { parsed = parseSource(text, detected.source); }
  catch (error) { return failure(error?.message || '解析失敗'); }
  if (!parsed.records.length) return failure(parsed.warnings[0] || '找不到任何 WithLIVE 券。', { warnings: parsed.warnings });

  const problems = [...parsed.warnings];
  const records = [];
  parsed.records.forEach((row, index) => {
    const label = `第 ${index + 1} 筆`;
    if (row.validationErrors?.length) return;
    try {
      const normalized = normalizeImportedRecord(row, { kind: detected.source, sourceRecordId: `reconcile-${index}` });
      if (!normalized.event.date || !Number.isSafeInteger(row.totalQuantity)
          || (!Number.isSafeInteger(row.part) && row.partLabel !== '振替部')) {
        problems.push(`${label}：日期、部別或張數不完整`);
        return;
      }
      records.push({ ...row, event: normalized.event, member: normalized.member });
    } catch (error) { problems.push(`${label}：${error?.message || '格式無效'}`); }
  });
  if (problems.length || records.length !== parsed.records.length) {
    return failure('貼上的內容有無法辨識的券，為避免誤判增減，這次不會提交任何資料。請確認內容完整後再貼一次。',
      { warnings: problems, source: detected.source });
  }

  const format = detected.source === 'withlive_online' ? 'online' : 'physical';
  const observed = observeWithLive(records);
  const tombstoned = new Set((snapshot.deletedRecords || []).filter(row => row?.status !== 'restored' && !row?.restoredAt).map(row => String(row.originalId)));
  const eventsById = new Map((snapshot.events || []).map(event => [event.id, event]));
  const membersById = new Map((snapshot.members || []).map(member => [member.id, member]));
  const deletedSlots = (snapshot.ticketLots || []).filter(lot => lot.deletedAt || tombstoned.has(String(lot.id))).map(lot => slotFields({
    eventDate: lot.eventDate || eventsById.get(lot.eventId)?.date, memberName: membersById.get(lot.memberId)?.name, part: lot.part,
    partLabel: lot.partLabel, sessionTime: lot.sessionTime,
    format: lot.format || eventsById.get(lot.eventId)?.format, activityType: lot.activityType || eventsById.get(lot.eventId)?.activityType,
    venue: eventsById.get(lot.eventId)?.venue,
  }));
  const projectedRows = calculateStatistics(snapshot).rows;
  const items = diffHoldings(observed, projectedRows, { complete, format, deletedSlots });
  const lotsById = new Map((snapshot.ticketLots || []).map(lot => [String(lot.id), lot]));
  const rowById = new Map(projectedRows.map(row => [String(row.id), row]));
  for (const item of items) {
    if (item.status !== 'unchanged' || !item.hasBase) continue;
    const prev = item.rowIds.map(id => rowById.get(String(id))).filter(Boolean)
      .map(row => specialDrawingForRow(row, lotsById, snapshot.withliveLedger, { todayJapan }));
    const beforeWins = prev.reduce((n, state) => n + state.wins, 0);
    const beforePending = prev.reduce((n, state) => n + state.pending, 0);
    const beforeState = prev.some(state => state.state === 'drawn') ? 'drawn'
      : prev.some(state => state.state === 'pending') ? 'pending'
        : prev.some(state => state.state === 'inferred') ? 'inferred' : 'unknown';
    const after = observed.get(item.id)?.special;
    // A zero-prize WithLIVE observation is still proof of drawing completion.
    // A Shop-only pending/inferred draw must be confirmable even when 0 → 0.
    if (after && (beforeWins !== after.wins
      || (['pending', 'inferred'].includes(beforeState) && after.state === 'drawn'))) {
      item.status = 'special';
      item.specialBefore = { wins: beforeWins, pending: beforePending, state: beforeState };
      item.specialAfter = after;
    }
  }
  const suggestions = suggestTransfers(items);
  const byStatus = status => items.filter(item => item.status === status);
  const summary = {
    increase: items.filter(item => item.delta > 0 && ['increase', 'new'].includes(item.status)).reduce((sum, item) => sum + item.delta, 0),
    decrease: items.filter(item => item.delta < 0 && ['decrease', 'absent'].includes(item.status)).reduce((sum, item) => sum - item.delta, 0),
    unchanged: byStatus('unchanged').length,
    changed: items.filter(item => ['increase', 'new', 'decrease', 'absent', 'usage', 'special'].includes(item.status)).length,
    usage: items.filter(item => item.usedDelta > 0 && item.status !== 'absent').reduce((sum, item) => sum + item.usedDelta, 0),
    transferGroups: suggestions.length,
    pending: items.filter(item => ['pending', 'ambiguous'].includes(item.status)).length,
  };
  const recordBySlot = new Map();
  for (const record of records) {
    const key = slotKey(slotFields({ ...record, date: record.event.date }));
    if (key && !recordBySlot.has(key)) recordBySlot.set(key, { event: record.event, member: record.member });
  }
  return {
    ok: true, blocked: false, error: '', source: detected.source, format, complete: Boolean(complete),
    recordCount: records.length, warnings: [], items, suggestions, summary,
    dates: [...new Set([...observed.values()].map(item => item.fields.date))].sort(),
    fingerprint: snapshotFingerprint(observed, { complete }),
    counts: [...observed.values()].map(item => ({ key: item.key, slot: item.slot, count: item.count, benefits: item.benefits, special: item.special })),
    entities: Object.fromEntries(recordBySlot),
    revision: snapshot.revision ?? 0,
  };
}

/**
 * Conservative defaults: additions are pre-selected, reductions and transfers need an explicit tick.
 * A declared-complete paste is the only truth about what is held, so the holdings it does not list (and the
 * ones it lists with fewer tickets) are pre-selected as reduced. Nothing is deleted: every change is a ledger
 * adjustment that can be undone, and transfers still wait for an explicit tick.
 */
export function defaultDecisions(preview) {
  const include = {};
  const reason = {};
  // Both sides of a suspected transfer wait for the user: applying only the gain would inflate the total.
  const unreflectedDates = new Set((preview.items || []).filter(item => item.unreflectedTransfer).map(item => item.fields.date));
  const inSuggestion = new Set((preview.suggestions || []).flatMap(suggestion => [suggestion.fromId, suggestion.toId]));
  for (const item of preview.items || []) {
    include[item.id] = ((item.delta > 0 && ['increase', 'new'].includes(item.status) && !item.previouslyDeleted && !item.venueMismatch
      && !unreflectedDates.has(item.fields.date)) || item.status === 'usage' || item.status === 'special'
      || (preview.complete === true && ['decrease', 'absent'].includes(item.status) && item.delta < 0 && !unreflectedDates.has(item.fields.date)))
      && !inSuggestion.has(item.id);
    reason[item.id] = 'unconfirmed';
  }
  return { include, reason, transfers: {} };
}

function resolveMember(members, slot) {
  const exact = members.find(member => String(member.id) === String(slot.memberId));
  if (exact) return { member: exact, created: null };
  const byName = members.filter(member => compactName(member.name) === compactName(slot.memberName));
  if (byName.length === 1) return { member: byName[0], created: null };
  if (byName.length > 1) throw fail(`有多位同名成員「${slot.memberName}」，請先於轉券或匯入時確認成員身分`, 'AMBIGUOUS_MEMBER');
  return { member: null, created: { id: slot.memberId, name: slot.memberName, group: '', aliases: [] } };
}

/**
 * Pure application of the user's decisions. Returns the new ledger, transfers and entities to write,
 * plus the resulting snapshot so callers and tests can verify holdings without a database.
 */
export function applyReconcile(snapshot, preview, decisions = {}, now = new Date().toISOString()) {
  if (!preview?.ok || preview.blocked) throw fail('比對結果無法提交', 'RECONCILE_BLOCKED');
  const include = decisions.include || {};
  const reasons = decisions.reason || {};
  const chosen = (preview.items || []).filter(item => include[item.id] === true
    && ['increase', 'new', 'decrease', 'absent', 'usage', 'special'].includes(item.status) && (item.delta !== 0 || item.usedDelta > 0 || item.status === 'special'));
  const ledger = normalizeLedger(snapshot.withliveLedger);
  const working = { ...snapshot, members: [...snapshot.members], transfers: [...(snapshot.transfers || [])], withliveLedger: ledger };
  const residual = new Map(chosen.map(item => [item.id, item.delta]));
  const createdMembers = new Map();
  const ledgerStamp = hashText(`${preview.fingerprint}|${now}|${snapshot.revision}`);
  const snapshotId = `wl-${ledgerStamp}`;

  const addMember = member => { if (member && !working.members.some(row => row.id === member.id)) { working.members.push(member); createdMembers.set(member.id, member); } };
  const newTransfers = [];
  // Tickets already promised to an earlier suggestion in this apply: `row.available` is a preview-time number,
  // so two suggestions drawing on one loss item must not both spend the same unused tickets.
  const drawn = new Map();
  const availableNow = row => row.available - (drawn.get(row.id) || 0);
  for (const suggestion of preview.suggestions || []) {
    if (decisions.transfers?.[suggestion.id] !== true) continue;
    const from = chosen.find(item => item.id === suggestion.fromId);
    const to = chosen.find(item => item.id === suggestion.toId);
    if (!from || !to) continue;
    const quantity = Math.min(suggestion.quantity, -residual.get(from.id), residual.get(to.id));
    if (quantity <= 0) continue;
    // One transfer entry per source row: prefer a single row that covers it, otherwise draw down the rows in turn.
    const single = from.rows.find(row => availableNow(row) >= quantity);
    const draws = [];
    if (single) draws.push([single, quantity]);
    else {
      let left = quantity;
      for (const row of [...from.rows].sort((a, b) => availableNow(b) - availableNow(a))) {
        const take = Math.min(left, availableNow(row));
        if (take > 0) { draws.push([row, take]); left -= take; }
      }
      if (left > 0) throw fail('找不到足夠的可轉出來源持券', 'TRANSFER_SOURCE');
    }
    for (const [row, take] of draws) drawn.set(row.id, (drawn.get(row.id) || 0) + take);
    for (const [sourceRow, take] of draws) {
      const { member, created } = resolveMember(working.members, to.slot);
      const { entry, createdMember } = buildTransferEntry(working, {
        sourceId: sourceRow.id, destinationMemberId: member ? member.id : (created ? '__new__' : ''),
        destinationMemberName: to.slot.memberName, destinationPart: to.slot.part, quantity: take,
        origin: 'withlive-reconcile', snapshotId,
      });
      addMember(createdMember);
      working.transfers.push(entry);
      newTransfers.push(entry);
    }
    residual.set(from.id, residual.get(from.id) + quantity);
    residual.set(to.id, residual.get(to.id) - quantity);
  }

  const adjustments = [];
  const newEvents = new Map();
  const lotsById = new Map(snapshot.ticketLots.map(lot => [String(lot.id), lot]));
  const projectedRows = new Map(calculateStatistics(snapshot).rows.map(row => [String(row.id), row]));
  for (const item of chosen) {
    const delta = residual.get(item.id);
    const usedDelta = item.status === 'absent' ? 0 : Math.max(0, item.usedDelta || 0);
    if (!delta && !usedDelta) continue;
    if (Math.abs(delta) > MAX_QUANTITY) throw fail('單次增減張數超出上限', 'QUANTITY_RANGE');
    if (delta < 0 && -delta > item.current) throw fail('減少張數不可超過目前持券', 'QUANTITY_RANGE');
    const reason = delta === 0 ? 'attendance' : (reasons[item.id] || 'unconfirmed');
    if (delta !== 0 && !(delta > 0 ? POSITIVE_REASONS : NEGATIVE_REASONS).includes(reason)) throw fail('變動原因與增減方向不符', 'REASON_INVALID');
    // The Official Shop wins that already back this slot; later shop imports for it absorb positive adjustments.
    // "Base" means real imported lots; an earlier adjustment's own synthesized row is not a base.
    const realBase = item.rowIds.some(id => (projectedRows.get(String(id))?.sourceLotIds || []).some(lotId => lotsById.has(String(lotId))));
    const baseShop = shopQuantity(item.rowIds.flatMap(id => (projectedRows.get(String(id))?.sourceLotIds || []).map(lotId => lotsById.get(String(lotId))).filter(Boolean)));
    // Owned tickets of the real (non-transfer, non-synthesized) lots of this slot right now.
    const poolBefore = item.rowIds.reduce((sum, id) => { const r = projectedRows.get(String(id)); return sum + (r && !r.transferId && !r.recordType && Number.isSafeInteger(r.ownedQuantity) ? r.ownedQuantity : 0); }, 0);
    const slot = { ...item.slot };
    if (delta >= 0) {
      const { member, created } = resolveMember(working.members, slot);
      if (member) slot.memberId = member.id;
      addMember(created);
      const entity = preview.entities?.[item.id];
      if (!item.hasBase && entity?.event && !snapshot.events.some(event => event.id === entity.event.id)) newEvents.set(entity.event.id, entity.event);
      if (!item.hasBase && entity?.event) slot.eventId = entity.event.id;
    } else {
      const member = working.members.find(row => compactName(row.name) === compactName(slot.memberName));
      if (member) slot.memberId = member.id;
    }
    adjustments.push({
      id: `adj-${hashText(`${snapshotId}|${item.id}`)}`, snapshotId, slot, delta, reason,
      ...(usedDelta ? { attendedDelta: Math.min(usedDelta, Math.max(0, item.current + delta)) } : {}),
      observed: item.observed, previous: item.current, hadBase: realBase, baseShop, poolBefore,
      ...(item.previouslyDeleted ? { afterDelete: true } : {}), createdAt: now, revertedAt: null,
    });
  }

  if (!adjustments.length && !newTransfers.length && !chosen.some(item => item.status === 'special')) return { noChange: true, snapshot, ledger, transfers: working.transfers, newMembers: [], newEvents: [] };
  const record = {
    id: snapshotId, createdAt: now, fingerprint: preview.fingerprint, complete: preview.complete, format: preview.format,
    dates: preview.dates, counts: (preview.counts || []).filter(count => chosen.some(item => item.id === count.key)), adjustmentIds: adjustments.map(entry => entry.id),
    transferIds: newTransfers.map(entry => entry.id), revertedAt: null,
    summary: { increase: adjustments.filter(e => e.delta > 0).reduce((s, e) => s + e.delta, 0),
      decrease: adjustments.filter(e => e.delta < 0).reduce((s, e) => s - e.delta, 0), transferred: newTransfers.reduce((s, e) => s + e.quantity, 0) },
  };
  const snapshots = [...ledger.snapshots, record];
  // Old snapshots keep their audit header but drop the bulky per-slot counts.
  const trimmed = snapshots.map((entry, index) => index < snapshots.length - MAX_SNAPSHOT_HISTORY ? { ...entry, counts: [] } : entry);
  const nextLedger = { ...ledger, snapshots: trimmed, adjustments: [...ledger.adjustments, ...adjustments] };
  const nextSnapshot = {
    ...working, withliveLedger: nextLedger,
    events: [...snapshot.events, ...newEvents.values()],
  };
  assertTransfersIntact(snapshot, nextSnapshot, '這項變動會讓既有的轉券失效；請先撤銷相關轉券，這次沒有修改任何資料。');
  return {
    noChange: false, snapshot: nextSnapshot, ledger: nextLedger, transfers: working.transfers,
    transfersChanged: newTransfers.length > 0, newMembers: [...createdMembers.values()], newEvents: [...newEvents.values()],
    snapshotRecord: record, adjustments, newTransfers,
  };
}

function writeAll(tx, result) {
  const settings = tx.objectStore('settings');
  settings.put({ key: WITHLIVE_LEDGER_KEY, value: result.ledger });
  if (result.transfersChanged) settings.put({ key: TRANSFERS_KEY, value: result.transfers });
  for (const member of result.newMembers) {
    const members = tx.objectStore('members');
    const request = members.get(member.id);
    request.onsuccess = () => { if (!request.result) members.put(member); };
  }
  for (const event of result.newEvents) {
    const events = tx.objectStore('events');
    const request = events.get(event.id);
    request.onsuccess = () => { if (!request.result) events.put(event); };
  }
}

/** Commit the confirmed differences in ONE revision-guarded transaction: either everything or nothing. */
export async function confirmReconcile(db, preview, decisions, { preflight } = {}) {
  const current = await loadTicketSnapshot(db);
  if (current.revision !== preview.revision) {
    throw fail(`資料已由其他分頁更新（預期版本 ${preview.revision}，目前版本 ${current.revision}）`, 'REVISION_CONFLICT');
  }
  const result = applyReconcile(current, preview, decisions);
  if (result.noChange) return { noChange: true, revision: current.revision };
  // Only a reconcile that actually moves tickets between members (transfers) needs the cloud's transfer checks; adjustments, attendance
  // and everything else stay purely local and work offline. The check runs BEFORE the write, so a refusal leaves everything untouched.
  if (preflight && result.newTransfers.length) await preflight([...new Set(result.newTransfers.map(entry => entry.sourceLotId))]);
  const committed = await transact(db, ['settings', 'members', 'events'], preview.revision, tx => writeAll(tx, result));
  return { noChange: false, revision: committed.revision, snapshotId: result.snapshotRecord.id, summary: result.snapshotRecord.summary };
}

/** Pure undo of the most recent confirmed update (its adjustments and the transfers it created). */
export function undoLatestUpdate(snapshot, now = new Date().toISOString()) {
  const ledger = normalizeLedger(snapshot.withliveLedger);
  const latest = [...ledger.snapshots].reverse().find(entry => !entry.revertedAt);
  if (!latest) throw fail('沒有可撤銷的 WithLIVE 更新', 'NOTHING_TO_UNDO');
  const ids = new Set(latest.adjustmentIds || []);
  const nextLedger = {
    ...ledger,
    snapshots: ledger.snapshots.map(entry => entry.id === latest.id ? { ...entry, revertedAt: now } : entry),
    adjustments: ledger.adjustments.map(entry => ids.has(entry.id) ? { ...entry, revertedAt: now } : entry),
  };
  const transferIds = new Set(latest.transferIds || []);
  const transfers = (snapshot.transfers || []).map(entry => transferIds.has(entry.id) && !entry.reversedAt ? { ...entry, reversedAt: now } : entry);
  const own = new Set(latest.transferIds || []);
  assertTransfersIntact({ ...snapshot, transfers: (snapshot.transfers || []).filter(entry => !own.has(entry.id)) }, { ...snapshot, withliveLedger: nextLedger, transfers },
    '這次更新產生的券已被轉券使用；請先撤銷相關轉券，再撤銷此更新。');
  return { ledger: nextLedger, transfers, snapshotId: latest.id };
}

export async function undoLatestWithLiveUpdate(db, expectedRevision) {
  const current = await loadTicketSnapshot(db);
  const result = undoLatestUpdate(current);
  const committed = await transact(db, ['settings'], expectedRevision ?? current.revision, tx => {
    const settings = tx.objectStore('settings');
    settings.put({ key: WITHLIVE_LEDGER_KEY, value: result.ledger });
    settings.put({ key: TRANSFERS_KEY, value: result.transfers });
  });
  return { revision: committed.revision, snapshotId: result.snapshotId };
}
