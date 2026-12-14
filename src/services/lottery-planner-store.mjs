import { transact } from '../storage/indexeddb.mjs';
import { hashText } from '../utils/fingerprint.mjs';
import { normalizeMemberName, lotterySlotKey } from './lottery-planner.mjs';

const KEY = 'ticketly:lottery-planner:drafts:v1';
const MAX_DRAFTS = 3_000;

function safeDraft(row) {
  if (!row || typeof row !== 'object') throw new TypeError('抽選草稿格式無效');
  const date = String(row.date || '');
  const memberName = String(row.memberName || '').trim().slice(0, 160);
  const part = Number(row.sectionNumber);
  const quantity = Number(row.quantity);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !memberName
      || !Number.isSafeInteger(part) || part < 1 || part > 100
      || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000) {
    throw new TypeError('抽選草稿的日期、成員、部別或張數無效');
  }
  return {
    id: String(row.id || '').slice(0, 500),
    eventSlug: String(row.eventSlug || '').slice(0, 100),
    date, venue: String(row.venue || '').slice(0, 160),
    placeId: String(row.placeId || '').slice(0, 100),
    memberId: String(row.memberId || '').slice(0, 100),
    memberName, sectionNumber: part,
    privilege: String(row.privilege || '').slice(0, 120),
    quantity,
  };
}

export async function loadLotteryDrafts(db) {
  if (!db) return [];
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings'], 'readonly');
    const request = tx.objectStore('settings').get(KEY);
    request.onsuccess = () => {
      const rows = request.result?.value;
      resolve(Array.isArray(rows) ? rows.slice(0, MAX_DRAFTS) : []);
    };
    request.onerror = () => reject(request.error || new Error('抽選草稿讀取失敗'));
    tx.onerror = () => reject(tx.error || new Error('抽選草稿讀取失敗'));
  });
}

export async function saveLotteryDrafts(db, rows, revision) {
  if (!Array.isArray(rows) || rows.length > MAX_DRAFTS) throw new RangeError('抽選草稿超過安全上限');
  const drafts = rows.map(safeDraft);
  const unique = new Set(drafts.map(row => row.id));
  if (unique.size !== drafts.length || unique.has('')) throw new TypeError('抽選草稿含有重複或空白識別碼');
  return transact(db, ['settings'], revision, tx => {
    tx.objectStore('settings').put({ key: KEY, value: drafts });
  });
}

function eventId(row) {
  return 'lottery-event:' + hashText(JSON.stringify([row.eventSlug, row.date, row.venue]));
}
function memberId(row) {
  return 'lottery-member:' + hashText(normalizeMemberName(row.memberName));
}

/** An application has NO ticket lot and no win/ownership count until results are imported. */
export async function saveOfficialApplications(db, parsedRows, revision) {
  if (!Array.isArray(parsedRows) || !parsedRows.length || parsedRows.length > 2_000) {
    throw new TypeError('沒有有效的官店申請明細');
  }
  const rows = parsedRows.map(row => {
    if (!/^lottery-[a-f0-9]{16}$/.test(row.sourceRecordId)
      || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
      || !normalizeMemberName(row.memberName)
      || !Number.isSafeInteger(row.part) || row.part < 1 || row.part > 100
      || !Number.isSafeInteger(row.appliedQuantity) || row.appliedQuantity < 1 || row.appliedQuantity > 100_000) {
      throw new TypeError('官店申請明細格式無效');
    }
    return {
      event: {
        id: eventId(row), name: row.eventSlug === 'akb48-69th' ? 'AKB48 69th Single' : String(row.eventSlug),
        date: row.date, dateText: row.date, dateConfidence: 'confirmed',
        venue: String(row.venue || ''), format: 'unknown', activityType: 'unknown',
      },
      member: { id: memberId(row), name: String(row.memberName), group: '', aliases: [] },
      application: {
        id: 'lottery-application:' + row.sourceRecordId,
        eventId: eventId(row), memberId: memberId(row),
        part: row.part, benefit: String(row.privilege || ''),
        appliedQuantity: row.appliedQuantity,
        wonQuantity: null, lostQuantity: null, unitPrice: null, amount: null,
        paymentStatus: 'unknown', applicationStatus: 'pending',
        source: { kind: 'official_shop_application', sourceRecordId: row.sourceRecordId },
      },
    };
  });
  let saved = 0;
  let duplicates = 0;
  const result = await transact(db, ['applications', 'events', 'members', 'ticketLots'], revision, tx => {
    const store = tx.objectStore('applications');
    const events = tx.objectStore('events');
    const members = tx.objectStore('members');
    const tickets = tx.objectStore('ticketLots');
    for (const row of rows) {
      const request = store.get(row.application.id);
      request.onsuccess = () => {
        if (request.result) { duplicates += 1; return; }
        // A preexisting winning result from another importer can exist. Pending
        // records have their own identity and never claim to be held tickets.
        events.put(row.event);
        members.put(row.member);
        store.put(row.application);
        saved += 1;
      };
      request.onerror = () => { try { tx.abort(); } catch {} };
    }
    // Ensure ticket store is part of the transaction for cross-store revision ordering.
    void tickets;
  });
  return { saved, duplicates, revision: result.revision };
}


