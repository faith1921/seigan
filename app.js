'use strict';
const $=s=>document.querySelector(s);const fmt=n=>Number(n||0).toLocaleString('ja-JP');
const uiPolicy=window.trustedTypes?.createPolicy('ticketly-ui',{createHTML:html=>{
 const s=String(html);
 if(/<\s*(?:script|iframe|object|embed|svg|math|form|meta|link|style)\b|<[^>]*\s(?:on[a-z]+|src|href|srcset)\s*=/i.test(s))throw Error('不安全的 HTML 標記');
 return s;
}});
const xmlPolicy=window.trustedTypes?.createPolicy('ticketly-xml',{createHTML:xml=>String(xml)});
const setHTML=(element,markup)=>{element.innerHTML=uiPolicy?uiPolicy.createHTML(markup):markup;};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const STORE='ticketly-lite-v1';let records=[],filteredDate='all',sortMode='slot';let lastCheck=null,storeSnapshot=null,storageLocked=false,lastSaveError='',pendingReconciliationBackup=null;
const MAX_RECORDS=50000,MAX_DAILY_MEMBERS=1024,MAX_EXPORT_CELLS=250000;
const XML_BAD=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const cleanXml=v=>String(v??'').replace(XML_BAD,'');
function validNumbers(r){return ['part','applied','won','lost','price','amount'].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)&&r.part>=1&&r.part<=100&&r.applied<=100000&&r.price<=100000&&r.amount<=10000000000&&r.applied===r.won+r.lost&&r.amount===r.won*r.price;}
function validImportedNumbers(r){return ['part','applied','won','lost','price','amount'].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)&&r.part>=1&&r.part<=100&&r.applied<=100000&&r.price<=100000&&r.amount<=10000000000&&r.applied===r.won+r.lost;}
function normalizeLabel(v){return cleanXml(v).normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g,'')}
function norm(t){return String(t||'').normalize('NFKC').replace(/\r\n?/g,'\n').replace(/\\\n/g,'\n').replace(/\u00a0/g,' ')}
function asNum(t){return Number(String(t||'0').replace(/,/g,''))||0}
function normalizeDate(year,month,day){const d=new Date(Date.UTC(year,month-1,day));if(d.getUTCFullYear()!==year||d.getUTCMonth()!==month-1||d.getUTCDate()!==day)return '';return [year,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-')}
function parseTitle(title,anchor){const s=title.trim();if(s.length>300||!/第[ \t]*\d{1,3}[ \t]*部/.test(s))return null;const mat=s.match(/【\s*(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日(?:\(([^)]*)\))?\s*([^】]*)】\s*(?:AKB48\s*)?(.+?)\s*第\s*(\d+)\s*部(?:\s*【([^】]+)】)?/);
 if(!mat) return null; const [_,explicitYear,m,d,weekday,venue,member,part,perk]=mat;
 const date=chooseEventDate(explicitYear?Number(explicitYear):null,Number(m),Number(d),weekday,anchor);if(!date)return null;
 return {date,weekday,venue:normalizeLabel(venue.trim()),member:normalizeLabel(member).replace(/\s+/g,''),part:Number(part),perk:normalizeLabel((perk||'').trim()),kind:/オンライン|お話し会|online/i.test(s+' '+venue)?'線上':'現地'};}
// Without a year in the product title, use the payment date in the mail as
// the reference and cross-check the Japanese weekday. Otherwise use today.
function mailAnchor(t){const match=t.match(/(?:支払開始予定|支払期日予定|支払開始|メール受信日時)\s*:\s*(\d{4})-(\d{1,2})-(\d{1,2})/);if(match)return new Date(Date.UTC(+match[1],+match[2]-1,+match[3]));const n=new Date();return new Date(Date.UTC(n.getFullYear(),n.getMonth(),n.getDate()))}
function chooseEventDate(explicitYear,m,d,weekday,anchor){
 if(explicitYear)return normalizeDate(explicitYear,m,d);
 const w=(weekday||'').trim().replace(/曜日?$/,'');const names={'日':0,'月':1,'火':2,'水':3,'木':4,'金':5,'土':6,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6};
 const dayValue=names[w];const candidates=[];
 for(let y=anchor.getUTCFullYear()-1;y<=anchor.getUTCFullYear()+4;y++){
  const dt=normalizeDate(y,m,d);if(!dt)continue;
  const at=new Date(dt+'T00:00:00Z');const delta=(at.getTime()-anchor.getTime())/86400000;
  candidates.push({dt,delta,weekdayMatch:dayValue===undefined||at.getUTCDay()===dayValue});
 }
 const future=candidates.filter(x=>x.delta>=-2&&x.delta<900);
 const matched=future.filter(x=>x.weekdayMatch);
 return (matched[0]||future[0]||candidates.filter(x=>x.weekdayMatch)[0]||candidates[0])?.dt||'';
}
function parseMail(text){const raw=String(text||'');if(raw.length>2000000)throw Error('郵件內容太大，請分段貼上。');const t=norm(cleanXml(raw));const anchor=mailAnchor(t);if(t.length>2000000)throw Error('郵件內容太大，請分段貼上。');
 if(t.split('\n').length>50000||t.split('\n').some(line=>line.length>4000))throw Error('郵件格式過長，請分段貼上。');
 if(!/商品名[ \t]*:/m.test(t))throw Error('未找到「商品名」明細，請貼上完整的抽選結果郵件。');
 const roundMatch=t.match(/第\s*(\d+)\s*販売\s*第\s*(\d+)\s*次/);const round=roundMatch?`第${roundMatch[1]}販売 第${roundMatch[2]}次`:'';
 const evMatch=t.match(/(?:^|\n)[ \t]*【抽選申込[^】]{0,100}】[ \t]*([^\n』]{1,200})/);const ev=evMatch?evMatch[1].trim():'AKB48 Official Shop盤';
 const orderMatches=[...t.matchAll(/(?:^|\n)[ \t]*(?:[●■][ \t]*)?申込番号[ \t]*:[ \t]*([\d-]+)/gm)];
 if(!orderMatches.length)throw Error('找不到申込番号，請確認是完整的抽選郵件。');
 const items=[],issues=[];let seenProducts=0;
 for(let oi=0;oi<orderMatches.length;oi++){
   const start=orderMatches[oi].index;const end=oi+1<orderMatches.length?orderMatches[oi+1].index:t.length;
   const order=orderMatches[oi][1];const section=t.slice(start,end);const products=[...section.matchAll(/(?:^|\n)[ \t]*商品名[ \t]*:[ \t]*([^\n]+)/gm)];
   seenProducts+=products.length;if(seenProducts>1000)throw Error('郵件商品明細超過單封安全上限（1000 筆），請分段貼上');
   for(let j=0;j<products.length;j++){
     const endProd=j+1<products.length?products[j+1].index:section.length;
     const block=section.slice(products[j].index,endProd);const title=products[j][1];const info=parseTitle(title,anchor);
     const appliedMatch=block.match(/申込数[ \t]*:[ \t]*([\d,]+)/),wonMatch=block.match(/当選数[ \t]*:[ \t]*([\d,]+)/),lostMatch=block.match(/落選数[ \t]*:[ \t]*([\d,]+)/);
      const counts=appliedMatch&&wonMatch&&lostMatch?[null,appliedMatch[1],wonMatch[1],lostMatch[1]]:null;
     const subtotal=block.match(/小計[ \t]*:[ \t]*([\d,]+)[ \t]*円/);
     const unit=block.match(/単価[ \t]*([\d,]+)[ \t]*円/);
     if(!info||!counts){issues.push(`無法辨識：${title.slice(0,65)}`);continue}
     const applied=asNum(counts[1]),won=asNum(counts[2]),lost=asNum(counts[3]);const price=unit?asNum(unit[1]):1200;const amount=subtotal?asNum(subtotal[1]):won*price;
     if(!validNumbers({...info,applied,won,lost,price,amount})){
         issues.push(`${title.slice(0,50)}：張數或金額不一致／超出合理範圍`);continue
       }
     const item={...info,order,event:ev,round,applied,won,lost,amount,price};
     item.id=[item.order,item.date,item.venue,item.member,item.part,item.perk,item.round].join('|');
     try{items.push(validateBackupRow(item).item)}catch(e){issues.push('明細超出可備份的格式範圍：'+e.message)}
   }
 }
 if(seenProducts>MAX_RECORDS)throw Error('郵件商品明細過多');
  if(!items.length)throw Error('沒有成功辨識任何部別。請確認郵件包含商品名、申込数、当選数和落選数。');
 const headerWon=t.match(/(?:^|\n)[ \t]*(?:[■●][ \t]*)?当選枚数[ \t]*:[ \t]*([\d,]+)[ \t]*枚/);
 const headerMoney=t.match(/(?:^|\n)[ \t]*(?:[■●][ \t]*)?合計額[ \t]*:[ \t]*([\d,]+)[ \t]*円/);
 const sumWon=items.reduce((s,r)=>s+r.won,0),sumMoney=items.reduce((s,r)=>s+r.amount,0);
 const check={orders:orderMatches.length,products:seenProducts,parsed:items.length,applied:items.reduce((s,r)=>s+r.applied,0),won:sumWon,amount:sumMoney,headerWon:headerWon?asNum(headerWon[1]):null,headerMoney:headerMoney?asNum(headerMoney[1]):null,issues};
 if(check.headerWon!==null&&check.headerWon!==check.won)issues.push(`郵件寫當選 ${check.headerWon} 張，但明細加總是 ${check.won} 張`);
 if(check.headerMoney!==null&&check.headerMoney!==check.amount)issues.push(`郵件寫 ¥${fmt(check.headerMoney)}，但明細加總 ¥${fmt(check.amount)}`);
 if(check.products!==check.parsed)issues.push(`找到 ${check.products} 筆商品，只成功解析 ${check.parsed} 筆`);
  const keys=new Set();
  for(const item of items){const key=uniqueKey(item);if(keys.has(key))issues.push('郵件內存在重複抽選明細，未儲存資料：'+item.member+' 第'+item.part+'部');keys.add(key)}
 return {items,check};
}
globalThis.TicketlyTools=Object.freeze({
 parseOfficialMail:text=>parseMail(text),
 exportSchedule:rows=>makeXlsx(rows.map(r=>({
  id:r.id||'',event:r.event||'AKB48 握手券日程',round:'',order:'',date:r.date,
  venue:r.venue||'',member:r.member||'',part:r.part,perk:r.perk||'',kind:r.kind||'現地',sessionTime:r.sessionTime||'',
  applied:r.applied,won:r.won,lost:r.lost,price:r.price||0,amount:r.amount||0,
 })),false)
});
function save(next=records){
 try{
  if(storageLocked)throw Error('原始資料需要救援，已禁止覆寫。請先下載原始資料。');
  if(localStorage.getItem(STORE)!==storeSnapshot)throw Error('其他分頁已更新紀錄。請重新整理此分頁，避免覆蓋資料。');
  if(pendingReconciliationBackup!==null){
   const backupKey=STORE+'-before-v05-reconcile';
   const previousBackup=localStorage.getItem(backupKey);
   if(previousBackup!==null&&previousBackup!==pendingReconciliationBackup)throw Error('存在不同版本的舊資料備份，已暫停整理，請先下載原始資料');
   if(previousBackup===null)localStorage.setItem(backupKey,pendingReconciliationBackup);
  }
  const serialized=JSON.stringify(next);
  localStorage.setItem(STORE,serialized);storeSnapshot=serialized;pendingReconciliationBackup=null;lastSaveError='';return true;
 }catch(e){lastSaveError=e.message;setMsg('本機儲存失敗：'+e.message,'err');return false}
}
function load({persistReconciliation=true}={}){
 let raw=null;
 pendingReconciliationBackup=null;
 try{
  raw=localStorage.getItem(STORE);storeSnapshot=raw;
  const found=JSON.parse(raw??'[]');
  if(!Array.isArray(found))throw Error('本機資料格式不正確');
  if(found.length>MAX_RECORDS)throw Error('本機紀錄超過 50,000 筆上限');
  if(found.some(r=>!r||typeof r.id!=='string'||typeof r.date!=='string'||typeof r.member!=='string'||typeof r.order!=='string'||!r.id||!r.date||!r.member||!r.order))throw Error('舊紀錄缺少必要欄位或欄位型別錯誤');
  const cleaned=reconcile(found);
  if(cleaned.duplicates)pendingReconciliationBackup=raw??'[]';
  if(cleaned.duplicates&&persistReconciliation){
   if(!save(cleaned.rows))throw Error(lastSaveError);
   setMsg('已合併 '+cleaned.duplicates+' 筆舊版重複紀錄（原始資料已另存備份）。','warn');
  }
  records=cleaned.rows;storageLocked=false;$('#rescue').hidden=true;
 }catch(e){
  records=[];storageLocked=true;pendingReconciliationBackup=null;$('#rescue').hidden=raw===null;
  setMsg('本機資料載入失敗，已停止寫入以防資料遺失：'+e.message+'。請先下載原始資料。','err');
 }
}
function setMsg(msg,kind=''){const el=$('#message');el.textContent=msg;el.className='message '+kind}
function groupBy(items,field){const d=new Map();for(const r of items){const k=r[field];if(!d.has(k))d.set(k,[]);d.get(k).push(r)}return d}
function totals(arr){return {applied:arr.reduce((s,r)=>s+r.applied,0),won:arr.reduce((s,r)=>s+r.won,0),amount:arr.reduce((s,r)=>s+r.amount,0)}}
function prettyDate(date){const d=new Date(date+'T12:00:00');return date.replaceAll('-','/')+' ('+'日一二三四五六'[d.getDay()]+')'}
function winning(){return records.filter(r=>Number(r.won)>0)}
function mergedPerks(rows,showPart=false){
 const groups=new Map();
 for(const r of rows){if(Number(r.won)<=0)continue;const key=(showPart?String(r.part)+'|':'')+(r.perk||'一般券');
  groups.set(key,(groups.get(key)||0)+Number(r.won));}
 return [...groups].map(([key,n])=>{const sep=key.indexOf('|');const name=sep>=0?key.slice(sep+1):key;
  return `${showPart?'第'+key.slice(0,sep)+'部 · ':''}${name} ${n} 張`}).join(' · ');
}
// Same order + same activity day/venue/member/part/perk is one line,
// even if an earlier version guessed a different YEAR for that day.
function uniqueKey(r){return [String(r.order||'').trim(),String(r.date||'').slice(5),String(r.venue||'').trim(),
 String(r.member||'').replace(/\s+/g,''),Number(r.part),String(r.perk||'').trim(),String(r.round||'').trim()].join('|')}
function normalizeRecord(r){
 if(!r||!r.date||!r.member)return r;
 const out={...r}; for(const k of ['part','applied','won','lost','price','amount'])out[k]=asNum(out[k]);
 out.id=[out.order,out.date,out.venue,out.member,out.part,out.perk,out.round].join('|');return out
}
function reconcile(rows){const dict=new Map();let duplicates=0;
 for(const raw of rows){if(!raw||!raw.date||!raw.member)continue;const r=normalizeRecord(raw), key=uniqueKey(r);
  if(dict.has(key))duplicates++; dict.set(key,r)}
 if(dict.size>MAX_RECORDS)throw Error('紀錄超過 50,000 筆上限，未儲存資料');return {rows:[...dict.values()],duplicates};
}
function render(){
 const wins=winning(),empty=!wins.length;
 $('#empty').hidden=!empty;$('#results').hidden=empty;
 setHTML($('#empty'),records.length
  ?'<span class="flower">🌸</span><strong>目前沒有當選場次</strong><br>落選明細已保存在本機，但不會顯示在日程。'
  :'<span class="flower">🌸</span><strong>貼上郵件，整理結果會出現在這裡</strong><br>一次讀完整封信，不必逐部輸入。');
 if(empty)return;
 const ts=totals(wins);$('#totalWon').textContent=fmt(ts.won);$('#totalYen').textContent='¥'+fmt(ts.amount);
 const memberCounts=[...groupBy(wins,'member')].map(([member,items])=>({member,count:totals(items).won}))
  .sort((a,b)=>b.count-a.count||a.member.localeCompare(b.member,'ja'));
 setHTML($('#memberTotals'),memberCounts.map(({member,count})=>`<div class="member-total-item"><span class="person">${esc(member)}</span><span class="amount">${fmt(count)}<small>張</small></span></div>`).join(''));
 const byDate=groupBy([...wins].sort((a,b)=>a.date.localeCompare(b.date)||a.part-b.part),'date');
 const dates=[...byDate.keys()];if(filteredDate!=='all'&&!byDate.has(filteredDate))filteredDate='all';
 $('#totalRows').textContent=`共 ${dates.length} 個活動日 · ${ts.won} 張當選券`;
 document.querySelectorAll('[data-sort]').forEach(b=>{const active=b.dataset.sort===sortMode;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))});
 setHTML($('#tabs'),`<button class="tab ${filteredDate==='all'?'active':''}" data-date="all"><strong>全部日期</strong><small>共 ${ts.won} 張</small></button>`+
 dates.map(d=>{const t=totals(byDate.get(d));const parts=d.split('-');return `<button class="tab ${filteredDate===d?'active':''}" data-date="${esc(d)}"><strong>${+parts[1]} 月 ${+parts[2]} 日</strong><small>當選 ${t.won} 張</small></button>`}).join(''));
 setHTML($('#groups'),[...byDate].filter(([date])=>filteredDate==='all'||filteredDate===date).map(([date,group])=>{
 const a=totals(group),places=[...new Set(group.map(r=>r.venue).filter(Boolean))].join(' / ');
 let html=`<section class="paper group"><div class="group-head"><div><div class="group-title">${esc(prettyDate(date))}</div><div class="group-place">${esc(places)}</div></div><div class="group-total count">當選 ${fmt(a.won)} 張<small>¥${fmt(a.amount)}</small></div></div>`;
 if(sortMode==='slot'){
  const bySlot=groupBy([...group].sort((x,y)=>x.part-y.part||x.member.localeCompare(y.member,'ja')),'part');
  for(const [part,rows] of bySlot){html+=`<div class="slot-block"><div class="slot-head"><strong>第 ${part} 部</strong><span>共 ${totals(rows).won} 張</span></div><div class="slot-people">`;
   const byMember=groupBy(rows,'member');for(const [name,items] of byMember){html+=`<div class="person-line"><span class="name">${esc(name)}</span><span class="ticket-count">${totals(items).won} 張</span><span class="perks">${esc(mergedPerks(items))}</span></div>`}
   html+='</div></div>'}
 }else{
  const byMember=groupBy([...group].sort((x,y)=>x.member.localeCompare(y.member,'ja')||x.part-y.part),'member');
  for(const [name,rows] of byMember){html+=`<div class="member"><div class="member-top"><span class="name">${esc(name)}</span><span class="member-stat count">${totals(rows).won} 張</span></div><div class="sessions">`;
  const perkSlots=groupBy(rows,'part');for(const [part,parts] of perkSlots){
  const perkCounts=groupBy(parts,'perk');for(const [perk,partRows] of perkCounts){
    html+=`<span class="session">第${part}部 ${esc(perk||'一般券')} <b class="count">${totals(partRows).won} 張</b></span>`}}
  html+='</div></div>'}
 }
 return html+'</section>'}).join(''));
 setHTML($('#warnings'),lastCheck?.issues?.length?`<div class="alert">⚠️ 本次解析需核對：${lastCheck.issues.map(esc).join('；')}</div>`:'');
}
$('#tabs').addEventListener('click',e=>{const btn=e.target.closest('[data-date]');if(btn){filteredDate=btn.dataset.date;render()}});
document.querySelectorAll('[data-sort]').forEach(b=>b.onclick=()=>{sortMode=b.dataset.sort;render()});
$('#parse').onclick=()=>{
 try{
  const {items,check}=parseMail($('#mail').value);
  if(check.issues.length)throw Error('郵件解析不完整，未儲存資料：'+check.issues.slice(0,3).join('；')+(check.issues.length>3?'（另有其他異常）':''));
  const existing=new Map(records.map(r=>[uniqueKey(r),r]));let newN=0,updN=0;
  for(const item of items){const key=uniqueKey(item);if(existing.has(key))updN++;else newN++;existing.set(key,item)}
  const next=reconcile([...existing.values()]).rows;
  if(!save(next))throw Error('本機儲存失敗：'+(lastSaveError||'原紀錄未變更。'));
  records=next;lastCheck=check;$('#mail').value='';render();
  setMsg('✓ 解析 '+check.orders+' 組申込番号、'+check.parsed+' 筆明細；當選 '+check.won+' 張（¥'+fmt(check.amount)+'）。新增 '+newN+'、更新 '+updN+'。金額與郵件核對一致。','ok');
 }catch(e){setMsg('⚠️ '+e.message,'err')}
};
 // Example mail is synthetic, with non-real numeric order IDs.
