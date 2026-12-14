'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

const rows = Object.fromEntries(['members','places','membersecs','entmasters'].map(name =>
  [name, JSON.parse(readFileSync(join(__dirname,'fixtures','sales',name+'.json'),'utf8'))]));
const publication = (fetchedAt, data = rows) => ({schemaVersion:1,slug:'akb48-69th',fetchedAt,data});
const old = publication('2026-10-21T05:43:08.814Z');
const newer = publication('2026-10-21T07:22:27.807Z');
const token = 't'.repeat(40);
const env = { CF_PAGES_BRANCH:'main', PUSH_ENV:'production', PUSH_PRODUCTION_ENABLED:'yes',
  PUSH_SNAPSHOT_SOURCE_ENABLED:'yes', PUSH_PRODUCTION_ORIGIN:'https://seigan.pages.dev',
  PUSH_SNAPSHOT_SYNC_TOKEN:token };
function context({body=newer, asset=old, credential=token, overrides={}, stats={}} = {}) {
  return {request:new Request('https://seigan.pages.dev/api/push/source/akb48-69th.json',
    {headers: {authorization:'Bearer '+credential,'cookie':'private=1'}}),
    env:{...env,...overrides,
      SALES_SNAPSHOT_KV:{get:async (key,format) => {
        stats.kv=(stats.kv||0)+1;
        assert.equal(key,'sales:v1:akb48-69th');assert.equal(format,'text');
        if (body instanceof Error) throw body;
        return typeof body==='string'?body:JSON.stringify(body);
      }},
      ASSETS:{fetch:async request => {
        stats.assets=(stats.assets||0)+1;
        assert.equal(new URL(request.url).pathname,'/snapshots/akb48-69th.json');
        return new Response(JSON.stringify(asset));
      }},
    }};
}
test('production-only authenticated Push sales source relays the validated KV snapshot', async () => {
 const {onRequest}=await import('../functions/api/push/[[path]].js');
 const stats={};
 const res=await onRequest(context({stats}));
 assert.equal(res.status,200);
 assert.equal(res.headers.get('cache-control'),'no-store');
 const value=await res.json();
 assert.equal(value.fetchedAt,newer.fetchedAt);
 assert.equal(value.data.membersecs.length,rows.membersecs.length);
 assert.deepEqual(Object.keys(value).sort(),['data','fetchedAt','schemaVersion','slug']);
 assert.equal(stats.kv,1);
 assert.equal(stats.assets,1);
});
test('Push relay rejects any unauthorized origin/branch/token and never reads KV', async () => {
 const {onRequest}=await import('../functions/api/push/[[path]].js');
 for (const opts of [
  {credential:'bad'},
  {overrides:{CF_PAGES_BRANCH:'feature'}},
  {overrides:{PUSH_PRODUCTION_ENABLED:'no'}},
  {overrides:{PUSH_PRODUCTION_ORIGIN:'https://other.pages.dev'}},
 ]) {
  const stats={};
  const res=await onRequest(context({...opts,stats}));
  assert.equal(res.status,404);
  assert.equal(stats.kv||0,0);
 }
});
test('Push relay chooses newer validated static snapshot over older KV', async () => {
 const {onRequest}=await import('../functions/api/push/[[path]].js');
 const res=await onRequest(context({body:old,asset:newer}));
 assert.equal(res.status,200);
 assert.equal((await res.json()).fetchedAt,newer.fetchedAt);
});
test('Push relay falls back to static when KV is unavailable but never to malformed input', async () => {
 const {onRequest}=await import('../functions/api/push/[[path]].js');
 for (const body of [new Error('network outage'),'{']) {
   const res=await onRequest(context({body,asset:old}));
   assert.equal(res.status,200);
   assert.equal((await res.json()).fetchedAt,old.fetchedAt);
 }
});
test('Push relay rejects invalid KV and invalid asset without leaking protected content', async () => {
 const {onRequest}=await import('../functions/api/push/[[path]].js');
 const stats={};
 const res=await onRequest(context({body:'{',asset:{schemaVersion:1},stats}));
 assert.equal(res.status,503);
 assert.deepEqual(await res.json(),{error:'snapshot-unavailable'});
});
test('public Pages sales does not downgrade a recent newer isolate cache during KV outage', async () => {
 const {proxyPublishedSalesRequest}=await import('../src/sales/published-proxy.mjs');
 const store = new Map();
 const now=Date.parse('2026-10-21T07:25:00.000Z');
 const request=new Request('https://seigan.pages.dev/api/sales/akb48-69th/membersecs');
 let kvNewer=true, kvReads=0, assetReads=0;
 const ctx={
  request, params:{slug:'akb48-69th',resource:'membersecs'},
  env:{SALES_SNAPSHOT_KV:{get:async()=>{ kvReads++; return kvNewer ? JSON.stringify(newer) : null; }},
    ASSETS:{fetch:async()=>{ assetReads++; return new Response(JSON.stringify(old)); }}},
 };
 const deps={isolateStore:store,now:()=>now,rateLimiter:()=>({allowed:true})};
 const first=await proxyPublishedSalesRequest(ctx,deps);
 assert.equal(first.headers.get('x-ticketly-fetched-at'),newer.fetchedAt);
 kvNewer=false;
 deps.now=()=>now+121000;
 const second=await proxyPublishedSalesRequest(ctx,deps);
 assert.equal(second.headers.get('x-ticketly-fetched-at'),newer.fetchedAt);
 assert.equal(store.get('akb48-69th').checkedAt, now, 'fallback must not renew cache clock');
 const baselineReads={kvReads,assetReads};
 // Replay Claude's 100-request amplification scenario at the same timestamp.
 deps.now=()=>now+121500;
 for (let i=0;i<100;i++) {
   const result=await proxyPublishedSalesRequest(ctx,deps);
   assert.equal(result.headers.get('x-ticketly-fetched-at'),newer.fetchedAt);
 }
 assert.deepEqual({kvReads,assetReads},baselineReads,'120s memo must suppress KV and asset rereads');
 deps.now=()=>now+243000;
 const afterPoll=await proxyPublishedSalesRequest(ctx,deps);
 assert.equal(afterPoll.headers.get('x-ticketly-fetched-at'),newer.fetchedAt);
 assert.equal(kvReads,baselineReads.kvReads+1,'after 120s perform exactly one new KV read');
 assert.equal(store.get('akb48-69th').checkedAt,now,'6h cutoff must stay anchored to first publication');
 // A read one minute before the deadline must NOT extend the six-hour hard limit by 120s.
 deps.now=()=>now+6*60*60_000-60_000;
 const rightBeforeExpiry=await proxyPublishedSalesRequest(ctx,deps);
 assert.equal(rightBeforeExpiry.headers.get('x-ticketly-fetched-at'),newer.fetchedAt);
 deps.now=()=>now+6*60*60_000+1000;
 const expired=await proxyPublishedSalesRequest(ctx,deps);
 assert.equal(expired.headers.get('x-ticketly-fetched-at'),old.fetchedAt);
});
