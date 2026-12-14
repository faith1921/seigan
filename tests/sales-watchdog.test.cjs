'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const now=Date.parse('2026-10-21T08:00:00Z');
const data=Array.from({length:100},(_,i)=>({id:i}));
function result({source='vps-sqlite-kv',time='2026-10-21T07:25:00Z',body=data,status=200}={}) {
 return new Response(JSON.stringify(body),{status,headers:{'x-ticketly-snapshot-source':source,'x-ticketly-fetched-at':time}});
}
test('monitor accepts healthy KV public data without credentials',async()=>{
 const {checkSalesHealth}=await import('../scripts/sales-watchdog.mjs');
 const healthy=await checkSalesHealth({now,fetchImpl:async(url,opts)=>{
  assert.equal(url,'https://seigan.pages.dev/api/sales/akb48-69th/membersecs');
  assert.equal(opts.method,'GET');
  assert.equal(opts.headers.authorization,undefined);
  return result();
 }});
 assert.equal(healthy.count,100);
 assert.equal(healthy.ageMinutes,35);
});
test('monitor rejects static fallback, stale, future, and malformed data',async()=>{
 const {checkSalesHealth}=await import('../scripts/sales-watchdog.mjs');
 for(const value of [{source:'scheduled-publication'},{time:'2026-10-20T08:00:00Z'},
 {time:'2026-10-21T08:06:00Z'},{body:[]},{status:503}]){
  await assert.rejects(checkSalesHealth({now,fetchImpl:async()=>result(value)}));
 }
});
test('alert webhook is opt-in and sends only redacted event without source data',async()=>{
 const {alertSalesProblem}=await import('../scripts/sales-watchdog.mjs');
 let called=0;
 const original=console.warn; console.warn=()=>{};
 try{assert.equal(await alertSalesProblem('test',{file:null,fetchImpl:async()=>{called++}}),false);}finally{console.warn=original;}
 assert.equal(called,0);
});

