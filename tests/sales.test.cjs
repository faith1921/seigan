'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fixtureDirectory = path.join(__dirname, 'fixtures', 'sales');
const fixtures = Object.fromEntries(['members', 'places', 'membersecs', 'entmasters'].map(name => [
  name,
  JSON.parse(fs.readFileSync(path.join(fixtureDirectory, `${name}.json`), 'utf8')),
]));

let sales = {};
let proxy = {};
let salesModel = {};
test.before(async () => {
  sales = await import('../src/sales/adapter.mjs').catch(() => ({}));
  proxy = await import('../src/sales/proxy.mjs').catch(() => ({}));
  salesModel = await import('../src/ui/sales-model.mjs').catch(() => ({}));
});

function fixtureFetch(overrides = {}, calls = []) {
  return async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const resource = new URL(String(url), 'https://ticketly.test').pathname.split('/').pop();
    if (overrides[resource] instanceof Error) throw overrides[resource];
    const payload = Object.hasOwn(overrides, resource) ? overrides[resource] : fixtures[resource];
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

function proxyContext({ resource = 'membersecs', query = '', method = 'GET', ip = '198.51.100.20' } = {}) {
  const request = new Request(`https://ticketly.test/api/sales/akb48-69th/${resource}${query}`, {
    method,
    headers: { 'CF-Connecting-IP': ip, Cookie: 'private-ticket-session', Authorization: 'Bearer private-ticket-token' },
  });
  return { request, params: { slug: 'akb48-69th', resource } };
}

test('adapter fetches only the supported same-origin resources and joins safe availability rows', async () => {
  assert.equal(typeof sales.getSalesSnapshot, 'function', 'official sales adapter must be available');
  const calls = [];
  const result = await sales.getSalesSnapshot('akb48-69th', fixtureFetch({}, calls), () => Date.parse('2026-10-14T12:00:00Z'), { cache: new Map() });
  assert.equal(result.status, 'fresh');
  assert.equal(result.data.members.length, 2);
  assert.equal(result.data.places.length, 2);
  assert.equal(result.data.membersecs.length, 4);
  assert.equal(result.data.entmasters[0].entry_end_date, '2026-10-15 13:00:00');
  assert.deepEqual(calls.map(call => new URL(call.url, 'https://ticketly.test').pathname).sort(), [
    '/api/sales/akb48-69th/entmasters', '/api/sales/akb48-69th/members',
    '/api/sales/akb48-69th/membersecs', '/api/sales/akb48-69th/places',
  ]);
  assert.ok(calls.every(call => call.options.method === 'GET' && call.options.credentials === 'omit' && !call.options.body));
  assert.ok(calls.every(call => !new URL(call.url, 'https://ticketly.test').searchParams.has('ticket')));
  const queryByResource = Object.fromEntries(calls.map(call => [new URL(call.url, 'https://ticketly.test').pathname.split('/').pop(), new URL(call.url, 'https://ticketly.test').search]));
  assert.deepEqual(queryByResource, { members: '', places: '?with=sections', membersecs: '', entmasters: '?state=open' });

  const rows = sales.mapSalesRows(result);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(row => row.status), ['available', 'remaining_few', 'sold_out', 'unknown']);
  assert.equal(rows[0].date, '2026-12-26');
  assert.equal(rows[0].venue, '線上お話し會');
  assert.equal(rows[0].memberName, '測試成員甲');
  assert.equal(rows[0].sectionName, '第1部');
  assert.equal(rows[0].memberId, '101');
  assert.equal(rows[0].placeId, '501');
  assert.equal(rows[0].sectionNumber, 1);
  assert.equal(rows[0].privilege, '通常');
  assert.equal(rows[0].placeId, '501');
  assert.equal(rows[0].startTime, '10:00');
  assert.equal(Object.hasOwn(rows[0], 'remainingCount'), false, 'API does not publish a remaining ticket count');
});

test('sales rows whose place is no longer published are dropped, not shown as a dateless group', () => {
  const data = structuredClone(fixtures);
  data.membersecs = [...data.membersecs, { id: 99901, member_id: 101, place_id: 599, section: 1, privilege: '通常', soldout_flg: 0, remaining_few: 0 }];
  const rows = sales.mapSalesRows({ data });
  assert.equal(rows.length, 4, 'the orphan slot adds no row');
  assert.ok(rows.every(row => row.placeId !== '599' && row.date !== ''), 'no row lacks a published place/date');
});

