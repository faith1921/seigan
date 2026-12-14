import { effectiveTicketLot } from '../domain/holdings.mjs';
import { memberIdFor } from '../domain/model.mjs';
import { WITHLIVE_LEDGER_KEY, normalizeLedger } from '../domain/withlive-ledger.mjs';
import { transact } from '../storage/indexeddb.mjs';
import { parseStrictInteger } from '../utils/integers.mjs';
import { calculateStatistics } from './statistics.mjs';

const EDITABLE_FIELDS = new Set(['ownedQuantity', 'attendedQuantity', 'participationStatus', 'notes']);
const PARTICIPATION_STATUSES = new Set(['attended', 'unattended', 'partial', 'unknown']);
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const TICKET_READ_STORES = ['applications', 'deletedRecords', 'events', 'members', 'settings', 'sourceLinks', 'ticketLots'];

function ticketError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function dateText(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day ? value : '';
}

function quantity(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const number = parseStrictInteger(value);
  if (number === null || number > 100_000) {
    throw new TypeError(`${label}必須是 0 至 100,000 的整數`);
  }
  return number;
}

function noteText(value) {
  const note = String(value ?? '').replace(CONTROL_CHARS, '').trim();
  if (note.length > 2_000) throw new RangeError('備註不可超過 2,000 個字元');
  return note;
}

function trackEdit(edits, field, previous, value, editedAt) {
  // `previous` is the value before the FIRST edit: originalHoldingQuantity() relies on it as the imported total,
  // so a second edit (6 -> 4 -> 3) must not replace it with the intermediate 4.
  if (previous !== value) edits[field] = { previous: edits[field] ? edits[field].previous : (previous ?? null), value: value ?? null, editedAt };
}

/** Apply and validate user-editable ticket fields without changing source identity. */
export function applyTicketPatch(current, patch, now = new Date().toISOString()) {
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new TypeError('券紀錄格式不正確');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('修改內容格式不正確');
  for (const field of Object.keys(patch)) {
    if (!EDITABLE_FIELDS.has(field)) throw new TypeError(`欄位「${field}」不可修改`);
  }

  const has = field => Object.hasOwn(patch, field);
  const previousOwned = quantity(current.ownedQuantity, '持券張數');
  const previousAttended = quantity(current.attendedQuantity, '已參加張數');
  const ownedQuantity = has('ownedQuantity') ? quantity(patch.ownedQuantity, '持券張數') : previousOwned;
  let attendedQuantity = has('attendedQuantity')
    ? quantity(patch.attendedQuantity, '已參加張數')
    : previousAttended;
  let participationStatus = has('participationStatus')
    ? patch.participationStatus
    : (current.participationStatus || 'unknown');

  if (!PARTICIPATION_STATUSES.has(participationStatus)) throw new TypeError('參加狀態無效');
  if (has('participationStatus')) {
    if (participationStatus === 'attended') attendedQuantity = ownedQuantity;
    if (participationStatus === 'unattended') attendedQuantity = ownedQuantity === null ? null : 0;
    if (participationStatus === 'unknown') attendedQuantity = null;
  } else if (has('ownedQuantity') || has('attendedQuantity')) {
    if (ownedQuantity === null || attendedQuantity === null) participationStatus = 'unknown';
    else if (attendedQuantity === 0) participationStatus = 'unattended';
    else if (attendedQuantity >= ownedQuantity) participationStatus = 'attended';
    else participationStatus = 'partial';
  }

  if (ownedQuantity === null && attendedQuantity !== null) {
    throw new TypeError('持券張數未知時，不能設定已參加張數');
  }
  if (ownedQuantity !== null && attendedQuantity !== null && attendedQuantity > ownedQuantity) {
    throw new TypeError('已參加張數不可大於持券張數');
  }
  if (participationStatus === 'partial'
      && (ownedQuantity === null || ownedQuantity < 2 || attendedQuantity === null
        || attendedQuantity <= 0 || attendedQuantity >= ownedQuantity)) {
    throw new TypeError('部分參加需要有效的持券張數與已參加張數');
  }
  if (participationStatus === 'attended' && ownedQuantity !== null) attendedQuantity = ownedQuantity;
  if (participationStatus === 'unattended' && ownedQuantity !== null) attendedQuantity = 0;

  const remainingQuantity = ownedQuantity !== null && attendedQuantity !== null
    ? Math.max(0, ownedQuantity - attendedQuantity)
    : null;
  const notes = has('notes') ? noteText(patch.notes) : noteText(current.notes);
  const next = {
    ...current,
    ownedQuantity,
    attendedQuantity,
    remainingQuantity,
    participationStatus,
    notes,
    userEdits: { ...(current.userEdits || {}) },
  };
  const editedAt = typeof now === 'string' && !Number.isNaN(Date.parse(now)) ? now : new Date().toISOString();
  for (const field of ['ownedQuantity', 'attendedQuantity', 'participationStatus', 'notes']) {
    trackEdit(next.userEdits, field, current[field], next[field], editedAt);
  }
  if (Object.keys(patch).some(field => current[field] !== next[field])) next.modifiedAt = editedAt;
  return next;
}

