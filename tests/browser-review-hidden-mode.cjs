'use strict';
// 隱藏張數 is a global mode. Proof by scaling: with the switch ON, every page, every export and many race frames must be
// byte-for-byte identical when every ticket quantity is multiplied by 10 (so no ticket count, total, gap, score, best
// day or best part can be on screen), while the switch OFF visibly differs. Synthetic personas only.
const { assert, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');

const scale = data => ({ ...data, ticketLots: data.ticketLots.map(row => ({ ...row, ownedQuantity: row.ownedQuantity === null ? null : row.ownedQuantity * 10 })) });
// 打法 labels (爆發型 needs a day of ≥10) depend on absolute size by design, so the medium persona is not compared on the
// showdown page; the heavy persona, whose labels do not flip when ×10, covers it.
const SKIP = { '20-medium': ['showdown'], '04-dd': ['showdown'] };
const persona = id => PERSONAS.find(item => item.id === id).data();

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const report = [];

    // ---- 1. model level: every page + export + race frames ------------------------------------------------------------
    for (const id of ['08-heavy', '20-medium', '04-dd', '02-solo', '03-gap']) {
      const data = persona(id);
      const result = await tab.evaluate(`(async () => {
        const { buildYearReview } = await import('/src/services/year-review/build.mjs');
        const { availablePages } = await import('/src/ui/year-review/slides.mjs');
        const { createRace } = await import('/src/ui/year-review/race.mjs');
        const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
        const a = buildYearReview(${JSON.stringify(data)}, { todayJapan: '2026-12-11' });
        const b = buildYearReview(${JSON.stringify(scale(data))}, { todayJapan: '2026-12-11' });
        // The player's own words and picks ride along in both models, so the new pages and lines are inside the scan.
        for (const model of [a, b]) model.extras = { nextYear: '合成的一句話', keyword: '合成詞', outroText: '', favorite: { date: model.days[0]?.date || '2026-01-03', name: '合成活動' } };
        const hidden = sharePolicy(false);
        const idsA = availablePages(a).map(page => page.id); const idsB = availablePages(b).map(page => page.id);
        const skip = ${JSON.stringify(SKIP[id] || [])}; const mismatches = []; const counters = []; let checked = 0; const checkedIds = [];
        for (const page of availablePages(a)) {
          if (page.canvas || skip.includes(page.id)) continue;
          const other = availablePages(b).find(item => item.id === page.id); if (!other) continue;
          const render = (model, candidate, policy) => candidate.renderExport && policy ? candidate.renderExport(model, policy, { pick: 0 }) : candidate.render(model, policy);
          const svgA = render(a, page, hidden); const svgB = render(b, other, hidden);
          checked += 1; checkedIds.push(page.id);
          if (svgA.querySelector('[data-count],[data-final]')) counters.push(page.id);
          if (svgA.outerHTML !== svgB.outerHTML) mismatches.push(page.id);
          if (page.renderExport && page.render(a, hidden).outerHTML !== other.render(b, hidden).outerHTML) mismatches.push(page.id + ':wall');
        }
        const cover = availablePages(a).find(page => page.id === 'cover');
        const offDiffers = cover.render(a).outerHTML !== availablePages(b).find(page => page.id === 'cover').render(b).outerHTML;
        const paint = (model, at) => {
          const canvas = document.createElement('canvas'); const context = canvas.getContext('2d'); const labels = [];
          const native = context.fillText.bind(context); context.fillText = (value, ...rest) => { labels.push(String(value)); return native(value, ...rest); };
          const race = createRace({ model, canvas, sharePolicy: hidden });
          if (at === 'final') race.drawFinal(); else race.drawAt(at * race.timeline.totalMs);
          race.destroy();
          return { image: canvas.toDataURL(), labels: labels.join('|') };
        };
        let raceMismatch = 0; let raceChecked = 0; const labelsSeen = new Set();
        if (idsA.includes('race')) for (const at of [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95, 'final']) {
          const one = paint(a, at); const two = paint(b, at); raceChecked += 1;
          if (one.image !== two.image || one.labels !== two.labels) raceMismatch += 1;
          one.labels.split('|').forEach(label => labelsSeen.add(label));
        }
        const bareNumbers = [...labelsSeen].filter(label => /^\\d+$/.test(label) && label !== '2026');
        let offRace = true;
        if (idsA.includes('race')) {
          const c1 = document.createElement('canvas'); const c2 = document.createElement('canvas');
          const r1 = createRace({ model: a, canvas: c1 }); r1.drawFinal(); const r2 = createRace({ model: b, canvas: c2 }); r2.drawFinal();
          offRace = c1.toDataURL() !== c2.toDataURL();
        }
        return { samePages: JSON.stringify(idsA) === JSON.stringify(idsB), idsA, checked, checkedIds, mismatches, counters, offDiffers, raceChecked, raceMismatch, bareNumbers, offRace };
      })()`);
      assert.ok(result.samePages, `${id}: scaling does not change which pages exist`);
      assert.deepEqual(result.mismatches, [], `${id}: hidden pages are identical when quantities ×10`);
      // #028: every page is a saved image now, so the record pages are part of the scan, page by page.
      if (id === '08-heavy') for (const recordPage of ['runner', 'people', 'parts', 'inpart', 'combo', 'solo', 'cover']) assert.ok(result.checkedIds.includes(recordPage), `${id}: ${recordPage} is scanned in hidden mode`);
      assert.deepEqual(result.counters, [], `${id}: no rolling-number metadata in hidden mode`);
      assert.equal(result.offDiffers, true, `${id}: the OFF view of the cover does show the count (the scan can fail)`);
      assert.equal(result.raceMismatch, 0, `${id}: race frames are pixel- and label-identical when quantities ×10 (${result.raceChecked} frames)`);
      assert.deepEqual(result.bareNumbers, [], `${id}: no bare number is drawn on the race canvas`);
      assert.equal(result.offRace, true, `${id}: the OFF race does show counts`);
      report.push({ persona: id, pages: result.checked, raceFrames: result.raceChecked });
    }

    // ---- 2. the real player at 390×844: switch ON by default on every page, then OFF -----------------------------------
    const walk = async (data, hide) => {
      await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await tab.evaluate(`(async () => {
        const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
        const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
        const db = await openTicketlyDb();
        await openYearReview({ db, snapshot: ${JSON.stringify(data)}, regenerate: true, onClose: closeYearReview });
        return true;
      })()`);
      await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-frame')", 'player opens', 200);
      const pages = {};
      for (let i = 0; i < 25; i += 1) {
        const page = await tab.evaluate("document.querySelector('.yr').dataset.page");
        await sleep(80);
        if (!hide) await tab.evaluate("(() => { const box = document.querySelector('.yr-share-hide'); if (box.checked) { box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()");
        await sleep(60);
        pages[page] = await tab.evaluate(`(() => { const svg = document.querySelector('.yr .yr-stage svg'); const canvas = document.querySelector('.yr .yr-stage canvas');
          return { hideBox: document.querySelector('.yr-share-hide')?.checked, page: document.querySelector('.yr').dataset.page, html: svg ? svg.outerHTML.replace(/yr-clip-\\d+/g, 'clip') : canvas.toDataURL(), counters: svg ? svg.querySelectorAll('[data-count]').length : 0 }; })()`);
        assert.equal(pages[page].page, page, `switching the mode does not move off ${page}`);
        if (page === 'months') break;
        await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
        await tab.waitFor(`document.querySelector('.yr').dataset.page !== '${page}'`, `leave ${page}`, 60);
      }
      await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");
      await tab.waitFor("!document.querySelector('.yr')", 'closed', 50);
      return pages;
    };
    for (const id of ['08-heavy', '20-medium']) {
      const hiddenA = await walk(persona(id), true);
      const hiddenB = await walk(scale(persona(id)), true);
      const shownA = await walk(persona(id), false);
      const shownB = await walk(scale(persona(id)), false);
      assert.deepEqual(Object.keys(hiddenA), Object.keys(hiddenB));
      for (const page of Object.keys(hiddenA)) {
        if ((SKIP[id] || []).includes(page)) continue;
        assert.equal(hiddenA[page].hideBox, true, `${id} ${page}: the switch is on by default and present on every page`);
        assert.equal(hiddenA[page].html, hiddenB[page].html, `${id} ${page}: hidden page is identical when quantities ×10`);
        assert.equal(hiddenA[page].counters, 0, `${id} ${page}: no counters in hidden mode`);
      }
      assert.ok(['cover', 'showdown', 'race'].every(page => !hiddenA[page] || shownA[page].html !== hiddenA[page].html), `${id}: OFF restores the full pages`);
      assert.ok(shownA.cover.html !== shownB.cover.html, `${id}: OFF shows the real quantities`);
      report.push({ persona: id, playerPages: Object.keys(hiddenA).length });
    }
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.table(report);
    console.log(JSON.stringify({ status: 'PASS', report }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
