// Real Chromium touch regression for standalone PWA pull-to-refresh → 我的日程.
// No production data, credentials, or network access: local test server only.
'use strict';
const h = require('./browser-harness.cjs');
const { assert, startServer, startChrome, openTab, sleep, holdings, setPaste, click, openTab_ } = h;

async function main() {
  const chrome = await startChrome();
  const server = await startServer();
  let tab;
  try {
    tab = await openTab(chrome.port, server.origin + '/', server.origin);
    const ev = expr => tab.evaluate(expr);
    const when = async (expr, label) => tab.waitFor(expr, label, 100);
    const nav = () => ev("document.querySelector('#records-app').dataset.activeTab");
    const pulls = () => ev('window.__pulls || 0');
    const drag = async (start = 120, end = 340, x = 185) => {
      await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: start }] });
      for (let y = start + 12; y <= end; y += 12) {
        await tab.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
        await sleep(12);
      }
      await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    // Ordinary browser is unchanged and does not intercept downward scrolling.
    assert.equal(await ev("document.documentElement.classList.contains('ptr-enabled')"), false);
    // Seed a synthetic ticket so data-preservation is meaningful.
    const helper = await import('./withlive-helpers.mjs');
    await openTab_(tab, 'import');
    await setPaste(tab, helper.liveText(helper.bulkRows(5, { members: 2, date: '2030-03-02' })));
    await click(tab, '.import-submit');
    await when("document.querySelector('.import-status').textContent.includes('已新增')", 'synthetic import');
    const original = await holdings(tab);
    assert.ok(original > 0);

    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await tab.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "Object.defineProperty(navigator, 'standalone', { get: () => true, configurable: true });",
    });
    await tab.send('Page.reload');
    await when("document.documentElement?.dataset.appReady === 'true'", 'standalone PWA ready');
    await when("document.documentElement?.classList.contains('ptr-enabled')", 'standalone pull-to-refresh enabled');
    await ev("window.__pulls=0; document.addEventListener('seigan48:refreshed', event=>{window.__pulls++;window.__pullDetail=event.detail}); true");
    assert.equal(await ev("document.documentElement.classList.contains('ptr-enabled')"), true);
    assert.equal(await ev("getComputedStyle(document.documentElement).overscrollBehaviorY"), 'contain');

    // A short or sideways gesture is not a refresh.
    await openTab_(tab, 'lottery'); await sleep(250); await ev('scrollTo(0, 0); true');
    await drag(120, 154); await sleep(180);
    assert.equal(await pulls(), 0);
    assert.equal(await nav(), 'lottery');

    // One real touch pull: update once, navigate home, do not change the stored ticket.
    await drag();
    await when("window.__pulls === 1 && document.querySelector('#records-app').dataset.activeTab === 'schedule'", 'pull lands on My Schedule');
    assert.equal(await ev("window.__pullDetail.destination"), 'schedule');
    assert.equal(await ev("Math.round(scrollY)"), 0);
    assert.equal(await holdings(tab), original);
    assert.equal(await ev("document.querySelector('#schedule-tab').getAttribute('aria-selected')"), 'true');
    assert.equal(await ev("document.querySelector('#lottery-panel').hidden"), true);

    // A second refresh from another panel must also land on My Schedule.
    await sleep(2500);
    await openTab_(tab, 'statistics'); await sleep(200); await ev('scrollTo(0, 0); true');
    await drag();
    await when("window.__pulls === 2 && document.querySelector('#records-app').dataset.activeTab === 'schedule'", 'second pull lands home');
    assert.equal(await holdings(tab), original);

    // Drawer blocks gestures, preserves current panel and closed-state semantics.
    await sleep(2500);
    await openTab_(tab, 'sales'); await sleep(250);
    await ev("document.querySelector('#nav-trigger').click(); true"); await sleep(400);
    await drag(200, 430);
    assert.equal(await pulls(), 2);
    assert.equal(await nav(), 'sales');
    await ev("document.querySelector('#nav-close').click(); true"); await sleep(350);

    // An unsent form is never discarded just to return to My Schedule.
    await openTab_(tab, 'import');
    await ev("const a=document.querySelector('.import-textarea'); a.value='尚未匯入'; a.dispatchEvent(new Event('input',{bubbles:true})); document.activeElement.blur(); true");
    // Start above the textarea so the gesture is caught by the page, not the form field.
    const textareaTop = await ev("document.querySelector('.import-textarea').getBoundingClientRect().top");
    const from = Math.max(6, Math.min(110, textareaTop - 55));
    await drag(from, from + 225, 20); await sleep(300);
    assert.equal(await pulls(), 2);
    assert.equal(await nav(), 'import');
    assert.equal(await ev("document.querySelector('.import-textarea').value"), '尚未匯入');
    assert.match(await ev("document.querySelector('.ptr-label').textContent"), /匯入欄位/);
    await ev("document.querySelector('.import-textarea').value=''; true");

    // An offline gesture must not navigate or emit a fake successful refresh.
    await sleep(3300);
    await openTab_(tab, 'lottery'); await ev('scrollTo(0, 0); true');
    await ev("Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false}); true");
    await drag();
    assert.equal(await pulls(), 2);
    assert.equal(await nav(), 'lottery');
    assert.match(await ev("document.querySelector('.ptr-label').textContent"), /離線/);
    await ev("delete navigator.onLine; true");
    assert.equal(await holdings(tab), original);
    assert.deepEqual(tab.problems, [], 'no JavaScript or CSP exceptions');
    console.log(JSON.stringify({status:'PASS',checks:['standalone-only','short swipe','real touch refresh to schedule','repeat refresh','ticket preserved','drawer guard','unsent import guard','offline guard','CSP']}));
  } finally {
    tab?.close();
    chrome.close();
    await new Promise(resolve => server.server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