/** Upcoming activities stay visible even before quantity or attendance is known. */
export function selectScheduleLots(rows = [], { today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }) } = {}) {
  return rows.map(effectiveTicketLot).filter(row => {
    const eventDate = dateText(row?.eventDate || row?.event?.date);
    const owned = row.ownedQuantity;
    return !row?.deletedAt && row?.paymentStatus !== 'cancelled' && eventDate && eventDate >= today
      && (row.memberId || row.memberName || row.member?.name) && ((Number.isSafeInteger(row.part) && row.part > 0) || row.partLabel === '振替部')
      && (owned == null || owned > 0) && (row.remainingQuantity == null || row.remainingQuantity > 0)
      && row.participationStatus !== 'attended';
  });
}

/** History keeps inferred and undated records visible while hiding recycled lots. */
export function selectHistoryLots(rows = []) {
  return rows.filter(row => !row?.deletedAt);
}

export function filterHistoryRows(rows = [], filters = {}) {
  const query = String(filters.query || '').trim().toLocaleLowerCase();
  return rows.filter(row => {
    if (filters.format && filters.format !== 'all' && row.format !== filters.format) return false;
    if (filters.status && filters.status !== 'all' && row.participationStatus !== filters.status) return false;
    const eventDate = dateText(row.eventDate || row.event?.date);
    if (filters.from && (!eventDate || eventDate < filters.from)) return false;
    if (filters.to && (!eventDate || eventDate > filters.to)) return false;
    if (!query) return true;
    const readableFormat = row.format === 'online' ? '線上' : row.format === 'physical' ? '實體' : '';
    const activityType = row.activityType || row.event?.activityType || '';
    const readableActivity = activityType === 'talk' ? 'お話し會 線上お話し會'
      : activityType === 'handshake' ? '實體握手會 握手會'
        : activityType === 'photo' ? '2ショット写真会 雙人合照會' : '';
    const searchable = [
      row.member?.name, row.memberName, row.event?.name, row.eventName, row.event?.venue, row.venue,
      eventDate, row.eventDateText, row.part, row.partLabel, row.sessionTime, row.benefit, row.activityType, row.format,
      readableFormat, readableActivity, row.participationStatus, row.source?.kind, row.notes,
    ].filter(value => value !== null && value !== undefined).join(' ').toLocaleLowerCase();
    return searchable.includes(query);
  });
}

function readTicketSnapshot(db) {
  return new Promise((resolve, reject) => {
    let transaction;
    try { transaction = db.transaction(TICKET_READ_STORES, 'readonly'); }
    catch (error) { reject(error); return; }
    const snapshot = {};
    let pending = TICKET_READ_STORES.length;
    for (const name of TICKET_READ_STORES) {
      const request = transaction.objectStore(name).getAll();
      request.onsuccess = () => {
        snapshot[name] = request.result;
        if (--pending === 0) {
          const revision = snapshot.settings.find(setting => setting.key === 'databaseRevision')?.value;
          resolve({
            revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
            events: snapshot.events,
            members: snapshot.members,
            applications: snapshot.applications,
            ticketLots: snapshot.ticketLots,
            deletedRecords: snapshot.deletedRecords,
            sourceLinks: snapshot.sourceLinks,
            transfers: Array.isArray(snapshot.settings.find(setting => setting.key === 'ticketly-transfers-v1')?.value)
              ? snapshot.settings.find(setting => setting.key === 'ticketly-transfers-v1').value : [],
            withliveLedger: normalizeLedger(snapshot.settings.find(setting => setting.key === WITHLIVE_LEDGER_KEY)?.value),
          });
        }
      };
      request.onerror = () => reject(request.error || new Error('無法讀取券紀錄'));
    }
    transaction.onerror = () => reject(transaction.error || new Error('無法讀取券紀錄'));
    transaction.onabort = () => reject(transaction.error || new Error('讀取券紀錄已中斷'));
  });
}

