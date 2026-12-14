import { partIdentity, resolveSessionTimes } from '../domain/part-identity.mjs';
import { effectiveTicketLot, automaticHoldingLinks, originalHoldingQuantity } from '../domain/holdings.mjs';
import { projectAdjustments, projectAttendance, specialDrawingForRow } from '../domain/withlive-ledger.mjs';

const COUNT_FIELDS = Object.freeze([
  'wonQuantity', 'ownedQuantity', 'attendedQuantity', 'remainingQuantity',
]);
const STATUS_VALUES = new Set(['attended', 'unattended', 'partial', 'unknown']);

function countValue(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function eventDateOf(lot, events) {
  const value = lot?.eventDate || events.get(lot?.eventId)?.date || '';
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? text : '';
}

function linkedComponents(lots, links) {
  const byId = new Map(lots.map(lot => [String(lot.id), lot]));
  const neighbors = new Map(lots.map(lot => [String(lot.id), new Set()]));
  const canonicalIds = new Map();
  for (const link of links) {
    if (link?.status !== 'confirmed') continue;
    const leftId = String(link.leftId || '');
    const rightId = String(link.rightId || '');
    if (!byId.has(leftId) || !byId.has(rightId) || leftId === rightId) continue;
    neighbors.get(leftId).add(rightId);
    neighbors.get(rightId).add(leftId);
    const preferredId = byId.has(String(link.canonicalId || '')) ? String(link.canonicalId) : leftId;
    canonicalIds.set(leftId, preferredId);
    canonicalIds.set(rightId, preferredId);
  }

  const seen = new Set();
  const groups = [];
  for (const lot of lots) {
    const start = String(lot.id);
    if (seen.has(start)) continue;
    const pending = [start];
    const ids = [];
    while (pending.length) {
      const id = pending.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      for (const next of neighbors.get(id) || []) if (!seen.has(next)) pending.push(next);
    }
    const canonicalId = ids.map(id => canonicalIds.get(id)).find(Boolean) || start;
    groups.push({
      lots: ids.map(id => byId.get(id)).filter(Boolean),
      canonicalId,
    });
  }
  return groups;
}

function latestEdit(group, field) {
  return group.lots.map(lot => {
    const edit = lot.userEdits?.[field];
    return edit && Object.hasOwn(edit, 'value')
      ? { value: edit.value, time: String(edit.editedAt || '') } : null;
  }).filter(Boolean).sort((left, right) => right.time.localeCompare(left.time))[0] || null;
}

function mergedValue(group, canonical, field) {
  const edit = latestEdit(group, field);
  if (edit) return edit.value;
  const preferred = canonical[field];
  if (countValue(preferred) !== null) return preferred;
  for (const lot of group.lots) {
    if (countValue(lot[field]) !== null) return lot[field];
  }
  return null;
}

function mergeGroup(group, events, members) {
  const preferred = group.lots.find(lot => String(lot.id) === group.canonicalId) || group.lots[0];
  const canonical = group.automatic && (preferred.deletedAt || preferred.paymentStatus === 'cancelled' || group.blockedIds?.has(String(preferred.id)))
    ? group.lots.find(lot => !lot.deletedAt && lot.paymentStatus !== 'cancelled' && !group.blockedIds?.has(String(lot.id))) || preferred
    : preferred;
  const event = events.get(canonical.eventId) || {};
  const member = members.get(canonical.memberId) || {};
  const merged = { ...canonical, sourceLotIds: group.lots.map(lot => String(lot.id)) };
  merged.event = event;
  merged.member = member;
  for (const field of COUNT_FIELDS) merged[field] = mergedValue(group, canonical, field);

  if (group.automatic) {
    const shop = group.lots.filter(lot => lot.source?.kind?.startsWith('official_shop'));
    const live = group.lots.filter(lot => lot.source?.kind?.startsWith('withlive_'));
    const blocked = lot => lot.deletedAt || lot.paymentStatus === 'cancelled' || group.blockedIds?.has(String(lot.id));
    const sum = (lots, field) => lots.reduce((total, lot) => total + (countValue(lot[field]) || 0), 0);
    const originalTotal = lots => lots.reduce((total, lot) => total + (originalHoldingQuantity(lot) || 0), 0);
    const removed = Math.max(originalTotal(shop.filter(blocked)), originalTotal(live.filter(blocked)));
    merged.ownedQuantity = Math.max(0, Math.max(originalTotal(shop), originalTotal(live)) - removed);
    // An edited source total is authoritative; edits to one purchase do not erase its siblings.
    const edited = group.lots.filter(lot => lot.userEdits?.ownedQuantity)
      .sort((a, b) => String(b.userEdits.ownedQuantity.editedAt).localeCompare(String(a.userEdits.ownedQuantity.editedAt)))[0];
    if (edited) {
      const sourceLots = (String(edited.source?.kind || '').startsWith('official_shop') ? shop : live).filter(lot => !blocked(lot));
      merged.ownedQuantity = sourceLots.some(lot => lot.ownedQuantity == null) ? null : sum(sourceLots, 'ownedQuantity');
    }
    merged.wonQuantity = sum(shop.filter(lot => !blocked(lot)), 'wonQuantity');
    // A pool is several purchases: attendance is the sum of each source lot's own CURRENT attendance.
    // userEdits is an audit trail (the edited lot already carries the value), so one lot's historical
    // edit must never stand in for the whole pool (B-001). Shop lots only count when the user set theirs.
    const attendanceRows = live.filter(lot => !blocked(lot));
    const userSetShop = shop.filter(lot => !blocked(lot) && lot.userEdits?.attendedQuantity && countValue(lot.attendedQuantity) !== null);
    const countable = [...attendanceRows, ...userSetShop];
    merged.attendedQuantity = countable.length && attendanceRows.every(lot => countValue(lot.attendedQuantity) !== null)
      ? Math.min(merged.ownedQuantity ?? Infinity, sum(countable, 'attendedQuantity')) : null;
    if (merged.attendedQuantity !== null && merged.ownedQuantity !== null) {
      merged.attendedQuantity = Math.min(merged.attendedQuantity, merged.ownedQuantity);
    }
    merged.remainingQuantity = merged.ownedQuantity !== null && merged.attendedQuantity !== null
      ? Math.max(0, merged.ownedQuantity - merged.attendedQuantity) : null;
  }

  let status = latestEdit(group, 'participationStatus')?.value || (STATUS_VALUES.has(canonical.participationStatus) ? canonical.participationStatus : '');
  const owned = merged.ownedQuantity;
  // In a multi-purchase pool one lot's status says nothing about the others, so unknown stays unknown.
  if (!group.automatic) {
    if (status === 'attended' && merged.attendedQuantity === null && owned !== null) merged.attendedQuantity = owned;
    if (status === 'unattended' && merged.attendedQuantity === null && owned !== null) merged.attendedQuantity = 0;
  }
  if (owned !== null && merged.attendedQuantity !== null) {
    status = merged.attendedQuantity === 0 && owned > 0 ? 'unattended'
      : merged.attendedQuantity >= owned && owned > 0 ? 'attended'
        : merged.attendedQuantity < owned ? 'partial' : (status || 'unknown');
    merged.remainingQuantity = Math.max(0, owned - merged.attendedQuantity);
  } else if (!status) status = 'unknown';
  merged.participationStatus = status;
  merged.eventDate = eventDateOf(canonical, events)
    || group.lots.map(lot => eventDateOf(lot, events)).find(Boolean) || '';
  merged.eventName = canonical.eventName || event.name || '';
  merged.memberName = canonical.memberName || member.name || '';
  merged.memberId = canonical.memberId || group.lots.map(lot => lot.memberId).find(Boolean) || '';
  merged.eventId = canonical.eventId || group.lots.map(lot => lot.eventId).find(Boolean) || '';
  merged.format = canonical.format || event.format || group.lots.map(lot => lot.format).find(Boolean) || 'unknown';
  merged.activityType = canonical.activityType || event.activityType
    || group.lots.map(lot => lot.activityType).find(Boolean) || 'unknown';
  merged.part = canonical.part ?? group.lots.map(lot => lot.part).find(value => value !== null && value !== undefined) ?? null;
  merged.dateConfidence = canonical.dateConfidence || event.dateConfidence || 'unknown';
  merged.sources = [...new Set(group.lots.map(lot => lot.source?.kind).filter(Boolean))];
  Object.assign(merged, baselineAttribution(group, merged));
  return merged;
}

/**
 * Where today's imported holding of one slot comes from, WITHOUT any stored ledger:
 *   baselineShop       - the part backed by Official Shop wins (confirmed wins)
 *   baselineHistorical - the rest of the imported holding (WithLIVE issued tickets, manual edits): the acquisition
 *                        reason is not recoverable, so it is reported as "history baseline / reason unconfirmed"
 *                        and is never counted as a win or as a new-ticket event.
 * It is derived on every calculation, so it is idempotent and identical after a backup restore.
 */
function baselineAttribution(group, merged) {
  const blocked = lot => lot.deletedAt || lot.paymentStatus === 'cancelled' || group.blockedIds?.has(String(lot.id));
  const owned = countValue(merged.ownedQuantity) || 0;
  const shopWon = group.lots.filter(lot => lot.source?.kind?.startsWith('official_shop') && !blocked(lot))
    .reduce((total, lot) => total + (countValue(lot.wonQuantity) || 0), 0);
  const baselineShop = Math.min(owned, shopWon);
  const composition = {};
  for (const lot of group.lots) {
    if (!lot.source?.kind?.startsWith('withlive_') || blocked(lot) || !Array.isArray(lot.ticketComposition)) continue;
    for (const part of lot.ticketComposition) {
      const type = String(part?.type || '').slice(0, 60);
      if (type && countValue(part.quantity) !== null) composition[type] = (composition[type] || 0) + part.quantity;
    }
  }
  return { baselineShop, baselineHistorical: owned - baselineShop, baselineComposition: composition };
}


/** Non-destructive same-day transfer projection. Original Shop/WithLIVE imports are unchanged.
 * Transfers are an auditable local ledger; reversing a transfer hides its projected lot.
 */
function projectTransfers(grouped, transfers, members, lotsById, withliveLedger) {
  if (!Array.isArray(transfers) || !transfers.length) return grouped;
  const projected = grouped.map(group => ({ ...group, row: { ...group.row } }));
  const rowsBySource = new Map();
  for (const group of projected) {
    for (const id of group.row.sourceLotIds || [group.row.id]) rowsBySource.set(String(id), group);
  }
  for (const entry of transfers) {
    if (!entry || entry.reversedAt || !Number.isSafeInteger(entry.quantity) || entry.quantity <= 0) continue;
    let source = rowsBySource.get(String(entry.sourceLotId));
    // A transfer made from a reconcile-synthesized row (adjust:*) loses that id once real imported lots (e.g. the
    // Official Shop wins) back the same slot. It then follows the slot it was made from.
    if (!source && String(entry.sourceLotId).startsWith('adjust:')) {
      source = projected.find(group => !group.row.transferId && !group.row.recordType
        && String(group.row.memberId) === String(entry.fromMemberId) && Number(group.row.part) === Number(entry.fromPart)
        && group.row.eventDate === entry.eventDate);
    }
    const owner = members.get(String(entry.toMemberId));
    if (!source || !owner || source.row.eventDate !== entry.eventDate) continue;
    // Keep each hop bound to its actual source member and part; do not spend
    // another member's holdings through a stale or malformed chain entry.
    if (String(source.row.memberId) !== String(entry.fromMemberId)
      || Number(source.row.part) !== Number(entry.fromPart)) continue;
    // Same date alone never proves the same event: the transfer must still belong to a lot of this event.
    if (entry.eventId && !String(entry.sourceLotId).startsWith('adjust:') && !source.lots.some(lot => String(lot.eventId || '') === String(entry.eventId)) && String(source.row.eventId || '') !== String(entry.eventId)) continue;
    const from = source.row;
    const available = Number.isSafeInteger(from.remainingQuantity) ? from.remainingQuantity
      : Number.isSafeInteger(from.ownedQuantity) ? Math.max(0, from.ownedQuantity - (from.attendedQuantity || 0)) : 0;
    if (available < entry.quantity) continue;
    const transferDrawingState = from.transferId ? from.transferDrawingState
      : specialDrawingForRow(from, lotsById, withliveLedger).state;
    from.hasActiveTransfers = true;
    from.ownedQuantity -= entry.quantity;
    if (Number.isSafeInteger(from.remainingQuantity)) from.remainingQuantity -= entry.quantity;
    const transferred = {
      ...from, id: `transfer:${entry.id}`, sourceLotIds: [],
      hasActiveTransfers: false,
      memberId: String(entry.toMemberId), memberName: owner.name, member: owner,
      part: entry.toPart, benefit: entry.benefit || from.benefit || '',
      wonQuantity: 0, appliedQuantity: 0, ownedQuantity: entry.quantity,
      attendedQuantity: 0, remainingQuantity: entry.quantity, participationStatus: 'unattended',
      source: { kind: 'manual_transfer' }, sources: ['manual_transfer'],
      baselineShop: 0, baselineHistorical: 0, baselineComposition: {},
      transferId: entry.id, transferDrawingState, paymentStatus: 'unknown',
    };
    const transferGroup = { row: transferred, lots: [transferred] };
    projected.push(transferGroup);
    // An incoming lot can be forwarded in a later entry. Register that newly
    // projected row as the next hop's source, ordered by ledger insertion.
    rowsBySource.set(`transfer:${entry.id}`, transferGroup);
  }
  return projected;
}

function normalizedFilters(filters = {}) {
  const normalize = value => {
    const text = String(value || '').trim();
    return text === 'all' ? '' : text;
  };
  return {
    year: normalize(filters.year),
    month: normalize(filters.month),
    from: normalize(filters.from),
    to: normalize(filters.to),
    memberId: normalize(filters.memberId),
    eventId: normalize(filters.eventId),
    format: normalize(filters.format),
    source: normalize(filters.source),
    status: normalize(filters.status),
  };
}

function hasDateFilter(filters) {
  return Boolean(filters.year || filters.month || filters.from || filters.to);
}

function includeGroup(group, filters) {
  const row = group.row;
  const date = row.eventDate;
  if (hasDateFilter(filters) && !date) return false;
  if (filters.from && date < filters.from) return false;
  if (filters.to && date > filters.to) return false;
  if (filters.year && date.slice(0, 4) !== filters.year) return false;
  if (filters.month) {
    const monthMatches = /^\d{4}-\d{2}$/.test(filters.month)
      ? date.slice(0, 7) === filters.month
      : date.slice(5, 7) === filters.month.padStart(2, '0');
    if (!monthMatches) return false;
  }
  if (filters.memberId && String(row.memberId || '') !== filters.memberId) return false;
  if (filters.eventId && String(row.eventId || '') !== filters.eventId
      && !group.lots.some(lot => String(lot.eventId || '') === filters.eventId)) return false;
  if (filters.format && filters.format !== 'all' && row.format !== filters.format) return false;
  if (filters.source && filters.source !== 'all'
      && !group.lots.some(lot => String(lot.source?.kind || '') === filters.source)) return false;
  if (filters.status && filters.status !== 'all' && row.participationStatus !== filters.status) return false;
  return true;
}

function participationKey(row) {
  const part = partIdentity(row);
  if (!part) return '';
  const event = row.eventId || '';
  const member = row.memberId || row.memberName;
  return member ? `${row.eventDate || ''}|${event}|${member}|${part}` : '';
}

function aggregateRows(rows) {
  const summary = {
    wonQuantity: 0,
    ownedQuantity: 0,
    attendedQuantity: 0,
    unattendedQuantity: 0,
    pendingConfirmationQuantity: 0,
    unknownQuantityRecords: 0,
    attendedDays: 0,
    attendedMembers: 0,
    participationParts: 0,
    lots: rows.length,
  };
  const attendedDays = new Set();
  const attendedMembers = new Set();
  const parts = new Set();
  for (const row of rows) {
    const won = countValue(row.wonQuantity) || 0;
    const owned = countValue(row.ownedQuantity);
    const attended = countValue(row.attendedQuantity);
    const remaining = countValue(row.remainingQuantity);
    summary.wonQuantity += won;
    summary.ownedQuantity += owned || 0;
    summary.attendedQuantity += attended || 0;
    if (['attended', 'unattended', 'partial'].includes(row.participationStatus)) {
      summary.unattendedQuantity += remaining || 0;
    }
    if (owned === null) summary.unknownQuantityRecords += 1;
    if (owned === null && won > 0) summary.pendingConfirmationQuantity += won;

    if ((attended || 0) > 0) {
      if (row.eventDate) attendedDays.add(row.eventDate);
      if (row.memberId) attendedMembers.add(row.memberId);
      const part = participationKey(row);
      if (part) parts.add(part);
    }
  }
  summary.attendedDays = attendedDays.size;
  summary.attendedMembers = attendedMembers.size;
  summary.participationParts = parts.size;
  return summary;
}

function sortByDate(rows, field) {
  return [...rows].sort((left, right) => String(left[field]).localeCompare(String(right[field])));
}

function sessionsFor(groups) {
  return sortByDate(groups.map(group => group.row), 'eventDate').reverse().map(row => ({
    eventDate: row.eventDate,
    eventName: row.eventName,
    dateConfidence: row.dateConfidence,
    format: row.format,
    activityType: row.activityType,
    part: row.part,
    partLabel: row.partLabel || '',
    sessionTime: row.sessionTime || '',
    ownedQuantity: row.ownedQuantity,
    attendedQuantity: row.attendedQuantity,
    remainingQuantity: row.remainingQuantity,
    participationStatus: row.participationStatus,
  }));
}

/**
 * The deduplicated, transfer- and ledger-projected holding groups behind every statistic: Shop/WithLIVE pools
 * merged once, deletions/cancellations/tombstones removed, WithLIVE adjustments, transfers and attendance applied.
 * Shared by the statistics page and the year review so both always count the same tickets.
 */
export function projectStatisticGroups(snapshot = {}) {
  const events = new Map((snapshot.events || []).filter(Boolean).map(event => [String(event.id), event]));
  const members = new Map((snapshot.members || []).filter(Boolean).map(member => [String(member.id), member]));
  const activeTombstones = new Set((snapshot.deletedRecords || [])
    .filter(record => record?.status !== 'restored' && !record?.restoredAt)
    .map(record => String(record.originalId || '')).filter(Boolean));
  const representedSources = new Set((snapshot.ticketLots || []).map(lot => lot.source?.sourceRecordId).filter(Boolean));
  const lotIds = new Set((snapshot.ticketLots || []).map(lot => lot.id));
  const applicationLots = (snapshot.applications || []).filter(row => row.wonQuantity !== 0
    && !representedSources.has(row.source?.sourceRecordId)
    && !lotIds.has(`ticket:${String(row.id).replace(/^application:/, '')}`))
    .map(row => ({ ...row, id: `history:${row.id}`, recordType: 'application',
      ownedQuantity: null, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown',
      eventDate: events.get(row.eventId)?.date || '', format: events.get(row.eventId)?.format || 'unknown',
      dateConfidence: events.get(row.eventId)?.dateConfidence || 'unknown' }));
  const lots = [...(snapshot.ticketLots || []), ...applicationLots].filter(lot => lot && lot.id).map(effectiveTicketLot);
  const autoLinks = automaticHoldingLinks(lots, events, members);
  const links = [...(snapshot.confirmedLinks || []), ...(snapshot.sourceLinks || []), ...autoLinks];
  const automaticIds = new Set(autoLinks.flatMap(link => [link.leftId, link.rightId]));
  const grouped = linkedComponents(lots, links)
    .filter(group => group.lots.some(lot => automaticIds.has(lot.id))
      || !group.lots.some(lot => lot.deletedAt || lot.paymentStatus === 'cancelled' || activeTombstones.has(String(lot.id))))
    .map(group => ({
      lots: group.lots,
      row: mergeGroup({ ...group, blockedIds: activeTombstones, automatic: group.lots.some(lot => automaticIds.has(lot.id)) }, events, members),
    })).filter(group => group.row.ownedQuantity !== 0 || !group.lots.some(lot => lot.deletedAt || lot.paymentStatus === 'cancelled' || activeTombstones.has(String(lot.id))));
  const { groups: adjusted, absorbed: absorbedAdjustments } = projectAdjustments(grouped, snapshot.withliveLedger, { members, events });
  const lotsById = new Map(lots.map(lot => [String(lot.id), lot]));
  const projectedAll = projectAttendance(projectTransfers(adjusted, snapshot.transfers, members, lotsById, snapshot.withliveLedger), snapshot.withliveLedger);
  return { projectedAll, absorbedAdjustments, lots, lotsById, events, members };
}

/** Shared, non-destructive holding totals for schedules, exports, rankings and charts. */
export function calculateStatistics(snapshot = {}, filtersInput = {}) {
  const filters = normalizedFilters(filtersInput);
  // Filter options come from every projected group, so members/dates that exist only through transfers or
  // WithLIVE adjustments can be selected too.
  const { projectedAll, absorbedAdjustments } = projectStatisticGroups(snapshot);
  const selected = projectedAll.filter(group => includeGroup(group, filters));
  const resolvedRows = resolveSessionTimes(selected.map(group => group.row));
  selected.forEach((group, index) => { group.row = resolvedRows[index]; });
  const rows = resolvedRows;
  const summary = aggregateRows(rows);

  const dailyGroups = new Map();
  const monthlyGroups = new Map();
  for (const group of selected) {
    const date = group.row.eventDate;
    if (!date) continue;
    if (!dailyGroups.has(date)) dailyGroups.set(date, []);
    dailyGroups.get(date).push(group.row);
    const month = date.slice(0, 7);
    if (!monthlyGroups.has(month)) monthlyGroups.set(month, []);
    monthlyGroups.get(month).push(group.row);
  }
  const daily = [...dailyGroups].sort(([left], [right]) => left.localeCompare(right))
    .map(([date, dayRows]) => ({ date, ...aggregateRows(dayRows) }));
  const monthly = [...monthlyGroups].sort(([left], [right]) => left.localeCompare(right))
    .map(([month, monthRows]) => ({ month, ...aggregateRows(monthRows) }));
  const running = {
    wonQuantity: 0, ownedQuantity: 0, attendedQuantity: 0, unattendedQuantity: 0,
    pendingConfirmationQuantity: 0, participationParts: 0,
  };
  const cumulative = daily.map(day => {
    for (const field of Object.keys(running)) running[field] += day[field];
    return { date: day.date, ...running, attendedDays: day.attendedDays, attendedMembers: day.attendedMembers };
  });

  const memberGroups = new Map();
  for (const group of selected) {
    const memberId = group.row.memberId || `unknown:${group.row.memberName || group.row.id}`;
    if (!memberGroups.has(memberId)) memberGroups.set(memberId, []);
    memberGroups.get(memberId).push(group);
  }
  const memberRows = [...memberGroups].map(([memberId, groups]) => {
    const row = groups[0].row;
    return {
      memberId,
      name: row.memberName || '成員待確認',
      ...aggregateRows(groups.map(group => group.row)),
      sessions: sessionsFor(groups),
    };
  }).sort((left, right) => right.ownedQuantity - left.ownedQuantity
    || left.name.localeCompare(right.name, 'zh-Hant'));

  const seriesRows = rows.filter(row => countValue(row.ownedQuantity) !== null && row.eventDate);
  const seriesDates = [...new Set(seriesRows.map(row => row.eventDate))].sort();
  const seriesMembers = new Map();
  const quantityByMemberDate = new Map();
  for (const row of seriesRows) {
    const memberId = row.memberId || `unknown:${row.memberName || row.id}`;
    const owned = countValue(row.ownedQuantity) || 0;
    if (owned <= 0) continue;
    if (!seriesMembers.has(memberId)) seriesMembers.set(memberId, row.memberName || '成員待確認');
    const key = `${memberId}|${row.eventDate}`;
    quantityByMemberDate.set(key, (quantityByMemberDate.get(key) || 0) + owned);
  }
  const rankByMember = new Map(memberRows.map((row, index) => [row.memberId, index]));
  const memberSeries = [...seriesMembers].map(([memberId, name]) => {
    let cumulativeQuantity = 0;
    return {
      memberId,
      name,
      points: seriesDates.map(date => {
        const dailyQuantity = quantityByMemberDate.get(`${memberId}|${date}`) || 0;
        cumulativeQuantity += dailyQuantity;
        return { date, dailyQuantity, cumulativeQuantity };
      }),
    };
  }).sort((left, right) => (rankByMember.get(left.memberId)
    - rankByMember.get(right.memberId))
    || left.name.localeCompare(right.name, 'zh-Hant')
    || String(left.memberId).localeCompare(String(right.memberId), 'zh-Hant'));

  const availableDates = projectedAll.map(group => group.row.eventDate).filter(Boolean);
  const availableYears = [...new Set(availableDates.map(date => date.slice(0, 4)))].sort().reverse();
  const availableMonths = [...new Set(availableDates.map(date => date.slice(0, 7)))].sort().reverse();
  const availableMembers = [...new Map(projectedAll.map(group => [group.row.memberId, {
    memberId: group.row.memberId,
    name: group.row.memberName || '成員待確認',
  }]).filter(([id]) => id)).values()]
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hant'));
  const availableSources = [...new Set(projectedAll.flatMap(group => group.row.sources))].sort();
  const availableEvents = [...new Map(projectedAll.map(group => [String(group.row.eventId || ''), {
    value: String(group.row.eventId || ''), label: group.row.eventName || group.row.event?.name || '活動名稱未記錄',
  }]).filter(([id]) => id)).values()]
    .sort((a, b) => a.label.localeCompare(b.label, 'ja'));

  return {
    rows,
    absorbedAdjustments,
    summary,
    daily,
    monthly,
    cumulative,
    members: memberRows,
    rankedMembers: memberRows.filter(row => row.ownedQuantity > 0),
    memberSeries,
    options: { years: availableYears, months: availableMonths, members: availableMembers, events: availableEvents, sources: availableSources },
  };
}
