import { hashText } from '../utils/fingerprint.mjs';

/**
 * WithLIVE reconcile ledger. It only records what the user CONFIRMED relative to the holdings Starwish
 * already projects, so pasting the same list again always produces an empty difference.
 * Ticket quantity is never part of an identity: a slot is date + member + part + format (+ activity/venue
 * as compatibility attributes), and a count is only ever compared, never used as a key.
 */
export const WITHLIVE_LEDGER_KEY = 'ticketly-withlive-v1';
export const LEDGER_SCHEMA_VERSION = 1;
export const MAX_SNAPSHOT_HISTORY = 200;

export const POSITIVE_REASONS = Object.freeze(['won', 'same_day_extra', 'transfer_in', 'other', 'unconfirmed']);
export const NEGATIVE_REASONS = Object.freeze(['transfer_out', 'used', 'other', 'unconfirmed']);
export const REASON_LABELS = Object.freeze({
  won: '中選',
  same_day_extra: '當日追加',
  transfer_in: '轉入',
  transfer_out: '轉出',
  used: '已使用',
  other: '其他',
  unconfirmed: '原因未確認',
});

export const compactName = value => String(value ?? '').normalize('NFKC').replace(/[\s　]+/g, '').toLowerCase();

export function emptyLedger() {
  return { schemaVersion: LEDGER_SCHEMA_VERSION, snapshots: [], adjustments: [] };
}

/** Tolerant reader: anything malformed degrades to an empty ledger instead of breaking statistics. */
export function normalizeLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyLedger();
  const adjustments = (Array.isArray(raw.adjustments) ? raw.adjustments : []).filter(entry =>
    entry && typeof entry.id === 'string' && entry.slot && typeof entry.slot === 'object'
    && Number.isSafeInteger(entry.delta) && (entry.delta !== 0 || (Number.isSafeInteger(entry.attendedDelta) && entry.attendedDelta !== 0)));
  const snapshots = (Array.isArray(raw.snapshots) ? raw.snapshots : []).filter(entry => entry && typeof entry.id === 'string');
  return { schemaVersion: LEDGER_SCHEMA_VERSION, snapshots, adjustments };
}

export function slotFields(source) {
  const venue = source.venue ?? source.event?.venue ?? '';
  return {
    date: String(source.date ?? source.eventDate ?? source.event?.date ?? ''),
    name: compactName(source.memberName ?? source.name ?? source.member?.name ?? ''),
    part: Number.isSafeInteger(source.part) ? source.part : null,
    partLabel: source.partLabel === '振替部' ? '振替部' : '',
    sessionTime: String(source.sessionTime || ''),
    format: ['physical', 'online'].includes(source.format) ? source.format : (source.event?.format && ['physical', 'online'].includes(source.event.format) ? source.event.format : 'unknown'),
    activity: String(source.activity ?? source.activityType ?? source.event?.activityType ?? 'unknown') || 'unknown',
    venue: compactName(venue),
  };
}

/** The unnumbered 振替部 label and session time travel with every slot description built from a slot. */
const partLabelFields = f => f?.partLabel === '振替部' ? { partLabel: '振替部', sessionTime: f.sessionTime || '' } : {};

/** Identity of one observed WithLIVE slot. Quantity is intentionally absent. */
export function slotKey(fields) {
  const f = fields.name !== undefined && fields.activity !== undefined ? fields : slotFields(fields);
  // Existing numbered-slot keys must not change; only unnumbered 振替部 uses a labeled slot.
  const part = f.part === null && f.partLabel === '振替部' ? `振替部@${f.sessionTime || ''}` : f.part;
  return JSON.stringify([f.date, f.name, part, f.format, f.activity, f.venue]);
}

/** Same numbered part, or both the unnumbered 振替部 (an unknown session time acts as a wildcard). */
export function samePartSlot(a, b) {
  return (a.part !== null && a.part === b.part)
    || (a.part === null && b.part === null && a.partLabel === '振替部' && b.partLabel === '振替部'
      && (!a.sessionTime || !b.sessionTime || a.sessionTime === b.sessionTime));
}

/** Two slot descriptions can describe the same real-world slot (unknown activity/venue/format act as wildcards). */
export function slotsCompatible(a, b) {
  return a.date !== '' && a.date === b.date && a.name !== '' && a.name === b.name && samePartSlot(a, b)
    && (a.format === 'unknown' || b.format === 'unknown' || a.format === b.format)
    && (a.activity === 'unknown' || b.activity === 'unknown' || a.activity === b.activity)
    && (!a.venue || !b.venue || a.venue === b.venue);
}