test('sales view model groups date then member then section while preserving product rows', () => {
  assert.equal(typeof salesModel.buildSalesGroups, 'function', 'sales groups must be available');
  assert.equal(typeof salesModel.summarizeSalesRows, 'function', 'sales summary must be available');
  assert.equal(typeof salesModel.getSalesFilterOptions, 'function', 'sales filter options must be available');
  const rows = [
    { id: '9002', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第2部', sectionNumber: 2, status: 'remaining_few' },
    { id: '9001', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第1部', sectionNumber: 1, status: 'available' },
    { id: '9003', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第10部', sectionNumber: 10, status: 'available' },
    { id: '9004', date: '2026-12-26', venue: '線上お話し會', privilege: '2ショット', memberId: '101', memberName: '彩希', sectionName: '第1部', sectionNumber: 1, status: 'sold_out' },
    { id: '9005', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '102', memberName: '愛', sectionName: '第1部', sectionNumber: 1, status: 'available' },
    { id: '9006', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '103', memberName: '彩希', sectionName: '第3部', sectionNumber: 3, status: 'unknown' },
    { id: '9007', date: '2027-01-02', venue: '東京ビッグサイト', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第1部', sectionNumber: 1, status: 'unknown' },
  ];
  const original = JSON.stringify(rows);
  const groups = salesModel.buildSalesGroups(rows);
  assert.deepEqual(groups.map(group => [group.date, group.venue, group.totalParts, group.memberCount]), [
    ['2026-12-26', '線上お話し會', 5, 3],
    ['2027-01-02', '東京ビッグサイト', 1, 1],
  ]);
  assert.deepEqual(groups[0].members.map(member => [member.id, member.name]), [
    ['102', '愛'], ['101', '彩希'], ['103', '彩希'],
  ], 'members stay distinct by API ID and sort by name');
  const aster = groups[0].members.find(member => member.id === '101');
  assert.deepEqual(aster.parts.map(part => part.sectionNumber), [1, 2, 10], 'sections sort numerically');
  assert.deepEqual(aster.parts[0].items.map(item => [item.privilege, item.status]), [
    ['2ショット', 'sold_out'], ['通常', 'available'],
  ], 'two products in the same section remain independent status rows');
  assert.deepEqual(salesModel.summarizeSalesRows(rows), {
    total: 7, available: 3, remaining_few: 1, sold_out: 1, unknown: 2,
  });
  assert.deepEqual(salesModel.getSalesFilterOptions(rows), {
    dates: ['2026-12-26', '2027-01-02'],
    venues: ['線上お話し會', '東京ビッグサイト'],
    sections: ['第1部', '第2部', '第3部', '第10部'],
    members: [
      { id: '102', name: '愛', memberRank: undefined, teamRank: undefined, collective: false },
      { id: '101', name: '彩希', memberRank: undefined, teamRank: undefined, collective: false },
      { id: '103', name: '彩希', memberRank: undefined, teamRank: undefined, collective: false },
    ],
  });
  assert.equal(JSON.stringify(rows), original, 'view model must not mutate API-derived rows');
  assert.equal(rows.some(row => Object.hasOwn(row, 'remainingCount')), false,
    'the view model must not invent ticket quantities');
});

test('sales filters and sort order stay scoped to date, venue, and member groups', () => {
  assert.equal(typeof salesModel.buildSalesGroups, 'function', 'sales groups must be available');
  const rows = [
    { id: '9002', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第2部', sectionNumber: 2, status: 'remaining_few' },
    { id: '9001', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第1部', sectionNumber: 1, status: 'available' },
    { id: '9003', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第10部', sectionNumber: 10, status: 'available' },
    { id: '9004', date: '2026-12-26', venue: '線上お話し會', privilege: '2ショット', memberId: '101', memberName: '彩希', sectionName: '第1部', sectionNumber: 1, status: 'sold_out' },
    { id: '9005', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '102', memberName: '愛', sectionName: '第1部', sectionNumber: 1, status: 'available' },
    { id: '9006', date: '2026-12-26', venue: '線上お話し會', privilege: '通常', memberId: '103', memberName: '彩希', sectionName: '第3部', sectionNumber: 3, status: 'unknown' },
    { id: '9007', date: '2027-01-02', venue: '東京ビッグサイト', privilege: '通常', memberId: '101', memberName: '彩希', sectionName: '第1部', sectionNumber: 1, status: 'unknown' },
  ];
  const filtered = salesModel.buildSalesGroups(rows, {
    date: '2026-12-26', venue: '線上お話し會', memberIds: ['101'], section: '第10部', status: 'available',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].totalParts, 1);
  assert.deepEqual(filtered[0].members.flatMap(member => member.parts.flatMap(part => part.items.map(item => item.id))), ['9003']);

  const multipleStatuses = salesModel.buildSalesGroups(rows, { status: 'available,remaining_few' });
  const shown = multipleStatuses.flatMap(group => group.members.flatMap(member =>
    member.parts.flatMap(part => part.items.map(item => item.id))));
  assert.deepEqual(shown.slice().sort(), ['9001','9002','9003','9005'],
    'multi-select is OR: show available plus few, never sold out or unknown');
  const byMemberStatus = salesModel.buildSalesBrowseSummaries(rows, { status: 'available,remaining_few' }, 'date-asc', 'member');
  assert.equal(byMemberStatus.reduce((total, member) => total + member.rows.length, 0), 4,
    'member browsing must apply the same combined status filter');
  assert.equal(salesModel.buildSalesGroups(rows,{status:'sold_out'})[0].members.reduce((n,m)=>n+m.itemCount,0),1,
    'a one-status selection still works');
  assert.equal(salesModel.buildSalesGroups(rows,{status:'all'}).reduce((n,g)=>n+g.members.reduce((m,x)=>m+x.itemCount,0),0),7,
    'all statuses resets the combined filter');

  const sectionSorted = salesModel.buildSalesGroups(rows, {}, 'section');
  const aster = sectionSorted[0].members.find(member => member.id === '101');
  assert.deepEqual(aster.parts.map(part => part.sectionNumber), [1, 2, 10], 'part order must be numeric');
  const availableSorted = salesModel.buildSalesGroups(rows, {}, 'available');
  assert.deepEqual(availableSorted[0].members.map(member => member.id), ['101', '102', '103'],
    'status sorting must change members only inside their date and venue group');
  const newest = salesModel.buildSalesGroups(rows, {}, 'date-desc');
  assert.deepEqual(newest.map(group => group.date), ['2027-01-02', '2026-12-26']);
  const empty = salesModel.buildSalesGroups(rows, { memberIds: [] });
  assert.equal(empty.length, 0);

  const distinctPlace = salesModel.buildSalesGroups([
    { ...rows[0], date: '2026-12-26', venue: '東京', placeId: 'place-a' },
    { ...rows[1], date: '2026-12-26', venue: '東京', placeId: 'place-b' },
  ]);
  assert.equal(distinctPlace.length, 2, 'different API place IDs must remain separate even when date and venue labels match');
});

test('availability flags accept official truthy forms and fail closed on missing or malformed values', () => {
  assert.equal(typeof sales.classifyAvailability, 'function', 'availability classification must be available');
  for (const value of [true, 1, '1', 'true']) {
    assert.equal(sales.classifyAvailability({ soldout_flg: value, remaining_few: 0 }), 'sold_out');
    assert.equal(sales.classifyAvailability({ soldout_flg: 0, remaining_few: value }), 'remaining_few');
  }
  for (const value of [false, 0, '0', 'false']) {
    assert.equal(sales.classifyAvailability({ soldout_flg: value, remaining_few: value }), 'available');
  }
  assert.equal(sales.classifyAvailability({ soldout_flg: 0 }), 'unknown');
  assert.equal(sales.classifyAvailability({ soldout_flg: 'yes', remaining_few: 0 }), 'unknown');
});

test('adapter preserves a recent successful snapshot as visibly stale after fetch failure', async () => {
  assert.equal(typeof sales.getSalesSnapshot, 'function', 'official sales adapter must be available');
  const cache = new Map();
  let now = Date.parse('2026-10-14T12:00:00Z');
  const first = await sales.getSalesSnapshot('akb48-69th', fixtureFetch(), () => now, { cache });
  now += 120_000;
  const failed = await sales.getSalesSnapshot('akb48-69th', fixtureFetch({ members: new Error('network down') }), () => now, { cache });
  assert.equal(first.status, 'fresh');
  assert.equal(failed.status, 'stale');
  assert.equal(failed.stale, true);
  assert.equal(failed.fetchedAt, first.fetchedAt);
  assert.equal(failed.data.membersecs.length, 4);
  assert.match(failed.error, /暫存|更新/);
});

test('adapter reports malformed responses and timeouts without inventing availability', async () => {
  assert.equal(typeof sales.getSalesSnapshot, 'function', 'official sales adapter must be available');
  const invalid = await sales.getSalesSnapshot('akb48-69th', fixtureFetch({ members: [{ member_id: 1 }] }),
    () => Date.parse('2026-10-14T12:00:00Z'), { cache: new Map(), timeoutMs: 100 });
  assert.equal(invalid.status, 'unavailable');
  assert.match(invalid.error, /格式|取得/);

  const slowFetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const timeout = await sales.getSalesSnapshot('akb48-69th', slowFetch,
    () => Date.parse('2026-10-14T12:00:00Z'), { cache: new Map(), timeoutMs: 10 });
  assert.equal(timeout.status, 'unavailable');
  assert.match(timeout.error, /逾時|取得/);
});

test('adapter rejects unsupported single slugs before sending requests', async () => {
  assert.equal(typeof sales.getSalesSnapshot, 'function', 'official sales adapter must be available');
  let calls = 0;
  const result = await sales.getSalesSnapshot('../private', async () => { calls += 1; }, Date.now, { cache: new Map() });
  assert.equal(result.status, 'unavailable');
  assert.equal(calls, 0);
});

test('Pages proxy uses only fixed official endpoints and does not forward browser credentials', async () => {
  assert.equal(typeof proxy.proxySalesRequest, 'function', 'read-only sales proxy must be available');
  const calls = [];
  const response = await proxy.proxySalesRequest(proxyContext(), {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(fixtures.membersecs), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    cacheStore: new Map(),
    rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
    now: () => Date.parse('2026-10-14T12:00:00Z'),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.length, 4);
  assert.equal(calls[0].url, 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/membersecs');
  assert.equal(calls[0].init.headers.Origin, 'https://official-cd.akb48.co.jp');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  assert.equal(calls[0].init.headers.Cookie, undefined);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
});

test('Pages proxy rejects redirects without following or exposing their destination', async () => {
  const calls = [];
  const response = await proxy.proxySalesRequest(proxyContext({ resource: 'members' }), {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), redirect: init.redirect });
      return new Response(null, { status: 302, headers: { location: 'https://unexpected.example/private-path' } });
    },
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
  });
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('x-ticketly-error-code'), 'upstream-redirect');
  assert.deepEqual(calls, [{
    url: 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/members', redirect: 'manual',
  }]);
  assert.doesNotMatch(await response.text(), /unexpected\.example|private-path/);
});

test('Pages proxy rejects invalid methods, slugs, resources, and arbitrary queries before upstream fetch', async () => {
  assert.equal(typeof proxy.proxySalesRequest, 'function', 'read-only sales proxy must be available');
  let calls = 0;
  const deps = { fetchImpl: async () => { calls += 1; return new Response('[]'); }, cacheStore: new Map() };
  assert.equal((await proxy.proxySalesRequest(proxyContext({ method: 'POST' }), deps)).status, 405);
  assert.equal((await proxy.proxySalesRequest({ ...proxyContext(), params: { slug: 'bad/slug', resource: 'members' } }, deps)).status, 404);
  assert.equal((await proxy.proxySalesRequest({ ...proxyContext(), params: { slug: 'akb48-69th', resource: 'anything' } }, deps)).status, 404);
  assert.equal((await proxy.proxySalesRequest(proxyContext({ resource: 'constructor' }), deps)).status, 404,
    'prototype properties must not bypass the supported resource allowlist');
  assert.equal((await proxy.proxySalesRequest(proxyContext({ resource: '__proto__' }), deps)).status, 404,
    'prototype accessor properties must not bypass the supported resource allowlist');
  assert.equal((await proxy.proxySalesRequest({ ...proxyContext(), params: { slug: 'akb48-69th', resource: 'places' } }, deps)).status, 404,
    'route path and dynamic params must agree');
  assert.equal((await proxy.proxySalesRequest(proxyContext({ resource: 'places', query: '?with=sections&extra=1' }), deps)).status, 400);
  assert.equal(calls, 0);
});

test('Pages proxy permits only fixed resource queries, limits callers, and serves a stale cache on upstream failure', async () => {
  assert.equal(typeof proxy.proxySalesRequest, 'function', 'read-only sales proxy must be available');
  const calls = [];
  const fixedCache = new Map();
  const limiter = proxy.createSalesRateLimiter({ limit: 1, windowMs: 60_000 });
  const first = await proxy.proxySalesRequest(proxyContext({ resource: 'places', query: '?with=sections', ip: '198.51.100.22' }), {
    fetchImpl: async url => { calls.push(String(url)); return new Response(JSON.stringify(fixtures.places), { headers: { 'content-type': 'application/json' } }); },
    cacheStore: fixedCache, rateLimiter: limiter, now: () => 100_000,
  });
  assert.equal(first.status, 200);
  assert.equal(calls[0], 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/places?with=sections');

  const blocked = await proxy.proxySalesRequest(proxyContext({ resource: 'places', query: '?with=sections', ip: '198.51.100.22' }), {
    fetchImpl: async () => { calls.push('unexpected'); return new Response('[]'); },
    cacheStore: fixedCache, rateLimiter: limiter, now: () => 110_000,
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);

  const staleLimiter = proxy.createSalesRateLimiter({ limit: 10, windowMs: 60_000 });
  const failed = await proxy.proxySalesRequest(proxyContext({ resource: 'places', query: '?with=sections', ip: '198.51.100.23' }), {
    fetchImpl: async () => { throw new Error('upstream unavailable'); },
    cacheStore: fixedCache, rateLimiter: staleLimiter, now: () => 160_000,
  });
  assert.equal(failed.status, 200);
  assert.equal(failed.headers.get('x-ticketly-stale'), 'true');
  assert.equal(failed.headers.has('x-ticketly-error-code'), false);
  assert.equal((await failed.json()).length, 2);
});

test('Pages proxy validates bounded JSON shapes and does not echo upstream error bodies', async () => {
  assert.equal(typeof proxy.proxySalesRequest, 'function', 'read-only sales proxy must be available');
  const malformed = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.24' }), {
    fetchImpl: async () => new Response(JSON.stringify([{ member_id: 1 }]), { headers: { 'content-type': 'application/json' } }),
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
  });
  assert.equal(malformed.status, 502);
  assert.equal(malformed.headers.get('x-ticketly-error-code'), 'invalid-shape');
  assert.doesNotMatch(await malformed.text(), /private-ticket|member_id/);

  const upstreamError = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.25' }), {
    fetchImpl: async () => new Response('private upstream debug text', { status: 503, headers: { 'content-type': 'text/plain' } }),
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
  });
  assert.equal(upstreamError.status, 502);
  assert.equal(upstreamError.headers.get('x-ticketly-error-code'), 'upstream-5xx');
  assert.doesNotMatch(await upstreamError.text(), /private upstream debug text/);

  const fetchFailure = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.28' }), {
    fetchImpl: async () => { throw new TypeError('private transport detail'); },
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
  });
  assert.equal(fetchFailure.status, 502);
  assert.equal(fetchFailure.headers.get('x-ticketly-error-code'), 'fetch-failed');
  assert.doesNotMatch(await fetchFailure.text(), /private transport detail/);

  const responseFailure = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.29' }), {
    fetchImpl: async () => ({ ok: true, headers: { get: () => 'application/json' }, body: { getReader() { throw new TypeError('private parser detail'); } } }),
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
  });
  assert.equal(responseFailure.status, 502);
  assert.equal(responseFailure.headers.get('x-ticketly-error-code'), 'upstream-error');
  assert.doesNotMatch(await responseFailure.text(), /private parser detail/);

  const invalidJson = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.30' }), {
    fetchImpl: async () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }),
  });
  assert.equal(invalidJson.status, 502);
  assert.equal(invalidJson.headers.get('x-ticketly-error-code'), 'invalid-json');
  assert.match((await invalidJson.json()).error, /格式/);

  const oversized = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.26' }), {
    fetchImpl: async () => new Response(' '.repeat(2 * 1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }),
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }), maxResponseBytes: 64,
  });
  assert.equal(oversized.status, 502);
  assert.equal(oversized.headers.get('x-ticketly-error-code'), 'response-too-large');
  assert.match((await oversized.json()).error, /格式/);

  const timedOut = await proxy.proxySalesRequest(proxyContext({ resource: 'members', ip: '198.51.100.27' }), {
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
    cacheStore: new Map(), rateLimiter: proxy.createSalesRateLimiter({ limit: 10 }), timeoutMs: 5,
  });
  assert.equal(timedOut.status, 502);
  assert.equal(timedOut.headers.get('x-ticketly-error-code'), 'timeout');
  assert.match((await timedOut.json()).error, /逾時/);
});

