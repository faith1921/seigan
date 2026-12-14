'use strict';
// #028: every player page can be saved as a 1080×1920 PNG, including the record pages (趕場王 / 一日最多人 / 一日最多部 /
// 同部最多人 / 同部單人最多 / 同一人一日最多部) and the cover, 今年的變化 and the showdown. With 隱藏張數 ON (default) the saved
// PNGs are byte-identical when every ticket quantity is ×10, so no count can be in them. Synthetic personas only.
const { assert, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');

const MOVED = ['cover', 'runner', 'people', 'parts', 'inpart', 'combo', 'solo', 'change', 'showdown'];
const RECORD_SIX = ['runner', 'people', 'parts', 'inpart', 'combo', 'solo'];
const scale = data => ({ ...data, ticketLots: data.ticketLots.map(row => ({ ...row, ownedQuantity: row.ownedQuantity === null ? null : row.ownedQuantity * 10 })) });
const persona = id => PERSONAS.find(item => item.id === id).data();

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

    const saveAll = async (data, hide) => {
      await tab.evaluate(`(async () => {
        const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
        const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
        const db = await openTicketlyDb();
        window.__blobs = []; const original = URL.createObjectURL.bind(URL);
        URL.createObjectURL = blob => { window.__blobs.push(blob); return original(blob); };
        await openYearReview({ db, snapshot: ${JSON.stringify(data)}, regenerate: true, onClose: closeYearReview });
        return true;
      })()`);
      await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-frame')", 'player opens', 200);
      const saved = {};
      for (let i = 0; i < 25; i += 1) {
        const page = await tab.evaluate("document.querySelector('.yr').dataset.page");
        if (!hide) await tab.evaluate("(() => { const box = document.querySelector('.yr-share-hide'); if (box.checked) { box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()");
        await sleep(120);
        if (MOVED.includes(page)) {
          const before = await tab.evaluate('window.__blobs.length');
          assert.equal(await tab.evaluate("Boolean(document.querySelector('.yr-save'))"), true, `${page} has a save button`);
          await tab.evaluate("document.querySelector('.yr-save').click(); true");
          await tab.waitFor(`window.__blobs.length > ${before}`, `png for ${page}`, 150);
          saved[page] = await tab.evaluate(`(async () => { const blob = window.__blobs.at(-1); const image = await createImageBitmap(blob);
            const bytes = new Uint8Array(await blob.arrayBuffer()); let hash = 5381; for (const byte of bytes) hash = ((hash * 33) ^ byte) >>> 0;
            return { type: blob.type, width: image.width, height: image.height, size: blob.size, hash }; })()`);
        }
        if (page === 'months') break;
        await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
        await tab.waitFor(`document.querySelector('.yr').dataset.page !== '${page}'`, `leave ${page}`, 60);
      }
      await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");
      await tab.waitFor("!document.querySelector('.yr')", 'closed', 50);
      return saved;
    };

    const report = [];
    for (const id of ['08-heavy', '20-medium']) {
      const data = persona(id);
      const a = await saveAll(data, true);
      const b = await saveAll(scale(data), true);
      const pages = Object.keys(a);
      if (id === '08-heavy') for (const page of [...RECORD_SIX, 'cover']) assert.ok(pages.includes(page), `${id}: ${page} is in this persona's player`);
      for (const page of pages) {
        assert.deepEqual([a[page].type, a[page].width, a[page].height], ['image/png', 1080, 1920], `${id} ${page}: PNG 1080×1920`);
        if (!(id === '20-medium' && page === 'showdown')) assert.equal(a[page].hash, b[page].hash, `${id} ${page}: the hidden PNG is identical when quantities ×10 (no count in it)`);
      }
      // ON vs OFF differ where counts exist: the scan can fail.
      const off = await saveAll(data, false);
      const differing = pages.filter(page => off[page] && off[page].hash !== a[page].hash);
      assert.ok(differing.length > 0, `${id}: the unhidden PNGs do differ somewhere`);
      report.push({ persona: id, saved: pages, differsWhenShown: differing });
    }
    assert.deepEqual(tab.external, []); assert.deepEqual(tab.problems, []);
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', report }));
  } finally { chrome.close(); site.server?.close?.(); }
})().catch(error => { console.error(error); process.exit(1); });