export function joinTicketRows(snapshot) {
  const events = new Map((snapshot?.events || []).map(event => [event.id, event]));
  const members = new Map((snapshot?.members || []).map(member => [member.id, member]));
  return (snapshot?.ticketLots || []).map(ticketLot => ({
    ...effectiveTicketLot(ticketLot),
    event: events.get(ticketLot.eventId) || null,
    member: members.get(ticketLot.memberId) || null,
  }));
}

/** Source IDs represented by active ticket lots, shared by history and import duplicate checks. */
export function representedApplicationSourceIds(snapshot) {
  return new Set((snapshot?.ticketLots || [])
    .filter(ticketLot => !ticketLot.deletedAt)
    .map(ticketLot => ticketLot.source?.sourceRecordId)
    .filter(Boolean));
}

/** Return application-only rows for history, without repeating applications represented by ticket lots. */
export function joinApplicationHistoryRows(snapshot) {
  const events = new Map((snapshot?.events || []).map(event => [event.id, event]));
  const members = new Map((snapshot?.members || []).map(member => [member.id, member]));
  const representedSources = representedApplicationSourceIds(snapshot);
  return (snapshot?.applications || [])
    .filter(application => !application.source?.sourceRecordId
      || !representedSources.has(application.source.sourceRecordId))
    .map(application => {
      const event = events.get(application.eventId) || null;
      return {
        ...application,
        id: `history:${application.id}`,
        recordType: 'application',
        event,
        eventDate: event?.date || null,
        eventDateText: event?.dateText || '',
        eventName: event?.name || '未命名活動',
        member: members.get(application.memberId) || null,
        format: event?.format || 'unknown',
        activityType: event?.activityType || 'unknown',
        source: application.source || null,
      };
    });
}

export function joinDeletedRows(snapshot) {
  const lots = new Map((snapshot?.ticketLots || []).map(ticketLot => [ticketLot.id, ticketLot]));
  return (snapshot?.deletedRecords || [])
    .filter(deletion => deletion.status !== 'restored')
    .map(deletion => {
      const lot = lots.get(deletion.originalId);
      return lot ? { ...deletion, ticket: joinTicketRows({ ...snapshot, ticketLots: [lot] })[0] } : null;
    })
    .filter(Boolean);
}

/** Read the records and revision needed to render the schedule, history, and recycle bin. */
export function loadTicketSnapshot(db) {
  return readTicketSnapshot(db);
}

function requireTicket(snapshot, id) {
  const ticket = snapshot.ticketLots.find(row => row.id === id);
  if (!ticket) throw ticketError('找不到這筆券紀錄', 'TICKET_NOT_FOUND');
  return ticket;
}

function auditedSystemEdit(ticket, field, value, editedAt) {
  const userEdits = { ...(ticket.userEdits || {}) };
  userEdits[field] = { previous: ticket[field] ?? null, value, editedAt };
  return { ...ticket, [field]: value, modifiedAt: editedAt, userEdits };
}

/** Most lots have no active transfers. Avoid a full historical statistics
 *  recomputation during a simple quantity change or recycle operation. */
function hasLinkedActiveTransfers(snapshot, id) {
  if (!(snapshot.transfers || []).some(entry => !entry.reversedAt)) return false;
  return calculateStatistics(snapshot).rows.some(row =>
    row.hasActiveTransfers && (row.sourceLotIds || []).includes(String(id)));
}