test('member browsing inverts date groups without combining product statuses', async () => {
 const {buildSalesMemberGroups} = await import('../src/ui/sales-model.mjs');
 assert.equal(typeof buildSalesMemberGroups,'function');
 const rows = [
  {date:'2027-01-01',venue:'東京',memberId:'a',memberName:'A',sectionName:'第5部',sectionNumber:5,productName:'サインA',status:'available'},
  {date:'2027-01-01',venue:'東京',memberId:'a',memberName:'A',sectionName:'第5部',sectionNumber:5,productName:'サインB',status:'sold_out'},
  {date:'2027-01-02',venue:'東京',memberId:'a',memberName:'A',sectionName:'第3部',sectionNumber:3,productName:'通常',status:'remaining_few'},
 ];
 const groups = buildSalesMemberGroups(rows,{},'date-desc');
 assert.equal(groups.length,1); assert.equal(groups[0].name,'A');
 assert.deepEqual(groups[0].dates.map(row=>row.date),['2027-01-02','2027-01-01']);
 assert.deepEqual(groups[0].dates[1].member.parts[0].items.map(row=>row.status),['available','sold_out']);
});

test('member summary counts unique date/member/parts and preserves mixed product states', () => {
  assert.equal(typeof salesModel.summarizeSelectedMemberParts, 'function');
  const base = { date: '2027-04-11', venue: '東京', placeId: 'p1', memberId: 'm1', memberName: '測試成員' };
  const rows = [
    { ...base, sectionNumber: 1, sectionName: '第1部', privilege: 'A', status: 'sold_out' },
    { ...base, sectionNumber: 1, sectionName: '第1部', privilege: 'B', status: 'available' },
    { ...base, sectionNumber: 2, sectionName: '第2部', privilege: 'A', status: 'sold_out' },
    { ...base, sectionNumber: 3, sectionName: '第3部', privilege: 'A', status: 'remaining_few' },
    { ...base, sectionNumber: 4, sectionName: '第4部', privilege: 'A', status: 'available' },
    { ...base, memberId: 'm2', memberName: '其他成員', sectionNumber: 5, sectionName: '第5部', status: 'available' },
  ];
  const selected = salesModel.summarizeSelectedMemberParts(rows, { memberIds: new Set(['m1']) });
  assert.equal(selected.length, 1);
  assert.equal(selected[0].total, 4);
  assert.deepEqual(selected[0].counts, { available: 1, remaining_few: 1, sold_out: 1, mixed: 1, unknown: 0 });
  assert.deepEqual(salesModel.summarizeSelectedMemberParts(rows, { memberIds: new Set() }), []);
});

