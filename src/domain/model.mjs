import { partIdentity } from './part-identity.mjs';
import { parseStrictInteger } from '../utils/integers.mjs';
const COUNT_FIELDS = [
  'appliedQuantity', 'wonQuantity', 'ownedQuantity', 'attendedQuantity', 'remainingQuantity',
];

const cleanText = value => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').trim();

function quantity(value, field, warnings) {
  if (value === undefined || value === null || value === '') return null;
  // Strict parsing: Number() would accept '0x10', '1e3' or '  ' (-> 0).
  const parsed = typeof value === 'number' ? value : parseStrictInteger(String(value).trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    warnings.push(`${field} 不是有效的非負整數`);
    return null;
  }
  return parsed;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
    ? value
    : null;
}

function idPart(value) {
  return encodeURIComponent(cleanText(value)).replaceAll('%', '_').slice(0, 700) || 'unknown';
}

function statusFrom(input, ownedQuantity, attendedQuantity) {
  const text = cleanText(input.usageStatus || input.statusLabel || '');
  if (/利用済み|参加済/.test(text)) return 'attended';
  const explicit = input.participationStatus;
  if (['attended', 'unattended', 'partial', 'unknown'].includes(explicit)) return explicit;
  if (attendedQuantity !== null && ownedQuantity !== null) {
    if (attendedQuantity === 0 && ownedQuantity > 0 && input.attendanceConfirmed === true) return 'unattended';
    if (attendedQuantity >= ownedQuantity && ownedQuantity > 0) return 'attended';
    if (attendedQuantity > 0) return 'partial';
  }
  return 'unknown';
}

function normalizeComposition(rows, warnings, expectedTotal) {
  if (!Array.isArray(rows)) return [];
  const composition = rows.slice(0, 100).map(row => ({
    type: cleanText(row?.type || row?.label || ''),
    quantity: quantity(row?.quantity, '券種分項數量', warnings),
  })).filter(row => row.type);
  const known = composition.length > 0 && composition.every(row => row.quantity !== null);
  const subtotal = known ? composition.reduce((sum, row) => sum + row.quantity, 0) : null;
  if (expectedTotal !== null && subtotal !== null && subtotal !== expectedTotal) {
    warnings.push(`券種分項合計 ${subtotal} 張與頁面總張數 ${expectedTotal} 張不一致；已保留兩者`);
  }
  return composition;
}

function sourceRef(source = {}) {
  const result = { kind: cleanText(source.kind || 'unknown') };
  if (source.batchId) result.batchId = cleanText(source.batchId);
  if (source.sourceRecordId) result.sourceRecordId = cleanText(source.sourceRecordId);
  return result;
}

/** Canonical member id, identical to the one normalizeImportedRecord derives from a name. */
export function memberIdFor(name, group = '') {
  return `member:${idPart(cleanText(group))}:${idPart(cleanText(name).replace(/\s+/g, ''))}`;
}

