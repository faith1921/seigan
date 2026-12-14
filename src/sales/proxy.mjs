import { SALES_API_ORIGIN, SALES_API_ORIGIN_HEADER, SALES_EVENTS } from './config.mjs';

const FRESH_MS = 60_000;
const MAX_STALE_MS = 6 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const INTERNAL_CACHE_ORIGIN = 'https://ticketly-sales-cache.invalid';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isId(value) {
  return (typeof value === 'string' && value.length > 0 && value.length <= 100)
    || (typeof value === 'number' && Number.isFinite(value));
}

function boundedString(value, max = 160) {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function pick(row, keys) {
  const result = {};
  for (const key of keys) {
    const value = row[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') result[key] = value.slice(0, key.includes('date') || key.endsWith('_time') ? 40 : 160);
    else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) result[key] = value;
    else if (key === 'section' && isId(value)) result[key] = value;
  }
  return result;
}

export function sanitizeResource(resource, data) {
  if (!Array.isArray(data) || data.length > 15_000) throw new Error('invalid-shape');
  const rows = data.map(row => {
    if (!isRecord(row)) throw new Error('invalid-shape');
    if (resource === 'members') {
      if (!isId(row.member_id) || typeof row.member_name !== 'string') throw new Error('invalid-shape');
      return { member_id: row.member_id, member_name: boundedString(row.member_name, 100), ...pick(row, ['member_rank', 'team_name', 'team_rank']) };
    }
    if (resource === 'places') {
      if (!isId(row.place_id) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date || '') || typeof row.place !== 'string' || !Array.isArray(row.sections)) throw new Error('invalid-shape');
      if (row.sections.length > 100) throw new Error('invalid-shape');
      const sections = row.sections.map(section => {
        if (!isRecord(section) || !isId(section.section)) throw new Error('invalid-shape');
        return pick(section, ['section', 'section_name', 'reception_time', 'start_time', 'end_time']);
      });
      return { place_id: row.place_id, date: row.date, place: boundedString(row.place), sections };
    }
    if (resource === 'membersecs') {
      if (!isId(row.id) || !isId(row.member_id) || !isId(row.place_id) || !isId(row.section)) throw new Error('invalid-shape');
      return { id: row.id, member_id: row.member_id, place_id: row.place_id, section: row.section, ...pick(row, ['privilege', 'soldout_flg', 'remaining_few']) };
    }
    if (resource === 'entmasters') {
      if (!isId(row.id) || typeof row.no !== 'string') throw new Error('invalid-shape');
      return { id: row.id, no: boundedString(row.no, 120), ...pick(row, ['entry_start_date', 'entry_end_date', 'payment_start_date', 'payment_end_date', 'lot_start_date']) };
    }
    throw new Error('invalid-resource');
  });
  return rows;
}

function queryIsAllowed(url, resource, event) {
  const expected = event.resources[resource]?.query || '';
  if (!expected) return url.search === '';
  const expectedParams = new URLSearchParams(expected);
  if (url.searchParams.size !== expectedParams.size) return false;
  for (const [key, value] of expectedParams) {
    if (url.searchParams.getAll(key).length !== 1 || url.searchParams.get(key) !== value) return false;
  }
  return true;
}

function responseJson(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });
}

function proxyErrorCode(error, timedOut) {
  if (timedOut || error?.message === 'timeout') return 'timeout';
  if (['invalid-shape', 'invalid-content-type', 'response-too-large'].includes(error?.message)) return error.message;
  if (['upstream-4xx', 'upstream-5xx', 'upstream-non-2xx', 'upstream-redirect'].includes(error?.message)) return error.message;
  if (error?.message === 'upstream-fetch-failed') return 'fetch-failed';
  if (error?.name === 'SyntaxError') return 'invalid-json';
  return 'upstream-error';
}

function cacheRequest(key) {
  return new Request(`${INTERNAL_CACHE_ORIGIN}/${encodeURIComponent(key)}`);
}

async function cacheRead(cacheStore, cacheApi, key) {
  if (cacheStore?.has(key)) return cacheStore.get(key);
  if (!cacheApi) return null;
  try {
    const response = await cacheApi.match(cacheRequest(key));
    if (!response) return null;
    const fetchedAt = Number(response.headers.get('x-ticketly-fetched-ms'));
    if (!Number.isFinite(fetchedAt)) return null;
    return { data: await response.json(), fetchedAt };
  } catch { return null; }
}

