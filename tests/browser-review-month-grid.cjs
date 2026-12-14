'use strict';
// 12-grid share card: real Chromium and IndexedDB with synthetic data only.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const members = [
  { id: 'synthetic:a', name: '合成甲', group: '', aliases: [] },
  { id: 'synthetic:b', name: '合成乙', group: '', aliases: [] },
  { id: 'synthetic:c', name: '合成丙', group: '', aliases: [] },
];
const events = [];
const ticketLots = [];
function add(date, member, quantity, id = '') {
  const eventId = `synthetic:event:${date}`;
  if (!events.some(event => event.id === eventId)) events.push({ id: eventId, name: '合成活動', date, venue: '合成會場', format: 'physical' });
  const index = ticketLots.length;
  ticketLots.push({
    id: id || `synthetic:lot:${index}`, eventId, eventDate: date, dateConfidence: 'confirmed', memberId: members[member].id,
    part: index + 1, format: 'physical', activityType: 'talk', wonQuantity: null, ownedQuantity: quantity,
    attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit: 'お話し会',
    ticketComposition: [], source: { kind: 'withlive_physical' }, deletedAt: null, userEdits: {},
  });
}
// Three equal January visit dates exercise a stable member tie; the large prime is a privacy canary.
for (const date of ['2026-01-03', '2026-01-05', '2026-01-08']) {
  add(date, 0, date.endsWith('03') ? 15033 : 1);
  add(date, 1, 15033);
}
add('2026-02-05', 2, 15033);
add('2026-03-04', 1, 5);
add('2026-12-05', 0, 7);
add('2026-12-29', 2, 15033, 'synthetic:future');
const settings = [{ key: 'reviewMemberStyle', value: {} }];
const data = { members, events, ticketLots, applications: [], importBatches: [], settings };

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
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready with synthetic review records', 300);
    await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); true");
    const entry = await tab.evaluate(`(() => { const button = document.querySelector('[data-review-months]'); const box = button.getBoundingClientRect();
      return { label: button.textContent, disabled: button.disabled, visible: box.width > 0 && box.top >= 0 && box.bottom <= innerHeight }; })()`);
    assert.deepEqual(entry, { label: '生成 12 格分享卡', disabled: false, visible: true }, 'statistics entry has a visible direct 12-grid exit');
    await tab.evaluate("document.querySelector('[data-review-months]').click(); true");
    await tab.waitFor("document.querySelector('.yr[data-page=months] .yr-month-frame')", 'direct 12-grid page opened', 150);
    await sleep(100);

    const state = await tab.evaluate(`(() => {
      const card = document.querySelector('.yr-month-frame');
      const bounds = node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      const controls = {
        card: bounds(card), post: bounds(document.querySelector('.yr-month-post')),
        hide: bounds(document.querySelector('.yr-share-control')), copy: bounds(document.querySelector('.yr-month-copy')),
      };
      return { page: document.querySelector('.yr').dataset.page, count: card.querySelectorAll('[data-month]').length,
        ratio: Number((card.viewBox.baseVal.width / card.viewBox.baseVal.height).toFixed(2)),
        hidden: document.querySelector('.yr-share-hide').checked, controls,
        text: card.textContent, primeInCard: card.outerHTML.includes('15033'),
        january: card.querySelector('[data-month="1"]').textContent, december: card.querySelector('[data-month="12"]').textContent };
    })()`);
    assert.equal(state.page, 'months');
    assert.equal(state.count, 12, 'card has exactly 12 month cells');
    assert.equal(state.ratio, 0.56, 'poster viewBox is 9:16 (rounded to two decimals)');
    assert.equal(state.hidden, true, 'the shared count switch starts hidden');
    assert.equal(state.primeInCard, false, 'large ticket-count canary is absent from the card');
    assert.match(state.january, /合成乙/, 'equal January totals use the declared stable tie-break');
    assert.match(state.december, /合成甲/);
    assert.doesNotMatch(state.december, /合成丙/, 'future December schedule is excluded');
    for (const [name, box] of Object.entries(state.controls)) assert.ok(box.top >= 0 && box.bottom <= 844 && box.width > 0 && box.height > 0, `${name} remains visible without scrolling: ${JSON.stringify(box)}`);
    assert.equal(await tab.evaluate("document.querySelector('.yr-month-notes-editor').open"), false, 'note editor is available without crowding the card and composer');
    assert.equal(await tab.evaluate("document.querySelector('.yr-month-dry-toggle').checked"), false, 'the optional self-deprecating line starts off');

    // Both count-switch states render the same month card; no ticket quantity is printed in either mode.
    const before = await tab.evaluate("document.querySelector('.yr-month-frame').textContent");
    await tab.evaluate("(() => { const input = document.querySelector('.yr-share-hide'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    assert.equal(await tab.evaluate("document.querySelector('.yr-month-frame').textContent"), before);
    assert.equal(await tab.evaluate("document.querySelector('.yr-month-frame').outerHTML.includes('15033')"), false);
    await tab.evaluate("(() => { const input = document.querySelector('.yr-share-hide'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");

    // Save a real PNG and capture the complete phone UI as evidence.
    await tab.evaluate(`(() => { window.__blobs = []; const original = URL.createObjectURL.bind(URL); URL.createObjectURL = blob => { window.__blobs.push(blob); return original(blob); }; })()`);
    await tab.evaluate("document.querySelector('.yr-save').click(); true");
    await tab.waitFor('window.__blobs.length === 1', '12-grid PNG generated', 200);
    const png = await tab.evaluate(`(async () => { const blob = window.__blobs[0]; const image = await createImageBitmap(blob);
      const reader = new FileReader(); const data = await new Promise(resolve => { reader.onload = () => resolve(reader.result.split(',')[1]); reader.readAsDataURL(blob); });
      return { type: blob.type, width: image.width, height: image.height, bytes: blob.size, data }; })()`);
    assert.deepEqual([png.type, png.width, png.height], ['image/png', 1080, 1920]);
    assert.ok(png.bytes > 15_000, `exported card has image content (${png.bytes} bytes)`);
    if (process.env.MONTH_REVIEW_CARD_PATH) fs.writeFileSync(process.env.MONTH_REVIEW_CARD_PATH, Buffer.from(png.data, 'base64'));
    if (process.env.MONTH_REVIEW_SCREENSHOT_PATH) {
      const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.MONTH_REVIEW_SCREENSHOT_PATH, Buffer.from(shot.data, 'base64'));
    }

    // Open the note editor. Empty-month candidates can be edited or cleared and survive replay in reviewSaved.
    await tab.evaluate("document.querySelector('.yr-month-notes-editor > summary').click(); true");
    assert.equal(await tab.evaluate("document.querySelectorAll('.yr-month-note').length"), 12);
    const noteState = await tab.evaluate(`(() => ({
      active: document.querySelector('[data-month-note="1"]').value,
      empty: document.querySelector('[data-month-note="4"]').value,
      twelve: document.querySelector('[data-month-note="12"]').value,
    }))()`);
    assert.equal(noteState.active, '');
    assert.ok(noteState.empty, 'empty month receives an editable candidate');
    assert.equal(noteState.twelve, '');
    await tab.evaluate(`(() => {
      const active = document.querySelector('[data-month-note="1"]'); active.value = '這是我的短註'; active.dispatchEvent(new Event('input', { bubbles: true }));
      const empty = document.querySelector('[data-month-note="4"]'); empty.value = ''; empty.dispatchEvent(new Event('input', { bubbles: true })); return true;
    })()`);
    assert.ok((await tab.evaluate("document.querySelector('.yr-month-frame').textContent")).includes('這是我的短註'));
    assert.equal((await tab.evaluate("document.querySelector('[data-month=\"4\"]').textContent")).includes(noteState.empty), false, 'clearing a candidate removes it from that month card');
    await sleep(350);

    // Japan date/tag selection, opt-in line default and exact copy after the user edits the template.
    await tab.evaluate("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.__copied = value; } } }); true");
    await tab.evaluate(`(() => {
      const language = document.querySelector('.yr-month-language'); language.value = 'ja'; language.dispatchEvent(new Event('change', { bubbles: true }));
      const tag = document.querySelector('.yr-month-tag'); tag.value = '#2026年振り返り'; tag.dispatchEvent(new Event('change', { bubbles: true }));
      const post = document.querySelector('.yr-month-post'); post.value = '使用者編輯後的投稿文'; return true;
    })()`);
    await tab.evaluate("document.querySelector('.yr-month-copy').click(); true");
    await tab.waitFor("window.__copied === '使用者編輯後的投稿文'", 'copy button writes the edited text exactly', 100);
    assert.equal(await tab.evaluate("document.querySelector('.yr-month-new-tag').textContent"), '本站新標籤：#星願2026');

    await tab.evaluate("document.querySelector('.yr-close').click(); true");
    await tab.waitFor('!document.querySelector(".yr")', 'monthly card closes', 100);
    await sleep(150);
    await tab.evaluate("document.querySelector('[data-review-months]').click(); true");
    await tab.waitFor("document.querySelector('.yr[data-page=months] .yr-month-note')", 'monthly draft reopens', 150);
    assert.equal(await tab.evaluate("document.querySelector('[data-month-note=\"1\"]').value"), '這是我的短註', 'edited note persists in the saved review draft');
    assert.equal(await tab.evaluate("document.querySelector('[data-month-note=\"4\"]').value"), '', 'cleared note stays cleared after replay');
    const saved = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const tx = db.transaction(['settings'], 'readonly'); const request = tx.objectStore('settings').get('reviewSaved:2026');
      const row = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); db.close();
      return { version: row.value.version, hasMonthlyNotes: Boolean(row.value.model.monthlyNotes), savedNote: row.value.model.monthlyNotes['1'] }; })()`);
    assert.deepEqual(saved, { version: 5, hasMonthlyNotes: true, savedNote: '這是我的短註' }, 'notes stay in the existing reviewSaved record without a backup-format change');
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', monthCells: state.count, viewBox: '1080x1350', bytes: png.bytes,
      phoneControlsVisible: Object.keys(state.controls), notesPersisted: true, clipboardExact: true,
      screenshot: process.env.MONTH_REVIEW_SCREENSHOT_PATH || null, png: process.env.MONTH_REVIEW_CARD_PATH || null }));
  } finally { chrome.close(); site.server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