test('sales watchdog has a single notification path, no duplicate OnFailure alert',()=>{
 const fs=require('node:fs');
 const unit=fs.readFileSync(require('node:path').join(__dirname,'../deploy/sales-sync/seigan48-sales-watch.service'),'utf8');
 assert.doesNotMatch(unit,/^OnFailure=/m);
 assert.match(unit,/sales-watchdog.mjs/);
});
test('Telegram notifier does not activate without configured credentials',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 let calls=0;
 const old=console.warn;console.warn=()=>{};
 try {
  await assert.rejects(sendTelegramSalesAlert('test',{tokenFile:null,chatIdFile:null,fetchImpl:async()=>{calls++;}}),/telegram-unconfigured/);
  assert.equal(calls,0);
 } finally { console.warn=old; }
});
test('Telegram Bot API uses only its fixed host and POST with a numeric chat ID',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 const token='1234567:'+'a'.repeat(36);
 const requests=[];
 const sent=await sendTelegramSalesAlert('sales watchdog alert',{
  tokenFile:'/test/token',chatIdFile:'/test/chat',
  read:async file=>file==='/test/token'?token:'123456789',
  fetchImpl:async (url,opts)=>{
   requests.push({url,opts});
   return new Response(JSON.stringify({ok:true,result:{message_id:42}}),{status:200});
  },
 });
 assert.equal(sent,true);
 assert.equal(requests.length,1);
 assert.equal(requests[0].url,'https://api.telegram.org/bot'+token+'/sendMessage');
 assert.equal(requests[0].opts.method,'POST');
 assert.equal(requests[0].opts.redirect,'manual');
 const body=JSON.parse(requests[0].opts.body);
 assert.equal(body.chat_id,'123456789');
 assert.equal(body.text,'sales watchdog alert');
 assert.equal(requests[0].opts.body.includes(token),false);
});
test('Telegram validation rejects invalid bot/chat IDs before any outgoing network call',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 const token='1234567:'+'a'.repeat(36);
 let count=0;
 const base={tokenFile:'/test/token',chatIdFile:'/test/chat',fetchImpl:async()=>{count++;throw Error('unexpected network');}};
 await assert.rejects(sendTelegramSalesAlert('test',{...base,read:async file=>file==='/test/token'?'invalid': '12345'}),/telegram-invalid-token/);
 await assert.rejects(sendTelegramSalesAlert('test',{...base,read:async file=>file==='/test/token'?token:'@somewhere'}),/telegram-invalid-chat-id/);
 await assert.rejects(sendTelegramSalesAlert('test',{...base,read:async file=>file==='/test/token'?token:'0'}),/telegram-invalid-chat-id/);
 assert.equal(count,0);
});
test('Telegram rejects non-success responses with codes only and redacts network errors',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 const token='1234567:'+'a'.repeat(36);
 const base={tokenFile:'/test/token',chatIdFile:'/test/chat',read:async file=>file==='/test/token'?token:'11223344'};
 for(const [response,expected] of [
  [new Response('private upstream message',{status:429}),'sales-alert-telegram-http-429'],
  [new Response('{',{status:200}),'sales-alert-telegram-invalid-response'],
  [new Response(JSON.stringify({ok:false,description:'private upstream message'}),{status:200}),'sales-alert-telegram-send-rejected'],
 ]) {
  await assert.rejects(sendTelegramSalesAlert('test',{...base,fetchImpl:async()=>response}),error=>error.message===expected);
 }
 await assert.rejects(sendTelegramSalesAlert('test',{...base,fetchImpl:async()=>{throw Error('network exposes '+token);}}),error=>error.message==='sales-alert-telegram-network-failed');
});
test('alert routing selects exactly one Telegram or HTTPS webhook transport',async t=>{
 const {alertSalesProblem}=await import('../scripts/sales-watchdog.mjs');
 const fs=require('node:fs/promises');
 const os=require('node:os');
 const path=require('node:path');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sales-telegram-test-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const tokenFile=path.join(dir,'token');
 const chatIdFile=path.join(dir,'chat');
 const webhookFile=path.join(dir,'webhook');
 await fs.writeFile(tokenFile,'1234567:'+'a'.repeat(36));
 await fs.writeFile(chatIdFile,'123456789');
 await fs.writeFile(webhookFile,'https://example.test/sales-alert');
 const endpoints=[];
 const fetchImpl=async url=>{
  endpoints.push(String(url));
  return new Response(JSON.stringify(String(url).includes('api.telegram.org')?{ok:true,result:{message_id:42}}:{ok:true}),{status:200});
 };
 assert.equal(await alertSalesProblem('systemd-unit-failed:seigan48-sales.service',{
  channel:'telegram',telegramBotTokenFile:tokenFile,telegramChatIdFile:chatIdFile,file:webhookFile,fetchImpl}),true);
 assert.equal(endpoints.length,1);
 assert.ok(endpoints[0].startsWith('https://api.telegram.org/bot'));
 assert.equal(await alertSalesProblem('test',{channel:'webhook',file:webhookFile,fetchImpl}),true);
 assert.equal(endpoints.length,2);
 assert.equal(endpoints[1],'https://example.test/sales-alert');
 await assert.rejects(alertSalesProblem('test',{channel:'unknown',file:webhookFile,fetchImpl}),/unsupported-channel/);
 assert.equal(endpoints.length,2);
});

