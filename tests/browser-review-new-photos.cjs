'use strict';
// #023: 白鳥沙怜 / 向井地美音 / 大盛真歩 show their official photos in the review (real Chromium, production CSP).
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const people = [['白鳥沙怜', 30], ['向井地美音', 22], ['大盛真歩', 15]];
const members = people.map(([name], i) => ({ id: `m:${i}`, name, group: '', aliases: [] }));
const lots = [];
people.forEach(([, quantity], i) => {
  for (const [date, count] of [['2026-03-01', Math.ceil(quantity / 2)], ['2026-06-21', Math.floor(quantity / 2)]]) {
    lots.push({ id: `ticket:${i}:${date}`, eventId: `ev:${date}`, eventDate: date, memberId: `m:${i}`, part: 1 + i, format: 'online', activityType: 'talk',
      ownedQuantity: count, attendedQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit: '', ticketComposition: [], source: { kind: 'withlive_online' }, deletedAt: null, userEdits: {} });
  }
});
const shots = process.env.REVIEW_SCREENSHOT_DIR;
if (shots) fs.mkdirSync(shots, { recursive: true });

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
    await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      await idb.transact(db, ['members', 'ticketLots'], null, tx => {
        for (const row of ${JSON.stringify(members)}) tx.objectStore('members').put(row);
        for (const row of ${JSON.stringify(lots)}) tx.objectStore('ticketLots').put(row);
      }); db.close(); return true; })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready', 300);
    await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr svg.yr-frame')", 'review opens', 150);
    const page = () => tab.evaluate("document.querySelector('.yr').dataset.page");
    for (let i = 0; i < 15 && await page() !== 'people'; i += 1) { await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true"); await sleep(120); }
    assert.equal(await page(), 'people');
    await sleep(1500);
    const hrefs = await tab.evaluate("[...document.querySelectorAll('.yr svg image')].map(node => (node.getAttribute('href') || '').slice(0, 22))");
    assert.ok(hrefs.length >= 3 && hrefs.every(href => href.startsWith('data:image/jpeg')), `three official photos drawn (${hrefs.length})`);
    const initials = await tab.evaluate("[...document.querySelectorAll('.yr svg text')].map(n => n.textContent).filter(t => t.length === 1 && '白向大'.includes(t)).length");
    assert.equal(initials, 0, 'no initial placeholder for these three');
    if (shots) { const r = await tab.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, 'people-three-faces.png'), Buffer.from(r.data, 'base64')); }
    assert.deepEqual(tab.external, []); assert.deepEqual(tab.problems, []);
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', photos: hrefs.length }));
  } finally { chrome.close(); site.server?.close?.(); }
})().catch(error => { console.error(error); process.exit(1); });
