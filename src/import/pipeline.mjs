import { normalizeImportedRecord } from '../domain/model.mjs';
import { transact } from '../storage/indexeddb.mjs';
import { hashText } from '../utils/fingerprint.mjs';
import { parseOfficialDetails } from './official-details.mjs';
import { isOrderCompleteMail, parseOfficialMail } from './official-mail.mjs';
import { hasSignLabelLine, hasSubjectBlock, normalizeHalfwidthKana, parseWithLive } from './withlive.mjs';

const MAX_INPUT_LENGTH = 1_000_000;

function asText(value) {
  if (typeof value !== 'string') return '';
  return value;
}

export function detectImportSource(value) {
  const text = normalizeHalfwidthKana(asText(value).slice(0, MAX_INPUT_LENGTH));
  if (/商品名\s*[:：]/.test(text) && /申込番号\s*[:：]/.test(text)) {
    return { source: 'official_shop_mail', confidence: 'high' };
  }
  // 「ご注文完了のご案内」 (order confirmation: ご注文番号, no 申込番号). Before the WithLIVE keywords: its product names say オンラインお話し会.
  if (isOrderCompleteMail(text)) return { source: 'official_shop_mail', confidence: 'high' };
  if (/応募詳細/.test(text) && /申込数\s*[:：]/.test(text) && /当選数\s*[:：]/.test(text)) {
    return { source: 'official_shop_details', confidence: 'high' };
  }
  if (/予約済みイベント一覧|お話し会|お話し|talk\s*(?:event|session)?|Reserved events/i.test(text)) {
    return { source: 'withlive_online', confidence: 'high' };
  }
  if (/電子チケット一覧|Electronic ticket|2ショット写真会|個別握手会|握手会|handshake/i.test(text)) {
    return { source: 'withlive_physical', confidence: 'high' };
  }
  // Older WithLIVE online cards are pasted without their list heading: an unnumbered 振替部 line or a
  // nickname field marks them. Physical (電子チケット／握手会／2ショット) cards were matched above and stay physical.
  if ((/(?:^|\n)[^\S\n]*振替[^\S\n]*部[^\S\n]*(?:\n|$)/u.test(text)
        || /(?:^|\n)[^\S\n]*ニックネーム[^\S\n]*[:：]/u.test(text))
      && /\d{4}-\d{2}-\d{2}/.test(text)
      && /\d+[^\S\n]*枚/.test(text)
      && (/サイン会|お話し会|写真会/.test(text) || hasSignLabelLine(text))) {
    return { source: 'withlive_online', confidence: 'high' };
  }
  // A sign-event card is recognised by its body (member, サイン会, date, N部, time range, N枚), not by any header above it.
  if (hasSubjectBlock(text)) return { source: 'withlive_online', confidence: 'high' };
  return { source: null, confidence: 'none' };
}

/** Detect and parse one supported source. Serial values and nickname text are discarded by parsers. */
export function parseSource(text, source, options = {}) {
  if (typeof text !== 'string') return { source: null, records: [], summary: null, warnings: ['請貼上文字資料'] };
  if (text.length > MAX_INPUT_LENGTH) {
    return { source: source || null, records: [], summary: null, warnings: ['貼上的內容超過安全上限，請分段匯入'] };
  }
  const detected = detectImportSource(text);
  const kind = typeof source === 'string' ? source : detected.source;
  if (kind === 'withlive_physical' || kind === 'withlive_online') {
    return { source: kind, summary: null, ...parseWithLive(text, kind) };
  }
  if (kind === 'official_shop_details') {
    return { source: kind, ...parseOfficialDetails(text) };
  }
  if (kind === 'official_shop_mail') {
    const legacyParser = options.legacyParser || globalThis.TicketlyTools?.parseOfficialMail;
    return { source: kind, ...parseOfficialMail(text, legacyParser, { today: options.today }) };
  }
  return { source: null, records: [], summary: null, warnings: ['無法辨識資料來源，請貼上完整的 WithLIVE 或 Official Shop 內容'] };
}

function stableRowKey(source, row) {
  const safeFields = {
    eventName: row.eventName || '',
    eventDate: row.eventDate || '',
    eventDateText: row.eventDateText || '',
    venue: row.venue || '',
    memberName: row.memberName || '',
    part: row.part ?? null,
    ...(row.partLabel ? { partLabel: row.partLabel, sessionTime: row.sessionTime || '' } : {}),
    format: row.format || 'unknown',
    activityType: row.activityType || 'unknown',
    totalQuantity: row.totalQuantity ?? null,
    appliedQuantity: row.appliedQuantity ?? null,
    wonQuantity: row.wonQuantity ?? null,
    lostQuantity: row.lostQuantity ?? null,
    unitPrice: row.unitPrice ?? null,
    amount: row.amount ?? null,
    benefit: row.benefit || '',
    ticketComposition: row.ticketComposition || [],
  };
  return `${source}|${JSON.stringify(safeFields)}`;
}

