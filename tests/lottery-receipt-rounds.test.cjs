'use strict';
// N1 regression: two devices confirm different selling rounds while offline.
// Use real codec + revisioned IndexedDB transactions (fake IndexedDB, synthetic data).
const test = require('node:test');
const assert = require('node:assert/strict');

const slug = 'akb48-69th';
const receiptKey = 'ticketly:lottery-planner:receipt-checks:v1:' + slug;
const draftKey = 'ticketly:lottery-planner:drafts:v1';
const draft = { id:'plan-a', eventSlug:slug, date:'2027-01-31', venue:'online', placeId:'p',
  memberId:'m', memberName:'成員甲', sectionNumber:1, privilege:'サイン', quantity:5 };
const makeReceipt = (tail, round, total) => ({id:'lottery-receipt-'+tail, eventSlug:slug, round, total,
  rows:[{date:'2027-01-31',venue:'online',memberName:'成員甲',part:1,privilege:'サイン',quantity:total}]});
const first = makeReceipt('a'.repeat(16),'第1販売 第1次',2);
const second = makeReceipt('b'.repeat(16),'第1販売 第2次',3);
const third = makeReceipt('c'.repeat(16),'第1販売 第2次',4);

async function setup() {
  const {createFakeIndexedDB} = await import('./fake-idb.mjs');
  const {openTicketlyDb, transact} = await import('../src/storage/indexeddb.mjs');
  return {db:await openTicketlyDb(createFakeIndexedDB()),transact};
}

test('N1: round-1 on device A plus round-2 on device B: cloud union preserves both, drafts stay usable', async () => {
  const {explode, implode, recordId, validateRemotePayload} = await import('../src/cloud/codec.mjs');
  const store = await import('../src/services/lottery-planner-store.mjs');
  const {db,transact} = await setup();
  const deviceA = {settings:[{key:draftKey,value:[draft]},{key:receiptKey,value:[first]}]};
  const deviceB = {settings:[{key:receiptKey,value:[second]}]};
  const records = explode(deviceA);
  for (const [key,value] of explode(deviceB)) records.set(key,value);
  assert.equal(records.size, 2); // drafts are local-only; only the two receipts sync
  assert.equal(validateRemotePayload('lotteryReceipts',second.id,second),null);
  assert.ok(records.has(recordId('lotteryReceipts',first.id)) && records.has(recordId('lotteryReceipts',second.id)));
  const projected = implode(deviceA,records);
  const merged = projected.puts.settings.find(row=>row.key===receiptKey)?.value || [first];
  assert.deepEqual(new Set(merged.map(r=>r.round)),new Set(['第1販売 第1次','第1販売 第2次']));
  await transact(db,['settings'],null,tx=>{
    const settings=tx.objectStore('settings');
    settings.put({key:draftKey,value:[draft]});
    settings.put({key:receiptKey,value:merged});
  });
  let state = await store.loadLotteryPlannerState(db,slug);
  assert.equal(state.receiptError,null);
  assert.deepEqual(state.drafts,[draft]);
  assert.deepEqual(state.rounds,['第1販売 第1次','第1販売 第2次']);
  assert.equal(state.activeRound,'第1販売 第2次');
  assert.deepEqual(state.receipts.map(r=>r.id),[second.id]);
  assert.deepEqual(new Set(state.allReceipts.map(r=>r.id)),new Set([first.id,second.id]));
  // Editing round 2 must not erase the offline confirmations made for round 1.
  await store.saveLotteryReceiptChecks(db,slug,[second,third],state.revision,'第1販売 第2次');
  state = await store.loadLotteryPlannerState(db,slug);
  assert.deepEqual(new Set(state.allReceipts.map(r=>r.id)),new Set([first.id,second.id,third.id]));
  assert.deepEqual(state.drafts,[draft]);
  // Clear only the current round: historical round 1 stays intact.
  await store.saveLotteryReceiptChecks(db,slug,[],state.revision,'第1販売 第2次');
  state = await store.loadLotteryPlannerState(db,slug);
  assert.deepEqual(state.allReceipts.map(r=>r.id),[first.id]);
  assert.equal(state.activeRound,'第1販売 第1次');
  assert.deepEqual(state.drafts,[draft]);
});

test('N1: invalid receipt data cannot hide or block valid drafts; explicit recovery clears only receipts', async () => {
  const store = await import('../src/services/lottery-planner-store.mjs');
  const {db,transact} = await setup();
  await transact(db,['settings'],null,tx=>{
    tx.objectStore('settings').put({key:draftKey,value:[draft]});
    tx.objectStore('settings').put({key:receiptKey,value:[{...first,round:'BROKEN'}]});
  });
  let state = await store.loadLotteryPlannerState(db,slug);
  assert.ok(state.receiptError);
  assert.deepEqual(state.drafts,[draft]);
  assert.equal(state.receipts.length,0);
  // Draft save is still allowed at the valid current DB revision.
  await store.saveLotteryDrafts(db,[{...draft,quantity:6}],state.revision);
  state = await store.loadLotteryPlannerState(db,slug);
  assert.equal(state.drafts[0].quantity,6);
  assert.ok(state.receiptError);
  await store.clearInvalidLotteryReceipts(db,slug,state.revision);
  state = await store.loadLotteryPlannerState(db,slug);
  assert.equal(state.receiptError,null);
  assert.deepEqual(state.allReceipts,[]);
  assert.equal(state.drafts[0].quantity,6);
  // Safety: an obsolete error-button click may never delete now-healthy receipts.
  await store.saveLotteryReceiptChecks(db,slug,[first],state.revision);
  state=await store.loadLotteryPlannerState(db,slug);
  await assert.rejects(store.clearInvalidLotteryReceipts(db,slug,state.revision));
  assert.deepEqual((await store.loadLotteryPlannerState(db,slug)).allReceipts,[first]);
});

test('N1: deterministic latest round selection is numeric, not lexicographic', async()=>{
  const {parseLotteryReceiptRounds}=await import('../src/services/lottery-planner-store.mjs');
  const later=makeReceipt('d'.repeat(16),'第2販売 第10次',1);
  const early=makeReceipt('e'.repeat(16),'第2販売 第9次',1);
  const sorted=parseLotteryReceiptRounds([later,early,first],slug);
  assert.deepEqual(sorted.rounds,['第1販売 第1次','第2販売 第9次','第2販売 第10次']);
  assert.equal(sorted.activeRound,'第2販売 第10次');
});
