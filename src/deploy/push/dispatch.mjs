// The dispatch cycle: derive the PLANNED official events -> record them once -> fan out when due -> deliver with leases.
// Safe to run any number of times, concurrently, from any scheduler: every step is idempotent in the database.
// Built for a small free quota: one run makes at most `maxSends` external Web Push requests and a bounded number of D1 queries;
// whatever does not fit stays queued (pending/retry) and the next run continues - nothing is dropped and nothing is sent twice.
import { derivePlannedEvents, isEventStillValid, retainedEvents, withdrawnEventKeys, OFFICIAL_API_SOURCE } from './schedule.mjs';
import { sendWebPush } from './webpush.mjs';
import { MAX_ATTEMPTS, retryDelayMs } from './store.mjs';
import { SALES_SNAPSHOT_MAX_AGE_MS, salesSnapshotIsStale } from './snapshot-freshness.mjs';

export const DEFAULT_MAX_SENDS_PER_RUN = 20;
export const DEFAULT_MAX_SNAPSHOT_AGE_MS = SALES_SNAPSHOT_MAX_AGE_MS;
// Kinds whose date comes from the official sales snapshot but whose sourceUrl is a reviewed official news page, not OFFICIAL_API_SOURCE.
// While the sales snapshot is stale or rolled back they cannot be planned, fanned out or claimed, whatever their sourceUrl says.
export const SALES_DERIVED_KINDS = Object.freeze(['claim_reminder']);
const isSalesDerived = event => event.sourceUrl === OFFICIAL_API_SOURCE || SALES_DERIVED_KINDS.includes(event.kind);
export const DEFAULT_ENTITLEMENT_TTL_MS = 72 * 3600e3;
const MAX_ROUNDS = 4;
const RETAIN_LOOKBACK_MS = 45 * 24 * 3600e3;

function payloadFor(row) {
  // The destination is fixed in the service worker (every tap opens 我的日程); the payload only carries what to display.
  return { v: 1, kind: row.kind, title: (row.synthetic ? '【Preview 合成資料】' : '') + row.title, body: row.body, eventKey: row.event_key, url: row.source_url || undefined };
}

/** Web Push `Topic` (<= 32 URL-safe chars) lets the push service replace an undelivered duplicate instead of stacking it. */
async function topicFor(eventKey) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(eventKey)));
  return btoa(String.fromCharCode(...digest.slice(0, 18))).replaceAll('+', '-').replaceAll('/', '_');
}

export const isEntitled = (entry, entitledSince) => !!entry && entry.pro === true && Number.isFinite(entry.verifiedAt) && entry.verifiedAt >= entitledSince;

/**
 * Decides and (when allowed) performs ONE delivery. It never writes to the database: it returns the outcome so a whole round can be
 * recorded in a few batched statements. `result`: sent | skipped | gone | retry | failed.
 */