/** Save a validated ticket edit with a revision check inside the IndexedDB transaction. */
export async function updateTicket(db, id, patch, expectedRevision) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('修改內容格式不正確');
  const hasDateEdit = Object.hasOwn(patch, 'confirmEventDate') || Object.hasOwn(patch, 'eventDate');
  if (hasDateEdit && patch.confirmEventDate !== true) throw new TypeError('確認活動日期前，請先明確勾選確認選項');
  const confirmedDate = hasDateEdit ? dateText(patch.eventDate) : '';
  if (hasDateEdit && !confirmedDate) throw new TypeError('活動日期必須是有效日期');

  const snapshot = await readTicketSnapshot(db);
  const current = requireTicket(snapshot, id);
  if (current.deletedAt) throw ticketError('回收桶中的券不可編輯，請先復原', 'TICKET_DELETED');
  // Confirming an event date updates EVERY lot with this eventId below, not just the clicked lot.
  // Even editing an untransferred sibling must not detach another lot's active transfers.
  const activeTransfers = (snapshot.transfers || []).filter(entry => !entry.reversedAt);
  const eventHasTransfers = hasDateEdit && activeTransfers.length > 0 && (
    activeTransfers.some(entry => String(entry.eventId || '') === String(current.eventId))
    // Older imported transfers may lack eventId: check the projected source-lot membership as well.
    || (() => {
      const affectedIds = new Set(snapshot.ticketLots.filter(row =>
        row.eventId === current.eventId && !row.deletedAt).map(row => String(row.id)));
      return calculateStatistics(snapshot).rows.some(row => row.hasActiveTransfers
        && (row.sourceLotIds || []).some(sourceId => affectedIds.has(String(sourceId))));
    })()
  );
  const changesQuantities = ['ownedQuantity', 'attendedQuantity', 'participationStatus'].some(field => Object.hasOwn(patch, field));
  if (eventHasTransfers || (changesQuantities && hasLinkedActiveTransfers(snapshot, id))) {
    throw ticketError('這筆券或同活動其他券已有轉券紀錄，請先撤銷轉券再修改原始券數或活動日期', 'TRANSFER_ACTIVE');
  }
  const ticketPatch = { ...patch };
  delete ticketPatch.confirmEventDate;
  delete ticketPatch.eventDate;
  const editedAt = new Date().toISOString();
  const updated = applyTicketPatch(effectiveTicketLot(current), ticketPatch, editedAt);

  if (hasDateEdit) {
    const event = snapshot.events.find(row => row.id === current.eventId);
    if (!event) throw ticketError('找不到這筆券所屬的活動', 'EVENT_NOT_FOUND');
    const dateChanged = event.date !== confirmedDate;
    const dateConfidenceChanged = event.dateConfidence !== 'confirmed';
    const dateTextChanged = event.dateText !== confirmedDate;
    const eventNeedsUpdate = dateChanged || dateConfidenceChanged || dateTextChanged;
    const eventEdits = { ...(event.userEdits || {}) };
    if (dateChanged) eventEdits.date = { previous: event.date ?? null, value: confirmedDate, editedAt };
    if (dateConfidenceChanged) {
      eventEdits.dateConfidence = { previous: event.dateConfidence || 'unknown', value: 'confirmed', editedAt };
    }
    const updatedEvent = eventNeedsUpdate ? {
      ...event,
      date: confirmedDate,
      dateText: confirmedDate,
      dateConfidence: 'confirmed',
      modifiedAt: editedAt,
      userEdits: eventEdits,
    } : event;
    const ticketRows = [];
    for (const row of snapshot.ticketLots.filter(ticket => ticket.eventId === current.eventId && !ticket.deletedAt)) {
      const base = row.id === current.id ? updated : row;
      const eventDateChanged = base.eventDate !== confirmedDate;
      const eventDateTextChanged = base.eventDateText !== confirmedDate;
      const confidenceChanged = base.dateConfidence !== 'confirmed';
      if (base === row && !eventDateChanged && !eventDateTextChanged && !confidenceChanged) continue;
      const userEdits = { ...(base.userEdits || {}) };
      if (eventDateChanged) {
        userEdits.eventDate = { previous: base.eventDate ?? null, value: confirmedDate, editedAt };
      }
      if (confidenceChanged) {
        userEdits.dateConfidence = { previous: base.dateConfidence || 'unknown', value: 'confirmed', editedAt };
      }
      ticketRows.push({
        ...base,
        eventDate: confirmedDate,
        eventDateText: confirmedDate,
        dateConfidence: 'confirmed',
        ...(eventDateChanged || eventDateTextChanged || confidenceChanged ? { modifiedAt: editedAt } : {}),
        userEdits,
      });
    }
    const result = await transact(db, ['events', 'ticketLots'], expectedRevision ?? snapshot.revision, transaction => {
      transaction.objectStore('events').put(updatedEvent);
      for (const row of ticketRows) transaction.objectStore('ticketLots').put(row);
    });
    return result.revision;
  }

  const result = await transact(db, ['ticketLots'], expectedRevision ?? snapshot.revision,
    transaction => transaction.objectStore('ticketLots').put(updated));
  return result.revision;
}

