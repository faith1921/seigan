const MAX_INPUT_LENGTH = 1_000_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Older WithLIVE cards can put date, optional 振替, part and event type on one line.
// 振替 is layout noise, not an identity or stored ticket attribute.
const INLINE_DATE_PART_RE = /^(\d{4}-\d{2}-\d{2})[^\S\n]+(?:振替[^\S\n]*)?(?:第[^\S\n]*)?(\d{1,3})[^\S\n]*部(?:[^\S\n]+(.+))?$/;
const PART_RE = /^(?:振替[^\S\n]*)?(?:第[^\S\n]*)?(\d{1,3})[^\S\n]*部(?:[^\S\n]+(.+))?$/;
const UNNUMBERED_RESCHEDULED_RE = /^振替[^\S\n]*部$/;
const INLINE_UNNUMBERED_RESCHEDULED_RE = /^(\d{4}-\d{2}-\d{2})[^\S\n]+振替[^\S\n]*部$/;
const QUANTITY_RE = /^(\d{1,6})\s*(枚|tickets?)$/i;
const COMPOSITION_RE = /^(.+?)\s*[×xX]\s*(\d{1,6})$/;
const STATUS_RE = /^(利用済み|参加済|未使用|未参加|未利用)$/;
const SIGN_LABEL_RE = /^サイン[A-ZＡ-Ｚ]?$/u;
// 2020s serial-code cards: "シリアルコード 2件参加済" opens a block and carries its status. 件 counts serial codes, not tickets.
const SERIAL_HEADER_RE = /^シリアルコード[^\S\n]*(?:\d{1,6}[^\S\n]*件)?[^\S\n]*(利用済み|参加済|未使用|未参加|未利用)?$/u;

/** Half-width katakana (ｻｲﾝ会) to full-width, before any matching. Nothing else is touched. */
export function normalizeHalfwidthKana(text) {
  return String(text ?? '').replace(/[\uFF61-\uFF9F]+/g, run => run.normalize('NFKC'));
}

const TIME_RANGE_RE = /^\d{1,2}:\d{2}[^\S\n]*[~〜～][^\S\n]*\d{1,2}:\d{2}(?:[^\S\n]*[（(]日本時間[）)])?$/u;
const SUBJECT_ACTIVITY_RE = /^サイン会$/u;

/**
 * The card body that identifies a sign-event ticket, whatever sits in front of it (a serial-code line, 参加済, a
 * nickname, a list title are all optional): member, 活動種類 (サイン会), date, N部, time range, N枚 on consecutive lines.
 * Every one of the six must be there.
 */
const PART_LINE_RE = /^\d{1,3}[^\S\n]*部$/;

/** True when lines[i..i+5] are exactly member / サイン会 / date / N部 / time range / N枚. */
function subjectAt(lines, i) {
  const member = lines[i];
  if (!member || STATUS_RE.test(member) || SERIAL_HEADER_RE.test(member) || DATE_RE.test(member) || QUANTITY_RE.test(member)
      || SUBJECT_ACTIVITY_RE.test(member) || PART_LINE_RE.test(member) || TIME_RANGE_RE.test(member)) return false;
  return SUBJECT_ACTIVITY_RE.test(lines[i + 1] || '') && DATE_RE.test(lines[i + 2] || '') && PART_LINE_RE.test(lines[i + 3] || '')
    && TIME_RANGE_RE.test(lines[i + 4] || '') && QUANTITY_RE.test(lines[i + 5] || '');
}

export function hasSubjectBlock(text) {
  const lines = normalizeHalfwidthKana(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let i = 0; i + 5 < lines.length; i += 1) if (subjectAt(lines, i)) return true;
  return false;
}