/** Fold parsed WithLIVE rows into observed slots, summing tickets of the same slot across benefits. */
/** Only explicit perk-winning counts are wins: newer physical cards say 当選 × N,
 * while earlier physical/online cards use サイン会 or サインA/B × N.
 * Every imported WithLIVE slot is treated as having completed its draw; a bare sign label is zero wins.
 * 抽選済み, 未抽選 and 推し増し are not prize counts. Holdings never enter this sum. */
export function specialDrawing(composition = []) {
  const parts = Array.isArray(composition) ? composition : Object.entries(composition || {}).map(([type, quantity]) => ({ type, quantity }));
  let wins = 0;
  const byType = {};
  for (const part of parts) {
    const type = String(part?.type || '').trim();
    if (!/^(?:当選|サイン(?:[A-Z]|会)?)$/u.test(type)) continue;
    if (Number.isSafeInteger(part.quantity) && part.quantity > 0) {
      wins += part.quantity;
      byType[type] = (byType[type] || 0) + part.quantity;
    }
  }
  return { wins, pending: 0, state: 'drawn', byType };
}

// Japan's event calendar date is the draw-status cutoff. Build ISO output from
// Intl parts to avoid locale-dependent MM/DD/YYYY formatting.
const JAPAN_DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});
export function japanCalendarDay(now = new Date()) {
  const parts = Object.fromEntries(JAPAN_DAY_FORMAT.formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function inferredDrawState(row, state, todayJapan) {
  // A projected inference is NOT an observed draw or proof of zero wins.
  // It never modifies the original lot, ledger, or transfer.
  const date = String(row.eventDate || row.event?.date || '');
  return state === 'pending' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && date <= (todayJapan || japanCalendarDay()) ? 'inferred' : state;
}

/** Latest CONFIRMED snapshot for this slot overrides initial WithLIVE composition.
 * No database mutation is necessary, so old IndexedDB tickets also work.
 * Optional todayJapan provides a deterministic cutoff in lifecycle tests. */
export function specialDrawingForRow(row, lotsById, ledgerRaw, { todayJapan } = {}) {
  if (row.transferId) {
    // Transfers inherit drawing evidence from their origin. Moving an Official
    // Shop ticket must not become a confirmed drawing on date rollover.
    const original = ['pending', 'drawn', 'inferred'].includes(row.transferDrawingState)
      ? row.transferDrawingState : 'unknown';
    const state = inferredDrawState(row, original, todayJapan);
    return {
      wins: 0,
      pending: state === 'pending' && Number.isSafeInteger(row.ownedQuantity)
        ? Math.max(0, row.ownedQuantity) : 0,
      state, byType: {},
    };
  }
  if (row.recordType) return specialDrawing();
  const field = slotFields(row);
  const ledger = normalizeLedger(ledgerRaw);
  for (let i = ledger.snapshots.length - 1; i >= 0; i -= 1) {
    const snapshot = ledger.snapshots[i];
    if (snapshot.revertedAt) continue;
    const found = (snapshot.counts || []).find(count => count.special && count.slot
      && slotsCompatible(field, slotFields({ ...count.slot, date: count.slot.date })));
    if (found) return { ...found.special, pending: 0, state: 'drawn' };
  }
  const linkedLots = (row.sourceLotIds || []).map(id => lotsById.get(String(id)))
    .filter(lot => lot && !lot.deletedAt && lot.paymentStatus !== 'cancelled');
  const sources = new Set([...(row.sources || []), row.source?.kind,
    ...linkedLots.map(lot => lot.source?.kind)].filter(Boolean));
  const hasShop = [...sources].some(kind => String(kind).startsWith('official_shop'));
  const hasWithLive = [...sources].some(kind => String(kind).startsWith('withlive_'));
  // Official Shop mails certify issued tickets, not the subsequent WithLIVE
  // sign drawing. Until WithLIVE evidence arrives, zero wins is unknown, not a loss.
  if (hasShop && !hasWithLive) {
    const state = inferredDrawState(row, 'pending', todayJapan);
    return {
      // Zero here means there are no CONFIRMED prizes; it does not assert a loss.
      wins: 0, pending: state === 'pending' && Number.isSafeInteger(row.ownedQuantity)
        ? Math.max(0, row.ownedQuantity) : 0,
      state, byType: {},
    };
  }
  const parts = linkedLots.flatMap(lot =>
    String(lot.source?.kind || '').startsWith('withlive_') && Array.isArray(lot.ticketComposition)
      ? lot.ticketComposition : []);
  return specialDrawing(parts, Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0);
}

export function observeWithLive(records) {
  const observed = new Map();
  for (const record of records) {
    const fields = slotFields({ ...record, date: record.eventDate });
    const key = slotKey(fields);
    if (!observed.has(key)) {
      observed.set(key, {
        key, fields, count: 0, used: 0, benefits: new Map(), composition: [],
        slot: {
          date: fields.date, memberName: String(record.memberName || '').trim(), part: fields.part,
          ...partLabelFields(fields),
          format: fields.format, activity: fields.activity, venue: String(record.venue || '').trim(),
          eventName: String(record.eventName || '').trim(), eventId: record.event?.id || '',
          memberId: record.member?.id || '', benefit: '',
        },
      });
    }
    const entry = observed.get(key);
    const quantity = record.totalQuantity;
    entry.count += quantity;
    if (Array.isArray(record.ticketComposition)) entry.composition.push(...record.ticketComposition);
    // 利用済み / 参加済 rows are tickets that WithLIVE reports as already used.
    if (record.participationStatus === 'attended') entry.used += quantity;
    const benefit = String(record.benefit || '').trim();
    entry.benefits.set(benefit, (entry.benefits.get(benefit) || 0) + quantity);
  }
  for (const entry of observed.values()) {
    entry.benefits = [...entry.benefits].map(([benefit, count]) => ({ benefit, count }));
    entry.slot.benefit = entry.benefits.map(item => item.benefit).filter(Boolean).join(' / ');
    entry.special = specialDrawing(entry.composition, entry.count);
  }
  return observed;
}

function rowAvailable(row) {
  if (Number.isSafeInteger(row.remainingQuantity)) return row.remainingQuantity;
  if (Number.isSafeInteger(row.ownedQuantity)) return Math.max(0, row.ownedQuantity - (row.attendedQuantity || 0));
  return 0;
}

const holdingRow = row => row && !row.deletedAt && row.recordType !== 'application'
  && row.paymentStatus !== 'cancelled' && String(row.id || '').length > 0;

/**
 * Compare observed WithLIVE slots with the holdings Starwish currently projects.
 * - `rows` must be calculateStatistics(...).rows (already containing earlier adjustments and transfers).
 * - Slots absent from the paste are only treated as reduced when `complete` is set, and only inside
 *   the pasted date range and format; otherwise they are never touched.
 */
export function diffHoldings(observed, rows, { complete = false, format = '', deletedSlots = [] } = {}) {
  const candidates = rows.filter(holdingRow).map(row => ({ row, fields: slotFields(row) }))
    .filter(entry => entry.fields.date && (entry.fields.part !== null || entry.fields.partLabel === '振替部') && entry.fields.name);
  const assignments = new Map();
  const ambiguous = new Set();
  // Rows that match at least one observed slot, even ambiguously: they are present in the paste and must
  // never be proposed as "absent" (reduced) just because the match could not be resolved to one slot.
  const matchedAmbiguously = new Set();
  for (const entry of candidates) {
    const matches = [...observed.values()].filter(item => slotsCompatible(item.fields, entry.fields));
    if (matches.length > 1) matchedAmbiguously.add(entry.row.id);
    if (matches.length === 1) assignments.set(entry.row.id, matches[0].key);
    else if (matches.length > 1) {
      const exact = matches.filter(item => item.fields.venue === entry.fields.venue && item.fields.activity === entry.fields.activity);
      if (exact.length === 1) assignments.set(entry.row.id, exact[0].key);
      else for (const item of matches) ambiguous.add(item.key);
    }
  }

  const items = [];
  const taken = new Set();
  for (const item of observed.values()) {
    const matched = candidates.filter(entry => assignments.get(entry.row.id) === item.key).map(entry => entry.row);
    for (const row of matched) taken.add(row.id);
    const unknownCurrent = matched.some(row => !Number.isSafeInteger(row.ownedQuantity));
    const current = matched.reduce((sum, row) => sum + (Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0), 0);
    const delta = item.count - current;
    const attendedCurrent = matched.reduce((sum, row) => sum + (Number.isSafeInteger(row.attendedQuantity) ? row.attendedQuantity : 0), 0);
    // WithLIVE can only ever move tickets towards "used"; a lower used count is never written back.
    const usedDelta = Math.max(0, Math.min(item.used, item.count) - attendedCurrent);
    let status = delta > 0 ? (matched.length ? 'increase' : 'new') : delta < 0 ? 'decrease' : usedDelta > 0 ? 'usage' : 'unchanged';
    let note = '';
    if (ambiguous.has(item.key)) status = 'ambiguous';
    else if (unknownCurrent) status = 'pending';
    else if (delta < 0 && matched.length && matched.every(row => row.transferId)) {
      status = 'ambiguous';
      note = '這個券位只有你記錄的轉券；請在日程中撤銷或調整該筆轉券，而不是在這裡減少。';
    }
    // The same member/part/date already exists under a different venue spelling: probably the same tickets.
    const venueMismatch = delta > 0 && matched.length === 0 && candidates.some(entry => entry.fields.date === item.fields.date
      && entry.fields.name === item.fields.name && samePartSlot(entry.fields, item.fields)
      && (entry.fields.format === 'unknown' || item.fields.format === 'unknown' || entry.fields.format === item.fields.format)
      && entry.fields.venue && item.fields.venue && entry.fields.venue !== item.fields.venue);
    items.push({
      id: item.key, status, slot: item.slot, fields: item.fields, observed: item.count, current, delta,
      used: item.used, attendedCurrent, usedDelta, note, venueMismatch,
      benefits: item.benefits, rowIds: matched.map(row => row.id),
      rows: matched.map(row => ({ id: row.id, available: rowAvailable(row) })),
      available: matched.reduce((sum, row) => sum + rowAvailable(row), 0),
      hasBase: matched.length > 0,
      // The user moved tickets of this very slot to the recycle bin: never bring them back implicitly.
      previouslyDeleted: delta > 0 && deletedSlots.some(fields => slotsCompatible(item.fields, fields)),
    });
  }

  if (complete) {
    const dates = new Set([...observed.values()].map(item => item.fields.date));
    for (const entry of candidates) {
      if (taken.has(entry.row.id) || assignments.has(entry.row.id) || matchedAmbiguously.has(entry.row.id)) continue;
      if (!dates.has(entry.fields.date)) continue;
      if (format && entry.fields.format !== 'unknown' && entry.fields.format !== format) continue;
      if (entry.row.transferId && Number.isSafeInteger(entry.row.ownedQuantity) && entry.row.ownedQuantity > 0) {
        items.push({
          id: `unreflected:${entry.row.transferId}`, status: 'ambiguous', unreflectedTransfer: true,
          slot: { date: entry.fields.date, memberName: entry.row.memberName || '', part: entry.fields.part, ...partLabelFields(entry.fields), format: entry.fields.format,
            activity: entry.fields.activity, venue: entry.row.venue || entry.row.event?.venue || '', eventName: entry.row.eventName || '', eventId: entry.row.eventId || '', memberId: entry.row.memberId || '', benefit: '' },
          fields: entry.fields, observed: 0, current: entry.row.ownedQuantity, delta: 0, used: 0, attendedCurrent: 0, usedDelta: 0, venueMismatch: false,
          note: '你記錄的轉券在這份完整清單中沒有出現；請確認轉券是否已反映在 WithLIVE（必要時撤銷該筆轉券），此項不會自動處理。',
          benefits: [], rowIds: [entry.row.id], rows: [], available: 0, hasBase: true, previouslyDeleted: false,
        });
        continue;
      }
      if (!(entry.row.sources || []).some(kind => String(kind).startsWith('withlive_'))
          && !String(entry.row.source?.kind || '').startsWith('withlive_')) continue;
      if (!Number.isSafeInteger(entry.row.ownedQuantity) || entry.row.ownedQuantity <= 0) continue;
      const key = `absent:${slotKey(entry.fields)}:${entry.row.id}`;
      items.push({
        id: key, status: 'absent', used: 0, attendedCurrent: 0, usedDelta: 0,
        slot: {
          date: entry.fields.date, memberName: entry.row.memberName || entry.row.member?.name || '', part: entry.fields.part,
          ...partLabelFields(entry.fields),
          format: entry.fields.format, activity: entry.fields.activity, venue: entry.row.venue || entry.row.event?.venue || '',
          eventName: entry.row.eventName || entry.row.event?.name || '', eventId: entry.row.eventId || '',
          memberId: entry.row.memberId || '', benefit: entry.row.benefit || '',
        },
        fields: entry.fields, observed: 0, current: entry.row.ownedQuantity, delta: -entry.row.ownedQuantity,
        benefits: [], rowIds: [entry.row.id], rows: [{ id: entry.row.id, available: rowAvailable(entry.row) }],
        available: rowAvailable(entry.row), hasBase: true,
      });
    }
  }
  return items;
}

/**
 * Suspect transfers: inside one date/format/activity group the removed tickets exactly balance the added ones.
 * These are only suggestions; nothing becomes a transfer until the user confirms it.
 */
export function suggestTransfers(items) {
  // Transfers are recorded per numbered part, so unnumbered 振替部 slots stay plain increases/decreases.
  const usable = items.filter(item => item.delta !== 0 && item.fields.part !== null && ['increase', 'new', 'decrease', 'absent'].includes(item.status));
  const groups = new Map();
  for (const item of usable) {
    const key = JSON.stringify([item.fields.date, item.fields.format === 'unknown' ? '' : item.fields.format]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const suggestions = [];
  for (const group of groups.values()) {
    const gains = group.filter(item => item.delta > 0);
    const losses = group.filter(item => item.delta < 0);
    const gained = gains.reduce((sum, item) => sum + item.delta, 0);
    const lost = losses.reduce((sum, item) => sum - item.delta, 0);
    if (!gains.length || !losses.length || gained !== lost) continue;
    const compatible = (a, b) => (a.fields.activity === 'unknown' || b.fields.activity === 'unknown' || a.fields.activity === b.fields.activity)
      && (!a.fields.venue || !b.fields.venue || a.fields.venue === b.fields.venue);
    if (!gains.every(gain => losses.some(loss => compatible(gain, loss)))) continue;
    const need = new Map(gains.map(item => [item.id, item.delta]));
    for (const loss of [...losses].sort((a, b) => a.delta - b.delta)) {
      let remaining = -loss.delta;
      for (const gain of gains) {
        if (!remaining) break;
        if (!compatible(gain, loss) || gain.id === loss.id) continue;
        const quantity = Math.min(remaining, need.get(gain.id));
        if (quantity <= 0) continue;
        if (quantity > loss.available) continue;
        need.set(gain.id, need.get(gain.id) - quantity);
        remaining -= quantity;
        suggestions.push({
          id: `transfer-${hashText(`${loss.id}|${gain.id}|${quantity}`)}`,
          fromId: loss.id, toId: gain.id, quantity,
        });
      }
    }
  }
  return suggestions;
}

export function snapshotFingerprint(observed, { complete = false } = {}) {
  const lines = [...observed.values()].map(item => `${item.key}=${item.count}:${item.special?.wins ?? 0}:${item.special?.state || 'unknown'}:${item.special?.pending ?? 0}`).sort();
  return hashText(`${complete ? 'complete' : 'partial'}|${lines.join('\n')}`);
}

export function adjustmentFields(entry) {
  return slotFields({ ...entry.slot, date: entry.slot.date });
}

const isShopLot = lot => String(lot?.source?.kind || '').startsWith('official_shop');
const blockedLot = lot => Boolean(lot?.deletedAt) || lot?.paymentStatus === 'cancelled';

/** Official Shop win quantity currently backing a set of source lots (the part of a pool WithLIVE does not own). */
export function shopQuantity(lots) {
  return lots.filter(lot => isShopLot(lot) && !blockedLot(lot))
    .reduce((sum, lot) => sum + (Number.isSafeInteger(lot.wonQuantity) && lot.wonQuantity > 0 ? lot.wonQuantity : 0), 0);
}

/**
 * Positive adjustments are "WithLIVE shows more than Starwish held". If Official Shop wins for the very same slot are
 * imported afterwards they describe the same tickets, so the growth of the shop side absorbs positive adjustments
 * (won first) instead of being added on top of them. Pure; used by the projection and by the statistics.
 */
export function absorbAdjustments(entries, shopNow) {
  const positives = entries.filter(entry => entry.delta > 0);
  const baseline = entries.map(entry => entry.baseShop).filter(value => Number.isSafeInteger(value))[0];
  const absorbedTotal = Number.isSafeInteger(baseline) ? Math.max(0, shopNow - baseline) : 0;
  const absorbed = new Map();
  let left = absorbedTotal;
  const order = [...positives.filter(entry => entry.reason === 'won'), ...positives.filter(entry => entry.reason !== 'won')];
  for (const entry of order) {
    if (left <= 0) break;
    const take = Math.min(entry.delta, left);
    absorbed.set(entry.id, take);
    left -= take;
  }
  return absorbed;
}

/**
 * Add confirmed WithLIVE adjustments to already-grouped holding rows. Adjustments created while a base row
 * existed never resurrect tickets if that row is later deleted; only base-less (brand new) slots synthesize one.
 * Returns { groups, absorbed } where `absorbed` maps an adjustment id to the part now covered by Official Shop rows.
 */
export function projectAdjustments(grouped, ledgerRaw, { members = new Map(), events = new Map() } = {}) {
  const ledger = normalizeLedger(ledgerRaw);
  const active = ledger.adjustments.filter(entry => !entry.revertedAt);
  const absorbed = new Map();
  if (!active.length) return { groups: grouped, absorbed };
  const bySlot = new Map();
  for (const entry of active) {
    const key = slotKey(adjustmentFields(entry));
    if (!bySlot.has(key)) bySlot.set(key, { fields: adjustmentFields(entry), entries: [], slot: entry.slot });
    bySlot.get(key).entries.push(entry);
  }
  const projected = grouped.map(group => ({ ...group, row: { ...group.row } }));
  for (const [key, bucket] of bySlot) {
    const candidates = projected.filter(group => !group.row.transferId && !group.row.recordType
      && Number.isSafeInteger(group.row.ownedQuantity) && slotsCompatible(bucket.fields, slotFields(group.row)));
    const target = candidates.sort((a, b) => b.row.ownedQuantity - a.row.ownedQuantity)[0];
    let net = bucket.entries.reduce((sum, entry) => sum + entry.delta, 0);
    if (target) {
      // An entry confirmed after the user recycled the base is superseded once that base is restored.
      for (const entry of bucket.entries) if (entry.afterDelete && !entry.hadBase && entry.delta > 0) { absorbed.set(entry.id, entry.delta); net -= entry.delta; }
      const live = bucket.entries.filter(entry => !absorbed.has(entry.id));
      const covered = absorbAdjustments(live, shopQuantity(candidates.flatMap(group => group.lots)));
      for (const [id, quantity] of covered) { absorbed.set(id, quantity); net -= quantity; }
      // A reduction was made against the lots that existed then. If some of them have since left (recycled), the
      // reduction only applies to the part that is still above the count WithLIVE showed: it never eats other tickets.
      let running = candidates.reduce((sum, group) => sum + group.row.ownedQuantity, 0);
      let reduction = 0;
      for (const entry of [...bucket.entries].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
        if (entry.delta >= 0) { running += entry.delta - (absorbed.get(entry.id) || 0); continue; }
        const cut = Number.isSafeInteger(entry.poolBefore)
          ? Math.min(-entry.delta, Math.max(0, running - (entry.poolBefore + entry.delta))) : -entry.delta;
        running -= cut; reduction += cut;
      }
      net = bucket.entries.reduce((sum, entry) => sum + (entry.delta > 0 ? entry.delta - (absorbed.get(entry.id) || 0) : 0), 0) - reduction;
      const row = target.row;
      if (net >= 0) {
        row.ownedQuantity += net;
        if (Number.isSafeInteger(row.remainingQuantity)) row.remainingQuantity += net;
        else row.remainingQuantity = Math.max(0, row.ownedQuantity - (row.attendedQuantity || 0));
      } else {
        // A reduction spills over every lot of the slot (largest first) instead of being clamped to one of them.
        let left = -net;
        for (const group of candidates) {
          if (left <= 0) break;
          const take = Math.min(group.row.ownedQuantity, left);
          group.row.ownedQuantity -= take;
          if (Number.isSafeInteger(group.row.attendedQuantity) && group.row.attendedQuantity > group.row.ownedQuantity) applyAttendance(group.row, 0);
          else if (Number.isSafeInteger(group.row.remainingQuantity)) group.row.remainingQuantity = Math.max(0, group.row.remainingQuantity - take);
          else group.row.remainingQuantity = Math.max(0, group.row.ownedQuantity - (group.row.attendedQuantity || 0));
          group.row.hasAdjustments = true;
          left -= take;
        }
      }
      row.hasAdjustments = true;
      row.adjustmentIds = [...(row.adjustmentIds || []), ...bucket.entries.map(entry => entry.id)];
      continue;
    }
    // Only entries that were made on top of nothing (no real lot behind them) may build a row. Entries made on a
    // real base never resurrect tickets once that base is deleted; a later entry made after the deletion still counts.
    for (const entry of bucket.entries) if (entry.hadBase && entry.delta > 0) absorbed.set(entry.id, entry.delta); // dormant: base gone
    const standalone = bucket.entries.filter(entry => !entry.hadBase);
    net = standalone.reduce((sum, entry) => sum + entry.delta, 0);
    if (net <= 0) continue;
    const slot = bucket.slot;
    const member = members.get(String(slot.memberId)) || { id: slot.memberId, name: slot.memberName };
    const event = events.get(String(slot.eventId)) || {
      id: slot.eventId, name: slot.eventName, date: slot.date, dateConfidence: 'confirmed',
      venue: slot.venue, format: slot.format, activityType: slot.activity,
    };
    const id = `adjust:${hashText(key)}`;
    const row = {
      id, recordType: 'adjustment', sourceLotIds: [id], eventId: slot.eventId, eventDate: slot.date,
      eventName: slot.eventName || event.name || '', event, member, memberId: slot.memberId,
      memberName: slot.memberName, part: slot.part, ...partLabelFields(slot), benefit: slot.benefit || '', format: slot.format,
      activityType: slot.activity, venue: slot.venue, dateConfidence: 'confirmed',
      wonQuantity: 0, appliedQuantity: 0, ownedQuantity: net, attendedQuantity: 0,
      remainingQuantity: net, participationStatus: 'unattended', paymentStatus: 'unknown',
      source: { kind: 'withlive_adjustment' }, sources: ['withlive_adjustment'], deletedAt: null,
      userEdits: {}, hasAdjustments: true, adjustmentIds: bucket.entries.map(entry => entry.id),
      baselineShop: 0, baselineHistorical: 0, baselineComposition: {},
    };
    projected.push({ row, lots: [row] });
  }
  return { groups: projected, absorbed };
}

export function applyAttendance(row, attendedNet) {
  const owned = row.ownedQuantity || 0;
  const attended = Math.max(0, Math.min(owned, (Number.isSafeInteger(row.attendedQuantity) ? row.attendedQuantity : 0) + attendedNet));
  row.attendedQuantity = attended;
  row.remainingQuantity = Math.max(0, owned - attended);
  row.participationStatus = owned > 0 && attended >= owned ? 'attended' : attended === 0 ? 'unattended' : 'partial';
}

/**
 * Confirmed "used" marks are applied last (after transfers), spread over every row of the slot, so tickets that
 * arrived by transfer can be marked used as well and the result converges: pasting the same list again is a no-op.
 */
export function projectAttendance(groups, ledgerRaw) {
  const active = normalizeLedger(ledgerRaw).adjustments.filter(entry => !entry.revertedAt && entry.attendedDelta);
  if (!active.length) return groups;
  const buckets = new Map();
  for (const entry of active) {
    const key = slotKey(adjustmentFields(entry));
    if (!buckets.has(key)) buckets.set(key, { fields: adjustmentFields(entry), net: 0 });
    buckets.get(key).net += entry.attendedDelta;
  }
  const projected = groups.map(group => ({ ...group, row: { ...group.row } }));
  for (const bucket of buckets.values()) {
    let left = bucket.net;
    const rows = projected.map(group => group.row).filter(row => !row.recordType || row.recordType === 'adjustment')
      .filter(row => Number.isSafeInteger(row.ownedQuantity) && slotsCompatible(bucket.fields, slotFields(row)))
      .sort((a, b) => Number(Boolean(a.transferId)) - Number(Boolean(b.transferId)) || String(a.id).localeCompare(String(b.id)));
    for (const row of rows) {
      if (left <= 0) break;
      const attended = Number.isSafeInteger(row.attendedQuantity) ? row.attendedQuantity : 0;
      const room = Math.max(0, row.ownedQuantity - attended);
      const take = Math.min(room, left);
      if (take > 0) { applyAttendance(row, take); left -= take; }
    }
  }
  return projected;
}