/** Soft-delete a ticket and retain a tombstone so repeated imports cannot revive it. */
export async function softDeleteTicket(db, id, expectedRevision) {
  const snapshot = await readTicketSnapshot(db);
  const current = requireTicket(snapshot, id);
  if (current.deletedAt) throw ticketError('這筆券已在回收桶中', 'TICKET_ALREADY_DELETED');
  if (hasLinkedActiveTransfers(snapshot, id)) {
    throw ticketError('這筆券已有轉券紀錄，請先撤銷轉券再刪除', 'TRANSFER_ACTIVE');
  }
  const editedAt = new Date().toISOString();
  const previousDeletion = snapshot.deletedRecords.find(row => row.originalId === id);
  const deletionId = previousDeletion?.id || await deletionIdFor(id);
  const clashing = snapshot.deletedRecords.find(row => row.id === deletionId && row.originalId !== id);
  if (clashing) throw ticketError('回收桶識別碼衝突，已停止刪除以保護既有回收桶紀錄', 'TOMBSTONE_ID_CONFLICT');
  const history = Array.isArray(previousDeletion?.history) ? previousDeletion.history : [];
  const deletedTicket = auditedSystemEdit(current, 'deletedAt', editedAt, editedAt);
  const tombstone = {
    id: deletionId,
    originalId: id,
    deletedAt: editedAt,
    restoredAt: null,
    status: 'active',
    history: [...history, { deletedAt: editedAt }],
  };
  const result = await transact(db, ['deletedRecords', 'ticketLots'], expectedRevision ?? snapshot.revision,
    transaction => {
      transaction.objectStore('ticketLots').put(deletedTicket);
      transaction.objectStore('deletedRecords').put(tombstone);
    });
  return result.revision;
}

/** Move an entire projected holding pool to the recycle bin in ONE revision.
 * Original Shop/WithLIVE records remain individually restorable and auditable.
 * Validate every lot before writing so a partial deletion cannot happen. */
export async function softDeleteTickets(db, ids, expectedRevision) {
  const uniqueIds = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String))];
  if (uniqueIds.length === 1) return softDeleteTicket(db, uniqueIds[0], expectedRevision);
  if (!uniqueIds.length) throw ticketError('找不到可刪除的券紀錄', 'TICKET_NOT_FOUND');
  const snapshot = await readTicketSnapshot(db);
  const editedAt = new Date().toISOString();
  const prepared = await Promise.all(uniqueIds.map(async id => {
    const current = requireTicket(snapshot, id);
    if (current.deletedAt) throw ticketError('這筆券已在回收桶中', 'TICKET_ALREADY_DELETED');
    if (hasLinkedActiveTransfers(snapshot, id)) {
      throw ticketError('這批券已有轉券紀錄，請先撤銷轉券再刪除', 'TRANSFER_ACTIVE');
    }
    const previousDeletion = snapshot.deletedRecords.find(row => row.originalId === id);
    const deletionId = previousDeletion?.id || await deletionIdFor(id);
    const clashing = snapshot.deletedRecords.find(row => row.id === deletionId && row.originalId !== id);
    if (clashing) throw ticketError('回收桶識別碼衝突，已停止刪除以保護既有回收桶紀錄', 'TOMBSTONE_ID_CONFLICT');
    const history = Array.isArray(previousDeletion?.history) ? previousDeletion.history : [];
    return {
      ticket: auditedSystemEdit(current, 'deletedAt', editedAt, editedAt),
      tombstone: {
        id: deletionId, originalId: id, deletedAt: editedAt,
        restoredAt: null, status: 'active',
        history: [...history, { deletedAt: editedAt }],
      },
    };
  }));
  if (new Set(prepared.map(entry => entry.tombstone.id)).size !== prepared.length) {
    throw ticketError('回收桶識別碼衝突，已停止刪除以保護既有回收桶紀錄', 'TOMBSTONE_ID_CONFLICT');
  }
  const result = await transact(db, ['deletedRecords', 'ticketLots'], expectedRevision ?? snapshot.revision, transaction => {
    for (const entry of prepared) {
      transaction.objectStore('ticketLots').put(entry.ticket);
      transaction.objectStore('deletedRecords').put(entry.tombstone);
    }
  });
  return result.revision;
}

