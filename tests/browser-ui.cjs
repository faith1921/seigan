// Chromium end-to-end smoke with production-like Cloudflare CSP. Node 22, Chrome required.
'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),os=require('node:os');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'ticketly-smoke-'));
const csp=fs.readFileSync(path.join(root,'_headers'),'utf8').split('\n').find(x=>x.includes('Content-Security-Policy:')).trim().split('Content-Security-Policy:')[1].trim();
const files={'/src/cloud/codec.mjs':'src/cloud/codec.mjs','/src/cloud/config.mjs':'src/cloud/config.mjs','/src/cloud/controller.mjs':'src/cloud/controller.mjs','/src/cloud/draft-backup.mjs':'src/cloud/draft-backup.mjs','/src/cloud/mirror.mjs':'src/cloud/mirror.mjs','/src/cloud/auth-gate.mjs':'src/cloud/auth-gate.mjs','/src/push/client.mjs':'src/push/client.mjs','/src/ui/notification-center.mjs':'src/ui/notification-center.mjs','/src/ui/notify-shared.mjs':'src/ui/notify-shared.mjs','/src/ui/notify-page.mjs':'src/ui/notify-page.mjs','/src/ui/notification-settings.mjs':'src/ui/notification-settings.mjs','/src/ui/notify-admin.mjs':'src/ui/notify-admin.mjs','/src/ui/push-access.mjs':'src/ui/push-access.mjs','/src/ui/account-menu.mjs':'src/ui/account-menu.mjs','/src/ui/nav-drawer.mjs':'src/ui/nav-drawer.mjs','/src/ui/pull-refresh.mjs':'src/ui/pull-refresh.mjs','/src/ui/sync-dialog.mjs':'src/ui/sync-dialog.mjs','/vendor/firebase.js':'vendor/firebase.js','/firebase-config.json':'firebase-config.json','/src/services/migration.mjs':'src/services/migration.mjs','/src/services/source-links.mjs':'src/services/source-links.mjs','/src/domain/holdings.mjs':'src/domain/holdings.mjs','/src/services/year-review/wording.mjs':'src/services/year-review/wording.mjs','/':'index.html','/index.html':'index.html','/app.js':'app.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg','/icons/brand-star.webp':'icons/brand-star.webp','/icons/login-key.webp':'icons/login-key.webp','/src/main.mjs':'src/main.mjs','/src/domain/model.mjs':'src/domain/model.mjs','/src/domain/part-identity.mjs':'src/domain/part-identity.mjs','/src/import/official-details.mjs':'src/import/official-details.mjs','/src/import/official-mail.mjs':'src/import/official-mail.mjs','/src/import/pipeline.mjs':'src/import/pipeline.mjs','/src/import/withlive.mjs':'src/import/withlive.mjs','/src/providers/auth.mjs':'src/providers/auth.mjs','/src/providers/sync.mjs':'src/providers/sync.mjs','/src/storage/indexeddb.mjs':'src/storage/indexeddb.mjs','/src/utils/fingerprint.mjs':'src/utils/fingerprint.mjs','/src/services/recycle-bin.mjs':'src/services/recycle-bin.mjs','/src/utils/integers.mjs':'src/utils/integers.mjs','/src/services/backup.mjs':'src/services/backup.mjs','/src/services/schedule-export.mjs':'src/services/schedule-export.mjs','/src/services/calendar-export.mjs':'src/services/calendar-export.mjs','/src/services/statistics.mjs':'src/services/statistics.mjs','/src/services/tickets.mjs':'src/services/tickets.mjs','/src/services/projection-cache.mjs':'src/services/projection-cache.mjs','/src/storage/public-cache.mjs':'src/storage/public-cache.mjs','/src/services/reset.mjs':'src/services/reset.mjs','/src/sales/adapter.mjs':'src/sales/adapter.mjs','/src/sales/config.mjs':'src/sales/config.mjs','/src/ui/data-management.mjs':'src/ui/data-management.mjs','/src/ui/history.mjs':'src/ui/history.mjs','/src/ui/import.mjs':'src/ui/import.mjs','/src/ui/sales.mjs':'src/ui/sales.mjs','/src/ui/lottery-planner.mjs':'src/ui/lottery-planner.mjs','/src/ui/lottery-layout-model.mjs':'src/ui/lottery-layout-model.mjs','/src/services/lottery-planner.mjs':'src/services/lottery-planner.mjs','/src/services/lottery-planner-store.mjs':'src/services/lottery-planner-store.mjs','/src/ui/sales-model.mjs':'src/ui/sales-model.mjs','/src/ui/schedule.mjs':'src/ui/schedule.mjs','/src/ui/statistics.mjs':'src/ui/statistics.mjs','/src/domain/withlive-ledger.mjs':'src/domain/withlive-ledger.mjs','/src/services/member-directory.mjs':'src/services/member-directory.mjs','/src/services/withlive-reconcile.mjs':'src/services/withlive-reconcile.mjs','/src/services/withlive-stats.mjs':'src/services/withlive-stats.mjs','/src/services/withlive-import-guard.mjs':'src/services/withlive-import-guard.mjs','/src/ui/acquisition-stats.mjs':'src/ui/acquisition-stats.mjs','/src/ui/transfer-dialog.mjs':'src/ui/transfer-dialog.mjs','/src/ui/withlive-reconcile.mjs':'src/ui/withlive-reconcile.mjs'};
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

 // Regression: a queued native <details> toggle must not replace +/- between pointerdown and click.
 const stepperFirstTap = await evalJS(`(async()=>{
   const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');
   const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');
   const {saveLotteryDrafts,loadLotteryDrafts}=await import('/src/services/lottery-planner-store.mjs');
   const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');
   const slug='akb48-69th',db=await openTicketlyDb();
   const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
   const until=async read=>{for(let i=0;i<500;i++){if(read())return true;await sleep(10)}return false};
   // The number is shown before the save finishes, so storage is polled instead of read once.
   const storedBy=async check=>{for(let i=0;i<500;i++){if(check(await loadLotteryDrafts(db)))return true;await sleep(10)}return false};
   const sales={status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',data:{
     members:[{member_id:'tap-member',member_name:'第一下測試'}],
     places:[{place_id:'tap-place',date:'2027-01-31',place:'オンラインお話し会',sections:[{section:3}]}],
     membersecs:[{id:'tap-slot',member_id:'tap-member',place_id:'tap-place',
       section:3,privilege:'【サインB】',soldout_flg:false,remaining_few:true}],
     entmasters:[]}};
   let snapshot=await loadTicketSnapshot(db),view;
   const root=document.createElement('div');document.body.append(root);
   const quantity=()=>root.querySelector('.lottery-row .lottery-step-number')?.textContent;
   try {
     await saveLotteryDrafts(db,[],snapshot.revision);
     snapshot=await loadTicketSnapshot(db);
     view=createLotteryPlannerView(root,{getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],
       loadSales:async()=>sales,onSaved:async()=>{snapshot=await loadTicketSnapshot(db);view.updateFromSnapshot();}});
     await view.ensureLoaded();
     root.querySelector('[data-lottery-action="select-all"]').click();
     root.querySelector('[data-lottery-action="select-all-dates"]').click();
     const date=root.querySelector('details.lottery-day');
     if(!date)throw Error('Missing synthetic lottery day');
     date.open=true;
     if(!await until(()=>Boolean(root.querySelector('.lottery-row [data-lottery-action="plus"]'))))
       throw Error('Missing synthetic lottery stepper');
     // Force a normal same-revision redraw. The new opened <details> queues toggle;
     // the first visible button must remain attached when that deferred event arrives.
     view.updateFromSnapshot();
     const plus=root.querySelector('.lottery-row [data-lottery-action="plus"]');
     await sleep(100);
     const stable=plus.isConnected && plus===root.querySelector('.lottery-row [data-lottery-action="plus"]');
     const before=quantity();
     const board=root.querySelector('.lottery-days'),removed=[];
     const observer=new MutationObserver(changes=>{
       for(const change of changes)if(change.type==='childList'&&(change.target===board||change.target.classList?.contains('lottery-day-body')))
         removed.push(change.removedNodes.length);
     });
     observer.observe(board,{subtree:true,childList:true});
     plus.click();
     const firstPlus=await until(()=>quantity()==='1');
     const storedOne=await storedBy(l=>l.some(d=>d.quantity===1&&d.memberName==='第一下測試'));
     plus.click();plus.click();
     const rapidPlus=await until(()=>quantity()==='3');
     const storedThree=await storedBy(l=>l.some(d=>d.quantity===3&&d.memberName==='第一下測試'));
     const stableAfterSave=plus.isConnected&&plus===root.querySelector('.lottery-row [data-lottery-action="plus"]');
     const minus=root.querySelector('.lottery-row [data-lottery-action="minus"]');
     minus.click();
     const firstMinus=await until(()=>quantity()==='2');
     minus.click();minus.click();minus.click();minus.click();minus.click();
     const rapidMinus=await until(()=>quantity()==='0');
     const storedZero=await storedBy(l=>l.length===0);
     // Invalid queued decrements must not survive to subtract from the next '+'.
     await sleep(150);
     plus.click();
     const afterOverDecrement=await until(()=>quantity()==='1');
     await sleep(150);
     const noGhostDecrement=quantity()==='1' &&
       (await loadLotteryDrafts(db)).some(d=>d.quantity===1&&d.memberName==='第一下測試');
     // Cloud sync commits to IndexedDB behind the page's back: the next tap must still land, with the button never disabled.
     const live=await loadTicketSnapshot(db);
     await saveLotteryDrafts(db,await loadLotteryDrafts(db),live.revision);
     let everDisabled=false;
     const watch=setInterval(()=>{if(plus.disabled)everDisabled=true},1);
     plus.click();
     const afterExternalWrite=await until(()=>quantity()==='2')&&await storedBy(l=>l.some(d=>d.quantity===2&&d.memberName==='第一下測試'));
     await sleep(200);
     clearInterval(watch);
     observer.disconnect();
     return {everDisabled,afterExternalWrite,stable,before,firstPlus,storedOne,rapidPlus,storedThree,stableAfterSave,firstMinus,rapidMinus,storedZero,
       afterOverDecrement,noGhostDecrement,fullBoardReplaced:removed.some(count=>count>0)};
   } finally {
     snapshot=await loadTicketSnapshot(db);
     await saveLotteryDrafts(db,[],snapshot.revision);
     localStorage.removeItem('ticketly:lottery-planner:members:'+slug);
     localStorage.removeItem('ticketly:lottery-planner:dates:'+slug);
     root.remove();
   }
 })()`);
 assert.deepEqual(stepperFirstTap,{
   stable:true,before:'0',firstPlus:true,storedOne:true,rapidPlus:true,storedThree:true,
   stableAfterSave:true,firstMinus:true,rapidMinus:true,storedZero:true,afterOverDecrement:true,
   noGhostDecrement:true,fullBoardReplaced:false,everDisabled:false,afterExternalWrite:true,
 },'lottery +/- applies once per tap, queues rapid clicks and keeps the expanded board DOM stable');
 // Regression: 移除 needed two clicks when the quantity box had just lost focus (its save rebuilt the row / ignored the click).
 const basketRemove = await evalJS(`(async()=>{
   const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');
   const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');
   const {saveLotteryDrafts,loadLotteryDrafts}=await import('/src/services/lottery-planner-store.mjs');
   const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');
   const slug='akb48-69th',db=await openTicketlyDb();
   const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
   const until=async read=>{for(let i=0;i<500;i++){if(await read())return true;await sleep(10)}return false};
   const sales={status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',data:{members:[{member_id:'bm',member_name:'移除測試'}],
     places:[{place_id:'bp',date:'2027-01-31',place:'オンラインお話し会',sections:[{section:3}]}],
     membersecs:[{id:'bs',member_id:'bm',place_id:'bp',section:3,privilege:'【サインB】',soldout_flg:false,remaining_few:true}],entmasters:[]}};
   const mk=(id,name)=>({id,eventSlug:slug,date:'2027-01-31',venue:'online',placeId:'bp',memberId:'bm',memberName:name,sectionNumber:3,privilege:'x',quantity:3});
   let snapshot=await loadTicketSnapshot(db),view;
   const root=document.createElement('div');document.body.append(root);
   const rows=()=>[...root.querySelectorAll('.lottery-basket-row')];
   try {
     await saveLotteryDrafts(db,[mk('b-one','甲'),mk('b-two','乙')],snapshot.revision);
     snapshot=await loadTicketSnapshot(db);
     view=createLotteryPlannerView(root,{getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],loadSales:async()=>sales,
       onSaved:async()=>{snapshot=await loadTicketSnapshot(db);view.updateFromSnapshot();}});
     await view.ensureLoaded();
     const ready=await until(()=>rows().length===2);
     const dateKind=root.querySelector('.lottery-date-option .lottery-date-kind')?.textContent||'';
     const kindEl=root.querySelector('.lottery-date-option .lottery-date-kind'),dateEl=kindEl?.parentElement;
     const kindLeftAligned=Boolean(kindEl&&dateEl&&Math.abs(kindEl.getBoundingClientRect().left-dateEl.getBoundingClientRect().left)<2);
     const groupLabels=()=>[...root.querySelectorAll('.lottery-basket-group')].map(h=>h.textContent);
     const dateGroups=groupLabels();
     const sorter=root.querySelector('[data-lottery-basket-sort]');
     sorter.value='member';sorter.dispatchEvent(new Event('change',{bubbles:true}));
     const memberGroups=groupLabels();
     const memberRowsStayConnected=rows().length===2;
     sorter.value='date';sorter.dispatchEvent(new Event('change',{bubbles:true}));
     const backToDate=groupLabels().join('|')===dateGroups.join('|');
     const firstRow=rows()[0],keptButton=firstRow.querySelector('[data-lottery-action="remove-draft"]');
     // the quantity box loses focus (change) and, at once, 移除 is clicked
     const target=rows()[1].dataset.lotteryDraftId,other=firstRow.dataset.lotteryDraftId;
     const box=rows()[1].querySelector('.lottery-quantity');
     box.value='5';box.dispatchEvent(new Event('change',{bubbles:true}));
     rows()[1].querySelector('[data-lottery-action="remove-draft"]').click();
     const removedOnce=await until(async()=>(await loadLotteryDrafts(db)).length===1);
     await sleep(150);
     const left=(await loadLotteryDrafts(db)).map(d=>d.id);
     const rowCountAfterRemove=rows().length,untouchedRowKept=rows()[0]===firstRow&&firstRow.querySelector('[data-lottery-action="remove-draft"]')===keptButton;
     const clearButtons=[...root.querySelectorAll('[data-lottery-action="clear-drafts"]')];
     const clearPositions=clearButtons.length===2&&Boolean(clearButtons[0].compareDocumentPosition(clearButtons[1])&Node.DOCUMENT_POSITION_FOLLOWING);
     const realConfirm=window.confirm;let asked=0;window.confirm=()=>{asked+=1;return false};
     clearButtons[1].click();await sleep(100);
     const keptWhenDeclined=(await loadLotteryDrafts(db)).length===1&&asked===1;
     window.confirm=()=>true;
     clearButtons[0].click();
     const cleared=await until(async()=>(await loadLotteryDrafts(db)).length===0);
     window.confirm=realConfirm;
     await until(()=>[...root.querySelectorAll('[data-lottery-action="clear-drafts"]')].every(b=>b.disabled));
     const clearDisabledWhenEmpty=[...root.querySelectorAll('[data-lottery-action="clear-drafts"]')].every(b=>b.disabled);
     return {basketGroups:[dateGroups.length,memberGroups.length,memberRowsStayConnected,backToDate],dateKind,kindLeftAligned,clearPositions,keptWhenDeclined,cleared,clearDisabledWhenEmpty,ready,removedOnce,left:left.length===1&&left[0]===other&&other!==target?['other']:left,rowCount:rowCountAfterRemove,untouchedRowKept};
   } finally {
     snapshot=await loadTicketSnapshot(db);
     await saveLotteryDrafts(db,[],snapshot.revision);
     root.remove();
   }
 })()`);
 assert.deepEqual(basketRemove,{basketGroups:[1,2,true,true],dateKind:'オンラインお話し会',kindLeftAligned:true,clearPositions:true,keptWhenDeclined:true,cleared:true,clearDisabledWhenEmpty:true,ready:true,removedOnce:true,left:['other'],rowCount:1,untouchedRowKept:true},'basket 移除 works on the first click and keeps the other rows');
 // Local draft edits wait while a manual cloud copy runs (the upload works on one fixed list of drafts).
 const cloudBusyCheck = await evalJS(`(async()=>{
   const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');
   const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');
   const {saveLotteryDrafts,loadLotteryDrafts}=await import('/src/services/lottery-planner-store.mjs');
   const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');
   const slug='akb48-69th',db=await openTicketlyDb();
   const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
   const until=async read=>{for(let i=0;i<500;i++){if(await read())return true;await sleep(10)}return false};
   const sales={status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',data:{members:[{member_id:'cm',member_name:'雲端測試'}],
     places:[{place_id:'cp',date:'2027-01-31',place:'オンラインお話し会',sections:[{section:3}]}],
     membersecs:[{id:'cs',member_id:'cm',place_id:'cp',section:3,privilege:'【サインB】',soldout_flg:false,remaining_few:true}],entmasters:[]}};
   const draft={id:'c-one',eventSlug:slug,date:'2027-01-31',venue:'online',placeId:'cp',memberId:'cm',memberName:'甲',sectionNumber:3,privilege:'x',quantity:3};
   let snapshot=await loadTicketSnapshot(db),view,sent=null;
   const root=document.createElement('div');document.body.append(root);
   const backup={upload:async list=>{sent=list.length;await sleep(400);return {removed:0}},download:async()=>({drafts:[],skipped:0})};
   try {
     await saveLotteryDrafts(db,[draft],snapshot.revision);
     snapshot=await loadTicketSnapshot(db);
     view=createLotteryPlannerView(root,{getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],loadSales:async()=>sales,getDraftBackup:()=>backup,
       onSaved:async()=>{snapshot=await loadTicketSnapshot(db);view.updateFromSnapshot();}});
     await view.ensureLoaded();
     await until(()=>root.querySelectorAll('.lottery-basket-row').length===1);
     root.querySelector('[data-lottery-action="draft-cloud-upload"]').click();
     await sleep(50);
     root.querySelector('.lottery-basket-row [data-lottery-action="remove-draft"]').click();
     await sleep(150);
     const keptWhileUploading=(await loadLotteryDrafts(db)).length===1;
     const removedAfter=await until(async()=>(await loadLotteryDrafts(db)).length===0);
     return {sent,keptWhileUploading,removedAfter};
   } finally {
     snapshot=await loadTicketSnapshot(db);
     await saveLotteryDrafts(db,[],snapshot.revision);
     root.remove();
   }
 })()`);
 assert.deepEqual(cloudBusyCheck,{sent:1,keptWhileUploading:true,removedAfter:true},'edits wait for a running cloud upload, then apply');
 // A saved EMPTY cloud backup replaces local drafts (after the confirmation); "never saved" keeps them.
 const emptyBackupCheck = await evalJS(`(async()=>{
   const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');
   const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');
   const {saveLotteryDrafts,loadLotteryDrafts}=await import('/src/services/lottery-planner-store.mjs');
   const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');
   const slug='akb48-69th',db=await openTicketlyDb();
   const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
   const until=async read=>{for(let i=0;i<500;i++){if(await read())return true;await sleep(10)}return false};
   const sales={status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',data:{members:[{member_id:'em',member_name:'空備份'}],
     places:[{place_id:'ep',date:'2027-01-31',place:'オンラインお話し会',sections:[{section:3}]}],
     membersecs:[{id:'es',member_id:'em',place_id:'ep',section:3,privilege:'【サインB】',soldout_flg:false,remaining_few:true}],entmasters:[]}};
   const draft={id:'e-one',eventSlug:slug,date:'2027-01-31',venue:'online',placeId:'ep',memberId:'em',memberName:'甲',sectionNumber:3,privilege:'x',quantity:3};
   let snapshot=await loadTicketSnapshot(db),view,answer={drafts:[],skipped:0,exists:false};
   const root=document.createElement('div');document.body.append(root);
   const backup={upload:async()=>({removed:0}),download:async()=>answer};
   const realConfirm=window.confirm;window.confirm=()=>true;
   try {
     await saveLotteryDrafts(db,[draft],snapshot.revision);
     snapshot=await loadTicketSnapshot(db);
     view=createLotteryPlannerView(root,{getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],loadSales:async()=>sales,getDraftBackup:()=>backup,
       onSaved:async()=>{snapshot=await loadTicketSnapshot(db);view.updateFromSnapshot();}});
     await view.ensureLoaded();
     await until(()=>root.querySelectorAll('.lottery-basket-row').length===1);
     const load=()=>root.querySelector('[data-lottery-action="draft-cloud-download"]').click();
     load();await sleep(200);
     const keptWhenNeverSaved=(await loadLotteryDrafts(db)).length===1;
     answer={drafts:[],skipped:0,exists:true};
     load();
     const clearedByEmptyBackup=await until(async()=>(await loadLotteryDrafts(db)).length===0);
     return {keptWhenNeverSaved,clearedByEmptyBackup};
   } finally {
     window.confirm=realConfirm;
     snapshot=await loadTicketSnapshot(db);
     await saveLotteryDrafts(db,[],snapshot.revision);
     root.remove();
   }
 })()`);
 assert.deepEqual(emptyBackupCheck,{keptWhenNeverSaved:true,clearedByEmptyBackup:true},'empty cloud backup is restorable; no backup keeps local drafts');
 const receiptRestoreCheck = await evalJS(`(async()=>{
  const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');
  const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');
  const {saveLotteryReceiptChecks}=await import('/src/services/lottery-planner-store.mjs');
  const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');
  const db=await openTicketlyDb(), slug='akb48-69th';
  let snapshot=await loadTicketSnapshot(db);
  const root=document.createElement('div');
  document.body.append(root);
  const view=createLotteryPlannerView(root,{
    getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],
    loadSales:async()=>({status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',
      data:{
        members:[{member_id:'fixture-1',member_name:'成員甲'}],
        places:[{place_id:'fixture-place',date:'2027-01-31',place:'オンラインお話し会',sections:[{section:1}]}],
        membersecs:[{id:'fixture-slot',member_id:'fixture-1',place_id:'fixture-place',
          section:1,privilege:'【サインA】',soldout_flg:false,remaining_few:false}],
        entmasters:[],
      }}),
    onSaved:async()=>{snapshot=await loadTicketSnapshot(db)},
  });
  const make=(id,name)=>({
    id:'lottery-receipt-'+id,eventSlug:slug,round:'第1販売 第5次',
    total:2,rows:[{date:'2027-01-31',venue:'オンラインお話し会',memberName:name,
      part:1,privilege:'サインA',quantity:2}],
  });
  try {
    await view.ensureLoaded();
    await saveLotteryReceiptChecks(db,slug,[make('000000000000000a','成員甲')],snapshot.revision);
    snapshot=await loadTicketSnapshot(db);
    view.updateFromSnapshot();
    for(let i=0;i<100&&!root.querySelector('.lottery-receipt-extras')?.textContent.includes('成員甲');i++)
      await new Promise(r=>setTimeout(r,10));
    const first=root.querySelector('.lottery-receipt-extras')?.textContent||'';
    // Simulate a JSON restore committing a different settings-backed receipt set.
    await saveLotteryReceiptChecks(db,slug,[make('000000000000000b','成員乙')],snapshot.revision);
    snapshot=await loadTicketSnapshot(db);
    view.updateFromSnapshot();
    for(let i=0;i<100&&!root.querySelector('.lottery-receipt-extras')?.textContent.includes('成員乙');i++)
      await new Promise(r=>setTimeout(r,10));
    const restored=root.querySelector('.lottery-receipt-extras')?.textContent||'';
    // Simulate another tab replacing receipt settings before an outdated
    // draft edit. The draft save must conflict and refresh both stores.
    root.querySelector('[data-lottery-action=select-all]')?.click();
    root.querySelector('[data-lottery-action=select-all-dates]')?.click();
    const day=root.querySelector('details.lottery-day');
    if(day){day.open=true;day.dispatchEvent(new Event('toggle',{bubbles:true}));}
    await new Promise(r=>setTimeout(r,40)); // allow the native <details> toggle callback to finish
    await saveLotteryReceiptChecks(db,slug,[make('000000000000000c','成員丙')],snapshot.revision);
    const plus=root.querySelector('[data-lottery-action=plus]');
    const plusConnectedBefore=Boolean(plus?.isConnected);
    const plusEnabledBefore=Boolean(plus&&!plus.disabled);
    if(plusConnectedBefore && plusEnabledBefore) plus.click();
    for(let i=0;i<130&&!root.querySelector('.lottery-receipt-extras')?.textContent.includes('成員丙');i++)
      await new Promise(r=>setTimeout(r,10));
    const afterConflict=root.querySelector('.lottery-receipt-extras')?.textContent||'';
    return {first:first.includes('成員甲'),restored:restored.includes('成員乙'),
      stale:restored.includes('成員甲'),ready:!root.querySelector('[data-lottery-action=check-receipt]').disabled,
      plusFound:Boolean(plus),plusConnectedBefore,plusEnabledBefore,
      conflictRecovered:afterConflict.includes('成員丙'),
      noStale:!afterConflict.includes('成員乙'),noDraft:!root.querySelector('.lottery-count')?.textContent.includes('1 個項目'),
      conflictMessage:(root.querySelector('.lottery-status')?.textContent||'').includes('其他分頁已修改資料')};

  } finally {
    snapshot=await loadTicketSnapshot(db);
    await saveLotteryReceiptChecks(db,slug,[],snapshot.revision);
    root.remove();
  }
 })()`);
 assert.deepEqual(receiptRestoreCheck,{
   first:true,restored:true,stale:false,ready:true,
   plusFound:true,plusConnectedBefore:true,plusEnabledBefore:true,
   conflictRecovered:true,noStale:true,noDraft:true,conflictMessage:true,
 },'restored receipts survive both snapshot refresh and a stale draft save conflict');

 const receiptConflictCheck = await evalJS(`(async()=>{
  const {openTicketlyDb}=await import('/src/storage/indexeddb.mjs');
  const {loadTicketSnapshot}=await import('/src/services/tickets.mjs');
  const {saveLotteryDrafts,saveLotteryReceiptChecks,loadLotteryDrafts,loadLotteryReceiptChecks}=await import('/src/services/lottery-planner-store.mjs');
  const {createLotteryPlannerView}=await import('/src/ui/lottery-planner.mjs');
  const db=await openTicketlyDb(), slug='akb48-69th', NL=String.fromCharCode(10);
  let snapshot=await loadTicketSnapshot(db);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const until=async(fn,n=300)=>{for(let i=0;i<n&&!fn();i++)await sleep(10);return Boolean(fn())};
  const sales={status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',data:{
    members:[{member_id:'fixture-1',member_name:'成員甲'}],
    places:[{place_id:'fixture-place',date:'2027-01-31',place:'オンラインお話し会',sections:[{section:1}]}],
    membersecs:[{id:'fixture-slot',member_id:'fixture-1',place_id:'fixture-place',section:1,privilege:'【サインA】',soldout_flg:false,remaining_few:false}],
    entmasters:[]}};
  const draft=(id,name,memberId,quantity)=>({id,eventSlug:slug,date:'2027-01-31',venue:'オンラインお話し会',placeId:'fixture-place',memberId,memberName:name,sectionNumber:1,privilege:'【サインA】',quantity});
  const receipt=(id,name,quantity)=>({id:'lottery-receipt-'+id,eventSlug:slug,round:'第1販売 第5次',total:quantity,
    rows:[{date:'2027-01-31',venue:'オンラインお話し会',memberName:name,part:1,privilege:'サインA',quantity}]});
  const mail=['【AKB48 Official Shop盤】第1販売 第5次申込受付のご連絡','本メールは申込内容確認ご案内です。抽選結果ではございません。',
    '【抽選申込/第1販売 第5次】AKB48 69thシングル','申込番号：CONFLICT-001','合計枚数：2枚','■商品内訳',
    '商品名：【1月31日(日) オンラインお話し会】 AKB48 成員甲 第1部 【サインA】','数量：2枚（単価1,200円）'].join(NL);
  const reload=async()=>{snapshot=await loadTicketSnapshot(db)};
  const root=document.createElement('div');
  let view;
  try {
    await saveLotteryDrafts(db,[],snapshot.revision); await reload();
    await saveLotteryReceiptChecks(db,slug,[],snapshot.revision); await reload();
    await saveLotteryDrafts(db,[draft('d-a','成員甲','fixture-1',3)],snapshot.revision); await reload();
    document.body.append(root);
    // Same wiring as src/main.mjs: onSaved reloads the snapshot and then re-renders the planner from it.
    view=createLotteryPlannerView(root,{getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],loadSales:async()=>sales,
      onSaved:async()=>{await reload();view.updateFromSnapshot();}});
    await view.ensureLoaded();
    const loadedBefore=await until(()=>[...root.querySelectorAll('.lottery-quantity')].map(i=>i.value).join()==='3');
    // Another tab restores a backup: different drafts (one extra draft) and different receipt checks.
    // This view's snapshot is deliberately NOT reloaded, so its revision is now stale.
    const restoredDrafts=await saveLotteryDrafts(db,[draft('d-a','成員甲','fixture-1',9),draft('d-b','成員乙','fixture-2',2)],snapshot.revision);
    await saveLotteryReceiptChecks(db,slug,[receipt('00000000000000aa','成員乙',4)],restoredDrafts.revision);
    // A receipt save from this stale view must hit REVISION_CONFLICT.
    root.querySelector('.lottery-receipt-input').value=mail;
    root.querySelector('[data-lottery-action=check-receipt]').click();
    const conflictShown=await until(()=>(root.querySelector('.lottery-receipt-message')?.textContent||'').includes('其他分頁已修改資料'));
    const draftsReloaded=await until(()=>[...root.querySelectorAll('.lottery-quantity')].map(i=>i.value).sort().join()==='2,9');
    await sleep(60);
    const shown=[...root.querySelectorAll('.lottery-quantity')].map(i=>i.value).sort().join();
    // The user now edits the first row. With a stale in-memory draft list this would overwrite the restored drafts.
    const input=[...root.querySelectorAll('.lottery-quantity')].find(i=>i.value==='9')||root.querySelector('.lottery-quantity');
    input.value='10'; input.dispatchEvent(new Event('change',{bubbles:true}));
    await sleep(250);
    const afterEdit=(await loadLotteryDrafts(db)).map(d=>d.id+':'+d.quantity).sort().join();
    const receiptsAfterEdit=(await loadLotteryReceiptChecks(db,slug)).map(r=>r.id).join();
    // A normal receipt check from the now-synchronised view must still work and must not lose either store.
    root.querySelector('.lottery-receipt-input').value=mail;
    root.querySelector('[data-lottery-action=check-receipt]').click();
    const normalSaved=await until(()=>(root.querySelector('.lottery-receipt-message')?.textContent||'').includes('已新增 1 筆申込'));
    const finalDrafts=(await loadLotteryDrafts(db)).map(d=>d.id+':'+d.quantity).sort().join();
    const finalReceipts=(await loadLotteryReceiptChecks(db,slug)).length;
    return {loadedBefore,conflictShown,draftsReloaded,shown,afterEdit,receiptsAfterEdit,normalSaved,finalDrafts,finalReceipts};
  } finally {
    await reload();
    try { await saveLotteryDrafts(db,[],snapshot.revision); await reload(); } catch {}
    try { await saveLotteryReceiptChecks(db,slug,[],snapshot.revision); } catch {}
    root.remove();
  }
 })()`);
 assert.deepEqual(receiptConflictCheck,{
   loadedBefore:true,conflictShown:true,draftsReloaded:true,shown:'2,9',
   afterEdit:'d-a:10,d-b:2',receiptsAfterEdit:'lottery-receipt-00000000000000aa',
   normalSaved:true,finalDrafts:'d-a:10,d-b:2',finalReceipts:2,
 },'a receipt-save revision conflict reloads drafts AND receipt checks before editing, so a restored backup is never overwritten');

 const chart = await evalJS(`(async()=>{
  const {calculateStatistics}=await import('/src/services/statistics.mjs'),{renderStatistics}=await import('/src/ui/statistics.mjs');
  const data={members:Array.from({length:12},(_,i)=>({id:'m'+i,name:'成員'+i})),events:[],ticketLots:Array.from({length:12},(_,i)=>({id:'t'+i,memberId:'m'+i,eventDate:'2030-01-01',part:1,format:'online',wonQuantity:i+1,ownedQuantity:null,source:{kind:'official_shop_details'}}))};
  const root=document.querySelector('#statistics-root'); renderStatistics(root,calculateStatistics(data),{measure:'cumulative'},{compareMemberIds:data.members.map(m=>m.id)});
  return {lines:root.querySelectorAll('.statistics-chart-line').length,legend:root.querySelectorAll('.statistics-legend-item').length};
 })()`);
 assert.deepEqual(chart,{lines:12,legend:12},'comparison must support more than six independently labeled members');

 await evalJS(`(async()=>{
  const {openTicketlyDb,transact}=await import('/src/storage/indexeddb.mjs'),{loadTicketSnapshot}=await import('/src/services/tickets.mjs');
  const db=await openTicketlyDb(),snapshot=await loadTicketSnapshot(db);
  await transact(db,['events','members','ticketLots','applications'],snapshot.revision,tx=>{
   tx.objectStore('events').put({id:'future',name:'線上お話し会',date:'2030-04-11',dateConfidence:'confirmed',format:'online',activityType:'talk'});
   for(let i=0;i<12;i++){
    tx.objectStore('members').put({id:'ui-m'+i,name:'成員'+i});
    tx.objectStore('ticketLots').put({id:'ui-shop'+i,eventId:'future',eventDate:'2030-04-11',dateConfidence:'confirmed',memberId:'ui-m'+i,part:5,format:'online',activityType:'talk',wonQuantity:7,ownedQuantity:null,attendedQuantity:null,remainingQuantity:null,participationStatus:'unknown',paymentStatus:'unknown',source:{kind:'official_shop_details',sourceRecordId:'ui-src'+i}});
   }
   tx.objectStore('ticketLots').put({id:'ui-live',eventId:'future',eventDate:'2030-04-11',dateConfidence:'confirmed',memberId:'ui-m0',part:5,format:'online',activityType:'talk',ownedQuantity:7,attendedQuantity:null,remainingQuantity:null,participationStatus:'unknown',source:{kind:'withlive_online'}});
   tx.objectStore('applications').put({id:'app-only',eventId:'future',memberId:'ui-m0',part:3,wonQuantity:null,appliedQuantity:3,source:{kind:'official_shop_details',sourceRecordId:'ui-pending'}});
  });
 })()`);
 await reloadApp();
 assert.equal(await evalJS("document.querySelectorAll('#schedule-list .ticket-card').length"),13,'future Shop wins and application-only activities must remain visible');
 assert.equal(await evalJS("document.querySelector('#schedule-list .schedule-day').open"),false,'schedule dates start collapsed rather than forcing first day open');
 assert.match(await evalJS("document.querySelector('#schedule-list .schedule-day-count').textContent"),/^\d+張$/,'day heading displays quantities only, without record counts');
 assert.match(await evalJS("document.querySelector('#schedule-list').textContent"),/券數待確認/);
 assert.equal(await evalJS("document.querySelectorAll('#schedule-list .ticket-card[data-ticket-id=ui-live]').length"),1,'cross-source holdings appear once in the schedule');

 const scheduleTimes=await evalJS("(async()=>{const {createTicketCard}=await import('/src/ui/schedule.mjs');const scenarios=[['2026-11-21',1,'physical','10:00–11:15'],['2026-12-26',5,'online','15:30–16:30'],['2027-02-06',3,'physical','13:30–14:45'],['2027-04-11',6,'physical','18:00–19:15'],['2026-10-20',1,'physical','']];return scenarios.map(([eventDate,part,format,expected],index)=>{const card=createTicketCard({id:'time-'+index,eventDate,part,format,ownedQuantity:1,remainingQuantity:1,memberName:'成員',benefit:'私物サイン'});const badge=card.querySelector('.ticket-card-session-time');return {expected,text:badge?.textContent||'',count:card.querySelector('.ticket-card-count').textContent,benefit:card.querySelector('.ticket-card-date').textContent.includes('私物サイン')}})})()");
 assert.deepEqual(scheduleTimes.map(x=>x.text),scheduleTimes.map(x=>x.expected?'⏰ '+x.expected+'（日本時間）':''),'ticket cards show correct event-specific Japanese times and omit unknown days');
 assert.ok(scheduleTimes.every(x=>x.count==='1張'&&x.benefit),'time addition preserves ticket quantity and benefit');

 const alignedTimes=await evalJS("(async()=>{const {createTicketCard}=await import('/src/ui/schedule.mjs');const host=document.createElement('div');host.className='schedule-day-tickets';host.style.cssText='position:fixed;top:-5000px;left:0;width:620px;pointer-events:none';const raw=['色紙サイン','追加抽選企画:色紙サイン','追加抽選企画：私物サイン'];for(let i=0;i<raw.length;i++){const card=createTicketCard({id:'alignment-'+i,eventDate:'2026-11-21',part:2,format:'physical',ownedQuantity:1,remainingQuantity:1,memberName:'成員',benefit:raw[i]});host.append(card)}document.body.append(host);const out={texts:[...host.querySelectorAll('.ticket-card-meta-text')].map(n=>n.textContent),lefts:[...host.querySelectorAll('.ticket-card-session-time')].map(n=>n.getBoundingClientRect().left),rights:[...host.querySelectorAll('.ticket-card-session-time')].map(n=>n.getBoundingClientRect().right),source:raw[1]};host.remove();return out})()");
 assert.deepEqual(alignedTimes.texts,['2026-11-21 · 色紙サイン','2026-11-21 · 色紙サイン','2026-11-21 · 私物サイン'],'extra drawing labels are presentation-only and do not crowd the schedule');
 assert.equal(alignedTimes.source,'追加抽選企画:色紙サイン','ticket source remains unchanged');
 assert.ok(Math.max(...alignedTimes.lefts)-Math.min(...alignedTimes.lefts)<1,'session badges begin at exactly one aligned column');
 assert.ok(Math.max(...alignedTimes.rights)-Math.min(...alignedTimes.rights)<1,'session badges share the same right edge');

 // The schedule is hierarchical: day -> session part -> tickets. Days remain
 // manually expandable; parts are expanded by default, including after a reload.
 const groupedSchedule=await evalJS(`(async()=>{\n const {renderSchedule}=await import('/src/ui/schedule.mjs');\n const root=document.createElement('section');root.id='schedule-list';root.style.width='720px';document.body.append(root);\n const data=[\n {id:'part1-a',eventDate:'2026-11-21',part:1,format:'physical',ownedQuantity:2,remainingQuantity:2,memberName:'成員甲',benefit:'私物サイン',event:{venue:'幕張'}},\n {id:'part2-b',eventDate:'2026-11-21',part:2,format:'physical',ownedQuantity:1,remainingQuantity:1,memberName:'成員乙',benefit:'追加抽選企画:色紙サイン',event:{venue:'幕張'}},\n {id:'part2-c',eventDate:'2026-11-21',part:2,format:'physical',ownedQuantity:3,remainingQuantity:3,memberName:'成員丙',benefit:'色紙サイン',event:{venue:'幕張'}}];\n renderSchedule(root,data,[]);\n const day=root.querySelector('.schedule-day');const dateInitiallyOpen=day.open;day.open=true;\n const parts=[...root.querySelectorAll('.schedule-part')];\n const initial={\n   dateInitiallyOpen,labels:parts.map(p=>p.querySelector('.schedule-part-label').textContent),\n   counts:parts.map(p=>p.querySelector('.schedule-part-count').textContent),\n   times:parts.map(p=>p.querySelector('.schedule-part-time')?.textContent),\n   allOpen:parts.every(p=>p.open),cards:root.querySelectorAll('.ticket-card').length,\n   benefitText:root.querySelector('[data-ticket-id=part2-b] .ticket-grouped-benefit').textContent,\n   names:[...root.querySelectorAll('.ticket-card-identity-grouped .ticket-card-title')].map(x=>x.textContent),\n   cardFonts:[...root.querySelectorAll('.ticket-card-identity-grouped .ticket-card-title')].map(x=>parseFloat(getComputedStyle(x).fontSize)),
   partCountFont:parseFloat(getComputedStyle(parts[0].querySelector('.schedule-part-count')).fontSize),
   ticketCountFont:parseFloat(getComputedStyle(root.querySelector('.schedule-part-tickets .ticket-card-count')).fontSize),\n   partCardGap:parts[1].getBoundingClientRect().top-parts[0].getBoundingClientRect().bottom,\n   partBorder:getComputedStyle(parts[0]).borderTopWidth,\n   countRightEdges:{
     day:root.querySelector('.schedule-day-count').getBoundingClientRect().right,
     part:parts[0].querySelector('.schedule-part-count').getBoundingClientRect().right,
     member:root.querySelector('[data-ticket-id=part1-a] .ticket-card-count').getBoundingClientRect().right,
   },
   disclosure:{
     label:root.querySelector('[data-ticket-id=part1-a] .ticket-row-details>summary')?.getAttribute('aria-label'),
     initialOpen:root.querySelector('[data-ticket-id=part1-a] .ticket-row-details')?.open,
     extraOperationText:root.querySelector('[data-ticket-id=part1-a] .ticket-row-details>summary').textContent.includes('操作'),
   }\n };\n parts[1].open=false;renderSchedule(root,data,[]);\n const after=[...root.querySelectorAll('.schedule-part')];\n const reload={dateOpen:root.querySelector('.schedule-day').open,states:after.map(p=>p.open),counts:after.map(p=>p.querySelector('.schedule-part-count').textContent),cards:root.querySelectorAll('.ticket-card').length};\n root.remove();return {initial,reload};\n})()`);
 assert.deepEqual({...groupedSchedule.initial,cardFonts:undefined,partCountFont:undefined,ticketCountFont:undefined,partCardGap:undefined,partBorder:undefined,countRightEdges:undefined},{dateInitiallyOpen:false,labels:['第 1 部','第 2 部'],counts:['2張','4張'],times:['10:00–11:15','11:30–12:45'],allOpen:true,cards:3,benefitText:'色紙サイン',names:['成員甲','成員乙','成員丙'],disclosure:{label:'成員甲，點選展開或收合券操作',initialOpen:false,extraOperationText:false},cardFonts:undefined,partCountFont:undefined,ticketCountFont:undefined,partCardGap:undefined,partBorder:undefined,countRightEdges:undefined},'restored date/part cards show correct time and inline member benefit');
 assert.ok(groupedSchedule.initial.cardFonts.every(x=>x===12),'keep the original compact member font size');
 assert.equal(groupedSchedule.initial.partCountFont,16,'per-part ticket totals are slightly larger');
 assert.ok(Math.abs(groupedSchedule.initial.countRightEdges.day-groupedSchedule.initial.countRightEdges.part)<=1,
   'part count right edge aligns with unchanged date count right edge');
 assert.ok(Math.abs(groupedSchedule.initial.countRightEdges.day-groupedSchedule.initial.countRightEdges.member)<=1,
   'all three number right edges must align on desktop: '+JSON.stringify(groupedSchedule.initial.countRightEdges));
 assert.equal(groupedSchedule.initial.ticketCountFont,16,'desktop member quantities match per-part totals');

 assert.ok(groupedSchedule.initial.partCardGap>=7&&groupedSchedule.initial.partBorder!=='0px','each part is a distinct pale-pink card');
 assert.deepEqual(groupedSchedule.reload,{dateOpen:true,states:[true,false],counts:['2張','4張'],cards:3},'refresh preserves open date and manually collapsed part');


 // Check actual button positions, leaving all ticket totals and card geometry untouched.
 const scheduleActionProbe = `(async()=>{
   const {renderSchedule}=await import('/src/ui/schedule.mjs');
   const root=document.createElement('section');root.id='schedule-list';
   root.style.width=window.innerWidth<=600?'100%':'720px';
   document.body.append(root);
   renderSchedule(root,[{
     id:'action-geometry',eventDate:'2026-11-21',part:1,format:'physical',
     ownedQuantity:2,remainingQuantity:2,memberName:'成員甲',
     benefit:'私物サイン',event:{venue:'幕張'}
   }],[]);
   root.querySelector('.schedule-day').open=true;
   const details=root.querySelector('.ticket-row-details');
   details.open=true;
   const actionRow=details.querySelector('.ticket-action-row');
   const transfer=actionRow.querySelector('.ticket-transfer-button');
   const recycle=actionRow.querySelector('.ticket-remove-button');
   const values={
     width:window.innerWidth,
     rowLeft:actionRow.getBoundingClientRect().left,
     rowRight:actionRow.getBoundingClientRect().right,
     transferLeft:transfer.getBoundingClientRect().left,
     recycleRight:recycle.getBoundingClientRect().right,
     transferText:transfer.textContent,
     recycleText:recycle.textContent,
     gap:recycle.getBoundingClientRect().left-transfer.getBoundingClientRect().right,
   };
   root.remove();return values;
 })()`;
 const desktopActions=await evalJS(scheduleActionProbe);
 assert.ok(Math.abs(desktopActions.transferLeft-desktopActions.rowLeft)<=3,
   'desktop transfer must align left: '+JSON.stringify(desktopActions));
 assert.ok(Math.abs(desktopActions.recycleRight-desktopActions.rowRight)<=3,
   'desktop recycle must align right: '+JSON.stringify(desktopActions));
 assert.ok(desktopActions.gap>20,'desktop actions must have space between');

 await evalJS("document.querySelector('#statistics-tab').click();window.__firstCompare=document.querySelector('[data-statistics-compare-member]');window.__compareStart=performance.now();document.querySelectorAll('[data-statistics-compare-member]').forEach(node=>{node.checked=true;node.dispatchEvent(new Event('change',{bubbles:true}))})");
 await waitFor(()=>evalJS("document.querySelectorAll('#statistics-root .statistics-chart-line').length===12"));
 assert.equal(await evalJS("window.__firstCompare===document.querySelector('[data-statistics-compare-member]')"),true,'selection must preserve checkbox DOM and focus');
 assert.equal(await evalJS("document.querySelectorAll('#statistics-root [data-statistics-compare-member]:checked').length"),12);
 await evalJS("document.querySelector('[data-statistics-filter=measure]').value='daily';document.querySelector('[data-statistics-filter=measure]').dispatchEvent(new Event('change',{bubbles:true}))");
 await waitFor(()=>evalJS("document.querySelector('.statistics-chart-svg').getAttribute('aria-label').startsWith('單日')"));
 assert.equal(await evalJS("document.querySelectorAll('#statistics-root .statistics-chart-line').length"),12,'daily mode preserves all selected members');
 assert.equal(await evalJS("document.querySelector('#statistics-root .statistics-card-value').textContent"),'84','Shop and WithLIVE must not double count in the actual UI');

 // Opening the custom date menu and choosing an exact event date updates the
 // chart viewport; reset restores the full range. The popup itself is bounded.
 const chartPicker=await evalJS("(()=>{const picker=document.querySelector('#statistics-root [data-statistics-chart-picker=chartFrom]');const summary=picker.querySelector('summary');picker.open=true;const menu=picker.querySelector('.statistics-chart-date-options');const dates=[...menu.querySelectorAll('button')];window.__endActivityDate=dates.at(-1).dataset.statisticsChartDateValue;const maxHeight=parseFloat(getComputedStyle(menu).maxHeight);dates.at(-1).click();return {nativeSelect:!!picker.querySelector('select'),maxHeight,optionCount:dates.length}})()");
 assert.equal(chartPicker.nativeSelect,false,'calendar range uses compact custom dropdown instead of native select');
 assert.ok(chartPicker.maxHeight<=224,'date menu is limited to a few visible rows');
 assert.ok(chartPicker.optionCount>0,'activity-date menu shows existing dates');
 await waitFor(()=>evalJS("document.querySelector('#statistics-root [data-statistics-chart-date=chartFrom]').dataset.statisticsChartValue===window.__endActivityDate"));
 if (chartPicker.optionCount>1) {
   await evalJS("document.querySelector('#statistics-root [data-statistics-chart-action=reset]').click()");
   await waitFor(()=>evalJS("document.querySelector('#statistics-root [data-statistics-chart-date=chartFrom]').dataset.statisticsChartValue!==window.__endActivityDate"));
 } else {
   assert.equal(await evalJS("document.querySelector('#statistics-root [data-statistics-chart-action=reset]').disabled"),true,
     'a one-date fixture has no other date to reset to');
 }
 assert.equal(await evalJS("document.querySelector('#history-tab')"),null,'history navigation is intentionally removed');
 assert.equal(await evalJS("document.querySelectorAll('#statistics-root .statistics-month-cards').length"),0,'month accordions replaced by filters');
 assert.ok(await evalJS("Boolean(document.querySelector('#statistics-root .winning-detail-section [data-acquisition-multi-filter=dates]'))"),'exact-date multi-filter exists below the chart');
 const rankLayout=await evalJS("(()=>{const section=document.querySelector('#statistics-root .statistics-overview-ranking'),style=getComputedStyle(section),usable=section.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),columns=getComputedStyle(section.querySelector('.statistics-ranking-list')).gridTemplateColumns.trim().split(/\\s+/).length;return {usable,columns}})()");
 assert.equal(rankLayout.columns,(await evalJS('innerWidth'))>=1000?4:(await evalJS('innerWidth'))>=768?3:2,'member-detail cards desktop four columns, tablet three, mobile two');
 const rankGeometry=await evalJS("(()=>{const [a,b]=document.querySelectorAll('.statistics-ranking-list .statistics-rank-row');if(!a||!b)return null;const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return {sameRow:Math.abs(x.top-y.top)<2,differentColumns:Math.abs(x.left-y.left)>20,deltaY:Math.round(y.top-x.top),deltaX:Math.round(y.left-x.left)}})()");
 assert.ok(rankGeometry,'must show at least two ranking entries');
 assert.equal(await evalJS("document.querySelectorAll('.statistics-overview-ranking .statistics-rank-bar').length"),0,'compact card removes unnecessary progress bars');
 assert.equal(await evalJS("document.querySelectorAll('.statistics-overview-ranking .statistics-rank-number').length"),0,'compact card removes rank numbers');
 assert.equal(await evalJS("document.querySelectorAll('.statistics-overview-ranking .statistics-rank-row .statistics-compare-choice').length"),await evalJS("document.querySelectorAll('.statistics-overview-ranking .statistics-rank-row').length"),'each compact card retains comparison');
 assert.equal(rankGeometry.sameRow,true,'ranking entries must render side-by-side on desktop, not only claim CSS grid columns');
 assert.equal(rankGeometry.differentColumns,true,'ranking second item must occupy the next visual column');
 const filterLayout=await evalJS("(()=>{const rank=document.querySelector('#statistics-root .statistics-overview-ranking').getBoundingClientRect(),filters=document.querySelector('#statistics-root .winning-detail-section .winning-filter-bar').getBoundingClientRect();return {bottom:Math.round(rank.bottom),start:Math.round(filters.top)}})()");
 assert.ok(filterLayout.start >= filterLayout.bottom,'winning filters appear below original compact ranking');
 const selectedComparisonsBefore=await evalJS("document.querySelectorAll('[data-statistics-compare-member]:checked').length");
 // The temporary synthetic schedule's removal may change the scrollbar width.
 // Flush queued resize/chart reflows before capturing node identity.
 await evalJS("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
 await evalJS("window.__rankStable=document.querySelector('#statistics-root .statistics-ranking-list');window.__chartStable=document.querySelector('#statistics-root .statistics-chart-section');document.querySelector('#statistics-root .statistics-rank-row').click()");
 assert.equal(await evalJS("document.querySelectorAll('[data-statistics-compare-member]:checked').length"),selectedComparisonsBefore,'clicking the whole card opens details without changing compare selection');
 assert.equal(await evalJS("document.querySelector('#statistics-root .statistics-member-day').open"),false,'member history is grouped into initially collapsed dates');
 assert.equal(await evalJS("Boolean(document.querySelector('#statistics-root .statistics-member-part'))"),false,'collapsed date must not eagerly build ticket details');
 await evalJS("document.querySelector('#statistics-root .statistics-member-day>summary').click()");
 await waitFor(()=>evalJS("Boolean(document.querySelector('#statistics-root .statistics-member-part'))"));
 assert.equal(await evalJS("Boolean(document.querySelector('form[data-statistics-ticket-form=ui-live]'))"),false,'date opens part summaries without eagerly mounting editors');
 assert.ok(await evalJS("Boolean(document.querySelector('.statistics-member-part-summary .statistics-member-total'))"),'part summary includes total quantity');
 await evalJS("document.querySelectorAll('#statistics-root .statistics-member-part').forEach(p=>{p.open=true;p.dispatchEvent(new Event('toggle'))})");
 await waitFor(()=>evalJS("Boolean(document.querySelector('form[data-statistics-ticket-form=ui-live]'))"));
 assert.equal(await evalJS("window.__rankStable===document.querySelector('#statistics-root .statistics-ranking-list') && window.__chartStable===document.querySelector('#statistics-root .statistics-chart-section')"),true,'opening member details does not rerender ranking or chart');

 assert.equal(await evalJS("document.querySelector('dialog.statistics-member-dialog')?.open"),true,'rank card must open focused detail modal, not scroll to the bottom');
 assert.equal(await evalJS("document.querySelector('form[data-statistics-ticket-form=ui-live]')!==null"),true,'source lot available in member modal');
 await evalJS("(()=>{const f=document.querySelector('form[data-statistics-ticket-form=ui-live]');f.querySelector('input').value='6';f.requestSubmit()})()");
 await waitFor(()=>evalJS("document.querySelector('.statistics-ticket-feedback')?.textContent.includes('已儲存')"));
 const edited=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');const data=await t.loadTicketSnapshot(await s.openTicketlyDb());return {edited:data.ticketLots.find(x=>x.id==='ui-live').ownedQuantity,other:data.ticketLots.find(x=>x.id==='ui-shop1').ownedQuantity}})()");
 assert.deepEqual(edited,{edited:6,other:null},'saving one lot must not alter unrelated member ticket quantities');

 // Saving a ticket must immediately update all visible totals without closing
 // the member editor or remounting the ranking/graph DOM.
 const liveOverview=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),stats=await import('/src/services/statistics.mjs'),acq=await import('/src/services/withlive-stats.mjs');const snap=await t.loadTicketSnapshot(await s.openTicketlyDb()),result=stats.calculateStatistics(snap),lot=snap.ticketLots.find(x=>x.id==='ui-live'),member=result.rankedMembers.find(x=>String(x.memberId)===String(lot.memberId)),special=acq.calculateSpecialWinsForRows(snap,result.rows);const rank=[...document.querySelectorAll('.statistics-rank-row')].find(x=>x.dataset.statisticsCardMember===String(lot.memberId)),win=[...document.querySelectorAll('.winning-member-details')].find(x=>x.dataset.winningMemberId===String(lot.memberId));return {shown:[...document.querySelectorAll('.statistics-summary-grid .statistics-card-value')].map(x=>x.textContent),expected:[result.summary.ownedQuantity,special.pendingTotal,special.total,result.rankedMembers.length].map(x=>x.toLocaleString('zh-Hant-TW')),rank:rank?.querySelector('.statistics-rank-count')?.textContent,expectedRank:'共 '+member.ownedQuantity.toLocaleString('zh-Hant-TW')+' 張',unused:rank?.querySelector('.statistics-rank-unused')?.textContent,expectedUnused:'未抽選 '+(special.pendingByMember.get(String(lot.memberId))||0).toLocaleString('zh-Hant-TW')+' 張',winning:win?.querySelector('.winning-line-metric strong')?.textContent,expectedWinning:acq.calculateAcquisitionStats(snap).byMember.find(x=>String(x.memberId)===String(lot.memberId))?.owned.toLocaleString('zh-Hant-TW'),editor:!!document.querySelector('form[data-statistics-ticket-form=ui-live]'),rankStable:window.__rankStable===document.querySelector('.statistics-ranking-list')}})()");
 assert.deepEqual(liveOverview.shown,liveOverview.expected,'all four overview cards update immediately after save');
 assert.equal(liveOverview.rank,liveOverview.expectedRank,'ranking updates before modal closes');
 assert.equal(liveOverview.unused,liveOverview.expectedUnused,'ranking undrawn count updates immediately');
 assert.equal(liveOverview.winning,liveOverview.expectedWinning,'winning member summary updates without closing');
 assert.equal(liveOverview.editor,true,'edited form stays mounted');
 assert.equal(liveOverview.rankStable,true,'ranking list stays mounted during value updates');

 assert.equal(await evalJS("window.__rankStable===document.querySelector('#statistics-root .statistics-ranking-list') && window.__chartStable===document.querySelector('#statistics-root .statistics-chart-section')"),true,'quantity update must not rebuild ranking and charts while modal stays open');
 await evalJS("(()=>{const f=document.querySelector('form[data-statistics-ticket-form=ui-live]');f.querySelector('input').value='7';f.requestSubmit()})()");
 // The first save already left "已儲存" in the feedback node; wait for the persisted value instead of that stale text.
 const liveQuantity="(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');return (await t.loadTicketSnapshot(await s.openTicketlyDb())).ticketLots.find(x=>x.id==='ui-live').ownedQuantity})()";
 await waitFor(async()=>(await evalJS(liveQuantity))===7);
 assert.equal(await evalJS(liveQuantity),7,'test restores original lot quantity');
 // Totals shown in the open dialog must follow the persisted edit immediately (no close/reopen needed).
 const dialogSync=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),{calculateStatistics}=await import('/src/services/statistics.mjs');const snap=await t.loadTicketSnapshot(await s.openTicketlyDb());const lot=snap.ticketLots.find(x=>x.id==='ui-live');const member=calculateStatistics(snap).rankedMembers.find(m=>String(m.memberId)===String(lot.memberId));const dialog=document.querySelector('dialog.statistics-member-dialog');const day=[...dialog.querySelectorAll('.statistics-member-day')].find(d=>d.querySelector('summary strong').textContent===(lot.eventDate||''));return {heading:dialog.querySelector('h3').textContent,expectedHeading:member.name+' · 累積 '+member.ownedQuantity.toLocaleString('zh-Hant-TW')+' 張',dayCount:day?.querySelector('summary span').textContent,expectedDay:member.sessions.filter(x=>x.eventDate===lot.eventDate).reduce((n,x)=>n+(x.ownedQuantity||0),0)+' 張'}})()");
 assert.equal(dialogSync.heading,dialogSync.expectedHeading,'member total in the open dialog follows the saved quantity');
 assert.equal(dialogSync.dayCount,dialogSync.expectedDay,'date total in the open dialog follows the saved quantity');
 // A failed save must clear the previous success text instead of leaving both on screen.
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),snap=await t.loadTicketSnapshot(db);await s.transact(db,['settings'],snap.revision,tx=>tx.objectStore('settings').put({key:'other-tab-write',value:Date.now()}))})()");
 await evalJS("(()=>{document.querySelector('#app-message').textContent='指定券數已更新，其他券不受影響。';const f=document.querySelector('form[data-statistics-ticket-form=ui-live]');f.querySelector('input').value='5';f.requestSubmit()})()");
 await waitFor(()=>evalJS("!document.querySelector('#app-message').textContent.includes('指定券數已更新')"));
 assert.equal(await evalJS(liveQuantity),7,'conflicting save from a stale tab must not change the stored quantity');
 assert.equal(await evalJS("document.querySelector('.statistics-ticket-feedback')?.textContent.includes('已儲存')||false"),false,'no stale success text after a failed save');
 // The conflict reload rebuilt the statistics view; reopen the same member so the remaining delete checks run unchanged.
 await waitFor(()=>evalJS("Boolean(document.querySelector('#statistics-root .statistics-rank-row'))"));
 if(!await evalJS("document.querySelector('dialog.statistics-member-dialog')?.open===true")){await evalJS("document.querySelector('#statistics-root .statistics-rank-row').click()");await waitFor(()=>evalJS("document.querySelector('dialog.statistics-member-dialog')?.open===true"));}
 await evalJS("document.querySelectorAll('dialog.statistics-member-dialog .statistics-member-day').forEach(d=>{d.open=true;d.dispatchEvent(new Event('toggle'))})");
 await waitFor(()=>evalJS("Boolean(document.querySelector('dialog.statistics-member-dialog .statistics-member-part'))"));
 await evalJS("document.querySelectorAll('dialog.statistics-member-dialog .statistics-member-part').forEach(p=>{p.open=true;p.dispatchEvent(new Event('toggle'))})");
 await waitFor(()=>evalJS("document.querySelector('form[data-statistics-ticket-form=ui-live]')!==null"));
 await evalJS("window.__rankStable=document.querySelector('#statistics-root .statistics-ranking-list');window.__chartStable=document.querySelector('#statistics-root .statistics-chart-section')");
 await evalJS("window.confirm=()=>false;document.querySelector('[data-statistics-delete-id=ui-live]').click()");
 assert.equal(await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');return !(await t.loadTicketSnapshot(await s.openTicketlyDb())).ticketLots.find(x=>x.id==='ui-live').deletedAt})()"),true,'deletion cancel preserves source lot');
 await evalJS("window.confirm=()=>true;document.querySelector('[data-statistics-delete-id=ui-live]').click()");
 await waitFor(()=>evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');const d=await t.loadTicketSnapshot(await s.openTicketlyDb());return !!d.ticketLots.find(x=>x.id==='ui-live')?.deletedAt})()"));
 await waitFor(()=>evalJS("document.querySelector('#app-message').textContent.includes('指定券已移至回收桶')"));
 const individuallyDeleted=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');const d=await t.loadTicketSnapshot(await s.openTicketlyDb());return {deleted:!!d.ticketLots.find(x=>x.id==='ui-live').deletedAt,other:!d.ticketLots.find(x=>x.id==='ui-shop1').deletedAt,tombstone:d.deletedRecords.some(x=>x.originalId==='ui-live'&&x.status==='active')}})()");
 assert.deepEqual(individuallyDeleted,{deleted:true,other:true,tombstone:true},'single record deletion creates one reversible tombstone');
 const afterDeleteHeading=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),{calculateStatistics}=await import('/src/services/statistics.mjs');const snap=await t.loadTicketSnapshot(await s.openTicketlyDb());const lot=snap.ticketLots.find(x=>x.id==='ui-live');const m=calculateStatistics(snap).rankedMembers.find(x=>String(x.memberId)===String(lot.memberId));const name=snap.members.find(x=>x.id===lot.memberId).name;return {shown:document.querySelector('dialog.statistics-member-dialog h3').textContent,expected:name+' · 累積 '+(m?m.ownedQuantity:0).toLocaleString('zh-Hant-TW')+' 張'}})()");
 assert.equal(afterDeleteHeading.shown,afterDeleteHeading.expected,'dialog total follows a deletion, including the zero-ticket case');
 assert.equal(await evalJS("window.__rankStable===document.querySelector('#statistics-root .statistics-ranking-list') && window.__chartStable===document.querySelector('#statistics-root .statistics-chart-section')"),true,'deleting one ticket must not rebuild the entire statistics DOM');
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb();const d=await t.loadTicketSnapshot(db);await t.restoreTicket(db,d.deletedRecords.find(x=>x.originalId==='ui-live').id,d.revision)})()");
 await evalJS("document.querySelector('.statistics-dialog-close')?.click()");
 await waitFor(()=>evalJS("!document.querySelector('dialog.statistics-member-dialog')?.open"));
 await evalJS("document.querySelector('#statistics-root [data-statistics-compare-member]').click()");
 assert.equal(await evalJS("document.querySelector('dialog.statistics-member-dialog')?.open || false"),false,'comparison checkbox never opens member edit modal');
 // Dialog totals must stay in the same filtered reporting context after a save (Codex review), and must show zero (not stale numbers) when nothing remains.
 const filterInfo=await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');const d=await t.loadTicketSnapshot(await s.openTicketlyDb());const lot=d.ticketLots.find(x=>x.id==='ui-live');return {kind:lot.eventDate.slice(0,4),owned:lot.ownedQuantity}})()");
 // Give the same member a ticket in another year so filtered and unfiltered totals differ; removed again below.
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),d=await t.loadTicketSnapshot(db);await s.transact(db,['events','ticketLots'],d.revision,tx=>{tx.objectStore('events').put({id:'filter-other-year',name:'別年活動',date:'2031-05-05',dateText:'2031-05-05',dateConfidence:'confirmed',venue:'東京',format:'online',activityType:'talk'});tx.objectStore('ticketLots').put({id:'filter-other',eventId:'filter-other-year',eventDate:'2031-05-05',dateConfidence:'confirmed',memberId:'ui-m0',part:1,format:'online',activityType:'talk',ownedQuantity:3,attendedQuantity:null,remainingQuantity:null,participationStatus:'unknown',source:{kind:'withlive_online',sourceRecordId:'filter-other'},deletedAt:null})})})()");
 await reloadApp();
 await evalJS("document.querySelector('#statistics-tab').click()");
 await waitFor(()=>evalJS("Boolean(document.querySelector('#statistics-root [data-statistics-card-member=ui-m0]'))"));
 await waitFor(()=>evalJS("Boolean(document.querySelector('#statistics-root [data-statistics-card-member=ui-m0]'))"));
 await evalJS("document.querySelector('#statistics-root [data-statistics-card-member=ui-m0]').click()");
 await waitFor(()=>evalJS("document.querySelector('dialog.statistics-member-dialog')?.open===true"));
 await evalJS("document.querySelectorAll('dialog.statistics-member-dialog .statistics-member-day').forEach(d=>{d.open=true;d.dispatchEvent(new Event('toggle'))})");
 await waitFor(()=>evalJS("Boolean(document.querySelector('dialog.statistics-member-dialog .statistics-member-part'))"));
 await evalJS("document.querySelectorAll('dialog.statistics-member-dialog .statistics-member-part').forEach(p=>{p.open=true;p.dispatchEvent(new Event('toggle'))})");
 await waitFor(()=>evalJS("document.querySelector('form[data-statistics-ticket-form=ui-live]')!==null"));
 const bumped=filterInfo.owned+1;
 await evalJS(`(()=>{const f=document.querySelector('form[data-statistics-ticket-form=ui-live]');f.querySelector('input').value='${bumped}';f.requestSubmit()})()`);
 await waitFor(()=>evalJS("document.querySelector('.statistics-ticket-feedback')?.textContent.includes('已儲存')"));
 const filteredSync=await evalJS(`(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),{calculateStatistics}=await import('/src/services/statistics.mjs');const snap=await t.loadTicketSnapshot(await s.openTicketlyDb());const lot=snap.ticketLots.find(x=>x.id==='ui-live');const label=r=>{const m=r.rankedMembers.find(x=>String(x.memberId)===String(lot.memberId));return m?m.name+' · 累積 '+m.ownedQuantity.toLocaleString('zh-Hant-TW')+' 張':'none'};return {shown:document.querySelector('dialog.statistics-member-dialog h3').textContent,filtered:label(calculateStatistics(snap,{year:${JSON.stringify(filterInfo.kind)}})),unfiltered:label(calculateStatistics(snap))}})()`);
 assert.equal(filteredSync.shown,filteredSync.unfiltered,'original ranking and member modal stay global; separate winning filters do not restrict them');
 assert.notEqual(filteredSync.filtered,filteredSync.unfiltered,'fixture must distinguish filtered from unfiltered totals');
 await evalJS(`(()=>{const f=document.querySelector('form[data-statistics-ticket-form=ui-live]');f.querySelector('input').value='${filterInfo.owned}';f.requestSubmit()})()`);
 await waitFor(async()=>(await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');return (await t.loadTicketSnapshot(await s.openTicketlyDb())).ticketLots.find(x=>x.id==='ui-live').ownedQuantity})()"))===filterInfo.owned);
 await evalJS("document.querySelector('.statistics-dialog-close')?.click()");
 await waitFor(()=>evalJS("!document.querySelector('dialog.statistics-member-dialog')?.open"));
 await evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs'),db=await s.openTicketlyDb(),d=await t.loadTicketSnapshot(db);await s.transact(db,['events','ticketLots'],d.revision,tx=>{tx.objectStore('ticketLots').delete('filter-other');tx.objectStore('events').delete('filter-other-year')})})()");
 await reloadApp();

 assert.equal(await evalJS("getComputedStyle(document.querySelector('.legacy-tools')).display"),'none','the retired tools panel is hidden but retained');


 // The fixture restored a lot directly in IndexedDB, so reload app.snapshot and
 // its revision before testing UI operations; otherwise a stale revision rightfully rejects writes.
 await reloadApp();
 // Ticket cards only expose removal, not in-place editing or new transfers.
 await evalJS("window.confirm=()=>true;document.querySelector('#schedule-tab').click()");
 const simplified=await evalJS("(()=>{const card=document.querySelector('#schedule-list [data-ticket-id=ui-shop1]');if(!card)throw Error('missing ticket');const details=card.querySelector('details');const summary=details.querySelector('summary');summary.click();return {rowLabel:summary.getAttribute('aria-label')?.includes('點選展開或收合券操作'),open:details.open,rightAligned:getComputedStyle(details.querySelector('.ticket-action-row')).justifyContent==='flex-end',remove:details.querySelector('[data-action=delete]')?.textContent,edit:!!card.querySelector('[data-ticket-form]'),transfer:!!card.querySelector('[data-transfer-form]'),inputs:card.querySelectorAll('input,select,textarea').length}})()");
 assert.deepEqual(simplified,{rowLabel:true,open:true,rightAligned:true,remove:'移至回收桶',edit:false,transfer:false,inputs:0},'clicking member row opens right-aligned controls, without an operation button');
 await evalJS("window.confirm=()=>false;document.querySelector('#schedule-list [data-ticket-id=ui-shop1] [data-action=delete]').click()");
 assert.equal(await evalJS("(async()=>{const t=await import('/src/services/tickets.mjs'),s=await import('/src/storage/indexeddb.mjs');const snapshot=await t.loadTicketSnapshot(await s.openTicketlyDb());return !!snapshot.ticketLots.find(row=>row.id==='ui-shop1'&&!row.deletedAt)})()"),true,'cancel deletion must retain record');
 await evalJS("window.confirm=()=>true;document.querySelector('#schedule-list [data-ticket-id=ui-shop1] [data-action=delete]').click()");
 await waitFor(()=>evalJS("(async()=>{const s=await import('/src/storage/indexeddb.mjs'),t=await import('/src/services/tickets.mjs');const d=await t.loadTicketSnapshot(await s.openTicketlyDb());return !!d.ticketLots.find(x=>x.id==='ui-shop1')?.deletedAt})()"));
 const deleted=await evalJS("(async()=>{const t=await import('/src/services/tickets.mjs'),s=await import('/src/storage/indexeddb.mjs'),c=await import('/src/services/statistics.mjs');const snapshot=await t.loadTicketSnapshot(await s.openTicketlyDb());return {deleted:!!snapshot.ticketLots.find(row=>row.id==='ui-shop1'&&row.deletedAt),tombstone:snapshot.deletedRecords.some(row=>row.originalId==='ui-shop1'&&row.status==='active'),total:c.calculateStatistics(snapshot).summary.ownedQuantity}})()");
 assert.deepEqual(deleted,{deleted:true,tombstone:true,total:77},'deletion adds reversible tombstone and updates count');
 const recovered=await evalJS("(async()=>{const t=await import('/src/services/tickets.mjs'),s=await import('/src/storage/indexeddb.mjs'),c=await import('/src/services/statistics.mjs'),db=await s.openTicketlyDb();let snapshot=await t.loadTicketSnapshot(db),deletion=snapshot.deletedRecords.find(row=>row.originalId==='ui-shop1');await t.restoreTicket(db,deletion.id,snapshot.revision);snapshot=await t.loadTicketSnapshot(db);return {restored:!snapshot.ticketLots.find(row=>row.id==='ui-shop1')?.deletedAt,total:c.calculateStatistics(snapshot).summary.ownedQuantity}})()");
 assert.deepEqual(recovered,{restored:true,total:84},'recycle bin restoration keeps original ticket totals');
 await reloadApp();

 const responsive = [];
 for (const width of [320,375,768,1280,1920]) {
  await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<768});
  for (const tab of ['schedule','lottery','statistics']) {
   await evalJS(`document.querySelector('#${tab}-tab').click()`);
   const size=await evalJS('({width:window.innerWidth,scroll:document.documentElement.scrollWidth})');
   assert.ok(size.scroll<=size.width,`${tab} overflows at ${width}px: ${size.scroll}`);
   if (tab==='statistics') {
    const ranking=await evalJS("(()=>{const section=document.querySelector('.statistics-overview-ranking'),style=getComputedStyle(section),usable=section.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),columns=getComputedStyle(section.querySelector('.statistics-ranking-list')).gridTemplateColumns.trim().split(/\\s+/).length;return {usable,columns}})()");
    assert.equal(ranking.columns,width>=1000?4:width>=768?3:2,`ranking grid columns at ${width}px`);
    const placement=await evalJS("(()=>{const [a,b]=document.querySelectorAll('.statistics-ranking-list>.statistics-rank-row');const r=a?.getBoundingClientRect(),q=b?.getBoundingClientRect(),list=document.querySelector('.statistics-ranking-list')?.getBoundingClientRect();return {sameRow:!!r&&!!q&&Math.abs(r.top-q.top)<=2,separate:!!r&&!!q&&q.left>=r.right-2,contained:!!list&&!!r&&!!q&&r.left>=list.left-1&&q.right<=list.right+1}})()");
    assert.deepEqual(placement,{sameRow:true,separate:true,contained:true},`rank card bounds at ${width}px`);
     const compact=await evalJS("(()=>{const card=document.querySelector('.statistics-ranking-list>.statistics-rank-row'),r=card.getBoundingClientRect();return {height:r.height,overflow:card.scrollWidth>card.clientWidth}})()");
     assert.ok(compact.height<=245 && !compact.overflow,`member detail cards must remain readable and not clip at ${width}px: ${JSON.stringify(compact)}`);

   }
   responsive.push({tab,width});
  }
 }
 const memberMode = await evalJS(`(async()=>{
  const {createSalesView}=await import('/src/ui/sales.mjs');const root=document.querySelector('#sales-root');
  const data={members:[{member_id:1,member_name:'伊藤百花'}],places:[{place_id:1,date:'2030-04-11',place:'東京',sections:[{section:5,section_name:'第5部'}]},{place_id:2,date:'2030-04-12',place:'東京',sections:[{section:3,section_name:'第3部'}]}],membersecs:[{id:1,member_id:1,place_id:1,section:5,privilege:'サインA',soldout_flg:0,remaining_few:0},{id:2,member_id:1,place_id:1,section:5,privilege:'サインB',soldout_flg:1,remaining_few:0},{id:3,member_id:1,place_id:2,section:3,privilege:'通常',soldout_flg:0,remaining_few:1}],entmasters:[]};
  const view=createSalesView(root,{loadSnapshot:async()=>({status:'fresh',data})});await view.ensureLoaded();
  const mode=root.querySelector('[data-sales-browse]');if(!mode)return {mode:false};mode.value='member';mode.dispatchEvent(new Event('change',{bubbles:true}));
  const outer=root.querySelector('.sales-member-group');outer.querySelector('summary').click();const dates=outer.querySelectorAll('.sales-member-accordion');dates[0].querySelector('summary').click();
  return {mode:true,groups:root.querySelectorAll('.sales-member-group').length,dates:dates.length,products:[...outer.querySelectorAll('.sales-product-status')].map(n=>n.textContent)};
 })()`);
 assert.equal(memberMode.mode,true,'a real member/date browsing switch must exist');assert.equal(memberMode.groups,1);assert.equal(memberMode.dates,2);assert.equal(memberMode.products.length,2);assert.match(memberMode.products.join(' '),/可申請/);assert.match(memberMode.products.join(' '),/完售/);

 const statusCombo=await evalJS("(()=>{const root=document.querySelector('#sales-root'),mode=root.querySelector('[data-sales-browse]');mode.value='date';mode.dispatchEvent(new Event('change',{bubbles:true}));root.querySelector('[data-sales-quick-status=available]').click();root.querySelector('[data-sales-quick-status=remaining_few]').click();return {pressed:[...root.querySelectorAll('[data-sales-quick-status]')].filter(x=>x.getAttribute('aria-pressed')==='true').map(x=>x.dataset.salesQuickStatus),select:root.querySelector('[data-sales-filter=status]').value,dates:root.querySelectorAll('.sales-date-accordion').length,chip:root.querySelector('.sales-filter-chips')?.textContent||''}})()");
 assert.deepEqual(statusCombo.pressed,['available','remaining_few'],'available and few chips must remain selected together');
 assert.equal(statusCombo.select,'multi','status dropdown should reflect a multi-status selection');
 // D-003: an open or revisited sales page must revalidate official data (fake clock, no real waiting).
 const freshness=await evalJS(`(async()=>{
  const {createSalesView,SALES_REVALIDATE_MS}=await import('/src/ui/sales.mjs');
  const root=document.createElement('div');document.body.append(root);
  let t=1_000_000,calls=0,visible=true,mode='ok';const timers=[];
  const mk=label=>({members:[{member_id:1,member_name:label}],places:[{place_id:1,date:'2030-04-11',place:'東京',sections:[{section:5,section_name:'第5部'}]},{place_id:2,date:'2030-04-12',place:'東京',sections:[{section:3,section_name:'第3部'}]}],membersecs:[{id:1,member_id:1,place_id:1,section:5,privilege:'A',soldout_flg:0,remaining_few:0},{id:2,member_id:1,place_id:2,section:3,privilege:'B',soldout_flg:0,remaining_few:0}]});
  const view=createSalesView(root,{now:()=>t,setTimer:(fn,ms)=>{const h={fn,ms,cancelled:false,fired:false};timers.push(h);return h},clearTimer:h=>{h.cancelled=true},isVisible:()=>visible,
   loadSnapshot:async()=>{calls++;if(mode==='down')return {status:'unavailable',stale:false,data:null,fetchedAt:null,error:'offline'};return {status:'fresh',stale:false,data:mk('版本'+calls),fetchedAt:new Date(t).toISOString(),error:''}}});
  const live=()=>timers.filter(h=>!h.cancelled&&!h.fired);
  const fire=()=>{const h=live().at(-1);if(!h)return false;h.fired=true;h.fn();return true};
  const settle=()=>new Promise(r=>setTimeout(r,30));
  const out={maxLive:0};const track=()=>{out.maxLive=Math.max(out.maxLive,live().length)};
  await view.ensureLoaded();track();out.first=calls;out.delay=live().at(-1)?.ms;out.window=SALES_REVALIDATE_MS;
  t+=10*60e3;await view.ensureLoaded();out.within=calls;
  const select=label=>[...root.querySelectorAll('select')].find(x=>x.getAttribute('aria-label')===label);
  select('活動日期').value='2030-04-11';select('活動日期').dispatchEvent(new Event('change',{bubbles:true}));
  root.querySelector('.sales-date-accordion summary').click();
  out.before={date:select('活動日期').value,open:root.querySelectorAll('.sales-date-accordion[open]').length,text:root.querySelector('.sales-last-updated').textContent,hasFirst:root.textContent.includes('版本1')};
  t+=7*3600e3;await view.ensureLoaded();await settle();track();out.afterSevenHours=calls;
  out.after={date:select('活動日期').value,open:root.querySelectorAll('.sales-date-accordion[open]').length,text:root.querySelector('.sales-last-updated').textContent,hasSecond:root.textContent.includes('版本2'),status:root.querySelector('.sales-status-message').className};
  visible=false;t+=31*60e3;fire();await settle();out.hiddenCalls=calls;
  visible=true;document.dispatchEvent(new Event('visibilitychange'));await settle();track();out.visibleCalls=calls;
  mode='down';t+=31*60e3;document.dispatchEvent(new Event('visibilitychange'));await settle();track();
  out.down={calls,status:root.querySelector('.sales-status-message').className,message:root.querySelector('.sales-status-message').textContent,stillHasData:root.textContent.includes('版本3'),text:root.querySelector('.sales-last-updated').textContent};
  out.maxLive=Math.max(out.maxLive,live().length);
  return out})()`);
 assert.equal(freshness.first,1);
 assert.equal(freshness.delay,freshness.window,'one revalidation timer armed for the 30-minute window');
 assert.equal(freshness.within,1,'revisiting inside the window does not refetch');
 assert.equal(freshness.afterSevenHours,2,'revisiting after seven hours revalidates official data');
 assert.deepEqual([freshness.after.date,freshness.after.open],[freshness.before.date,freshness.before.open],'filter and expanded date survive silent revalidation');
 assert.equal(freshness.after.hasSecond,true,'new official data is shown');
 assert.notEqual(freshness.after.text,freshness.before.text,'last-updated time follows the new fetch');
 assert.equal(freshness.hiddenCalls,2,'a hidden tab does not poll');
 assert.equal(freshness.visibleCalls,3,'becoming visible after the window revalidates once');
 assert.equal(freshness.down.calls,4);
 assert.match(freshness.down.status,/sales-state-stale/,'unreachable source marks previous data stale');
 assert.equal(freshness.down.stillHasData,true,'previous data stays visible when revalidation fails');
 assert.match(freshness.down.message,/暫時無法更新/);
 assert.equal(freshness.maxLive<=1,true,'never more than one pending timer (no poll storm)');
 // D-002: 全部展開 stays exact but builds heavy content in time slices.
 const expandAll=await evalJS(`(async()=>{
  const {createSalesView}=await import('/src/ui/sales.mjs');
  const members=Array.from({length:40},(_,i)=>({member_id:i+1,member_name:'展開成員'+(i+1)}));
  const places=Array.from({length:14},(_,i)=>({place_id:i+1,date:'2031-'+String(1+i%12).padStart(2,'0')+'-'+String(1+i).padStart(2,'0'),place:'會場'+i,sections:[1,2,3].map(n=>({section:n,section_name:n+'部'}))}));
  const secs=[];let id=1;for(const p of places)for(const m of members)for(const n of [1,2,3])secs.push({id:id++,member_id:m.member_id,place_id:p.place_id,section:n,privilege:'特典',soldout_flg:id%5===0?1:0,remaining_few:id%7===0?1:0});
  const data={members,places,membersecs:secs};
  const make=()=>{const root=document.createElement('div');document.body.append(root);return {root,view:createSalesView(root,{loadSnapshot:async()=>({status:'fresh',stale:false,data,fetchedAt:'2031-01-01T00:00:00.000Z',error:''})})}};
  const a=make(),b=make();await a.view.ensureLoaded();await b.view.ensureLoaded();
  const accordions=r=>[...r.querySelectorAll(':scope .sales-date-accordion')];
  const heading=r=>r.querySelector('.sales-results-heading')?.textContent||'';
  const out={dates:accordions(a.root).length,headingBefore:heading(a.root)};
  a.root.querySelector('[data-sales-action=expand-all]').click();
  out.syncOpen=accordions(a.root).filter(d=>d.open).length;
  out.syncExpanded=accordions(a.root).filter(d=>d.querySelector('summary').getAttribute('aria-expanded')==='true').length;
  out.syncFilled=accordions(a.root).filter(d=>d.querySelector('.sales-date-content').hasChildNodes()).length;
  out.headingAfter=heading(a.root);
  await a.view.whenIdle();
  out.idleFilled=accordions(a.root).filter(d=>d.querySelector('.sales-date-content').hasChildNodes()).length;
  for(const d of accordions(b.root))d.querySelector('summary').click();
  out.identical=accordions(a.root).map(d=>d.outerHTML).join('')===accordions(b.root).map(d=>d.outerHTML).join('');
  // A newer render cancels remaining slices without errors or half-built stale DOM.
  a.root.querySelector('[data-sales-action=collapse-all]').click();
  a.root.querySelector('[data-sales-action=expand-all]').click();
  a.root.querySelector('[data-sales-action=collapse-all]').click();
  await a.view.whenIdle();await new Promise(r=>setTimeout(r,120));
  out.afterCancelOpen=accordions(a.root).filter(d=>d.open).length;
  out.afterCancelFilled=accordions(a.root).filter(d=>d.querySelector('.sales-date-content').hasChildNodes()).length;
  return out})()`);
 assert.equal(expandAll.dates,14);
 assert.equal(expandAll.syncOpen,14,'every date is marked open immediately');
 assert.equal(expandAll.syncExpanded,14,'aria-expanded is exact immediately');
 assert.equal(expandAll.syncFilled<=3,true,'only the first screenful is built synchronously');
 assert.equal(expandAll.idleFilled,14,'all dates are filled once slicing finishes');
 assert.equal(expandAll.headingAfter,expandAll.headingBefore,'counts do not change');
 assert.equal(expandAll.identical,true,'time-sliced result is identical to opening every date by hand');
 assert.equal(expandAll.afterCancelOpen,0);assert.equal(expandAll.afterCancelFilled,0,'a newer render cancels pending slices');
 // D-001: a large schedule builds ticket cards per opened day instead of all at load.
 const lazySchedule=await evalJS(`(async()=>{
  const {renderSchedule,LAZY_SCHEDULE_ROWS}=await import('/src/ui/schedule.mjs');
  const mk=(n,days)=>Array.from({length:n},(_,i)=>({id:'lz'+i,eventDate:'2031-'+String(1+(i%days)%12).padStart(2,'0')+'-'+String(1+Math.floor((i%days)/12)).padStart(2,'0'),memberId:'m'+(i%7),member:{name:'成員'+(i%7)},part:1+(i%3),ownedQuantity:1,remainingQuantity:1,participationStatus:'unattended',format:'physical',event:{venue:'會場',name:'E'}}));
  const big=document.createElement('div'),small=document.createElement('div');document.body.append(big,small);
  renderSchedule(big,mk(LAZY_SCHEDULE_ROWS+60,10),[]);renderSchedule(small,mk(20,4),[]);
  const out={limit:LAZY_SCHEDULE_ROWS,days:big.querySelectorAll('details.schedule-day').length,bigInitial:big.querySelectorAll('.ticket-card').length,bigNodes:big.querySelectorAll('*').length,smallInitial:small.querySelectorAll('.ticket-card').length,summaryCounts:[...big.querySelectorAll('.schedule-day-count')].map(n=>n.textContent).join(',')};
  const first=big.querySelector('details.schedule-day');first.open=true;await new Promise(r=>setTimeout(r,60));
  out.firstDayCards=first.querySelectorAll('.ticket-card').length;out.afterOpen=big.querySelectorAll('.ticket-card').length;
  first.open=false;await new Promise(r=>setTimeout(r,30));first.open=true;await new Promise(r=>setTimeout(r,60));
  out.reopenCards=first.querySelectorAll('.ticket-card').length;
  return out})()`);
 assert.equal(lazySchedule.days,10);
 assert.equal(lazySchedule.bigInitial,0,'large schedule builds no ticket cards until a day is opened');
 assert.equal(lazySchedule.smallInitial,20,'small schedules keep the existing eager DOM');
 assert.equal(lazySchedule.firstDayCards,lazySchedule.afterOpen,'only the opened day is built');
 assert.equal(lazySchedule.firstDayCards>0,true);
 assert.equal(lazySchedule.reopenCards,lazySchedule.firstDayCards,'closing and reopening never duplicates cards');
 assert.match(lazySchedule.summaryCounts,/36張/,'day counts stay exact without the cards');

 // Opening a member with years of dates must not build every date row at once.
 const batchedMember=await evalJS(`(async()=>{
  const {createMemberDetailInline}=await import('/src/ui/statistics.mjs');
  const dates=Array.from({length:120},(_,i)=>new Date(Date.UTC(2030,0,1+i)).toISOString().slice(0,10));
  const sessions=dates.map(date=>({eventDate:date,part:1,ownedQuantity:1}));
  const tickets=dates.map((date,i)=>({id:'stress-'+i,memberId:'stress',eventDate:date,part:1,ownedQuantity:1,benefit:'券'}));
  const wins=new Map(dates.map(date=>[date+'|1',1]));
  const root=createMemberDetailInline({memberId:'stress',name:'壓測成員',ownedQuantity:120,sessions},tickets,wins);
  document.body.append(root);
  const initial=root.querySelectorAll('.statistics-member-day').length;
  const initialParts=root.querySelectorAll('.statistics-member-part-list').length;
  const first=root.querySelector('.statistics-member-day');
  first.open=true;await new Promise(r=>setTimeout(r,30));
  const part=first.querySelector('.statistics-member-part');
  part.open=true;await new Promise(r=>setTimeout(r,30));
  const editedForms=first.querySelectorAll('.statistics-ticket-record').length;
  // The oldest date isn't mounted yet; keep its edit reflected in the next batch.
  root.patchTicketRow('stress-0',{ownedQuantity:7});
  root.refreshMemberTotals({name:'壓測成員',ownedQuantity:126,
   sessions:sessions.map((s,i)=>i===0?{...s,ownedQuantity:7}:s)},wins);
  const more=root.querySelector('.statistics-member-more');
  more.click();
  const afterOne=root.querySelectorAll('.statistics-member-day').length;
  for(let i=0;i<3;i++)more.click();
  const all=root.querySelectorAll('.statistics-member-day').length;
  const labels=[...root.querySelectorAll('.statistics-member-day-summary strong')].map(x=>x.textContent);
  const oldest=root.querySelector('.statistics-member-day:last-child .statistics-member-total')?.textContent;
  const result={initial,initialParts,editedForms,afterOne,all,unique:new Set(labels).size,
   moreHidden:more.hidden,oldest,remainingLabel:more.textContent};
  root.remove();return result;
 })()`);
 assert.equal(batchedMember.initial,24,'initial opening mounts one small date batch');
 assert.equal(batchedMember.initialParts,0,'date parts remain lazy before a date opens');
 assert.equal(batchedMember.editedForms,1,'original ticket form works within an expanded date');
 assert.equal(batchedMember.afterOne,48,'more dates adds exactly one batch');
 assert.equal(batchedMember.all,120,'all dates remain reachable');
 assert.equal(batchedMember.unique,120,'loading batches must not duplicate dates');
 assert.equal(batchedMember.moreHidden,true,'load-more control disappears at the end');
 assert.equal(batchedMember.oldest,'7 張','edits to an unmounted date must be visible after loading');

 assert.equal(statusCombo.dates,2,'two separate fixture dates should remain after available+few selection');
 assert.match(statusCombo.chip,/可申請＋剩餘少量/,'selected statuses must be visible together');
 const toggledOff=await evalJS("(()=>{const root=document.querySelector('#sales-root');root.querySelector('[data-sales-quick-status=available]').click();return {selected:[...root.querySelectorAll('[data-sales-quick-status]')].filter(x=>x.getAttribute('aria-pressed')==='true').map(x=>x.dataset.salesQuickStatus),dates:root.querySelectorAll('.sales-date-accordion').length,select:root.querySelector('[data-sales-filter=status]').value}})()");
 assert.deepEqual(toggledOff,{selected:['remaining_few'],dates:1,select:'remaining_few'},'turning off only available must preserve few selection');
 const resetStatus=await evalJS("(()=>{const root=document.querySelector('#sales-root');root.querySelector('[data-sales-quick-status=all]').click();return {selected:[...root.querySelectorAll('[data-sales-quick-status]')].filter(x=>x.getAttribute('aria-pressed')==='true').map(x=>x.dataset.salesQuickStatus),select:root.querySelector('[data-sales-filter=status]').value,dates:root.querySelectorAll('.sales-date-accordion').length}})()");
 assert.deepEqual(resetStatus,{selected:['all'],select:'all',dates:2},'all statuses must clear the multi-status filter');

 const picker = await evalJS(`(async()=>{
  const {createSalesView}=await import('/src/ui/sales.mjs'),root=document.querySelector('#sales-root');
  localStorage.removeItem('ticketly:sales:selected-members:akb48-69th');
  const data={members:Array.from({length:500},(_,i)=>({member_id:i+1,member_name:'Member '+i})),places:[{place_id:1,date:'2030-01-01',place:'東京',sections:[{section:1,section_name:'第1部'}]}],membersecs:Array.from({length:500},(_,i)=>({id:i+1,member_id:i+1,place_id:1,section:1,privilege:'通常',soldout_flg:0,remaining_few:0})),entmasters:[]};
  const view=createSalesView(root,{loadSnapshot:async()=>({status:'fresh',data})});await view.ensureLoaded();
  const rendered=root.querySelectorAll('[data-sales-member-choice]').length;
  const first=root.querySelector('[data-sales-member-choice]'),start=performance.now();first.checked=false;first.dispatchEvent(new Event('change',{bubbles:true}));
  const duration=performance.now()-start,stable=first===root.querySelector('[data-sales-member-choice]');
  const search=root.querySelector('.sales-member-picker-content>input');search.value='Member 499';search.dispatchEvent(new Event('input',{bubbles:true}));
  const searched=root.querySelectorAll('[data-sales-member-choice]').length;
  const persisted=JSON.parse(localStorage.getItem('ticketly:sales:selected-members:akb48-69th')).length;
  localStorage.removeItem('ticketly:sales:selected-members:akb48-69th');
  return {rendered,stable,searched,persisted,duration};
 })()`);
 assert.equal(picker.rendered,80,'500-member picker renders a bounded batch');assert.equal(picker.stable,true);assert.equal(picker.searched,1);assert.equal(picker.persisted,499);
 assert.ok(picker.duration<500,`member checkbox handler exceeded 500ms: ${picker.duration}`);
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 const mobileTotals=await evalJS(`(async()=>{
  const {renderSchedule}=await import('/src/ui/schedule.mjs');
  const root=document.createElement('section');root.id='schedule-list';
  root.style.width='100%';document.body.append(root);
  renderSchedule(root,[
    {id:'align-a',eventDate:'2026-11-21',part:1,format:'physical',ownedQuantity:1,remainingQuantity:1,memberName:'成員甲',benefit:'私物サイン',event:{venue:'幕張'}},
    {id:'align-b',eventDate:'2026-11-21',part:1,format:'physical',ownedQuantity:2,remainingQuantity:2,memberName:'成員乙',benefit:'私物サイン',event:{venue:'幕張'}},
  ],[]);
  root.querySelector('.schedule-day').open=true;
  const rect=s=>root.querySelector(s).getBoundingClientRect().right;
  const vals={day:rect('.schedule-day-count'),part:rect('.schedule-part-count'),
    member:rect('[data-ticket-id=align-a] .ticket-card-count'),
    member2:rect('[data-ticket-id=align-b] .ticket-card-count'),
    daySize:getComputedStyle(root.querySelector('.schedule-day-count')).fontSize,
    partSize:getComputedStyle(root.querySelector('.schedule-part-count')).fontSize,
    memberSize:getComputedStyle(root.querySelector('.ticket-card-count')).fontSize};
  root.remove();return vals;
 })()`);
 await call('Emulation.clearDeviceMetricsOverride');
 assert.ok(Math.abs(mobileTotals.day-mobileTotals.part)<=1,
   'day and part unchanged on mobile: '+JSON.stringify(mobileTotals));
 assert.ok(Math.abs(mobileTotals.day-mobileTotals.member)<=1 &&
   Math.abs(mobileTotals.day-mobileTotals.member2)<=1,
   'day, part, and both members aligned on mobile: '+JSON.stringify(mobileTotals));
 assert.equal(mobileTotals.memberSize,mobileTotals.partSize,'mobile numbers have matching font sizes');

 // Match the desktop left/right action edges at a 390px phone viewport.
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 const mobileActions=await evalJS(scheduleActionProbe);
 await call('Emulation.clearDeviceMetricsOverride');
 assert.ok(Math.abs(mobileActions.transferLeft-mobileActions.rowLeft)<=3,
   'mobile transfer must align left: '+JSON.stringify(mobileActions));
 assert.ok(Math.abs(mobileActions.recycleRight-mobileActions.rowRight)<=3,
   'mobile recycle must align right: '+JSON.stringify(mobileActions));
 assert.ok(mobileActions.gap>8,'mobile action buttons must remain separated');

 assert.deepEqual(errors,[],'no browser exceptions or CSP violations');


 console.log(JSON.stringify({status:'pass',checks:['12-member comparison','member → date → part navigation','separate product availability','existing Shop holdings in schedule and ranking','application-only future activity','12-member checkbox interaction without replacing controls','daily/cumulative mode','monthly date/part/member cards','responsive schedule/history/statistics 320–1920','500-member picker search, preference and bounded rendering'],picker,responsive}));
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
