// Production-only cache for the existing Pages publisher output. The backend never
// polls the official AKB48 API: it refreshes the currently published, validated
// snapshot through a token-protected same-project Pages Function at low frequency.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { curatedSourceFreshness, parseCuratedSchedule } from './schedule.mjs';
import { SALES_SNAPSHOT_MAX_AGE_MS, SALES_SNAPSHOT_MAX_FUTURE_SKEW_MS } from './snapshot-freshness.mjs';

const FILES = new Map([
  ['/snapshots/akb48-69th.json', 'akb48-69th.json'],
  ['/snapshots/push-schedule.json', 'push-schedule.json'],
]);
const MAX_BYTES = 8 * 1024 * 1024;
const MIN_REFRESH_MS = 60 * 60_000;
const MAX_REFRESH_MS = 24 * 60 * 60_000;
const MAX_SNAPSHOT_AGE_MS = SALES_SNAPSHOT_MAX_AGE_MS;

function safeOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash
      || url.hostname === 'pages.dev' || url.hostname.endsWith('.pages.dev') && url.hostname.split('.').length !== 3) return null;
    return url.origin;
  } catch { return null; }
}

function validSnapshot(name, value, now) {
  if (name === 'akb48-69th.json') {
    const capturedAt = Date.parse(value?.fetchedAt);
    const ageMs = now - capturedAt;
    return Number.isFinite(capturedAt) && ageMs >= -SALES_SNAPSHOT_MAX_FUTURE_SKEW_MS && ageMs <= MAX_SNAPSHOT_AGE_MS && Array.isArray(value?.data?.entmasters);
  }
  return curatedSourceFreshness(value, now).fresh && Array.isArray(value.rounds) && Array.isArray(value.announcements)
    && Array.isArray(value.claimPlaceTypes) && parseCuratedSchedule(value).problems.length === 0;
}

function versionTime(name, value) {
  return Date.parse(name === 'akb48-69th.json' ? value?.fetchedAt : value?.sourceConfirmedAt);
}

