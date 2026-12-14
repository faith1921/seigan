import { comparePartIdentity, partIdentity } from '../domain/part-identity.mjs';
import { mapUnattendedScheduleRows } from './schedule-export.mjs';

const CRLF = '\r\n';

function validDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return null;
  const [year, month, day] = value.split('-').map(Number);
  const milliseconds = Date.UTC(year, month - 1, day);
  const d = new Date(milliseconds);
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day
    ? d : null;
}

function dateStamp(date) {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

function utcDateTime(date, hours, minutes) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hours - 9, minutes))
    .toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeText(value) {
  return String(value ?? '').replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;').replace(/,/g, '\\,');
}

function foldLine(line) {
  const encoder = new TextEncoder();
  const chunks = [];
  let current = '', length = 0;
  for (const symbol of line) {
    const bytes = encoder.encode(symbol).length;
    if (length + bytes > 75) {
      chunks.push(current);
      current = ' ';
      length = 1;
    }
    current += symbol;
    length += bytes;
  }
  chunks.push(current);
  return chunks.join(CRLF);
}

function eventId(value) {
  // Stable anonymous UID so reimporting an updated schedule does not create
  // a separate unrelated event, without exposing source/member identifiers.
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(value)) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return 'session-' + hash.toString(16).padStart(8, '0') + '@seigan-akb48.local';
}

function normalizedTime(time) {
  const m = String(time || '').match(/^([01]\d|2[0-3]):([0-5]\d)[–-]([01]\d|2[0-3]):([0-5]\d)$/);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  if (end <= start) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

/** One calendar event per member and session; aggregate duplicate lots for that member. */
export function groupCalendarScheduleRows(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    // An unnumbered 振替部 has no part number; its printed session time keeps separate sessions apart.
    // Numbered parts keep their original key value so existing event UIDs do not change.
    const part = partIdentity(row);
    if (!validDay(row.date) || !part || !Number.isSafeInteger(row.won) || row.won < 1) continue;
    const key = JSON.stringify([row.date, row.eventName || '', row.venue || '', row.kind || '', Number.isSafeInteger(row.part) ? row.part : part, row.sessionTime || '', row.member || '', row.activityType || '']);
    if (!groups.has(key)) groups.set(key, {
      date: row.date, part, rescheduled: row.partLabel === '振替部', eventName: row.eventName || 'AKB48',
      venue: row.venue || '', kind: row.kind || '', member: row.member || '成員待確認',
      activityType: row.activityType || 'unknown',
      time: normalizedTime(row.sessionTime), tickets: 0, rows: [],
      uid: eventId(key),
    });
    const group = groups.get(key);
    group.tickets += row.won;
    group.rows.push(row);
  }
  return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || comparePartIdentity(a.part, b.part) || a.venue.localeCompare(b.venue));
}

/** Short display names for the event types, without repeating release or sales details. */
function calendarEventType(name, kind, activityType) {
  const value = String(name || '').trim();
  // Prefer the specific activity over broad release titles that may contain "握手会".
  if (/(?:2\s*S(?:hot)?|2[ー-]?ショット|ツーショット|合照|写真[会會]|写メ)/iu.test(value)) return '2S合照會';
  if (/(?:お話し|お話[会會]|対話|對話|線上對談)/u.test(value)) {
    return kind === '線上' ? '線上對話會' : '對話會';
  }
  if (/(?:個別握手|握手[会會])/u.test(value)) return '個別握手會';
  if (activityType === 'photo') return '2S合照會';
  if (activityType === 'talk') return kind === '線上' ? '線上對話會' : '對話會';
  if (activityType === 'handshake') return '個別握手會';
  // A generic product/release title is not proof that a ticket is a handshake.
  return value || '活動類型待確認';
}

/** Portable .ics with explicit UTC timestamps converted from Japan-local time. */
export function buildScheduleCalendar(snapshot, options = {}) {
  const groups = groupCalendarScheduleRows(mapUnattendedScheduleRows(snapshot, options));
  const now = options.now instanceof Date && !Number.isNaN(options.now.valueOf()) ? options.now : new Date();
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Seigan//Ticketly Schedule//ZH-TW',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:' + escapeText('星願・未來持券日程'),
    'X-WR-TIMEZONE:Asia/Tokyo',
  ];
  let allDayCount = 0;
  for (const group of groups) {
    const day = validDay(group.date);
    const title = `${group.member} × ${group.tickets} 張 ${calendarEventType(group.eventName, group.kind, group.activityType)}${group.rescheduled ? '（振替）' : ''}`;
    lines.push('BEGIN:VEVENT', 'UID:' + group.uid, 'DTSTAMP:' + stamp,
      'SUMMARY:' + escapeText(title));
    if (group.venue) lines.push('LOCATION:' + escapeText(group.venue));
    if (group.time) {
      lines.push('DTSTART:' + utcDateTime(day, group.time[0], group.time[1]));
      lines.push('DTEND:' + utcDateTime(day, group.time[2], group.time[3]));
    } else {
      allDayCount += 1;
      lines.push('DTSTART;VALUE=DATE:' + dateStamp(day));
      lines.push('DTEND;VALUE=DATE:' + dateStamp(new Date(day.getTime() + 86400000)));
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(foldLine).join(CRLF) + CRLF, count: groups.length, allDayCount };
}
