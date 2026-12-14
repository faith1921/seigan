// Manual cloud copy of the lottery drafts against the real Firestore Emulator + real rules.
// Drafts are device-local; the live mirror must neither apply nor delete these documents.
import {test, before, after, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {makeEnv, makeDevice, put, join, settled, waitFor, stopAll, serverDocs, getAll, fs} from './helpers.mjs';
import {createDraftBackup} from '../../src/cloud/draft-backup.mjs';

let env;
before(async () => { env = await makeEnv('demo-draft-backup'); });
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  // The page creates users/<uid>/meta/security at first login; the rules read it for every record access.
  await env.withSecurityRulesDisabled(async ctx => {
    for (const uid of ['alice', 'mallory']) await fs.setDoc(fs.doc(ctx.firestore(), 'users', uid, 'meta', 'security'), { revokedBefore: 0, v: 1 });
  });
});
afterEach(() => stopAll());

const slug='akb48-69th';
const draftKey='ticketly:lottery-planner:drafts:v1';
const make=(id,quantity=1)=>({id,eventSlug:slug,date:'2027-01-31',venue:'online',placeId:'p',memberId:'m',
  memberName:'成員甲',sectionNumber:1,privilege:'サイン',quantity});
const backupOf=dev=>createDraftBackup({fs,firestore:dev.firestore,uid:dev.uid});
const draftDocs=async dev=>(await serverDocs(dev)).filter(d=>d.data().ns==='lotteryDrafts');

test('upload then download on another device; removed drafts become tombstones; unchanged drafts are not rewritten', {timeout:60000}, async () => {
  const a=await makeDevice(env,'alice'), b=await makeDevice(env,'alice');
  const first=await backupOf(a).upload([make('slot-1',2),make('slot-2',1)]);
  assert.deepEqual(first,{uploaded:2,removed:0,unchanged:0});
  const got=await backupOf(b).download();
  assert.deepEqual(got.drafts.map(d=>[d.id,d.quantity]),[['slot-1',2],['slot-2',1]]);
  assert.equal(got.skipped,0);

  const again=await backupOf(a).upload([make('slot-1',2),make('slot-2',1)]);
  assert.deepEqual(again,{uploaded:0,removed:0,unchanged:2});
  assert.deepEqual((await draftDocs(a)).map(d=>d.data().rev),[1,1]);

  const changed=await backupOf(a).upload([make('slot-1',5)]);
  assert.deepEqual(changed,{uploaded:1,removed:1,unchanged:0});
  const after=await backupOf(b).download();
  assert.deepEqual(after.drafts.map(d=>[d.id,d.quantity]),[['slot-1',5]]);
  const tomb=(await draftDocs(a)).find(d=>d.id.endsWith('slot-2'));
  assert.equal(tomb.data().del,true);
  assert.equal(tomb.data().rev,2);
});

test('another account cannot read or overwrite the drafts', {timeout:60000}, async () => {
  const a=await makeDevice(env,'alice'), m=await makeDevice(env,'mallory');
  await backupOf(a).upload([make('slot-1',2)]);
  const intruder=createDraftBackup({fs,firestore:m.firestore,uid:'alice'});   // mallory's session pointed at alice's path
  await assert.rejects(()=>intruder.download());
  await assert.rejects(()=>intruder.upload([make('slot-9',1)]));
  assert.deepEqual((await backupOf(m).download()).drafts,[],'her own cloud copy is separate and empty');
  assert.equal((await backupOf(a).download()).drafts.length,1);
});

test('the live mirror never applies or tombstones cloud draft documents', {timeout:90000}, async () => {
  const a=await makeDevice(env,'alice'), b=await makeDevice(env,'alice');
  await put(a,'settings',[{key:draftKey,value:[make('local-only',3)]}]);
  await backupOf(b).upload([make('from-b',4)]);
  await join(a,'merge');
  await settled(a);
  await new Promise(resolve=>setTimeout(resolve,1500));   // let the listener deliver the draft document to the mirror
  const local=(await getAll(a,'settings')).find(r=>r.key===draftKey)?.value;
  assert.deepEqual(local.map(d=>d.id),['local-only'],'a remote draft document is never written to the device');
  const docs=await draftDocs(a);
  assert.equal(docs.length,1);
  assert.equal(docs[0].data().del,false,'the mirror never tombstones the manually saved draft');
  await waitFor(async()=>(await backupOf(a).download()).drafts.some(d=>d.id==='from-b'),'draft still downloadable',10000);
});

