// AKB48 69th public sales is checked at Taiwan 12:30 and 12:45 daily
// (JST 13:30/13:45, UTC 04:30/04:45), after the JST 13:00 deadline.
// Keep all historically cancelled October 15 scans disabled.
export const DAILY_SALES_CRON = '30 4 * * *';
export const SECOND_CHECK_CRON = '45 4 * * *';
// The shop often opens the next application round at 17:00 JST, after the noon snapshot.
export const AFTERNOON_SALES_CRON = '10 8 * * *';
export const AFTERNOON_VERIFY_CRON = '25 8 * * *';
export const FIRST_DAILY_SALES_DATE_JST = '2026-10-20';
export const OFFICIAL_SALES_UPDATE_SLOTS_JST = Object.freeze({}); // Legacy dated slots remain disabled.
export const SCHEDULED_CRON_TO_JST = Object.freeze({
  [DAILY_SALES_CRON]: '13:30',
  [SECOND_CHECK_CRON]: '13:45',
  [AFTERNOON_SALES_CRON]: '17:10',
  [AFTERNOON_VERIFY_CRON]: '17:25',
});
const DAY_MS = 24 * 60 * 60_000;
const MAX_SCHEDULE_DELAY_MS = 90 * 60_000;

export function scheduledSalesUpdate(now = new Date(), cron = '') {
  const slot = SCHEDULED_CRON_TO_JST[cron];
  if (!slot || !(now instanceof Date) || Number.isNaN(now.getTime())) return null;
  const date = new Date(now.getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10);
  if (date < FIRST_DAILY_SALES_DATE_JST) return null;
  const expected = Date.parse(date + 'T' + slot + ':00+09:00');
  // Delayed GitHub Actions jobs must not fetch early or replay past days.
  if (now.getTime() < expected || now.getTime() - expected > MAX_SCHEDULE_DELAY_MS) return null;
  return { date, slot, scheduledFor: new Date(expected).toISOString() };
}

export const SNAPSHOT_GRACE_MS = 90 * 60_000;
export const VERIFY_CRON = '40 9 * * *'; // Historical watchdog marker; no trigger enabled.

// Treat the daily 12:30 Taiwan publication as due after its 90m grace period.
// The 12:45 second check skips publishing unchanged data; it must not make
// the already-published 12:30 snapshot appear stale.
export function snapshotIsStale(fetchedAtMs, nowMs = Date.now()) {
  if (!Number.isFinite(fetchedAtMs) || !Number.isFinite(nowMs)) return true;
  const date = new Date(nowMs + 9 * 60 * 60_000).toISOString().slice(0, 10);
  let dueAt = Date.parse(date + 'T13:30:00+09:00');
  if (nowMs <= dueAt + SNAPSHOT_GRACE_MS) dueAt -= DAY_MS;
  if (dueAt < Date.parse(FIRST_DAILY_SALES_DATE_JST + 'T13:30:00+09:00')) return false;
  return fetchedAtMs < dueAt;
}