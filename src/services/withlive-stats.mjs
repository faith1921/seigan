import { partIdentity } from '../domain/part-identity.mjs';
import { calculateStatistics } from './statistics.mjs';
import { memoizeForSnapshot, statisticsFor } from './projection-cache.mjs';
import { REASON_LABELS, compactName, normalizeLedger, specialDrawingForRow } from '../domain/withlive-ledger.mjs';

/**
 * "Winnings and ticket movements". Everything here is DERIVED on every call from the stored lots, transfers and
 * ledger; nothing is written, so first imports, legacy databases without a ledger, reconcile updates, transfers,
 * undo and backup restores all feed the same numbers and a second run can never double count.
 *   A. officialShopWon   - original official-shop win quantities (confirmed wins, never reduced by transfers/usage)
 *   B. historicalBase    - imported holdings NOT backed by an Official Shop win (WithLIVE issued tickets, edits).
 *                          Reason unrecoverable => "history baseline / reason unconfirmed"; never a win, never an increase.
 *   C. movements         - user-confirmed WithLIVE changes and transfers, by reason
 *   total (currentHoldings) = shopBacked + historicalBase + net of confirmed changes  (transfers net to zero)
 * A transfer in is never a win and a transfer out never makes a negative win.
 */
const slotMemberKey = row => compactName(row.memberName || row.member?.name || '') || String(row.memberId || '');
const slotKeyOf = (date, name, row) => `${date || ''}|${name}|${partIdentity(row)}`;
/** An unnumbered 振替部 row without a session time joins the only timed session of its member and day. */
function sessionTimeResolver(rows) {
  const times = new Map();
  for (const row of rows) {
    if (row.partLabel !== '振替部' || !row.sessionTime) continue;
    const key = `${row.eventDate || ''}|${slotMemberKey(row)}`;
    if (!times.has(key)) times.set(key, new Set());
    times.get(key).add(row.sessionTime);
  }
  return (date, name, row) => {
    if (!row || row.partLabel !== '振替部' || row.sessionTime) return row;
    const known = times.get(`${date || ''}|${name}`);
    return known?.size === 1 ? { ...row, sessionTime: [...known][0] } : row;
  };
}
const emptyBucket = () => ({ shopBacked: 0, historicalBase: 0, specialWins: 0, specialDrawPending: 0, specialDrawCompleted: 0, withliveAcquired: 0, withliveEstimatedOriginal: 0, withlivePushTickets: 0,
  owned: 0, attended: 0, remaining: 0, unknownAttendance: 0,
  transferIn: 0, movementNet: 0 });
/** A WithLIVE holding is evidence of acquisition, not an Official Shop win.
 * Known 推し増し counts are excluded from the estimate of original acquisition. */
