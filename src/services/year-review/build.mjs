import { projectStatisticGroups } from '../statistics.mjs';
import { calculateSpecialWinsForRows } from '../withlive-stats.mjs';
import { resolveSessionTimes } from '../../domain/part-identity.mjs';
import { japanCalendarDay, normalizeLedger, specialDrawing, specialDrawingForRow } from '../../domain/withlive-ledger.mjs';
import { say } from './wording.mjs';
import { recordsOf, slotsOf, defaultTier } from './records.mjs';
import { assignColors } from './colors.mjs';

/**
 * 2026 推活年度回顧 data layer (WP1). Pure: (snapshot, options) -> ReviewModel.
 *
 * Counting rules (Owner, 2026-12-11):
 * - Rows come from projectStatisticGroups, so Shop/WithLIVE pools, deletions, cancellations, tombstones,
 *   transfers and WithLIVE ledger adjustments are applied exactly as on the statistics page.
 * - A row counts attendedQuantity when known, else ownedQuantity. A projected incoming transfer is
 *   created as "unattended 0" by the projection itself (not by the user), so it counts its holding.
 * - Undated rows fall back to their import batch's date in Japan (dateBasis 'imported'); they are never the
 *   biggest day. Rows with neither are left out and reported in coverage.
 * - Only dates <= todayJapan within the review year count.
 * - 場 (one definition everywhere): consecutive calendar days merge into one.
 */

const JAPAN_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const BENEFIT_TYPES = Object.freeze(['私物サイン', '色紙サイン', 'サインA', 'サインB']);
const SIGNIFICANT_GAP_DAYS = 14;

const intValue = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);

