import { createServer } from 'node:http';
import { handlePushRequest, pushRuntime } from './api.mjs';
import { createPreviewSnapshotAssets } from './preview-snapshot-assets.mjs';
import { createPublishedSnapshotAssets } from './published-snapshot-assets.mjs';

const MAX_REQUEST_BYTES = 16 * 1024;
const json = (status, body) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: JSON.stringify(body) });
export function createPushSnapshotAssets(env, options = {}) {
  return env.PUSH_ENV === 'production'
    ? createPublishedSnapshotAssets({ origin: env.PUSH_PRODUCTION_ORIGIN, token: env.PUSH_SNAPSHOT_SYNC_TOKEN, enabled: env.PUSH_SNAPSHOT_SOURCE_ENABLED === 'yes' && env.PUSH_PRODUCTION_ENABLED === 'yes', directory: env.PUSH_SNAPSHOT_CACHE_DIR || '/data/snapshots', ...options })
    : createPreviewSnapshotAssets({ origin: env.PUSH_PREVIEW_ORIGIN, ...options });
}

async function readBody(request) {
  if (Number(request.headers['content-length'] || 0) > MAX_REQUEST_BYTES) throw Object.assign(new Error('too-large'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw Object.assign(new Error('too-large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function send(response, result) {
  response.writeHead(result.status, result.headers);
  response.end(result.body);
}

/** An ephemeral, Preview-only one-shot TEST queue. No recurring Cron and no global dispatch.
 *  The signed-in owner must schedule the job through /test; at delivery time the normal
 *  /test handler RE-VALIDATES the Firebase token, entitlement and device ownership.
 *  Restarting the Preview Node container cancels pending tests (UI must disclose this).
 */
export function createOneShotTestScheduler(env, {
  fetchImpl = fetch, assets = createPushSnapshotAssets(env),
  logger = console, setTimeoutImpl = setTimeout,
} = {}) {
  const pending = new Set();
  function scheduleTest({ uid, deviceId, kind, sourceEventKey, token, delayMs }) {
    if (env.PUSH_ENV !== 'preview' || !env.PUSH_PREVIEW_ORIGIN || delayMs !== 120_000 || !sourceEventKey || !token)
      return { ok: false };
    const key = uid + ':' + deviceId;
    if (pending.has(key)) return { ok: false };
    pending.add(key);
    const scheduledFor = new Date(Date.now() + delayMs).toISOString();
    const timer = setTimeoutImpl(() => {
      pending.delete(key);
      const request = new Request(new URL('/api/push/test', env.PUSH_PREVIEW_ORIGIN), {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, origin: env.PUSH_PREVIEW_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId, kind, sourceEventKey }),
      });
      void handlePushRequest({ request, env }, { fetchImpl, assets }).then(response => {
        logger.info?.('preview-one-shot-test', { accepted: response.ok, status: response.status });
      }).catch(error => logger.error?.('preview-one-shot-test-error', { code: String(error?.name || 'unknown') }));
    }, delayMs);
    timer.unref?.();
    return { ok: true, scheduledFor };
  }
  return { scheduleTest, pendingCount: () => pending.size };
}

/** Node HTTP adapter for the shared push API. API requests require the exact Pages Preview Origin and Firebase auth where applicable. */
export function createPushServer(env = {}, { fetchImpl = fetch, logger = console, assets = createPushSnapshotAssets(env), oneShot = null } = {}) {
  const timer = oneShot || createOneShotTestScheduler(env, { fetchImpl, assets, logger });
  return createServer(async (incoming, outgoing) => {
    const path = incoming.url?.split('?')[0] || '/';
    if (incoming.method === 'GET' && path === '/health/live') return send(outgoing, json(200, { live: true }));
    if (incoming.method === 'GET' && path === '/health/ready') {
      const runtime = pushRuntime(env, pushRuntime(env).expectedOrigin || null);
      try {
        await env.PUSH_DB?.prepare('SELECT 1 AS ready').first();
        let snapshot = runtime.environment === 'production' ? await assets.status?.() : null;
        if (runtime.environment === 'production' && snapshot?.sales?.fresh !== true) {
          await assets.refreshIfSalesStale?.();
          snapshot = await assets.status?.();
        }
        let dispatchControl = null;
        if (runtime.environment === 'production') {
          try { dispatchControl = (await (await import('node:fs/promises')).readFile(env.PUSH_DISPATCH_STATE_FILE, 'utf8')).trim(); }
          catch { dispatchControl = null; }
        }
        const dispatchControlValid = runtime.environment !== 'production' || ['paused', 'enabled'].includes(dispatchControl);
        const ready = runtime.enabled && (runtime.environment !== 'production' || snapshot?.fresh === true && dispatchControlValid);
        const problems = [...runtime.problems,
          ...(runtime.environment === 'production' && snapshot?.fresh !== true ? ['production-snapshot-stale'] : []),
          ...(runtime.environment === 'production' && snapshot?.sales?.fresh !== true ? ['production-sales-snapshot-stale'] : []),
          ...(runtime.environment === 'production' && snapshot?.curated?.fresh !== true ? ['production-curated-events-suppressed'] : []),
          ...(runtime.environment === 'production' && !dispatchControlValid ? ['production-dispatch-control-unavailable'] : [])];
        return send(outgoing, json(ready ? 200 : 503, { ready, environment: runtime.environment, problems, ...(snapshot ? { snapshot } : {}) }));
      } catch {
        return send(outgoing, json(503, { ready: false, environment: runtime.environment, problems: [...runtime.problems, 'database-unavailable'] }));
      }
    }
    if (!path.startsWith('/api/push/')) return send(outgoing, json(404, { error: 'not-found' }));
    if (path === '/api/push/dispatch') return send(outgoing, json(404, { error: 'not-found' }));
    const configuredOrigin = pushRuntime(env).expectedOrigin;
    if (incoming.headers.origin !== configuredOrigin) return send(outgoing, json(403, { error: 'bad-origin' }));
    let requestUrl;
    try {
      const pathUrl = new URL(incoming.url, configuredOrigin);
      if (pathUrl.origin !== configuredOrigin || !pathUrl.pathname.startsWith('/api/push/')) throw new Error('bad-path');
      requestUrl = pathUrl;
    } catch { return send(outgoing, json(400, { error: 'bad-request' })); }

    try {
      const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : await readBody(incoming);
      const headers = new Headers();
      for (const name of ['authorization', 'content-type', 'origin']) {
        const value = incoming.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const request = new Request(requestUrl, { method: incoming.method, headers, body });
      const response = await handlePushRequest({ request, env }, { fetchImpl, assets, scheduleTest: timer.scheduleTest });
      const responseHeaders = {};
      for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
        const value = response.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      return send(outgoing, { status: response.status, headers: responseHeaders, body: await response.text() });
    } catch (error) {
      logger.error?.('push-api-error', { path, status: error?.status || 'internal' });
      return send(outgoing, json(error?.status || 500, { error: error?.status === 413 ? 'too-large' : 'internal' }));
    }
  });
}

export function startPushScheduler(env, {
  dispatch, store, assets, logger = console, nowImpl = Date.now,
  setIntervalImpl = setInterval, clearIntervalImpl = clearInterval,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
} = {}) {
  if (env.PUSH_CRON_ENABLED !== 'yes') return { enabled: false, stop() {} };
  const runtime = pushRuntime(env);
  if (!runtime.enabled || runtime.dispatchPaused) return { enabled: false, stop() {} };
  if (env.PUSH_ENV === 'preview' && env.PUSH_PREVIEW_ISOLATION_VERIFIED !== 'yes') return { enabled: false, stop() {} };
  if (env.PUSH_ENV === 'production' && (env.PUSH_PRODUCTION_ENABLED !== 'yes' || runtime.projectId !== 'seigan48')) return { enabled: false, stop() {} };
  if (!['preview', 'production'].includes(env.PUSH_ENV)) return { enabled: false, stop() {} };
  const interval = Math.max(60_000, Math.min(60 * 60_000, Number(env.PUSH_CRON_INTERVAL_MS) || 5 * 60_000));
  const maxTimerDelay = 2_147_483_647;
  let running = false, stopped = false, pendingSnapshotRefresh = false, deadlineTimer = null;
  const logFailure = (code, error) => logger.error?.(code, { error: String(error?.name || 'error').slice(0, 80) });
  const scheduleNext = async () => {
    if (deadlineTimer) clearTimeoutImpl(deadlineTimer);
    deadlineTimer = null;
    if (stopped || !store?.nextOfficialFireAt) return;
    try {
      const now = nowImpl();
      const fireAt = await store.nextOfficialFireAt(now);
      if (stopped || fireAt == null) return;
      const delay = Math.max(0, Math.min(Number(fireAt) - now, maxTimerDelay));
      deadlineTimer = setTimeoutImpl(() => {
        deadlineTimer = null;
        return runCycle(true);
      }, delay);
      deadlineTimer.unref?.();
    } catch (error) { logFailure('push-deadline-rebuild-failed', error); }
  };
  const runCycle = async refreshSnapshot => {
    if (stopped) return;
    if (running) { pendingSnapshotRefresh ||= refreshSnapshot; return; }
    running = true;
    if (deadlineTimer) clearTimeoutImpl(deadlineTimer);
    deadlineTimer = null;
    let snapshotReady = env.PUSH_ENV !== 'production' || !refreshSnapshot;
    try {
      if (refreshSnapshot) {
        try {
          const result = await assets?.refresh?.();
          const refreshReportComplete = Number.isInteger(result?.failed)
            && Array.isArray(result?.failedSources) && result.failedSources.length === result.failed;
          snapshotReady = env.PUSH_ENV !== 'production' || !!assets?.refresh && refreshReportComplete
            && result.failedSources.every(source => source === 'push-schedule.json');
        } catch (error) {
          snapshotReady = env.PUSH_ENV !== 'production';
          logFailure('push-snapshot-refresh-failed', error);
        }
      }
      if (snapshotReady) {
        try { await dispatch(); }
        catch (error) { logFailure('push-schedule-failed', error); }
      } else logger.warn?.('push-schedule-skipped', { reason: 'snapshot-refresh-incomplete' });
    } finally {
      await scheduleNext();
      running = false;
      if (pendingSnapshotRefresh && !stopped) {
        pendingSnapshotRefresh = false;
        void runCycle(true);
      }
    }
  };
  const timer = setIntervalImpl(() => runCycle(true), interval);
  timer.unref?.();
  void scheduleNext(); // Recover a future official deadline from SQLite immediately after process start.
  return {
    enabled: true, intervalMs: interval,
    stop() {
      stopped = true;
      clearIntervalImpl(timer);
      if (deadlineTimer) clearTimeoutImpl(deadlineTimer);
      deadlineTimer = null;
    },
  };
}

// Kept as an alias for existing callers while Preview and Production share the guarded scheduler.
export const startPreviewScheduler = startPushScheduler;
