// Chromium acceptance for existing six-page mobile drawer, synthetic data only.
'use strict';
const { assert, startServer, startChrome, openTab, sleep } = require('./browser-harness.cjs');

async function main() {
  const chrome = await startChrome();
  const app = await startServer();
  let tab;
  try {
    tab = await openTab(chrome.port, app.origin + '/', app.origin);
    const ev = expression => tab.evaluate(expression);
    const settle = () => sleep(330);
    const phone = async width => {
      await tab.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 3, mobile: true });
      await settle();
    };
    const state = () => ev(`(() => {
      const d = document.querySelector('#nav-drawer'), r = d.getBoundingClientRect();
      return {
        open: document.documentElement.classList.contains('nav-open-visible'),
        width: Math.round(r.width), left: Math.round(r.left),
        visible: getComputedStyle(d).visibility !== 'hidden',
        backdrop: !document.querySelector('#nav-backdrop').hidden,
        expanded: document.querySelector('#nav-trigger').getAttribute('aria-expanded'),
        inert: document.querySelector('#records-app').hasAttribute('inert'),
        locked: getComputedStyle(document.body).overflow === 'hidden',
        selected: document.querySelector('.app-tab[aria-selected=true]')?.dataset.appTab,
        panel: document.querySelector('[data-app-panel]:not([hidden])')?.dataset.appPanel
      };
    })()`);
    const open = async () => { await ev("document.querySelector('#nav-trigger').click(); true"); await settle(); };
    await phone(390);
    let s = await state();
    assert.equal(s.open, false);
    assert.equal(s.visible, false);
    assert.equal(await ev("document.querySelector('#nav-trigger').getBoundingClientRect().width >= 44"), true);
    const brandFits = () => ev("(() => { const suffix = document.querySelector('.brand-oshigoto'); const brand = document.querySelector('.brand'); const account = document.querySelector('.account-slot'); const rect = suffix.getBoundingClientRect(); const css = getComputedStyle(suffix); return suffix.textContent === '推しごと' && css.display !== 'none' && css.visibility !== 'hidden' && rect.width > 0 && rect.right <= account.getBoundingClientRect().left + 1 && rect.right <= document.documentElement.clientWidth + 1 && rect.left >= brand.getBoundingClientRect().left; })()");
    assert.equal(await brandFits(), true, '390px shows full 推しごと beside 星願 without hitting login');
    assert.equal(await ev("document.querySelector('.brand .brand-logo').closest('button') === null"), true, 'brand star is not disguised as a menu');
    assert.equal(await ev("document.querySelector('#nav-trigger').closest('.brand') === null"), true, 'hamburger menu is separate from the logo');
    assert.equal(await ev("document.querySelector('#nav-trigger .nav-menu-trigger-label')?.textContent"), '選單');
    const labels = await ev("[...document.querySelectorAll('#nav-drawer [data-app-tab]:not([hidden])')].map(node=>node.textContent.trim())");
    assert.deepEqual(labels, ['我的日程','匯入券數','抽選規劃','統計中心','販售情報','資料設定']);
    assert.equal(await ev("document.querySelectorAll('#nav-drawer [data-app-tab]:not([hidden])').length"), 6, 'no notification features');
    assert.equal(await ev("document.querySelector('#notify-tab').hidden"), true, 'notification entry stays hidden for Free');
    assert.equal(await ev("document.querySelector('.app-tabs').getBoundingClientRect().bottom < innerHeight - 1"), true,
      'old bottom navigation must not remain visible');
    await open();
    s = await state();
    assert.equal(s.open, true); assert.equal(s.visible, true);
    assert.equal(s.left, 0); assert.ok(s.width <= 280 && s.width <= 390 * .85);
    assert.equal(s.backdrop, true); assert.equal(s.inert, true);
    assert.equal(await ev("document.querySelector('.wrap > header').inert"), true, 'header is inert behind the menu drawer');
    assert.equal(s.locked, true); assert.equal(s.expanded, 'true');
    assert.equal(await ev("document.querySelector('#nav-drawer').getAttribute('role')"), 'dialog');
    const sizes = await ev("[...document.querySelectorAll('#nav-drawer .app-tab:not([hidden])')].map(el=>el.getBoundingClientRect().height)");
    assert.ok(sizes.every(size => size >= 44), 'all six menu items are touch targets');

    await ev("document.querySelector('#nav-drawer [data-app-tab=schedule]').focus(); true");
    await tab.send('Input.dispatchKeyEvent', { type:'keyDown', key:'ArrowDown', code:'ArrowDown', windowsVirtualKeyCode:40 });
    assert.equal(await ev("document.activeElement.dataset.appTab"), 'import');
    assert.equal((await state()).panel, 'schedule', 'arrow keys only move focus in drawer');
    await ev("document.querySelector('#nav-drawer [data-app-tab=lottery]').click(); true");
    s = await state();
    assert.equal(s.panel, 'lottery'); assert.equal(s.selected, 'lottery'); assert.equal(s.open, false);
    assert.equal(s.inert, false); assert.equal(s.locked, false);
    assert.equal(await ev("document.querySelector('.wrap > header').inert"), false, 'header reacts after drawer closes');
    await open();
    await ev("document.querySelector('#nav-close').click(); true"); await settle();
    assert.equal((await state()).open, false, 'X closes');
    await open();
    await tab.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await settle(); assert.equal((await state()).open,false,'Escape closes');
    await open();
    await ev("document.querySelector('#nav-backdrop').click(); true"); await settle();
    assert.equal((await state()).open,false,'backdrop closes');
    await phone(320);
    assert.equal(await brandFits(), true, '320px must also show full 推しごと without overlap or clipping');
    assert.equal(await ev("(() => { const m=document.querySelector('#nav-trigger').getBoundingClientRect(); const b=document.querySelector('.brand').getBoundingClientRect(); const a=document.querySelector('.account-slot').getBoundingClientRect(); return m.width>=44 && m.right<=b.left+2 && b.right<=a.left+2 && a.right<=innerWidth+1; })()"), true, '320px header menu, brand and account do not overlap');
    await open();
    s = await state();
    assert.ok(s.width <= 280 && s.width <= 320 * .85, '320px drawer fits viewport');
    await tab.send('Emulation.clearDeviceMetricsOverride'); await settle();
    s=await state();
    assert.equal(s.open,false,'resizing to desktop closes drawer');
    assert.equal(await ev("document.querySelector('#nav-drawer').hasAttribute('role')"),false,'desktop uses sidebar');
    assert.equal(await ev("getComputedStyle(document.querySelector('.app-tabs')).position"),'sticky');
    assert.equal(await ev("getComputedStyle(document.querySelector('#nav-trigger')).display"),'none','desktop sidebar uses no hamburger');
    assert.deepEqual(tab.problems, [],'no browser or CSP errors');
    assert.deepEqual(tab.external, [],'no external calls from test');
    console.log(JSON.stringify({status:'pass',checks:['mobile 390 and 320','separate hamburger button','no bottom dock','drawer and keyboard','X Escape backdrop','desktop sidebar','CSP']}));
  } finally {
    tab?.close();
    chrome.close();
    await new Promise(resolve => app.server.close(resolve));
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
