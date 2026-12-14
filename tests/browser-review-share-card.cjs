'use strict';
// Share-card acceptance uses only generated member names and ticket rows.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const members = Array.from({ length: 7 }, (_, index) => ({
  id: `synthetic:share:${index + 1}`, name: `合成成員${index + 1}`, group: '', aliases: [],
}));
const quantities = [200, 180, 160, 140, 120, 100, 80];
const dates = ['2026-01-10', '2026-03-10', '2026-05-10', '2026-08-10', '2026-11-10'];
const events = dates.map(date => ({ id: `synthetic:event:${date}`, name: '合成活動', date, venue: '合成會場', format: 'physical' }));
const ticketLots = dates.flatMap((date, dateIndex) => members.map((member, memberIndex) => ({
  id: `synthetic:ticket:${dateIndex}:${memberIndex}`,
  eventId: `synthetic:event:${date}`, eventDate: date, dateConfidence: 'confirmed',
  memberId: member.id, part: 1, format: 'physical', activityType: 'talk',
  wonQuantity: null, ownedQuantity: quantities[memberIndex], attendedQuantity: null, remainingQuantity: null,
  participationStatus: 'unknown', paymentStatus: 'unknown', benefit: 'お話し会', ticketComposition: [], notes: '',
  source: { kind: 'withlive_physical' }, deletedAt: null, userEdits: {},
})));
const fixture = { members, events, ticketLots, applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: null,
  importBatches: [], todayJapan: '2026-12-11' };
const screenshots = process.env.REVIEW_SHARE_CARD_SCREENSHOT_DIR;
const artifactDir = process.env.REVIEW_SHARE_CARD_ARTIFACT_DIR;