const RECEIPT_KEY = 'ticketly:lottery-planner:receipt-checks:v1:';
const MAX_RECEIPTS = 1_000;

/** Compare-only evidence. Does not create applications, wins, ticketLots or statistics. */
function safeReceipt(receipt, slug) {
  if (!receipt || typeof receipt !== 'object'
    || !/^lottery-receipt-[a-f0-9]{16}$/.test(receipt.id)
    || receipt.eventSlug !== slug
    || !/^第\d{1,3}販売 第\d{1,3}次$/.test(receipt.round)
    || !Array.isArray(receipt.rows) || !receipt.rows.length || receipt.rows.length > 2_000) {
    throw new TypeError('申込核對資料格式不正確');
  }
  const rows = receipt.rows.map(row => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)
      || typeof row.venue !== 'string' || !row.venue.trim() || row.venue.length > 160
      || typeof row.memberName !== 'string' || !normalizeMemberName(row.memberName) || row.memberName.length > 160
      || !Number.isSafeInteger(row.part) || row.part < 1 || row.part > 100
      || typeof row.privilege !== 'string' || row.privilege.length > 120
      || !Number.isSafeInteger(row.quantity) || row.quantity < 1 || row.quantity > 100_000) {
      throw new TypeError('申込核對商品資料格式不正確');
    }
    return { date: row.date, venue: row.venue, memberName: row.memberName,
      part: row.part, privilege: row.privilege, quantity: row.quantity };
  });
  const total = rows.reduce((sum, row) => sum + row.quantity, 0);
  if (receipt.total !== total || !Number.isSafeInteger(total)) throw new TypeError('申込核對張數不一致');
  return { id: receipt.id, eventSlug: slug, round: receipt.round, total, rows };
}

/** A cloud union can legitimately contain confirmations from more than one selling round.
 * Keep every order, present only one round at a time, and never destroy the others. */
export function parseLotteryReceiptRounds(saved, slug) {
  if (!Array.isArray(saved) || saved.length > MAX_RECEIPTS) throw new TypeError('申込核對資料格式不正確');
  const allReceipts = saved.map(row => safeReceipt(row, slug));
  if (new Set(allReceipts.map(row => row.id)).size !== allReceipts.length) {
    throw new TypeError('申込核對資料包含重複申込');
  }
  const rounds = [...new Set(allReceipts.map(row => row.round))].sort((a, b) => {
    const aa = [...a.matchAll(/\d+/g)].map(x => Number(x[0]));
    const bb = [...b.matchAll(/\d+/g)].map(x => Number(x[0]));
    return aa[0] - bb[0] || aa[1] - bb[1] || a.localeCompare(b);
  });
  return { allReceipts, rounds, activeRound: rounds.at(-1) || null };
}

/** Read revision + BOTH settings blobs atomically. Independent reads can straddle a backup restore. */
export function loadLotteryPlannerState(db, slug) {
  if (!db) return Promise.reject(new Error('本機資料庫尚未就緒'));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings'], 'readonly');
    const settings = tx.objectStore('settings');
    const a = settings.get(KEY);
    const b = settings.get(RECEIPT_KEY + slug);
    const r = settings.get('databaseRevision');
    tx.oncomplete = () => {
      try {
        const drafts = a.result?.value ?? [];
        const saved = b.result?.value ?? [];
        const revision = r.result?.value ?? 0;
        if (!Array.isArray(drafts) || drafts.length > MAX_DRAFTS ||
          !Number.isSafeInteger(revision) || revision < 0) throw new TypeError('抽選草稿或資料版本格式不正確');
        // Receipt damage never hides valid drafts. The caller can offer an explicit receipt-only reset.
        let receiptError = null;
        let parsed = { allReceipts: [], rounds: [], activeRound: null };
        try { parsed = parseLotteryReceiptRounds(saved, slug); }
        catch (error) { receiptError = error.message || '無法讀取核對紀錄'; }
        const receipts = parsed.allReceipts.filter(row => row.round === parsed.activeRound);
        resolve({ drafts, receipts, ...parsed, receiptError, revision });
      } catch (error) { reject(error); }
    };
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('抽選資料讀取失敗'));
  });
}

