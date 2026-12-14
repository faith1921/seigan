import { SALES_EVENTS, SALES_RESOURCE_NAMES } from './config.mjs';
import { readPublic, writePublic } from '../storage/public-cache.mjs';

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_STALE_MS = 6 * 60 * 60 * 1000;
// Do not re-query unchanging official results on every view revisit. Manual refresh bypasses this.
const BROWSER_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
// A persisted snapshot is shown (marked stale, with its true fetch time) for at most a day after it was read.
const MAX_PERSISTED_AGE_MS = 24 * 60 * 60 * 1000;
const snapshotCache = new Map();

function timestamp(now) {
  const value = typeof now === 'function' ? now() : now;
  return Number.isFinite(value) ? value : Date.now();
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isId(value) {
  return (typeof value === 'string' && value.length > 0 && value.length <= 100)
    || (typeof value === 'number' && Number.isFinite(value));
}

function validArray(value, name) {
  if (!Array.isArray(value) || value.length > 15_000) throw new Error(`官方販售資料格式不正確：${name}`);
  return value;
}

function hasKeys(row, keys) {
  return isRecord(row) && keys.every(key => Object.hasOwn(row, key));
}

function validateResource(name, value) {
  const rows = validArray(value, name);
  if (name === 'members' && !rows.every(row => hasKeys(row, ['member_id', 'member_name'])
    && isId(row.member_id) && typeof row.member_name === 'string')) throw new Error('官方販售資料格式不正確：members');
  if (name === 'places' && !rows.every(row => hasKeys(row, ['place_id', 'date', 'place', 'sections'])
    && isId(row.place_id) && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && typeof row.place === 'string'
    && Array.isArray(row.sections))) throw new Error('官方販售資料格式不正確：places');
  if (name === 'membersecs' && !rows.every(row => hasKeys(row, ['id', 'member_id', 'place_id', 'section'])
    && isId(row.id) && isId(row.member_id) && isId(row.place_id) && isId(row.section))) {
    throw new Error('官方販售資料格式不正確：membersecs');
  }
  if (name === 'entmasters' && !rows.every(row => hasKeys(row, ['id', 'no'])
    && isId(row.id) && typeof row.no === 'string')) throw new Error('官方販售資料格式不正確：entmasters');
  return rows;
}

function truthyFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function falseyFlag(value) {
  return value === false || value === 0 || value === '0' || value === 'false';
}

export function classifyAvailability(row) {
  if (!isRecord(row) || !Object.hasOwn(row, 'soldout_flg') || !Object.hasOwn(row, 'remaining_few')) return 'unknown';
  const soldOut = truthyFlag(row.soldout_flg);
  const fewRemaining = truthyFlag(row.remaining_few);
  if ((!soldOut && !falseyFlag(row.soldout_flg)) || (!fewRemaining && !falseyFlag(row.remaining_few))) return 'unknown';
  if (soldOut) return 'sold_out';
  if (fewRemaining) return 'remaining_few';
  return 'available';
}

async function fetchJson(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('timeout'));
      }, timeoutMs);
    });
    const response = await Promise.race([fetchImpl(url, {
      method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' }, signal: controller.signal,
    }), timeout]);
    if (!response?.ok) throw new Error('http');
    const type = response.headers?.get?.('content-type') || '';
    if (!/^application\/json\b/i.test(type)) throw new Error('content-type');
    const data = await response.json();
    return { data, fetchedAt: response.headers?.get?.('x-ticketly-fetched-at'), stale: response.headers?.get?.('x-ticketly-stale') === 'true' };
  } finally {
    clearTimeout(timer);
  }
}

function fallbackSnapshot(cache, slug, now, error) {
  const prior = cache.get(slug);
  if (prior && now - prior.fetchedAt <= MAX_STALE_MS) {
    return { status: 'stale', stale: true, data: prior.data, fetchedAt: new Date(prior.fetchedAt).toISOString(), error: '官方資料暫時無法更新，以下是暫存資料。' };
  }
  return { status: 'unavailable', stale: false, data: null, fetchedAt: null, error: error === 'timeout' ? '連線逾時，請稍後重新整理。' : '目前無法取得官方販售資料，請稍後再試。' };
}

export async function getSalesSnapshot(slug, fetchImpl = globalThis.fetch, now = Date.now, options = {}) {
  const event = SALES_EVENTS[slug];
  if (!event || typeof fetchImpl !== 'function') {
    return { status: 'unavailable', stale: false, data: null, fetchedAt: null, error: '目前尚未支援這個單曲的販售資料。' };
  }
  const clock = timestamp(now);
  const cache = options.cache || snapshotCache;
  const previouslyRead = cache.get(slug);
  if (!options.force && !options.cache && previouslyRead?.status === 'fresh'
    && Number.isFinite(previouslyRead.readAt) && clock >= previouslyRead.readAt
    && clock - previouslyRead.readAt < BROWSER_REFRESH_INTERVAL_MS) {
    return { status: 'fresh', stale: false, data: previouslyRead.data,
      fetchedAt: new Date(previouslyRead.fetchedAt).toISOString(), error: '', fromCache: true };
  }
  const timeoutMs = Math.max(1, Math.min(Number(options.timeoutMs) || REQUEST_TIMEOUT_MS, 30_000));
  try {
    const responses = await Promise.all(SALES_RESOURCE_NAMES.map(async name => {
      const resource = event.resources[name];
      const url = `/api/sales/${encodeURIComponent(slug)}/${resource.path}${resource.query}`;
      const result = await fetchJson(fetchImpl, url, timeoutMs);
      return [name, validateResource(name, result.data), result];
    }));
    const data = Object.fromEntries(responses.map(([name, rows]) => [name, rows]));
    const responseTimes = responses.map(([, , result]) => {
      const parsed = Date.parse(result.fetchedAt || '');
      return Number.isFinite(parsed) ? parsed : clock;
    });
    const fetchedAtMs = Math.min(...responseTimes);
    const stale = responses.some(([, , result]) => result.stale);
    const snapshot = {
      status: stale ? 'stale' : 'fresh', stale, data,
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      error: stale ? '部分官方資料使用暫存內容，正在等待更新。' : '',
    };
    cache.set(slug, { data, fetchedAt: fetchedAtMs, readAt: clock, status: snapshot.status });
    // Keep the public snapshot across page loads (only for the shared default cache; a caller-supplied cache is a test).
    if (!options.cache && !stale) void persistSalesSnapshot(slug, { data, fetchedAt: fetchedAtMs, readAt: clock });
    return snapshot;
  } catch (error) {
    return fallbackSnapshot(cache, slug, clock, error?.message);
  }
}

