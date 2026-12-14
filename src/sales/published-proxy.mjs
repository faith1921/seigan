// Public visitors read a shared, scheduled snapshot deployed with the site.
// This file must NEVER make a request to the official AKB48 API. Only the
// separate scheduled GitHub Action is allowed to contact that origin.
import { SALES_EVENTS, SALES_RESOURCE_NAMES } from './config.mjs';
import { sanitizeResource, createSalesRateLimiter } from './proxy.mjs';
import { snapshotIsStale } from './snapshot-schedule.mjs';

// The publisher commits the validated snapshot to this repository path; Cloudflare Pages deploys it as a
// static asset that is NOT publicly routable (src/deploy/private-paths.mjs is default-deny) and is read
// only through the Pages ASSETS binding. No GitHub token, no public repository, no visitor-triggered fetch.
const SNAPSHOT_DIRECTORY = '/snapshots/';
const MAX_PUBLISHED_BYTES = 8 * 1024 * 1024;
const CACHE_MS = 120_000;
const limiter = createSalesRateLimiter();
const inFlight = new Map();
// Per-isolate memo of the validated publication: parse and validate once per CACHE_MS.
const isolateStore = new Map();

function json(body, status, extras = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', ...extras },
  });
}

function validQuery(url, resource, event) {
  const expected = event.resources[resource]?.query || '';
  if (!expected) return url.search === '';
  const params = new URLSearchParams(expected);
  if (params.size !== url.searchParams.size) return false;
  for (const [key, value] of params) if (url.searchParams.getAll(key).length !== 1
    || url.searchParams.get(key) !== value) return false;
  return true;
}

export function validateSalesPublication(value, slug, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || value.slug !== slug
    || typeof value.fetchedAt !== 'string') throw new Error('invalid-snapshot');
  const fetched = Date.parse(value.fetchedAt);
  if (!Number.isFinite(fetched) || fetched < Date.parse('2026-10-01T00:00:00Z')
    || fetched > now + 300_000) throw new Error('invalid-snapshot');
  if (!value.data || typeof value.data !== 'object' || Array.isArray(value.data)) throw new Error('invalid-snapshot');
  const cleaned = {};
  for (const resource of SALES_RESOURCE_NAMES) {
    if (!Object.hasOwn(value.data, resource)) throw new Error('invalid-snapshot');
    cleaned[resource] = sanitizeResource(resource, value.data[resource]);
  }
  return { schemaVersion: 1, slug, fetchedAt: new Date(fetched).toISOString(), data: cleaned };
}

// Once the VPS publisher is provisioned, read the one atomic, public KV publication.
// There is no visitor-to-VPS or visitor-to-official-API network request.
// Read both same-project publications and choose the newest validated snapshot.
// This is shared by the public sales endpoint and the authenticated Push source relay.
// No request here ever reaches the official API, VPS, or GitHub.
export async function readLatestPublishedSales(slug, context, deps = {}, now = Date.now()) {
  const kv = deps.kv || context?.env?.SALES_SNAPSHOT_KV;
  const assets = deps.assets || context?.env?.ASSETS;
  let kvValue = null, assetValue = null;
  if (kv && typeof kv.get === 'function') {
    try {
      const body = await kv.get('sales:v1:' + slug, 'text');
      if (typeof body === 'string' && new TextEncoder().encode(body).byteLength <= MAX_PUBLISHED_BYTES) {
        const value = validateSalesPublication(JSON.parse(body), slug, now);
        if (value.data.members.length && value.data.places.length && value.data.membersecs.length)
          kvValue = { ...value, _snapshotSource: 'vps-sqlite-kv' };
      }
    } catch { /* Missing/invalid KV is not a reason to discard a newer validated asset. */ }
  }
  if (assets && typeof assets.fetch === 'function') {
    try {
      const origin = new URL(context.request.url).origin;
      const response = await assets.fetch(new Request(origin + SNAPSHOT_DIRECTORY + encodeURIComponent(slug) + '.json', {
        method: 'GET', headers: { Accept: 'application/json' },
      }));
      if (!response?.ok) throw new Error('publication-unavailable');
      const length = Number(response.headers?.get('content-length') || 0);
      if (length > MAX_PUBLISHED_BYTES) throw new Error('publication-too-large');
      const body = await response.text();
      if (new TextEncoder().encode(body).byteLength > MAX_PUBLISHED_BYTES) throw new Error('publication-too-large');
      assetValue = validateSalesPublication(JSON.parse(body), slug, now);
    } catch { /* An unavailable bundled snapshot must not suppress a valid KV publication. */ }
  }
  if (!kvValue && !assetValue) throw new Error('publication-unavailable');
  if (!kvValue) return assetValue;
  if (!assetValue) return kvValue;
  return Date.parse(assetValue.fetchedAt) > Date.parse(kvValue.fetchedAt) ? assetValue : kvValue;
}

