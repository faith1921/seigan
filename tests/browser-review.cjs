'use strict';
// Year review story (#review/2026) in real Chromium with production CSP/Trusted Types. Synthetic data only.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const names = ['星野あかり', '月島ひかる', '花園みどり', '雪村しずく', '風間そら', '海老原なぎ'];
const members = names.map((name, i) => ({ id: `m:${i}`, name, group: '', aliases: [] }));
const events = [];
const ticketLots = [];
const applications = [];
const benefits = ['私物サイン', '色紙サイン', 'サインA', 'サインB'];
function slot(date, venue, format, member, part, quantity, extra = {}) {
  const eventId = `ev:${date}:${format}`;
  if (!events.some(e => e.id === eventId)) events.push({ id: eventId, name: '合成お話し会', date, venue, format });
  const n = ticketLots.length;
  ticketLots.push({
    id: `ticket:${n}`, eventId, eventDate: date, dateConfidence: 'confirmed', memberId: `m:${member}`, part, format, activityType: 'talk',
    wonQuantity: null, ownedQuantity: quantity, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown',
    paymentStatus: 'unknown', benefit: benefits[n % 4], ticketComposition: n % 3 === 0 ? [{ type: 'サインA', quantity: 1 + (n % 2) }] : [], notes: '',
    source: { kind: format === 'online' ? 'withlive_online' : 'withlive_physical' }, deletedAt: null, userEdits: {}, ...extra,
  });
}
slot('2026-01-18', '幕張メッセ', 'physical', 1, 1, 9);
slot('2026-01-18', '幕張メッセ', 'physical', 0, 2, 4);
slot('2026-02-22', '', 'online', 2, 3, 6);
slot('2026-03-14', '東京ビッグサイト', 'physical', 0, 1, 7);
slot('2026-03-15', '東京ビッグサイト', 'physical', 3, 5, 3);
slot('2026-05-03', '幕張メッセ', 'physical', 0, 1, 12);
slot('2026-05-03', '幕張メッセ', 'physical', 0, 2, 8);
slot('2026-05-03', '幕張メッセ', 'physical', 1, 3, 5);
slot('2026-05-03', '幕張メッセ', 'physical', 2, 4, 2);
slot('2026-08-09', '', 'online', 1, 6, 11);
slot('2026-09-20', 'パシフィコ横浜', 'physical', 4, 2, 6);
slot('2026-10-11', '幕張メッセ', 'physical', 0, 5, 10);
slot('2026-11-22', '', 'online', 5, 4, 5);
slot('2026-12-26', '幕張メッセ', 'physical', 0, 1, 4);
slot('2027-01-31', '', 'online', 1, 2, 3);
slot('2026-04-04', '', 'online', 0, 2, null, { id: 'ticket:shop', wonQuantity: 5, source: { kind: 'official_shop_details' } });
slot('2026-05-03', '幕張メッセ', 'physical', 2, 1, 2);   // two people in one part, so 最華麗的一部 has something to show
applications.push({ id: 'application:shop', eventId: 'ev:2026-04-04:online', memberId: 'm:0', part: 2, unitPrice: 2000, wonQuantity: 5, paymentStatus: 'paid', source: { kind: 'official_shop_details' } });

const shots = process.env.REVIEW_SCREENSHOT_DIR;

