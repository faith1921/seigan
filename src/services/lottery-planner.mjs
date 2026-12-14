import { hashText } from '../utils/fingerprint.mjs';

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const HEADING = /^【([^】]{1,160})】\s*(.{1,80}?)\s*第\s*(\d{1,3})\s*部\s*【([^】]{1,120})】$/;
const MAX_PASTE = 1_000_000;
const MAX_ROWS = 2_000;
const STATUSES = new Set(['available', 'remaining_few', 'sold_out', 'unknown']);

export function normalizeMemberName(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').trim();
}

export function lotterySlotKey(row, slug = '') {
  return JSON.stringify([
    slug || row.eventSlug || '',
    String(row.date || row.eventDate || ''),
    String(row.placeId || row.venue || ''),
    String(row.memberId || normalizeMemberName(row.memberName || row.member?.name)),
    Number(row.sectionNumber || row.part) || null,
    String(row.privilege || row.benefit || ''),
  ]);
}

export function isPlannable(row) {
  return row && (row.status === 'available' || row.status === 'remaining_few');
}

export function listPlanningRows(rows = [], selectedIds = [], date = '') {
  const members = new Set(selectedIds.map(String));
  if (!members.size) return [];
  return rows.filter(row => members.has(String(row.memberId)) && (!date || row.date === date))
    .slice().sort((a, b) => String(a.date).localeCompare(String(b.date))
      || (a.sectionNumber || 0) - (b.sectionNumber || 0)
      || String(a.memberName).localeCompare(String(b.memberName), 'ja')
      || String(a.privilege).localeCompare(String(b.privilege), 'ja'));
}

/** Use distinct product/benefit rows. Never invent remaining ticket quantities. */
export function summarizePlanningRows(rows = []) {
  const parts = new Set();
  let plannable = 0;
  let few = 0;
  let soldOut = 0;
  let unknown = 0;
  for (const row of rows) {
    parts.add(JSON.stringify([row.date, row.placeId || row.venue, row.memberId, row.sectionNumber]));
    if (isPlannable(row)) plannable += 1;
    if (row.status === 'remaining_few') few += 1;
    if (row.status === 'sold_out') soldOut += 1;
    if (!STATUSES.has(row.status) || row.status === 'unknown') unknown += 1;
  }
  return { parts: parts.size, products: rows.length, plannable, few, soldOut, unknown };
}

function sameEvent(row, plan) {
  const date = row.eventDate || row.event?.date || '';
  if (!date || date !== plan.date) return false;
  const part = Number(row.part);
  if (part !== Number(plan.sectionNumber)) return false;
  const rowVenue = String(row.venue || row.event?.venue || '').trim();
  if (rowVenue && plan.venue && rowVenue !== plan.venue) return false;
  return true;
}

/** Dates/slots already assigned to a different member are visible warnings, not blockers. */
export function planningConflicts(plan, ticketRows = [], applications = []) {
  let held = 0;
  let pending = 0;
  const others = new Set();
  const member = normalizeMemberName(plan.memberName);
  for (const row of ticketRows) {
    if (row.deletedAt || !sameEvent(row, plan) || row.paymentStatus === 'cancelled') continue;
    const name = normalizeMemberName(row.memberName || row.member?.name);
    const qty = Number(row.ownedQuantity);
    if (name === member && Number.isSafeInteger(qty) && qty > 0) held += qty;
    else if (name && name !== member && Number.isSafeInteger(qty) && qty > 0) others.add(name);
  }
  for (const row of applications) {
    if (!sameEvent(row, plan) || row.paymentStatus === 'cancelled' || row.wonQuantity !== null && row.wonQuantity !== undefined) continue;
    const name = normalizeMemberName(row.memberName || row.member?.name);
    const qty = Number(row.appliedQuantity);
    if (name === member && Number.isSafeInteger(qty) && qty > 0) pending += qty;
    else if (name && name !== member && Number.isSafeInteger(qty) && qty > 0) others.add(name);
  }
  return { held, pending, otherMembers: [...others].sort((a, b) => a.localeCompare(b, 'ja')) };
}