export async function deliverOne(row, { vapid, fetchImpl, now, current, entitlements = new Map(), entitledSince = -Infinity }) {
  const skip = error => ({ row, state: 'skipped', error, result: 'skipped' });
  // Personal reminder feature is retired. Keep existing rows/history, but never deliver old queued reminders.
  if (row.kind === 'reminder' || row.scope === 'user') return skip('reminders-retired');
  if (!row.endpoint || !row.enabled) return skip('device-disabled');
  // Only a CURRENT Pro/Admin account receives official notifications. A missing, revoked or stale record stops the account's deliveries.
  if (!isEntitled(entitlements.get(row.uid), entitledSince)) return skip('not-entitled');
  const official = !row.scope || row.scope === 'global';
  if (official && !JSON.parse(row.prefs || '{}')[row.kind]) return skip('preference-off');
  if (!official && row.owner_uid !== row.uid) return skip('owner-mismatch');
  if (row.attempts > MAX_ATTEMPTS + 1) return { row, state: 'failed', error: 'too-many-attempts', result: 'failed' };
  if (now >= row.expires_at) return skip('expired');
  if (current && official && !row.synthetic && !isEventStillValid({ eventKey: row.event_key, fireAt: row.fire_at }, { ...current, now })) return skip('superseded');
  const result = await sendWebPush({
    subscription: { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth }, payload: payloadFor(row), vapid, fetchImpl, now,
    ttl: Math.min(86400, Math.max(60, Math.floor((row.expires_at - now) / 1000))), topic: await topicFor(row.event_key),
  });
  if (result.class === 'ok') return { row, state: 'sent', status: result.status, device: 'ok', result: 'sent' };
  if (result.class === 'gone') return { row, state: 'gone', status: result.status, error: result.error || 'subscription-gone', device: 'gone', result: 'gone', log: { code: 'subscription-removed', detail: result.status } };
  if (result.class === 'retry' && row.attempts < MAX_ATTEMPTS) {
    return { row, state: 'retry', status: result.status, error: result.error || 'retry', nextAttemptAt: now + retryDelayMs(row.attempts, result.retryAfter), device: 'fail', result: 'retry', log: { code: 'delivery-retry', detail: result.status || result.error } };
  }
  return { row, state: 'failed', status: result.status, error: result.error || 'failed', device: 'fail', result: 'failed', log: { code: 'delivery-failed', detail: result.status || result.error } };
}

/**
 * sources: { rounds, announcements, claims, salesFetchedAt?, complete? }  (already merged/validated, see schedule.mjs)
 * Returns counters; never throws for a single bad delivery.
 */