function withliveAttribution(row) {
  const hasWithLive = (row.sources || []).some(kind => String(kind).startsWith('withlive_'));
  const acquired = hasWithLive && Number.isSafeInteger(row.baselineHistorical) ? Math.max(0, row.baselineHistorical) : 0;
  let push = 0;
  for (const [type, quantity] of Object.entries(row.baselineComposition || {})) {
    if (/推し増し|oshi.?mashi/i.test(type) && Number.isSafeInteger(quantity) && quantity > 0) push += quantity;
  }
  const withlivePushTickets = Math.min(acquired, push);
  return { withliveAcquired: acquired, withlivePushTickets, withliveEstimatedOriginal: acquired - withlivePushTickets };
}
function addRow(bucket, row, special) {
  bucket.specialWins += special.wins;
  bucket.specialDrawPending += special.pending;
  // Include inferred completion in the display tally, but keep the separate
  // evidence state: inferred never means verified prize loss or attendance.
  if (special.state === 'drawn' || special.state === 'inferred') bucket.specialDrawCompleted += Number.isSafeInteger(row.ownedQuantity) ? Math.max(0, row.ownedQuantity) : 0;
  const attribution = withliveAttribution(row);
  bucket.withliveAcquired += attribution.withliveAcquired;
  bucket.withliveEstimatedOriginal += attribution.withliveEstimatedOriginal;
  bucket.withlivePushTickets += attribution.withlivePushTickets;
  const owned = Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0;
  const attended = Number.isSafeInteger(row.attendedQuantity) ? row.attendedQuantity : null;
  bucket.shopBacked += row.baselineShop || 0;
  bucket.historicalBase += row.baselineHistorical || 0;
  bucket.owned += owned;
  if (attended === null) {
    const sources = [...(row.sources || []), row.source?.kind].map(String);
    const shopOnly = sources.some(kind => kind.startsWith('official_shop'))
      && !sources.some(kind => kind.startsWith('withlive_'));
    // Drawing confirmation must not change a Shop lot's attendance or consume it.
    // Keep the same available quantity whether pending, inferred, or confirmed.
    if (shopOnly || special.state === 'pending' || special.state === 'inferred') {
      bucket.remaining += owned;
    } else {
      bucket.unknownAttendance += owned;
    }
  } else {
    bucket.attended += attended;
    bucket.remaining += Number.isSafeInteger(row.remainingQuantity) ? row.remainingQuantity : Math.max(0, owned - attended);
  }
  if (row.transferId) bucket.transferIn += owned;
}
const FILTER_KEYS = ['from', 'to', 'month', 'eventId', 'memberId', 'format', 'reason'];

function normalizedFilters(input = {}) {
  const out = {};
  for (const key of FILTER_KEYS) {
    const value = String(input[key] ?? '').trim();
    out[key] = value === 'all' ? '' : value;
  }
  // Multi-select filters are additive and intentionally separate from the legacy scalar API.
  for (const key of ['dates', 'memberIds', 'formats']) {
    out[key] = Array.isArray(input[key])
      ? [...new Set(input[key].filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))].slice(0, 2000)
      : [];
  }
  return out;
}

function inDateRange(date, filters) {
  if (!date) return !(filters.from || filters.to || filters.month || filters.dates.length);
  if (filters.dates.length && !filters.dates.includes(date)) return false;
  if (filters.from && date < filters.from) return false;
  if (filters.to && date > filters.to) return false;
  if (filters.month && date.slice(0, 7) !== filters.month) return false;
  return true;
}