export async function loadLotteryReceiptChecks(db, slug) {
  if (!db) return [];
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings'], 'readonly');
    const request = tx.objectStore('settings').get(RECEIPT_KEY + slug);
    request.onsuccess = () => {
      try {
        resolve(parseLotteryReceiptRounds(request.result?.value ?? [], slug).allReceipts);
      } catch (error) { reject(error); }
    };
    request.onerror = () => reject(request.error || new Error('申込核對資料讀取失敗'));
    tx.onerror = () => reject(tx.error || new Error('申込核對資料讀取失敗'));
  });
}

export async function saveLotteryReceiptChecks(db, slug, checks, revision, selectedRound = null) {
  if (!Array.isArray(checks) || checks.length > MAX_RECEIPTS) throw new RangeError('申込核對最多保留 1,000 筆');
  const safe = checks.map(row => safeReceipt(row, slug));
  if (new Set(safe.map(row => row.id)).size !== safe.length
    || new Set(safe.map(row => row.round)).size > 1) {
    throw new TypeError('申込核對不可包含重複申込或不同輪次');
  }
  const round = selectedRound ?? safe[0]?.round ?? null;
  if (round !== null && !/^第\d{1,3}販売 第\d{1,3}次$/.test(round)) throw new TypeError('核對輪次格式不正確');
  if (round && safe.some(item => item.round !== round)) throw new TypeError('不能覆寫其他輪次核對');
  return transact(db, ['settings'], revision, tx => {
    const settings = tx.objectStore('settings');
    if (!round) { settings.put({ key: RECEIPT_KEY + slug, value: safe }); return; }
    const request = settings.get(RECEIPT_KEY + slug);
    request.onsuccess = () => {
      try {
        const existing = parseLotteryReceiptRounds(request.result?.value ?? [], slug).allReceipts;
        const combined = [...existing.filter(row => row.round !== round), ...safe];
        if (combined.length > MAX_RECEIPTS) { tx.abort(); return; }
        settings.put({ key: RECEIPT_KEY + slug, value: combined });
      } catch { tx.abort(); }
    };
  });
}

/** Explicit user-confirmed recovery from a malformed receipt blob. Never removes drafts. */
export async function clearInvalidLotteryReceipts(db, slug, revision) {
  return transact(db, ['settings'], revision, tx => {
    const settings = tx.objectStore('settings');
    const request = settings.get(RECEIPT_KEY + slug);
    request.onsuccess = () => {
      try {
        parseLotteryReceiptRounds(request.result?.value ?? [], slug);
        tx.abort(); // No longer malformed: refuse a stale repair action.
      } catch (error) {
        // Only clear when the parser rejected it, not when our own abort failed.
        if (error?.name === 'AbortError') return;
        settings.put({ key: RECEIPT_KEY + slug, value: [] });
      }
    };
  });
}


/**
 * One-time migration: remove ONLY the exact synthetic records written by an
 * earlier Preview iteration. A changed draft, new receipt, or any other data
 * makes this a no-op. User-entered plans/receipts are never touched.
 */
export async function removeOldPreviewSample(db, slug, revision) {
  if (slug !== 'akb48-69th') return false;
  const ids = [
    ['2027-01-31', '509', '238', '【サインA】', 15],
    ['2027-01-31', '509', '247', '【サインA】', 7],
    ['2026-12-26', '502', '228', '【サインB】', 2],
    ['2026-12-26', '502', '198', '【サインB】', 4],
  ].map(([date, placeId, memberId, privilege, quantity]) => ({
    id: lotterySlotKey({date, placeId, memberId, sectionNumber: 1, privilege}, slug),
    quantity,
  }));
  const receiptIds = new Set(Array.from({length: 6}, (_, index) =>
    'lottery-receipt-' + hashText(JSON.stringify(['PREVIEW-SYNTHETIC', slug, index]))));
  const drafts = await loadLotteryDrafts(db);
  const receipts = await loadLotteryReceiptChecks(db, slug);
  if (drafts.length !== 4 || receipts.length !== 6
    || !ids.every(sample => drafts.some(d => d.id === sample.id && d.quantity === sample.quantity))
    || !receipts.every(r => receiptIds.has(r.id))) return false;
  await transact(db, ['settings'], revision, tx => {
    const settings = tx.objectStore('settings');
    const oldDrafts = settings.get(KEY);
    const oldReceipts = settings.get(RECEIPT_KEY + slug);
    oldReceipts.onsuccess = () => {
      const previousDrafts = oldDrafts.result?.value;
      const previousReceipts = oldReceipts.result?.value;
      if (!Array.isArray(previousDrafts) || !Array.isArray(previousReceipts)
        || previousDrafts.length !== 4 || previousReceipts.length !== 6
        || !ids.every(sample => previousDrafts.some(d => d.id === sample.id && d.quantity === sample.quantity))
        || !previousReceipts.every(r => receiptIds.has(r.id))) {
        tx.abort();
        return;
      }
      settings.put({key: KEY, value: []});
      settings.put({key: RECEIPT_KEY + slug, value: []});
    };
  });
  return true;
}
