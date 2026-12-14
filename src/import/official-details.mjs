import { parseStrictInteger } from '../utils/integers.mjs';
import { hashText } from '../utils/fingerprint.mjs';

const MAX_INPUT_LENGTH = 1_000_000;
const DETAIL_HEADING_RE = /^【([^】]{1,160})】\s*(.{1,80}?)\s*第\s*(\d{1,3})\s*部\s*【([^】]{1,120})】$/;

function decodeEntities(value) {
  const decodeCodepoint = value => {
    const codepoint = Number(value);
    return Number.isInteger(codepoint) && codepoint >= 0 && codepoint <= 0x10ffff
      ? String.fromCodePoint(codepoint)
      : '\uFFFD';
  };
  return String(value ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([\da-f]{1,6});/gi, (_, hex) => decodeCodepoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, decimal) => decodeCodepoint(Number(decimal)));
}

function cleanLines(text) {
  if (typeof text !== 'string') throw new TypeError('請貼上応募詳細文字');
  if (text.length > MAX_INPUT_LENGTH) throw new RangeError('貼上的內容超過安全上限，請分段匯入');
  return decodeEntities(text)
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    // Per-line (not a multiline regex): `^\s*` on a multiline pattern rescans every blank line (quadratic).
    .map(line => line.trim().replace(/^[-+]\s+/, '').trim())
    .filter(Boolean);
}

function integerAfter(lines, start, end, label) {
  for (let i = start; i < end; i += 1) {
    const match = lines[i].match(new RegExp(`^${label}\\s*[:：]\\s*(.*)$`));
    // Validate entire field, never accept numeric prefixes such as 1e3, 12abc or 0x10.
    if (match) return parseStrictInteger(match[1].replace(/\s*(?:枚|円)\s*$/u, ''));
  }
  return null;
}

