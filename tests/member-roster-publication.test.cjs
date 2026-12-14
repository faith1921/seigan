'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
// Synthetic, frozen fixture: the checked-in snapshots/member-roster.json is rewritten daily, so
// fixed-clock assertions must never depend on it. All test clocks below are relative to this time.
const FETCHED_AT = '2026-10-15T08:00:00.000Z';
const T0 = Date.parse(FETCHED_AT);
const HOUR = 3600000;
const baseline = {schemaVersion: 1, fetchedAt: FETCHED_AT,
  members: Array.from({length: 24}, (_, i) => ({member_id: i + 1, member_name: '測試成員' + (i + 1),
    member_rank: i + 1, team_name: 'TEST', team_rank: i + 1}))};
const live = JSON.parse(fs.readFileSync('snapshots/member-roster.json', 'utf8'));
let api, publisher, paths;
test.before(async () => {
  api = await import('../src/sales/member-roster-publication.mjs');
  publisher = await import('../scripts/publish-member-roster.mjs');
  paths = await import('../src/deploy/private-paths.mjs');
});
const ctx = (suffix='') => ({request:new Request('https://seigan.pages.dev/api/members/roster'+suffix,{
  headers: { Cookie: 'secret', Authorization: 'Bearer secret' },
})});
function assets(value=baseline, calls=[]) {
  return {fetch:async req=>{ calls.push(req); return new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}}); }};
}
test('shared roster serves readers without contacting AKB48 or leaking credentials',async()=>{
  const original=globalThis.fetch,calls=[];
  let external=0;
  globalThis.fetch=async()=>{external++;throw Error('forbidden');};
  try {
    for(let i=0;i<12;i++){
      const r=await api.proxyMemberRosterRequest(ctx(),{
        assets:assets(baseline,calls),now:()=>T0});
      assert.equal(r.status,200);
      assert.equal((await r.json()).length,baseline.members.length);
      assert.equal(r.headers.get('x-ticketly-snapshot-source'),'daily-member-roster');
      assert.equal(r.headers.get('x-ticketly-stale'),'false');
      assert.equal(r.headers.get('set-cookie'),null);
    }
  } finally { globalThis.fetch=original; }
  assert.equal(external,0);
  assert.equal(calls.length,12);
  assert.ok(calls.every(c=>new URL(c.url).pathname==='/snapshots/member-roster.json'));
  assert.ok(!JSON.stringify(calls.map(c=>Object.fromEntries(c.headers))).includes('secret'));
});
test('stale publication remains available after a missed day',async()=>{
  const r=await api.proxyMemberRosterRequest(ctx(),{assets:assets(),now:()=>T0+49*HOUR});
  assert.equal(r.status,200);
  assert.equal(r.headers.get('x-ticketly-stale'),'true');
});
test('48-hour staleness boundary and future timestamps are judged against the injected clock',async()=>{
  const stale=async now=>(await api.proxyMemberRosterRequest(ctx(),{assets:assets(),now:()=>now})).headers.get('x-ticketly-stale');
  assert.equal(await stale(T0+48*HOUR),'false');
  assert.equal(await stale(T0+48*HOUR+1),'true');
  assert.equal(api.validateRosterPublication(baseline,T0+5*60000-1).members.length,baseline.members.length);
  assert.throws(()=>api.validateRosterPublication(baseline,T0-5*60000-1),/invalid-roster/);
  const future=async()=>(await api.proxyMemberRosterRequest(ctx(),{assets:assets(),now:()=>T0-HOUR})).status;
  assert.equal(await future(),503);
  assert.throws(()=>publisher.assertRosterPublishable({...baseline,fetchedAt:new Date(T0+HOUR).toISOString()},null,T0),/invalid-roster/);
});
test('checked-in daily roster stays valid against its own fetchedAt, whatever day it was refreshed',()=>{
  const at=Date.parse(live.fetchedAt);
  assert.equal(api.validateRosterPublication(live,at).members.length,live.members.length);
  assert.equal(publisher.needsDailyRosterFetch(live,new Date(at)),false);
  assert.equal(publisher.needsDailyRosterFetch(live,new Date(at+24*HOUR)),true);
});
test('invalid roster / forged paths fail closed and the raw private snapshot is not directly accessible',async()=>{
  assert.equal((await api.proxyMemberRosterRequest(ctx('?bad=1'),{assets:assets()})).status,400);
  assert.equal((await api.proxyMemberRosterRequest(ctx(),{assets:assets({...baseline,members:[]})})).status,503);
  assert.equal((await api.proxyMemberRosterRequest(ctx(),{})).status,503);
  assert.equal(paths.isPublicSitePath('/api/members/roster'),true);
  assert.equal(paths.isPublicSitePath('/snapshots/member-roster.json'),false);
  assert.equal(paths.isPublicSitePath('/api/members/roster/more'),false);
  assert.throws(()=>api.validateRosterPublication({...baseline,members:[...baseline.members,baseline.members[0]]}),/invalid-roster/);
});
test('only one official API GET and publication rejects sharply collapsed data',async()=>{
  const hits=[];
  const next=await publisher.produceMemberRoster(async(url,options)=>{
    hits.push([url,options]);return new Response(JSON.stringify(baseline.members),{
      headers:{'content-type':'application/json'}});
  },new Date(T0+19*HOUR));
  assert.equal(hits.length,1);
  assert.equal(hits[0][0],'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/members');
  assert.equal(hits[0][1].method,'GET');
  assert.equal(hits[0][1].redirect,'manual');
  assert.equal(hits[0][1].headers.Cookie,undefined);
  assert.equal(publisher.assertRosterPublishable(next,baseline,T0+19*HOUR).members.length,baseline.members.length);
  assert.throws(()=>publisher.assertRosterPublishable({...next,members:next.members.slice(0,11)},baseline,T0+19*HOUR),/sharply diminished/);
  assert.equal(publisher.needsDailyRosterFetch(baseline,new Date(T0+6*HOUR)),false);
  assert.equal(publisher.needsDailyRosterFetch(baseline,new Date(T0+19*HOUR)),true);
});
test('daily member roster and scheduled sales snapshots remain separate publications',()=>{
  const daily=fs.readFileSync('.github/workflows/member-roster-publish.yml','utf8');
  const sales=fs.readFileSync('.github/workflows/sales-snapshot-publish.yml','utf8');
  assert.match(daily,/cron: '17 3 \* \* \*'/);
  assert.match(daily,/ref: main/);
  assert.match(daily,/snapshots\/member-roster\.json/);
  assert.match(sales,/cron: '30 4 \* \* \*'/);
  assert.match(sales,/cron: '45 4 \* \* \*'/);
  assert.match(sales,/snapshots\/akb48-69th\.json/);
  assert.doesNotMatch(daily,/snapshots\/akb48-69th\.json/);
  assert.doesNotMatch(sales,/snapshots\/member-roster\.json/);
});