function existingSourceId(record) {
  return record?.sourceRecordId
    || record?.ticketLot?.source?.sourceRecordId
    || record?.application?.source?.sourceRecordId
    || record?.source?.sourceRecordId
    || '';
}

/** Parse, normalize and validate. `duplicates` lists records already stored; they are refreshed, never skipped. */
export async function prepareImport(text, options = {}) {
  const detected = detectImportSource(text);
  const source = options.source || detected.source;
  const parsed = parseSource(text, source, options);
  const occurrence = new Map();
  const signatures = [];
  const records = parsed.records.map(row => {
    const key = stableRowKey(source || 'unknown', row);
    const ordinal = occurrence.get(key) || 0;
    occurrence.set(key, ordinal + 1);
    const sourceRecordId = row.sourceRecordId || `src-${hashText(`${key}|${ordinal}`)}`;
    signatures.push(sourceRecordId);
    const validationErrors = [...(row.validationErrors || [])];
    let normalized = null;
    if (row.memberName && !validationErrors.length) {
      try {
        normalized = normalizeImportedRecord(row, {
          kind: source || 'unknown',
          sourceRecordId,
        });
      } catch (error) {
        validationErrors.push(error instanceof Error ? error.message : '資料格式無效');
      }
    } else if (!row.memberName) {
      validationErrors.push('無法辨識成員姓名');
    }
    return {
      id: sourceRecordId,
      sourceRecordId,
      valid: Boolean(normalized) && validationErrors.length === 0,
      validationErrors,
      ...row,
      ...(normalized || {}),
    };
  });

  const priorRows = Array.isArray(options.existingRecords) ? options.existingRecords : [];
  const priorIds = new Set(priorRows.map(existingSourceId).filter(Boolean));
  const duplicates = records.filter(record => priorIds.has(record.sourceRecordId));
  const recordIds = records.map(record => record.sourceRecordId);
  const batch = {
    id: `batch-${hashText(`${source || 'unknown'}|${recordIds.join('|')}`)}`,
    source: source || 'unknown',
    createdAt: new Date().toISOString(),
    recordCount: records.length,
    warningCount: parsed.warnings.length + records.reduce((sum, record) => sum + record.validationErrors.length, 0),
  };
  return {
    batch,
    source: batch.source,
    summary: parsed.summary,
    records,
    warnings: [...parsed.warnings],
    duplicates,
  };
}

function selectedIds(selection, records) {
  if (Array.isArray(selection)) return new Set(selection);
  if (Array.isArray(selection?.recordIds)) return new Set(selection.recordIds);
  return new Set(records.filter(record => record.valid).map(record => record.sourceRecordId));
}

const known = value => value !== null && value !== undefined;
const USER_OWNED_FIELDS = new Set(['id', 'createdAt', 'notes', 'userEdits']);
const CONFIRMED_DATE_FIELDS = ['eventDate', 'eventDateText', 'dateConfidence'];

/**
 * The pasted text is always the latest word. A stored lot with the same identity takes every value the paste
 * actually states. Only what a paste cannot say survives: the user's notes, a date the user confirmed, and an
 * attendance or quantity the paste leaves blank (blank means "not stated", not "zero").
 */
export function refreshStoredLot(existing, incoming) {
  const userEdits = { ...(existing.userEdits || {}) };
  const merged = { ...existing };
  for (const [field, value] of Object.entries(incoming)) {
    if (USER_OWNED_FIELDS.has(field) || !known(value)) continue;
    if (CONFIRMED_DATE_FIELDS.includes(field) && userEdits[field]) continue;
    if (field === 'participationStatus' && value === 'unknown') continue;
    merged[field] = value;
    delete userEdits[field];
  }
  if (known(merged.ownedQuantity) && known(merged.attendedQuantity)) {
    merged.attendedQuantity = Math.min(merged.attendedQuantity, merged.ownedQuantity);
    merged.remainingQuantity = Math.max(0, merged.ownedQuantity - merged.attendedQuantity);
  }
  if (incoming.notes && !merged.notes) merged.notes = incoming.notes;
  return { ...merged, userEdits };
}