test('Telegram opt-in missing credentials fails unit instead of reporting successful alert',async()=>{
 const {alertSalesProblem}=await import('../scripts/sales-watchdog.mjs');
 let calls=0;
 const fetchImpl=async()=>{calls++; throw Error('should not send');};
 await assert.rejects(alertSalesProblem('test',{
   channel:'telegram',telegramBotTokenFile:null,telegramChatIdFile:null,fetchImpl,
 }),/telegram-unconfigured/);
 await assert.rejects(alertSalesProblem('test',{
   channel:undefined,telegramBotTokenFile:'/protected/token',telegramChatIdFile:'/protected/chat',fetchImpl,
 }),/telegram-channel-required/);
 assert.equal(calls,0);
 const {spawnSync}=require('node:child_process');
 const path=require('node:path');
 const script=path.join(__dirname,'../scripts/sales-watchdog.mjs');
 const cli=spawnSync(process.execPath,[script,'--unit-failed','seigan48-sales.service'],{
   env:{...process.env,SALES_ALERT_CHANNEL:'telegram',SALES_ALERT_TELEGRAM_BOT_TOKEN_FILE:'',
     SALES_ALERT_TELEGRAM_CHAT_ID_FILE:''},encoding:'utf8',timeout:5000,
 });
 assert.equal(cli.status,1);
 assert.match(cli.stderr,/sales-alert-telegram-unconfigured/);
});

test('Telegram retry 429 honors bounded retry_after and never repeats a successful delivery',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 const base={tokenFile:'/token',chatIdFile:'/chat',
   read:async file=>file==='/token'?'1234567:'+'a'.repeat(36):'12345678'};
 const pauses=[];
 let attempts=0;
 const success=new Response(JSON.stringify({ok:true,result:{message_id:5}}),{status:200});
 const sent=await sendTelegramSalesAlert('safe',{
   ...base,pause:async ms=>pauses.push(ms),
   fetchImpl:async()=>{
     attempts++;
     if(attempts===1) return new Response(JSON.stringify({ok:false,parameters:{retry_after:12}}),{status:429});
     return success;
   },
 });
 assert.equal(sent,true);
 assert.deepEqual(pauses,[6000],'rate limit backoff capped at 6s to leave a 4s systemd margin');
 assert.equal(attempts,2);
});

test('Telegram retries one 5xx and one network error; non-retryable 403 fails immediately',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 const base={tokenFile:'/token',chatIdFile:'/chat',
   read:async file=>file==='/token'?'1234567:'+'a'.repeat(36):'12345678'};
 for(const cause of ['network','server']){
   let attempts=0;const pauses=[];
   const result=await sendTelegramSalesAlert('safe',{
     ...base,pause:async ms=>pauses.push(ms),
     fetchImpl:async()=>{
       attempts++;
       if(attempts===1){
         if(cause==='network') throw Error('PRIVATE BOT TOKEN IN NETWORK ERROR');
         return new Response('server error',{status:503});
       }
       return new Response(JSON.stringify({ok:true,result:{message_id:1}}),{status:200});
     },
   });
   assert.equal(result,true);
   assert.equal(attempts,2);
   assert.deepEqual(pauses,[750]);
 }
 let attempts=0;
 await assert.rejects(sendTelegramSalesAlert('safe',{
   ...base,pause:async()=>{},
   fetchImpl:async()=>{attempts++;return new Response('forbidden',{status:403});},
 }),/sales-alert-telegram-http-403/);
 assert.equal(attempts,1);
});

test('Telegram private recipient ID rejects negative group and channel chat IDs',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 let calls=0;
 for(const chatId of ['-100123456789','-42','0','000999','@channel']){
   await assert.rejects(sendTelegramSalesAlert('test',{
     tokenFile:'/token',chatIdFile:'/chat',
     read:async file=>file==='/token'?'1234567:'+'a'.repeat(36):chatId,
     fetchImpl:async()=>{calls++;},
   }),/telegram-invalid-chat-id/);
 }
 assert.equal(calls,0);
});

test('Telegram unreadable credential errors are redacted to a stable code',async()=>{
 const {sendTelegramSalesAlert}=await import('../scripts/sales-watchdog.mjs');
 await assert.rejects(sendTelegramSalesAlert('safe',{
   tokenFile:'/private/secret-path',chatIdFile:'/private/secret-id',
   read:async()=>{throw Error('ENOENT includes /private/secret-path');},
 }),e=>e.message==='sales-alert-telegram-credential-unreadable');
});