function validDate(value) {
  const match = String(value).match(/(\d{4})[年\/-](\d{1,2})[月\/-](\d{1,2})日?/);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day
    ? [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-') : null;
}

function scalar(block, name) {
  const match = block.match(new RegExp('(?:^|\\n)\\s*' + name + '\\s*[:：]\\s*([0-9,]+)\\s*(?:\\n|$)'));
  return match ? Number(match[1].replaceAll(',', '')) : null;
}

function clean(text) {
  return String(text).replace(CONTROL, '').trim();
}

/** Parse Official Shop application/応募 details BEFORE results are announced.
 * Confirmed wins must use the existing result importer, never a pending application.
 * Application numbers are hashed locally and deliberately never returned.
 */
export function parseOfficialApplication(text, eventSlug = 'akb48-69th') {
  if (typeof text !== 'string' || !text.trim()) return { rows: [], warnings: ['請貼上完整官店申込內容'] };
  if (text.length > MAX_PASTE) return { rows: [], warnings: ['貼上資料超過安全上限，請分批處理'] };
  const source = text.replace(/\r\n?/g, '\n')
    .replace(/^\s*[-*]\s+/gm, '').replace(/^\s*#{1,6}\s*/gm, '');
  if (/当選数\s*[:：]/.test(source)) {
    return { rows: [], warnings: ['這份含有當選結果，請使用「新增」分頁匯入當落資料；不能當成待開獎申請'] };
  }
  if (!/申込番号\s*[:：]/.test(source)) return { rows: [], warnings: ['找不到申込番号，請貼上完整的官店申込／応募詳細'] };
  const lines = source.split('\n').map(line => clean(line.replace(/^\*{1,2}(.+?)\*{1,2}$/, '$1')));
  let currentNumber = '';
  const numberByLine = lines.map(line => {
    const match = line.match(/申込番号\s*[:：]\s*([^\s]{1,200})/);
    if (match) currentNumber = match[1];
    return currentNumber;
  });
  const starts = [];
  for (let i = 0; i < lines.length; i++) if (HEADING.test(lines[i])) starts.push(i);
  if (starts.length > MAX_ROWS) return { rows: [], warnings: ['單次申込明細超過 2,000 筆安全限制'] };
  if (!starts.length) return { rows: [], warnings: ['找不到「【日期・場地】成員 第N部【特典】」明細'] };
  const warnings = [];
  const rows = [];
  const occurrences = new Map();
  for (let i = 0; i < starts.length; i++) {
    const match = lines[starts[i]].match(HEADING);
    const date = validDate(match[1]);
    const venue = match[1].replace(/(?:\d{4})[年\/-]\d{1,2}[月\/-]\d{1,2}日?/, '').trim();
    const memberName = match[2].trim();
    const part = Number(match[3]);
    const privilege = match[4].trim();
    const block = lines.slice(starts[i] + 1, starts[i + 1] ?? lines.length).join('\n');
    const appliedQuantity = scalar(block, '申込数');
    if (!date || !memberName || !appliedQuantity || !Number.isSafeInteger(appliedQuantity) || appliedQuantity > 100_000) {
      warnings.push('第 ' + (i + 1) + ' 筆缺少完整年份、成員或有效申込數；已略過');
      continue;
    }
    const orderNumber = numberByLine[starts[i]];
    if (!orderNumber) {
      warnings.push('第 ' + (i + 1) + ' 筆缺少所屬申込番号；已略過');
      continue;
    }
    const identity = JSON.stringify([eventSlug, orderNumber, date, venue, memberName, part, privilege, appliedQuantity]);
    const occurrence = occurrences.get(identity) || 0;
    occurrences.set(identity, occurrence + 1);
    const sourceRecordId = 'lottery-' + hashText(identity + '|' + occurrence);
    rows.push({ sourceRecordId, eventSlug, date, venue, memberName, part, privilege, appliedQuantity });
  }
  return { rows, warnings };
}

/** Check a pasted application against a local draft without changing or accepting it. */
export function reconcileApplication(rows = [], drafts = []) {
  const chosen = new Map(drafts.map(d => [JSON.stringify([d.date, normalizeMemberName(d.memberName), d.sectionNumber, String(d.privilege || '')]), d]));
  return rows.map(row => {
    const draft = chosen.get(JSON.stringify([row.date, normalizeMemberName(row.memberName), row.part, String(row.privilege || '')]));
    return {
      ...row,
      match: !draft ? 'not_planned' : draft.quantity === row.appliedQuantity ? 'match' : 'quantity_changed',
      plannedQuantity: draft?.quantity ?? null,
    };
  });
}


/**
 * Read application RECEIPTS (申込受付), never drawing results. Published
 * event dates resolve the year omitted from the Official Shop's mail.
 * Raw application numbers and mail contents are never returned or stored.
 */
export function normalizeReceiptPrivilege(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/^【\s*|\s*】$/g, '').replace(/\s+/g, '');
}

function receiptRowKey(row) {
  return JSON.stringify([
    String(row.date || ''), String(row.venue || '').normalize('NFKC').replace(/\s+/g, ''),
    normalizeMemberName(row.memberName), Number(row.sectionNumber ?? row.part),
    normalizeReceiptPrivilege(row.privilege),
  ]);
}

export function compareOfficialReceipts(drafts = [], receipts = [], eventSlug = '') {
  const actual = new Map();
  const knownOrders = new Set();
  let round = '';
  for (const receipt of receipts) {
    if (receipt.eventSlug !== eventSlug || knownOrders.has(receipt.id)) continue;
    knownOrders.add(receipt.id);
    round ||= receipt.round;
    for (const row of receipt.rows || []) {
      const key = receiptRowKey(row);
      if (!actual.has(key)) actual.set(key, { ...row, quantity: 0, orderIds: new Set() });
      const entry = actual.get(key);
      entry.quantity += row.quantity;
      entry.orderIds.add(receipt.id);
    }
  }
  const plannedKeys = new Set();
  const items = drafts.filter(d => d.eventSlug === eventSlug).map(draft => {
    const key = receiptRowKey(draft);
    plannedKeys.add(key);
    const received = actual.get(key);
    const submitted = received?.quantity || 0;
    const planned = draft.quantity;
    const missing = Math.max(0, planned - submitted);
    const extra = Math.max(0, submitted - planned);
    return {
      draftId: draft.id, planned, submitted, missing, extra,
      submittedSplits: received?.orderIds.size || 0,
      status: !knownOrders.size ? 'unchecked'
        : submitted === planned ? 'matched'
          : submitted === 0 ? 'missing'
            : submitted < planned ? 'short' : 'extra',
    };
  });
  const unexpected = [...actual].filter(([key]) => !plannedKeys.has(key))
    .map(([, { orderIds, ...row }]) => ({ ...row, submittedSplits: orderIds.size }));
  return { items, unexpected, round, orders: knownOrders.size,
    submitted: [...actual.values()].reduce((sum, row) => sum + row.quantity, 0) };
}

export function parseOfficialReceipt(text, officialRows = [], eventSlug = 'akb48-69th') {
  if (typeof text !== 'string' || !text.trim()) return { receipts: [], warnings: ['請貼上完整的申込受付確認信'] };
  if (text.length > MAX_PASTE) return { receipts: [], warnings: ['郵件超過安全上限，請分批貼上'] };
  const source = text.normalize('NFKC').replace(CONTROL, '').replace(/\r\n?/g, '\n')
    .replace(/^[ \t]*[-*][ \t]+/gm, '').replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^\*{1,2}(.+?)\*{1,2}$/gm, '$1');
  if (/当選数\s*[:：]|抽選結果のお知らせ|当落結果/.test(source)) {
    return { receipts: [], warnings: ['這是當落結果，不是申込受理確認信；此處只能核對送單'] };
  }
  const singles = [...source.matchAll(/AKB48\s*(\d{2,3})(?:th|st|nd|rd)?\s*(?:シングル|Single)/gi)];
  if (eventSlug === 'akb48-69th'
    && (!singles.length || singles.some(match => Number(match[1]) !== 69))) {
    return { receipts: [], warnings: ['郵件缺少或混入非 AKB48 69th 的單曲識別，已停止核對'] };
  }
  const roundMatches = [...source.matchAll(/第\s*(\d{1,3})\s*販売\s*第\s*(\d{1,3})\s*次/g)];
  const rounds = new Set(roundMatches.map(m => '第' + m[1] + '販売 第' + m[2] + '次'));
  if (rounds.size !== 1) return { receipts: [], warnings: ['找不到唯一的販售輪次，請確認只貼上同一輪的確認信'] };
  const round = [...rounds][0];
  const orders = [...source.matchAll(/(?:^|\n)[ \t]*申込番号\s*[:：]\s*(\S{1,120})/g)];
  if (!orders.length) return { receipts: [], warnings: ['找不到申込番号，請貼上完整的官方申込確認信'] };
  if (orders.length > 500) return { receipts: [], warnings: ['一次最多核對 500 筆申込'] };
  // Each separately pasted confirmation must carry its own single identifier.
  // A valid 69th letter must not make a subsequently pasted 68th order appear valid.
  if (eventSlug === 'akb48-69th' && orders.some((order, index) => {
    const beforeOrder = source.slice(index ? orders[index - 1].index : 0, order.index);
    return !/AKB48\s*69(?:th|st|nd|rd)?\s*(?:シングル|Single)/i.test(beforeOrder);
  })) {
    return { receipts: [], warnings: ['有申込信缺少 AKB48 69th 識別，請分封確認後再核對'] };
  }
  // The whole token must be an order number. Reading only a [0-9A-Za-z-] prefix would silently
  // truncate "900000‑111111" and "900000‑222222" to the same "900000" and merge two orders.
  const orderNumbers = orders.map(match => match[1].replace(/[\u2010-\u2015\u2212]/g, '-'));
  if (!orderNumbers.every(number => /^[0-9A-Za-z-]{3,100}$/.test(number))) {
    return { receipts: [], warnings: ['申込番号格式無法辨識，已停止核對，請確認貼上的是完整的官方確認信'] };
  }
  const publishedDates = new Set(officialRows.map(row => String(row.date || '')).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)));
  if (!publishedDates.size) return { receipts: [], warnings: ['官方活動日期尚未載入，請先重新整理販售資料'] };
  const weekdays = { 日: 0, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 };
  const receipts = [], warnings = [];
  for (let i = 0; i < orders.length; i++) {
    const block = source.slice(orders[i].index, orders[i + 1]?.index ?? source.length);
    const productLines = [...block.matchAll(/(?:^|\n)[ \t]*商品名\s*[:：]\s*([^\n]+)/g)];
    if (!productLines.length || productLines.length > MAX_ROWS) {
      warnings.push('有申込番号沒有有效商品明細，已停止核對'); break;
    }
    const receiptRows = [];
    for (let j = 0; j < productLines.length; j++) {
      const productBlock = block.slice(productLines[j].index, productLines[j + 1]?.index ?? block.length);
      const title = productLines[j][1].trim();
      const m = title.match(/^【([^】]{1,160})】\s*(?:AKB48\s*)?(.{1,100}?)\s*第\s*(\d{1,3})\s*部\s*【([^】]{1,120})】/);
      const count = productBlock.match(/(?:^|\n)[ \t]*数量\s*[:：]\s*([\d,]+)\s*枚/);
      if (!m || !count) { warnings.push('有商品名稱或数量無法解析，請確認郵件內容完整'); break; }
      const dateMatch = m[1].match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/);
      const weekdayMatch = m[1].match(/\(([日月火水木金土])\)/);
      const venue = m[1].replace(/(?:(\d{4})年)?\d{1,2}月\d{1,2}日(?:\([日月火水木金土]\))?/, '').trim();
      const memberName = m[2].trim();
      const part = Number(m[3]);
      const privilege = normalizeReceiptPrivilege(m[4]);
      const quantity = Number(count[1].replaceAll(',', ''));
      if (!dateMatch || !venue || !normalizeMemberName(memberName)
        || !Number.isSafeInteger(part) || part < 1 || part > 100
        || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000) {
        warnings.push('有商品日期、場地、部別或張數無效，已停止核對'); break;
      }
      const monthDay = '-' + dateMatch[2].padStart(2, '0') + '-' + dateMatch[3].padStart(2, '0');
      const candidates = [...publishedDates].filter(date => date.endsWith(monthDay)
        && (!dateMatch[1] || date.startsWith(dateMatch[1] + '-'))
        && (!weekdayMatch || new Date(date + 'T00:00:00Z').getUTCDay() === weekdays[weekdayMatch[1]]));
      if (candidates.length !== 1) {
        warnings.push('無法從官店活動日期唯一確認「' + m[1] + '」的年份，這筆沒有計入'); break;
      }
      receiptRows.push({ date: candidates[0], venue, memberName, part, privilege, quantity });
    }
    if (warnings.length) break;
    const headerCount = block.match(/(?:^|\n)[ \t]*合計枚数\s*[:：]\s*([\d,]+)\s*枚/);
    const sum = receiptRows.reduce((total, row) => total + row.quantity, 0);
    if (!headerCount) {
      warnings.push('確認信缺少「合計枚数」，無法確認是否完整，已停止核對'); break;
    }
    if (Number(headerCount[1].replaceAll(',', '')) !== sum) {
      warnings.push('官方合計枚數與商品明細不同，已停止核對'); break;
    }
    const id = 'lottery-receipt-' + hashText(JSON.stringify([eventSlug, round, orderNumbers[i]]));
    receipts.push({ id, eventSlug, round, total: sum, rows: receiptRows });
  }
  // Atomic input: never silently accept a partial mail and claim a full match.
  if (warnings.length) return { receipts: [], warnings };
  const byId = new Map();
  for (const receipt of receipts) {
    const existing = byId.get(receipt.id);
    if (existing && JSON.stringify(existing.rows) !== JSON.stringify(receipt.rows)) {
      return { receipts: [], warnings: ['同一申込番号的內容不同，請分開確認'] };
    }
    byId.set(receipt.id, receipt);
  }
  return { receipts: [...byId.values()], warnings: [], notices: [] };
}