export function calculateAcquisitionStats(snapshot = {}, filtersInput = {}, { todayJapan } = {}) {
  const filters = normalizedFilters(filtersInput);
  const ledger = normalizeLedger(snapshot.withliveLedger);
  const members = new Map((snapshot.members || []).map(member => [String(member.id), member]));
  const memberMatchesOne = (id, name, wanted) => String(id) === wanted
    || (members.get(wanted) && compactName(members.get(wanted).name) === compactName(name || members.get(String(id))?.name));
  const memberMatches = (id, name) => (!filters.memberId || memberMatchesOne(id, name, filters.memberId))
    && (!filters.memberIds.length || filters.memberIds.some(wanted => memberMatchesOne(id, name, wanted)));
  const formatMatches = format => (!filters.format || format === filters.format)
    && (!filters.formats.length || filters.formats.includes(format));

  const sourceLots = new Map((snapshot.ticketLots || []).map(lot => [String(lot.id), lot]));
  const base = statisticsFor(snapshot, {
    from: filters.from, to: filters.to, month: filters.month, memberId: filters.memberId, format: filters.format,
  });
  const rows = base.rows.filter(row =>
    (!filters.eventId || String(row.eventId) === filters.eventId)
    && inDateRange(row.eventDate, filters)
    && memberMatches(row.memberId, row.memberName)
    && formatMatches(row.format));
  const result = {
    filters,
    officialShopWon: rows.reduce((sum, row) => sum + (Number.isSafeInteger(row.wonQuantity) ? row.wonQuantity : 0), 0),
    currentHoldings: rows.reduce((sum, row) => sum + (Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0), 0),
    confirmedWon: 0, sameDayExtra: 0, transferIn: 0, transferOut: 0, used: 0,
    otherIn: 0, otherOut: 0, unclassifiedIn: 0, unclassifiedOut: 0,
    usedConfirmed: 0, adjustmentNet: 0,
    movements: [],
  };

  for (const entry of ledger.adjustments) {
    if (entry.revertedAt) continue;
    const slot = entry.slot || {};
    if (!inDateRange(slot.date, filters)) continue;
    if (filters.eventId && String(slot.eventId) !== filters.eventId) continue;
    if (!formatMatches(slot.format)) continue;
    if (filters.reason && entry.reason !== filters.reason) continue;
    if (!memberMatches(slot.memberId, slot.memberName)) continue;
    if (Number.isSafeInteger(entry.attendedDelta) && entry.attendedDelta > 0) result.usedConfirmed += entry.attendedDelta;
    // Attendance-only entries are not ticket movements; wins now backed by imported Official Shop rows are counted there.
    if (!entry.delta) continue;
    const covered = entry.delta > 0 ? (base.absorbedAdjustments?.get(entry.id) || 0) : 0;
    const quantity = Math.abs(entry.delta) - covered;
    if (quantity <= 0) continue;
    if (entry.delta > 0) {
      if (entry.reason === 'won') result.confirmedWon += quantity;
      else if (entry.reason === 'same_day_extra') result.sameDayExtra += quantity;
      else if (entry.reason === 'transfer_in') result.transferIn += quantity;
      else if (entry.reason === 'other') result.otherIn += quantity;
      else result.unclassifiedIn += quantity;
    } else if (entry.reason === 'transfer_out') result.transferOut += quantity;
    else if (entry.reason === 'used') result.used += quantity;
    else if (entry.reason === 'other') result.otherOut += quantity;
    else result.unclassifiedOut += quantity;
    result.adjustmentNet += entry.delta > 0 ? quantity : entry.delta;
    result.movements.push({
      id: entry.id, kind: 'adjustment', date: slot.date, memberName: slot.memberName, part: slot.part, partLabel: slot.partLabel || '', sessionTime: slot.sessionTime || '', format: slot.format,
      eventName: slot.eventName, delta: entry.delta > 0 ? quantity : entry.delta, reason: entry.reason, reasonLabel: REASON_LABELS[entry.reason] || entry.reason,
      createdAt: entry.createdAt, snapshotId: entry.snapshotId,
    });
  }

  // Transfers from the single local transfer ledger (Starwish-made and reconcile-confirmed alike).
  const reasonAllowsIn = !filters.reason || filters.reason === 'transfer_in';
  const reasonAllowsOut = !filters.reason || filters.reason === 'transfer_out';
  // Transfers carry no format of their own; the projected transfer rows do. Resolve it from the unfiltered projection.
  const transferFormat = filters.format || filters.formats.length
    ? new Map(statisticsFor(snapshot, {}).rows.filter(row => String(row.id).startsWith('transfer:')).map(row => [String(row.id), row.format]))
    : null;
  for (const entry of snapshot.transfers || []) {
    if (!entry || entry.reversedAt || !Number.isSafeInteger(entry.quantity) || entry.quantity <= 0) continue;
    if (!inDateRange(entry.eventDate, filters)) continue;
    if (filters.eventId && String(entry.eventId) !== filters.eventId) continue;
    if (transferFormat && !formatMatches(transferFormat.get(`transfer:${entry.id}`))) continue;
    const fromName = members.get(String(entry.fromMemberId))?.name || '';
    const toName = members.get(String(entry.toMemberId))?.name || '';
    if (reasonAllowsIn && memberMatches(entry.toMemberId, toName)) {
      result.transferIn += entry.quantity;
      result.movements.push({ id: `${entry.id}:in`, kind: 'transfer', date: entry.eventDate, memberName: toName, part: entry.toPart,
        eventName: '', delta: entry.quantity, reason: 'transfer_in', reasonLabel: REASON_LABELS.transfer_in, createdAt: entry.createdAt, snapshotId: entry.snapshotId || null });
    }
    if (reasonAllowsOut && memberMatches(entry.fromMemberId, fromName)) {
      result.transferOut += entry.quantity;
      result.movements.push({ id: `${entry.id}:out`, kind: 'transfer', date: entry.eventDate, memberName: fromName, part: entry.fromPart,
        eventName: '', delta: -entry.quantity, reason: 'transfer_out', reasonLabel: REASON_LABELS.transfer_out, createdAt: entry.createdAt, snapshotId: entry.snapshotId || null });
    }
  }
  // ---- derived baseline / usage / per-slot breakdown (works with an empty ledger) ----
  const buckets = { total: emptyBucket(), slots: new Map(), members: new Map(), dates: new Map(), formats: new Map() };
  const composition = {};
  const withTime = sessionTimeResolver(rows);
  for (const row of rows) {
    const date = row.eventDate || '';
    const name = slotMemberKey(row);
    const slotKey = slotKeyOf(date, name, withTime(date, name, row));
    if (!buckets.slots.has(slotKey)) buckets.slots.set(slotKey, { ...emptyBucket(), date, memberId: String(row.memberId || ''), memberName: row.memberName || '', part: row.part ?? null, partLabel: row.partLabel || '', sessionTime: withTime(date, name, row).sessionTime || '', format: row.format || 'unknown', eventName: row.eventName || '' });
    const special = specialDrawingForRow(row, sourceLots, ledger, { todayJapan });
    for (const bucket of [buckets.total, buckets.slots.get(slotKey)]) addRow(bucket, row, special);
    if (!buckets.members.has(name)) buckets.members.set(name, { ...emptyBucket(), memberId: String(row.memberId || ''), memberName: row.memberName || '' });
    addRow(buckets.members.get(name), row, special);
    if (!buckets.dates.has(date)) buckets.dates.set(date, { ...emptyBucket(), date });
    addRow(buckets.dates.get(date), row, special);
    const format = row.format || 'unknown';
    if (!buckets.formats.has(format)) buckets.formats.set(format, { ...emptyBucket(), format });
    addRow(buckets.formats.get(format), row, special);
    for (const [type, quantity] of Object.entries(row.baselineComposition || {})) composition[type] = (composition[type] || 0) + quantity;
  }
  for (const move of result.movements) {
    const name = compactName(move.memberName || '');
    for (const [map, key] of [[buckets.slots, slotKeyOf(move.date, name, withTime(move.date, name, move))], [buckets.members, name], [buckets.dates, move.date || '']]) {
      const bucket = map.get(key);
      if (bucket) bucket.movementNet += move.kind === 'transfer' ? 0 : move.delta;
    }
  }
  Object.assign(result, {
    shopBacked: buckets.total.shopBacked,
    historicalBase: buckets.total.historicalBase,
    specialWins: buckets.total.specialWins,
    specialDrawPending: buckets.total.specialDrawPending,
    specialDrawCompleted: buckets.total.specialDrawCompleted,
    holdingMemberCount: [...buckets.members.values()].filter(member => member.owned > 0).length,
    withliveAcquired: buckets.total.withliveAcquired,
    withliveEstimatedOriginal: buckets.total.withliveEstimatedOriginal,
    withlivePushTickets: buckets.total.withlivePushTickets,
    baselineTotal: buckets.total.shopBacked + buckets.total.historicalBase,
    usedQuantity: buckets.total.attended,
    remainingQuantity: buckets.total.remaining,
    unknownAttendance: buckets.total.unknownAttendance,
    composition,
    byFormat: Object.fromEntries([...buckets.formats].map(([key, value]) => [key, value])),
    byMember: [...buckets.members.values()].sort((a, b) => b.owned - a.owned || a.memberName.localeCompare(b.memberName, 'ja')),
    byDate: [...buckets.dates.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))),
    slots: [...buckets.slots.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))
      || a.memberName.localeCompare(b.memberName, 'ja') || (a.part ?? 0) - (b.part ?? 0)),
  });
  // total = baseline + net of confirmed changes. Anything else (clamps from recycled lots etc.) is shown, never hidden.
  result.unexplained = result.currentHoldings - (result.baselineTotal + result.adjustmentNet);
  result.movements.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.date).localeCompare(String(a.date)));

  const eventOptions = new Map();
  for (const row of base.rows) if (row.eventId) eventOptions.set(String(row.eventId), row.eventName || row.event?.name || String(row.eventId));
  for (const entry of ledger.adjustments) if (entry.slot?.eventId && !eventOptions.has(String(entry.slot.eventId))) {
    eventOptions.set(String(entry.slot.eventId), entry.slot.eventName || String(entry.slot.eventId));
  }
  result.options = {
    events: [...eventOptions].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'ja')),
    members: base.options.members,
    months: base.options.months,
    dates: [...new Set([
      ...statisticsFor(snapshot).daily.map(row => row.date),
      ...ledger.adjustments.map(entry => entry.slot?.date || ''),
      ...(snapshot.transfers || []).map(entry => entry.eventDate || ''),
    ].filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)))].sort().reverse(),
  };
  result.history = ledger.snapshots.map(entry => ({
    id: entry.id, createdAt: entry.createdAt, format: entry.format, complete: entry.complete, dates: entry.dates || [],
    increase: entry.summary?.increase || 0, decrease: entry.summary?.decrease || 0, transferred: entry.summary?.transferred || 0,
    revertedAt: entry.revertedAt || null,
  })).reverse();
  result.latestUndoableId = ledger.snapshots.filter(entry => !entry.revertedAt).at(-1)?.id || '';
  return result;
}