/** Save the selected valid records. A record that is already stored is refreshed from the paste; deleted records stay deleted. */
export async function confirmImport(db, prepared, selection, expectedRevision) {
  if (!prepared || !Array.isArray(prepared.records) || !prepared.batch) {
    throw new TypeError('匯入預覽資料無效');
  }
  const wanted = selectedIds(selection, prepared.records);
  const chosen = prepared.records.filter(record => wanted.has(record.sourceRecordId));
  const valid = chosen.filter(record => record.valid && record.event && record.member);
  const rejected = chosen.length - valid.length;
  if (valid.length === 0) {
    return {
      saved: 0, savedLots: 0, updatedLots: 0, savedApplications: 0, updatedApplications: 0, savedTicketQuantity: 0,
      skippedDeleted: 0, rejected, cancelled: true, revision: expectedRevision,
    };
  }

  const counts = {
    saved: 0, savedLots: 0, updatedLots: 0, savedApplications: 0, updatedApplications: 0,
    savedTicketQuantity: 0, skippedDeleted: 0, rejected, cancelled: false,
  };
  const transactionResult = await transact(db,
    ['applications', 'deletedRecords', 'events', 'importBatches', 'members', 'sourceLinks', 'ticketLots'],
    expectedRevision,
    tx => {
      const events = tx.objectStore('events');
      const members = tx.objectStore('members');
      const lots = tx.objectStore('ticketLots');
      const applications = tx.objectStore('applications');
      const links = tx.objectStore('sourceLinks');
      const deleted = tx.objectStore('deletedRecords');
      const batches = tx.objectStore('importBatches');
      // Two pasted rows can share an identity (e.g. official-mail rows without an item id). The later row is
      // written last and wins; these sets only keep the saved/updated counts from counting one identity twice.
      const seenLotIds = new Set();
      const seenApplicationIds = new Set();
      const seenLinkIds = new Set();

      for (const record of valid) {
        // Never overwrite a stored member (aliases, group or name the user maintains) with the bare parsed row.
        const memberRequest = members.get(record.member.id);
        memberRequest.onsuccess = () => { if (!memberRequest.result) members.put(record.member); };
        const ticketLot = record.ticketLot;
        const eventRequest = events.get(record.event.id);
        eventRequest.onsuccess = () => {
          const existingEvent = eventRequest.result;
          const confirmedDate = existingEvent?.dateConfidence === 'confirmed'
            && typeof existingEvent.date === 'string' ? existingEvent.date : null;
          const eventToSave = confirmedDate ? {
            ...record.event,
            date: confirmedDate,
            dateText: existingEvent.dateText || confirmedDate,
            dateConfidence: 'confirmed',
            modifiedAt: existingEvent.modifiedAt || record.event.modifiedAt,
            userEdits: { ...(record.event.userEdits || {}), ...(existingEvent.userEdits || {}) },
          } : record.event;
          events.put(eventToSave);

          if (!ticketLot) return;
          const lotToSave = confirmedDate ? {
            ...ticketLot,
            eventDate: confirmedDate,
            eventDateText: eventToSave.dateText || confirmedDate,
            dateConfidence: 'confirmed',
          } : ticketLot;
          const lotRequest = lots.get(lotToSave.id);
          lotRequest.onsuccess = () => {
            const stored = lotRequest.result;
            if (stored?.deletedAt) { counts.skippedDeleted += 1; return; }
            if (stored) {
              // Same paste twice, or an older paste after a newer one: the one being imported now wins.
              lots.put(refreshStoredLot(stored, lotToSave));
              if (!seenLotIds.has(lotToSave.id)) { counts.updatedLots += 1; counts.saved += 1; }
              seenLotIds.add(lotToSave.id);
              return;
            }
            const tombstoneRequest = deleted.index('originalId').get(lotToSave.id);
            tombstoneRequest.onsuccess = () => {
              if (tombstoneRequest.result) {
                counts.skippedDeleted += 1;
                return;
              }
              lots.put(lotToSave);
              if (seenLotIds.has(lotToSave.id)) return;
              seenLotIds.add(lotToSave.id);
              counts.savedLots += 1;
              counts.saved += 1;
              if (Number.isSafeInteger(lotToSave.ownedQuantity) && lotToSave.ownedQuantity >= 0) {
                counts.savedTicketQuantity += lotToSave.ownedQuantity;
              } else if (prepared.source?.startsWith('official_shop')
                  && Number.isSafeInteger(lotToSave.wonQuantity) && lotToSave.wonQuantity > 0) {
                counts.savedTicketQuantity += lotToSave.wonQuantity;
              }
            };
          };
        };

        if (record.application) {
          const applicationRequest = applications.get(record.application.id);
          applicationRequest.onsuccess = () => {
            const stored = applicationRequest.result;
            applications.put(stored ? { ...stored, ...record.application } : record.application);
            if (seenApplicationIds.has(record.application.id)) return;
            seenApplicationIds.add(record.application.id);
            if (stored) { counts.updatedApplications += 1; return; }
            counts.savedApplications += 1;
            if (!ticketLot) counts.saved += 1;
          };
        }

        const linkId = `source-${hashText(record.sourceRecordId)}`;
        if (seenLinkIds.has(linkId)) continue;
        seenLinkIds.add(linkId);
        const linkRequest = links.get(linkId);
        linkRequest.onsuccess = () => {
          if (!linkRequest.result) {
            links.add({
              id: linkId,
              sourceRecordId: record.sourceRecordId,
              source: prepared.source,
              ticketLotId: ticketLot?.id || null,
              applicationId: record.application?.id || null,
              batchId: prepared.batch.id,
              status: 'confirmed',
            });
          }
        };

      }

      const batchRequest = batches.get(prepared.batch.id);
      batchRequest.onsuccess = () => {
        if (!batchRequest.result) batches.add({ ...prepared.batch, importedCount: valid.length });
      };
      return counts;
    });
  return { ...transactionResult.result, revision: transactionResult.revision };
}

export const IMPORT_MAX_INPUT_LENGTH = MAX_INPUT_LENGTH;