$('#sampleBtn').onclick=()=>{let lines=['【AKB48 Official Shop盤】 第1販売 第4次申込み抽選結果のお知らせ','■当選結果：一部当選','■当選枚数：35枚','■合計額：42,000円（税込）'];const samples=[
 ['900000-000001','2月7日(日)','幕張メッセ',[['秋山 由奈',1,'私物サイン',2,2],['秋山 由奈',5,'色紙サイン',2,2],['秋山 由奈',6,'私物サイン',2,2],['小栗 有以',1,'色紙サイン',3,0],['佐藤 綺星',4,'私物サイン',3,0],['佐藤 綺星',5,'私物サイン',3,1],['八木 愛月',5,'私物サイン',2,2],['八木 愛月',6,'色紙サイン',2,2]]],
 ['900000-000002','4月10日(土)','東京ビッグサイト',[['秋山 由奈',1,'色紙サイン',2,2],['秋山 由奈',2,'私物サイン',2,2],['秋山 由奈',3,'色紙サイン',2,2],['秋山 由奈',5,'私物サイン',2,2],['小栗 有以',6,'色紙サイン',3,0],['八木 愛月',2,'色紙サイン',2,2],['八木 愛月',6,'私物サイン',2,2]]],
 ['900000-000003','4月11日(日)','東京ビッグサイト',[['秋山 由奈',1,'色紙サイン',2,2],['秋山 由奈',2,'私物サイン',2,2],['秋山 由奈',3,'色紙サイン',2,2],['秋山 由奈',5,'私物サイン',2,2],['佐藤 綺星',1,'色紙サイン',2,0],['佐藤 綺星',5,'色紙サイン',3,1],['八木 愛月',3,'私物サイン',2,1],['八木 愛月',6,'私物サイン',2,2]]]];
 for(const [id,day,place,items] of samples){lines.push(`●申込番号：${id}`,'【抽選申込/第1販売 第4次】AKB48 69thシングル「タイトル未定」Official Shop盤','●抽選（当落）結果');for(const [member,part,perk,applied,won] of items)lines.push(`商品名：【${day} ${place}】 AKB48 ${member} 第${part}部 【${perk}】`,`申込数：${applied}枚　当選数：${won}枚　落選数：${applied-won}枚`,`小計：${won*1200}円（単価1,200円）`)}$('#mail').value=lines.join('\n\n');setMsg('已填入 3 組申込番号、23 筆明細的模擬信，按「解析並加入紀錄」查看。')};