export function createPublishedSnapshotAssets({
  origin, token, enabled = false, directory = '/data/snapshots', fallbackDirectory = resolve('snapshots'),
  fetchImpl = fetch, read = readFile, now = Date.now, logger = console,
  refreshIntervalMs = Number(process.env.PUSH_SNAPSHOT_REFRESH_INTERVAL_MS) || 6 * 60 * 60_000,
} = {}) {
  const sourceOrigin = safeOrigin(origin);
  const cacheDirectory = resolve(directory);
  const interval = Math.max(MIN_REFRESH_MS, Math.min(MAX_REFRESH_MS, refreshIntervalMs));
  const staleRefreshCooldownMs = 5 * 60_000;
  let lastStaleRefreshAt = -Infinity;
  let staleRefreshPromise = null;

  async function fetch(input) {
    let url;
    try { url = new URL(typeof input === 'string' ? input : input.url); } catch { return new Response('Not found', { status: 404 }); }
    const name = FILES.get(url.pathname);
    if (!name || url.origin !== sourceOrigin || url.search || url.hash || input instanceof Request && input.method !== 'GET')
      return new Response('Not found', { status: 404 });
    for (const directoryPath of [cacheDirectory, fallbackDirectory]) {
      try {
        const body = await read(join(directoryPath, name));
        if (body.byteLength <= MAX_BYTES) return new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      } catch { /* Try the last known image snapshot if the persistent cache is empty. */ }
    }
    return new Response('Snapshot unavailable', { status: 503 });
  }

  async function status() {
    const limit = MAX_SNAPSHOT_AGE_MS;
    async function readStatus(name) {
      for (const directoryPath of [cacheDirectory, fallbackDirectory]) {
        try {
          const value = JSON.parse(await readFile(join(directoryPath, name), 'utf8'));
          if (name === 'akb48-69th.json') {
            const fetchedAt = Date.parse(value?.fetchedAt), current = now(), ageMs = current - fetchedAt;
            const fresh = Number.isFinite(fetchedAt) && ageMs >= -SALES_SNAPSHOT_MAX_FUTURE_SKEW_MS && ageMs <= limit && Array.isArray(value?.data?.entmasters);
            return { fresh, ageMs: Number.isFinite(ageMs) ? ageMs : null, fetchedAt: Number.isFinite(fetchedAt) ? new Date(fetchedAt).toISOString() : null };
          }
          const freshness = curatedSourceFreshness(value, now());
          const valid = Array.isArray(value?.rounds) && Array.isArray(value?.announcements) && Array.isArray(value?.claimPlaceTypes)
            && parseCuratedSchedule(value).problems.length === 0;
          return { ...freshness, fresh: freshness.fresh && valid, sourceConfirmedAt: Number.isFinite(freshness.sourceConfirmedAt) ? new Date(freshness.sourceConfirmedAt).toISOString() : null,
            validUntil: Number.isFinite(freshness.validUntil) ? new Date(freshness.validUntil).toISOString() : null };
        } catch { /* Continue to the immutable image snapshot. */ }
      }
      return { fresh: false, ageMs: null };
    }
    const [sales, curated] = await Promise.all([readStatus('akb48-69th.json'), readStatus('push-schedule.json')]);
    // Readiness is gated on the essential official sales source. Curated notices remain
    // separately fail-closed and visible in status, without blocking verified API events.
    return { fresh: sales.fresh, maxAgeMs: limit, ageMs: sales.ageMs, fetchedAt: sales.fetchedAt || null, sales, curated };
  }

  async function refresh() {
    let updated = 0, failed = 0;
    const failedSources = [];
    if (!enabled || !sourceOrigin || typeof token !== 'string' || token.length < 32)
      return { updated, failed: FILES.size, failedSources: [...FILES.values()], disabled: true };
    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
    for (const [assetPath, name] of FILES) {
      try {
        const response = await fetchImpl(new Request(new URL(`/api/push/source/${name}`, sourceOrigin), {
          method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, redirect: 'manual',
        }));
        if (!response.ok || response.status >= 300 && response.status < 400) throw new Error('upstream-status');
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > MAX_BYTES) throw new Error('too-large');
        const value = JSON.parse(new TextDecoder().decode(bytes));
        if (!validSnapshot(name, value, now())) throw new Error('invalid-snapshot');
        let cached;
        for (const directoryPath of [cacheDirectory, fallbackDirectory]) {
          try {
            const raw = await readFile(join(directoryPath, name), 'utf8');
            const candidate = JSON.parse(raw);
            const candidateVersion = versionTime(name, candidate), incomingVersion = versionTime(name, value);
            if (directoryPath === cacheDirectory && Number.isFinite(candidateVersion)) cached = { raw, value: candidate, version: candidateVersion };
            if (Number.isFinite(candidateVersion) && candidateVersion > incomingVersion) throw new Error('snapshot-rollback');
            if (Number.isFinite(candidateVersion) && candidateVersion === incomingVersion && JSON.stringify(candidate) !== JSON.stringify(value)) throw new Error('snapshot-version-conflict');
          } catch (error) {
            if (['snapshot-rollback', 'snapshot-version-conflict'].includes(error?.message)) throw error;
          }
        }
        const target = join(cacheDirectory, name);
        if (cached && cached.version === versionTime(name, value) && JSON.stringify(cached.value) === JSON.stringify(value)) continue;
        const temporary = `${target}.${randomUUID()}.tmp`;
        await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
        await rename(temporary, target);
        updated++;
      } catch (error) {
        failed++;
        failedSources.push(name);
        logger.warn?.('push-snapshot-refresh-failed', { source: assetPath, code: String(error?.message || 'error').slice(0, 40) });
      }
    }
    logger.info?.('push-snapshot-refresh', { updated, failed });
    const current = await status();
    if (!current.fresh) logger.warn?.('push-snapshot-stale', { ageMs: current.ageMs, maxAgeMs: current.maxAgeMs });
    if (!current.curated.fresh) logger.warn?.('push-curated-schedule-stale', { ageMs: current.curated.ageMs, validUntil: current.curated.validUntil });
    return { updated, failed, failedSources };
  }

  async function refreshIfSalesStale() {
    const current = await status();
    if (current.sales.fresh) return { updated: 0, failed: 0, skipped: 'sales-fresh' };
    const at = now();
    if (staleRefreshPromise) return staleRefreshPromise;
    if (at - lastStaleRefreshAt < staleRefreshCooldownMs) return { updated: 0, failed: 0, skipped: 'cooldown' };
    lastStaleRefreshAt = at;
    staleRefreshPromise = refresh().finally(() => { staleRefreshPromise = null; });
    return staleRefreshPromise;
  }

  function start({ setIntervalImpl = setInterval, clearIntervalImpl = clearInterval } = {}) {
    const timer = setIntervalImpl(() => { void refresh(); }, interval);
    timer.unref?.();
    return { intervalMs: interval, stop: () => clearIntervalImpl(timer) };
  }

  return { fetch, refresh, refreshIfSalesStale, start, status, intervalMs: interval };
}