async function loadPublication(slug, context, deps, now) {
  const store = deps.isolateStore || isolateStore;
  const cached = store.get(slug);
  // The short polling memo and the bounded last-known-good grace have independent clocks.
  // Keep checkedAt fixed while preserving an older publication; only lastReadAt advances.
  if (cached && now - (cached.lastReadAt ?? cached.checkedAt) >= 0
    && now - (cached.lastReadAt ?? cached.checkedAt) < CACHE_MS
    && !(cached.retained && now - cached.checkedAt >= 6 * 60 * 60_000))
    return cached.value;
  if (inFlight.has(slug)) return inFlight.get(slug);
  const promise = (async () => {
    try {
      let value = await readLatestPublishedSales(slug, context, deps, now);
      // A transient KV outage cannot downgrade a recently served newer publication.
      const preserveNewerCache = cached && now - cached.checkedAt >= 0 && now - cached.checkedAt < 6 * 60 * 60_000
        && Date.parse(cached.value.fetchedAt) > Date.parse(value.fetchedAt);
      if (preserveNewerCache) value = cached.value;
      // Retaining a prior publication must not reset its 6-hour emergency grace period.
      store.set(slug, { value, checkedAt: preserveNewerCache ? cached.checkedAt : now,
        lastReadAt: now, retained: !!preserveNewerCache });
      return value;
    } catch (error) {
      // A momentarily unreadable asset keeps serving the last validated snapshot (bounded to 6 hours).
      if (cached && now - cached.checkedAt >= 0 && now - cached.checkedAt < 6 * 60 * 60 * 1000) {
        store.set(slug, { ...cached, lastReadAt: now, retained: true });
        return cached.value;
      }
      throw error;
    }
  })().finally(() => inFlight.delete(slug));
  inFlight.set(slug, promise);
  return promise;
}

export async function proxyPublishedSalesRequest(context, deps = {}) {
  const request = context?.request;
  if (!request || request.method !== 'GET') return json({ error: '僅支援唯讀查詢。' }, 405, { allow: 'GET' });
  const { slug, resource } = context.params || {};
  const event = Object.hasOwn(SALES_EVENTS, slug) ? SALES_EVENTS[slug] : null;
  if (!event || !Object.hasOwn(event.resources, resource)) return json({ error: '找不到這筆官方販售資料。' }, 404);
  let url;
  try { url = new URL(request.url); } catch { return json({ error: '查詢格式不正確。' }, 400); }
  if (url.pathname !== '/api/sales/' + slug + '/' + resource) return json({ error: '找不到這筆官方販售資料。' }, 404);
  if (!validQuery(url, resource, event)) return json({ error: '查詢參數不受支援。' }, 400);
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const rate = (deps.rateLimiter || limiter)(request.headers.get('CF-Connecting-IP') || 'unknown', now);
  if (rate === false || rate?.allowed === false) return json({ error: '查詢次數過多，請稍後再試。' }, 429, {
    'retry-after': String(Math.max(1, Number(rate?.retryAfter) || 60)),
  });
  try {
    const snapshot = await loadPublication(slug, context, deps, now);
    return json(snapshot.data[resource], 200, {
      'cache-control': 'public, max-age=120',
      'x-ticketly-fetched-at': snapshot.fetchedAt,
      // The adapter shows stale data as stale; the publisher also raises an alert (see the workflow).
      'x-ticketly-stale': String(snapshotIsStale(Date.parse(snapshot.fetchedAt), now)),
      'x-ticketly-snapshot-source': snapshot._snapshotSource || 'scheduled-publication',
    });
  } catch {
    return json({ error: '排程販售情報尚未更新，請稍後再試。' }, 503,
      { 'x-ticketly-error-code': 'publication-unavailable' });
  }
}