/**
 * Collision-free tombstone key. The `v2:` prefix can never appear in a legacy
 * key (legacy keys replaced every ':' with '_3A'), and encodeURIComponent is
 * injective, so two different ticket IDs can never share a tombstone ID.
 * Very long IDs would exceed the backup key limit, so they use a SHA-256 key.
 */
const DELETION_KEY_MAX_ENCODED = 800;

export async function deletionIdFor(value) {
  const text = String(value);
  const encoded = encodeURIComponent(text);
  if (encoded.length <= DELETION_KEY_MAX_ENCODED) return `deletion:v2:${encoded}`;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return `deletion:v2:sha256:${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Restore a soft-deleted ticket and keep its completed deletion entry as audit history. */
export async function restoreTicket(db, deletedId, expectedRevision) {
  const snapshot = await readTicketSnapshot(db);
  const deletion = snapshot.deletedRecords.find(row => row.id === deletedId);
  if (!deletion || deletion.status === 'restored') throw ticketError('找不到待復原的券紀錄', 'DELETION_NOT_FOUND');
  const current = requireTicket(snapshot, deletion.originalId);
  if (!current.deletedAt) throw ticketError('券紀錄已經復原', 'TICKET_NOT_DELETED');
  const restoredAt = new Date().toISOString();
  let restoredTicket = auditedSystemEdit(current, 'deletedAt', null, restoredAt);
  const event = snapshot.events.find(row => row.id === current.eventId);
  if (event?.dateConfidence === 'confirmed' && dateText(event.date)) {
    for (const [field, value] of [
      ['eventDate', event.date],
      ['eventDateText', event.dateText || event.date],
      ['dateConfidence', 'confirmed'],
    ]) {
      if (restoredTicket[field] !== value) restoredTicket = auditedSystemEdit(restoredTicket, field, value, restoredAt);
    }
  }
  const history = Array.isArray(deletion.history) ? deletion.history : [];
  const restoredDeletion = {
    ...deletion,
    status: 'restored',
    restoredAt,
    history: [...history, { restoredAt }],
  };
  const result = await transact(db, ['deletedRecords', 'ticketLots'], expectedRevision ?? snapshot.revision,
    transaction => {
      transaction.objectStore('ticketLots').put(restoredTicket);
      transaction.objectStore('deletedRecords').put(restoredDeletion);
    });
  return result.revision;
}


const compactMemberName = value => String(value ?? '').normalize('NFKC').replace(/[\s\u3000]+/g, '');

/**
 * Validate one transfer against the CURRENT projected holdings and build its ledger entry.
 * Pure, so the WithLIVE reconcile can compose several transfers into one transaction.
 * The source row is the pooled holding row; the destination is always the same event (it is copied from
 * the source), and a destination member is matched by identity, never by a loose name guess.
 */
/** Identity of the ledger source a transfer spends from (an original lot, a derived transfer row or a WithLIVE adjustment). */
export function transferSourceLotId(snapshot, row) {
  return row.transferId ? `transfer:${row.transferId}`
    : (row.sourceLotIds || [row.id]).find(id => String(id).startsWith('adjust:')
      || snapshot.ticketLots.some(lot => String(lot.id) === String(id)));
}

export function buildTransferEntry(snapshot, { sourceId, destinationMemberId, destinationPart, quantity: transferQuantity, destinationMemberName = '', origin = 'starwish', snapshotId = null }) {
  const row = calculateStatistics(snapshot).rows.find(record => String(record.id) === String(sourceId));
  if (!row || row.deletedAt || row.paymentStatus === 'cancelled') {
    throw ticketError('找不到可轉換的原始持券紀錄', 'TRANSFER_SOURCE');
  }
  const eventDate = dateText(row.eventDate || row.event?.date);
  const part = Number(destinationPart);
  const count = Number(transferQuantity);
  let member = snapshot.members.find(item => String(item.id) === String(destinationMemberId));
  let createdMember = null;
  if (!member && destinationMemberId === '__new__') {
    const name = String(destinationMemberName || '').replace(CONTROL_CHARS, '').trim();
    if (!name || name.length > 1500) throw new TypeError('請輸入正確的成員姓名');
    const matches = snapshot.members.filter(item => compactMemberName(item.name) === compactMemberName(name));
    if (matches.length > 1) throw new TypeError('有多位同名成員，請從清單選擇正確的成員');
    member = matches[0];
    if (!member) {
      createdMember = { id: memberIdFor(name), name, group: '', aliases: [] };
      member = createdMember;
    }
  }
  const maxAvailable = Number.isSafeInteger(row.remainingQuantity) ? row.remainingQuantity
    : Number.isSafeInteger(row.ownedQuantity) ? Math.max(0, row.ownedQuantity - (row.attendedQuantity || 0)) : 0;
  if (!eventDate || !member || !Number.isSafeInteger(part) || part < 1 || part > 999) {
    throw new TypeError('請選擇同日活動的目的成員及有效部別');
  }
  if (String(row.memberId) === String(member.id) && Number(row.part) === part) throw new TypeError('請選擇不同的成員或部別');
  if (!Number.isSafeInteger(count) || count <= 0 || count > maxAvailable) {
    throw new RangeError(`最多只能轉出 ${maxAvailable} 張尚未使用的券`);
  }
  // Derived transfer rows have no original source lots. Reference their projected
  // ledger identity so A→B→C spends B's available balance, never A's original lot.
  const sourceLotId = transferSourceLotId(snapshot, row);
  if (!sourceLotId) throw ticketError('這筆紀錄無法安全轉券', 'TRANSFER_SOURCE');
  const now = new Date().toISOString();
  const entry = {
    id: globalThis.crypto?.randomUUID?.() || `${now}:${Math.random().toString(36).slice(2)}`,
    sourceLotId, eventId: row.eventId, eventDate, fromMemberId: row.memberId,
    fromPart: row.part, toMemberId: String(member.id), toPart: part,
    benefit: row.benefit || '', quantity: count, createdAt: now, reversedAt: null,
  };
  if (origin !== 'starwish') { entry.origin = origin; entry.snapshotId = snapshotId; }
  return { entry, createdMember, row };
}

/** Atomic transfer ledger: never alter imported Shop/WithLIVE records. */
export async function transferTicket(db, sourceId, destinationMemberId, destinationPart, transferQuantity, expectedRevision, destinationMemberName = '') {
  const snapshot = await readTicketSnapshot(db);
  const { entry, createdMember } = buildTransferEntry(snapshot, {
    sourceId, destinationMemberId, destinationPart, quantity: transferQuantity, destinationMemberName,
  });
  const next = [...snapshot.transfers, entry];
  const result = await transact(db, createdMember ? ['settings', 'members'] : ['settings'], expectedRevision ?? snapshot.revision, tx => {
    if (createdMember) tx.objectStore('members').put(createdMember);
    tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: next });
  });
  return { revision: result.revision, transferId: entry.id };
}

/** Reversal is logged, never deleted. Totals return to their pre-transfer values. */
export async function reverseTransfer(db, transferId, expectedRevision) {
  const snapshot = await readTicketSnapshot(db);
  const entry = snapshot.transfers.find(row => String(row.id) === String(transferId) && !row.reversedAt);
  if (!entry) throw ticketError('找不到可復原的轉券紀錄', 'TRANSFER_NOT_FOUND');
  // A→B then B→C: reversing A→B would remove the tickets B already passed on, making C's tickets vanish.
  const forwarded = snapshot.transfers.some(row => !row.reversedAt && row.id !== entry.id && String(row.sourceLotId) === `transfer:${entry.id}`);
  if (forwarded) throw ticketError('這筆轉來的券已被再次轉出，請先撤銷後面的轉券', 'TRANSFER_CHAINED');
  const reversedAt = new Date().toISOString();
  const next = snapshot.transfers.map(row => row.id === entry.id ? { ...row, reversedAt } : row);
  const result = await transact(db, ['settings'], expectedRevision ?? snapshot.revision, tx => {
    tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: next });
  });
  return result.revision;
}
