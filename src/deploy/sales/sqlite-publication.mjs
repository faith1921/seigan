// Independent public-sales SQLite. Never open or mutate the push production DB.
import { DatabaseSync } from 'node:sqlite';
import { validateSalesPublication } from '../../sales/published-proxy.mjs';
import { assertPublishable } from '../../../scripts/publish-sales-snapshot.mjs';

export const SALES_KV_KEY = 'sales:v1:akb48-69th';
const MAX_BYTES = 4 * 1024 * 1024;
const CF_URL = 'https://api.cloudflare.com/client/v4';

export function openPublicSalesDb(filename, { Database = DatabaseSync } = {}) {
  if (!filename || filename === ':memory:' && process.env.NODE_ENV === 'production') throw Error('sales-db-path-required');
  const db = new Database(filename);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    db.exec(`CREATE TABLE IF NOT EXISTS public_sales_snapshots (
      slug TEXT PRIMARY KEY,
      fetched_at TEXT NOT NULL,
      body TEXT NOT NULL,
      stored_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    function current() {
      const row = db.prepare('SELECT body FROM public_sales_snapshots WHERE slug = ?').get('akb48-69th');
      return row ? JSON.parse(row.body) : null;
    }
    function save(value, at = Date.now()) {
      const validated = validateSalesPublication(value, 'akb48-69th', at);
      const body = JSON.stringify(validated);
      // Serialize read/compare/write across processes on this SQLite database.
      db.exec('BEGIN IMMEDIATE');
      try {
        const previous = current();
        assertPublishable(validated, previous, MAX_BYTES);
        if (previous && previous.fetchedAt === validated.fetchedAt && JSON.stringify(previous) !== body)
          throw Error('sales-snapshot-version-conflict');
        db.prepare(`INSERT INTO public_sales_snapshots(slug, fetched_at, body)
          VALUES (?, ?, ?)
          ON CONFLICT(slug) DO UPDATE SET fetched_at=excluded.fetched_at,
            body=excluded.body, stored_at=datetime('now')`)
          .run(validated.slug, validated.fetchedAt, body);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return validated;
    }
    return { current, save, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}

// Only transient Cloudflare HTTP/network errors can be retried. Do not retry
// authorization, rollback, schema validation, or version-conflict failures.
export async function fetchCloudflareWithRetry(url, options, fetchImpl = globalThis.fetch, {
  pause = delay => new Promise(resolve => setTimeout(resolve, delay)), attempts = 3,
} = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, {
        ...options, signal: AbortSignal.timeout(15_000),
      });
      if ([408, 429, 500, 502, 503, 504].includes(response.status) && attempt < attempts) {
        await response.body?.cancel?.().catch(() => {});
        await pause(attempt * 400);
        continue;
      }
      return response;
    } catch (error) {
      const transient = error?.name === 'AbortError' || error?.name === 'TimeoutError'
        || error?.name === 'TypeError' || error?.message === 'fetch failed';
      if (!transient || attempt === attempts) {
        // Log error codes only; never log raw HTTP bodies, URL parameters or credentials.
        const causeCode = String(error?.cause?.code || error?.code || '');
        const safeCode = /^[A-Z][A-Z0-9_]{1,40}$/.test(causeCode) ? '-' + causeCode : '';
        throw Error('cloudflare-kv-network-' + String(options.method).toLowerCase() + safeCode);
      }
      await pause(attempt * 400);
    }
  }
  throw Error('cloudflare-kv-retry-exhausted');
}

// Publisher-only access via an account-scoped API token. No public endpoint accepts writes.
export async function publishPublicSalesToKv(snapshot, {
  accountId, namespaceId, apiToken, fetchImpl = globalThis.fetch,
} = {}) {
  if (!/^[0-9a-f]{32}$/i.test(accountId || '') ||
      !/^[0-9a-f]{32}$/i.test(namespaceId || '') ||
      typeof apiToken !== 'string' || apiToken.trim().length < 20) {
    throw Error('cloudflare-kv-configuration-required');
  }
  const validated = validateSalesPublication(snapshot, 'akb48-69th');
  assertPublishable(validated, null, MAX_BYTES);
  const body = JSON.stringify(validated);
  const url = `${CF_URL}/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(SALES_KV_KEY)}`;
  const authorization = { authorization: `Bearer ${apiToken.trim()}` };
  // A reinstalled VPS or restored older SQLite must not overwrite a newer KV publication.
  const prior = await fetchCloudflareWithRetry(url, {
    method: 'GET', redirect: 'manual', headers: authorization,
  }, fetchImpl);
  if (prior.status === 200) {
    const priorValue = await prior.text();
    if (new TextEncoder().encode(priorValue).byteLength > MAX_BYTES) throw Error('cloudflare-kv-existing-too-large');
    const previous = validateSalesPublication(JSON.parse(priorValue), 'akb48-69th');
    if (Date.parse(previous.fetchedAt) > Date.parse(validated.fetchedAt)) {
      throw Error('cloudflare-kv-newer-publication');
    }
    if (previous.fetchedAt === validated.fetchedAt && JSON.stringify(previous) !== body) {
      throw Error('cloudflare-kv-version-conflict');
    }
  } else if (prior.status !== 404) {
    throw Error('cloudflare-kv-read-http-' + prior.status);
  }
  const response = await fetchCloudflareWithRetry(url, {
    method: 'PUT', redirect: 'manual', headers: { ...authorization, 'content-type': 'application/json' }, body,
  }, fetchImpl);
  // Never log the bearer token or upstream response content.
  if (response.status !== 200) throw Error('cloudflare-kv-write-http-' + response.status);
  const status = await response.json();
  if (status?.success !== true) throw Error('cloudflare-kv-write-rejected');
  return { fetchedAt: validated.fetchedAt, bytes: new TextEncoder().encode(body).byteLength };
}