test('a replacement that needs more than one batch is refused and writes nothing; upload([]) tombstones everything', {timeout:60000}, async () => {
  const a=await makeDevice(env,'alice');
  const many=Array.from({length:501},(_,i)=>make('bulk-'+i,1));
  await assert.rejects(()=>backupOf(a).upload(many),/500/);
  assert.equal((await draftDocs(a)).length,0,'nothing is written when the replacement would not be atomic');
  await backupOf(a).upload([make('slot-1',2),make('slot-2',1)]);
  const cleared=await backupOf(a).upload([]);   // what "清空全部資料（含雲端）" runs
  assert.deepEqual(cleared,{uploaded:0,removed:2,unchanged:0});
  assert.deepEqual((await backupOf(a).download()).drafts,[]);
  assert.ok((await draftDocs(a)).every(d=>d.data().del===true));
});

test('a cloud draft document is only remembered by the mirror: no database revision bump (open screens stay current)', {timeout:60000}, async () => {
  const a=await makeDevice(env,'alice'), b=await makeDevice(env,'alice');
  const revisionOf=async dev=>(await getAll(dev,'settings')).find(r=>r.key==='databaseRevision')?.value??0;
  await put(a,'ticketLots',[{id:'l1',eventId:'e1',memberId:'m1',part:1,ownedQuantity:2,appliedQuantity:2,wonQuantity:2}]);
  await join(a,'upload');
  await settled(a);
  const before=await revisionOf(a);
  await backupOf(b).upload([make('from-b',4)]);
  await waitFor(()=>Object.keys(a.mirror.state.acked).some(id=>id.startsWith('lotteryDrafts:')),'mirror noticed the draft document',15000);
  await backupOf(a).upload([make('from-a',1)]);   // its own write comes back as a server echo as well
  await waitFor(()=>Object.keys(a.mirror.state.acked).some(id=>id.includes('from-a')),'mirror noticed its own draft document',15000);
  await new Promise(resolve=>setTimeout(resolve,500));
  assert.equal(await revisionOf(a),before,'bookkeeping alone never changes the data revision');
});

test('download skips documents with numeric strings and tells a saved empty backup from none', {timeout:60000}, async () => {
  const a=await makeDevice(env,'alice');
  assert.deepEqual(await backupOf(a).download(),{drafts:[],skipped:0,exists:false},'never saved');
  await backupOf(a).upload([make('slot-1',2)]);
  assert.equal((await backupOf(a).download()).exists,true);
  await backupOf(a).upload([]);
  assert.deepEqual(await backupOf(a).download(),{drafts:[],skipped:0,exists:true},'a saved empty backup is a backup');
  await env.withSecurityRulesDisabled(async ctx=>{
    const bad={...make('bad-doc',1),quantity:'2'};
    await fs.setDoc(fs.doc(ctx.firestore(),'users','alice','records','lotteryDrafts:bad-doc'),
      {ns:'lotteryDrafts',e:'bad-doc',rev:1,ua:fs.serverTimestamp(),v:1,j:JSON.stringify(bad),del:false});
  });
  const got=await backupOf(a).download();
  assert.deepEqual([got.drafts.length,got.skipped],[0,1],'"2" is not a quantity');
});

test('an oversized legacy backup can still be cleared (removal runs in several batches); a big replacement stays refused', {timeout:90000}, async () => {
  const a=await makeDevice(env,'alice');
  await env.withSecurityRulesDisabled(async ctx=>{
    for(let start=0;start<600;start+=300){
      const batch=fs.writeBatch(ctx.firestore());
      for(let i=start;i<start+300;i++){
        const d=make('legacy-'+i,1);
        batch.set(fs.doc(ctx.firestore(),'users','alice','records','lotteryDrafts:legacy-'+i),
          {ns:'lotteryDrafts',e:'legacy-'+i,rev:1,ua:fs.serverTimestamp(),v:1,j:JSON.stringify(d),del:false});
      }
      await batch.commit();
    }
  });
  assert.equal((await backupOf(a).download()).drafts.length,600);
  await assert.rejects(()=>backupOf(a).upload([make('new-one',1)]),/500/);   // replacing 600 by something else is not a pure removal
  const cleared=await backupOf(a).upload([]);
  assert.equal(cleared.removed,600);
  assert.deepEqual(await backupOf(a).download(),{drafts:[],skipped:0,exists:true});
});