test('browser sales cache prevents repeated upstream reads and explicit refresh bypasses it', async () => {
  const calls = [];
  const fetchImpl = fixtureFetch({}, calls);
  let now = Date.parse('2026-10-14T12:00:00Z');
  await sales.getSalesSnapshot('akb48-69th', fetchImpl, () => now);
  const initially = calls.length;
  assert.equal(initially, 4);
  now += 5 * 60 * 1000;
  const reused = await sales.getSalesSnapshot('akb48-69th', fetchImpl, () => now);
  assert.equal(reused.fromCache, true);
  assert.equal(calls.length, initially);
  await sales.getSalesSnapshot('akb48-69th', fetchImpl, () => now, { force: true });
  assert.equal(calls.length, initially + 4);
});

test('official member rank beats Unicode name sorting and collective items come last', () => {
  const base = { date: '2027-04-11', venue: '東京', placeId: '1', sectionName: '第1部', sectionNumber: 1, status: 'available' };
  const rows = [
    { ...base, memberId: 'z', memberName: '佐藤', memberRank: 1 },
    { ...base, memberId: 'a', memberName: '伊藤', memberRank: 2 },
    { ...base, memberId: 'group', memberName: '22期研究生 全員', memberRank: 0, collective: true },
  ];
  const names = salesModel.buildSalesGroups(rows)[0].members.map(row => row.name);
  assert.deepEqual(names, ['佐藤', '伊藤', '22期研究生 全員']);
  assert.deepEqual(salesModel.getSalesFilterOptions(rows).members.map(row => row.name), names);
});