export function mapSalesRows(snapshot) {
  if (!snapshot?.data) return [];
  const { members = [], places = [], membersecs = [] } = snapshot.data;
  const memberMap = new Map(members.map(member => [String(member.member_id), member]));
  const placeMap = new Map(places.map(place => [String(place.place_id), place]));
  const sectionMap = new Map(places.map(place => {
    const indexed = new Map();
    for (const section of place.sections || []) {
      const id = String(section.section);
      if (!indexed.has(id)) indexed.set(id, section);
    }
    return [String(place.place_id), indexed];
  }));
  return membersecs.flatMap((slot, index) => {
    const member = memberMap.get(String(slot.member_id));
    const place = placeMap.get(String(slot.place_id));
    // A slot whose place is no longer published belongs to a sale that has ended
    // (the official place list moves on to the next sale's dates). It is residue,
    // not an upcoming session: never surface it as a dateless group.
    if (!place) return [];
    const section = sectionMap.get(String(slot.place_id))?.get(String(slot.section));
    return [{
      id: String(slot.id ?? index),
      memberId: isId(slot.member_id) ? String(slot.member_id) : '',
      placeId: isId(slot.place_id) ? String(slot.place_id) : '',
      date: place.date || '',
      venue: place.place || '場地待確認',
      memberName: member?.member_name || '成員待確認',
      memberRank: Number.isFinite(Number(member?.member_rank)) && member?.member_rank != null ? Number(member.member_rank) : null,
      teamRank: Number.isFinite(Number(member?.team_rank)) && member?.team_rank != null ? Number(member.team_rank) : null,
      collective: /全員|全メンバー|全成员|グループ全体/.test(member?.member_name || ''),
      sectionName: section?.section_name || `${slot.section ?? '部別待確認'}部`,
      sectionNumber: Number.isSafeInteger(Number(slot.section)) && Number(slot.section) > 0
        ? Number(slot.section) : null,
      receptionTime: section?.reception_time || '',
      startTime: section?.start_time || '',
      endTime: section?.end_time || '',
      privilege: typeof slot.privilege === 'string' ? slot.privilege : '',
      status: classifyAvailability(slot),
    }];
  });
}

const PERSIST_KEY = slug => `sales:v1:${slug}`;

function persistSalesSnapshot(slug, entry) {
  return writePublic(PERSIST_KEY(slug), { schema: 1, slug, fetchedAt: entry.fetchedAt, readAt: entry.readAt, data: entry.data });
}

/**
 * The last good public sales snapshot for `slug`, from memory or from the persistent public cache, WITHOUT any network
 * request. The data is re-validated like a fresh response (a damaged or foreign entry is ignored). `status` is 'fresh'
 * while the snapshot is within the browser refresh window, otherwise 'stale' with its true fetch time; the caller
 * decides whether to revalidate silently. Returns null when nothing usable is cached.
 */
export async function readCachedSalesSnapshot(slug, { now = Date.now, cache = snapshotCache, persistent = true } = {}) {
  if (!SALES_EVENTS[slug]) return null;
  const clock = timestamp(now);
  let entry = cache.get(slug);
  if (!entry && persistent) {
    const stored = await readPublic(PERSIST_KEY(slug));
    try {
      if (stored && stored.schema === 1 && stored.slug === slug && Number.isFinite(stored.fetchedAt) && Number.isFinite(stored.readAt)
        && stored.fetchedAt <= clock && stored.readAt <= clock) {
        const data = {};
        for (const name of SALES_RESOURCE_NAMES) data[name] = validateResource(name, stored.data?.[name]);
        entry = { data, fetchedAt: stored.fetchedAt, readAt: stored.readAt, status: 'fresh' };
        if (!cache.has(slug)) cache.set(slug, entry);   // later getSalesSnapshot calls honour the same refresh window
      }
    } catch { entry = null; }
  }
  if (!entry || clock < entry.readAt || clock - entry.readAt > MAX_PERSISTED_AGE_MS) return null;
  const withinWindow = entry.status === 'fresh' && clock >= entry.readAt && clock - entry.readAt < BROWSER_REFRESH_INTERVAL_MS;
  return {
    status: withinWindow ? 'fresh' : 'stale', stale: !withinWindow, data: entry.data,
    fetchedAt: new Date(entry.fetchedAt).toISOString(),
    error: withinWindow ? '' : '以下是先前取得的資料，正在確認是否有更新。', fromCache: true, readAt: entry.readAt,
  };
}
