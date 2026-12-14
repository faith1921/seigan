// Push-only freshness limits for the published official sales snapshot. Deliberately separate from src/sales/snapshot-schedule.mjs, whose
// `snapshotIsStale` drives the public sales headers and the publisher alert: the notification backend needs its own fixed bound.
// The daily 12:30 Taiwan publication may be rechecked at 12:45 and can start up to 90 minutes late, so the hard limit is 24h + 90m.
// No environment variable can extend it.
export const SALES_SNAPSHOT_GRACE_MS = 90 * 60_000;
export const SALES_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60_000 + SALES_SNAPSHOT_GRACE_MS;
export const SALES_SNAPSHOT_MAX_FUTURE_SKEW_MS = 5 * 60_000;

/** True when the capture time is missing, further in the future than the allowed clock skew, or older than the hard limit. */
export function salesSnapshotIsStale(fetchedAtMs, nowMs = Date.now()) {
  if (!Number.isFinite(fetchedAtMs) || !Number.isFinite(nowMs)) return true;
  const age = nowMs - fetchedAtMs;
  return age < -SALES_SNAPSHOT_MAX_FUTURE_SKEW_MS || age > SALES_SNAPSHOT_MAX_AGE_MS;
}