// A minimal standalone XLSX writer, with no third-party CDN or backend.
const FIELDS=['id','event','round','order','date','venue','member','part','perk','kind','applied','won','lost','price','amount'];
const HEADERS=['紀錄ID','活動名稱','抽選輪次','申込番号','活動日期','場地','成員','部別','特典','形式','申請張數','當選張數','落選張數','單價日圓','合計日圓'];
const encoder=new TextEncoder(),decoder=new TextDecoder();const xmlEsc=v=>cleanXml(v).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]));
let crcTable;function crc32(bytes){if(!crcTable)crcTable=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=(n&1)?0xEDB88320^(n>>>1):n>>>1;return n>>>0});let c=0xFFFFFFFF;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0}
const u16=v=>[v&255,(v>>>8)&255],u32=v=>[v&255,(v>>>8)&255,(v>>>16)&255,(v>>>24)&255];
function zipCreate(files){let parts=[],central=[],offset=0;for(const [name,content] of files){const n=encoder.encode(name),v=encoder.encode(content),crc=crc32(v),local=new Uint8Array([0x50,0x4b,3,4,20,0,0,0,0,0,0,0,0,0,...u32(crc),...u32(v.length),...u32(v.length),...u16(n.length),0,0]);parts.push(local,n,v);const cen=new Uint8Array([0x50,0x4b,1,2,20,0,20,0,0,0,0,0,0,0,0,0,...u32(crc),...u32(v.length),...u32(v.length),...u16(n.length),0,0,0,0,0,0,0,0,0,0,0,0,...u32(offset)]);central.push(cen,n);offset+=local.length+n.length+v.length}const cdSize=central.reduce((n,b)=>n+b.length,0);return new Blob([...parts,...central,new Uint8Array([0x50,0x4b,5,6,0,0,0,0,...u16(files.length),...u16(files.length),...u32(cdSize),...u32(offset),0,0])],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})}
function xlCol(i){let s='';for(i++;i;i=Math.floor((i-1)/26))s=String.fromCharCode(65+(i-1)%26)+s;return s}
// Date blocks: each row is a time slot, each numeric column is a winning member.
// Second sheet is deliberately hidden backup data for round-trip import.
function eventBlocks(data){const byDate=groupBy([...data].filter(r=>r.won>0).sort((a,b)=>a.date.localeCompare(b.date)||a.part-b.part),'date');return [...byDate].map(([date,rows])=>{
 const members=[...new Set(rows.map(r=>r.member))].sort((a,b)=>a.localeCompare(b,'ja'));
 const slots=[...new Set(rows.map(r=>r.part))].sort((a,b)=>a-b);
 return {date,rows,members,slots,venues:[...new Set(rows.map(r=>r.venue).filter(Boolean))].join('／')};
})}
function worksheetXml(cells,merges,widths,summary=false){
 const cellList=(r,row)=>{
 const values=Array.isArray(row)?row:row.cells,ht=Array.isArray(row)?'':(row.height?` ht="${row.height}" customHeight="1"`:''),
 nodes=values.map((v,i)=>{
 if(v===null||v===undefined)return '';
 const label=xlCol(i)+r;const style=typeof v==='object'&&v!==null?v.style||0:0;
 const value=typeof v==='object'&&v!==null?v.value:v;
 if(typeof value==='number')return `<c r="${label}" s="${style}"><v>${value}</v></c>`;
 return `<c r="${label}" s="${style}" t="inlineStr"><is><t>${xmlEsc(value)}</t></is></c>`;
 }).join('');return `<row r="${r}"${ht}>${nodes}</row>`};
 const cols=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
 const mergeXml=merges.length?`<mergeCells count="${merges.length}">${merges.map(x=>`<mergeCell ref="${x}"/>`).join('')}</mergeCells>`:'';
 return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView showGridLines="${summary?'0':'1'}" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="23"/><cols>${cols}</cols><sheetData>${cells.map((r,i)=>cellList(i+1,r)).join('')}</sheetData>${mergeXml}<printOptions horizontalCentered="1"/><pageMargins left="0.35" right="0.35" top="0.5" bottom="0.5" header="0.15" footer="0.15"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}