export async function runDispatch({
  store, sources, vapid, fetchImpl = fetch, now = Date.now(), synthetic = false,
  maxSends = DEFAULT_MAX_SENDS_PER_RUN, entitlementTtlMs = DEFAULT_ENTITLEMENT_TTL_MS, sweep = null, entitlementNow = now,
  snapshotFreshnessRequired = true,
}) {
  const summary = { events: 0, newEvents: 0, rescheduled: 0, fannedOut: 0, sent: 0, retry: 0, gone: 0, failed: 0, skipped: 0, stale: 0, snapshotStale: false };
  if (sources.complete === false) return { ...summary, sourceUnavailable: true };
  // Entitlement age is always judged against the REAL clock (a synthetic run may time-travel `now`, never the account's freshness).
  const entitledSince = entitlementNow - entitlementTtlMs;
  if (sweep) { try { summary.entitlementSweep = await sweep(entitlementNow); } catch { summary.entitlementSweep = { error: 'sweep-failed' }; } }
  if (!synthetic && sources.curatedMissing === true) return { ...summary, curatedUnavailable: true };

  // Snapshot freshness (fail closed): stale or rolled-back sources cannot update lifecycle state or claim deliveries.
  // Keep pending/retry rows untouched; the next trusted run rechecks current event data and entitlement before sending.
  const stale = !synthetic && snapshotFreshnessRequired && sources.complete !== false && Number.isFinite(sources.salesFetchedAt)
    && salesSnapshotIsStale(sources.salesFetchedAt, now);
  summary.snapshotStale = stale;
  // Rollback guard: a snapshot captured BEFORE one already accepted (older deployment, cached copy) never drives planning or withdrawal - even after a
  // newer snapshot re-opened a round. Handled like a stale snapshot: official-API rounds are not trusted this run.
  let rolledBack = false;
  if (!synthetic && Number.isFinite(sources.salesFetchedAt)) rolledBack = (await store.advanceSnapshotMark(sources.salesFetchedAt)) > sources.salesFetchedAt;
  summary.snapshotRolledBack = rolledBack;
  const distrust = stale || rolledBack;
  if (distrust) {
    summary.deferred = true;
    summary.deferReason = stale ? 'snapshot-stale' : 'snapshot-rollback';
  }
  let rounds = distrust ? sources.rounds.filter(round => round.origin !== 'official-api') : sources.rounds;
  // A round that fresh data already proved withdrawn stays withdrawn: an OLDER (or equal) snapshot that still lists it - a rolled-back deployment,
  // a cached copy - must not plan it again. Only a snapshot captured strictly AFTER the withdrawal that lists it again (a genuine re-opening) revives it.
  if (!synthetic) {
    const official = rounds.filter(round => round.origin === 'official-api');
    const tombstones = official.length ? await store.withdrawnRounds(official.map(round => round.roundId)) : new Map();
    if (tombstones.size) {
      const revived = [...tombstones].filter(([, capturedAt]) => Number.isFinite(sources.salesFetchedAt) && sources.salesFetchedAt > capturedAt).map(([id]) => id);
      if (revived.length) await store.clearWithdrawn(revived);
      const blocked = new Set([...tombstones.keys()].filter(id => !revived.includes(id)));
      if (blocked.size) { rounds = rounds.filter(round => !(round.origin === 'official-api' && blocked.has(round.roundId))); summary.heldWithdrawn = blocked.size; }
    }
  }
  const claims = (sources.claims || []).filter(event => !(distrust && isSalesDerived(event)));
  const base = { rounds, announcements: sources.announcements, claims };

  const planned = derivePlannedEvents({ ...base, now });
  summary.events = planned.length;
  const planResult = await store.planEvents(planned, now, synthetic);
  summary.newEvents = planResult.inserted; summary.rescheduled = planResult.rescheduled;

  let retained = new Map();
  if (!synthetic && !distrust) {
    const rows = await store.officialRoundRows(OFFICIAL_API_SOURCE, now - RETAIN_LOOKBACK_MS);
    const lifecycle = { currentRoundIds: new Set([...rounds.map(round => round.roundId), ...(sources.heldRoundIds || [])]), capturedAt: sources.salesFetchedAt };
    retained = retainedEvents(rows, lifecycle);
    // Withdrawn (absent from FRESH data before its recorded deadline): forget what has not fired, so a later snapshot cannot revive it.
    const withdrawn = withdrawnEventKeys(rows, lifecycle);
    if (withdrawn.length) {
      const roundIds = [...new Set(rows.filter(row => withdrawn.includes(row.event_key)).map(row => row.source_id))];
      summary.withdrawn = await store.withdrawRounds({ roundIds, eventKeys: withdrawn, capturedAt: sources.salesFetchedAt });   // tombstones first / atomic: see the store
    }
  }
  const current = { ...base, retained };

  for (const event of await store.pendingFanOut(now)) {
    if (!event.synthetic && !isEventStillValid({ eventKey: event.event_key, fireAt: event.fire_at }, { ...current, now })) continue;   // stays recorded; re-checked next run
    await store.fanOut(event, now, { entitledSince });
    summary.fannedOut++;
  }

  let budget = maxSends;
  for (let round = 0; round < MAX_ROUNDS && budget > 0; round++) {
    const claimed = await store.claimDue(now, budget, distrust ? { excludeSourceUrl: OFFICIAL_API_SOURCE, excludeKinds: SALES_DERIVED_KINDS } : {});
    if (!claimed.length) break;
    const entitlements = await store.getEntitlements(claimed.map(row => row.uid).filter(Boolean));
    const context = { vapid, fetchImpl, now, current, entitlements, entitledSince };
    const outcomes = await Promise.all(claimed.map(row => deliverOne(row, context).catch(error => ({ row, state: 'retry', error: error?.name || 'internal', nextAttemptAt: now + retryDelayMs(row.attempts), result: 'retry' }))));
    budget -= outcomes.filter(outcome => outcome.result !== 'skipped').length;
    const applied = await store.applyOutcomes(outcomes, now);
    outcomes.forEach((outcome, index) => { summary[applied[index] ? outcome.result : 'stale']++; });
  }
  return summary;
}