async function cacheWrite(cacheStore, cacheApi, key, record) {
  cacheStore?.set(key, record);
  if (!cacheApi) return;
  try {
    await cacheApi.put(cacheRequest(key), new Response(JSON.stringify(record.data), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${Math.floor(MAX_STALE_MS / 1000)}`, 'x-ticketly-fetched-ms': String(record.fetchedAt) },
    }));
  } catch { /* The request can still be served when the per-datacenter cache is unavailable. */ }
}

async function readBoundedJson(response, maxBytes) {
  if (!/^application\/json\b/i.test(response.headers?.get?.('content-type') || '')) throw new Error('invalid-content-type');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error('response-too-large');
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error('response-too-large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function createSalesRateLimiter({ limit = 60, windowMs = 60_000, maxClients = 5_000 } = {}) {
  const buckets = new Map();
  return (clientId, now = Date.now()) => {
    for (const [key, bucket] of buckets) if (now - bucket.startedAt >= windowMs) buckets.delete(key);
    if (!buckets.has(clientId) && buckets.size >= maxClients) buckets.delete(buckets.keys().next().value);
    let bucket = buckets.get(clientId);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(clientId, bucket);
    }
    if (bucket.count >= limit) return { allowed: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - bucket.startedAt)) / 1000)) };
    bucket.count += 1;
    return { allowed: true, retryAfter: 0 };
  };
}

const defaultRateLimiter = createSalesRateLimiter();

export async function proxySalesRequest(context, deps = {}) {
  const request = context?.request;
  const slug = context?.params?.slug;
  const resource = context?.params?.resource;
  if (!request || request.method !== 'GET') return responseJson({ error: '僅支援唯讀查詢。' }, 405, { allow: 'GET' });
  const event = Object.hasOwn(SALES_EVENTS, slug) ? SALES_EVENTS[slug] : null;
  const definition = event && Object.hasOwn(event.resources, resource) ? event.resources[resource] : null;
  if (!event || !definition) return responseJson({ error: '找不到這筆官方販售資料。' }, 404);
  let incoming;
  try { incoming = new URL(request.url); } catch { return responseJson({ error: '查詢格式不正確。' }, 400); }
  if (incoming.pathname !== `/api/sales/${slug}/${resource}`) return responseJson({ error: '找不到這筆官方販售資料。' }, 404);
  if (!queryIsAllowed(incoming, resource, event)) return responseJson({ error: '查詢參數不受支援。' }, 400);

  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const rateResult = (deps.rateLimiter || defaultRateLimiter)(ip, now);
  if (rateResult === false || rateResult?.allowed === false) {
    const retryAfter = Math.max(1, Number(rateResult?.retryAfter) || 60);
    return responseJson({ error: '查詢次數過多，請稍後再試。' }, 429, { 'retry-after': String(retryAfter) });
  }

  const key = `${slug}:${resource}`;
  const cacheApi = deps.cacheApi === false ? null : (deps.cacheApi || globalThis.caches?.default || null);
  const cached = await cacheRead(deps.cacheStore, cacheApi, key);
  if (cached && now - cached.fetchedAt < FRESH_MS) {
    return responseJson(cached.data, 200, { 'cache-control': 'public, max-age=60', 'x-ticketly-fetched-at': new Date(cached.fetchedAt).toISOString() });
  }

  const upstream = `${SALES_API_ORIGIN}${event.apiPath}/${definition.path}${definition.query}`;
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  try {
    const timeoutMs = Math.max(1, Math.min(Number(deps.timeoutMs) || 8_000, 30_000));
    const fetchImpl = deps.fetchImpl || globalThis.fetch;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    if (typeof fetchImpl !== 'function') throw new Error('fetch-unavailable');
    const upstreamFetch = Promise.resolve().then(() => fetchImpl(upstream, {
      method: 'GET',
      headers: { Accept: 'application/json', Origin: SALES_API_ORIGIN_HEADER, 'User-Agent': 'Ticketly-public-availability-readonly/1.0' },
      redirect: 'manual', signal: controller.signal,
    })).catch(() => { throw new Error('upstream-fetch-failed'); });
    const upstreamResponse = await Promise.race([upstreamFetch, timeout]);
    if (upstreamResponse?.status >= 300 && upstreamResponse.status < 400) throw new Error('upstream-redirect');
    if (!upstreamResponse?.ok) {
      const status = Number.isInteger(upstreamResponse?.status) ? upstreamResponse.status : 0;
      throw new Error(status >= 500 && status < 600 ? 'upstream-5xx'
        : status >= 400 && status < 500 ? 'upstream-4xx' : 'upstream-non-2xx');
    }
    const raw = await readBoundedJson(upstreamResponse, deps.maxResponseBytes || MAX_RESPONSE_BYTES);
    const data = sanitizeResource(resource, raw);
    const record = { data, fetchedAt: now };
    await cacheWrite(deps.cacheStore, cacheApi, key, record);
    return responseJson(data, 200, { 'cache-control': 'public, max-age=60', 'x-ticketly-fetched-at': new Date(now).toISOString() });
  } catch (error) {
    if (cached && now - cached.fetchedAt <= MAX_STALE_MS) {
      return responseJson(cached.data, 200, {
        'cache-control': 'public, max-age=30', 'x-ticketly-stale': 'true',
        'x-ticketly-fetched-at': new Date(cached.fetchedAt).toISOString(),
      });
    }
    const errorCode = proxyErrorCode(error, timedOut);
    const message = ['invalid-shape', 'invalid-content-type', 'response-too-large', 'invalid-json'].includes(errorCode)
      ? '官方販售資料格式不正確。'
      : errorCode === 'timeout' ? '官方資料連線逾時。'
        : errorCode === 'upstream-redirect' ? '官方販售資料端點意外重新導向，已安全拒絕。'
          : '目前無法連線至官方販售資料。';
    return responseJson({ error: message }, 502, { 'x-ticketly-error-code': errorCode });
  } finally {
    clearTimeout(timer);
  }
}
