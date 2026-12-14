// Ticketly security regression. Uses only Node built-ins; no network or test dependencies.
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const zlib=require('node:zlib');
const path=require('node:path');
const storage=new Map();
const elements=new Map();
function el(id){
 if(!elements.has(id))elements.set(id,{value:'',hidden:false,innerHTML:'',textContent:'',className:'',onclick:null,onchange:null,click(){},addEventListener(){},setAttribute(){},classList:{toggle(){}}});
 return elements.get(id);
}
globalThis.window=globalThis;
globalThis.document={querySelector:el,querySelectorAll:()=>[]};
globalThis.localStorage={getItem:k=>storage.has(k)?storage.get(k):null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)};
globalThis.confirm=()=>true;
vm.runInThisContext(fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8'),{filename:'app.js'});
test('email: all 3 orders / 23 products / 35 wins without duplicates',()=>{
 el('#sampleBtn').onclick();
 const s=el('#mail').value;
 const p=parseMail(s);
 assert.equal(p.check.orders,3);assert.equal(p.check.products,23);
 assert.equal(p.check.won,35);assert.equal(p.check.amount,42000);
 assert.deepEqual(p.check.issues,[]);
 el('#parse').onclick();assert.equal(el('#mail').value,'');
 assert.equal(el('#totalWon').textContent,'35');
 el('#mail').value=s;el('#parse').onclick();
 assert.equal(el('#totalWon').textContent,'35');
});
test('mail adapter delegates to the bounded parser without changing its validation result',()=>{
 assert.equal(typeof globalThis.TicketlyTools?.parseOfficialMail,'function');
 el('#sampleBtn').onclick();
 const result=globalThis.TicketlyTools.parseOfficialMail(el('#mail').value);
 assert.equal(result.check.orders,3);assert.equal(result.check.parsed,23);
 assert.equal(result.check.won,35);assert.deepEqual(result.check.issues,[]);
});
test('import pipeline reuses the mail parser and omits raw order IDs',async()=>{
 const {parseSource}=await import('../src/import/pipeline.mjs');
 el('#sampleBtn').onclick();
 const parsed=parseSource(el('#mail').value);
 assert.equal(parsed.source,'official_shop_mail');
 assert.equal(parsed.records.length,23);assert.equal(parsed.summary.wonQuantity,35);
 assert.doesNotMatch(JSON.stringify(parsed),/900000-/);
});
test('mail mismatch rejects without overwriting local data or clearing input',()=>{
 const source=el('#mail').value;
 el('#sampleBtn').onclick();
 const invalid=el('#mail').value.replace('■当選枚数：35枚','■当選枚数：39枚');
 el('#mail').value=invalid;
 el('#parse').onclick();
 assert.match(el('#message').textContent,/未儲存資料/);
 assert.equal(el('#mail').value,invalid);
 assert.equal(el('#totalWon').textContent,'35');
 el('#mail').value=source;
});
test('escaped attacker text cannot become HTML tags in schedule',()=>{
 let s='■当選枚数：1枚\n■合計額：1,200円\n■支払開始予定：2026-10-15 19:00:00\n●申込番号：900000-999999\n';
 s+='商品名：【2月7日(日) 幕張メッセ】 AKB48 <img src=x onerror=alert(1)> 第1部 【私物サイン】\n';
 s+='申込数：1枚 当選数：1枚 落選数：0枚\n小計：1,200円（単価1,200円）';
 el('#mail').value=s;el('#parse').onclick();
 assert.equal(el('#mail').value,'');
 assert(!el('#groups').innerHTML.includes('<img src=x'));
 assert(el('#groups').innerHTML.includes('&lt;img'));
});
test('delete removes active and legacy backup keys, including in backup-only state',()=>{
 const legacy='ticketly-lite-v1-before-v05-reconcile';
 storage.set(legacy,'LEGACY_PRIVATE_BACKUP');
 el('#clear').onclick();
 assert(!storage.has('ticketly-lite-v1'));
 assert(!storage.has(legacy));
 assert.equal(el('#mail').value,'');
 storage.set(legacy,'OTHER_LEGACY_PRIVATE_BACKUP');
 el('#clear').onclick();
 assert(!storage.has(legacy));
});
test('Excel export is readable and corrupt ZIP CRC fails',async()=>{
 el('#sampleBtn').onclick();el('#parse').onclick();
 const blob=makeXlsx(vm.runInThisContext('records'));
 const ab=await blob.arrayBuffer();
 const parsed=await unzipXml(ab);
 const backup=parsed.get('xl/worksheets/sheet2.xml');
 assert(backup.includes('900000-000001'));
 assert(backup.includes('當選張數'));
 const b=new Uint8Array(ab);
 const mark=new TextEncoder().encode('900000-000001');
 let i=-1;for(let j=0;j<b.length-mark.length;j++){if(mark.every((v,k)=>b[j+k]===v)){i=j;break}}
 assert(i>=0,'expected order marker inside stored ZIP member');
 b[i]=b[i]===57?56:57;
 await assert.rejects(()=>unzipXml(b.buffer),/校驗碼/);
});
test('XML entities and deflate bombs are refused',async()=>{
 assert.throws(()=>parseSheet('<!DOCTYPE x [<!ENTITY a "secret">]><worksheet/>'),/不允許/);
 const zipped=zlib.deflateRawSync(Buffer.alloc(9*1024*1024,65));
 await assert.rejects(()=>inflateBounded(zipped,8*1024*1024),/過大/);
});
test('invalid Excel backup cannot alter saved entries',async()=>{
 const before=vm.runInThisContext('JSON.stringify(records)');
 const first=JSON.parse(before)[0];
 const bad={...first,date:'2027-02-30'};
 const blob=makeXlsx([bad]);
 await el('#file').onchange({target:{files:[{size:blob.size,arrayBuffer:()=>blob.arrayBuffer()}],value:'fake.xlsx'}});
 assert.match(el('#message').textContent,/匯入失敗/);
 assert.equal(vm.runInThisContext('JSON.stringify(records)'),before);
});
test('truncated and mutated ZIP metadata is safely rejected',async()=>{
 const rows=vm.runInThisContext('records');
 const valid=new Uint8Array(await makeXlsx(rows).arrayBuffer());
 let rejected=0,accepted=0;
 for(let i=0;i<160;i++){
  const b=valid.slice();
  const at=(i*157+31)%b.length;
  b[at]^=(i%251)+1;
  try{await unzipXml(b.buffer);accepted++}catch(e){rejected++;assert(e instanceof Error)}
 }
 assert.equal(rejected+accepted,160);
 assert(rejected>0);
});
test('oversized pasted email is refused before parsing',()=>{
 assert.throws(()=>parseMail('X'.repeat(2_000_001)),/郵件內容太大/);
});

test('merge keeps existing wins when incoming duplicate conflicts',()=>{
 const before=vm.runInThisContext('JSON.stringify(records)');
 const source=JSON.parse(before)[0];
 const changed={...source,won:0,lost:source.applied,amount:0};
 const merge=mergeKeepExisting(JSON.parse(before),[changed]);
 assert.equal(merge.added,0);assert.equal(merge.skipped,1);assert.equal(merge.conflicts,1);
 assert.deepEqual(merge.rows,JSON.parse(before));
});
test('shareable Excel excludes order IDs and backup XML entirely',async()=>{
 const original=vm.runInThisContext('records');
 const privateBlob=makeXlsx(original,true),shareBlob=makeXlsx(original,false);
 const privateZip=await unzipXml(await privateBlob.arrayBuffer());
 const shareZip=await unzipXml(await shareBlob.arrayBuffer());
 assert(privateZip.has('xl/worksheets/sheet2.xml'));
 assert(!shareZip.has('xl/worksheets/sheet2.xml'));
 const originalOrder=original[0].order;
 assert(!shareZip.get('xl/worksheets/sheet1.xml').includes(originalOrder));
 assert(shareZip.get('xl/worksheets/sheet1.xml').includes('星願'));
});
test('unwanted XML control chars are removed on email parse and Excel export',async()=>{
 const sample='■当選枚数：1枚\n■合計額：1,200円\n●申込番号：900000-999998\n商品名：【2月7日(日) 幕張メッセ】 AKB48 秋山\u000B由奈\uFFFE 第1部 【私物サイン】\n申込数：1枚　当選数：1枚　落選数：0枚\n小計：1,200円（単価1,200円）';
 const parsed=parseMail(sample);assert.equal(parsed.check.won,1);
 const sheet=(await unzipXml(await makeXlsx(parsed.items).arrayBuffer())).get('xl/worksheets/sheet2.xml');
 assert(!/[\u000B\uFFFE]/.test(sheet));
 const raw={...parsed.items[0],member:'Foo\u000B\uFFFE'};
 const old=(await unzipXml(await makeXlsx([raw]).arrayBuffer())).get('xl/worksheets/sheet2.xml');
 assert(!/[\u000B\uFFFE]/.test(old));
});
test('valid max amount can be exported without import validation mismatch',async()=>{
 const source=vm.runInThisContext('records')[0];
 const item={...source,order:'900000-919191',applied:101,won:101,lost:0,price:100000,amount:10100000};
 assert(validNumbers(item));
 const xml=(await unzipXml(await makeXlsx([item]).arrayBuffer())).get('xl/worksheets/sheet2.xml');
 assert(xml.includes('<v>10100000</v>'));
});
test('localStorage quota failure keeps records and pasted email untouched',()=>{
 const before=vm.runInThisContext('JSON.stringify(records)');
 el('#sampleBtn').onclick();const input=el('#mail').value;
 const prev=globalThis.localStorage.setItem;
 globalThis.localStorage.setItem=()=>{throw Error('quota exceeded')};
 try{el('#parse').onclick()}finally{globalThis.localStorage.setItem=prev}
 assert.equal(vm.runInThisContext('JSON.stringify(records)'),before);
 assert.equal(el('#mail').value,input);
 assert.match(el('#message').textContent,/儲存失敗/);
});
test('long malicious mail patterns do not stall the parser',()=>{
 const candidates=['商品名:'+'\n'.repeat(20000),'●申込番号：900000-000001\n商品名：【2月7日(日) 幕張メッセ】 AKB48 Foo 第1部\n申込数:1\n当選数:1\n'.repeat(4000)];
 for(const candidate of candidates){
  const t0=performance.now();assert.throws(()=>parseMail(candidate));assert(performance.now()-t0<1500);
 }
});
test('very wide daily schedule refuses export without making a huge sheet',()=>{
 const example=vm.runInThisContext('records[0]');
 const bad=Array.from({length:1025},(_,i)=>({...example,member:'member-'+i,order:'order-'+i,won:1,applied:1,lost:0,amount:example.price}));
 assert.throws(()=>makeXlsx(bad,false),/成員過多/);
});

test('corrupt STORE locks all writes and offers raw-data rescue',()=>{
 const previous=storage.get('ticketly-lite-v1');
 storage.set('ticketly-lite-v1','{INVALID PRIVATE RAW');
 load();
 assert.equal(vm.runInThisContext('storageLocked'),true);
 assert.equal(el('#rescue').hidden,false);
 el('#sampleBtn').onclick();el('#parse').onclick();
 assert.equal(storage.get('ticketly-lite-v1'),'{INVALID PRIVATE RAW');
 assert.match(el('#message').textContent,/停止|救援|儲存失敗/);
 el('#clear').onclick();
 assert.equal(storage.has('ticketly-lite-v1'),false);
 assert.equal(vm.runInThisContext('storageLocked'),false);
 if(previous!==undefined){storage.set('ticketly-lite-v1',previous);load();}
});
test('another tab change rejects stale in-memory snapshot',()=>{
 const old=vm.runInThisContext('JSON.stringify(records)');
 const after=JSON.stringify([...JSON.parse(old),{...JSON.parse(old)[0],order:'EXTERNAL-UPDATE',id:'EXTERNAL-UPDATE'}]);
 storage.set('ticketly-lite-v1',after);
 el('#sampleBtn').onclick();el('#parse').onclick();
 assert.equal(storage.get('ticketly-lite-v1'),after);
 assert.match(el('#message').textContent,/其他分頁/);
 load();
 assert.equal(vm.runInThisContext('JSON.stringify(records)'),JSON.stringify(reconcile(JSON.parse(after)).rows));
});
test('oversized and invalid-row localStorage is never silently truncated',()=>{
 const previous=storage.get('ticketly-lite-v1');
 storage.set('ticketly-lite-v1',JSON.stringify(Array(50001).fill(0)));
 load();assert.equal(vm.runInThisContext('storageLocked'),true);
 assert.equal(storage.get('ticketly-lite-v1'),JSON.stringify(Array(50001).fill(0)));
 storage.set('ticketly-lite-v1',JSON.stringify([{id:'a',member:'Broken',date:'2027-02-07'}]));
 load();assert.equal(vm.runInThisContext('storageLocked'),true);
 assert.equal(el('#rescue').hidden,false);
 if(previous!==undefined){storage.set('ticketly-lite-v1',previous);load();}
});
test('legacy amount mismatch accepted within numeric bounds',()=>{
 const current={...vm.runInThisContext('records[0]'),won:1,applied:1,lost:0,price:1200,amount:1180};
 assert.equal(validNumbers(current),false);
 assert.equal(validImportedNumbers(current),true);
});
test('duplicate mail items are detected before persistent save',()=>{
 const mail='■当選枚数：2枚\n■合計額：2,400円\n●申込番号：900000-555555\n';
 const product='商品名：【2月7日(日) 幕張メッセ】 AKB48 秋山 由奈 第1部 【私物サイン】\n申込数：1枚　当選数：1枚　落選数：0枚\n小計：1,200円（単価1,200円）\n';
 const p=parseMail(mail+product+product);
 assert.match(p.check.issues.join(';'),/重複抽選/);
});
test('pathological long title does not trigger unbounded regex backtracking',()=>{
 const start=performance.now();
 const info=parseTitle('【1月1日】 '+(' '.repeat(3500)),new Date('2026-10-13T00:00:00Z'));
 assert.equal(info,null);assert(performance.now()-start<100);
});

test('long order number cannot create a record that fails future backup',()=>{
 const hugeOrder='9'.repeat(2000);
 const source='■当選枚数：1枚\n■合計額：1,200円\n●申込番号：'+hugeOrder+'\n商品名：【2月7日(日) 幕張メッセ】 AKB48 秋山 由奈 第1部 【私物サイン】\n申込数：1枚　当選数：1枚　落選数：0枚\n小計：1,200円（単価1,200円）';
 const before=vm.runInThisContext('JSON.stringify(records)');
 el('#mail').value=source;el('#parse').onclick();
 assert.match(el('#message').textContent,/超出可備份|沒有成功辨識/);
 assert.equal(vm.runInThisContext('JSON.stringify(records)'),before);
});
test('invalid historical row blocks XLSX backup and surfaces raw rescue',()=>{
 const before=vm.runInThisContext('JSON.stringify(records)');
 const prior=JSON.parse(before);
 vm.runInThisContext('records[0].date="2027-02-30"');
 el('#rescue').hidden=true;
 el('#export').onclick();
 assert.match(el('#message').textContent,/匯出失敗/);
 assert.equal(el('#rescue').hidden,false);
 vm.runInThisContext('records=JSON.parse('+JSON.stringify(before)+')');
 assert.deepEqual(vm.runInThisContext('records'),prior);
});
test('locked and unreadable raw storage clear has an explicit data loss warning',()=>{
 const prev=storage.get('ticketly-lite-v1'),original=globalThis.confirm;
 const asked=[];
 storage.set('ticketly-lite-v1','{broken raw');
 load();
 globalThis.confirm=message=>{asked.push(message);return false};
 try{el('#clear').onclick()}finally{globalThis.confirm=original}
 assert.equal(storage.get('ticketly-lite-v1'),'{broken raw');
 assert.match(asked.join('\n'),/無法讀取的本機原始資料/);
 assert.match(asked.join('\n'),/永久遺失/);
 if(prev!==undefined){storage.set('ticketly-lite-v1',prev);load()}
});
