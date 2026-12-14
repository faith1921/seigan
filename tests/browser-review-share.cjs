'use strict';
// Year review share policy: synthetic fixtures only. Chromium, IndexedDB, canvas and video are real.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const members = [
  { id: 'synthetic:a', name: '合成星野', group: '', aliases: [] },
  { id: 'synthetic:b', name: '合成月島', group: '', aliases: [] },
  { id: 'synthetic:c', name: '合成花園', group: '', aliases: [] },
];
const memberStyles = {
  'synthetic:a': { tier: 'S' },
  'synthetic:b': { tier: 'A' },
  'synthetic:c': { tier: 'B' },
};
const events = [];
const ticketLots = [];
const importBatches = [{ id: 'synthetic:batch', createdAt: '2026-04-04T03:00:00Z' }];
const schedule = [
  ['2026-01-10', [1200, 1500, 1300]],
  ['2026-03-10', [200, 1000, 1300]],
  ['2026-05-10', [100, 0, 0]],
  ['2026-08-10', [2300, 800, 900]],
  ['2026-11-10', [1203, 1692, 1521]],
];
function addLot(date, memberIndex, quantity, { id, batchId, wins = [] } = {}) {
  const eventId = date ? `synthetic:event:${date}` : 'synthetic:event:undated';
  if (!events.some(event => event.id === eventId)) events.push({ id: eventId, name: '合成お話し会', date, venue: '合成會場', format: 'physical' });
  const index = ticketLots.length;
  ticketLots.push({
    id: id || `synthetic:ticket:${index}`, eventId, eventDate: date, dateConfidence: date ? 'confirmed' : 'unknown',
    memberId: members[memberIndex].id, part: 1, format: 'physical', activityType: 'talk',
    wonQuantity: null, ownedQuantity: quantity, attendedQuantity: null, remainingQuantity: null,
    participationStatus: 'unknown', paymentStatus: 'unknown', benefit: wins.length ? '色紙サイン' : 'お話し会',
    ticketComposition: wins, notes: '', source: { kind: 'withlive_physical', ...(batchId ? { batchId } : {}) },
    deletedAt: null, userEdits: {},
  });
}
for (const [date, counts] of schedule) counts.forEach((quantity, memberIndex) => { if (quantity) addLot(date, memberIndex, quantity); });
// Total counts stay 5,003 / 5,009 / 5,021 (all prime); an imported-date subset exercises the footnote filter.
addLot(null, 1, 17, { batchId: 'synthetic:batch' });
// Sign wins are a different unit and must stay visible when ticket quantities are hidden.
const signedLot = ticketLots.find(row => row.eventDate === '2026-03-10' && row.memberId === 'synthetic:c');
signedLot.benefit = '色紙サイン';
signedLot.ticketComposition = [{ type: '当選', quantity: 3 }];
const fixture = { members, events, ticketLots, applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: null,
  importBatches, memberStyles, todayJapan: '2026-12-11' };