test('collapsed sales summaries match full grouping across filters and member view', () => {
  const rows = [
    { date: '2027-04-11', venue: '東京', placeId: 'p1', memberId: 'm1', memberName: 'A', sectionNumber: 1, sectionName: '第1部', status: 'sold_out' },
    { date: '2027-04-11', venue: '東京', placeId: 'p1', memberId: 'm1', memberName: 'A', sectionNumber: 1, sectionName: '第1部', status: 'available' },
    { date: '2027-04-11', venue: '東京', placeId: 'p1', memberId: 'm1', memberName: 'A', sectionNumber: 2, sectionName: '第2部', status: 'remaining_few' },
    { date: '2027-04-11', venue: '東京', placeId: 'p1', memberId: 'm2', memberName: 'B', sectionNumber: 1, sectionName: '第1部', status: 'available' },
    { date: '2027-04-11', venue: '東京', placeId: 'p2', memberId: 'm1', memberName: 'A', sectionNumber: 1, sectionName: '第1部', status: 'unknown' },
    { date: '2027-04-12', venue: '大阪', placeId: 'p3', memberId: 'm1', memberName: 'A', sectionNumber: 2, sectionName: '第2部', status: 'available' },
  ];
  for (const filters of [{}, { memberIds: new Set(['m1']) }, { status: 'available' }, { date: '2027-04-11', section: '第1部' }, { memberIds: new Set() }]) {
    for (const sort of ['date-asc', 'date-desc', 'member', 'available']) {
      const fast = salesModel.buildSalesBrowseSummaries(rows, filters, sort);
      const full = salesModel.buildSalesGroups(rows, filters, sort);
      assert.deepEqual(fast.map(group => [group.date, group.venue, group.placeId, group.memberCount, group.totalParts]),
        full.map(group => [group.date, group.venue, group.placeId, group.memberCount, group.totalParts]));
      for (const group of fast) {
        const expanded = salesModel.buildSalesGroups(group.rows, {}, sort);
        assert.equal(expanded.length, 1);
        assert.equal(expanded[0].totalParts, group.totalParts);
      }
      const byMember = salesModel.buildSalesBrowseSummaries(rows, filters, sort, 'member');
      const fullMembers = salesModel.buildSalesMemberGroups(rows, filters, sort);
      assert.deepEqual(byMember.map(group => [group.id, group.dateCount, group.totalParts]),
        fullMembers.map(group => [group.id, group.dates.length, group.totalParts]));
      for (const group of byMember) {
        const expanded = salesModel.buildSalesMemberGroups(group.rows, {}, sort);
        assert.equal(expanded.length, 1);
        assert.equal(expanded[0].id, group.id);
      }
    }
  }
});

test('large sales lists keep collapsed summaries independent of individual product DOM/grouping', () => {
  const rows = Array.from({ length: 3545 }, (_, index) => ({
    date: '2027-04-11', venue: '東京', placeId: 'p1',
    memberId: 'm1', memberName: 'A', sectionNumber: index + 1,
    sectionName: `第${index + 1}部`, status: 'available',
  }));
  const summaries = salesModel.buildSalesBrowseSummaries(rows);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].totalParts, 3545);
  assert.equal(summaries[0].memberCount, 1);
  assert.equal(summaries[0].rows.length, 3545);
  assert.equal(Object.hasOwn(summaries[0], 'members'), false,
    'full nested product tree should not be materialized before expansion');
});