function decodePasteText(value) {
  const decodeCodepoint = value => {
    const codepoint = Number(value);
    return Number.isInteger(codepoint) && codepoint >= 0 && codepoint <= 0x10ffff
      ? String.fromCodePoint(codepoint)
      : '\uFFFD';
  };
  return normalizeHalfwidthKana(value)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([\da-f]{1,6});/gi, (_, hex) => decodeCodepoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, decimal) => decodeCodepoint(Number(decimal)))
    .replace(/\\([\\`*_{}\[\]()#+.!~>-])/g, '$1')
    // Markdown emphasis only: same line, and underscores inside a word (A_B_C) are text, not emphasis.
    .replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1')
    .replace(/(?<![\p{L}\p{N}])_{1,3}([^_\n]+)_{1,3}(?![\p{L}\p{N}])/gu, '$1')
    .replace(/\r\n?/g, '\n')
    // `[^\S\n]` = horizontal whitespace only: `^\s*` under /m rescans every blank line (quadratic).
    .replace(/^[^\S\n]{0,3}#{1,6}[^\S\n]*/gm, '')
    .replace(/^[^\S\n]*>[^\S\n]?/gm, '')
    .replace(/^[^\S\n]*[-+][^\S\n]+/gm, '');
}

function toLines(text) {
  if (typeof text !== 'string') throw new TypeError('請貼上文字資料');
  if (text.length > MAX_INPUT_LENGTH) throw new RangeError('貼上的內容超過安全上限，請分段匯入');
  return decodePasteText(text).split('\n').map(line => line.trim()).filter(Boolean);
}

function validDate(value) {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
}

function activityFrom(title, format) {
  const value = `${title || ''}`;
  if (format === 'online' || /お話し会|talk\s*(?:event|session)?/i.test(value)) return 'talk';
  if (/2\s*ショット|2-shot|写真会/i.test(value)) return 'photo';
  if (/握手会|handshake/i.test(value)) return 'handshake';
  return 'unknown';
}

/** True when any line of a pasted text is a bare サイン / サインA label (shared with source detection). */
export function hasSignLabelLine(text) {
  return normalizeHalfwidthKana(text).split(/\r?\n/).some(line => SIGN_LABEL_RE.test(line.trim()));
}

function isComposition(line) {
  return COMPOSITION_RE.test(line);
}

function isEventTitle(line) {
  return /握手会|お話し会|写真会|サイン会|handshake|talk\s*(?:event|session)?|photo\s*event/i.test(line);
}

function mapParticipation(value) {
  if (/^(利用済み|参加済)$/.test(value || '')) return 'attended';
  if (/^(未使用|未参加|未利用)$/.test(value || '')) return 'unattended';
  return 'unknown';
}

function parseVenueAndBenefit(title) {
  const match = String(title || '').match(/[（(]([^）)]+)[）)]/);
  if (!match) return { venue: '', benefit: '' };
  const pieces = match[1].split('/');
  return { venue: (pieces.shift() || '').trim(), benefit: pieces.join('/').trim() };
}

function partAt(lines, dateIndex, end) {
  const last = Math.min(end, dateIndex + 5);
  // A numbered part wins over an unnumbered 振替部 line anywhere in the window. Trailing text
  // after 部 is accepted only when it names an event, so unrelated lines are never read as a title.
  for (let i = dateIndex + 1; i < last; i += 1) {
    const match = lines[i].match(PART_RE);
    if (!match) continue;
    const title = (match[2] || '').trim();
    if (title && !isEventTitle(title)) continue;
    return { part: Number(match[1]), title, partLabel: '' };
  }
  for (let i = dateIndex + 1; i < last; i += 1) {
    if (UNNUMBERED_RESCHEDULED_RE.test(lines[i])) return { part: null, title: '', partLabel: '振替部' };
  }
  return { part: null, title: '', partLabel: '' };
}

function quantityAt(lines, start, end) {
  for (let i = start; i < end; i += 1) {
    const match = lines[i].match(QUANTITY_RE)
      || lines[i].match(/(?:^|[^\d])(\d{1,6})[^\S\n]*(?:枚|tickets?)$/i);
    if (match) return Number(match[1]);
  }
  return null;
}

function compositionBefore(lines, dateIndex) {
  const composition = [];
  let cursor = dateIndex - 1;
  while (cursor >= 0) {
    const match = lines[cursor].match(COMPOSITION_RE);
    if (match) composition.push({ type: match[1].replace(/\s+/g, ' ').trim(), quantity: Number(match[2]) });
    else if (SIGN_LABEL_RE.test(lines[cursor])) composition.push({ type: lines[cursor], quantity: null });
    else break;
    cursor -= 1;
  }
  return { composition: composition.reverse(), cursor };
}

function memberAndTitle(lines, dateIndex, source, compositionCursor) {
  let cursor = compositionCursor;
  if (source === 'withlive_online') {
    while (cursor >= 0 && SIGN_LABEL_RE.test(lines[cursor])) cursor -= 1;
    if (cursor >= 0 && isEventTitle(lines[cursor])) {
      return { memberName: lines[cursor - 1] || '', eventName: lines[cursor], memberIndex: cursor - 1 };
    }
    return { memberName: lines[cursor] || '', eventName: 'オンラインお話し会', memberIndex: cursor };
  }
  const eventName = lines[cursor] || '';
  return { memberName: lines[cursor - 1] || '', eventName, memberIndex: cursor - 1 };
}

function statusBefore(lines, memberIndex, priorDateIndex) {
  for (let i = memberIndex - 1; i > priorDateIndex; i -= 1) {
    if (STATUS_RE.test(lines[i])) return lines[i];
    const header = lines[i].match(SERIAL_HEADER_RE);
    if (header?.[1]) return header[1];
  }
  return '';
}

function statusAfter(lines, start, end) {
  for (let i = start; i < end; i += 1) {
    if (STATUS_RE.test(lines[i])) return lines[i];
  }
  return '';
}

/** Parse a WithLIVE event list without retaining nicknames or serial-code text. */
export function parseWithLive(text, source) {
  const warnings = [];
  if (!['withlive_physical', 'withlive_online'].includes(source)) {
    return { records: [], warnings: ['WithLIVE 匯入類型無法辨識'] };
  }
  const lines = toLines(text);
  const dateEntries = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (DATE_RE.test(lines[i])) dateEntries.push({ index: i, date: lines[i], part: null, title: '', partLabel: '' });
    else {
      const inline = lines[i].match(INLINE_DATE_PART_RE);
      if (inline) {
        // "2025-03-22 4部 13:30~ 6枚": text after 部 that starts with a time is schedule/quantity, not an event title.
        const rest = (inline[3] || '').trim();
        const scheduleText = /^\d{1,2}:\d{2}/.test(rest) ? rest : '';
        dateEntries.push({ index: i, date: inline[1], part: Number(inline[2]), title: scheduleText ? '' : rest, partLabel: '', scheduleText });
      }
      else {
        const unnumbered = lines[i].match(INLINE_UNNUMBERED_RESCHEDULED_RE);
        if (unnumbered) dateEntries.push({ index: i, date: unnumbered[1], part: null, title: '', partLabel: '振替部' });
      }
    }
  }

  if (dateEntries.length === 0) {
    return { records: [], warnings: ['找不到完整活動日期，請貼上包含日期的 WithLIVE 券面'] };
  }
  if (dateEntries.length > 5000) {
    throw new RangeError('單次 WithLIVE 匯入超過 5,000 筆上限，請分批貼上');
  }

  const format = source === 'withlive_online' ? 'online' : 'physical';
  const records = [];
  for (let rowIndex = 0; rowIndex < dateEntries.length; rowIndex += 1) {
    const entry = dateEntries[rowIndex];
    const dateIndex = entry.index;
    const end = dateEntries[rowIndex + 1]?.index ?? lines.length;
    const priorDate = dateEntries[rowIndex - 1]?.index ?? -1;
    const { composition, cursor } = compositionBefore(lines, dateIndex);
    const card = memberAndTitle(lines, dateIndex, source, cursor);
    const { memberName, memberIndex } = card;
    const splitPart = partAt(lines, dateIndex, end);
    const eventName = entry.title || (isEventTitle(splitPart.title) ? splitPart.title : '') || card.eventName;
    const part = entry.part ?? splitPart.part;
    const partLabel = part ? '' : (entry.partLabel || splitPart.partLabel);
    const inlineQuantity = entry.scheduleText?.match(/(?:^|[^\d])(\d{1,6})[^\S\n]*(?:枚|tickets?)\s*$/i);
    const totalQuantity = quantityAt(lines, dateIndex + 1, end) ?? (inlineQuantity ? Number(inlineQuantity[1]) : null);
    // Only an explicitly unnumbered 振替部 gets a special label and its printed session time.
    const sessionTime = partLabel === '振替部'
      ? (lines.slice(dateIndex + 1, end).map(line => line.match(/\b((?:[01]\d|2[0-3]):[0-5]\d)\s*[~〜～–-]\s*((?:[01]\d|2[0-3]):[0-5]\d)\b/)).find(Boolean) || null)
      : null;
    const usageStatus = format === 'online'
      ? statusBefore(lines, memberIndex, priorDate)
      : statusAfter(lines, dateIndex + 1, end);
    const rowWarnings = [];
    if (!validDate(entry.date)) rowWarnings.push('活動日期無效');
    if (!memberName || STATUS_RE.test(memberName)) rowWarnings.push('無法辨識成員姓名');
    if (!part && partLabel !== '振替部') rowWarnings.push('無法辨識部別');
    if (totalQuantity === null) rowWarnings.push('無法辨識券面總張數');
    if (rowWarnings.length) warnings.push(`第 ${rowIndex + 1} 筆：${rowWarnings.join('、')}`);

    const { venue, benefit } = parseVenueAndBenefit(eventName);
    records.push({
      eventName,
      eventDate: validDate(entry.date) ? entry.date : null,
      eventDateText: entry.date,
      eventDateConfidence: validDate(entry.date) ? 'confirmed' : 'unknown',
      venue,
      memberName,
      part,
      ...(partLabel ? { partLabel } : {}),
      ...(sessionTime ? { sessionTime: sessionTime[1] + '–' + sessionTime[2] } : {}),
      totalQuantity,
      ownedQuantity: totalQuantity,
      format,
      // A card with the full sign-event body (member / サイン会 / date / N部 / time range / N枚) is a sign event. Other online cards keep their reading (talk).
      activityType: format === 'online' && subjectAt(lines, memberIndex) ? 'sign' : activityFrom(eventName, format),
      benefit,
      ticketComposition: composition,
      usageStatus,
      participationStatus: mapParticipation(usageStatus),
      attendanceConfirmed: Boolean(usageStatus),
      validationErrors: rowWarnings,
    });
  }
  return { records, warnings };
}

export const WITHLIVE_MAX_INPUT_LENGTH = MAX_INPUT_LENGTH;