const screenshots = process.env.REVIEW_SHARE_SCREENSHOT_DIR;
const hiddenPhrases = ['每日勝場', '最大落後', '至高無上', '純度', '趕場王', '歐皇'];

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
    await tab.evaluate(`(async () => {
      const idb = await import('/src/storage/indexeddb.mjs');
      const db = await idb.openTicketlyDb();
      const data = ${JSON.stringify({ members, events, ticketLots, applications: [], settings: [{ key: 'reviewMemberStyle', value: memberStyles }], importBatches })};
      await idb.transact(db, Object.keys(data), null, tx => {
        for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).put(row);
      });
      db.close(); return true;
    })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(250);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready after synthetic fixture', 300);

    const rendered = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { availablePages, PAGES } = await import('/src/ui/year-review/slides.mjs');
      const { createRace } = await import('/src/ui/year-review/race.mjs');
      const { sharePolicy, ticketText, ticketGeometryValue } = await import('/src/ui/year-review/share-policy.mjs');
      const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
      const source = ${JSON.stringify(fixture)};
      const model = buildYearReview(source, { todayJapan: source.todayJapan, memberStyles: source.memberStyles });
      const scaledSource = { ...source, ticketLots: source.ticketLots.map(row => ({ ...row, ownedQuantity: row.ownedQuantity === null ? null : row.ownedQuantity * 10 })) };
      const scaled = buildYearReview(scaledSource, { todayJapan: source.todayJapan, memberStyles: source.memberStyles });
      const inspect = svg => ({
        html: svg.outerHTML,
        text: [...svg.querySelectorAll('text')].map(node => node.textContent).join('\\n'),
        meta: [...svg.querySelectorAll('*')].flatMap(node => [...node.attributes]
          .filter(attr => /^(?:aria-|title$|data-)/.test(attr.name)).map(attr => attr.name + '=' + attr.value)).join('\\n'),
        counterNodes: svg.querySelectorAll('[data-count],[data-final]').length,
      });
      // Every page has a save button, so every page is a share output; a single signature is exported as its own card.
      const exported = candidate => availablePages(candidate);
      const summarize = (candidate, policy) => Object.fromEntries(exported(candidate, policy).map(page => [page.id,
        page.canvas ? null : inspect(page.renderExport && policy ? page.renderExport(candidate, policy, { pick: 0 }) : page.render(candidate, policy))]));
      const hidden = summarize(model, sharePolicy(false));
      const hiddenScaled = summarize(scaled, sharePolicy(false));
      const exposed = summarize(model, sharePolicy(true));
      const privateScreens = summarize(model, undefined);
      const anchors = [...new Set([
        model.totals.tickets,
        ...model.members.flatMap(member => [member.count, member.h1, member.h2]),
        ...model.days.map(day => day.count),
        ...model.campaigns.map(campaign => campaign.count),
        model.biggestDay?.count,
        model.records.longestCombo?.value,
        ...Object.values(model.parts.histogram),
      ].filter(value => Number.isSafeInteger(value) && value >= 1000 && value !== model.year))];
      const riser = [...model.members].filter(member => member.h2 - member.h1 >= Math.max(10, model.totals.tickets * 0.05))
        .sort((a, b) => (b.h2 - b.h1) - (a.h2 - a.h1))[0];
      const expectedExposure = [...new Set([
        model.totals.tickets, ...model.members.map(member => member.count), ...model.campaigns.map(campaign => campaign.count),
      ].filter(value => Number.isSafeInteger(value) && value >= 1000))];
      const soloSource = { ...source, members: [source.members[0]], ticketLots: source.ticketLots.filter(row => row.memberId === source.members[0].id) };
      const solo = buildYearReview(soloSource, { todayJapan: source.todayJapan, memberStyles: source.memberStyles });
      const soloPages = availablePages(solo).map(page => page.id);
      const soloSupreme = availablePages(solo).find(page => page.id === 'supreme').render(solo, sharePolicy(false)).outerHTML;
      const onePageUnion = [...new Set([...Object.keys(hidden), ...soloPages])];
      const pageDefinitions = PAGES.map(page => page.id);
      const renderRace = candidate => {
        const canvas = document.createElement('canvas');
        const race = createRace({ model: candidate, canvas, sharePolicy: sharePolicy(false) });
        race.drawFinal();
        const image = canvas.toDataURL();
        race.destroy();
        return image;
      };
      const raceScaleInvariant = renderRace(model) === renderRace(scaled);

      // Include a ticket total equal to the year; a raw-string search must tolerate that legal year label.
      const collision = buildYearReview({ ...source, members: [source.members[0]],
        events: [{ id: 'collision:event', name: '合成回顧', date: '2026-02-26', venue: '', format: 'physical' }],
        ticketLots: [{ ...source.ticketLots[0], id: 'collision:ticket', eventId: 'collision:event', eventDate: '2026-02-26', memberId: source.members[0].id, ownedQuantity: 2026,
          ticketComposition: [] }], importBatches: [] }, { todayJapan: source.todayJapan, memberStyles: source.memberStyles });
      const collisionPage = availablePages(collision).find(page => page.id === 'share');
      const collisionHidden = collisionPage.render(collision, sharePolicy(false));
      // The small samples total 26, which also appears in the calendar date 11/26. Their cumulative ranks match,
      // but their raw values differ, so any non-rank geometry or percentage would make their output diverge.
      const smallRows = [
        [['2026-02-26', [4, 3, 1]], ['2026-07-26', [3, 4, 2]], ['2026-11-26', [4, 3, 2]]],
        [['2026-02-26', [3, 2, 1]], ['2026-07-26', [4, 5, 2]], ['2026-11-26', [4, 3, 2]]],
      ];
      const makeSmall = (rows, prefix) => {
        const smallEvents = rows.map(([date]) => ({ id: prefix + ':event:' + date, name: '合成回顧', date, venue: '', format: 'physical' }));
        const smallLots = rows.flatMap(([date, counts]) => counts.map((quantity, index) => ({
          ...source.ticketLots[0], id: prefix + ':' + date + ':' + index, eventId: prefix + ':event:' + date, eventDate: date,
          memberId: source.members[index].id, ownedQuantity: quantity, ticketComposition: [], source: { kind: 'withlive_physical' },
        })));
        return buildYearReview({ ...source, events: smallEvents, ticketLots: smallLots, importBatches: [] },
          { todayJapan: source.todayJapan, memberStyles: source.memberStyles });
      };
      const small = makeSmall(smallRows[0], 'small:a');
      const smallAlternative = makeSmall(smallRows[1], 'small:b');
      const smallPages = availablePages(small);
      const smallShare = smallPages.find(page => page.id === 'share').render(small, sharePolicy(false));
      const smallShowdown = smallPages.find(page => page.id === 'duel').render(small, sharePolicy(false));
      const smallAlternativeShowdown = availablePages(smallAlternative).find(page => page.id === 'duel').render(smallAlternative, sharePolicy(false));
      const smallRaceImage = renderRace(small);
      const smallAlternativeRaceImage = renderRace(smallAlternative);
      const smallRaceText = ticketText(small, 26, sharePolicy(false));

      const hiddenFailures = [];
      for (const [page, content] of Object.entries(hidden).filter(([, value]) => value)) {
        const searchable = content.text + '\\n' + content.meta;
        if (content.counterNodes) hiddenFailures.push(page + ': counter metadata');
        for (const anchor of anchors) if (searchable.includes(String(anchor)) || searchable.includes(fmt(anchor))) hiddenFailures.push(page + ': ' + anchor);
        // The showdown's own row labels (每日勝場, 最大落後) are plain labels there; its numbers are proven hidden by the ×10 scan.
        for (const phrase of ${JSON.stringify(hiddenPhrases)}) if (searchable.includes(phrase) && !(page === 'showdown' && ['每日勝場', '最大落後'].includes(phrase))) hiddenFailures.push(page + ': ' + phrase);
        if (/(?:^|\\D)\\d{1,6}-\\d{1,6}(?:-\\d{1,6})+(?:\\D|$)/.test(searchable)) hiddenFailures.push(page + ': scoreboard');
      }
      const scaleMismatches = Object.keys(hidden).filter(page => hidden[page] && hiddenScaled[page]?.html !== hidden[page].html);
      const exposedText = Object.values(exposed).filter(Boolean).map(content => content.text + '\\n' + content.meta).join('\\n');
      const expectedExposureMissing = expectedExposure.filter(value => !exposedText.includes(fmt(value)));
      const privateText = Object.values(privateScreens).filter(Boolean).map(content => content.html).join('\\n');

      const checkDb = await openTicketlyDb();
      const before = await new Promise((resolve, reject) => {
        const tx = checkDb.transaction(['settings'], 'readonly'); const req = tx.objectStore('settings').getAllKeys();
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
      });
      checkDb.close();
      const localStorageKeys = Object.keys(localStorage).sort();

      return {
        totals: model.totals, memberCounts: model.members.map(member => ({ name: member.name, count: member.count, h1: member.h1, h2: member.h2 })),
        pages: Object.keys(hidden), soloPages, pageDefinitions, onePageUnion,
        anchors, expectedExposure, hiddenFailures, scaleMismatches, expectedExposureMissing,
        raceScaleInvariant, privateExact: ['5,003', '5,009', '5,021'].some(value => privateText.includes(value)),
        soloSupremeSafe: !soloSupreme.includes('純度') && !soloSupreme.includes('至高無上'),
        exposedFootnote: exposedText.includes('＊其中 17 的日期'),
        collision: { total: collision.totals.tickets, hiddenText: collisionHidden.textContent,
          coverExports: (cover => cover.render(collision, sharePolicy(false)).outerHTML === cover.render({ ...collision, totals: { ...collision.totals, tickets: collision.totals.tickets + 7 } }, sharePolicy(false)).outerHTML)(PAGES.find(page => page.id === 'cover')),
          counters: collisionHidden.querySelectorAll('[data-count],[data-final]').length },
        small: { total: small.totals.tickets, ratio: smallRaceText, shareText: smallShare.textContent, showdownText: smallShowdown.textContent,
          showdownSame: smallShowdown.outerHTML === smallAlternativeShowdown.outerHTML,
          raceGeometryEqual: smallRaceImage === smallAlternativeRaceImage, pageIds: smallPages.map(page => page.id) },
        bans: ${JSON.stringify(hiddenPhrases)},
        before, localStorageKeys,
        footnoteTicketValue: model.coverage.importedDateTickets,
        memberTicketValues: model.members.map(member => member.count),
      };
    })()`);

    assert.deepEqual(rendered.pageDefinitions, ['cover', 'campaigns', 'runner', 'people', 'parts', 'inpart', 'combo', 'solo', 'race', 'supreme', 'showdown', 'duel', 'change', 'newface', 'lastday', 'signs', 'qa', 'best', 'share', 'months', 'nextyear']);
    assert.ok(rendered.pages.includes('duel') && !rendered.pages.includes('supreme'), 'three-person year gets the duel card');
    assert.ok(rendered.soloPages.includes('supreme') && !rendered.soloPages.includes('duel'), 'one-person year gets solo page only');
    for (const id of ['cover', 'campaigns', 'race', 'supreme', 'duel', 'share']) assert.ok(rendered.onePageUnion.includes(id), `${id} is reachable`);
    assert.equal(rendered.totals.tickets, 15033);
    assert.deepEqual(rendered.memberCounts.map(item => item.count).sort((a, b) => a - b), [5003, 5009, 5021]);
    assert.equal(rendered.footnoteTicketValue, 17);
    assert.equal(rendered.raceScaleInvariant, true, 'hidden race canvas is pixel-identical when ticket quantities scale by 10');

    assert.deepEqual(rendered.hiddenFailures, [], 'all share SVG text and metadata are free of ticket anchors and hostile wording');
    assert.deepEqual(rendered.scaleMismatches, [], 'hidden SVGs remain byte-identical when ticket quantities scale by 10');
    assert.deepEqual(rendered.expectedExposureMissing, [], 'visible share output includes every rendered exact ticket count');
    assert.equal(rendered.exposedFootnote, true, 'exposed share shows the imported-date count footnote');
    assert.equal(rendered.privateExact, true, 'private screen rendering keeps exact counts');
    assert.equal(rendered.soloSupremeSafe, true, 'solo share keeps warm wording');

    assert.equal(rendered.collision.total, 2026);
    assert.ok(rendered.collision.hiddenText.includes('2026'), 'collision fixture retains the legitimate year label');
    assert.equal(rendered.collision.coverExports, true, 'the cover is saved too, and its hidden version does not depend on the total');
    assert.equal(rendered.collision.counters, 0, 'year collision does not restore counter metadata');
    assert.equal(rendered.small.total, 26);
    assert.equal(rendered.small.ratio, '', 'small share sample emits no percentage');
    assert.ok(rendered.small.showdownText.includes('11/26'), 'small sample still retains the calendar date that collides with its count');
    assert.ok(!rendered.small.shareText.includes('%') && !rendered.small.showdownText.includes('%'), 'small share sample has no percentage anywhere');
    assert.equal(rendered.small.showdownSame, true, 'small-sample showdown uses only fixed rank geometry');
    assert.equal(rendered.small.raceGeometryEqual, true, 'small-sample race bars use only fixed rank geometry');

    // Test the user-facing session switch and screenshot on a 390 px share page.
    await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr .yr-frame')", 'review opens', 100);
    for (let i = 0; i < 20 && (await tab.evaluate("document.querySelector('.yr').dataset.page")) !== 'share'; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
    await tab.waitFor("document.querySelector('.yr').dataset.page === 'share'", 'share page reached', 100);
    await sleep(1300);
    const mobileState = await tab.evaluate(`(() => {
      const control = document.querySelector('.yr-toolbar .yr-share-control');
      const box = control?.getBoundingClientRect();
      return { page: document.querySelector('.yr').dataset.page, checked: document.querySelector('.yr-share-hide')?.checked,
        label: control?.textContent, state: control?.querySelector('.yr-share-state')?.textContent,
        visible: Boolean(box && box.width && box.height && box.top >= 0 && box.bottom <= innerHeight),
        scrollHeight: document.documentElement.scrollHeight, height: innerHeight,
        preview: document.querySelector('.yr svg')?.textContent || '' };
    })()`);
    assert.equal(mobileState.page, 'share');
    assert.equal(mobileState.checked, true, 'new session defaults to hidden');
    assert.ok(mobileState.visible, `hide switch is on screen at 390px: ${JSON.stringify(mobileState)}`);
    assert.ok(mobileState.label.includes('分享時隱藏張數') && mobileState.state === '張數已隱藏');
    assert.ok(!mobileState.preview.includes('15,033') && mobileState.preview.includes('%'), 'share preview opens with ratios and no raw total');
    if (screenshots) {
      fs.mkdirSync(screenshots, { recursive: true });
      const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshots, 'share-hidden-mobile.png'), Buffer.from(shot.data, 'base64'));
    }

    const baseline = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const tx = db.transaction(['settings'], 'readonly'); const req = tx.objectStore('settings').getAllKeys();
      const keys = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }); db.close();
      return { keys, local: Object.keys(localStorage).sort() }; })()`);
    await tab.evaluate("(() => { const input = document.querySelector('.yr-share-hide'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    assert.ok(await tab.evaluate("document.querySelector('.yr-share-state').textContent === '取消勾選會公開枚數' && document.querySelector('.yr-share-warning')"), 'exposed mode warns before publishing counts');
    await tab.waitFor("document.querySelector('.yr svg').textContent.includes('15,033')", 'exposed share preview count settles', 30);
    assert.ok(await tab.evaluate("document.querySelector('.yr svg').textContent.includes('5,003') && document.querySelector('.yr svg').textContent.includes('15,033')"), 'share preview exposes exact total and member counts');
    if (screenshots) {
      const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshots, 'share-exposed-mobile.png'), Buffer.from(shot.data, 'base64'));
    }
    await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); true");
    assert.equal(await tab.evaluate("document.querySelector('.yr-share-hide').checked"), false, 'session state persists through page navigation');
    await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
    await tab.evaluate("(() => { const input = document.querySelector('.yr-share-hide'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    assert.ok(await tab.evaluate("document.querySelector('.yr svg').textContent.includes('15,033') === false && document.querySelector('.yr svg').textContent.includes('%')"), 'toggle back restores ratio preview');
    const after = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const tx = db.transaction(['settings'], 'readonly'); const req = tx.objectStore('settings').getAllKeys();
      const keys = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }); db.close();
      return { keys, local: Object.keys(localStorage).sort() }; })()`);
    assert.deepEqual(after, baseline, 'the session switch adds no IndexedDB or localStorage persistence');

    // Navigate back to race, interrupt a hidden-policy recording with an opt-in change, and verify it is discarded.
    for (let i = 0; i < 20 && (await tab.evaluate("document.querySelector('.yr').dataset.page")) !== 'race'; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); true");
    await tab.waitFor("document.querySelector('.yr').dataset.page === 'race'", 'race page reached', 100);
    await tab.evaluate("(() => { const input = document.querySelector('.yr-share-hide'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('.yr-play')?.click(); return true; })()");
    await tab.waitFor("document.querySelector('.yr-video')", 'video button available', 100);
    const hasVideo = await tab.evaluate("Boolean(document.querySelector('.yr-video'))");
    assert.equal(hasVideo, true, 'synthetic Chromium supports a race video');
    await tab.evaluate("document.querySelector('.yr-video').click(); true");
    await sleep(350);
    await tab.evaluate("(() => { const input = document.querySelector('.yr-share-hide'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    await tab.waitFor("document.querySelector('.yr-status').textContent.includes('分享設定有變')", 'policy-changing recording discarded', 200);
    assert.equal(await tab.evaluate("document.querySelector('.yr-video').textContent"), '下載影片', 'stale hidden video is not offered after the policy changes');

    // Record a fresh synthetic hidden-policy race while spying on every canvas label.
    const video = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { createRace } = await import('/src/ui/year-review/race.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const model = buildYearReview(${JSON.stringify(fixture)}, { todayJapan: '2026-12-11', memberStyles: ${JSON.stringify(memberStyles)} });
      const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d'); const labels = [];
      const native = ctx.fillText.bind(ctx); ctx.fillText = (value, ...args) => { labels.push(String(value)); return native(value, ...args); };
      const race = createRace({ model, canvas, sharePolicy: sharePolicy(false) });
      const blob = await race.record(); race.destroy();
      return { bytes: blob?.size || 0, mime: blob?.type || '', labels: [...new Set(labels)] };
    })()`);
    assert.match(video.mime, /^video\//);
    assert.ok(video.bytes > 50_000, `synthetic share video has content (${video.bytes} bytes)`);
    const raceLabels = video.labels.join('\n');
    for (const value of rendered.memberTicketValues) assert.ok(!raceLabels.includes(Number(value).toLocaleString('ja-JP')), `hidden race canvas does not draw ${value}`);
    for (const phrase of rendered.bans) assert.ok(!raceLabels.includes(phrase), `hidden race canvas excludes ${phrase}`);
    assert.ok(raceLabels.includes('我的路線轉向') || raceLabels.includes('今年，我常去'), 'recorded canvas includes warm route wording');

    await tab.evaluate("document.querySelector('.yr-close').click(); true");
    await tab.waitFor("!document.querySelector('.yr')", 'review closes', 50);
    await tab.evaluate("document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr .yr-frame')", 'review reopens', 100);
    for (let i = 0; i < 20 && (await tab.evaluate("document.querySelector('.yr').dataset.page")) !== 'share'; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
    assert.equal(await tab.evaluate("document.querySelector('.yr-share-hide').checked"), true, 'closing and reopening resets the session to hidden');
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', pageUnion: rendered.onePageUnion.length, hiddenPages: rendered.pages.length,
      anchors: rendered.anchors.length, mobileSwitchVisible: mobileState.visible, videoBytes: video.bytes,
      screenshotFiles: screenshots ? ['share-hidden-mobile.png', 'share-exposed-mobile.png'] : [] }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
