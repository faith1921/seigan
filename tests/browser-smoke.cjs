// Chromium end-to-end smoke with production-like Cloudflare CSP. Node 22, Chrome required.
'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),os=require('node:os');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'ticketly-smoke-'));
const csp=fs.readFileSync(path.join(root,'_headers'),'utf8').split('\n').find(x=>x.includes('Content-Security-Policy:')).trim().split('Content-Security-Policy:')[1].trim();
const files={'/src/cloud/codec.mjs':'src/cloud/codec.mjs','/src/cloud/config.mjs':'src/cloud/config.mjs','/src/cloud/controller.mjs':'src/cloud/controller.mjs','/src/cloud/draft-backup.mjs':'src/cloud/draft-backup.mjs','/src/cloud/mirror.mjs':'src/cloud/mirror.mjs','/src/cloud/auth-gate.mjs':'src/cloud/auth-gate.mjs','/src/ui/account-menu.mjs':'src/ui/account-menu.mjs','/src/ui/nav-drawer.mjs':'src/ui/nav-drawer.mjs','/src/ui/pull-refresh.mjs':'src/ui/pull-refresh.mjs','/src/ui/sync-dialog.mjs':'src/ui/sync-dialog.mjs','/src/push/client.mjs':'src/push/client.mjs','/src/ui/notification-center.mjs':'src/ui/notification-center.mjs','/src/ui/notify-shared.mjs':'src/ui/notify-shared.mjs','/src/ui/notify-page.mjs':'src/ui/notify-page.mjs','/src/ui/notification-settings.mjs':'src/ui/notification-settings.mjs','/src/ui/notify-admin.mjs':'src/ui/notify-admin.mjs','/src/ui/push-access.mjs':'src/ui/push-access.mjs','/vendor/firebase.js':'vendor/firebase.js','/firebase-config.json':'firebase-config.json','/src/services/migration.mjs':'src/services/migration.mjs','/src/services/source-links.mjs':'src/services/source-links.mjs','/src/domain/holdings.mjs':'src/domain/holdings.mjs','/src/services/year-review/wording.mjs':'src/services/year-review/wording.mjs','/':'index.html','/index.html':'index.html','/app.js':'app.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg','/icons/brand-star.webp':'icons/brand-star.webp','/icons/login-key.webp':'icons/login-key.webp','/src/main.mjs':'src/main.mjs','/src/domain/model.mjs':'src/domain/model.mjs','/src/domain/part-identity.mjs':'src/domain/part-identity.mjs','/src/import/official-details.mjs':'src/import/official-details.mjs','/src/import/official-mail.mjs':'src/import/official-mail.mjs','/src/import/pipeline.mjs':'src/import/pipeline.mjs','/src/import/withlive.mjs':'src/import/withlive.mjs','/src/providers/auth.mjs':'src/providers/auth.mjs','/src/providers/sync.mjs':'src/providers/sync.mjs','/src/storage/indexeddb.mjs':'src/storage/indexeddb.mjs','/src/utils/fingerprint.mjs':'src/utils/fingerprint.mjs','/src/services/recycle-bin.mjs':'src/services/recycle-bin.mjs','/src/utils/integers.mjs':'src/utils/integers.mjs','/src/services/backup.mjs':'src/services/backup.mjs','/src/services/schedule-export.mjs':'src/services/schedule-export.mjs','/src/services/calendar-export.mjs':'src/services/calendar-export.mjs','/src/services/statistics.mjs':'src/services/statistics.mjs','/src/services/tickets.mjs':'src/services/tickets.mjs','/src/services/projection-cache.mjs':'src/services/projection-cache.mjs','/src/storage/public-cache.mjs':'src/storage/public-cache.mjs','/src/services/reset.mjs':'src/services/reset.mjs','/src/sales/adapter.mjs':'src/sales/adapter.mjs','/src/sales/config.mjs':'src/sales/config.mjs','/src/ui/data-management.mjs':'src/ui/data-management.mjs','/src/ui/history.mjs':'src/ui/history.mjs','/src/ui/import.mjs':'src/ui/import.mjs','/src/ui/sales.mjs':'src/ui/sales.mjs','/src/ui/lottery-planner.mjs':'src/ui/lottery-planner.mjs','/src/ui/lottery-layout-model.mjs':'src/ui/lottery-layout-model.mjs','/src/services/lottery-planner.mjs':'src/services/lottery-planner.mjs','/src/services/lottery-planner-store.mjs':'src/services/lottery-planner-store.mjs','/src/ui/sales-model.mjs':'src/ui/sales-model.mjs','/src/ui/schedule.mjs':'src/ui/schedule.mjs','/src/ui/statistics.mjs':'src/ui/statistics.mjs','/src/domain/withlive-ledger.mjs':'src/domain/withlive-ledger.mjs','/src/services/member-directory.mjs':'src/services/member-directory.mjs','/src/services/withlive-reconcile.mjs':'src/services/withlive-reconcile.mjs','/src/services/withlive-stats.mjs':'src/services/withlive-stats.mjs','/src/services/withlive-import-guard.mjs':'src/services/withlive-import-guard.mjs','/src/ui/acquisition-stats.mjs':'src/ui/acquisition-stats.mjs','/src/ui/transfer-dialog.mjs':'src/ui/transfer-dialog.mjs','/src/ui/withlive-reconcile.mjs':'src/ui/withlive-reconcile.mjs'};
let chrome,server,ws,seq=0;const pending=new Map(),external=[],errors=[];
async function waitFor(f){for(let i=0;i<300;i++){try{let v=await f();if(v)return v}catch(e){}if(chrome&&chrome.exitCode!==null)throw Error(`browser process exited before readiness (code ${chrome.exitCode}, signal ${chrome.signalCode})`);await new Promise(r=>setTimeout(r,100))}throw Error('browser timeout after 30s')}
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,[resolve,reject]);ws.send(JSON.stringify({id,method,params}))});
async function evalJS(expression){const v=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(v.exceptionDetails)throw Error(JSON.stringify(v.exceptionDetails));return v.result.value}
async function reloadApp(){await evalJS("document.documentElement.dataset.appReady='pending'");await call('Page.reload',{ignoreCache:true});await waitFor(()=>evalJS("document.readyState==='complete' && document.documentElement.dataset.appReady==='true'"))}
async function main(){
 assert.match(csp,/connect-src 'self'/);assert.match(csp,/trusted-types ticketly-ui ticketly-xml/);assert.match(csp,/require-trusted-types-for 'script'/);assert.match(csp,/default-src 'none'/);assert.match(csp,/script-src 'self'/);assert.match(csp,/object-src 'none'/);assert.match(csp,/base-uri 'none'/);assert.match(csp,/form-action 'none'/);assert.match(csp,/frame-ancestors 'none'/);
 server=http.createServer((req,res)=>{const url=new URL(req.url||'/',`http://127.0.0.1`),file=files[url.pathname];if(url.pathname.startsWith('/api/sales/akb48-69th/')){const resource=url.pathname.split('/').pop(),fixture=path.join(root,'tests','fixtures','sales',`${resource}.json`);if(!['members','places','membersecs','entmasters'].includes(resource)){res.writeHead(404).end();return}res.writeHead(200,{'Content-Type':'application/json','X-Ticketly-Fetched-At':'2026-10-14T12:00:00.000Z','Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff'});res.end(fs.readFileSync(fixture));return}if(url.pathname==='/tests/fixtures/official-shop-application.txt'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff'});res.end(fs.readFileSync(path.join(root,'tests/fixtures/official-shop-application.txt')));return}if(!file){res.writeHead(404).end();return}const body=fs.readFileSync(path.join(root,file));res.writeHead(200,{'Content-Type':file.endsWith('.js')||file.endsWith('.mjs')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':file.endsWith('.webp')?'image/webp':'text/html','Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff'});res.end(body)});
 await new Promise((resolve,reject)=>{server.listen(0,'127.0.0.1',resolve);server.on('error',reject)});
 const url='http://127.0.0.1:'+server.address().port+'/',profile=path.join(temp,'profile');fs.mkdirSync(profile);
 chrome=spawn(process.env.CHROME_BIN||'/usr/bin/google-chrome',['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-allow-origins=*','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{detached:process.platform!=='win32',stdio:'ignore'});
 const port=await waitFor(()=>{const f=path.join(profile,'DevToolsActivePort');return fs.existsSync(f)?Number(fs.readFileSync(f,'utf8').split('\n')[0]):0});
 const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej});
 ws.onmessage=event=>{const m=JSON.parse(event.data);
 if(m.method==='Network.requestWillBeSent'&&m.params.request.url.startsWith('http')&&!m.params.request.url.startsWith(url))external.push(m.params.request.url);
 if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails?.text||'exception');
 if(m.method==='Log.entryAdded'&&/Content Security Policy|Trusted Types/i.test(m.params.entry.text||''))errors.push(m.params.entry.text);
 if(m.id&&pending.has(m.id)){const [res,rej]=pending.get(m.id);pending.delete(m.id);m.error?rej(Error(m.error.message)):res(m.result)}};
 await call('Page.enable');await call('Runtime.enable');await call('Network.enable');await call('Log.enable');
 await call('Page.navigate',{url});await waitFor(()=>evalJS("document.readyState==='complete' && typeof document.querySelector('#sampleBtn')?.onclick==='function' && document.documentElement.dataset.appReady==='true'"));
 assert.equal(await evalJS('document.title'),'星願💫推しごと');
 assert.equal(await evalJS("document.querySelector('.brand').getAttribute('aria-label')"),'星願💫推しごと');
 assert.equal(await evalJS("document.querySelector('.brand .brand-logo').getAttribute('src')"),'./icons/brand-star.webp','owner-provided artwork replaces the emoji');
 assert.equal(await evalJS("document.querySelector('.brand .brand-kanji').textContent"),'星願');
 assert.equal(await evalJS("document.querySelector('.brand .brand-oshigoto').textContent"),'推しごと');
 assert.equal(await evalJS("document.querySelector('.brand .brand-kana')"),null,'kana stays removed');
 assert.equal(await evalJS("document.querySelector('.app-tabs').getAttribute('aria-label')"),'星願 主要功能');
 const originalRaw=await evalJS("(()=>{const rows=[{id:'legacy-row-a',event:'AKB48 Official Shop盤',round:'第1次',order:'900000-DUPLICATE',date:'2025-04-11',venue:'東京',member:'測試成員',part:1,perk:'通常',kind:'現地',applied:2,won:2,lost:0,price:1200,amount:2400},{id:'legacy-row-b',event:'AKB48 Official Shop盤',round:'第1次',order:'900000-DUPLICATE',date:'2025-04-11',venue:'東京',member:'測試成員',part:1,perk:'通常',kind:'現地',applied:1,won:1,lost:0,price:1200,amount:1200}];const raw=JSON.stringify(rows);localStorage.setItem('ticketly-lite-v1',raw);return raw})()");
 await reloadApp();
 assert.equal(await evalJS("localStorage.getItem('ticketly-lite-v1')"),originalRaw,'opening the app must leave the raw source bytes untouched until an explicit legacy action or migration');
 await evalJS("document.querySelector('.legacy-tools').open=true");await waitFor(()=>evalJS("storeSnapshot===localStorage.getItem('ticketly-lite-v1')")).catch(async error=>{const state=await evalJS("({snapshot:typeof storeSnapshot==='undefined'?'undefined':storeSnapshot,raw:localStorage.getItem('ticketly-lite-v1'),opened:document.querySelector('.legacy-tools').open,appReady:document.documentElement.dataset.appReady})");throw new Error(`${error.message}; legacy inspection state=${JSON.stringify(state)}`)});
 assert.equal(await evalJS("localStorage.getItem('ticketly-lite-v1')"),originalRaw,'opening legacy tools must not rewrite the raw source during inspection');
 assert.equal(await evalJS("localStorage.getItem('ticketly-lite-v1-before-v05-reconcile')"),null,'inspection must not write the pre-reconciliation backup');
 await evalJS("document.querySelector('#sampleBtn').click();document.querySelector('#parse').click()");
 await waitFor(()=>evalJS("document.querySelector('#message').textContent.includes('新增 23')"));
 assert.equal(await evalJS("localStorage.getItem('ticketly-lite-v1-before-v05-reconcile')"),originalRaw,'the first explicit write must preserve the exact pre-dedup bytes');
 assert.notEqual(await evalJS("localStorage.getItem('ticketly-lite-v1')"),originalRaw,'the explicit write must persist the reconciled records');
 await evalJS("localStorage.removeItem('ticketly-lite-v1');localStorage.removeItem('ticketly-lite-v1-before-v05-reconcile')");
 await reloadApp();
 await evalJS("document.querySelector('.legacy-tools').open=true");await waitFor(()=>evalJS("storeSnapshot===localStorage.getItem('ticketly-lite-v1')"));
 assert.equal(await evalJS("document.querySelector('#schedule-tab').textContent"),'我的日程');
 assert.equal(await evalJS("document.querySelectorAll('.app-tabs [data-app-tab]').length"),7,'the notification route exists for Pro/Admin accounts');
 assert.deepEqual(await evalJS("[...document.querySelectorAll('.app-tabs [data-app-tab]:not([hidden])')].map(tab=>tab.textContent)"),['我的日程','匯入券數','抽選規劃','統計中心','販售情報','資料設定'],'Free sees only the existing six navigation items');
 assert.equal(await evalJS("document.querySelector('#notify-tab').hidden"),true,'Free does not see the notification entry');
 assert.equal(await evalJS("document.querySelector('.privacy')"),null,'redundant local-only header is gone');
 assert.equal(await evalJS("document.querySelector('.app-tabs #import-tab')!==null"),true,'import is the second primary navigation tab');
 assert.equal(await evalJS("document.querySelector('.app-tabs #import-tab').classList.contains('app-tab-add')"),false,'import uses normal navigation styling');
 assert.equal(await evalJS("document.querySelector('.statistics-advanced-results')"),null,'advanced statistics methodology block is gone');
 assert.equal(await evalJS("Boolean(document.querySelector('#lottery-tab')&&document.querySelector('#lottery-panel'))"),true,'accepted lottery planning tab is mounted');
 await evalJS("document.querySelector('#lottery-tab').click()");
 await waitFor(()=>evalJS("document.querySelectorAll('#lottery-root .lottery-member').length > 0"));
 assert.equal(await evalJS("document.querySelector('#lottery-root .lottery-import, #lottery-root [data-lottery-action=parse], #lottery-root .lottery-paste')"),null,'PR6 removed the entire pre-draw import interface');
 assert.equal(await evalJS("document.querySelector('#lottery-root .lottery-hero h2').textContent"),'✿ 抽選規劃');
 await evalJS("document.querySelector('#schedule-tab').click()");
 await evalJS("document.querySelector('#sampleBtn').click();document.querySelector('#parse').click()");
 assert.equal(await evalJS("document.querySelector('#totalWon').textContent"),'35');
 assert.equal(await evalJS("document.querySelector('#totalYen').textContent"),'¥42,000');
 const back=await evalJS("(async()=>{const before=JSON.stringify(records.map(r=>FIELDS.map(k=>r[k])));const shared=await unzipXml(await makeXlsx(records,false).arrayBuffer());if(shared.has('xl/worksheets/sheet2.xml'))throw Error('shared backup leaked');importMode='replace';window.confirm=()=>true;let blob=makeXlsx(records,true);await document.querySelector('#file').onchange({target:{files:[new File([blob],'private.xlsx')],value:'private.xlsx'}});return {same:JSON.stringify(records.map(r=>FIELDS.map(k=>r[k])))===before,message:document.querySelector('#message').textContent}})()");
 assert.equal(back.same,true,'backup must roundtrip under Trusted Types');
 const excelBrand=await evalJS("(async()=>{const sheets=await unzipXml(await makeXlsx(records,false).arrayBuffer());return sheets.get('xl/worksheets/sheet1.xml')})()");
 assert.match(excelBrand,/星願/,'Excel workbook visible title must use 星願');
 assert.doesNotMatch(excelBrand,/T I C K E T L Y/,'old English brand must be removed from Excel content');
 const rescued=await evalJS("(async()=>{const before=JSON.stringify(records.map(r=>FIELDS.map(k=>r[k]))),raw=JSON.stringify(records);importMode='replace';window.confirm=()=>true;await document.querySelector('#file').onchange({target:{files:[new File([raw],'rescue.txt',{type:'text/plain'})],value:'rescue.txt'}});return {same:JSON.stringify(records.map(r=>FIELDS.map(k=>r[k])))===before,msg:document.querySelector('#message').textContent}})()");
 assert.equal(rescued.same,true,'Emergency TXT rescue must restore its own JSON without losing ticket fields');
 const merged=await evalJS("(async()=>{const before=JSON.stringify(records),old=records[0],stale={...old,won:0,lost:old.applied,amount:0};importMode='merge';await document.querySelector('#file').onchange({target:{files:[new File([makeXlsx([stale])],'stale.xlsx')],value:'stale.xlsx'}});return JSON.stringify(records)===before&&document.querySelector('#message').textContent.includes('保留原紀錄')})()");
 assert.equal(merged,true,'merge must not overwrite');
 const wide=await evalJS("(async()=>{const original=makeXlsx(records),base=records[0];const many=Array.from({length:110},(_,i)=>({...base,member:'成員'+i,id:'test-'+i,order:'900000-'+i}));importMode='replace';window.confirm=()=>true;await document.querySelector('#file').onchange({target:{files:[new File([makeXlsx(many)],'wide.xlsx')],value:'wide.xlsx'}});const valid=records.length===110&&records[109].member==='成員109';await document.querySelector('#file').onchange({target:{files:[new File([original],'old.xlsx')],value:'old.xlsx'}});return valid&&records.length===23})()");
 assert.equal(wide,true,'110-member day must roundtrip');
 const legacy=await evalJS("(async()=>{const original=makeXlsx(records),p={...records[0],order:'900000-LEGACY',id:'legacy',applied:1,won:1,lost:0,price:1200,amount:1180};importMode='replace';window.confirm=()=>true;await document.querySelector('#file').onchange({target:{files:[new File([makeXlsx([p])],'legacy.xlsx')],value:'legacy.xlsx'}});const valid=records.length===1&&records[0].amount===1180&&document.querySelector('#message').textContent.includes('金額差異');await document.querySelector('#file').onchange({target:{files:[new File([original],'old.xlsx')],value:'old.xlsx'}});return valid&&records.length===23})()");
 assert.equal(legacy,true,'legacy amount mismatch must roundtrip');
 const maxAmount=await evalJS("(async()=>{const original=makeXlsx(records),p={...records[0],id:'max',order:'900000-MAX',applied:101,won:101,lost:0,price:100000,amount:10100000};importMode='replace';window.confirm=()=>true;await document.querySelector('#file').onchange({target:{files:[new File([makeXlsx([p])],'max.xlsx')],value:'max.xlsx'}});const valid=records.length===1&&records[0].amount===10100000;await document.querySelector('#file').onchange({target:{files:[new File([original],'old.xlsx')],value:'old.xlsx'}});return valid&&records.length===23})()");
 assert.equal(maxAmount,true,'maximum amount must restore');
 const sharedStrings=await evalJS("(()=>{const str='<sst xmlns=\"urn:test\"><si><t>秋山由奈</t></si></sst>';const xml='<worksheet xmlns=\"urn:test\"><sheetData><row><c r=\"A1\" t=\"s\"><v>0</v></c></row></sheetData></worksheet>';return parseSheet(xml,readSharedStrings(str))[0][0]==='秋山由奈'})()");
 assert.equal(sharedStrings,true,'sharedStrings references must be resolved');
 const safe=await evalJS("(()=>{records[0].member='<svg onload=window.__xss=1>';records[0].venue='<img src=x onerror=window.__xss=1>';render();return !document.querySelector('#groups svg')&&!document.querySelector('#groups img')&&!window.__xss})()");
 assert.equal(safe,true,'user markup must be escaped');
 await evalJS("document.querySelector('#clear').click()");
 assert.equal(await evalJS("document.querySelector('#results').hidden"),true);
 await evalJS("document.querySelector('#sales-tab').click()");
 await waitFor(()=>evalJS("document.querySelector('#sales-root .sales-state-fresh')?.textContent.includes('已取得')"));
 assert.equal(await evalJS("document.querySelectorAll('#sales-root .sales-date-accordion').length"),2,'sales results must start grouped by API date and venue');
 assert.equal(await evalJS("[...document.querySelectorAll('#sales-root .sales-date-accordion')].some(group=>group.open)"),false,'date accordions must start collapsed');
 assert.equal(await evalJS("document.querySelectorAll('#sales-root .sales-member-accordion, #sales-root .sales-part-row').length"),0,'collapsed dates must not render member or part details');
 assert.equal(await evalJS("document.querySelector('#sales-root .sales-summary').hidden"),true,'do not show meaningless global product-item totals');
 assert.ok(await evalJS("Boolean(document.querySelector('#sales-root .sales-workspace'))"),'sales sidebar and results must have separate stable workspace layout');
 assert.match(await evalJS("document.querySelector('#sales-root').textContent"),/剩餘少量/);
 assert.match(await evalJS("document.querySelector('#sales-root').textContent"),/未知/);
 assert.doesNotMatch(await evalJS("document.querySelector('#sales-root').textContent"),/剩餘\s*\d+|remainingCount/i);
 await evalJS("document.querySelector('#sales-root .sales-date-accordion summary').click()");
 await waitFor(()=>evalJS("document.querySelectorAll('#sales-root .sales-member-accordion').length===2"));
 assert.equal(await evalJS("[...document.querySelectorAll('#sales-root .sales-member-accordion')].some(member=>member.open)"),false,'members must remain collapsed after opening a date');
 assert.equal(await evalJS("document.querySelectorAll('#sales-root .sales-part-row').length"),0,'part rows must render only after a member opens');
 await evalJS("document.querySelector('#sales-root .sales-member-accordion summary').click()");
 await waitFor(()=>evalJS("document.querySelectorAll('#sales-root .sales-part-row').length===1"));
 assert.match(await evalJS("document.querySelector('#sales-root .sales-part-row').textContent"),/可申請|剩餘少量/);
 assert.match(await evalJS("document.querySelector('#sales-root .sales-part-row').textContent"),/通常/,'API product category must stay visible inside the section rows');
 await evalJS("document.querySelector('[data-sales-action=collapse-all]').click()");
 assert.equal(await evalJS("[...document.querySelectorAll('#sales-root .sales-date-accordion')].some(group=>group.open)"),false,'collapse all must close each date');
 await evalJS("document.querySelector('[data-sales-action=expand-all]').click()");
 assert.equal(await evalJS("[...document.querySelectorAll('#sales-root .sales-date-accordion')].every(group=>group.open)"),true,'expand all must open each date');
 assert.equal(await evalJS("[...document.querySelectorAll('#sales-root .sales-member-accordion')].some(member=>member.open)"),false,'expanding dates must not eagerly expand members');
 await evalJS("document.querySelector('[data-sales-action=collapse-all]').click()");
 await evalJS("document.querySelector('[data-sales-sort]').value='date-desc';document.querySelector('[data-sales-sort]').dispatchEvent(new Event('change',{bubbles:true}))");
 assert.equal(await evalJS("document.querySelector('#sales-root .sales-date-accordion').dataset.salesDate"),'2026-12-27','date descending sort must be visible');
 const salesInteraction=await evalJS(`(async()=>{
  const {createSalesView}=await import('/src/ui/sales.mjs');
  const root=document.createElement('div');root.id='sales-interaction-test';document.body.append(root);
  const makeRow=(id,member_id,place_id,section,privilege,status)=>({id,member_id,place_id,section,privilege,...({available:{soldout_flg:0,remaining_few:0},remaining_few:{soldout_flg:0,remaining_few:1},sold_out:{soldout_flg:true,remaining_few:false},unknown:{}}[status])});
  const data={members:[{member_id:1,member_name:'Aki'},{member_id:2,member_name:'Beni'},{member_id:3,member_name:'Zoe'},{member_id:4,member_name:'Coco'}],places:[
   {place_id:10,date:'2027-04-11',place:'東京ビッグサイト',sections:[1,2,3,10].map(section=>({section,section_name:'第'+section+'部',reception_time:'09:30',start_time:'10:00',end_time:'11:00'}))},
   {place_id:11,date:'2027-04-12',place:'大阪会場',sections:[{section:1,section_name:'第1部'}]},
  ],membersecs:[
   makeRow(1,1,10,1,'通常','available'),makeRow(2,1,10,2,'通常','available'),makeRow(3,1,10,10,'通常','remaining_few'),
   makeRow(4,2,10,1,'通常','sold_out'),makeRow(5,2,10,2,'通常','sold_out'),makeRow(6,2,10,3,'通常','remaining_few'),makeRow(7,2,10,10,'通常','unknown'),
   makeRow(8,3,10,1,'通常','available'),makeRow(9,3,10,2,'通常','available'),makeRow(10,3,10,3,'通常','available'),
   makeRow(11,1,10,1,'特典','sold_out'),makeRow(12,4,11,1,'通常','unknown'),
  ],entmasters:[]};
  let attempts=0;
  const view=createSalesView(root,{loadSnapshot:async()=>{attempts++;if(attempts===1)return {status:'unavailable',stale:false,data:null,fetchedAt:null,error:'mock offline'};return {status:'fresh',stale:false,data,fetchedAt:'2027-04-10T12:00:00.000Z',error:''}}});
  await view.ensureLoaded();
  const failure=root.querySelector('.sales-state-unavailable')?.textContent||'';
  root.querySelector('[data-sales-action=retry]').click();
  for(let n=0;n<100&&!root.querySelector('.sales-date-accordion');n++)await new Promise(resolve=>setTimeout(resolve,5));
  const loaded=root.querySelectorAll('.sales-date-accordion').length;
  const dates=[...root.querySelectorAll('.sales-date-accordion')];
  const initialCollapsed=dates.every(date=>!date.open);
  root.querySelector('[data-sales-sort]').value='member';root.querySelector('[data-sales-sort]').dispatchEvent(new Event('change',{bubbles:true}));
  const memberDate=root.querySelector('.sales-date-accordion[data-sales-date="2027-04-11"]');memberDate.querySelector('summary').click();
  const byName=[...memberDate.querySelectorAll('.sales-member-accordion')].map(member=>member.dataset.memberName);
  const aki=memberDate.querySelector('.sales-member-accordion[data-member-name="Aki"]');aki.querySelector('summary').click();
  const samePartItems=[...aki.querySelectorAll('.sales-part-row')].find(row=>row.querySelector('.sales-part-name')?.textContent==='第1部')?.textContent||'';
  root.querySelector('[data-sales-sort]').value='available';root.querySelector('[data-sales-sort]').dispatchEvent(new Event('change',{bubbles:true}));
  const byAvailable=[...root.querySelectorAll('.sales-date-accordion[data-sales-date="2027-04-11"] .sales-member-accordion')].map(member=>member.dataset.memberName);
  const dateFilter=root.querySelector('[data-sales-filter=date]');dateFilter.value='2027-04-12';dateFilter.dispatchEvent(new Event('change',{bubbles:true}));
  const byDate=[...root.querySelectorAll('.sales-date-accordion')].map(date=>date.dataset.salesDate);
  const placeFilter=root.querySelector('[data-sales-filter=place]');placeFilter.value='大阪会場';placeFilter.dispatchEvent(new Event('change',{bubbles:true}));
  const byPlace=root.querySelectorAll('.sales-date-accordion').length;
  root.querySelector('[data-sales-action=select-all-members]').click();
  const selectAllMembers=root.querySelectorAll('[data-sales-member-choice]:checked').length;
  root.querySelector('[data-sales-action=clear-members]').click();
  const emptyAfterClear=root.querySelectorAll('.sales-date-accordion').length===0;
  const memberFilter=root.querySelector('[data-sales-member-choice="4"]');memberFilter.checked=true;memberFilter.dispatchEvent(new Event('change',{bubbles:true}));
  const byMember=root.querySelector('.sales-results-heading')?.textContent||'';
  const sectionFilter=root.querySelector('[data-sales-filter=section]');sectionFilter.value='第10部';sectionFilter.dispatchEvent(new Event('change',{bubbles:true}));
  const bySection=root.querySelectorAll('.sales-date-accordion').length;
  const statusFilter=root.querySelector('[data-sales-filter=status]');statusFilter.value='sold_out';statusFilter.dispatchEvent(new Event('change',{bubbles:true}));
  const byStatus=root.querySelectorAll('.sales-date-accordion').length;
  const noResults=!!root.querySelector('.sales-empty');
  const hasClearChip=!!root.querySelector('.sales-filter-chip');
  root.querySelector('[data-sales-clear-filter=date]').click();
  const chipCleared=root.querySelector('[data-sales-filter=date]').value==='';
  root.querySelector('[data-sales-action=clear-filters]').click();
  const clearAllResetsControls=['date','place','section','status'].every(field=>{
   const control=root.querySelector('[data-sales-filter='+field+']');return control.value===(field==='status'?'all':'');
  });
  const persistedSelection=localStorage.getItem('ticketly:sales:selected-members:akb48-69th');
  root.querySelector('[data-sales-action=restore-all-members]').click();
  const restoreAllMembers=root.querySelectorAll('[data-sales-member-choice]:checked').length;
  return {failure,loaded,initialCollapsed,byName,byAvailable,samePartItems,byDate,byPlace,selectAllMembers,emptyAfterClear,byMember,bySection,byStatus,noResults,hasClearChip,chipCleared,clearAllResetsControls,restoreAllMembers,persisted:persistedSelection};
 })()`);
 assert.match(salesInteraction.failure,/mock offline/,'API error must be visible');
 assert.equal(salesInteraction.loaded,2,'retry must load and group the next snapshot');
 assert.equal(salesInteraction.selectAllMembers,4,'member picker must support selecting every member');
 assert.equal(salesInteraction.restoreAllMembers,4,'member picker must restore all members in one action');
 assert.equal(salesInteraction.initialCollapsed,true);
 assert.deepEqual(salesInteraction.byName,['Aki','Beni','Zoe'],'member sorting must be scoped to a date and venue');
 assert.deepEqual(salesInteraction.byAvailable,['Zoe','Aki','Beni'],'availability sorting must prioritize members with available parts');
 assert.match(salesInteraction.samePartItems,/通常.*可申請.*特典.*完售|特典.*完售.*通常.*可申請/,'different products in one part must retain their separate statuses');
 assert.deepEqual(salesInteraction.byDate,['2027-04-12'],'date filter must constrain the result list');
 assert.equal(salesInteraction.byPlace,1,'venue filter must constrain the result list');
 assert.equal(salesInteraction.emptyAfterClear,true,'cancel all member selections must produce an empty result');
 assert.match(salesInteraction.byMember,/1 個日期.*1 個部別/,'member checkbox must filter inside active date and venue');
 assert.equal(JSON.parse(salesInteraction.persisted).length,1,'member selection must persist in local storage only');
 assert.equal(salesInteraction.bySection,0,'part filter must apply with other active filters');
 assert.equal(salesInteraction.byStatus,0,'status filter must apply with other active filters');
 assert.equal(salesInteraction.noResults,true,'empty filter matches need an explicit empty state');
 assert.equal(salesInteraction.hasClearChip,true,'active filters must be removable chips');
 assert.equal(salesInteraction.chipCleared,true,'removing a chip must also reset its matching control');
 assert.equal(salesInteraction.clearAllResetsControls,true,'clear all must reset every filter control');

 // Part cards must be compact and identical whether browsing by date or by member.
 // Measure real card rectangles, not just presence of CSS declarations.
 for(const width of [320,375,900,1100,1440]){
   await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<700});
   const layouts=await evalJS("(()=>{\n const root=document.querySelector('#sales-interaction-test');\n const mode=root.querySelector('[data-sales-browse]');\n mode.value='date';mode.dispatchEvent(new Event('change',{bubbles:true}));\n const date=root.querySelector('.sales-date-accordion[data-sales-date=\"2027-04-11\"]');\n date.querySelector(':scope>summary').click();\n const member=[...date.querySelectorAll('.sales-member-accordion')].find(e=>e.dataset.memberName==='Aki');\n member.querySelector(':scope>summary').click();\n const inspect=container=>{\n  const list=container.querySelector('.sales-part-list');\n  const cards=[...list.querySelectorAll(':scope>.sales-part-row')];\n  const bounds=list.getBoundingClientRect();\n  const rects=cards.map(el=>el.getBoundingClientRect());\n  return {\n   columns:getComputedStyle(list).gridTemplateColumns.trim().split(/\\s+/).length,\n   count:cards.length,\n   semanticCards:cards.every(el=>el.tagName==='ARTICLE'),\n   contained:rects.every(r=>r.left>=bounds.left-2&&r.right<=bounds.right+2),\n   equalRowFirstTwo:Math.abs(rects[0].top-rects[1].top)<2,\n   equalRowThird:Math.abs(rects[0].top-rects[2].top)<2,\n   richProducts:cards[0].querySelectorAll('.sales-product-status').length===2,\n   statuses:cards[0].textContent,\n   hasTimes:cards.every(el=>Boolean(el.querySelector('.sales-part-time'))),\n   miniHeights:rects.map(r=>Math.round(r.height)),\n   noAccentBars:cards.every(el=>parseFloat(getComputedStyle(el).borderTopWidth)<=1.1),\n   inlineHeading:cards.every(el=>{const h=el.querySelector('.sales-part-card-heading');return !!h&&!!h.querySelector('.sales-part-name')&&!!h.querySelector('.sales-part-time')}),\n   simpleProductStyle:cards.every(el=>[...el.querySelectorAll('.sales-product-status')].every(p=>getComputedStyle(p).backgroundColor==='rgba(0, 0, 0, 0)')),\n   overflow:document.documentElement.scrollWidth>innerWidth\n  };\n };\n const byDate=inspect(member);\n mode.value='member';mode.dispatchEvent(new Event('change',{bubbles:true}));\n const group=root.querySelector('.sales-member-group[data-member-name=\"Aki\"]');\n group.querySelector(':scope>summary').click();\n const dateInMember=group.querySelector('.sales-member-accordion');\n dateInMember.querySelector(':scope>summary').click();\n const byMember=inspect(dateInMember);\n return {byDate,byMember};\n})()");
   const expected=width>=1000?3:width>=700?2:1;
   for(const [mode,layout] of Object.entries(layouts)){
     assert.equal(layout.columns,expected,`${mode} at ${width}px must have ${expected} part-card columns`);
     assert.equal(layout.count,3,`${mode} must show all three part cards`);
     assert.equal(layout.semanticCards,true,`${mode} must render semantic card items`);
     assert.equal(layout.contained,true,`${mode} cards must stay inside their accordion`);
     assert.equal(layout.equalRowFirstTwo,expected>1,`${mode} first two cards must share row only on tablet/desktop`);
     assert.equal(layout.equalRowThird,expected===3,`${mode} all three cards must share row only on desktop`);
     assert.equal(layout.richProducts,true,`${mode} must preserve multiple product statuses within a single part`);
     assert.match(layout.statuses,/可申請/);
     assert.match(layout.statuses,/完售/);
     assert.equal(layout.hasTimes,true,`${mode} preserves per-part time labels`);
      assert.equal(layout.inlineHeading,true,`${mode} part and time share a compact heading`);
      assert.equal(layout.noAccentBars,true,`${mode} removes colored card-top bars`);
      assert.equal(layout.simpleProductStyle,true,`${mode} removes redundant product bubbles`);
      assert.ok(layout.miniHeights.every(height=>height<=102),`${mode} cards must be genuinely small at ${width}px; heights ${layout.miniHeights.join(',')}`);
     assert.equal(layout.overflow,false,`${mode} must not horizontally overflow at ${width}px`);
   }
 }
 await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});

 const lazySales=await evalJS(`(async()=>{
  const {createSalesView}=await import('/src/ui/sales.mjs');
  const root=document.createElement('div');root.id='sales-large-test';document.body.append(root);
  localStorage.removeItem('ticketly:sales:selected-members:akb48-69th');
  const sections=Array.from({length:3545},(_,index)=>({section:index+1,section_name:'第'+(index+1)+'部'}));
  const slots=sections.map((section,index)=>({id:index+1,member_id:1,place_id:1,section:section.section,privilege:'通常',soldout_flg:0,remaining_few:0}));
  const data={members:[{member_id:1,member_name:'大量資料成員'}],places:[{place_id:1,date:'2027-04-11',place:'東京ビッグサイト',sections}],membersecs:slots,entmasters:[]};
  const view=createSalesView(root,{loadSnapshot:async()=>({status:'fresh',stale:false,data,fetchedAt:'2027-04-10T12:00:00.000Z',error:''})});await view.ensureLoaded();
  const collapsed={dateCount:root.querySelectorAll('.sales-date-accordion').length,
    memberCount:root.querySelectorAll('.sales-member-accordion').length,
    partCount:root.querySelectorAll('.sales-part-row').length,
    summary:root.querySelector('.sales-date-accordion .sales-date-metrics')?.textContent};
  root.querySelector('.sales-date-accordion summary').click();
  const member=root.querySelector('.sales-member-accordion');const before=member.querySelectorAll('.sales-part-row').length;member.querySelector('summary').click();
  return {collapsed,before,after:member.querySelectorAll('.sales-part-row').length,total:Number(member.querySelector('.sales-more-parts')?.dataset.remainingParts||0),expandButton:!!member.querySelector('.sales-more-parts')};
 })()`);
 assert.deepEqual(lazySales,{collapsed:{dateCount:1,memberCount:0,partCount:0,summary:'成員1部別3545'},before:0,after:50,total:3495,expandButton:true},'3,545 parts must not generate member/product DOM until the date is opened, and sections remain bounded');
 await evalJS("document.querySelector('#import-tab').click()");
 assert.equal(await evalJS("document.querySelector('#import-panel h2').textContent"),'匯入券數');
 assert.equal(await evalJS("document.querySelector('#import-root select')"),null,'source selection must not be required');
 assert.equal(await evalJS("document.querySelector('#import-root [data-import-action=preview]')"),null,'general ticket import must not expose a preview step');
 await evalJS("(async()=>{document.querySelector('#import-root .import-textarea').value=await (await fetch('/tests/fixtures/official-shop-application.txt')).text();document.querySelector('#import-root [data-import-action=submit]').click();document.querySelector('#import-root [data-import-action=submit]').click()})()");
 await waitFor(()=>evalJS("document.querySelector('#import-root .import-status').textContent==='已新增 12 張券'"));
 assert.equal(await evalJS("document.querySelector('#import-root .import-textarea').value"),'','successful one-click import must clear the pasted source');
 const importedShopCounts=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),snapshot=await t.loadTicketSnapshot(await s.openTicketlyDb());return {lots:snapshot.ticketLots.length,won:snapshot.ticketLots.reduce((sum,row)=>sum+(row.wonQuantity||0),0)}})()");
 assert.deepEqual(importedShopCounts,{lots:7,won:12},'Shop ticket message must count newly written wins, not rows or applications');
 await evalJS("(async()=>{document.querySelector('#import-root .import-textarea').value=await (await fetch('/tests/fixtures/official-shop-application.txt')).text();document.querySelector('#import-root [data-import-action=submit]').click()})()");
 await waitFor(()=>evalJS("/^已更新 \\d+ 筆既有資料，沒有新增券。$/.test(document.querySelector('#import-root .import-status').textContent)"));
 assert.equal(await evalJS("document.querySelector('#import-root .import-textarea').value"),'','a refreshed import must not show a false new-ticket count');
 await evalJS("document.querySelector('#import-root .import-textarea').value='這不是有效的來源資料';document.querySelector('#import-root [data-import-action=submit]').click()");
 await waitFor(()=>evalJS("document.querySelector('#import-root .import-status').textContent.includes('無法辨識')"));
 assert.equal(await evalJS("document.querySelector('#import-root .import-textarea').value"),'這不是有效的來源資料','failed imports must preserve their raw text');
 await evalJS("document.querySelector('#import-root .import-textarea').value=['お話し会','参加済','渡邉葵心','サインA','2026-07-19','4部','14:15~15:15（日本時間）','7枚','未使用'].join('\\n');document.querySelector('#import-root [data-import-action=submit]').click()");
 await waitFor(()=>evalJS("document.querySelector('#import-root .import-status').textContent==='已新增 7 張券'"));
 assert.equal(await evalJS("document.querySelector('#import-root .import-partial-warning').hidden"),true,'plain WithLIVE sign labels must not trigger a false composition warning');
 const importedSignA=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),snapshot=await t.loadTicketSnapshot(await s.openTicketlyDb()),row=snapshot.ticketLots.find(item=>item.ownedQuantity===7);return {member:snapshot.members.find(item=>item.id===row.memberId)?.name,quantity:row.ownedQuantity,label:row.ticketComposition?.[0]?.type}})()");
 assert.deepEqual(importedSignA,{member:'渡邉葵心',quantity:7,label:'サインA'});
 await evalJS("document.querySelector('#statistics-tab').click()");
 assert.match(await evalJS("document.querySelector('#statistics-root').textContent"),/成員累積券數排行/);
 assert.equal(await evalJS("document.querySelector('#statistics-root .statistics-overview-ranking .statistics-rank-count').textContent"),'共 8 張','Shop wins and WithLIVE quantities should enter legacy compact ranking');
 await evalJS("document.querySelector('#statistics-root [data-statistics-compare-member]:not(:disabled)').checked=true;document.querySelector('#statistics-root [data-statistics-compare-member]:not(:disabled)').dispatchEvent(new Event('change',{bubbles:true}))");
 await waitFor(()=>evalJS("document.querySelectorAll('#statistics-root .statistics-chart-line').length===1"));
 assert.equal(await evalJS("document.querySelectorAll('#statistics-root .statistics-chart-line').length"),1,'a selected member must have an independent comparison line');
 await evalJS("document.querySelector('#statistics-root [data-statistics-filter=measure]').value='daily';document.querySelector('#statistics-root [data-statistics-filter=measure]').dispatchEvent(new Event('change',{bubbles:true}))");
 assert.equal(await evalJS("document.querySelectorAll('#statistics-root .statistics-chart-line').length"),1,'switching daily/cumulative mode must preserve the selected member series');
 await evalJS("document.querySelector('#statistics-root [data-statistics-detail-member]').click()");
 assert.equal(await evalJS("!!document.querySelector('#statistics-root .statistics-member-detail')"),true,'clicking a member rank must show its detailed records');
 const multiMemberChart=await evalJS("(async()=>{const {calculateStatistics}=await import('/src/services/statistics.mjs'),{renderStatistics}=await import('/src/ui/statistics.mjs'),root=document.createElement('div');root.id='statistics-chart-test';document.body.append(root);const snapshot={members:[{id:'chart-a',name:'成員甲'},{id:'chart-b',name:'成員乙'}],events:[{id:'chart-event-a',name:'握手會',date:'2026-01-01',dateConfidence:'confirmed',format:'physical',activityType:'handshake'},{id:'chart-event-b',name:'握手會',date:'2026-01-03',dateConfidence:'confirmed',format:'physical',activityType:'handshake'}],applications:[],sourceLinks:[],deletedRecords:[],ticketLots:[{id:'chart-lot-a',eventId:'chart-event-a',eventDate:'2026-01-01',dateConfidence:'confirmed',memberId:'chart-a',ownedQuantity:2,attendedQuantity:0,remainingQuantity:2,participationStatus:'unattended',source:{kind:'withlive_physical'}},{id:'chart-lot-b',eventId:'chart-event-b',eventDate:'2026-01-03',dateConfidence:'confirmed',memberId:'chart-a',ownedQuantity:1,attendedQuantity:0,remainingQuantity:1,participationStatus:'unattended',source:{kind:'withlive_physical'}},{id:'chart-lot-c',eventId:'chart-event-b',eventDate:'2026-01-03',dateConfidence:'confirmed',memberId:'chart-b',ownedQuantity:4,attendedQuantity:0,remainingQuantity:4,participationStatus:'unattended',source:{kind:'withlive_physical'}}]};const result=calculateStatistics(snapshot);window.__chartFixtureResult=result;renderStatistics(root,result,{measure:'cumulative'},{compareMemberIds:['chart-a','chart-b']});return {lines:root.querySelectorAll('.statistics-chart-line').length,legend:[...root.querySelectorAll('.statistics-legend-item')].map(item=>item.textContent),points:root.querySelectorAll('.statistics-chart-point').length}})()");
 assert.deepEqual(multiMemberChart,{lines:2,legend:['成員乙','成員甲'],points:4},'multi-member chart must draw one independent line per member on the shared date axis');

 const selectedChart=await evalJS("(()=>{const root=document.querySelector('#statistics-chart-test'),{renderStatistics}=window.__chartUi||{};return Boolean(root.querySelector('[data-statistics-chart-date=chartFrom]'))})()");
 assert.equal(selectedChart,true,'chart has a date-range selector');

  const datePickerUi=await evalJS("(()=>{const picker=document.querySelector('#statistics-chart-test .statistics-chart-date-picker'),summary=picker.querySelector('summary'),menu=picker.querySelector('.statistics-chart-date-options');for(let n=0;n<25;n++){const button=document.createElement('button');button.textContent='2027-01-'+String(n+1).padStart(2,'0');button.className='statistics-chart-date-option';menu.append(button)}picker.open=true;const css=getComputedStyle(menu);return {nativeSelect:!!document.querySelector('#statistics-chart-test select[data-statistics-chart-date]'),rows:menu.children.length,maxHeight:parseFloat(css.maxHeight),actualHeight:menu.getBoundingClientRect().height,scrollable:menu.scrollHeight>menu.clientHeight,summary:summary.textContent}})()");
  assert.equal(datePickerUi.nativeSelect,false,'chart dates must use a compact menu, not a long native select popup');
  assert.ok(datePickerUi.maxHeight<=224 && datePickerUi.actualHeight<=226,'date dropdown is capped to about seven rows');
  assert.equal(datePickerUi.scrollable,true,'extra dates scroll inside the popup rather than lengthening the page');
  await evalJS("document.querySelector('#statistics-chart-test .statistics-chart-date-picker').open=false");
 const croppedChart=await evalJS("(async()=>{const {renderStatistics}=await import('/src/ui/statistics.mjs'),root=document.querySelector('#statistics-chart-test'),result=window.__chartFixtureResult;renderStatistics(root,result,{measure:'cumulative',chartFrom:'2026-01-03',chartTo:'2026-01-03'},{compareMemberIds:['chart-a','chart-b'],specialSummary:{byMember:new Map([['chart-a',2],['chart-b',0]]),pendingByMember:new Map([['chart-a',1],['chart-b',2]])}});return {inputs:[...root.querySelectorAll('[data-statistics-chart-date]')].map(node=>node.dataset.statisticsChartValue),points:[...root.querySelectorAll('.statistics-chart-point')].map(node=>node.getAttribute('aria-label')),wins:[...root.querySelectorAll('.statistics-rank-win')].map(node=>node.textContent),buttons:root.querySelectorAll('[data-statistics-chart-action]').length}})()");
 assert.deepEqual(croppedChart.inputs,['2026-01-03','2026-01-03'],'chart date picker keeps selected bounds');
 assert.equal(croppedChart.points.length,2,'date viewport hides earlier SVG points');
 assert.ok(croppedChart.points.some(label=>label.includes('成員甲 · 2026-01-03：3 張')),'cumulative count retains events before the selected start date');
 assert.deepEqual(croppedChart.wins,['中選 2 張'],'only nonzero special wins appear in rank cards');

  const cardRows=await evalJS("(()=>{const row=[...document.querySelectorAll('#statistics-chart-test .statistics-rank-row')].find(x=>x.querySelector('.statistics-rank-win'));const head=row.querySelector('.statistics-rank-heading'),count=row.querySelector('.statistics-rank-count'),footer=row.querySelector('.statistics-rank-footer'),unused=footer.querySelector('.statistics-rank-unused'),compare=footer.querySelector('.statistics-compare-choice');const pos=node=>node.getBoundingClientRect();return {parts:[...row.children].map(n=>n.classList[0]),winInHeading:!!head.querySelector('.statistics-rank-win'),compareInFooter:!!compare,unusedInFooter:!!unused,total:count.textContent,topAligned:Math.abs(pos(head).top-pos(count).top)<20,bottomBelow:pos(unused).top>=pos(head).bottom-1,rightEdgeGap:Math.abs(pos(count).right-pos(unused).right),divider:getComputedStyle(footer).borderTopWidth}})()");
  assert.equal(cardRows.rightEdgeGap<1,true,'total and unused must share the same right edge (desktop)');
  assert.equal(cardRows.divider,'0px','no dividing rule between the rank card rows');
  assert.deepEqual({...cardRows,rightEdgeGap:undefined,divider:undefined},{parts:['statistics-rank-heading','statistics-rank-count','statistics-rank-footer'],winInHeading:true,compareInFooter:true,unusedInFooter:true,total:'共 3 張',topAligned:true,bottomBelow:true,rightEdgeGap:undefined,divider:undefined},'member, wins, total on first row; compare and unused on second row');
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:3,mobile:true});
  const mobileRankAlignment=await evalJS("(()=>{const row=[...document.querySelectorAll('#statistics-chart-test .statistics-rank-row')].find(x=>x.querySelector('.statistics-rank-win'));const count=row.querySelector('.statistics-rank-count').getBoundingClientRect(),unused=row.querySelector('.statistics-rank-unused').getBoundingClientRect();return {gap:Math.abs(count.right-unused.right),overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth}})()");
  assert.ok(mobileRankAlignment.gap<1,'total and unused counts must right-align on mobile');
  assert.ok(mobileRankAlignment.overflow<=1,'rank cards must not overflow a 390px viewport');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 assert.equal(croppedChart.buttons,5,'zoom in/out, pan left/right and reset are available');

 await evalJS("document.querySelector('#import-tab').click()");
 await evalJS("document.querySelector('#data-tab').click()");
 assert.equal(await evalJS("document.querySelector('#data-management-root').textContent.includes('登入與同步')"),false,'retired login and sync panel is removed');

 const exportsUi=await evalJS("(()=>{const root=document.querySelector('#data-management-root'),b=[...root.querySelectorAll('.data-actions [data-data-action^=export-]')];return {labels:b.map(x=>x.textContent),styles:b.map(x=>({background:getComputedStyle(x).backgroundColor})),info:root.querySelector('.data-section-content .export-help')?.textContent||'',status:root.querySelector('.data-section-content .data-status')?.textContent||''}})()");
 assert.deepEqual(exportsUi.labels,['匯出未參加券日程（Excel）','匯出 Google 日曆（.ics）','下載完整 JSON 備份'],'all three offline exports are available together');
 assert.ok(exportsUi.styles.every(x=>x.background==='rgb(255, 255, 255)'),'export controls must use white, not solid pink/red backgrounds');
 assert.match(exportsUi.info,/日本時間|時段/,'export help mentions the now-known session times');
 assert.match(exportsUi.status,/不會上傳/,'export files are generated in the browser only');

 assert.equal(await evalJS("document.querySelector('#data-management-root .import-textarea')"),null,'paste imports must live outside data settings');
 const recycledShopMember=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db),lot=snapshot.ticketLots.find(row=>row.source?.kind==='official_shop_details'&&!row.deletedAt);if(!lot)throw Error('no Official Shop ticket lot to recycle');const member=snapshot.members.find(row=>row.id===lot.memberId)?.name;await t.softDeleteTicket(db,lot.id,snapshot.revision);return member})()");
 await reloadApp();
 assert.equal(await evalJS("document.querySelector('#history-tab')"),null,'redundant history navigation is removed');
 const applicationRecords=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');return t.joinApplicationHistoryRows(await t.loadTicketSnapshot(await s.openTicketlyDb())).length})()");
 assert.equal(applicationRecords,2,'unrepresented applications remain stored after deleting a Shop ticket');
 await evalJS("document.querySelector('#import-tab').click();document.querySelector('#import-root .import-textarea').value='';");
 await evalJS("(async()=>{document.querySelector('#import-root .import-textarea').value=await (await fetch('/tests/fixtures/official-shop-application.txt')).text();document.querySelector('#import-root [data-import-action=submit]').click()})()");
 await waitFor(()=>evalJS("/^已更新 \\d+ 筆既有資料，沒有新增券。$/.test(document.querySelector('#import-root .import-status').textContent)"));
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db),member=snapshot.members[0];await s.transact(db,['events','ticketLots'],snapshot.revision,tx=>{tx.objectStore('events').put({id:'date-confirm-event',name:'日期確認測試活動',date:null,dateText:'日期待確認',dateConfidence:'unknown',venue:'東京',format:'physical',activityType:'handshake'});tx.objectStore('ticketLots').put({id:'date-confirm-target',eventId:'date-confirm-event',eventDate:null,eventDateText:'日期待確認',dateConfidence:'unknown',memberId:member.id,part:1,benefit:'通常',format:'physical',activityType:'handshake',ownedQuantity:2,attendedQuantity:0,remainingQuantity:2,participationStatus:'unattended',notes:'',source:{kind:'manual',sourceRecordId:'date-confirm-target'},deletedAt:null});tx.objectStore('ticketLots').put({id:'date-confirm-sibling',eventId:'date-confirm-event',eventDate:null,eventDateText:'日期待確認',dateConfidence:'unknown',memberId:member.id,part:2,benefit:'通常',format:'physical',activityType:'handshake',ownedQuantity:1,attendedQuantity:0,remainingQuantity:1,participationStatus:'unattended',notes:'',source:{kind:'manual',sourceRecordId:'date-confirm-sibling'},deletedAt:null})})})()");
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db),member=snapshot.members[0];await s.transact(db,['deletedRecords','ticketLots'],snapshot.revision,tx=>{tx.objectStore('ticketLots').put({id:'date-confirm-deleted',eventId:'date-confirm-event',eventDate:'2026-10-01',eventDateText:'2026-10-01',dateConfidence:'confirmed',memberId:member.id,part:3,benefit:'通常',format:'physical',activityType:'handshake',ownedQuantity:1,attendedQuantity:0,remainingQuantity:1,participationStatus:'unattended',notes:'',source:{kind:'manual',sourceRecordId:'date-confirm-deleted'},deletedAt:'2026-10-13T00:00:00.000Z'});tx.objectStore('deletedRecords').put({id:'date-confirm-deletion',originalId:'date-confirm-deleted',deletedAt:'2026-10-13T00:00:00.000Z',restoredAt:null,status:'active',history:[]})})})()");
 await reloadApp();
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db);await t.updateTicket(db,'date-confirm-target',{confirmEventDate:true,eventDate:'2026-11-20'},snapshot.revision)})()");
 const confirmedEventDate=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),snapshot=await t.loadTicketSnapshot(await s.openTicketlyDb());return {event:snapshot.events.find(row=>row.id==='date-confirm-event'),lots:snapshot.ticketLots.filter(row=>row.eventId==='date-confirm-event'&&!row.deletedAt).map(row=>({date:row.eventDate,text:row.eventDateText,confidence:row.dateConfidence,audit:row.userEdits?.eventDate?.value})),deletedLot:snapshot.ticketLots.find(row=>row.id==='date-confirm-deleted')}})()");
 assert.equal(confirmedEventDate.event.date,'2026-11-20','confirmed date must update the shared event');
 assert.equal(confirmedEventDate.event.dateConfidence,'confirmed');
 assert.equal(confirmedEventDate.lots.length,2);
 assert.ok(confirmedEventDate.lots.every(row=>row.date==='2026-11-20'&&row.text==='2026-11-20'&&row.confidence==='confirmed'&&row.audit==='2026-11-20'),'all sibling tickets must inherit the confirmed event date with an audit trail');
 assert.equal(confirmedEventDate.deletedLot.eventDate,'2026-10-01','date confirmation must leave the soft-deleted ticket unchanged');
 await reloadApp();
 await evalJS("document.querySelector('#data-tab').click()");
 assert.match(await evalJS("document.querySelector('#data-management-root [data-deletion-id=date-confirm-deletion]')?.parentElement?.textContent"),/2026-11-20/,'settings recycle bin must use confirmed event date');
 await evalJS("window.confirm=()=>true");
 const xlsxSchedule=await evalJS("(async()=>{const {mapUnattendedScheduleRows}=await import('/src/services/schedule-export.mjs');const snapshot={events:[{id:'xlsx-event',name:'合成活動',date:'2026-12-26',dateConfidence:'confirmed',venue:'東京'}],members:[{id:'xlsx-member',name:'未參加測試'},{id:'xlsx-attended-member',name:'已參加測試'}],ticketLots:[{id:'private-ticket-id',eventId:'xlsx-event',eventDate:'2026-12-26',dateConfidence:'confirmed',memberId:'xlsx-member',part:1,ownedQuantity:2,remainingQuantity:2,participationStatus:'unattended',source:{kind:'withlive_physical',sourceRecordId:'SYNTHETIC_ORDER'}},{id:'history-ticket',eventId:'xlsx-event',eventDate:'2025-12-26',dateConfidence:'confirmed',memberId:'xlsx-attended-member',part:2,ownedQuantity:1,attendedQuantity:1,remainingQuantity:0,participationStatus:'attended'}]};const rows=mapUnattendedScheduleRows(snapshot,{today:'2026-10-14'});const blob=TicketlyTools.exportSchedule(rows);const zip=await unzipXml(await blob.arrayBuffer());const xml=zip.get('xl/worksheets/sheet1.xml');return {rows:rows.length,hiddenBackup:zip.has('xl/worksheets/sheet2.xml'),hasUnattended:xml.includes('未參加測試'),hasAttended:xml.includes('已參加測試'),hasOrder:xml.includes('SYNTHETIC_ORDER')||xml.includes('private-ticket-id')}})()");
 assert.deepEqual(xlsxSchedule,{rows:1,hiddenBackup:false,hasUnattended:true,hasAttended:false,hasOrder:false});
 await evalJS("URL.__ticketlyOriginalCreateObjectURL=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.__lastTicketlyDownload=blob;return URL.__ticketlyOriginalCreateObjectURL(blob)};document.querySelector('[data-data-action=export-json]').click()");
 await waitFor(()=>evalJS("document.querySelector('#data-management-root .data-status')?.textContent.includes('完整 JSON 備份已在此瀏覽器產生')"));
 assert.equal(await evalJS("document.querySelector('[data-data-action=export-json]').disabled"),false,'JSON backup export must remain repeatable');
 const jsonBackup=await evalJS("(async()=>{const doc=JSON.parse(await window.__lastTicketlyDownload.text());return {format:doc.format,ticketLots:doc.data.ticketLots.length,hasMigrationSetting:doc.data.settings.some(x=>x.key==='v1Migration'),hasPrivateOrder:JSON.stringify(doc).includes('900000-SYNTHETIC')}})()");
 assert.equal(jsonBackup.format,'ticketly-v2-json');
 assert.equal(jsonBackup.hasMigrationSetting,false);
 assert.equal(jsonBackup.hasPrivateOrder,false);
 assert.ok(jsonBackup.ticketLots>0,'JSON backup must include tickets and history');
 await evalJS("(async()=>{const picker=document.querySelector('#data-management-root .import-view input[type=file]'),file=new File([await window.__lastTicketlyDownload.text()],'ticketly-backup.json',{type:'application/json'});Object.defineProperty(picker,'files',{configurable:true,value:[file]});picker.dispatchEvent(new Event('change'))})()");
 await waitFor(()=>evalJS("document.querySelector('#data-management-root .import-status').textContent.includes('備份已驗證，確認後將取代本機現有紀錄')"));
 const concurrentEdit=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db),lot=snapshot.ticketLots[0];await s.transact(db,['ticketLots'],snapshot.revision,tx=>{const store=tx.objectStore('ticketLots');store.put({...lot,notes:'較新的編輯不可被舊備份覆蓋'})});return {revision:snapshot.revision+1,id:lot.id}})()");
 await evalJS("document.querySelector('#data-management-root [data-import-action=restore]').click()");
 const staleRestoreMessage=await waitFor(()=>evalJS("(()=>{const value=document.querySelector('#data-management-root .import-status').textContent;return value.includes('資料已在其他分頁更新')?value:null})()"));
 assert.match(staleRestoreMessage,/重新選擇備份/);
 const retainedEdit=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db);return {revision:snapshot.revision,note:snapshot.ticketLots.find(row=>row.id==="+JSON.stringify(concurrentEdit.id)+")?.notes}})()");
 assert.deepEqual(retainedEdit,{revision:concurrentEdit.revision,note:'較新的編輯不可被舊備份覆蓋'},'stale JSON restore must retain a concurrent ticket edit');
 const appOnlyInput=['応募詳細','----','イベント名： 【第1販売 第4次申込】AKB48 69thシングル「テスト」Official Shop盤','申込番号： 900001-SYNTHETIC-APP','抽選状況： 抽選済み','抽選結果： 落選','申込数： 2','当選数： 0','合計金額： 0円','【4月11日 東京ビッグサイト】測試成員 第1部 【色紙サイン】','- 単価:1,200円','- 申込数:2','- 当選数:0','小計:0円','合計： 0円'].join('\n');
 const appOnlyResult=await evalJS(`(async()=>{const {createImportView}=await import('/src/ui/import.mjs'),s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snapshot=await t.loadTicketSnapshot(db),root=document.createElement('div');root.id='application-only-import-test';document.body.append(root);const view=createImportView(root,{getDb:()=>db,getSnapshot:()=>snapshot,onSaved:async()=>{}});root.querySelector('.import-textarea').value=${JSON.stringify(appOnlyInput)};await view.import();return {status:root.querySelector('.import-status').textContent,text:root.querySelector('.import-textarea').value}})()`);
 assert.deepEqual(appOnlyResult,{status:'申請結果已保存，沒有新增券。',text:''},'application-only success must clear pasted text without inventing a ticket count');
 await evalJS("document.querySelector('#sales-tab').click()");
 await waitFor(()=>evalJS("document.querySelector('#sales-root .sales-state-fresh')?.textContent.includes('已取得')"));
 const responsive=[];
 for(const width of [320,375,390,430,768,1024,1280,1440,1920]){
  await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:width<768?3:1,mobile:width<768});
   await evalJS("document.querySelector('#statistics-tab').click()");
   responsive.push(await evalJS("(()=>{const nav=document.querySelector('.app-tabs'),box=nav.getBoundingClientRect(),filter=document.querySelector('#statistics-root .winning-filter-bar'),limit=filter.getBoundingClientRect(),dates=[...filter.querySelectorAll('.winning-filter-choice>summary')].map(node=>node.getBoundingClientRect());return {configuredWidth:"+width+",width:innerWidth,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,navWidth:Math.round(box.width),navBottom:Math.round(box.bottom),navPosition:getComputedStyle(nav).position,navHeight:Math.round(box.height),drawerHidden:getComputedStyle(document.querySelector('#nav-drawer')).visibility==='hidden',inDrawer:nav.closest('#nav-drawer')!==null,navTabs:[...nav.querySelectorAll('.app-tab:not([hidden])')].map(tab=>{const r=tab.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}}),brandFits:(()=>{const r=document.querySelector('.brand').getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1})(),datesContained:dates.length===3&&dates.every(date=>date.left>=limit.left-0.5&&date.right<=limit.right+0.5),dateControls:[...filter.querySelectorAll('.winning-filter-choice>summary')].map(node=>{const input=node.getBoundingClientRect(),label=node.closest('.winning-filter-choice').getBoundingClientRect(),card=limit;return {fits:input.left>=label.left-0.5&&input.right<=label.right+0.5&&input.left>=card.left-0.5&&input.right<=card.right+0.5}}),active:document.querySelector('.app-tabs [data-app-tab][aria-selected=true]')?.textContent}})()"));
 }
  assert.ok(responsive.filter(layout=>layout.width<768).every(layout=>layout.navTabs.length===6&&layout.inDrawer&&layout.drawerHidden&&layout.navPosition==='static'&&layout.navTabs.every(tab=>tab.height>=44)&&layout.navTabs.every((tab,i,all)=>i===0||tab.y>=all[i-1].y+all[i-1].height)),`mobile navigation should be six vertically stacked touch targets in the hidden left drawer: ${JSON.stringify(responsive)}`);
  assert.ok(responsive.every(layout=>layout.brandFits),`brand title overflows at mobile width: ${JSON.stringify(responsive)}`);
  assert.ok(responsive.every(layout=>layout.dateControls.length===3&&layout.dateControls.every(date=>date.fits)),`individual native date inputs overflow the input label or card: ${JSON.stringify(responsive)}`);
  assert.ok(responsive.every(layout=>layout.datesContained),`date filters overflow their card: ${JSON.stringify(responsive)}`);
 assert.ok(responsive.every(layout=>layout.scrollWidth<=layout.width),`responsive layout overflow: ${JSON.stringify(responsive)}`);
 assert.ok(responsive.filter(layout=>layout.width<768).every(layout=>layout.drawerHidden&&layout.navPosition==='static'),'mobile navigation must be hidden off-canvas, not fixed at the bottom');
 assert.ok(responsive.filter(layout=>layout.width>=768).every(layout=>layout.navPosition==='sticky'),'desktop navigation must use the sidebar layout');
 await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});

 // Sales desktop columns + category/sort integrated inside filters.
 await evalJS("document.querySelector('#sales-tab').click()");
 await waitFor(()=>evalJS("document.querySelector('#sales-root .sales-state-fresh')?.textContent.includes('已取得')"));
 const salesLayout=await evalJS("(()=>{const controls=document.querySelector('#sales-root .sales-control-section'),tools=controls?.querySelector(':scope > .sales-tools'),panel=controls?.querySelector(':scope > .sales-filter-panel'),workspace=document.querySelector('#sales-root .sales-workspace'),group=document.querySelector('#sales-root .sales-date-accordion');if(!group)return {integrated:!!tools,columns:0};if(!group.open)group.querySelector('summary').click();const list=group.querySelector('.sales-date-content .sales-member-list'),a=controls.getBoundingClientRect(),b=workspace.getBoundingClientRect();return {integrated:!!tools,columns:list?getComputedStyle(list).gridTemplateColumns.trim().split(' ').length:0,onTop:a.bottom<=b.top+2,fullWidth:Math.abs(a.left-b.left)<=2&&Math.abs(a.right-b.right)<=2,first:controls.firstElementChild===tools,second:controls.children[1]===panel}})()");
 assert.deepEqual(salesLayout,{integrated:true,columns:1,onTop:true,fullWidth:true,first:true,second:true},'date-mode member accordion must span full width so its expanded part cards have room to form three columns');
  const unified=await evalJS("(()=>{const c=document.querySelector('.sales-control-section'),t=c.querySelector(':scope>.sales-tools'),p=c.querySelector(':scope>.sales-filter-panel'),m=p.querySelector('.sales-member-picker'),cr=c.getBoundingClientRect(),tr=t.getBoundingClientRect(),pr=p.getBoundingClientRect(),mr=m.getBoundingClientRect();return {onePanel:getComputedStyle(c).display==='flex',toolFull:Math.abs(tr.left-cr.left)<=2&&Math.abs(tr.right-cr.right)<=2,filterFull:Math.abs(pr.left-cr.left)<=2&&Math.abs(pr.right-cr.right)<=2,stacked:pr.top>=tr.bottom-2,memberAfter:mr.top>=tr.bottom-2,noSeparateHeader:!c.querySelector('.sales-filter-summary'),order:[...t.querySelectorAll('.filter-field>span')].map(e=>e.textContent)}})()");
  assert.deepEqual(unified,{onePanel:true,toolFull:true,filterFull:true,stacked:true,memberAfter:true,noSeparateHeader:true,order:['分類','排序','活動日期','場地','部別','販售狀態']},'sort, filtering and collapsed member chooser must physically be one vertically ordered full-width panel');
  const six=await evalJS("(()=>{const bar=document.querySelector('.sales-control-section>.sales-tools'),inputs=[...bar.querySelectorAll('.filter-field')],rects=inputs.map(el=>el.getBoundingClientRect()),row=Math.max(...rects.map(r=>r.top))-Math.min(...rects.map(r=>r.top)),widths=rects.map(r=>r.width);return {count:inputs.length,columns:getComputedStyle(bar).gridTemplateColumns.trim().split(/\\s+/).length,sameRow:row<=2,equalWidths:Math.max(...widths)-Math.min(...widths)<=3}})()");
  assert.deepEqual(six,{count:6,columns:6,sameRow:true,equalWidths:true},'all six equal-width desktop selects must appear in a single real row');
  const salesControls=await evalJS("(()=>{const bar=document.querySelector('#sales-root .sales-control-section>.sales-tools'),labels=[...bar.querySelectorAll('.filter-field>span')].map(x=>x.textContent),picker=document.querySelector('#sales-root .sales-member-picker');return {labels,pickerClosed:!picker.open,pickerHeight:Math.round(picker.getBoundingClientRect().height),memberOptions:picker.querySelectorAll('[data-sales-member-choice]').length}})()");
  assert.deepEqual(salesControls.labels,['分類','排序','活動日期','場地','部別','販售狀態'],'sorting and filtering must have equal prominence in one toolbar');
  assert.equal(salesControls.pickerClosed,true,'the long member chooser must start collapsed');
  assert.ok(salesControls.pickerHeight<=65,`member picker must be a compact single-row summary until opened, not a giant list: ${salesControls.pickerHeight}px`);
  await evalJS("document.querySelector('#sales-root .sales-member-picker>summary').click()");
  await waitFor(()=>evalJS("document.querySelector('#sales-root .sales-member-picker').open"));
  assert.ok(salesControls.memberOptions>=1,'opening the member picker must expose the official member choices');
  await evalJS("document.querySelector('#sales-root .sales-member-picker>summary').click()");
 for (const width of [320,375,768,1280,1440]) {
  await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<768});
  const areas=await evalJS("(()=>{const c=document.querySelector('.sales-control-section').getBoundingClientRect(),bar=document.querySelector('.sales-control-section>.sales-tools'),t=bar.getBoundingClientRect(),p=document.querySelector('.sales-control-section>.sales-filter-panel').getBoundingClientRect(),b=document.querySelector('.sales-workspace').getBoundingClientRect(),r=[...bar.querySelectorAll('.filter-field')].map(el=>el.getBoundingClientRect());return {top:c.bottom<=b.top+2,aligned:Math.abs(c.left-b.left)<=2&&Math.abs(c.right-b.right)<=2,stacked:p.top>=t.bottom-2,fullWidth:Math.abs(t.left-c.left)<=2&&Math.abs(t.right-c.right)<=2&&Math.abs(p.left-c.left)<=2&&Math.abs(p.right-c.right)<=2,columns:getComputedStyle(bar).gridTemplateColumns.trim().split(/\\s+/).length,sixOnOneRow:Math.abs(r[0].top-r[5].top)<=2,overflow:document.documentElement.scrollWidth>window.innerWidth}})()");
  assert.deepEqual(areas,{top:true,aligned:true,stacked:true,fullWidth:true,columns:width>=1100?6:width>=768?3:2,sixOnOneRow:width>=1100,overflow:false},`sales six equal desktop columns and responsive rows must not overflow at ${width}px`);
 }
 await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 // PR6 browser acceptance: multiple independent dates and a genuine three-column comparison.
 await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 const plannerFixture=await evalJS("(async()=>{\n const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');\n const root=document.createElement('section');root.id='lottery-approved-test';root.style.maxWidth='1100px';document.body.append(root);\n localStorage.removeItem('ticketly:lottery-planner:members:akb48-69th');localStorage.removeItem('ticketly:lottery-planner:dates:akb48-69th');\n const data={\n  members:[{member_id:1,member_name:'成員甲'},{member_id:2,member_name:'成員乙'}],\n  places:[{place_id:11,date:'2030-04-11',place:'東京',sections:[{section:5,section_name:'第5部'}]},{place_id:12,date:'2030-04-12',place:'東京',sections:[{section:3,section_name:'第3部'}]}],\n  membersecs:[{id:1,member_id:1,place_id:11,section:5,privilege:'サインA',soldout_flg:0,remaining_few:0},{id:2,member_id:2,place_id:11,section:5,privilege:'サインB',soldout_flg:1,remaining_few:0},{id:3,member_id:1,place_id:12,section:3,privilege:'通常',soldout_flg:0,remaining_few:0}],\n  entmasters:[]\n };\n const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');\n const view=createLotteryPlannerView(root,{\n  getDb:()=>window.__ticketlyTestDb,getSnapshot:()=>({revision:window.__ticketlyTestRevision}),\n  getHoldings:()=>[{memberName:'成員甲',eventDate:'2030-04-11',venue:'東京',part:5,ownedQuantity:2,remainingQuantity:2,recordType:'ticket'}],\n  loadSales:async()=>({status:'fresh',data})\n });\n window.__ticketlyTestDb=await openTicketlyDb();window.__ticketlyTestRevision=await new Promise((resolve,reject)=>{const r=window.__ticketlyTestDb.transaction(['settings'],'readonly').objectStore('settings').get('databaseRevision');r.onsuccess=()=>resolve(r.result?.value||0);r.onerror=()=>reject(r.error);});await view.ensureLoaded();\n const days=[...root.querySelectorAll('.lottery-day')],trio=days[0]?.querySelector('.lottery-triptych');\n return {dates:days.length,venueLabels:days.map(day=>day.querySelector('.lottery-day-venue')?.textContent),firstOpen:days[0]?.open,secondOpen:days[1]?.open,\n  columns:trio?getComputedStyle(trio).gridTemplateColumns.trim().split(/\\s+/).length:0,\n  headings:[...(trio?.querySelectorAll('.lottery-column-heading strong')||[])].map(n=>n.textContent),\n  heldText:trio?.querySelector('.lottery-col-schedule')?.textContent||'',\n  preDrawControls:root.querySelectorAll('.lottery-import,[data-lottery-action=parse],[data-lottery-action=confirm]').length,\n  memberPicker:!!root.querySelector('details.lottery-picker'),datePicker:!!root.querySelector('details.lottery-date-picker')}\n})()");
 assert.deepEqual([plannerFixture.dates,plannerFixture.firstOpen,plannerFixture.secondOpen,plannerFixture.columns],[2,false,false,0],'all lottery dates must start collapsed with no heavy triptych DOM');
 assert.deepEqual(plannerFixture.headings,[]);
 assert.deepEqual(plannerFixture.venueLabels,['東京','東京'],'each lottery date shows the official venue even when collapsed');
 assert.equal(plannerFixture.heldText,'');
 await evalJS("document.querySelector('#lottery-approved-test .lottery-day:nth-child(1)>summary').click()");
 await waitFor(()=>evalJS("document.querySelector('#lottery-approved-test .lottery-day:nth-child(1)').open && !!document.querySelector('#lottery-approved-test .lottery-day:nth-child(1) .lottery-triptych')"));
 const firstExpanded=await evalJS("(()=>{const trio=document.querySelector('#lottery-approved-test .lottery-day:nth-child(1) .lottery-triptych');return {columns:getComputedStyle(trio).gridTemplateColumns.trim().split(/\\s+/).length,headings:[...trio.querySelectorAll('.lottery-column-heading strong')].map(x=>x.textContent),held:trio.querySelector('.lottery-col-schedule').textContent}})()");
 assert.equal(firstExpanded.columns,3,'desktop lottery decision columns only render on expansion');
 assert.deepEqual(firstExpanded.headings,['現在販售','目前行程','預計抽選']);
 assert.match(firstExpanded.held,/成員甲/);
 assert.match(firstExpanded.held,/2 張/);
 assert.equal(plannerFixture.preDrawControls,0,'no pending application import UI');
 assert.equal(plannerFixture.memberPicker&&plannerFixture.datePicker,true,'both member and date multi-select are present');
 await evalJS("document.querySelector('#lottery-approved-test .lottery-day:nth-child(2)>summary').click()");
 await waitFor(()=>evalJS("document.querySelector('#lottery-approved-test .lottery-day:nth-child(2)').open && !!document.querySelector('#lottery-approved-test .lottery-day:nth-child(2) .lottery-triptych')"));
 assert.equal(await evalJS("document.querySelectorAll('#lottery-approved-test .lottery-day[open]').length"),2,'user can intentionally open multiple dates at once');
 await evalJS("document.querySelector('#lottery-approved-test .lottery-day:nth-child(1)>summary').click()");
 await waitFor(()=>evalJS("!document.querySelector('#lottery-approved-test .lottery-day:nth-child(1)').open && !document.querySelector('#lottery-approved-test .lottery-day:nth-child(1) .lottery-triptych')"));
 assert.equal(await evalJS("document.querySelector('#lottery-approved-test .lottery-day:nth-child(2)').open"),true,'closing one date must preserve another expanded date');
 await evalJS("document.querySelector('#lottery-approved-test').remove()");
 
 // Cancellation preserves records; confirmed reset clears all local Ticketly stores and owned keys.
 await reloadApp();
 await evalJS("document.querySelector('#data-tab').click();document.querySelector('.data-danger-section').open=true;localStorage.setItem('ticketly-lite-v1','synthetic');localStorage.setItem('ticketly-lite-v1-before-v05-reconcile','synthetic-backup');localStorage.setItem('ticketly:sales:selected-members:akb48-69th','[1,2]');localStorage.setItem('ticketly:lottery-planner:members:akb48-69th','[3,4]');localStorage.setItem('ticketly:lottery-planner:dates:akb48-69th','[\"2030-04-11\"]');localStorage.setItem('test:unrelated-site-value','keep-me')");
 const previousLots=await evalJS("(async()=>{const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');return (await loadTicketSnapshot(await openTicketlyDb())).ticketLots.length})()");
 assert.ok(previousLots>0,'records exist before destructive reset');
 await evalJS("window.prompt=()=>{throw Error('full reset must never ask for typed input')};window.__clearConfirmCalls=0;window.confirm=()=>{window.__clearConfirmCalls++;return false};document.querySelector('[data-data-action=clear-all-data]').click()");
 await waitFor(()=>evalJS("document.querySelectorAll('dialog.sync-dialog').length===1"));
 await evalJS("document.querySelector('dialog.sync-dialog [data-sync-choice=cancel]').click()");
 await waitFor(()=>evalJS("document.querySelector('.data-danger-section .data-status').textContent.includes('已取消清空')"));
 assert.equal(await evalJS("window.__clearConfirmCalls"),0,'cancel flow presents exactly one (in-page) confirmation');
 assert.equal(await evalJS("(async()=>{const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');return (await loadTicketSnapshot(await openTicketlyDb())).ticketLots.length})()"),previousLots,'cancel preserves all records');
 await evalJS("window.__clearConfirmCalls=0;window.confirm=()=>{window.__clearConfirmCalls++;return true};document.querySelector('[data-data-action=clear-all-data]').click()");
 await waitFor(()=>evalJS("document.querySelectorAll('dialog.sync-dialog').length===1"));
 await evalJS("document.querySelector('dialog.sync-dialog [data-sync-choice=yes]').click()");
 await waitFor(()=>evalJS("document.querySelector('.data-danger-section .data-status').textContent.includes('已全部清空')"));
 assert.equal(await evalJS("window.__clearConfirmCalls"),0,'confirmed reset requires only one (in-page) confirmation');
 const cleared=await evalJS("(async()=>{const {openTicketlyDb,TICKETLY_STORES}=await import('/src/storage/indexeddb.mjs');const db=await openTicketlyDb();return new Promise((resolve,reject)=>{const tx=db.transaction(TICKETLY_STORES,'readonly'),sizes={};for(const name of TICKETLY_STORES){const request=tx.objectStore(name).getAll();request.onsuccess=()=>{sizes[name]=request.result.length};}tx.oncomplete=()=>resolve({sizes,v1:localStorage.getItem('ticketly-lite-v1'),v1Backup:localStorage.getItem('ticketly-lite-v1-before-v05-reconcile'),sales:localStorage.getItem('ticketly:sales:selected-members:akb48-69th'),lottery:localStorage.getItem('ticketly:lottery-planner:members:akb48-69th'),lotteryDates:localStorage.getItem('ticketly:lottery-planner:dates:akb48-69th'),unrelated:localStorage.getItem('test:unrelated-site-value')});tx.onerror=()=>reject(tx.error)})})()");
 assert.equal(Object.keys(cleared.sizes).length,9,'every IndexedDB store is checked');
 assert.ok(Object.entries(cleared.sizes).every(([name,count])=>name==='settings'?count===1:count===0),'reset left records in a store');
 assert.deepEqual([cleared.v1,cleared.v1Backup,cleared.sales,cleared.lottery,cleared.lotteryDates,cleared.unrelated],[null,null,null,null,null,'keep-me'],'only Ticketly localStorage keys removed');
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'PASS',checks:['Pink Dream navigation labels','one-click automatic-source import and actual ticket counts','WithLIVE sign-label quantity regression','ranking and multi-member statistics chart','sales date/member/section hierarchy','checkbox member selection, select all, restore all and local persistence','bounded lazy rendering for 3,545 part rows','XLSX and JSON backup safety','history edit/delete/recycle safety','CSP and Trusted Types','responsive widths 320–1920','no horizontal overflow or external network'],responsive,errors:errors.length}));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
 try{ws?.close()}catch(e){}
 if(chrome&&chrome.exitCode===null){
  try{process.kill(process.platform==='win32'?chrome.pid:-chrome.pid,'SIGKILL')}catch(e){chrome.kill('SIGKILL')}
  await new Promise(resolve=>{if(chrome.exitCode!==null){resolve();return}chrome.once('close',resolve);setTimeout(resolve,2000)})
 }
 server?.close();
  try{fs.rmSync(temp,{recursive:true,force:true,maxRetries:15,retryDelay:120})}catch(e){console.error('Browser profile cleanup:',e.message)}
});