async function writePng(name, base64) {
  if (!artifactDir) return;
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, name), Buffer.from(base64, 'base64'));
}

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await tab.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs');
      const db = await idb.openTicketlyDb();
      const data = ${JSON.stringify({ members, events, ticketLots, applications: [], settings: [], importBatches: [] })};
      await idb.transact(db, Object.keys(data), null, tx => {
        for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).put(row);
      });
      db.close(); return true;
    })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready with synthetic share data', 300);

    const exports = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { availablePages } = await import('/src/ui/year-review/slides.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const { svgToPngBlob } = await import('/src/ui/year-review/export.mjs');
      const model = buildYearReview(${JSON.stringify(fixture)}, { todayJapan: '2026-12-11' });
      model.shareCard = { quote: '合成測試用的一句話', typeChoice: 'auto' };
      const page = availablePages(model).find(item => item.id === 'share');
      const outputs = [];
      for (const aspect of ['9:16']) {
        const svg = page.render(model, sharePolicy(false));
        const face = svg.querySelector('[data-share-face="champion"] circle');
        const faceBounds = { x: Number(face.getAttribute('cx')) - Number(face.getAttribute('r')),
          y: Number(face.getAttribute('cy')) - Number(face.getAttribute('r')),
          right: Number(face.getAttribute('cx')) + Number(face.getAttribute('r')),
          bottom: Number(face.getAttribute('cy')) + Number(face.getAttribute('r')) };
        const bars = [...svg.querySelectorAll('[data-share-bar]')].map(bar => Number(bar.getAttribute('width')));
        const png = await svgToPngBlob(svg);
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(reader.error); reader.readAsDataURL(png);
        });
        const text = svg.textContent;
        const meta = [...svg.querySelectorAll('*')].flatMap(node => [...node.attributes]
          .filter(attr => /^(?:aria-|title$|data-)/.test(attr.name)).map(attr => attr.name + '=' + attr.value)).join('\\n');
        outputs.push({ aspect, width: Number(svg.getAttribute('width')), height: Number(svg.getAttribute('height')),
          bytes: png.size, base64, faceBounds, bars, rowCount: svg.querySelectorAll('[data-share-ratio-row]').length,
          hasOther: text.includes('其他'), hasQuote: text.includes('合成測試用的一句話'), hiddenText: text, meta,
          noOldElements: !/[🥇🥈🥉]/u.test(text) && !['全日程型', '早鳥型', '壓軸型'].some(value => text.includes(value)) });
      }
      const small = buildYearReview({ ...${JSON.stringify(fixture)},
        ticketLots: ${JSON.stringify(ticketLots.slice(0, 1).map(lot => ({ ...lot, ownedQuantity: 26 })))},
        members: [${JSON.stringify(members[0])}], events: [${JSON.stringify(events[0])}] }, { todayJapan: '2026-12-11' });
      const smallSvg = page.render(small, sharePolicy(false));
      return { outputs, smallTotal: small.totals.tickets, smallText: smallSvg.textContent };
    })()`);

    assert.deepEqual(exports.outputs.map(item => [item.width, item.height]), [[1080, 1920]], 'the share card is 9:16 only');
    assert.ok(exports.outputs.every(item => item.bytes > 40_000), `both PNG exports contain a rendered card: ${exports.outputs.map(item => item.bytes).join(', ')}`);
    assert.ok(exports.outputs.every(item => item.rowCount === 6 && item.hasOther), 'seven members render five rows plus one merged other row');
    assert.ok(exports.outputs.every(item => item.hasQuote), 'the player quote is included in both sizes');
    assert.ok(exports.outputs.every(item => item.hiddenText.includes('比例建議・箱推し')), 'automatic type is labelled as a suggestion');
    assert.ok(exports.outputs.every(item => item.noOldElements), 'medals and member-personality labels are absent');
    for (const item of exports.outputs) {
      assert.ok(item.faceBounds.x >= 0 && item.faceBounds.y >= 0 && item.faceBounds.right <= 1080 && item.faceBounds.bottom <= item.height,
        `champion face stays inside ${item.aspect}: ${JSON.stringify(item.faceBounds)}`);
      for (const quantity of [4900, 1000, 900, 800, 700, 600, 500, 400]) {
        assert.ok(!item.hiddenText.includes(String(quantity)) && !item.meta.includes(String(quantity)), `hidden ${item.aspect} output excludes ${quantity}`);
      }
      assert.ok(!item.hiddenText.includes('資料僅存你的瀏覽器'), 'the data-storage note is not printed on the card image');
    }
    assert.equal(exports.smallTotal, 26);
    assert.ok(!exports.smallText.includes('%'), 'hidden samples under 30 have no percentage labels');
    await writePng('year-review-share-card-9x16.png', exports.outputs[0].base64);

    await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr')", 'review opened', 100);
    await tab.waitFor("document.querySelector('.yr').dataset.page === 'cover'", 'cover ready', 100);
    await tab.evaluate(`(() => { for (let i = 0; i < 20 && document.querySelector('.yr')?.dataset.page !== 'share'; i += 1)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); return true; })()`);
    await tab.waitFor("document.querySelector('.yr').dataset.page === 'share'", 'share card page reached', 100);
    const initial = await tab.evaluate(`(() => {
      const root = document.documentElement;
      const overlay = document.querySelector('.yr');
      const svg = document.querySelector('.yr-share-frame');
      const stage = overlay.querySelector('.yr-stage');
      const composer = document.querySelector('.yr-share-composer');
      const box = node => {
        const r = node.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight };
      };
      const controls = [...document.querySelectorAll('.yr-share-composer select,.yr-share-quote')];
      const bounds = controls.map(node => { const r = node.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
      return { quote: document.querySelector('.yr-share-quote')?.value,
        type: document.querySelector('.yr-share-type')?.value,
        rowCount: svg?.querySelectorAll('[data-share-ratio-row]').length,
        visible: bounds.every(([left, top, right, bottom]) => left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight),
        rootOverflowsViewport: root.scrollHeight > innerHeight, innerHeight, scrollY,
        rootBox: box(root), bodyBox: box(document.body), overlayBox: box(overlay), stageBox: box(stage),
        frameBox: box(svg), composerBox: box(composer), rootOverflowY: getComputedStyle(root).overflowY,
        bodyOverflowY: getComputedStyle(document.body).overflowY };
    })()`);
    assert.equal(initial.quote, '');
    assert.equal(initial.type, 'auto');
    assert.equal(initial.rowCount, 6);
    assert.equal(initial.visible, true, `quote and size controls are visible on mobile: ${JSON.stringify(initial)}`);
    assert.equal(initial.overlayBox.height, initial.innerHeight, `share overlay fills the viewport: ${JSON.stringify(initial)}`);
    assert.ok(initial.stageBox.scrollHeight <= initial.stageBox.clientHeight, `share page contents fit inside the stage: ${JSON.stringify(initial)}`);
    assert.ok(initial.frameBox.bottom <= initial.stageBox.bottom && initial.composerBox.bottom <= initial.stageBox.bottom,
      `preview and controls stay inside the stage: ${JSON.stringify(initial)}`);
    assert.equal(initial.rootOverflowY, 'hidden', `background page scrolling is locked: ${JSON.stringify(initial)}`);
    await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 10, y: 810, id: 1 }] });
    await tab.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 10, y: 610, id: 1 }] });
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(200);
    const scrollAfterSwipe = await tab.evaluate('window.scrollY');
    assert.equal(scrollAfterSwipe, 0, `a real upward touch gesture cannot scroll the page: ${JSON.stringify({ initial, scrollAfterSwipe })}`);
    if (screenshots) {
      fs.mkdirSync(screenshots, { recursive: true });
      const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshots, 'year-review-r6-mobile.png'), Buffer.from(shot.data, 'base64'));
    }

    await tab.evaluate(`(() => { const input = document.querySelector('.yr-share-quote'); input.value = '今年も会えてうれしかった。';
      input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    assert.ok(await tab.evaluate("document.querySelector('.yr-share-frame').textContent.includes('今年も会えてうれしかった。')"), 'filled quote enters the live card');
    await sleep(350);
    const saved = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const tx = db.transaction(['settings'], 'readonly'); const request = tx.objectStore('settings').get('reviewSaved:2026');
      const value = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result?.value?.model?.shareCard);
        request.onerror = () => reject(request.error); }); db.close(); return value; })()`);
    assert.equal(saved.quote, '今年も会えてうれしかった。', 'quote saves in the existing reviewSaved draft');

    await tab.evaluate("document.querySelector('.yr-close').click(); true");
    await tab.waitFor("!document.querySelector('.yr')", 'review closed after saving quote', 50);
    await tab.evaluate("document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr')", 'saved review reopened', 100);
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover'", 'reopened review shows its first page', 100);
    await tab.evaluate(`(() => { for (let i = 0; i < 20 && document.querySelector('.yr')?.dataset.page !== 'share'; i += 1)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); return true; })()`);
    await tab.waitFor("document.querySelector('.yr').dataset.page === 'share'", 'saved share card page reopened', 100);
    assert.ok(await tab.evaluate("document.querySelector('.yr-share-frame').textContent.includes('今年も会えてうれしかった。')"), 'quote remains after reopening the review');

    await tab.evaluate(`(() => { const type = document.querySelector('.yr-share-type'); type.value = 'solo'; type.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    assert.equal(await tab.evaluate("document.querySelector('.yr-share-size')"), null, 'there is no size menu: 9:16 only');
    assert.ok(await tab.evaluate("document.querySelector('.yr-share-frame').textContent.includes('単推し')"), 'manual type selection redraws the card');
    assert.ok(await tab.evaluate("document.querySelector('.yr-share-frame').textContent.includes('我的推し比例類型・単推し')"), 'manual type is phrased as the player’s own choice');
    await tab.evaluate(`(() => { const input = document.querySelector('.yr-share-quote'); input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    assert.equal(await tab.evaluate("document.querySelectorAll('.yr-share-frame [data-share-quote]').length"), 0, 'clearing the quote removes the quote area');
    assert.equal(await tab.evaluate("document.querySelector('.yr-share-frame').textContent.includes('今年も会えて')"), false, 'clearing does not substitute a system-written feeling');
    await sleep(350);
    const cleared = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const tx = db.transaction(['settings'], 'readonly'); const request = tx.objectStore('settings').get('reviewSaved:2026');
      const value = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result?.value?.model?.shareCard);
        request.onerror = () => reject(request.error); }); db.close(); return value; })()`);
    assert.equal(cleared.quote, '', 'empty quote stays empty in the saved draft');
    assert.equal(cleared.typeChoice, 'solo', 'selected type is kept in the saved draft');

    await tab.evaluate("document.querySelector('.yr-close').click(); true");
    await tab.waitFor("!document.querySelector('.yr')", 'review closed after clearing quote', 50);
    await tab.evaluate("document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr')", 'review reopened after clearing quote', 100);
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover'", 'reopened review shows its first page', 100);
    await tab.evaluate(`(() => { for (let i = 0; i < 20 && document.querySelector('.yr')?.dataset.page !== 'share'; i += 1)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); return true; })()`);
    await tab.waitFor("document.querySelector('.yr').dataset.page === 'share'", 'share card reopened after clearing quote', 100);
    assert.equal(await tab.evaluate("document.querySelector('.yr-share-quote').value"), '');
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', pngs: exports.outputs.map(({ aspect, width, height, bytes }) => ({ aspect, width, height, bytes })),
      ratioRows: initial.rowCount, mobileControlsVisible: initial.visible, quotePersisted: true,
      screenshotFiles: screenshots ? ['year-review-r6-mobile.png'] : [],
      artifactFiles: artifactDir ? ['year-review-r6-card-4x5.png', 'year-review-r6-card-9x16.png'] : [] }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
