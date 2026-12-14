// N1: exercise the original two-device different-selling-round race against a real Firestore Emulator + real rules.
// Both devices create local receipts before either has seen the other's records.
import {test, before, after, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {makeEnv, makeDevice, put, join, settled, waitFor, stopAll, serverDocs} from './helpers.mjs';
import {loadLotteryPlannerState} from '../../src/services/lottery-planner-store.mjs';

let env;
before(async () => { env = await makeEnv('demo-receipt-rounds'); });
after(async () => { await env?.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });
afterEach(() => stopAll());

const slug='akb48-69th';
const key='ticketly:lottery-planner:receipt-checks:v1:'+slug;
const draftKey='ticketly:lottery-planner:drafts:v1';
const draft={id:'safe-draft',eventSlug:slug,date:'2027-01-31',venue:'online',placeId:'p',memberId:'m',
  memberName:'成員甲',sectionNumber:1,privilege:'サイン',quantity:4};
const make=(suffix,round)=>({id:'lottery-receipt-'+suffix,eventSlug:slug,round,total:1,
  rows:[{date:'2027-01-31',venue:'online',memberName:'成員甲',part:1,privilege:'サイン',quantity:1}]});

test('two devices confirm distinct rounds offline: cloud merge converges without hiding drafts or either order', {timeout:90000}, async () => {
  const a=await makeDevice(env,'alice'), b=await makeDevice(env,'alice');
  const r1=make('a'.repeat(16),'第1販売 第1次'), r2=make('b'.repeat(16),'第1販売 第2次');
  await put(a,'settings',[{key,value:[r1]},{key:draftKey,value:[draft]}]);
  await put(b,'settings',[{key,value:[r2]}]);
  await join(a,'upload'); await settled(a);
  const plan=await b.mirror.inspect();
  assert.equal(plan.onlyLocal >= 1,true,'B has an offline order absent from A');
  await b.mirror.adopt('merge',plan);
  await b.mirror.start();
  await settled(b);
  await waitFor(async()=>{
    const s=await loadLotteryPlannerState(a.db,slug);
    return s.allReceipts.length===2 && s.drafts.length===1 && !s.receiptError;
  },'A receives both rounds and keeps its local draft',30000);
  await waitFor(async()=>{
    const s=await loadLotteryPlannerState(b.db,slug);
    return s.allReceipts.length===2 && s.drafts.length===0 && !s.receiptError;
  },'B receives both rounds; drafts stay local to device A',30000);
  for(const dev of [a,b]){
    const s=await loadLotteryPlannerState(dev.db,slug);
    assert.deepEqual(s.rounds,['第1販売 第1次','第1販売 第2次']);
    assert.deepEqual(s.drafts,dev===a?[draft]:[]);   // lottery drafts are not synchronised
    assert.deepEqual(new Set(s.allReceipts.map(r=>r.id)),new Set([r1.id,r2.id]));
    assert.deepEqual(s.receipts.map(r=>r.id),[r2.id],'active round is deterministic');
  }
  const cloud=(await serverDocs(a)).filter(d=>d.data().ns==='lotteryReceipts'&&d.data().del!==true);
  assert.deepEqual(new Set(cloud.map(d=>JSON.parse(d.data().j).id)),new Set([r1.id,r2.id]));
});