const EXPECTED_PAGES = ['cover', 'campaigns', 'people', 'parts', 'inpart', 'combo', 'solo', 'race', 'showdown', 'duel', 'newface', 'lastday', 'signs', 'qa', 'best', 'share'];
(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
    await tab.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs');
      const db = await idb.openTicketlyDb();
      const data = ${JSON.stringify({ members, events, ticketLots, applications,
        settings: [{ key: 'reviewMemberStyle', value: { 'm:0': { tier: 'S' }, 'm:1': { tier: 'A' }, 'm:2': { tier: 'B' } } }] })};
      await idb.transact(db, Object.keys(data), null, tx => {
        for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).put(row);
      });
      db.close();
      return true;
    })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready again', 300);

    // Launch lands on the schedule: no review, no dialog. The entry lives on the statistics page.
    const entry = () => tab.evaluate("[document.querySelector('[data-review-open]').textContent, document.querySelector('[data-review-regenerate]').hidden]");
    assert.equal(await tab.evaluate("Boolean(document.querySelector('.yr, .review-audit'))"), false);
    assert.equal(await tab.evaluate("document.querySelector('#schedule-panel').hidden"), false);
    assert.deepEqual(await entry(), ['生成我的 2026 回顧', true]);
    await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr .yr-frame')", 'review opens', 100);
    await tab.evaluate(`(() => { window.__blobs = []; const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { window.__blobs.push(blob); return original(blob); }; return true; })()`);

    const seen = [];
    const pngs = [];
    for (let i = 0; i < 20; i += 1) {
      const page = await tab.evaluate("document.querySelector('.yr').dataset.page");
      seen.push(page);
      await sleep(1250);
      assert.equal(await tab.evaluate("[...document.querySelectorAll('.yr [data-final]')].every(node => node.textContent === node.dataset.final)"), true, `${page} numbers settled within 1.25 s`);
      await sleep(page === 'race' ? 3500 : 1900);
      if (shots) {
        const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(shots, `${String(i + 1).padStart(2, '0')}-${page}.png`), Buffer.from(shot.data, 'base64'));
      }
      // Every page has a save button (#028).
      assert.equal(await tab.evaluate("Boolean(document.querySelector('.yr-save'))"), true, `${page}: every page can be saved as an image`);
      if (page === 'signs') await tab.evaluate("(() => { const pick = document.querySelector('.yr-sign-pick'); pick.value = '1'; pick.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
      {
        const before = await tab.evaluate('window.__blobs.length');
        await tab.evaluate("document.querySelector('.yr-save').click(); true");
        await tab.waitFor(`window.__blobs.length > ${before}`, `png for ${page}`, 100);
        const png = await tab.evaluate(`(async () => { const blob = window.__blobs.at(-1); const image = await createImageBitmap(blob);
          return { type: blob.type, width: image.width, height: image.height, size: blob.size }; })()`);
        assert.deepEqual([png.type, png.width, png.height], ['image/png', 1080, 1920], `${page} PNG is 9:16`);
        pngs.push(png.size);
      }
      if (shots && (page === 'share' || page === 'race')) {
        const data = await tab.evaluate(`new Promise(resolve => { const r = new FileReader(); r.onload = () => resolve(r.result.split(',')[1]); r.readAsDataURL(window.__blobs.at(-1)); })`);
        fs.writeFileSync(path.join(shots, `export-${page}.png`), Buffer.from(data, 'base64'));
      }

      if (page === 'race') {
        assert.ok(await tab.evaluate("Boolean(document.querySelector('.yr-video'))"), 'video offered in Chromium');
        await tab.evaluate("document.querySelector('.yr-video').click(); true");
        await tab.waitFor("document.querySelector('.yr-video').textContent === '儲存影片'", 'video recorded', 900);
        const count = await tab.evaluate('window.__blobs.length');
        await tab.evaluate("document.querySelector('.yr-video').click(); true");
        await tab.waitFor(`window.__blobs.length > ${count}`, 'video saved', 50);
        const video = await tab.evaluate('({ type: window.__blobs.at(-1).type, size: window.__blobs.at(-1).size })');
        assert.match(video.type, /^video\//);
        assert.ok(video.size > 50_000, `video has content (${video.size})`);
      }
      if (page !== 'race') assert.doesNotMatch((await tab.evaluate("document.querySelector('.yr svg').textContent")).replaceAll('幕張', ''), /張/, `${page}: no 張`);
      if (['runner', 'people', 'parts', 'inpart', 'combo', 'solo'].includes(page)) {
        const content = await tab.evaluate("document.querySelector('.yr svg').textContent");
        assert.match(content, /趕場王|部內換隊列|一日最多|同部|同一人/);
        assert.doesNotMatch(content, /最華麗|包辦|這天同時/, 'cut sentences stay cut');
      }
      if (page === 'share') {
        assert.doesNotMatch(await tab.evaluate("document.querySelector('.yr svg').textContent"), /¥/, 'share card never shows money');
        break;
      }
      await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
    }
    assert.deepEqual(seen, EXPECTED_PAGES);

    await tab.evaluate("document.querySelector('.yr-close').click(); true");
    await tab.waitFor("!document.querySelector('.yr') && !location.hash", 'review closes', 50);
    assert.equal(await tab.evaluate("document.querySelector('#statistics-panel').hidden"), false, 'closing returns to statistics');
    await tab.waitFor("document.querySelector('[data-review-open]').textContent === '再看一次'", 'entry offers replay', 50);
    assert.deepEqual(await entry(), ['再看一次', false]);

    // Data changes do not touch the saved version until the user regenerates.
    await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      await idb.transact(db, ['ticketLots'], null, tx => tx.objectStore('ticketLots').put(${JSON.stringify({ ...ticketLots[0], id: 'ticket:late', ownedQuantity: 100 })}));
      db.close(); return true; })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready after data change', 300);
    const coverTotal = async selector => {
      await tab.evaluate(`document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('${selector}').click(); true`);
      await tab.waitFor("document.querySelector('.yr .yr-share-hide')", 'cover shown', 100);
      // 隱藏張數 is on by default and the cover then prints no total; switch it off to read the real one.
      assert.equal(await tab.evaluate("document.querySelector('.yr svg [data-final]')"), null, 'hidden cover prints no total');
      await tab.evaluate("(() => { const box = document.querySelector('.yr-share-hide'); box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
      await tab.waitFor("document.querySelector('.yr svg [data-final]')", 'cover count shown', 100);
      const total = await tab.evaluate("document.querySelector('.yr svg [data-final]').dataset.final");
      assert.equal(await tab.evaluate("document.querySelectorAll('.yr-dot').length"), EXPECTED_PAGES.length + 1, 'one dot per page, 12 格 last');
      await tab.evaluate("document.querySelector('.yr-close').click(); true");
      await tab.waitFor("!document.querySelector('.yr') && !location.hash", 'closed again', 50);
      return total;
    };
    await tab.waitFor("document.querySelector('[data-review-open]').textContent === '再看一次'", 'saved state survives reload', 50);
    assert.equal(await coverTotal('[data-review-open]'), '95');
    assert.equal(await coverTotal('[data-review-regenerate]'), '195');
    assert.equal(await coverTotal('[data-review-open]'), '195');

    // The saved review does not break the JSON backup.
    assert.equal(await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const backup = await import('/src/services/backup.mjs');
      const db = await idb.openTicketlyDb(); const text = backup.serializeJsonBackup(await backup.exportJsonBackup(db)); db.close();
      await backup.prepareBackupImport(text); return text.includes('reviewSaved:2026'); })()`), true);

    await tab.evaluate("location.hash = '#review/2026'; true");
    await tab.waitFor("document.querySelector('.yr .yr-frame')", 'review reopens', 100);
    await tab.evaluate("history.back(); true");
    await tab.waitFor("!document.querySelector('.yr')", 'browser back closes the review', 50);

    // Reloading on a review address still lands on the schedule.
    await tab.evaluate("history.replaceState(null, '', '/index.html#review/2026'); true");
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true' && !location.hash", 'launch drops the review address', 300);
    await sleep(500);
    assert.equal(await tab.evaluate("Boolean(document.querySelector('.yr'))"), false);
    assert.equal(await tab.evaluate("document.querySelector('#schedule-panel').hidden"), false);
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', pages: seen, pngBytes: pngs }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