function parseDateText(value) {
  const match = value.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/);
  if (!match) return { eventDate: null, eventDateText: '' };
  if (!match[1]) return { eventDate: null, eventDateText: `${match[2]}月${match[3]}日` };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return {
    eventDate: valid ? `${match[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null,
    eventDateText: `${match[1]}年${match[2]}月${match[3]}日`,
  };
}

function parseDetailHeading(line) {
  const match = line.match(DETAIL_HEADING_RE);
  if (!match) return null;
  const dateTextMatch = match[1].match(/(?:(?:\d{4}年)?\d{1,2}月\d{1,2}日)/);
  const dateText = dateTextMatch?.[0] || '';
  const venue = dateText ? match[1].replace(dateText, '').trim() : match[1].trim();
  return {
    ...parseDateText(dateText),
    venue,
    memberName: match[2].trim(),
    part: Number(match[3]),
    benefit: match[4].trim(),
  };
}

function parseHeaderSummary(lines, detailStart, warnings) {
  const appliedQuantity = integerAfter(lines, 0, detailStart, '申込数');
  const wonQuantity = integerAfter(lines, 0, detailStart, '当選数');
  let totalAmount = integerAfter(lines, 0, detailStart, '合計金額');
  if (totalAmount === null) totalAmount = integerAfter(lines, 0, detailStart, '合計');
  if (appliedQuantity === null) warnings.push('未找到応募詳細總申請張數');
  if (wonQuantity === null) warnings.push('未找到応募詳細總當選張數');
  if (totalAmount === null) warnings.push('未找到応募詳細總金額');
  return { appliedQuantity, wonQuantity, totalAmount };
}

/** Parse an Official Shop 応募詳細 page or its Markdown copy. */
export function parseOfficialDetails(text) {
  const warnings = [];
  const lines = cleanLines(text);
  if (!lines.some(line => /応募詳細/.test(line))) {
    return { records: [], summary: null, warnings: ['找不到「応募詳細」頁面標題'] };
  }

  const detailPositions = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (parseDetailHeading(lines[i])) detailPositions.push(i);
  }
  if (detailPositions.length === 0) {
    return { records: [], summary: null, warnings: ['找不到活動明細列，請貼上完整応募詳細'] };
  }
  if (detailPositions.length > 2000) throw new RangeError('応募詳細超過 2,000 列安全上限');

  const headerEnd = detailPositions[0];
  const summary = parseHeaderSummary(lines, headerEnd, warnings);
  const eventNameLine = lines.slice(0, headerEnd).find(line => /イベント名\s*[:：]/.test(line)) || '';
  const eventName = eventNameLine.replace(/^.*?イベント名\s*[:：]\s*/, '').trim() || 'AKB48 Official Shop盤';
  const applicationNumberLine = lines.slice(0, headerEnd).find(line => /^申込番号\s*[:：]/.test(line)) || '';
  const rawApplicationNumber = applicationNumberLine.replace(/^申込番号\s*[:：]\s*/, '').trim();
  const applicationNumber = rawApplicationNumber.length <= 1500 ? rawApplicationNumber : '';
  if (rawApplicationNumber && !applicationNumber) warnings.push('申込番号超過安全長度；改用明細內容比對，請檢查重複候選');
  const records = [];

  for (let rowIndex = 0; rowIndex < detailPositions.length; rowIndex += 1) {
    const start = detailPositions[rowIndex];
    const end = detailPositions[rowIndex + 1] ?? lines.length;
    const heading = parseDetailHeading(lines[start]);
    const rowWarnings = [];
    const appliedQuantity = integerAfter(lines, start + 1, end, '申込数');
    const wonQuantity = integerAfter(lines, start + 1, end, '当選数');
    const unitPrice = integerAfter(lines, start + 1, end, '単価');
    const amount = integerAfter(lines, start + 1, end, '小計');
    const lostQuantity = appliedQuantity !== null && wonQuantity !== null
      ? appliedQuantity - wonQuantity
      : null;

    if (appliedQuantity === null) rowWarnings.push('無法辨識申請張數');
    if (wonQuantity === null) rowWarnings.push('無法辨識當選張數');
    if (unitPrice === null) rowWarnings.push('無法辨識單價');
    if (amount === null) rowWarnings.push('無法辨識小計金額');
    if (lostQuantity !== null && lostQuantity < 0) rowWarnings.push('當選張數大於申請張數');
    if (rowWarnings.length) warnings.push(`第 ${rowIndex + 1} 筆：${rowWarnings.join('、')}`);

    const record = {
      eventName,
      ...heading,
      eventDateConfidence: heading.eventDate ? 'confirmed' : 'unknown',
      format: heading.venue ? 'physical' : 'unknown',
      activityType: 'unknown',
      appliedQuantity,
      wonQuantity,
      lostQuantity,
      totalQuantity: null,
      ownedQuantity: null,
      unitPrice,
      amount,
      paymentStatus: 'unknown',
      participationStatus: 'unknown',
      usageStatus: '',
      ticketComposition: [],
      validationErrors: rowWarnings,
    };
    if (applicationNumber) {
      const identity = JSON.stringify([
        applicationNumber, rowIndex, eventName, heading.eventDate, heading.venue,
        heading.memberName, heading.part, heading.benefit, appliedQuantity, wonQuantity, unitPrice, amount,
      ]);
      record.sourceRecordId = `shop-${hashText(identity)}`;
    }
    records.push(record);
  }

  summary.detailCount = records.length;
  const detailApplied = records.reduce((sum, row) => sum + (row.appliedQuantity ?? 0), 0);
  const detailWon = records.reduce((sum, row) => sum + (row.wonQuantity ?? 0), 0);
  const detailAmount = records.reduce((sum, row) => sum + (row.amount ?? 0), 0);
  if (summary.appliedQuantity !== null && summary.appliedQuantity !== detailApplied) {
    warnings.push(`申請張數標示 ${summary.appliedQuantity}，明細加總為 ${detailApplied}`);
  }
  if (summary.wonQuantity !== null && summary.wonQuantity !== detailWon) {
    warnings.push(`當選張數標示 ${summary.wonQuantity}，明細加總為 ${detailWon}`);
  }
  if (summary.totalAmount !== null && summary.totalAmount !== detailAmount) {
    warnings.push(`總金額標示 ${summary.totalAmount}，明細小計為 ${detailAmount}`);
  }
  return { records, summary, warnings };
}