/** calculateAcquisitionStats, computed once per data version and filter set (the result is shared: read-only). */
export function acquisitionFor(snapshot, filters = {}) {
  return memoizeForSnapshot('acquisition', snapshot, filters, () => calculateAcquisitionStats(snapshot, filters));
}

/** Combined physical + online sign-winning counts for the *same filtered rows* as the main statistics.
 * No separately filtered acquisition section, and no database mutation. */
export function calculateSpecialWinsForRows(snapshot = {}, rows = [], { todayJapan } = {}) {
  const lots = new Map((snapshot.ticketLots || []).map(lot => [String(lot.id), lot]));
  const ledger = normalizeLedger(snapshot.withliveLedger);
  const byMember = new Map();
  const unusedByMember = new Map();
  const pendingByMember = new Map();
  let total = 0;
  let unusedTotal = 0;
  let pendingTotal = 0;
  for (const row of rows) {
    const member = String(row.memberId || `unknown:${row.memberName || row.id}`);
    const owned = Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0;
    const used = Number.isSafeInteger(row.attendedQuantity) ? row.attendedQuantity : 0;
    const unused = Math.max(0, owned - used);
    unusedTotal += unused;
    unusedByMember.set(member, (unusedByMember.get(member) || 0) + unused);
    const special = specialDrawingForRow(row, lots, ledger, { todayJapan });
    // A ticket with no WithLIVE drawing result is pending, regardless of usage.
    // An imported WithLIVE ticket that remains unused is already drawn.
    const pending = special.state === 'pending' ? Math.max(0, special.pending || 0) : 0;
    pendingTotal += pending;
    pendingByMember.set(member, (pendingByMember.get(member) || 0) + pending);
    const wins = special.wins;
    if (!wins) continue;
    byMember.set(member, (byMember.get(member) || 0) + wins);
    total += wins;
  }
  return { total, byMember, unusedTotal, unusedByMember, pendingTotal, pendingByMember };
}
