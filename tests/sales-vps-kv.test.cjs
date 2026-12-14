'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const data = Object.fromEntries(['members', 'places', 'membersecs', 'entmasters'].map(name => [
  name, JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/sales', name + '.json'), 'utf8')),
]));
const publication = { schemaVersion: 1, slug: 'akb48-69th', fetchedAt: '2026-10-21T05:43:08.814Z', data };
const current = Date.parse('2026-10-21T05:45:00Z');
const asset = async () => new Response(JSON.stringify(publication), { status: 200 });
const context = kv => ({
  request: new Request('https://seigan.pages.dev/api/sales/akb48-69th/membersecs'),
  params: { slug: 'akb48-69th', resource: 'membersecs' },
  env: { SALES_SNAPSHOT_KV: kv, ASSETS: { fetch: asset } },
});
const opts = () => ({ isolateStore: new Map(), now: () => current, rateLimiter: () => ({allowed:true}) });
test('KV publication is served from same-origin without calling assets', async () => {
  const { proxyPublishedSalesRequest } = await import('../src/sales/published-proxy.mjs');
  let reads = 0;
  const ctx = context({get: async (key, type) => {
    assert.equal(key, 'sales:v1:akb48-69th');
    assert.equal(type, 'text');
    reads++;
    return JSON.stringify(publication);
  }});
  ctx.env.ASSETS.fetch = async () => { throw Error('unexpected asset lookup'); };
  const res = await proxyPublishedSalesRequest(ctx, opts());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-ticketly-snapshot-source'), 'vps-sqlite-kv');
  assert.equal(res.headers.get('x-ticketly-fetched-at'), publication.fetchedAt);
  assert.equal((await res.json()).length, data.membersecs.length);
  assert.equal(reads, 1);
});
test('missing, corrupt, invalid or unavailable KV falls back to static publication', async () => {
  const { proxyPublishedSalesRequest } = await import('../src/sales/published-proxy.mjs');
  const variants = [
    async () => null,
    async () => '{',
    async () => { throw Error('unavailable'); },
    async () => JSON.stringify({ ...publication, data: {...data, membersecs: []} }),
    async () => JSON.stringify({ ...publication, fetchedAt: '2099-01-01T00:00:00Z' }),
  ];
  for (const get of variants) {
    let fallback = 0;
    const ctx = context({ get });
    ctx.env.ASSETS.fetch = async () => { fallback++; return asset(); };
    const res = await proxyPublishedSalesRequest(ctx, opts());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-ticketly-snapshot-source'), 'scheduled-publication');
    assert.equal(fallback, 1);
  }
});
test('dedicated SQLite persists one validated public snapshot and rejects regression', async () => {
  const { openPublicSalesDb } = await import('../src/deploy/sales/sqlite-publication.mjs');
  const { validateSalesPublication } = await import('../src/sales/published-proxy.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seigan-sales-'));
  const filename = path.join(dir, 'public-sales.sqlite');
  try {
    const db = openPublicSalesDb(filename);
    assert.equal(db.current(), null);
    db.save(publication, current);
    assert.deepEqual(db.current(), validateSalesPublication(publication, 'akb48-69th', current));
    assert.throws(() => db.save({...publication, fetchedAt: '2026-10-20T05:43:08.814Z'}, current), /older/i);
    assert.throws(() => db.save({...publication, data: {...data, membersecs: []}}, current), /empty/i);
    db.close();
    const reopened = openPublicSalesDb(filename);
    assert.deepEqual(reopened.current(), validateSalesPublication(publication, 'akb48-69th', current));
    reopened.close();
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});
test('KV publisher uploads one validated public snapshot and rejects failed writes', async () => {
  const {publishPublicSalesToKv, SALES_KV_KEY} = await import('../src/deploy/sales/sqlite-publication.mjs');
  const auth = 'placeholder-for-local-test-12345';
  const settings = {accountId:'a'.repeat(32), namespaceId:'b'.repeat(32), apiToken:auth};
  let writes = 0;
  const result = await publishPublicSalesToKv(publication, {
    ...settings, fetchImpl: async (url, options) => {
      assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/'));
      if (options.method === 'GET') return new Response('', { status:404 });
      writes++;
      assert.ok(decodeURIComponent(url).endsWith('/values/' + SALES_KV_KEY));
      assert.equal(options.method, 'PUT');
      assert.equal(JSON.parse(options.body).data.membersecs.length, publication.data.membersecs.length);
      assert.ok(!options.body.includes(auth));
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    },
  });
  assert.equal(result.fetchedAt, publication.fetchedAt);
  assert.equal(writes, 1);
  await assert.rejects(publishPublicSalesToKv(publication, {
    ...settings, fetchImpl: async (_, options) => options.method === 'GET'
      ? new Response('', {status:404})
      : new Response(JSON.stringify({ success:false }), { status:200 }),
  }), /write-rejected/);
});
test('publisher refuses to overwrite a newer Cloudflare KV snapshot', async () => {
  const {publishPublicSalesToKv} = await import('../src/deploy/sales/sqlite-publication.mjs');
  let wrote = false;
  const newer = {...publication, fetchedAt:'2026-10-21T06:30:00.000Z'};
  await assert.rejects(publishPublicSalesToKv(publication, {
    accountId:'a'.repeat(32), namespaceId:'b'.repeat(32),
    apiToken:'placeholder-for-local-test-12345',
    fetchImpl: async (_, options) => {
      if (options.method === 'GET') return new Response(JSON.stringify(newer), {status:200});
      wrote = true; return new Response(JSON.stringify({success:true}), {status:200});
    },
  }), /newer-publication/);
  assert.equal(wrote, false);
});
test('Cloudflare transient network errors are retried without repeating the four official GETs', async () => {
  const { fetchCloudflareWithRetry } = await import('../src/deploy/sales/sqlite-publication.mjs');
  let attempts = 0, sleeps = [];
  const result = await fetchCloudflareWithRetry('https://api.cloudflare.com', {method:'PUT'}, async () => {
    attempts++;
    if (attempts === 1) throw new TypeError('fetch failed');
    if (attempts === 2) return new Response('server busy', {status:503});
    return new Response('{}',{status:200});
  }, {pause:async n=>sleeps.push(n)});
  assert.equal(result.status, 200);
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps,[400,800]);
});
test('Cloudflare rejects permanent authentication errors without retrying', async () => {
  const { fetchCloudflareWithRetry } = await import('../src/deploy/sales/sqlite-publication.mjs');
  let attempts=0;
  const res=await fetchCloudflareWithRetry('https://api.cloudflare.com',{method:'GET'}, async()=>{
    attempts++; return new Response('forbidden',{status:403});
  });
  assert.equal(res.status,403);
  assert.equal(attempts,1);
});

test('KV network error preserves only safe cause codes, not messages or credentials', async () => {
  const {fetchCloudflareWithRetry} = await import('../src/deploy/sales/sqlite-publication.mjs');
  let calls=0;
  await assert.rejects(fetchCloudflareWithRetry('https://api.cloudflare.com', {method:'GET'},
    async () => {
      calls++;
      const error=new TypeError('fetch failed private-token-value');
      error.cause={code:'UND_ERR_CONNECT_TIMEOUT'};
      throw error;
    },{pause:async()=>{}}), /^Error: cloudflare-kv-network-get-UND_ERR_CONNECT_TIMEOUT$/);
  assert.equal(calls,3);
});