function japanDateOf(timestamp) {
  const time = new Date(String(timestamp || ''));
  if (Number.isNaN(time.getTime())) return '';
  const parts = Object.fromEntries(JAPAN_DATE.formatToParts(time).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

export function memberInitial(name) {
  return Array.from(String(name || '').trim())[0] || '?';
}

/** 私物サイン／色紙サイン／サインA／サインB, else 'other'. Looks at the benefit, then the product in the event title. */
export function benefitType(row) {
  const text = `${row?.benefit || ''} ${row?.eventName || row?.event?.name || ''}`.normalize('NFKC');
  if (/私物/.test(text)) return '私物サイン';
  if (/色紙/.test(text)) return '色紙サイン';
  if (/サイン\s*A\b|サインA/.test(text)) return 'サインA';
  if (/サイン\s*B\b|サインB/.test(text)) return 'サインB';
  return 'other';
}

/**
 * Signatures come only from drawn extra-draw wins (specialDrawingForRow, state 'drawn'). Mark types that are signatures:
 * 当選 (a 私物／色紙 prize, typed by the ticket's benefit) and サインA／サインB. Any other drawn mark (サイン会, サインC…)
 * is still a win but not a signature; the audit page reports how many.
 */
export const SIGN_WIN_TYPES = Object.freeze(['当選', 'サインA', 'サインB']);
const signMarks = byType => Object.entries(byType || {}).filter(([type]) => SIGN_WIN_TYPES.includes(type));
const sumOf = entries => entries.reduce((sum, [, count]) => sum + count, 0);

/** サインA／B name themselves; 当選 is 私物／色紙 by the lot's benefit text, otherwise an unclassified サイン. Never guessed from the event name. */
function signKind(markType, benefit) {
  if (markType === 'サインA' || markType === 'サインB') return markType;
  const text = String(benefit || '').normalize('NFKC');
  if (/私物/.test(text)) return '私物サイン';
  if (/色紙/.test(text)) return '色紙サイン';
  return say('signs.unnamed');
}

/**
 * The signatures behind one drawn row. Returns { list, mismatch }: the list always sums to the row's signature wins, or
 * the row is left out (mismatch) when its wins cannot be assigned to a type.
 */
function signsOfRow(row, special, lotsById) {
  const marks = signMarks(special.byType);
  const target = sumOf(marks);
  const typedTotal = sumOf(Object.entries(special.byType || {}));
  // Wins that carry no mark type at all cannot be assigned: the whole row stays out of the list.
  if (special.wins !== typedTotal) return { list: [], mismatch: true };
  if (!target) return { list: [], mismatch: false };
  const lots = (row.sourceLotIds || []).map(id => lotsById.get(String(id)))
    .filter(lot => lot && !lot.deletedAt && lot.paymentStatus !== 'cancelled' && String(lot.source?.kind || '').startsWith('withlive_'));
  // First choice: each lot's own composition, cut at the row's total (never counted twice).
  let found = [];
  let room = target;
  for (const lot of lots) {
    for (const [type, count] of signMarks(specialDrawing(lot.ticketComposition || []).byType)) {
      const take = Math.min(count, room);
      if (take > 0) { found.push({ type: signKind(type, lot.benefit || row.benefit), count: take }); room -= take; }
    }
  }
  // Fallback only re-assigns types (a confirmed WithLIVE update replaces the imported composition); the total stays the row's.
  if (room > 0) {
    const kinds = new Set(lots.map(lot => signKind('当選', lot.benefit || row.benefit)));
    const only = kinds.size === 1 ? [...kinds][0] : say('signs.unnamed');
    found = marks.map(([type, count]) => ({ type: type === '当選' ? only : type, count }));
  }
  if (sumOf(found.map(item => [item.type, item.count])) !== target) return { list: [], mismatch: true };
  return { list: found.map(item => ({ date: row.date, memberId: String(row.memberId || row.memberName), memberName: row.memberName || row.member?.name || '', ...item })), mismatch: false };
}

function normalizedVenue(row) {
  if (row.format === 'online') return 'オンライン';
  return String(row.event?.venue || row.venue || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** The count of one projected row under the review basis, with the reason (for the audit page). */
export function reviewCount(row) {
  const owned = intValue(row.ownedQuantity);
  const attended = intValue(row.attendedQuantity);
  if (row.transferId && !attended) return { count: owned || 0, basis: 'transfer-holding' };
  if (attended !== null) return { count: attended, basis: row.participationStatus === 'unattended' ? 'unattended' : 'attended' };
  if (owned !== null) return { count: owned, basis: 'owned' };
  return { count: 0, basis: 'unconfirmed' };
}

function batchIdsOf(group) {
  return [group.row, ...group.lots].map(lot => lot?.source?.batchId).filter(Boolean);
}

function add(map, key, value) {
  map.set(key, (map.get(key) || 0) + value);
}

function topEntry(map) {
  let best = null;
  for (const [key, value] of map) if (!best || value > best[1]) best = [key, value];
  return best;
}

/** Consecutive-date runs; a run is one campaign (a trip, or a streak of online days). */
function campaignsOf(days) {
  const campaigns = [];
  for (const day of days) {
    const last = campaigns.at(-1);
    if (last && daysBetween(last.to, day.date) <= 1) {
      last.to = day.date;
      last.count += day.count;
      last.days += 1;
      for (const [venue, n] of day.venueCounts) add(last.venueCounts, venue, n);
      last.formats.add(day.format);
      continue;
    }
    campaigns.push({
      from: day.date, to: day.date, count: day.count, days: 1,
      venueCounts: new Map(day.venueCounts), formats: new Set([day.format]),
      gapBeforeDays: last ? daysBetween(last.to, day.date) - 1 : null,
    });
  }
  return campaigns.map(({ venueCounts, formats, ...campaign }) => ({
    ...campaign,
    venue: topEntry(venueCounts)?.[0] || '',
    format: formats.size === 1 ? [...formats][0] : 'mixed',
    collapsedGap: campaign.gapBeforeDays !== null && campaign.gapBeforeDays >= SIGNIFICANT_GAP_DAYS,
  }));
}

/** 部別人格, weighted by tickets so that small online days do not dilute a marathon day. */
function partPersona(rows) {
  const allTickets = rows.reduce((sum, row) => sum + row.reviewCount, 0);
  const parted = rows.filter(row => Number.isSafeInteger(row.part) && row.part > 0);
  const total = parted.reduce((sum, row) => sum + row.reviewCount, 0);
  const histogram = {};
  const byDate = new Map();
  for (const row of parted) {
    histogram[row.part] = (histogram[row.part] || 0) + row.reviewCount;
    if (!byDate.has(row.date)) byDate.set(row.date, []);
    byDate.get(row.date).push(row);
  }
  const favourite = Object.entries(histogram).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const marathonDays = new Set();
  let finale = 0;
  for (const [date, dayRows] of byDate) {
    const parts = new Set(dayRows.map(row => row.part));
    if (parts.size >= 4) marathonDays.add(date);
    const last = Math.max(...parts);
    if (last >= 4) finale += dayRows.filter(row => row.part === last).reduce((sum, row) => sum + row.reviewCount, 0);
  }
  const allDay = rows.filter(row => marathonDays.has(row.date)).reduce((sum, row) => sum + row.reviewCount, 0);
  const early = parted.filter(row => row.part <= 2).reduce((sum, row) => sum + row.reviewCount, 0);
  const evidence = { allDayTickets: allDay, allDayDays: marathonDays.size, finaleTickets: finale, earlyTickets: early, allTickets, partedTickets: total };
  const ratios = {
    allDayShare: allTickets ? allDay / allTickets : 0,
    finaleShare: total ? finale / total : 0,
    earlyShare: total ? early / total : 0,
  };
  const persona = total === 0 ? null
    : ratios.allDayShare >= 0.5 ? 'allday'
      : ratios.earlyShare >= 0.4 && ratios.earlyShare >= ratios.finaleShare ? 'early'
        : ratios.finaleShare >= 0.4 ? 'finale'
          : ratios.earlyShare >= 0.4 ? 'early' : 'free';
  return { histogram, favouritePart: favourite ? Number(favourite[0]) : null, tickets: total, persona, ratios, evidence };
}

/** Build the ReviewModel. `snapshot` is loadTicketSnapshot() plus `importBatches` (array) when available. */
export function buildYearReview(snapshot = {}, options = {}) {
  const year = String(options.year || 2026);
  const todayJapan = options.todayJapan || japanCalendarDay();
  const styles = options.memberStyles || {};
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const midYear = `${year}-06-30`;
  const batches = new Map((snapshot.importBatches || []).filter(Boolean).map(batch => [String(batch.id), batch]));
  const ledger = normalizeLedger(snapshot.withliveLedger);

  const { projectedAll, lotsById } = projectStatisticGroups(snapshot);
  const resolved = resolveSessionTimes(projectedAll.map(group => group.row));
  const groups = projectedAll.map((group, index) => ({ lots: group.lots, row: resolved[index] }));

  const coverage = { tickets: 0, importedDateTickets: 0, undatedExcludedRows: 0, unconfirmedRows: 0, unknownVenueTickets: 0 };
  const basisTotals = { attended: 0, owned: 0, 'transfer-holding': 0, unattended: 0 };
  const yearRows = [];
  // Wins are counted over every row in the year range, whatever its ticket count: the same rows the statistics center counts.
  const winRows = [];
  const allRows = [];
  let hasPriorYears = false;

  for (const group of groups) {
    const row = group.row;
    let date = ISO_DATE.test(row.eventDate || '') ? row.eventDate : '';
    let dateBasis = 'event';
    if (!date) {
      const batch = batchIdsOf(group).map(id => batches.get(String(id))).find(Boolean);
      date = batch ? japanDateOf(batch.createdAt) : '';
      dateBasis = 'imported';
    }
    const scope = !date ? 'undated' : date > todayJapan ? 'future' : date < yearStart ? 'before' : date > yearEnd ? 'after' : 'year';
    allRows.push({ row, date, scope });
    if (scope === 'year') winRows.push({ ...row, date, dateBasis, group });
    const { count, basis } = reviewCount(row);
    if (!date) {
      if (count > 0) coverage.undatedExcludedRows += 1;
      continue;
    }
    if (date > todayJapan) continue;
    if (date < yearStart) {
      if (count > 0) hasPriorYears = true;
      continue;
    }
    if (date > yearEnd) continue;
    if (basis === 'unconfirmed') { coverage.unconfirmedRows += 1; continue; }
    if (basis in basisTotals) basisTotals[basis] += basis === 'unattended' ? (intValue(row.ownedQuantity) || 0) : count;
    if (count <= 0) continue;
    yearRows.push({ ...row, date, dateBasis, reviewCount: count, reviewBasis: basis, group, venueName: normalizedVenue(row), benefitType: benefitType(row) });
  }
  yearRows.sort((a, b) => a.date.localeCompare(b.date) || (a.part ?? 99) - (b.part ?? 99) || String(a.id).localeCompare(String(b.id)));

  // ---- totals --------------------------------------------------------------------------------------------
  for (const row of yearRows) {
    coverage.tickets += row.reviewCount;
    if (row.dateBasis === 'imported') coverage.importedDateTickets += row.reviewCount;
    if (!row.venueName) coverage.unknownVenueTickets += row.reviewCount;
  }
  const tickets = coverage.tickets;

  // ---- members -----------------------------------------------------------------------------------------
  const memberMap = new Map();
  for (const row of yearRows) {
    const id = String(row.memberId || `unknown:${row.memberName || row.id}`);
    if (!memberMap.has(id)) {
      const name = row.memberName || row.member?.name || '成員待確認';
      memberMap.set(id, {
        id, name, color: '', initial: memberInitial(name),
        avatarRef: styles[id]?.avatarRef || null, tier: defaultTier(name), count: 0, share: 0, firstDate: row.date, firstEventDate: null, h1: 0, h2: 0,
        priorYearCount: null,
      });
    }
    const member = memberMap.get(id);
    member.count += row.reviewCount;
    if (row.dateBasis !== 'imported' && !member.firstEventDate) member.firstEventDate = row.date;   // rows are in date order
    if (row.date <= midYear) member.h1 += row.reviewCount; else member.h2 += row.reviewCount;
  }
  if (hasPriorYears) {
    for (const group of groups) {
      const row = group.row;
      if (!ISO_DATE.test(row.eventDate || '') || row.eventDate >= yearStart) continue;
      const member = memberMap.get(String(row.memberId || ''));
      if (member) member.priorYearCount = (member.priorYearCount || 0) + reviewCount(row).count;
    }
    for (const member of memberMap.values()) if (member.priorYearCount === null) member.priorYearCount = 0;
  }
  const members = [...memberMap.values()]
    .map(member => ({ ...member, share: tickets ? member.count / tickets : 0 }))
    .sort((a, b) => b.count - a.count || a.firstDate.localeCompare(b.firstDate) || a.name.localeCompare(b.name, 'ja'));
  assignColors(members, styles);

  // ---- days, biggest day, campaigns ----------------------------------------------------------------------
  const dayMap = new Map();
  for (const row of yearRows) {
    if (!dayMap.has(row.date)) {
      dayMap.set(row.date, { date: row.date, count: 0, bases: new Set(), venueCounts: new Map(), formats: new Set(), parts: new Map(), memberCounts: new Map(), activityMemberIds: new Set(), slotCounts: new Map() });
    }
    const day = dayMap.get(row.date);
    day.count += row.reviewCount;
    day.bases.add(row.dateBasis);
    if (row.venueName) add(day.venueCounts, row.venueName, row.reviewCount);
    day.formats.add(row.format === 'online' || row.format === 'physical' ? row.format : 'unknown');
    if (Number.isSafeInteger(row.part)) add(day.parts, row.part, row.reviewCount);
    add(day.memberCounts, String(row.memberId || row.memberName), row.reviewCount);
    if (row.dateBasis === 'event') day.activityMemberIds.add(String(row.memberId || row.memberName));
    add(day.slotCounts, JSON.stringify([String(row.memberId || row.memberName), row.part ?? null]), row.reviewCount);
  }
  const days = [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)).map(day => ({
    date: day.date,
    count: day.count,
    dateBasis: day.bases.size === 1 ? [...day.bases][0] : 'mixed',
    venue: topEntry(day.venueCounts)?.[0] || '',
    venueCounts: day.venueCounts,
    format: day.formats.size === 1 ? [...day.formats][0] : 'mixed',
    parts: [...day.parts].sort((a, b) => a[0] - b[0]).map(([part, count]) => ({ part, count })),
    members: [...day.memberCounts].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, count })),
    // Share cards count actual event dates, never import dates or ticket quantity.
    activityMemberIds: [...day.activityMemberIds].sort(),
    topSlot: (() => { const [key, count] = topEntry(day.slotCounts) || ['[null,null]', 0]; const [memberId, part] = JSON.parse(key); return { memberId, part, count }; })(),
  }));
  const eventDays = days.filter(day => day.dateBasis === 'event');
  const biggest = eventDays.reduce((best, day) => (!best || day.count > best.count ? day : best), null);
  const biggestDay = biggest ? {
    date: biggest.date, venue: biggest.venue, format: biggest.format, count: biggest.count,
    partCount: biggest.parts.length, parts: biggest.parts, members: biggest.members, topSlot: biggest.topSlot,
  } : null;
  const campaigns = campaignsOf(days);

  // ---- race --------------------------------------------------------------------------------------------
  const raceDates = days.map(day => day.date);
  const daily = new Map();
  for (const row of yearRows) add(daily, `${String(row.memberId || `unknown:${row.memberName || row.id}`)}|${row.date}`, row.reviewCount);
  const series = {};
  for (const member of members) {
    let running = 0;
    series[member.id] = raceDates.map(date => (running += daily.get(`${member.id}|${date}`) || 0));
  }
  const race = {
    dates: raceDates,
    series,
    gaps: (() => {
      const gaps = raceDates.slice(1).map((date, index) => ({ from: raceDates[index], to: date, days: daysBetween(raceDates[index], date) - 1 }));
      const longest = gaps.reduce((best, gap) => !best || gap.days > best.days ? gap : best, null);
      return longest?.days >= 30 ? [longest] : [];
    })(),
  };

  // ---- special draws (perk wins; never mixed with ticket counts) ---------------------------------------
  const drawsByMember = new Map();
  const drawsByType = new Map();
  let wins = 0;
  const drawnSlots = [];
  const drawnSlotsByKey = new Map();
  const signs = [];
  let unrecordedRows = 0;
  let otherWinMarks = 0;
  const signMismatchRows = [];
  const inferred = { rows: 0, wins: 0 };
  winRows.sort((a, b) => a.date.localeCompare(b.date) || (a.part ?? 99) - (b.part ?? 99) || String(a.id).localeCompare(String(b.id)));
  for (const row of winRows) {
    // A transferred ticket never counts a win of its own: the origin row already did.
    if (row.transferId) continue;
    const special = specialDrawingForRow(row, lotsById, ledger, { todayJapan });
    // No composition on any ticket of this row means nothing was recorded: not counted, not guessed.
    if (!special.wins && !(row.group.lots || []).some(lot => lot.ticketComposition?.length)) unrecordedRows += 1;
    // 'inferred' is a projection, not an observed draw; 'pending' and 'unknown' are not draws either. Only 'drawn' counts.
    if (special.state === 'inferred') { inferred.rows += 1; inferred.wins += special.wins || 0; }
    if (special.state !== 'drawn') continue;
    const key = JSON.stringify([row.date, row.part ?? null]);
    const slot = drawnSlotsByKey.get(key) || { date: row.date, part: row.part ?? null, wins: 0 };
    slot.wins += special.wins;
    drawnSlotsByKey.set(key, slot);
    if (!special.wins) continue;
    const { list, mismatch } = signsOfRow(row, special, lotsById);
    signs.push(...list);
    if (mismatch) signMismatchRows.push({ date: row.date, memberId: String(row.memberId || row.memberName), wins: special.wins });
    otherWinMarks += special.wins - sumOf(signMarks(special.byType));
    wins += special.wins;
    add(drawsByMember, String(row.memberId || row.memberName), special.wins);
    for (const [type, n] of Object.entries(special.byType || {})) add(drawsByType, type, n);
  }
  drawnSlots.push(...[...drawnSlotsByKey.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.part ?? Infinity) - (b.part ?? Infinity)));
  let dry = { length: 0 };
  let current = null;
  for (const slot of drawnSlots) {
    if (slot.wins > 0) { current = null; continue; }
    current = current
      ? { ...current, length: current.length + 1, to: slot.date, toPart: slot.part }
      : { length: 1, from: slot.date, fromPart: slot.part, to: slot.date, toPart: slot.part };
    if (current.length > dry.length) dry = current;
  }
  const draws = {
    wins,
    drawnSlots: drawnSlots.length,
    byMember: Object.fromEntries([...drawsByMember].sort((a, b) => b[1] - a[1])),
    byType: Object.fromEntries(drawsByType),
    luckiestMemberId: topEntry(drawsByMember)?.[0] || null,
    longestDrySlots: dry.length,
    drySpan: dry.length ? { from: dry.from, fromPart: dry.fromPart, to: dry.to, toPart: dry.toPart } : null,
  };

  // ---- audit (dedupe verification; not shown in the review itself) ---------------------------------------
  const inYear = date => date >= yearStart && date <= yearEnd && date <= todayJapan;
  const rawLots = (snapshot.ticketLots || []).filter(lot => lot && !lot.deletedAt && lot.paymentStatus !== 'cancelled' && inYear(String(lot.eventDate || '')));
  const audit = {
    rawLotCount: rawLots.length,
    rawLotQuantity: rawLots.reduce((sum, lot) => sum + (intValue(lot.attendedQuantity) ?? intValue(lot.ownedQuantity) ?? intValue(lot.wonQuantity) ?? 0), 0),
    projectedRowCount: yearRows.length,
    basisTotals,
    mergedGroups: yearRows.filter(row => row.group.lots.length > 1).map(row => ({
      date: row.date, memberName: row.memberName, part: row.part, count: row.reviewCount,
      sources: row.sources || [], lotIds: row.group.lots.map(lot => String(lot.id)),
    })),
    transferRows: yearRows.filter(row => row.transferId).map(row => ({ date: row.date, memberName: row.memberName, part: row.part, count: row.reviewCount })),
  };

  // ---- reconciliation with the statistics center (same function, same rows; only the year range differs) --------------
  const statsRows = allRows.map(entry => entry.row);
  const statsCenter = calculateSpecialWinsForRows(snapshot, statsRows, { todayJapan });
  const nameById = new Map();
  const reconcileDetail = allRows.map(({ row, date, scope }) => {
    const special = specialDrawingForRow(row, lotsById, ledger, { todayJapan });
    const memberId = String(row.memberId || `unknown:${row.memberName || row.id}`);
    nameById.set(memberId, row.memberName || row.member?.name || memberId);
    return { date, memberId, scope, state: special.state, wins: special.wins || 0, byType: special.byType || {}, part: row.part ?? null };
  }).filter(entry => entry.wins > 0);
  const scopeReason = { before: `早於 ${year} 年（年份範圍外）`, after: `晚於 ${year} 年底（年份範圍外）`, future: '日期在今天之後（未來日程不算）', undated: '沒有日期也沒有匯入日', year: '' };
  const toNames = byId => Object.fromEntries([...byId].map(([id, n]) => [nameById.get(id) || id, n]));
  const reconcile = {
    statsCenterTotal: statsCenter.total,
    statsCenterByMember: toNames(statsCenter.byMember),
    reviewTotal: wins,
    reviewByMember: Object.fromEntries(Object.entries(Object.fromEntries(drawsByMember)).map(([id, n]) => [nameById.get(id) || id, n])),
    excluded: reconcileDetail.filter(entry => entry.scope !== 'year').map(entry => ({ date: entry.date, member: nameById.get(entry.memberId) || entry.memberId, wins: entry.wins, types: entry.byType, reason: scopeReason[entry.scope] })),
  };
  reconcile.excludedWins = reconcile.excluded.reduce((sum, entry) => sum + entry.wins, 0);
  reconcile.balanced = reconcile.statsCenterTotal === reconcile.reviewTotal + reconcile.excludedWins;
  audit.reconcile = reconcile;

  // The year's own sessions (date + event name), for the one the player picks as "the one to go to again".
  const choiceKeys = new Set();
  const eventChoices = [];
  for (const row of yearRows) {
    if (row.dateBasis !== 'event') continue;
    const name = String(row.eventName || row.event?.name || row.venueName || '').trim();
    const key = `${row.date}|${name}`;
    if (name && !choiceKeys.has(key)) { choiceKeys.add(key); eventChoices.push({ date: row.date, name }); }
  }
  eventChoices.sort((x, y) => x.date.localeCompare(y.date) || x.name.localeCompare(y.name, 'ja'));
  const parts = partPersona(yearRows);
  const known = new Set(members.map(member => member.id));
  const signOnlyMembers = [...new Map(signs.filter(sign => !known.has(sign.memberId)).map(sign => [sign.memberId, { id: sign.memberId, name: sign.memberName || say('common.unknownMember'), color: '#c9a0dc', initial: memberInitial(sign.memberName), tier: 'C', count: 0 }])).values()];

  return {
    year: Number(year), todayJapan, generatedAt: new Date().toISOString(),
    coverage, audit,
    totals: { tickets, days: days.length, members: members.length },
    signs: signs.sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type, 'ja')),
    eventChoices,
    signOnlyMembers,
    signsUnrecordedRows: unrecordedRows, signsOtherWinMarks: otherWinMarks, signsMismatchRows: signMismatchRows, inferredDraws: inferred,
    records: recordsOf(yearRows),
    slots: slotsOf(yearRows),
    members,
    days: days.map(({ venueCounts, ...day }) => day),
    campaigns, biggestDay, race, draws,
    parts,
  };
}
