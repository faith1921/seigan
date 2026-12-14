'use strict';
// Year review audit page (#review/2026?audit) in real Chromium with production CSP/Trusted Types. Synthetic data only.
const { assert, fs, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const lot = (id, extra) => ({
  id, eventId: `ev:${extra.eventDate}`, eventDate: '2026-03-01', dateConfidence: 'confirmed', memberId: 'm:a', part: 1,
  format: 'physical', activityType: 'talk', wonQuantity: null, ownedQuantity: 5, attendedQuantity: null, remainingQuantity: null,
  participationStatus: 'unknown', paymentStatus: 'unknown', benefit: '', ticketComposition: [], notes: '',
  source: { kind: 'withlive_physical' }, deletedAt: null, userEdits: {}, ...extra,
});
const seed = {
  members: [{ id: 'm:a', name: '星野あかり', group: '', aliases: [] }, { id: 'm:b', name: '月島ひかる', group: '', aliases: [] }, { id: 'm:c', name: '花園みどり', group: '', aliases: [] }],
  events: [{ id: 'ev:2026-03-01', name: '個別お話し会', date: '2026-03-01', venue: '幕張メッセ', format: 'physical' }],
  ticketLots: [
    lot('ticket:shop', { eventDate: '2026-03-01', source: { kind: 'official_shop_details' }, ownedQuantity: null, wonQuantity: 5 }),
    lot('ticket:live', { eventDate: '2026-03-01' }),
    lot('ticket:b', { eventDate: '2026-03-01', memberId: 'm:b', ownedQuantity: 3, part: 2 }),
    lot('ticket:c', { eventDate: '2026-04-05', memberId: 'm:c', ownedQuantity: 4, attendedQuantity: 2, participationStatus: 'partial' }),
  ],
};

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs');
      const db = await idb.openTicketlyDb();
      const data = ${JSON.stringify(seed)};
      await idb.transact(db, ['members', 'events', 'ticketLots'], null, tx => {
        for (const row of data.members) tx.objectStore('members').put(row);
        for (const row of data.events) tx.objectStore('events').put(row);
        for (const row of data.ticketLots) tx.objectStore('ticketLots').put(row);
      });
      db.close();
      return true;
    })()`);
    await tab.evaluate("history.replaceState(null, '', '/index.html#review/2026?audit'); true");
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready again', 300);
    await tab.waitFor("document.querySelector('.review-audit .review-audit-body')", 'audit rendered', 100);
    const result = await tab.evaluate(`(() => {
      const stats = [...document.querySelectorAll('.review-audit-stat strong')].map(node => node.textContent);
      const top = [...document.querySelectorAll('.review-audit-section')][0].querySelectorAll('tbody tr');
      const audit = document.querySelector('.review-audit');
      return { stats, top: [...top].map(row => [...row.cells].map(cell => cell.textContent)), dialog: audit?.getAttribute('role'), text: audit?.textContent };
    })()`);
    // 5 (Shop+WithLIVE once) + 3 + 2 attended of a partial = 10
    assert.equal(result.stats[0], '10');
    assert.deepEqual(result.top.map(row => [row[1], row[2]]), [['星野あかり', '5'], ['月島ひかる', '3'], ['花園みどり', '2']]);
    assert.equal(result.dialog, 'dialog');
    assert.match(result.text, /抽選槓龜口徑/);
    assert.match(result.text, /distinct 日期×部/);
    assert.match(result.text, /0 中選頁面門檻為已抽選部 ≥20/);
    assert.match(await tab.evaluate("document.querySelector('.review-audit').textContent"), /3 人裡 0 人有官方照片。缺：星野あかり、月島ひかる、花園みどり/);
    const shotPath = process.env.REVIEW_AUDIT_SCREENSHOT;
    if (shotPath) {
      await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1400, deviceScaleFactor: 2, mobile: true });
      await sleep(200);
      const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    }
    await tab.evaluate("document.querySelector('.review-audit-close').click(); true");
    await tab.waitFor("!document.querySelector('.review-audit') && !location.hash", 'audit closes', 50);
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', checks: ['audit hash opens overlay', 'dedupe total 10', 'top three', 'close clears hash', 'CSP clean', 'no external network'] }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