/** Convert one validated parser row into canonical event, member, application, and ticket data. */
export function normalizeImportedRecord(input, source = {}) {
  const warnings = [];
  const memberName = cleanText(input?.memberName);
  if (!memberName) throw new TypeError('成員姓名不可空白');

  const kind = cleanText(source.kind || 'unknown');
  const eventName = cleanText(input.eventName || '未命名活動');
  const date = validDate(input.eventDate) || null;
  const eventDateText = cleanText(input.eventDateText || input.eventDate || '');
  if (input.eventDate && !date) warnings.push('活動日期格式不正確，已保留為待確認');
  const dateConfidence = date && ['confirmed', 'inferred'].includes(input.eventDateConfidence)
    ? input.eventDateConfidence
    : 'unknown';
  const venue = cleanText(input.venue);
  const format = ['physical', 'online'].includes(input.format) ? input.format : 'unknown';
  const activityType = cleanText(input.activityType || 'unknown');
  const eventId = cleanText(input.eventId) || `event:${idPart(eventName)}:${date || 'unknown'}:${idPart(venue)}`;
  const memberGroup = cleanText(input.memberGroup || '');
  const memberIdentity = memberName.replace(/\s+/g, '');
  const memberId = cleanText(input.memberId) || `member:${idPart(memberGroup)}:${idPart(memberIdentity)}`;
  const ref = sourceRef(source);
  const recordId = cleanText(source.sourceRecordId || input.sourceRecordId);
  const baseRecordId = recordId || `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const partValue = quantity(input.part, '部別', warnings);
  const part = partValue !== null && partValue > 0 ? partValue : null;
  const appliedQuantity = quantity(input.appliedQuantity, '申請張數', warnings);
  const wonQuantity = quantity(input.wonQuantity, '當選張數', warnings);
  const lostQuantity = quantity(input.lostQuantity, '落選張數', warnings);
  const totalQuantity = quantity(input.totalQuantity, '頁面總張數', warnings);
  let ownedQuantity = quantity(input.ownedQuantity, '持券張數', warnings);
  let attendedQuantity = quantity(input.attendedQuantity, '已參加張數', warnings);
  const paymentStatus = ['pending', 'paid', 'cancelled', 'unknown'].includes(input.paymentStatus)
    ? input.paymentStatus
    : 'unknown';

  if (ownedQuantity === null && ['withlive_physical', 'withlive_online'].includes(kind) && totalQuantity !== null) {
    ownedQuantity = totalQuantity;
  }
  if (ownedQuantity === null && kind.startsWith('official_shop') && wonQuantity > 0 && paymentStatus !== 'cancelled') {
    ownedQuantity = wonQuantity;
  }
  const usageText = cleanText(input.usageStatus || input.statusLabel || '');
  if (attendedQuantity === null && ownedQuantity !== null && /利用済み|参加済/.test(usageText)) {
    attendedQuantity = ownedQuantity;
  }
  let remainingQuantity = ownedQuantity !== null && attendedQuantity !== null
    ? Math.max(0, ownedQuantity - attendedQuantity)
    : null;
  const participationStatus = statusFrom(input, ownedQuantity, attendedQuantity);
  if (participationStatus === 'unattended' && ownedQuantity !== null && attendedQuantity === null) {
    attendedQuantity = 0;
    remainingQuantity = ownedQuantity;
  }
  if (participationStatus === 'attended' && ownedQuantity !== null && attendedQuantity === null) {
    attendedQuantity = ownedQuantity;
    remainingQuantity = 0;
  }

  const composition = normalizeComposition(input.ticketComposition, warnings, totalQuantity);
  const event = {
    id: eventId,
    name: eventName,
    date,
    dateText: eventDateText,
    dateConfidence,
    venue,
    format,
    activityType,
  };
  const member = {
    id: memberId,
    name: memberName,
    group: memberGroup,
    aliases: [],
  };

  let application = null;
  if (appliedQuantity !== null || wonQuantity !== null || lostQuantity !== null) {
    application = {
      id: `application:${idPart(baseRecordId)}`,
      eventId,
      memberId,
      part,
      ...(input.partLabel ? { partLabel: cleanText(input.partLabel) } : {}),
      appliedQuantity,
      wonQuantity,
      lostQuantity,
      unitPrice: quantity(input.unitPrice, '單價', warnings),
      amount: quantity(input.amount, '金額', warnings),
      paymentStatus,
      source: ref,
    };
  }

  const hasWinningLot = wonQuantity === null || wonQuantity > 0;
  const hasTicketCount = ownedQuantity === null || ownedQuantity > 0;
  const ticketLot = hasWinningLot && hasTicketCount ? {
    id: `ticket:${idPart(baseRecordId)}`,
    eventId,
    eventDate: date,
    eventDateText,
    memberId,
    part,
    ...(input.partLabel ? { partLabel: cleanText(input.partLabel) } : {}),
    ...(input.sessionTime ? { sessionTime: cleanText(input.sessionTime) } : {}),
    benefit: cleanText(input.benefit || ''),
    format,
    activityType,
    appliedQuantity,
    wonQuantity,
    ownedQuantity,
    attendedQuantity,
    remainingQuantity,
    participationStatus,
    paymentStatus,
    ticketComposition: composition,
    notes: cleanText(input.notes || ''),
    dateConfidence,
    source: ref,
    deletedAt: null,
    userEdits: {},
  } : null;

  return { event, member, ticketLot, application, warnings };
}

function sumKnown(records, field) {
  return records.reduce((sum, record) => sum + (Number.isSafeInteger(record[field]) ? record[field] : 0), 0);
}

/** Aggregate ticket quantities, collapsing only source lots with an explicitly confirmed link. */
export function summarizeTicketLots(lots = [], confirmedLinks = []) {
  const byId = new Map(lots.filter(lot => lot && lot.id && !lot.deletedAt).map(lot => [lot.id, lot]));
  const canonical = new Map();
  for (const link of confirmedLinks) {
    if (link?.status !== 'confirmed' || !link.leftId || !link.rightId) continue;
    const left = canonical.get(link.leftId) || link.leftId;
    const right = canonical.get(link.rightId) || link.rightId;
    const id = link.canonicalId || left;
    canonical.set(link.leftId, id);
    canonical.set(link.rightId, id);
    for (const [member, target] of canonical) if (target === left || target === right) canonical.set(member, id);
  }

  const unique = new Map();
  for (const lot of byId.values()) {
    const key = canonical.get(lot.id) || lot.id;
    if (!unique.has(key)) {
      unique.set(key, byId.get(key) || lot);
      continue;
    }
    const previous = unique.get(key);
    const preferred = (lot.ownedQuantity !== null && lot.ownedQuantity !== undefined ? 1 : 0)
      + (lot.attendedQuantity !== null && lot.attendedQuantity !== undefined ? 1 : 0);
    const current = (previous.ownedQuantity !== null && previous.ownedQuantity !== undefined ? 1 : 0)
      + (previous.attendedQuantity !== null && previous.attendedQuantity !== undefined ? 1 : 0);
    if (preferred > current) unique.set(key, lot);
  }
  const records = [...unique.values()];
  const attended = records.filter(lot => Number.isSafeInteger(lot.attendedQuantity) && lot.attendedQuantity > 0);
  const members = new Set(attended.map(lot => lot.memberId).filter(Boolean));
  const days = new Set(attended.map(lot => lot.eventDate || lot.date).filter(Boolean));
  const parts = new Set(records.filter(lot => partIdentity(lot))
    .map(lot => `${lot.eventId || ''}|${lot.memberId || ''}|${partIdentity(lot)}`));

  return {
    appliedQuantity: sumKnown(records, 'appliedQuantity'),
    wonQuantity: sumKnown(records, 'wonQuantity'),
    ownedQuantity: sumKnown(records, 'ownedQuantity'),
    attendedQuantity: sumKnown(records, 'attendedQuantity'),
    remainingQuantity: sumKnown(records, 'remainingQuantity'),
    pendingConfirmationQuantity: records.reduce((sum, lot) => sum + (lot.wonQuantity > 0 && lot.ownedQuantity == null ? lot.wonQuantity : 0), 0),
    participationParts: parts.size,
    attendedDays: days.size,
    attendedMembers: members.size,
    lots: records.length,
  };
}

export const QUANTITY_FIELDS = Object.freeze([...COUNT_FIELDS]);