function summarySheet(data){
 const blocks=eventBlocks(data);
 if(blocks.some(b=>b.members.length>MAX_DAILY_MEMBERS))throw Error('單日成員過多，無法匯出 Excel');
 const estimated=blocks.reduce((n,b)=>n+(b.slots.length+5)*(b.members.length+2),0);
 if(estimated>MAX_EXPORT_CELLS)throw Error('日程表儲存格超過安全容量，請減少紀錄');
 const maxCols=Math.max(4,...blocks.map(b=>b.members.length+2));
 const maxCol=xlCol(maxCols-1),rows=[],merges=[];
 const band=(label,style,height=35)=>{const row=rows.length+1;rows.push({height,cells:[{value:label,style}]});merges.push(`A${row}:${maxCol}${row}`)};
 const padRow=()=>rows.push({height:13,cells:[]});
 const showCount=totals(data.filter(r=>r.won>0));
 band('星願 💫 推しごと   /   握手券日程表',1,51);
 band(`${blocks.length} 個活動日    •    當選 ${fmt(showCount.won)} 張    •    ¥${fmt(showCount.amount)}    |    依日期・部別・成員彙整`,5,31);
 padRow();
 for(const b of blocks){
  const perMember=new Map(),perPart=new Map(),partTimes=new Map();
  for(const r of b.rows){
   perMember.set(r.member,(perMember.get(r.member)||0)+r.won);
   if(!perPart.has(r.part))perPart.set(r.part,new Map());
   if(r.sessionTime&&!partTimes.has(r.part))partTimes.set(r.part,r.sessionTime);
   const part=perPart.get(r.part);part.set(r.member,(part.get(r.member)||0)+r.won);
  }
  band(`${prettyDate(b.date)}    /    ${b.venues}    /    當選 ${totals(b.rows).won} 張`,6,40);
  const heads=[{value:'時段',style:2},...b.members.map(m=>({value:m,style:2})),{value:'當部合計',style:2}];rows.push({height:32,cells:heads});
  for(let i=0;i<b.slots.length;i++){
   const part=b.slots[i];const partCounts=perPart.get(part);const counts=b.members.map(member=>partCounts.get(member)||0);
   const rowStyle=i%2?9:8;
   rows.push({height:32,cells:[{value:'第 '+part+' 部'+(partTimes.has(part)?' '+partTimes.get(part):''),style:3},...counts.map(n=>({value:n||'',style:n?10:rowStyle})),{value:counts.reduce((a,c)=>a+c,0),style:11}]});
  }
  const memberCounts=b.members.map(member=>perMember.get(member)||0);
  rows.push({height:34,cells:[{value:'當日合計',style:4},...memberCounts.map(n=>({value:n||'',style:4})),{value:memberCounts.reduce((a,c)=>a+c,0),style:12}]});
  padRow();padRow();
 }
 if(!blocks.length)band('目前沒有當選資料',5);
 return worksheetXml(rows,merges,[27,...Array(maxCols-2).fill(19),16],true);
}
function backupSheet(data){const rows=[HEADERS,...data.map(r=>FIELDS.map(k=>r[k]??''))];return worksheetXml(rows,[],[25,20,20,20,16,25,18,10,18,12,12,12,12,12,12]);}
function makeXlsx(data,includeBackup=true){const files=[
 ['[Content_Types].xml',`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
 ['_rels/.rels',`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
 ['xl/workbook.xml',`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="每日各部" sheetId="1" r:id="rId1"/><sheet name="備份資料" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`],
 ['xl/_rels/workbook.xml.rels',`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
 ['xl/styles.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="5"><font><sz val="11"/><name val="Aptos"/><color rgb="FF2D3B49"/></font><font><sz val="16"/><b/><name val="Aptos"/><color rgb="FFFFFFFF"/></font><font><sz val="11"/><b/><name val="Aptos"/><color rgb="FF23394D"/></font><font><sz val="11"/><b/><name val="Aptos"/><color rgb="FF465A6B"/></font><font><sz val="11"/><b/><name val="Aptos"/><color rgb="FF1A6678"/></font></fonts><fills count="8"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF263F53"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDE8EE"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDF3F6"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE6EEF2"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill></fills><borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD0DBE3"/></left><right style="thin"><color rgb="FFD0DBE3"/></right><top style="thin"><color rgb="FFD0DBE3"/></top><bottom style="thin"><color rgb="FFD0DBE3"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFC7D3DC"/></left><right style="thin"><color rgb="FFC7D3DC"/></right><top style="medium"><color rgb="FF9FB1BE"/></top><bottom style="thin"><color rgb="FFC7D3DC"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="13"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="left" vertical="center" indent="1"/></xf><xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFill="1" applyFont="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="3" fillId="7" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="2" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="3" fillId="7" borderId="0" xfId="0" applyFill="1"><alignment horizontal="left" vertical="center" indent="1"/></xf><xf numFmtId="0" fontId="2" fillId="6" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="left" vertical="center" indent="1"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="7" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="4" fillId="7" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
 ['xl/worksheets/sheet1.xml',summarySheet(data)],
 ['xl/worksheets/sheet2.xml',backupSheet(data)]
 ];
 if(!includeBackup){
  const remove=[[0,/<Override PartName="\/xl\/worksheets\/sheet2\.xml"[^>]*\/>/],[2,/<sheet name="備份資料"[^>]*\/>/],[3,/<Relationship Id="rId2"[^>]*\/>/]];
  for(const [i,pattern] of remove){if(!pattern.test(files[i][1]))throw Error('日程 Excel 格式不符');files[i][1]=files[i][1].replace(pattern,'')}
  files.pop();
 }
 for(const [name,xml] of files){if(name.startsWith('xl/worksheets/')&&encoder.encode(xml).byteLength>ZIP_ENTRY_MAX)throw Error('Excel 工作表超過安全容量，請先減少紀錄或使用緊急原始資料備份');}
 const output=zipCreate(files);
 if(output.size>10000000)throw Error('Excel 超過 10 MB 匯入上限，未產生無法還原的備份');
 return output}
function download(blob,filename){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000)}
$('#export').onclick=()=>{try{
 if(!records.length)throw Error('沒有紀錄可以匯出');
 const rows=records.map((r,i)=>{try{return validateBackupRow(r).item}catch(e){throw Error('第 '+(i+1)+' 筆無法安全備份：'+e.message)}});
 download(makeXlsx(rows,true),'星願_完整備份_'+new Date().toISOString().slice(0,10)+'.xlsx');
 setMsg('已匯出可還原的完整備份，內含申込番号等私人資料，請勿轉傳。','ok');
 }catch(e){if(records.length)$('#rescue').hidden=false;setMsg('匯出失敗：'+e.message+'。可先下載緊急原始資料，避免遺失紀錄。','err')}};
$('#share').onclick=()=>{try{
 if(!records.length)throw Error('沒有紀錄可以匯出');
 download(makeXlsx(records,false),'星願_分享日程_'+new Date().toISOString().slice(0,10)+'.xlsx');
 setMsg('已匯出分享用日程：不含申込番号與隱藏備份資料。','ok');
 }catch(e){if(records.length)$('#rescue').hidden=false;setMsg('匯出失敗：'+e.message,'err')}};
// Bounded ZIP / XLSX reader. Treat every offset and advertised size as untrusted.
const ZIP_ENTRY_MAX=8*1024*1024,ZIP_TOTAL_MAX=12*1024*1024;
async function inflateBounded(data,limit){
 if(!('DecompressionStream'in window))throw Error('此瀏覽器不支援壓縮 Excel');
 const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
 const chunks=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;
  total+=value.byteLength;if(total>limit){await reader.cancel();throw Error('Excel 解壓內容過大');}
  chunks.push(value);
 }}finally{reader.releaseLock()}
 const out=new Uint8Array(total);let p=0;for(const c of chunks){out.set(c,p);p+=c.length}return out;
}
async function unzipXml(buffer){
 if(buffer.byteLength<22||buffer.byteLength>10_000_000)throw Error('Excel 檔案大小不正確');
 const v=new DataView(buffer),bytes=new Uint8Array(buffer);
 let e=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){
  if(v.getUint32(i,true)===0x06054b50){e=i;break}
 }
 if(e<0)throw Error('不是有效的 Excel 檔案');
 const count=v.getUint16(e+10,true),size=v.getUint32(e+12,true),offset=v.getUint32(e+16,true);
 if(!count||count>200||count!==v.getUint16(e+8,true)||offset+size>e)throw Error('Excel ZIP 目錄不正確');
 let p=offset,total=0;const end=offset+size,out=new Map();
 for(let i=0;i<count;i++){
  if(p+46>end||v.getUint32(p,true)!==0x02014b50)throw Error('Excel ZIP 目錄損壞');
  const flags=v.getUint16(p+8,true),method=v.getUint16(p+10,true),packed=v.getUint32(p+20,true),raw=v.getUint32(p+24,true);
  const n=v.getUint16(p+28,true),ex=v.getUint16(p+30,true),comm=v.getUint16(p+32,true),local=v.getUint32(p+42,true);
  const next=p+46+n+ex+comm;if(next>end||local+30>bytes.length)throw Error('Excel ZIP 索引越界');
  const name=decoder.decode(bytes.subarray(p+46,p+46+n));
  if((name==='xl/worksheets/sheet1.xml'||name==='xl/worksheets/sheet2.xml'||name==='xl/sharedStrings.xml')){
   if(out.has(name))throw Error('Excel ZIP 含重複工作表');
   if((flags&1)||![0,8].includes(method))throw Error('不支援加密或壓縮格式');
   if(packed>10_000_000||raw>ZIP_ENTRY_MAX||total+raw>ZIP_TOTAL_MAX)throw Error('Excel 解壓容量超標');
   if(v.getUint32(local,true)!==0x04034b50||v.getUint16(local+8,true)!==method)throw Error('Excel ZIP 內容損壞');
   const start=local+30+v.getUint16(local+26,true)+v.getUint16(local+28,true);
   if(start+packed>bytes.length)throw Error('Excel ZIP 資料越界');
   const chunk=bytes.slice(start,start+packed);
   const data=method===8?await inflateBounded(chunk,Math.min(ZIP_ENTRY_MAX,ZIP_TOTAL_MAX-total)):chunk;
   if(data.length!==raw)throw Error('Excel ZIP 解壓長度不符');
   if(crc32(data)!==v.getUint32(p+16,true))throw Error('Excel ZIP 校驗碼不符');
   total+=data.length;if(total>ZIP_TOTAL_MAX)throw Error('Excel 解壓容量超標');
   out.set(name,decoder.decode(data));
  }
  p=next;
 }
 if(p!==end)throw Error('Excel ZIP 目錄長度不符');
 return out;
}
function parseXml(xml){
 if(xml.length>ZIP_ENTRY_MAX||/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml))throw Error('Excel XML 含不允許的宣告');
 const doc=new DOMParser().parseFromString(xmlPolicy?xmlPolicy.createHTML(xml):xml,'application/xml');
 if(doc.querySelector('parsererror'))throw Error('Excel XML 損毀');
 return doc;
}
function nonPhoneticT(root){
 return [...root.getElementsByTagName('*')].filter(n=>{
  if(n.localName!=='t')return false;
  for(let p=n.parentNode;p&&p!==root;p=p.parentNode){if(p.localName==='rPh')return false}
  return true;
 });
}
function readSharedStrings(xml){
 if(!xml)return [];
 const doc=parseXml(xml);
 const strings=[...doc.getElementsByTagName('*')].filter(node=>node.localName==='si');
 if(strings.length>MAX_RECORDS*2)throw Error('Excel 共用字串過多');
 return strings.map(si=>nonPhoneticT(si).map(n=>n.textContent).join(''));
}
function parseSheet(xml,shared=[]){
 const doc=parseXml(xml),sheet=[...doc.getElementsByTagName('*')].find(n=>n.localName==='sheetData');
 if(!sheet)throw Error('找不到表格');
 if(sheet.children.length>50001)throw Error('Excel 列數過多');
 return [...sheet.children].filter(n=>n.localName==='row').map(row=>{
  const a=[];let lastCol=0;
  for(const cell of row.children){
   if(cell.localName!=='c')continue;
   let col=0;const chars=cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0]||'';
   for(const c of chars)col=col*26+c.charCodeAt(0)-64;
   if(!col)col=lastCol+1;
   if(col<1||col>100)throw Error('Excel 欄位不正確');lastCol=col;
   const ts=nonPhoneticT(cell);
   const values=[...cell.children].filter(n=>n.localName==='v');
   const raw=ts.length?ts.map(n=>n.textContent).join(''):(values[0]?.textContent||'');
   if(cell.getAttribute('t')==='s'){
    const i=Number(raw);if(!Number.isSafeInteger(i)||i<0||i>=shared.length)throw Error('Excel 共用字串索引不正確');
    a[col-1]=shared[i];
   }else a[col-1]=raw;
  }
  return a;
 });
}
function mergeKeepExisting(current,incoming){
 const known=new Map(current.map(r=>[uniqueKey(r),r]));let added=0,skipped=0,conflicts=0;
 for(const r of incoming){
  const key=uniqueKey(r);
  if(known.has(key)){
   skipped++;
   const old=known.get(key);
   if(['applied','won','lost','price','amount','date','venue','member','perk','part'].some(field=>String(old[field])!==String(r[field])))conflicts++;
  }else{known.set(key,r);added++}
 }
 return {...reconcile([...known.values()]),added,skipped,conflicts};
}
function validateBackupRow(source){
 const r=Object.fromEntries(FIELDS.map(k=>[k,source?.[k]??'']));
 if(['id','date','member','order'].some(k=>typeof r[k]!=='string'||!r[k]))throw Error('紀錄缺少必要文字欄位');
 if(Object.values(r).some(v=>String(v).length>1500))throw Error('紀錄含超長欄位');
 const d=/^(\d{4})-(\d{2})-(\d{2})$/.exec(r.date);
 if(!d||normalizeDate(+d[1],+d[2],+d[3])!==r.date)throw Error('活動日期不正確');
 for(const k of ['part','applied','won','lost','price','amount']){
  const txt=String(r[k]).trim();
  if(!/^\d+(?:,\d{3})*$/.test(txt))throw Error('數字格式不正確');
  const v=Number(txt.replace(/,/g,''));
  if(!Number.isSafeInteger(v)||v<0)throw Error('數值不正確');
  r[k]=v;
 }
 for(const k of ['event','round','venue','member','perk','kind'])r[k]=normalizeLabel(r[k]);
 const item=normalizeRecord(r);
 if(!validImportedNumbers(item))throw Error('張數不一致或金額超出上限');
 return {item,legacy:!validNumbers(item)};
}
async function parseBackupFile(file){
 if(!file)throw Error('找不到備份檔案');
 if(file.size>10000000)throw Error('Excel 超過 10 MB。');
 let entries;
 if(/\.(?:txt|json)$/i.test(file.name||'')){
  const raw=await file.text();
  const parsed=JSON.parse(raw);
  if(!Array.isArray(parsed))throw Error('原始資料必須是紀錄陣列');
  entries=parsed;
 }else{
  const zip=await unzipXml(await file.arrayBuffer());
  const first=zip.get('xl/worksheets/sheet1.xml'),second=zip.get('xl/worksheets/sheet2.xml');
  if(!first&&!second)throw Error('找不到 Excel 工作表');
  const shared=readSharedStrings(zip.get('xl/sharedStrings.xml'));
  const rows=second?parseSheet(second,shared):parseSheet(first,shared);
  if(JSON.stringify(rows[0])!==JSON.stringify(HEADERS))throw Error('找不到可還原的備份資料；分享版日程不能還原');
  entries=rows.slice(1).filter(x=>x.length).map(r=>Object.fromEntries(FIELDS.map((k,i)=>[k,r[i]??''])));
 }
 if(entries.length>50000)throw Error('紀錄過多');
 let legacyWarnings=0;
 const items=entries.map((row,index)=>{
  try{const checked=validateBackupRow(row);if(checked.legacy)legacyWarnings++;return checked.item}
  catch(error){throw Error('第 '+(index+1)+' 筆備份不符合還原條件：'+error.message)}
 });
 const keys=new Set();
 for(const item of items){const key=uniqueKey(item);if(keys.has(key))throw Error('Excel 含重複的同一組紀錄，請先確認備份內容');keys.add(key)}
 return {items,legacyWarnings,warnings:legacyWarnings?['部分歷史金額與單價乘積不同；將原樣保留']:[]};
}
let importMode='merge';$('#import').onclick=()=>{importMode='merge';$('#file').click()};$('#restore').onclick=()=>{importMode='replace';$('#file').click()};$('#file').onchange=async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;if(file.size>10000000){setMsg('Excel 超過 10 MB。','err');return}try{
 const parsed=await parseBackupFile(file),incoming=parsed.items,legacyWarnings=parsed.legacyWarnings;
 const importedKeys=new Set();
 for(const item of incoming){const key=uniqueKey(item);if(importedKeys.has(key))throw Error('Excel 含重複的同一組紀錄，請先確認備份內容');importedKeys.add(key)}
 if(legacyWarnings&&!confirm('這份備份有 '+legacyWarnings+' 筆歷史金額與單價乘積不同。將原樣保留金額，不自動修改。是否繼續匯入？'))return;
 let next,added=0,skipped=0,conflicts=0;
 if(importMode==='replace'){
  if(records.length&&!confirm('將以這份 Excel 中的 '+incoming.length+' 筆資料，完整取代目前的 '+records.length+' 筆紀錄。\n\n建議先匯出目前的完整備份。確定要取代嗎？'))return;
  next=reconcile(incoming).rows;
 }else{
  const merged=mergeKeepExisting(records,incoming);
  ({added,skipped,conflicts}=merged);
  if(conflicts&&!confirm('有 '+conflicts+' 筆備份資料與現有紀錄不一致。\n\n合併會保留現有資料，不覆寫任何重複紀錄。是否繼續？'))return;
  next=merged.rows;
 }
 if(!save(next))throw Error('本機儲存失敗：'+(lastSaveError||'原紀錄未變更。'));
 records=next;lastCheck=null;filteredDate='all';render();
 const note=importMode==='replace'?'完整還原 '+incoming.length+' 筆':'新增 '+added+' 筆、跳過 '+skipped+' 筆重複（其中 '+conflicts+' 筆內容有差異，均保留原紀錄）';
 setMsg('✓ '+note+'。目前當選 '+totals(winning()).won+' 張。'+(legacyWarnings?' ⚠️ '+legacyWarnings+' 筆舊資料金額差異已原樣保留。':''),'ok')
}catch(err){setMsg('匯入失敗：'+err.message,'err')}};
$('#clear').onclick=()=>{
 let hasLegacyBackup=false,hasRawStore=false;try{hasLegacyBackup=localStorage.getItem(STORE+'-before-v05-reconcile')!==null;hasRawStore=localStorage.getItem(STORE)!==null}catch(e){}
 if(!records.length&&!hasLegacyBackup&&!hasRawStore){setMsg('目前沒有紀錄需要清除。','warn');return}
 const n=records.length,lockedData=storageLocked&&hasRawStore;
 const target=lockedData?'無法讀取的本機原始資料':n+' 筆抽選紀錄';
 const warn=lockedData?'\n⚠️ 本機原始資料尚未救援，清除後將永久遺失。請先按「緊急下載本機原始資料」。':'';
 if(!confirm('將永久清除這台裝置的 '+target+' 和舊版備份。'+warn+'\n建議先匯出備份。\n\n要繼續嗎？'))return;
 if(!confirm('最後確認：真的要永久清除 '+target+' 嗎？'+warn+'\n此操作無法復原，除非已保留備份。'))return;
 try{localStorage.removeItem(STORE);localStorage.removeItem(STORE+'-before-v05-reconcile')}catch(e){setMsg('清除失敗：瀏覽器無法修改本機儲存空間。','err');return}
 records=[];lastCheck=null;filteredDate='all';sortMode='slot';$('#mail').value='';storeSnapshot=null;storageLocked=false;pendingReconciliationBackup=null;$('#rescue').hidden=true;render();
 setMsg(`✓ 已清除 ${n} 筆紀錄，日程已重設。`,'ok');
};
$('#rescue').onclick=()=>{try{
 const raw=localStorage.getItem(STORE);if(raw===null)throw Error('找不到原始資料');
 download(new Blob([raw],{type:'text/plain;charset=utf-8'}),'星願_緊急原始資料_'+new Date().toISOString().slice(0,10)+'.txt');
 setMsg('已下載原始本機資料。此檔可能包含申込番号，請妥善保存。','warn');
 }catch(e){setMsg('原始資料下載失敗：'+e.message,'err')}};
window.addEventListener?.('storage',event=>{
 if(event.key===STORE&&event.newValue!==storeSnapshot){
  storageLocked=true;setMsg('偵測到其他分頁修改紀錄。此頁已停止儲存，請重新整理後繼續。','warn');
 }
});
const legacyToolsPanel=$('.legacy-tools');
if(legacyToolsPanel){
 legacyToolsPanel.addEventListener('toggle',()=>{
  if(!legacyToolsPanel.open)return;
  load({persistReconciliation:false});render();
 },{once:true});
}else{load();render()}
