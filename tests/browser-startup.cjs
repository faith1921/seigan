'use strict';
// Chromium: the first screen appears complete and once; tabs open ready; caches never mix data. Synthetic data only.
const assert = require('node:assert/strict');
const { sleep, startServer, startChrome, newTab, RECORDER, SEED, WIPE } = require('./perf/perf-lib.cjs');

const CLICK_ON_REVEAL = name => `new MutationObserver((records, observer) => { if (document.documentElement.dataset.appReady === 'true') { observer.disconnect(); document.querySelector('[data-app-tab=${name}]').click(); window.__clickedAt = performance.now(); } }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-app-ready'] });`;

async function open(chrome, url, { recorder = true, clickOnReveal = '', slowFirebase = false, blockFirebase = false } = {}) {
  const tab = await newTab(chrome.port);
  if (blockFirebase) await tab.send('Network.setBlockedURLs', { urls: ['*/vendor/firebase.js'] });
  if (recorder) await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORDER });
  // Simulate a valid Firebase config that takes longer than the first screen; no real Auth session is faked.
  if (slowFirebase) await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const original = window.fetch;
    window.fetch = (resource, init) => String(resource).includes('firebase-config.json')
      ? new Promise(resolve => setTimeout(() => resolve(new Response(JSON.stringify({
          enabled: true, firebase: { apiKey: 'test', authDomain: 'demo-seigan48.firebaseapp.com',
          projectId: 'demo-seigan48', appId: '1:1:web:1' }
        }), { status: 200, headers: { 'content-type': 'application/json' } })), 15000))
      : original(resource, init);
  })();` });
  if (clickOnReveal) await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: CLICK_ON_REVEAL(clickOnReveal) });
  await tab.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });
  await tab.send('Page.navigate', { url });
  await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'app ready', 600);
  return tab;
}
const frames = tab => tab.evaluate('window.__perf.frames');
const clickTab = (tab, name) => tab.evaluate(`(async () => { const t = performance.now(); document.querySelector('[data-app-tab=${name}]').click(); const sync = performance.now() - t; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return { at: t, sync }; })()`);

async function main() {
  const { server, origin } = await startServer({ salesDelayMs: 120 });
  const chrome = await startChrome();
  const checks = [];
  try {
    // ---- 2,000 synthetic tickets
    const seed = await newTab(chrome.port);
    await seed.send('Page.navigate', { url: origin + '/' });
    await seed.waitFor("document.documentElement.dataset.appReady === 'true'", 'seed', 600);
    await seed.evaluate(WIPE);
    await seed.send('Page.navigate', { url: origin + '/' });
    await seed.waitFor("document.documentElement.dataset.appReady === 'true'", 'seed 2', 600);
    await sleep(200);
    await seed.evaluate(SEED(2000));
    seed.close();

    // 1. First screen: hidden until complete, then revealed in ONE frame together with the account slot.
    const home = await open(chrome, origin + '/');
    await sleep(800);
    const list = await frames(home);
    const visibleStates = list.filter(f => f.sig.scheduleCards >= 0);
    assert.ok(visibleStates.length >= 1, 'the schedule becomes visible');
    assert.ok(visibleStates.every(f => f.sig.scheduleCards > 0), 'the schedule is never visible while still empty: ' + JSON.stringify(visibleStates.map(f => f.sig.scheduleCards)));
    assert.equal(list.filter(f => f.sig.slot === 'login' || f.sig.slot === 'avatar').length, 1, 'the account control appears exactly once');
    assert.ok(['login', 'pending'].includes(visibleStates[0].sig.slot), 'the slot is reserved (invisible) or already final in the first visible frame');
    assert.equal(new Set(list.filter(f => f.sig.header).map(f => f.sig.headerH)).size, 1, 'the header keeps one height before and after the account control settles');
    assert.equal(await home.evaluate('window.__perf.shifts'), 0, 'no layout shift');
    checks.push('first screen revealed once with the account control; no empty state; no layout shift');

    // 2. Statistics was prepared while idle: opening it rebuilds nothing and costs a few frames.
    await home.waitFor("document.querySelector('#statistics-root .statistics-ranking-list')", 'statistics prepared in idle', 100);
    const before = await home.evaluate("window.__rank = document.querySelector('#statistics-root .statistics-ranking-list'), document.querySelectorAll('#statistics-root *').length");
    // Run three full schedule→statistics switches: the best uncontended sample avoids
    // CI scheduling noise without allowing a genuine 2x slowdown to go unnoticed.
    const statSwitches = [];
    for (let i = 0; i < 3; i++) {
      if (i) await clickTab(home, 'schedule');
      statSwitches.push((await clickTab(home, 'statistics')).sync);
    }
    assert.ok(Math.min(...statSwitches) < 230, 'prepared statistics click is slow: ' + statSwitches.join(', '));
    assert.equal(await home.evaluate("window.__rank === document.querySelector('#statistics-root .statistics-ranking-list')"), true, 'the prepared page is shown, not rebuilt');
    assert.ok(before > 100);
    const chartFits = await home.evaluate("(() => { const svg = document.querySelector('#statistics-root .statistics-chart-section svg'); return !svg || svg.getBoundingClientRect().width <= document.querySelector('#statistics-root').clientWidth + 1; })()");
    assert.equal(chartFits, true, 'the chart prepared while hidden fits the panel once shown');
    checks.push('statistics prepared before the first click; chart sized for the real panel width');

    // 3. A data change invalidates it: the prepared page never shows old numbers.
    const total = () => home.evaluate("[...document.querySelectorAll('#statistics-root .statistics-summary-grid .statistics-card-value')][0].textContent");
    const owned0 = await total();
    await clickTab(home, 'schedule');
    await home.evaluate("window.confirm = () => true; document.querySelector('#schedule-list .schedule-day').open = true; true");
    await home.waitFor("document.querySelector('#schedule-list [data-action=delete]')", 'day opened', 100);
    await home.evaluate("document.querySelector('#schedule-list [data-action=delete]').click(); true");
    await home.waitFor("/移至回收桶/.test(document.querySelector('#app-message').textContent)", 'ticket deleted', 100);
    await sleep(900);
    await clickTab(home, 'statistics');
    const owned1 = await total();
    assert.notEqual(owned1, owned0, `statistics reflect the deleted ticket (${owned0} -> ${owned1})`);
    checks.push('a data change invalidates the prepared statistics');
    home.close();

    // 4. Sales / lottery: first-ever visit loads (explicit state); afterwards cached content is shown at once.
    for (const name of ['sales', 'lottery']) {
      const wipe = await newTab(chrome.port);
      await wipe.send('Page.navigate', { url: origin + '/favicon.svg' });
      await wipe.evaluate(`new Promise(r => { const q = indexedDB.deleteDatabase('ticketly-public-cache'); q.onsuccess = q.onerror = q.onblocked = () => r(true); })`);
      wipe.close();
      const key = name === 'sales' ? 'salesRows' : 'lotteryDays';
      const statusKey = name === 'sales' ? 'salesStatus' : 'lotteryStatus';
      const first = await open(chrome, origin + '/');
      const c1 = await clickTab(first, name);
      await sleep(900);
      const f1 = (await frames(first)).filter(f => f.t >= c1.at);
      assert.ok(f1.some(f => /正在讀取/.test(f.sig[statusKey])), name + ': an explicit loading state on the first-ever visit');
      assert.ok(f1.at(-1).sig[key] > 0, name + ': content after loading');
      assert.ok(f1.filter(f => f.sig[key] > 0).length === 1 || new Set(f1.filter(f => f.sig[key] > 0).map(f => f.sig[key])).size === 1, name + ': rows appear in one step, never card by card');
      first.close();
      await sleep(200);   // let the persisted copy settle
      const again = await open(chrome, origin + '/');
      await sleep(700);                                  // idle preparation
      const c2 = await clickTab(again, name);
      await sleep(900);
      const f2 = (await frames(again)).filter(f => f.t >= c2.at);
      assert.ok(f2[0].sig[key] > 0, name + ': cached content is on screen in the first frame after the click: ' + JSON.stringify(f2[0].sig));
      assert.ok(!f2.some(f => /正在讀取/.test(f.sig[statusKey])), name + ': no loading state when cached');
      assert.equal(new Set(f2.map(f => f.sig[key])).size, 1, name + ': the list is not rebuilt by the silent update');
      again.close();
    }
    checks.push('sales/lottery: explicit loading once, then cached content in the first frame with no flicker');

    // 5. Cache scope: the public cache holds sales only; no account or ticket data is written outside the ticket DB.
    const audit = await open(chrome, origin + '/', { recorder: false });
    const stores = await audit.evaluate(`(async () => {
      const out = {}; const dbs = await indexedDB.databases();
      for (const d of dbs.filter(x => x.name === 'ticketly-public-cache')) {
        const db = await new Promise(r => { const q = indexedDB.open(d.name); q.onsuccess = () => r(q.result); });
        out[d.name] = await new Promise(r => { const q = db.transaction(['public']).objectStore('public').getAll(); q.onsuccess = () => r(q.result.map(x => x.key)); });
        db.close();
      }
      return { out, local: Object.keys(localStorage), session: Object.keys(sessionStorage) }; })()`);
    assert.deepEqual(stores.out['ticketly-public-cache'], ['sales:v1:akb48-69th']);
    assert.ok(!stores.local.some(k => /uid|email|account|snapshot|stat/i.test(k)), 'no account/statistics data in localStorage: ' + stores.local);
    audit.close();
    checks.push('the public cache holds only the sales snapshot; nothing account-specific is cached outside the ticket DB');

    // 6. A previously attached device shows an inert star in the FIRST visible frame, even if Firebase is slow.
    // No email, authentication or menu may be invented from the local marker.
    const seeded = await newTab(chrome.port);
    await seeded.send('Page.navigate', { url: origin + '/' });
    await seeded.waitFor("document.documentElement.dataset.appReady === 'true'", 'ready', 600);
    await seeded.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      await new Promise((resolve, reject) => { const tx = db.transaction(['settings'], 'readwrite'); tx.objectStore('settings').put({ key: 'cloud:v1', value: { uid: 'synthetic-device-owner' } }); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); }); db.close(); return true; })()`);
    seeded.close();
    const device = await open(chrome, origin + '/', { slowFirebase: true });
    await sleep(350);
    const slotStates = (await frames(device)).map(f => f.sig.slot);
    const revealedAt = (await frames(device)).find(f => f.sig.scheduleCards > 0);
    assert.equal(revealedAt.sig.slot, 'avatar', 'inert star must appear with the very first full page frame: ' + slotStates);
    assert.ok(!slotStates.slice(0, slotStates.indexOf('avatar')).includes('login'), 'a bogus login button never flashes before the star');
    const ghost = await device.evaluate(`(() => {
      const slot = document.querySelector('#account-slot');
      const placeholder = slot.querySelector('[data-account-provisional]');
      const real = slot.querySelector('[data-account-avatar]');
      return { visible: !!placeholder && !placeholder.hidden && getComputedStyle(placeholder).visibility !== 'hidden',
        inert: placeholder?.tagName === 'SPAN' && !placeholder.hasAttribute('tabindex'),
        noMenu: !real || getComputedStyle(real.parentElement).display === 'none', 
        noEmail: !slot.textContent.includes('@'), pending: slot.classList.contains('account-pending') };
    })()`);
    assert.deepEqual(ghost, { visible: true, inert: true, noMenu: true, noEmail: true, pending: true });
    // Six-second regression: a slow Auth restore must never expose the login control alongside the star.
    await sleep(6300);
    const slow = await device.evaluate(`(() => {
      const slot=document.querySelector('#account-slot');
      const star=slot.querySelector('[data-account-provisional]');
      const login=slot.querySelector('[data-account-login]');
      return {pending:slot.classList.contains('account-pending'),star:!!star&&!star.hidden,
        login:!!login&&getComputedStyle(login).display!=='none'};
    })()`);
    assert.deepEqual(slow,{pending:true,star:true,login:false},'slow Firebase must not show a second login beside the star');
    // N3: when the Firebase SDK file fails to load, an attached device must exit
    // the inert-star pending state and expose a usable login/error path.
    const sdkFailure = await open(chrome, origin + '/', { slowFirebase: true, blockFirebase: true });
    await sdkFailure.waitFor("!document.querySelector('#account-slot')?.classList.contains('account-pending') && !!document.querySelector('#account-slot .account-login')", 'SDK import failure fallback', 400);
    const failedSlot = await sdkFailure.evaluate(`(() => {
      const slot=document.querySelector('#account-slot');
      return {pending:slot.classList.contains('account-pending'),
        provisional:!slot.querySelector('[data-account-provisional]')?.hidden,
        loginVisible:getComputedStyle(slot.querySelector('.account-login')).display!=='none'};
    })()`);
    assert.deepEqual(failedSlot,{pending:false,provisional:false,loginVisible:true},'failed SDK load must not trap account slot behind a star');
    sdkFailure.close();

    // Do not let this synthetic marker leak into the subsequent unsigned-page tests.
    await device.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      await idb.transact(db, ['settings'], null, tx => { tx.objectStore('settings').delete('cloud:v1'); });
      db.close();
    })()`);
    device.close();
    checks.push('previously attached device: inert star on first frame despite slow Firebase; SDK import failure exposes login instead of a permanent star');

    // 7. The whole page (header, tabs, content, footer) appears in ONE frame; a tab opened in the very task that reveals the
    //    page (no waiting) also shows its finished content in that same frame.
    const SHOWN = { statistics: 'statsCards', sales: 'salesRows', lottery: 'lotteryDays' };
    for (const name of ['statistics', 'sales', 'lottery']) {
      const tab = await open(chrome, origin + '/', { clickOnReveal: name });
      await sleep(900);
      const all = await frames(tab);
      const pageFrames = all.filter(f => f.sig.header || f.sig.nav || f.sig.footer || f.sig.scheduleCards >= 0 || f.sig[SHOWN[name]] >= 0);
      assert.ok(pageFrames.length >= 1);
      const first = pageFrames[0].sig;
      assert.equal(first.header && first.nav && first.footer, 1, name + ': header, accessible navigation and footer appear together: ' + JSON.stringify(first));
      assert.equal(first.ready, 'true', name + ': nothing of the page is visible before the data is ready');
      const slotSeq = all.map(f => f.sig.slot).filter((v, i, a) => i === 0 || v !== a[i - 1]);
      assert.ok(slotSeq.at(-1) === 'login' && slotSeq.slice(0, -1).every(s => ['none', 'blank', 'pending', 'hidden'].includes(s)),
        name + ': no provisional star on a never-attached device: ' + slotSeq);
      if (name === 'statistics') assert.ok(first.statsCards > 0, 'statistics content is complete in the first visible frame: ' + JSON.stringify(all.slice(0, 6).map(f => f.sig)));
      else assert.ok(first[SHOWN[name]] > 0, name + ' (cached) content is complete in the first visible frame: ' + JSON.stringify(first));
      assert.ok(!pageFrames.some(f => /正在讀取|尚未讀取|開啟販售情報時才會讀取/.test(f.sig.salesStatus + f.sig.lotteryStatus)), name + ': no placeholder or loading text when cached');
      assert.equal(await tab.evaluate('window.__perf.shifts'), 0, name + ': no layout shift');
      assert.equal(await tab.evaluate('window.__perf.errors.length'), 0);
      tab.close();
    }
    // no cache + immediate click: a single explicit loading state, then content in one step
    for (const name of ['sales', 'lottery']) {
      const wipe = await newTab(chrome.port);
      await wipe.send('Page.navigate', { url: origin + '/favicon.svg' });
      await wipe.evaluate(`new Promise(r => { const q = indexedDB.deleteDatabase('ticketly-public-cache'); q.onsuccess = q.onerror = q.onblocked = () => r(true); })`);
      wipe.close();
      const tab = await open(chrome, origin + '/', { clickOnReveal: name });
      await sleep(900);
      const key = SHOWN[name]; const statusKey = name === 'sales' ? 'salesStatus' : 'lotteryStatus';
      const shown = (await frames(tab)).filter(f => f.sig[key] >= 0);
      assert.match(shown[0].sig[statusKey], /正在讀取/, name + ': the first visible frame carries the single loading state: ' + JSON.stringify(shown[0].sig));
      assert.equal(shown[0].sig[key], 0);
      assert.ok(shown.at(-1).sig[key] > 0);
      assert.equal(new Set(shown.map(f => f.sig[key]).filter(n => n > 0)).size, 1, name + ': content appears in one step');
      tab.close();
    }
    checks.push('immediate click on statistics / sales / lottery: whole page and tab content in the first visible frame (cached), single loading state (uncached)');

    // 8. Failure: the page is still revealed, with the error.
    const failing = await newTab(chrome.port);
    await failing.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORDER });
    await failing.send('Page.addScriptToEvaluateOnNewDocument', { source: "indexedDB.open = () => { throw new Error('blocked for test'); };" });
    await failing.send('Page.navigate', { url: origin + '/' });
    await failing.waitFor("document.documentElement.dataset.appReady === 'error'", 'error state', 200);
    await sleep(200);
    const failed = await failing.evaluate(`({ text: document.querySelector('#app-message').textContent, className: document.querySelector('#app-message').className,
      visible: getComputedStyle(document.querySelector('.wrap')).visibility })`);
    assert.match(failed.text, /blocked for test/);
    assert.match(failed.className, /error/);
    assert.equal(failed.visible, 'visible');
    failing.close();
    checks.push('load failure: page revealed with the error message');


    // 9. Two formerly uncovered P1 races. The real view, real IndexedDB and real UI save event
    // must reject preloaded OLD data even when the shared snapshot already has a NEW revision.
    const race = await open(chrome, origin + '/', { recorder: false });
    const races = await race.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs');
      const {createLotteryPlannerView} = await import('/src/ui/lottery-planner.mjs');
      const db = await idb.openTicketlyDb();
      const key='ticketly:lottery-planner:drafts:v1', receiptKey='ticketly:lottery-planner:receipt-checks:v1:akb48-69th';
      const mk=(id,quantity)=>({id,eventSlug:'akb48-69th',date:'2027-01-31',venue:'online',
        placeId:'p',memberId:'m',memberName:'成員甲',sectionNumber:1,privilege:'サイン',quantity});
      const receipt=id=>({id:'lottery-receipt-'+id,eventSlug:'akb48-69th',round:'第1販売 第5次',
        rows:[{date:'2027-01-31',venue:'online',memberName:'成員甲',part:1,privilege:'サイン',quantity:2}],total:2});
      const current=async()=>await new Promise((resolve,reject)=>{
        const r=db.transaction(['settings'],'readonly').objectStore('settings').get('databaseRevision');
        r.onsuccess=()=>resolve(r.result?.value||0);r.onerror=()=>reject(r.error);
      });
      const put=async(drafts,receipts)=>idb.transact(db,['settings'],null,tx=>{
        const s=tx.objectStore('settings');
        s.put({key,value:drafts});s.put({key:receiptKey,value:receipts});
      });
      const read=async()=>await new Promise((resolve,reject)=>{
        const tx=db.transaction(['settings'],'readonly');
        const q=tx.objectStore('settings').get(key);
        const r=tx.objectStore('settings').get(receiptKey);
        tx.oncomplete=()=>resolve({drafts:q.result?.value||[],receipts:r.result?.value||[]});
        tx.onerror=()=>reject(tx.error);
      });
      const loadSales=async()=>({status:'fresh',fetchedAt:'2026-10-15T04:28:25.780Z',
        data:{members:[],places:[],membersecs:[],entmasters:[]}});
      const makeView=(onSaved)=>{
        const root=document.createElement('div');document.body.append(root);
        let snapshot={revision:0};
        const view=createLotteryPlannerView(root,{
          getDb:()=>db,getSnapshot:()=>snapshot,getHoldings:()=>[],loadSales,readCached:()=>null,
          onSaved:async()=>{await onSaved?.();snapshot.revision=await current()}
        });
        return {root,view,setRevision:async()=>{snapshot.revision=await current()}};
      };
      const rows=root=>[...root.querySelectorAll('[data-lottery-draft-quantity]')].map(e=>[e.dataset.lotteryDraftQuantity,Number(e.value)]);
      const change=async(root,id,qty)=>{
        const x=root.querySelector('[data-lottery-draft-quantity="'+id+'"]');
        if(!x)throw Error('draft input missing '+id+': '+root.textContent.slice(-450));
        x.value=String(qty);x.dispatchEvent(new Event('change',{bubbles:true}));
        await new Promise(resolve=>setTimeout(resolve,450));
      };
      await put([mk('old',3)],[receipt('a'.repeat(16))]);
      const v=makeView();await v.setRevision();await v.view.preload();
      await put([mk('new',9),mk('extra',2)],[receipt('b'.repeat(16))]);await v.setRevision();
      await v.view.ensureLoaded();
      const preloadRows=rows(v.root);
      const preloadChecks=v.root.textContent.includes('已核對 1 筆');
      await change(v.root,'new',4);
      const saved1=await read();
      v.root.remove();
      // Busy window: onSaved writes a newer revision while the UI's saving flag is set.
      await put([mk('old',3)],[receipt('a'.repeat(16))]);
      let inject=false;
      const w=makeView(async()=>{if(inject){inject=false;await put([mk('restored',9),mk('extra',2)],[receipt('b'.repeat(16))])}});
      await w.setRevision();await w.view.ensureLoaded();
      inject=true;await change(w.root,'old',4);
      const afterBusy=rows(w.root);
      await change(w.root,'restored',5);
      const saved2=await read();
      w.root.remove();
      // N2: another tab commits but the page snapshot is still behind its IDB revision.
      // Opening the planner must refresh the shared snapshot and paint the newer rows.
      await put([mk('before',1)],[receipt('a'.repeat(16))]);
      const lag = makeView(); await lag.setRevision();
      await put([mk('after',7),mk('kept',2)],[receipt('b'.repeat(16))]);
      await lag.view.ensureLoaded();
      const afterLag = rows(lag.root);
      const lagChecks = lag.root.textContent.includes('已核對 1 筆');
      lag.root.remove();

      // N1 UI: a cloud-merged receipt list spanning two rounds must keep drafts
      // visible and allow the user to switch and clear just one round.
      await put([mk('safe-draft',5)],[
        {...receipt('a'.repeat(16)),round:'第1販売 第1次'},
        {...receipt('b'.repeat(16)),round:'第1販売 第2次'}
      ]);
      const multi=makeView();await multi.setRevision();await multi.view.ensureLoaded();
      const roundSelector=multi.root.querySelector('[aria-label="切換申込核對輪次"]');
      const mergedUi={drafts:rows(multi.root),rounds:[...roundSelector.options].map(o=>o.value),
        selected:roundSelector.value,visible:multi.root.textContent.includes('已核對 1 筆')};
      roundSelector.value='第1販売 第1次';
      roundSelector.dispatchEvent(new Event('change',{bubbles:true}));
      window.confirm=()=>true;
      const clear=multi.root.querySelector('[data-lottery-action="clear-receipts"]');
      clear.click();
      await new Promise(resolve=>setTimeout(resolve,600));
      const afterClear=await read();
      multi.root.remove();db.close();
      return {preloadRows,preloadChecks,firstIds:saved1.drafts.map(x=>x.id).sort(),
        firstReceipt:saved1.receipts.map(x=>x.id),afterBusy,
        secondIds:saved2.drafts.map(x=>x.id).sort(),secondReceipt:saved2.receipts.map(x=>x.id),
        afterLag,lagChecks,mergedUi,afterClearIds:afterClear.receipts.map(r=>r.id),
        afterClearDrafts:afterClear.drafts.map(r=>r.id)};
    })()`);
    assert.deepEqual(races.preloadRows.sort((a,b)=>a[0].localeCompare(b[0])),[['extra',2],['new',9]]);
    assert.deepEqual(races.firstIds,['extra','new']);
    assert.deepEqual(races.firstReceipt,['lottery-receipt-'+ 'b'.repeat(16)]);
    assert.deepEqual(races.afterBusy.sort((a,b)=>a[0].localeCompare(b[0])),[['extra',2],['restored',9]]);
    assert.deepEqual(races.secondIds,['extra','restored']);
    assert.deepEqual(races.secondReceipt,['lottery-receipt-'+ 'b'.repeat(16)]);
    assert.deepEqual(races.afterLag.sort((a,b)=>a[0].localeCompare(b[0])),[['after',7],['kept',2]], 'N2: stale snapshot must recover automatically');
    assert.equal(races.lagChecks,true,'N2: receipt checks survive delayed snapshot refresh');
    assert.deepEqual(races.mergedUi.drafts,[['safe-draft',5]],'N1: cloud round conflict never hides drafts');
    assert.deepEqual(races.mergedUi.rounds,['第1販売 第1次','第1販売 第2次']);
    assert.equal(races.mergedUi.selected,'第1販売 第2次');
    assert.equal(races.mergedUi.visible,true);
    assert.deepEqual(races.afterClearIds,['lottery-receipt-'+ 'b'.repeat(16)],'N1: clearing round 1 must retain round 2');
    assert.deepEqual(races.afterClearDrafts,['safe-draft'],'N1: clearing receipts never clears drafts');
    race.close();
    checks.push('stale preloaded draft/receipt and skipped onSaved revision: old UI never overwrites restored data');

    console.log(JSON.stringify({ status: 'PASS', checks }, null, 1));
  } finally { chrome.close(); server.close(); }
}
main().catch(error => { console.error(error); process.exit(1); });
