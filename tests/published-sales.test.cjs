'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fixtures = Object.fromEntries(['members','places','membersecs','entmasters'].map(k =>
  [k, JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','sales',k+'.json'),'utf8'))]));
const publication = {schemaVersion:1,slug:'akb48-69th',fetchedAt:'2026-10-14T08:30:00.000Z',data:fixtures};
function ctx(resource='members', query='') {
  return {request:new Request('https://seigan.pages.dev/api/sales/akb48-69th/'+resource+query, {
    headers:{'CF-Connecting-IP':'198.51.100.35',Cookie:'secret-cookie',Authorization:'Bearer secret'}}),
    params:{slug:'akb48-69th',resource}};
}

test('daily sales snapshot checks after noon deadlines and after 16:00 Taiwan round openings', async () => {
  const { scheduledSalesUpdate, OFFICIAL_SALES_UPDATE_SLOTS_JST, SCHEDULED_CRON_TO_JST,
    DAILY_SALES_CRON, SECOND_CHECK_CRON, AFTERNOON_SALES_CRON, AFTERNOON_VERIFY_CRON, FIRST_DAILY_SALES_DATE_JST, VERIFY_CRON } =
    await import('../src/sales/snapshot-schedule.mjs');
  assert.equal(DAILY_SALES_CRON, '30 4 * * *');
  assert.equal(SECOND_CHECK_CRON, '45 4 * * *');
  assert.equal(AFTERNOON_SALES_CRON, '10 8 * * *');
  assert.equal(AFTERNOON_VERIFY_CRON, '25 8 * * *');
  assert.equal(FIRST_DAILY_SALES_DATE_JST, '2026-10-20');
  assert.deepEqual(OFFICIAL_SALES_UPDATE_SLOTS_JST, {});
  assert.deepEqual(SCHEDULED_CRON_TO_JST, { '30 4 * * *':'13:30', '45 4 * * *':'13:45', '10 8 * * *':'17:10', '25 8 * * *':'17:25' });
  for (const [cron, utc, slot] of [
    [DAILY_SALES_CRON, '2026-10-20T04:30:00Z', '13:30'],
    [SECOND_CHECK_CRON, '2026-10-20T04:45:00Z', '13:45'],
    [AFTERNOON_SALES_CRON, '2026-10-20T08:10:00Z', '17:10'],
    [AFTERNOON_VERIFY_CRON, '2026-10-20T08:25:00Z', '17:25'],
  ]) {
    const due = new Date(utc);
    assert.deepEqual(scheduledSalesUpdate(due, cron),
      { date:'2026-10-20', slot, scheduledFor:due.toISOString() });
    assert.equal(scheduledSalesUpdate(new Date(due.getTime() - 1000),cron),null);
    assert.ok(scheduledSalesUpdate(new Date(due.getTime() + 89 * 60_000),cron));
    assert.equal(scheduledSalesUpdate(new Date(due.getTime() + 90 * 60_000 + 1000),cron),null);
    assert.equal(scheduledSalesUpdate(new Date('2026-10-15T04:45:00Z'),cron),null);
  }
  assert.equal(scheduledSalesUpdate(new Date('2026-10-20T04:30:00Z'),'15 4 * * *'),null);
  assert.equal(scheduledSalesUpdate(new Date('invalid'),DAILY_SALES_CRON),null);
  assert.equal(VERIFY_CRON,'40 9 * * *');
  const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/sales-snapshot-publish.yml'),'utf8');
  assert.match(workflow,/\n  schedule:\n    - cron: '30 4 \* \* \*'\n    - cron: '45 4 \* \* \*'/);
  assert.match(workflow,/- cron: '10 8 \* \* \*'/);
  assert.match(workflow,/- cron: '25 8 \* \* \*'/);
  assert.match(workflow,/\n  workflow_dispatch:/);
  assert.match(workflow,/github\.event_name == 'schedule'/);
  assert.match(workflow,/github\.event_name == 'workflow_dispatch'/);
  assert.match(workflow,/ref: main/);
  assert.doesNotMatch(workflow,/git pull --rebase/);
  const publisher=fs.readFileSync(path.join(__dirname,'../scripts/publish-sales-snapshot.mjs'),'utf8');
  assert.match(publisher,/taiwanDate === '2026-10-15'/);
});

test('the production Pages entry point calls published snapshot proxy, never vendor proxy', () => {
  const source=fs.readFileSync(path.join(__dirname,'../functions/api/sales/[slug]/[resource].js'),'utf8');
  assert.match(source,/proxyPublishedSalesRequest/);
  assert.doesNotMatch(source,/proxySalesRequest\(/);
});

const asset = (fn, calls) => ({ fetch: async request => { calls?.push({ url: request.url, headers: Object.fromEntries(request.headers) }); return fn(request); } });
const publicationAssets = calls => asset(async () => new Response(JSON.stringify(publication), { headers: { 'content-type': 'application/json' } }), calls);

test('one deployed snapshot supports 100 visitors with one asset read and no official or GitHub request', async () => {
  const {proxyPublishedSalesRequest}=await import('../src/sales/published-proxy.mjs');
  const calls=[];
  const realFetch=globalThis.fetch; let network=0;
  globalThis.fetch=async()=>{network++;throw Error('no network allowed');};
  try {
    const deps={isolateStore:new Map(),now:()=>Date.parse('2026-10-14T08:31:00Z'),rateLimiter:()=>({allowed:true}),assets:publicationAssets(calls)};
    for(let i=0;i<100;i++){
      const res=await proxyPublishedSalesRequest(ctx('membersecs'),deps);
      assert.equal(res.status,200);
      assert.equal(res.headers.get('x-ticketly-snapshot-source'),'scheduled-publication');
      assert.equal((await res.json()).length,fixtures.membersecs.length);
    }
  } finally { globalThis.fetch=realFetch; }
  assert.equal(network,0);
  assert.equal(calls.length,1);
  assert.equal(new URL(calls[0].url).pathname,'/snapshots/akb48-69th.json');
  assert.ok(!JSON.stringify(calls).includes('secret-cookie'));
  assert.ok(!JSON.stringify(calls).includes('Bearer secret'));
});

test('published proxy rejects forged parameters and malformed publications without any fallback', async () => {
  const {proxyPublishedSalesRequest}=await import('../src/sales/published-proxy.mjs');
  let calls=0;
  const deps={isolateStore:new Map(),rateLimiter:()=>({allowed:true}),now:()=>Date.parse('2026-10-14T08:31:00Z'),
    assets:asset(async()=>{calls++;return new Response(JSON.stringify({...publication,data:{members:[]}}));})};
  assert.equal((await proxyPublishedSalesRequest(ctx('places','?with=sections&junk=1'),deps)).status,400);
  assert.equal((await proxyPublishedSalesRequest(ctx('constructor'),deps)).status,404);
  assert.equal((await proxyPublishedSalesRequest(ctx('members'),deps)).status,503);
  assert.equal(calls,1);
});

test('scheduled publisher fetches exactly the four allowlisted public resources and publishes atomically', async () => {
  const { produceSaleSnapshot } = await import('../scripts/publish-sales-snapshot.mjs');
  const seen = [];
  const fakeFetch = async (url, options) => {
    const name = new URL(url).pathname.split('/').pop();
    seen.push({ name, url, options });
    return new Response(JSON.stringify(fixtures[name]), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const date = new Date('2026-10-15T07:20:00Z');
  const published = await produceSaleSnapshot('akb48-69th', fakeFetch, date);
  assert.equal(published.fetchedAt, date.toISOString());
  assert.deepEqual(Object.keys(published.data).sort(), ['entmasters','members','membersecs','places']);
  assert.equal(seen.length,4);
  for(const hit of seen) {
    assert.match(hit.url,/^https:\/\/api-official-cd\.akb48\.co\.jp\/api\/events\/akb48-69th\//);
    assert.equal(hit.options.method,'GET');
    assert.equal(hit.options.redirect,'manual');
    assert.equal(hit.options.headers.Cookie,undefined);
    assert.equal(hit.options.headers.Authorization,undefined);
  }
  await assert.rejects(produceSaleSnapshot('akb48-69th', async (url) => {
    const name = new URL(url).pathname.split('/').pop();
    return new Response(JSON.stringify(name === 'places' ? {malformed:true} : fixtures[name]), {
      headers:{'content-type':'application/json'},
    });
  }, date));
});


// ---- snapshot security ----
async function load() { return import('../src/sales/published-proxy.mjs'); }
const NOW = Date.parse('2026-10-14T08:31:00Z');
const base = () => ({ isolateStore: new Map(), now: () => NOW, rateLimiter: () => ({ allowed: true }) });

test('visitor headers (cookies, auth, host, forwarding) never reach the asset read or the response', async () => {
  const { proxyPublishedSalesRequest } = await load();
  const calls = [];
  const context = ctx('members');
  const request = new Request(context.request.url, { headers: { Cookie: 'sid=abc', Authorization: 'Bearer x',
    'X-Forwarded-Host': 'evil.example', Origin: 'https://evil.example', 'CF-Connecting-IP': '203.0.113.9' } });
  const res = await proxyPublishedSalesRequest({ request, params: context.params }, { ...base(), assets: publicationAssets(calls) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  const sent = JSON.stringify(calls);
  for (const secret of ['sid=abc', 'Bearer x', 'evil.example']) assert.ok(!sent.includes(secret));
});

test('query strings cannot read other files or create separate cache entries', async () => {
  const { proxyPublishedSalesRequest } = await load();
  const calls = [];
  const deps = { ...base(), assets: publicationAssets(calls) };
  for (const q of ['?x=1', '?state=open&state=closed', '?%00', '?path=../../AGENTS.md']) {
    assert.equal((await proxyPublishedSalesRequest(ctx('entmasters', q), deps)).status, 400, q);
  }
  assert.equal(calls.length, 0);
  assert.equal((await proxyPublishedSalesRequest(ctx('entmasters', '?state=open'), deps)).status, 200);
  assert.equal(calls.length, 1);
});

test('a tampered snapshot is sanitized or rejected: unknown fields stripped, bad shapes give 503', async () => {
  const { proxyPublishedSalesRequest } = await load();
  const polluted = JSON.parse(JSON.stringify(publication));
  polluted.data.members[0].__evil = '<img src=x onerror=alert(1)>';
  polluted.data.members[0].member_name = '<script>alert(1)</script>'.repeat(50);
  const run = (body, extra = {}) => proxyPublishedSalesRequest(ctx('members'), { ...base(), assets: asset(async () => new Response(body)), ...extra });
  const res = await run(JSON.stringify(polluted));
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.ok(!('__evil' in rows[0]));
  assert.ok(rows[0].member_name.length <= 100);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  for (const bad of ['not json', JSON.stringify({ ...publication, fetchedAt: '2099-01-01T00:00:00Z' }),
    JSON.stringify({ ...publication, fetchedAt: '2020-01-01T00:00:00Z' }),
    JSON.stringify({ ...publication, slug: 'other' }), JSON.stringify({ ...publication, data: { members: [] } })]) {
    const r = await run(bad, { isolateStore: new Map() });
    assert.equal(r.status, 503, bad.slice(0, 40));
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  // An own "__proto__" key is ignored (only the four allowlisted resources are copied) and pollutes nothing.
  const protoBody = '{"schemaVersion":1,"slug":"akb48-69th","fetchedAt":"2026-10-14T08:30:00.000Z","data":{"__proto__":{"polluted":true},"members":[],"places":[],"membersecs":[],"entmasters":[]}}';
  assert.equal((await run(protoBody, { isolateStore: new Map() })).status, 200);
  assert.equal(({}).polluted, undefined);
});

test('missing assets binding, missing file and oversized file give 503 and are never cached', async () => {
  const { proxyPublishedSalesRequest } = await load();
  const store = new Map();
  const missing = await proxyPublishedSalesRequest(ctx('members'), { ...base(), isolateStore: store });
  assert.equal(missing.status, 503);
  const notFound = await proxyPublishedSalesRequest(ctx('members'), { ...base(), isolateStore: store, assets: asset(async () => new Response('x', { status: 404 })) });
  assert.equal(notFound.status, 503);
  const huge = await proxyPublishedSalesRequest(ctx('members'), { ...base(), isolateStore: store, assets: asset(async () => new Response('{}', { headers: { 'content-length': String(9 * 1024 * 1024) } })) });
  assert.equal(huge.status, 503);
  assert.equal(store.size, 0);
});

test('concurrent cold requests share one read; last good snapshot survives a transient asset failure', async () => {
  const { proxyPublishedSalesRequest } = await load();
  let calls = 0; let fail = false; let now = NOW;
  const deps = { isolateStore: new Map(), now: () => now, rateLimiter: () => ({ allowed: true }),
    assets: asset(async () => { calls++; await new Promise(r => setTimeout(r, 10));
      return fail ? new Response('nope', { status: 500 }) : new Response(JSON.stringify(publication)); }) };
  const first = await Promise.all(Array.from({ length: 20 }, () => proxyPublishedSalesRequest(ctx('places', '?with=sections'), deps)));
  assert.ok(first.every(r => r.status === 200));
  assert.equal(calls, 1);
  fail = true; now += 130_000;
  assert.equal((await proxyPublishedSalesRequest(ctx('places', '?with=sections'), deps)).status, 200);
  now += 7 * 60 * 60 * 1000;
  assert.equal((await proxyPublishedSalesRequest(ctx('places', '?with=sections'), deps)).status, 503);
});

test('committed snapshot validates, and the workflow can write only the snapshot to main', async () => {
  const { validateSalesPublication } = await load();
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, '../snapshots/akb48-69th.json'), 'utf8'));
  validateSalesPublication(file, 'akb48-69th', Date.parse(file.fetchedAt) + 1000);
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/sales-snapshot-publish.yml'), 'utf8');
  assert.doesNotMatch(workflow, /\n  push:/);
  assert.match(workflow, /git add -- "\$target"/);
  assert.match(workflow, /Refusing to commit unexpected paths/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  for (const p of ['/snapshots/akb48-69th.json', '/snapshots/', '/SNAPSHOTS/akb48-69th.json']) assert.equal(isPublicSitePath(p), false, p);
});

test('daily sales snapshot freshness has a 90m grace for 12:30 first publication', async () => {
  const { snapshotIsStale } = await import('../src/sales/snapshot-schedule.mjs');
  const { proxyPublishedSalesRequest } = await load();
  const t = s => Date.parse(s);
  assert.equal(snapshotIsStale(t('2026-10-15T04:28:25.780Z'),t('2026-10-15T07:31:00Z')),false);
  assert.equal(snapshotIsStale(t('2026-10-15T04:28:25.780Z'),t('2026-10-15T12:00:00Z')),false);
  assert.equal(snapshotIsStale(t('2026-10-19T08:04:34Z'),t('2026-10-20T05:59:59Z')),false);
  assert.equal(snapshotIsStale(t('2026-10-19T08:04:34Z'),t('2026-10-20T06:00:01Z')),true);
  assert.equal(snapshotIsStale(t('2026-10-20T04:35:00Z'),t('2026-10-20T06:00:01Z')),false);
  assert.equal(snapshotIsStale(t('2026-10-20T04:35:00Z'),t('2026-10-21T06:00:01Z')),true);
  assert.equal(snapshotIsStale(NaN,NOW),true);
  const response=await proxyPublishedSalesRequest(ctx('members'), {
    ...base(), now: () => t('2026-10-15T12:00:00Z'), assets: publicationAssets(),
  });
  assert.equal(response.headers.get('x-ticketly-stale'),'false');
});

test('publisher refuses empty, collapsed, oversized or older snapshots; keeps previous data', async () => {
  const { assertPublishable } = await import('../scripts/publish-sales-snapshot.mjs');
  const make = (n, at = '2026-10-15T04:11:00.000Z') => ({ fetchedAt: at, data: { members: Array(n).fill({}), places: Array(n).fill({}), membersecs: Array(n).fill({}), entmasters: [] } });
  assertPublishable(make(100), make(100, '2026-10-14T10:00:00.000Z'));
  assert.throws(() => assertPublishable(make(0), null), /empty/);
  assert.throws(() => assertPublishable(make(40), make(100)), /collapsed/);
  assert.throws(() => assertPublishable(make(100, '2026-10-14T00:00:00.000Z'), make(100)), /older/);
  assert.throws(() => assertPublishable(make(100), null, 100), /too large/);
});

test('scheduled publication checks both deadline and new application windows with the existing visitor boundary', () => {
  const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/sales-snapshot-publish.yml'),'utf8');
  assert.equal((workflow.match(/- cron:/g)||[]).length,4);
  assert.match(workflow,/if: failure\(\)/);
  assert.match(workflow,/issues: write/);
  assert.match(workflow,/git add -- "\$target"/);
  const publisher=fs.readFileSync(path.join(__dirname,'../scripts/publish-sales-snapshot.mjs'),'utf8');
  assert.match(publisher,/VERIFY_CRON\) return verifyFreshness/);
});

test('12:45 same data does not publish, but real changes and a missed 12:30 are published', async () => {
  const { isRedundantScheduledSnapshot }=await import('../scripts/publish-sales-snapshot.mjs');
  const current={fetchedAt:'2026-10-20T04:45:01Z',data:{ members:[1],places:[2],membersecs:[{id:3,soldout_flg:1}],entmasters:[] }};
  const prev={fetchedAt:'2026-10-20T04:30:10Z',data:JSON.parse(JSON.stringify(current.data))};
  const slot={date:'2026-10-20',slot:'13:45',scheduledFor:'2026-10-20T04:45:00.000Z'};
  assert.equal(isRedundantScheduledSnapshot(current,prev,slot),true);
  assert.equal(isRedundantScheduledSnapshot(current,{...prev,data:{...prev.data,membersecs:[{id:3,soldout_flg:0}]}},slot),false);
  assert.equal(isRedundantScheduledSnapshot(current,{...prev,fetchedAt:'2026-10-19T04:30:10Z'},slot),false);
  assert.equal(isRedundantScheduledSnapshot(current,null,slot),false);
  assert.equal(isRedundantScheduledSnapshot(current,prev,{scheduledFor:'manual-bootstrap'}),false);
  assert.equal(isRedundantScheduledSnapshot(current,prev,{...slot,date:'2026-10-21'}),false);
});

test('61st request from one client in a minute is rejected with 429 and never reads the snapshot', async () => {
  const { proxyPublishedSalesRequest } = await load();
  const calls = [];
  const deps = { isolateStore: new Map(), now: () => NOW, assets: publicationAssets(calls) };
  const statuses = [];
  for (let i = 0; i < 61; i++) statuses.push((await proxyPublishedSalesRequest(ctx('members'), deps)).status);
  assert.equal(statuses.filter(s => s === 200).length, 60);
  assert.equal(statuses[60], 429);
  assert.equal(calls.length, 1);
});