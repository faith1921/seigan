// Personal one-shot reminders: validation and time conversion. Pure functions.
// Only fixed-offset zones are accepted (Taiwan and Japan have no daylight saving), so "local date + time" -> UTC is exact.
export const ZONES = Object.freeze({ 'Asia/Taipei': 8, 'Asia/Tokyo': 9 });
export const MAX_ACTIVE_REMINDERS = 50;
export const MAX_FUTURE_MS = 2 * 366 * 86400_000;
export const MIN_LEAD_MS = 30_000;
const strip = text => String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

export function localToUtc(date, time, zone) {
  const offset = ZONES[zone];
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || ''), t = /^(\d{2}):(\d{2})$/.exec(time || '');
  if (offset === undefined || !d || !t) return null;
  const [y, mo, da] = d.slice(1).map(Number), [h, mi] = t.slice(1).map(Number);
  const utc = Date.UTC(y, mo - 1, da, h - offset, mi);
  const check = new Date(utc + offset * 3600e3);    // reject 2030-02-31, 24:00 ... by round-tripping
  return check.getUTCFullYear() === y && check.getUTCMonth() === mo - 1 && check.getUTCDate() === da && check.getUTCHours() === h && check.getUTCMinutes() === mi ? utc : null;
}

export function formatLocal(ms, zone) {
  const offset = ZONES[zone] ?? 8;
  const d = new Date(ms + offset * 3600e3);
  const p = n => String(n).padStart(2, '0');
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

/** body: { title, body?, date, time, timezone?, enabled? } -> { error } | { value } */
export function validateReminder(input, now, { requireFuture = true } = {}) {
  if (!input || typeof input !== 'object') return { error: 'bad-request' };
  const title = strip(input.title), body = strip(input.body);
  if (!title || title.length > 60) return { error: 'bad-title' };
  if (body.length > 200) return { error: 'bad-body' };
  const timezone = input.timezone === undefined ? 'Asia/Taipei' : input.timezone;
  if (!Object.hasOwn(ZONES, timezone)) return { error: 'bad-timezone' };
  const fireAt = localToUtc(input.date, input.time, timezone);
  if (fireAt === null) return { error: 'bad-datetime' };
  const enabled = input.enabled === undefined ? true : input.enabled === true;
  if (typeof input.enabled !== 'undefined' && typeof input.enabled !== 'boolean') return { error: 'bad-request' };
  if (requireFuture && enabled && fireAt < now + MIN_LEAD_MS) return { error: 'past-datetime' };
  if (fireAt > now + MAX_FUTURE_MS) return { error: 'too-far' };
  return { value: { title, body, fireAt, timezone, enabled } };
}

export const reminderEventKey = (id, fireAt) => `reminder:${id}:${fireAt}`;

/** What the person sees: the stored status refined with "enabled/paused" and "overdue while still scheduled". */
export function reminderView(row, now) {
  const status = row.status === 'scheduled' && !row.enabled ? 'paused' : row.status === 'scheduled' && row.fire_at < now - 24 * 3600e3 ? 'expired' : row.status;
  const local = formatLocal(row.fire_at, row.timezone);
  return { id: row.id, title: row.title, body: row.body, fireAt: row.fire_at, timezone: row.timezone, date: local.date, time: local.time, enabled: !!row.enabled, status, sentAt: row.sent_at ?? null };
}
