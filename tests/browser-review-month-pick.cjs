'use strict';
// 12 格: every cell can be filled by hand (and put back to automatic). Real Chromium + IndexedDB, synthetic data only.
// Optional screenshots: REVIEW_PICK_DIR.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const members = [
  { id: 'synthetic:a', name: '合成甲', group: '', aliases: [] },
  { id: 'synthetic:b', name: '合成乙', group: '', aliases: [] },
];
const events = [];
const ticketLots = [];
function add(date, member, quantity) {
  const eventId = `synthetic:event:${date}`;
  if (!events.some(event => event.id === eventId)) events.push({ id: eventId, name: '合成活動', date, venue: '合成會場', format: 'physical' });
  ticketLots.push({
    id: `synthetic:lot:${ticketLots.length}`, eventId, eventDate: date, dateConfidence: 'confirmed', memberId: members[member].id,
    part: 1, format: 'physical', activityType: 'talk', wonQuantity: null, ownedQuantity: quantity,
    attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit: 'お話し会',
    ticketComposition: [], source: { kind: 'withlive_physical' }, deletedAt: null, userEdits: {},
  });
}
add('2026-01-03', 0, 5);
add('2026-01-10', 0, 4);
add('2026-02-07', 1, 3);
add('2026-03-14', 1, 6);
const data = { members, events, ticketLots, applications: [], importBatches: [], settings: [{ key: 'reviewMemberStyle', value: {} }] };
const outDir = process.env.REVIEW_PICK_DIR;
if (outDir) fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
    await tab.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const data = ${JSON.stringify(data)};
      await idb.transact(db, Object.keys(data), null, tx => { for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).put(row); });
      db.close(); return true;
    })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(250);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready', 300);
    const shot = async name => { if (!outDir) return; const r = await tab.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(outDir, name), Buffer.from(r.data, 'base64')); };
    const open = async () => {
      await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('[data-review-months]').click(); true");
      await tab.waitFor("document.querySelector('.yr[data-page=months] .yr-month-frame')", 'months page', 150);
      await sleep(150);
    };
    const cell = month => tab.evaluate(`(() => { const g = document.querySelector('.yr-month-frame [data-month="${month}"]'); return { texts: [...g.querySelectorAll('text')].map(n => n.textContent), ring: Boolean(g.querySelector('[data-empty-mark]')), image: Boolean(g.querySelector('image')) }; })()`);
    const pick = async (month, query, name) => {
      await tab.evaluate(`document.querySelector('.yr-month-frame [data-month="${month}"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
      await tab.waitFor("!document.querySelector('.yr-picker').hidden", 'picker opens', 60);
      if (query) await tab.evaluate(`(() => { const input = document.querySelector('.yr-pick-search'); input.value = ${JSON.stringify(query)}; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await tab.evaluate(`[...document.querySelectorAll('.yr-pick-row')].find(row => row.textContent === ${JSON.stringify(name)}).click(); true`);
      await sleep(250);
    };
    await open();
    const page = () => tab.evaluate("document.querySelector('.yr').dataset.page");

    // Before: January is automatic (合成甲, two visit days); May is an empty month (ring + suggestion).
    const jan0 = await cell(1);
    const may0 = await cell(5);
    assert.ok(jan0.texts.includes('合成甲') && !jan0.ring, 'January starts with the automatic member');
    assert.ok(may0.ring && may0.texts.some(value => ['這個月先存錢', '在家補眠', '行程先放空'].includes(value)), 'May starts empty with its suggestion');
    await shot('01-before.png');

    // An empty month filled by hand with someone from this year's records.
    await pick(5, '合成', '合成乙');
    assert.equal(await page(), 'months', 'tapping a cell does not turn the page');
    const may1 = await cell(5);
    assert.ok(may1.texts.includes('合成乙') && !may1.ring, 'May now shows the chosen face');
    assert.ok(!may1.texts.some(value => ['這個月先存錢', '在家補眠', '行程先放空'].includes(value)), 'the empty-month suggestion is gone');
    await shot('02-empty-month-filled.png');

    // A month that is already automatic can be changed, and the choice wins; here someone from the official directory.
    await pick(1, '小栗', '小栗 有以');
    const jan1 = await cell(1);
    assert.ok(jan1.texts.some(value => value.includes('小栗')) && jan1.image, 'January shows the picked official member with a photo');
    assert.ok(!jan1.texts.includes('合成甲'), 'the automatic member is replaced');
    await shot('03-auto-month-changed.png');

    // Notes still work next to a hand-picked face.
    await tab.evaluate("document.querySelector('.yr-month-notes-editor').open = true; true");
    await tab.evaluate(`(() => { const input = document.querySelector('[data-month-note="5"]'); input.value = '別團的演唱會'; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(350);
    const may2 = await cell(5);
    assert.ok(may2.texts.includes('合成乙') && may2.texts.some(value => value.includes('別團')), 'a note and a face are both shown');

    // It is saved with the review: reopen and the hand-picked people are still there.
    await tab.evaluate("document.querySelector('.yr-close').click(); true");
    await tab.waitFor("!document.querySelector('.yr')", 'closed', 60);
    await sleep(300);
    await open();
    const may3 = await cell(5);
    const jan2 = await cell(1);
    assert.ok(may3.texts.includes('合成乙') && jan2.texts.some(value => value.includes('小栗')), 'hand-picked faces survive reopening');
    const saved = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const request = db.transaction(['settings'], 'readonly').objectStore('settings').get('reviewSaved:2026');
      const value = await new Promise(resolve => { request.onsuccess = () => resolve(request.result?.value); }); db.close();
      return { version: value.version, picks: value.model.monthlyPicks, members: value.model.members.map(m => m.name), total: value.model.totals.tickets, wins: value.model.draws.wins }; })()`);
    assert.equal(saved.version, 5, 'the save version is unchanged');
    assert.deepEqual(Object.keys(saved.picks).sort(), ['1', '5']);
    assert.deepEqual(saved.members.sort(), ['合成乙', '合成甲'], 'hand-picked people never join the review\'s own member list');
    assert.equal(saved.total, 18, 'no statistic moved');

    // Back to automatic, for the month that had a record and for the one that did not.
    await tab.evaluate(`document.querySelector('.yr-month-frame [data-month="1"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
    await tab.waitFor("!document.querySelector('.yr-picker').hidden", 'picker opens again', 60);
    assert.ok(await tab.evaluate("Boolean(document.querySelector('.yr-pick-auto'))"), 'the chooser offers 回到自動 for a hand-picked month');
    await tab.evaluate("document.querySelector('.yr-pick-auto').click(); true");
    await sleep(250);
    const jan3 = await cell(1);
    assert.ok(jan3.texts.includes('合成甲') && !jan3.image, 'January is back to the automatic member');
    await tab.evaluate(`document.querySelector('.yr-month-frame [data-month="5"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
    await tab.waitFor("!document.querySelector('.yr-picker').hidden", 'picker for May', 60);
    await tab.evaluate("document.querySelector('.yr-pick-auto').click(); true");
    await sleep(250);
    const may4 = await cell(5);
    assert.ok(may4.ring && !may4.texts.includes('合成乙'), 'an empty month goes back to an empty cell');
    await shot('04-after-reset.png');

    // Escape and a tap outside close the chooser without changing anything.
    await tab.evaluate(`document.querySelector('.yr-month-frame [data-month="2"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
    await tab.waitFor("!document.querySelector('.yr-picker').hidden", 'picker', 60);
    await shot('05-chooser.png');
    await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
    assert.equal(await tab.evaluate("document.querySelector('.yr-picker').hidden"), true);
    assert.equal(await page(), 'months');
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', output: outDir || null }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
