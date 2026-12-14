'use strict';
// New exports (race video opening, duel card, はじめまして, treasure, Q&A, ベスト3, share-card options) and the layout
// fixes, in real Chromium at 390×844. Synthetic personas only. Optional output: REVIEW_CARDS_DIR (card PNGs and
// 390×844 screenshots of every page for the light / medium / heavy personas).
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');

const outDir = process.env.REVIEW_CARDS_DIR;
if (outDir) fs.mkdirSync(outDir, { recursive: true });
const persona = id => PERSONAS.find(item => item.id === id);

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

    // ---- model-level checks, medium persona (has history, newcomers, two signatures, extra-draw wins) ----------------
    const medium = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { availablePages, renderTreasure, qaItems } = await import('/src/ui/year-review/slides.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const { attachPhotos } = await import('/src/ui/year-review/photos.mjs');
      const model = buildYearReview(${JSON.stringify(persona('20-medium').data())}, { todayJapan: '2026-12-11' });
      await attachPhotos(model.members);
      const pages = availablePages(model);
      const byId = id => pages.find(page => page.id === id);
      const text = svg => [...svg.querySelectorAll('text')].map(node => node.textContent).join(' | ');
      const hidden = sharePolicy(false);
      const shown = sharePolicy(true);

      // はじめまして: history exists, so the wording is "new this year"; month comes from the first dated visit.
      const newface = text(byId('newface').render(model, hidden));
      // Share card options.
      const share = byId('share');
      model.shareCard = { quote: '', typeChoice: 'auto', showDraws: true, quip: 'off' };
      const defaults = text(share.render(model, hidden));
      model.shareCard = { ...model.shareCard, showDraws: false };
      const noDraws = text(share.render(model, hidden));
      model.shareCard = { ...model.shareCard, showDraws: true, quip: 'legs' };
      const legs = text(share.render(model, hidden));
      model.shareCard = { ...model.shareCard, quip: 'dry' };
      const dryAsked = text(share.render(model, hidden));
      // Treasure: one signature per card, names the kind, never a wall.
      const treasure = [0, 1].map(pick => text(renderTreasure(model, hidden, { pick })));
      return {
        dryAvailable: model.draws.longestDrySlots >= 3, total: model.totals.tickets, champion: model.members[0].name, count: model.members[0].count, wins: model.draws.wins,
        pageIds: pages.map(page => page.id), newface, defaults, noDraws, legs, dryAsked, treasure,
        qa: { hidden: qaItems(model, hidden).map(item => item.q + item.a), shown: qaItems(model, shown).map(item => item.q + item.a) },
      };
    })()`);
    assert.equal(medium.total, 95);
    assert.ok(medium.newface.includes('今年新認識的人') && medium.newface.includes('8 月') && medium.newface.includes('10 月'), 'history exists: "new this year", with first months');
    assert.ok(medium.defaults.includes(`額外抽選中選 ${medium.wins} 次`), 'extra-draw wins show by default (small text)');
    assert.ok(!medium.noDraws.includes('額外抽選中選'), 'the player can turn the wins line off');
    assert.ok(!medium.defaults.includes('我的腿') && !medium.defaults.includes('練習耐心'), 'no self-deprecating line unless chosen');
    assert.ok(!medium.legs.includes('練習耐心'), 'one quip at most');
    assert.ok(medium.legs.includes('今年最忙的是我的腿。') || !medium.pageIds.includes('parts'), 'the legs line needs the running records');
    assert.equal(medium.dryAsked.includes('練習耐心'), medium.dryAvailable, 'the dry line appears only when chosen and 3+ draw parts in a row missed');
    assert.ok(medium.treasure[0].includes('我的簽名') && medium.treasure[0].includes('サイン') && medium.treasure[0] !== medium.treasure[1], 'a treasure card is one signature');
    assert.ok(medium.treasure.every(value => !/張/.test(value)), 'no 張 on the treasure card');
    assert.ok(medium.pageIds.includes('qa') && medium.pageIds.includes('best'), 'Q&A and ベスト3 are available');
    assert.ok(medium.qa.hidden.length >= 4 && medium.qa.hidden.length <= 5, 'Q&A has 4–5 questions');
    assert.ok(medium.qa.hidden.some(value => /佔全年 \d+%/.test(value)), 'hidden Q&A may carry one whole-percent');
    assert.ok(!medium.qa.hidden.join('').includes(String(medium.count)) || medium.count < 30, 'hidden Q&A has no personal count');
    assert.ok(medium.qa.shown.some(value => value.includes(`${medium.champion}・${medium.count}`)), 'shown Q&A carries the count');
    // ---- #012 the record pages name their people; #013 signature rows say how many were won --------------------------
    for (const id of ['20-medium', '08-heavy', '15-longText']) {
      const facts = await tab.evaluate(`(async () => {
        const { buildYearReview } = await import('/src/services/year-review/build.mjs');
        const { availablePages } = await import('/src/ui/year-review/slides.mjs');
        const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
        const model = buildYearReview(${JSON.stringify(persona(id).data())}, { todayJapan: '2026-12-11' });
        const name = memberId => model.members.find(member => member.id === memberId)?.name;
        const pageText = (pageId, policy) => { const page = availablePages(model).find(item => item.id === pageId); return page ? [...page.render(model, policy).querySelectorAll('text')].map(node => node.textContent).join(' | ') : null; };
        const many = (ids, policy) => { const parts = ids.map(pageId => pageText(pageId, policy)); return parts.some(Boolean) ? parts.filter(Boolean).join(' | ') : null; };
        const single = (pageId, policy) => pageText(pageId, policy);
        const r = model.records;
        const sameDay = (r.longestCombo?.peers || []).filter(peer => peer.date === r.longestCombo.date);
        return {
          pages: Object.fromEntries(['runner', 'people', 'parts', 'inpart', 'combo', 'solo'].map(pageId => [pageId, { hidden: single(pageId, sharePolicy(false)), shown: single(pageId, undefined) }])),
          peopleDay: r.mostPeople ? r.mostPeople.memberIds.map(name) : [],
          inPart: r.mostPeopleInPart ? r.mostPeopleInPart.memberIds.map(name) : [],
          holders: r.mostPartsOnePerson ? r.mostPartsOnePerson.holders.map(holder => name(holder.memberId)) : [],
          comboPool: r.longestCombo?.value >= 3 ? (sameDay.length ? sameDay : (r.longestCombo.peers || [])).map(peer => name(peer.memberId)) : [],
          partCount: r.mostParts?.parts.length || 0,
        };
      })()`);
      for (const label of ['hidden', 'shown']) {
        const pick = pageId => facts.pages[pageId][label]?.replace(/ \| /g, '') ?? null;   // a name may wrap over two lines
        if (pick('people')) for (const person of facts.peopleDay) assert.ok(pick('people').includes(person), `${id} 一日最多人 (${label}) lists ${person}`);
        if (pick('parts')) assert.ok(/第 [\d～・]+ 部/.test(pick('parts')), `${id} 一日最多部 (${label}) lists parts`);
        if (pick('inpart')) for (const person of facts.inPart) assert.ok(pick('inpart').includes(person), `${id} 同部最多人 (${label}) lists ${person}`);
        if (pick('solo')) for (const person of facts.holders) assert.ok(pick('solo').includes(person), `${id} 同一人一日最多部 (${label}) lists ${person}`);
        if (pick('solo')) assert.ok(/共 \d+ 部/.test(pick('solo')), `${id} 同一人一日最多部 (${label}) writes 共幾部`);
        if (pick('combo') && facts.comboPool.length) for (const person of facts.comboPool) assert.ok(pick('combo').includes(person), `${id} 同部單人最多 (${label}) mentions ${person}`);
        for (const [pageId, value] of Object.entries(facts.pages)) {
          const body = value[label];
          if (!body) continue;
          assert.ok(!/（第 /.test(body), `${id} ${pageId} (${label}): no part annotation after a name`);
          assert.ok(body.replace(/ \| /g, '').length <= 330, `${id} ${pageId} (${label}): an essence page, not a wall of text (${body.length} chars)`);
        }
      }
    }
    const signRows = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { availablePages, renderTreasure, treasureChoices } = await import('/src/ui/year-review/slides.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const model = buildYearReview(${JSON.stringify(persona('08-heavy').data())}, { todayJapan: '2026-12-11' });
      const page = availablePages(model).find(item => item.id === 'signs');
      const texts = [...page.render(model, sharePolicy(false)).querySelectorAll('text')].map(node => node.textContent);
      return { texts, entries: model.signs.length, total: model.signs.reduce((sum, sign) => sum + sign.count, 0),
        card: [...renderTreasure(model, sharePolicy(false), { pick: 0 }).querySelectorAll('text')].map(node => node.textContent).join(' | '),
        choices: treasureChoices(model) };
    })()`);
    const winTexts = signRows.texts.filter(value => /^中選 ×\d+$/.test(value));
    assert.ok(winTexts.length >= 1 && winTexts.every(value => /×\d+/.test(value)), 'every signature row writes its win count (×1 too)');
    assert.ok(signRows.texts.every(value => !/\d+月\d+日|\d+\/\d+|サイン|私物|色紙/.test(value)), 'the signature list has no date and no kind: face, name, 中選 ×N only');
    assert.ok(/中選 ×\d+/.test(signRows.card) && /\d+月\d+日/.test(signRows.card), 'the keepsake card says how many were won and the date as 月 日');
    assert.ok(signRows.choices.every(value => /^[^・]+・中選 ×\d+$/.test(value)), 'the picker is 人名・中選 ×N and nothing else');

    // ---- real app at 390×844: every export page has the hide switch on screen, the cover has none --------------------
    for (const id of ['01-light', '20-medium', '08-heavy']) {
      await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await tab.evaluate(`(async () => {
        const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
        const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
        const db = await openTicketlyDb();
        await openYearReview({ db, snapshot: ${JSON.stringify(persona(id).data())}, regenerate: true, onClose: closeYearReview });
        window.__blobs = []; const original = URL.createObjectURL.bind(URL); URL.createObjectURL = blob => { window.__blobs.push(blob); return original(blob); };
        return true;
      })()`);
      await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-frame')", `${id} opens`, 200);
      const coverControls = await tab.evaluate("({ save: Boolean(document.querySelector('.yr-save')), hide: Boolean(document.querySelector('.yr-share-hide')), toShare: Boolean(document.querySelector('.yr-to-share')) })");
      assert.deepEqual(coverControls, { save: true, hide: true, toShare: true }, `${id}: the cover can be saved, has the way to the share card and the global hide switch`);
      const seen = [];
      let controlArea = null;
      const settingsByPage = {};
      for (let i = 0; i < 20; i += 1) {
        const page = await tab.evaluate("document.querySelector('.yr').dataset.page");
        seen.push(page);
        await sleep(120);
        if (page === 'signs') await tab.evaluate("(() => { const pick = document.querySelector('.yr-sign-pick'); if (pick.options.length > 1) { pick.value = '1'; pick.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()");
        const state = await tab.evaluate(`(() => {
          const control = document.querySelector('.yr-share-control'); const box = control?.getBoundingClientRect();
          const save = document.querySelector('.yr-save'); const toolbar = document.querySelector('.yr-toolbar').getBoundingClientRect();
          const frame = document.querySelector('.yr .yr-stage svg, .yr .yr-stage canvas')?.getBoundingClientRect();
          const stage = document.querySelector('.yr-stage'); const composer = document.querySelector('.yr-share-composer, .yr-month-composer')?.getBoundingClientRect();
          const measure = node => { const r = node.getBoundingClientRect(); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, left: r.left, right: r.right, top: r.top }; };
          const prevBox = measure(document.querySelector('.yr-nav-row').firstElementChild); const nextBox = measure(document.querySelector('.yr-nav-row').lastElementChild);
          const bar = document.querySelector('.yr-toolbar').getBoundingClientRect();
          const controls = [...document.querySelectorAll('.yr-action-row button')].map(node => measure(node));
          const layout = { settingsBox: measure(document.querySelector('.yr-settings')), prevBox, nextBox, barHeight: Math.round(bar.height), barBottom: Math.round(bar.bottom), left: bar.left, right: bar.right,
            actionHeights: controls.map(item => item.h), actionTops: controls.map(item => Math.round(item.top)), navTop: Math.round(document.querySelector('.yr-nav-row').getBoundingClientRect().top),
            smallest: Math.min(prevBox.w, prevBox.h, ...controls.flatMap(item => [item.w, item.h])) };
          return { layout, save: Boolean(save), disabled: Boolean(save?.disabled), hide: Boolean(control),
            switchVisible: Boolean(box && box.width > 0 && box.top >= 0 && box.bottom <= innerHeight),
            toolbarVisible: toolbar.bottom <= innerHeight + 1 && toolbar.top >= 0,
            frameInside: !frame || (frame.left >= -1 && frame.right <= innerWidth + 1),
            composerInside: !composer || (composer.bottom <= innerHeight + 1 && composer.left >= 0 && composer.right <= innerWidth + 1),
            stageFits: stage.scrollHeight <= stage.clientHeight + 2, scrollbar: document.documentElement.scrollHeight > innerHeight + 1 };
        })()`);
        // #014 one fixed control area: ‹ and › identical and mirrored, equal-height buttons ≥44px, no page changes its size.
        const lay = state.layout;
        assert.deepEqual([lay.prevBox.w, lay.prevBox.h], [lay.nextBox.w, lay.nextBox.h], `${id} ${page}: ‹ and › are the same size`);
        assert.ok(Math.abs((lay.prevBox.left - lay.left) - (lay.right - lay.nextBox.right)) <= 1.5, `${id} ${page}: ‹ and › mirror each other`);
        assert.ok(new Set(lay.actionHeights).size === 1 && lay.actionHeights[0] >= 44, `${id} ${page}: action buttons share one height ≥44 (${lay.actionHeights})`);
        assert.ok(new Set(lay.actionTops).size === 1, `${id} ${page}: action buttons sit on one row`);
        assert.ok(lay.smallest >= 44, `${id} ${page}: every touch target is at least 44px`);
        assert.ok(lay.settingsBox.h === 48 && lay.settingsBox.w <= 160, `${id} ${page}: 設定 is one standard button, never a banner (${lay.settingsBox.w}×${lay.settingsBox.h})`);
        settingsByPage[page] = lay.settingsBox.w;
                controlArea ||= { barHeight: lay.barHeight, navTop: lay.navTop };
        assert.deepEqual({ barHeight: lay.barHeight, navTop: lay.navTop }, controlArea, `${id} ${page}: the control area does not move or resize between pages`);
        assert.equal(state.save, true, `${id} ${page}: every page has a save button (#028)`);
        assert.equal(state.hide, true, `${id} ${page}: the global hide-counts switch is on every page`);
        assert.ok(state.switchVisible, `${id} ${page}: the switch is on the first screen`);
        assert.ok(state.toolbarVisible && state.frameInside && state.composerInside && !state.scrollbar, `${id} ${page}: nothing leaves the 390×844 screen ${JSON.stringify(state)}`);
        if (outDir) {
          const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(outDir, `${id}-${String(i + 1).padStart(2, '0')}-${page}-390.png`), Buffer.from(shot.data, 'base64'));
        }
        if (page === 'months') break;
        await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
        await tab.waitFor(`document.querySelector('.yr').dataset.page !== '${page}'`, `${id} leaves ${page}`, 60);
      }
      if (settingsByPage.cover && settingsByPage.runner) assert.equal(settingsByPage.runner, settingsByPage.cover, `${id}: the 設定 button is the same size on the cover and on a site-only page`);
      assert.equal(seen.at(-1), 'months', `${id}: walked to the 12 格 card`);
      assert.ok(!seen.some(page => ['biggest', 'glamour', 'luck', 'persona'].includes(page)), `${id}: cut pages never appear`);

      // Share card: the wins checkbox and quip select are present when the data allows, and they redraw at once.
      await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); true");
      await tab.waitFor("document.querySelector('.yr').dataset.page === 'share'", `${id} back at the share card`, 60);
      const options = await tab.evaluate(`(() => ({ draws: document.querySelector('.yr-share-draws') && !document.querySelector('.yr-share-draws').closest('label').hidden,
        quips: [...document.querySelectorAll('.yr-share-quip option')].map(option => option.value),
        text: document.querySelector('.yr-share-frame').textContent }))()`);
      if (id === '20-medium') {
        assert.equal(options.draws, true);
        assert.ok(options.text.includes('額外抽選中選 2 次'));
        await tab.evaluate("(() => { const box = document.querySelector('.yr-share-draws'); box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
        assert.ok(!(await tab.evaluate("document.querySelector('.yr-share-frame').textContent")).includes('額外抽選中選'), 'unticking redraws at once');
      }
      if (id === '01-light') assert.equal(options.draws, false, 'no wins, no wins line to toggle');
      if (id === '08-heavy') {
        assert.ok(options.quips.includes('legs'), 'a heavy runner is offered the legs line');
        await tab.evaluate("(() => { const quip = document.querySelector('.yr-share-quip'); quip.value = 'legs'; quip.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
        assert.ok((await tab.evaluate("document.querySelector('.yr-share-frame').textContent")).includes('今年最忙的是我的腿。'));
        assert.equal(await tab.evaluate("document.querySelectorAll('.yr-share-frame [data-share-quote]').length"), 0);
      }
      await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");
      await tab.waitFor("!document.querySelector('.yr')", `${id} closes`, 50);
    }

    // ---- #014 desktop width: the same control layout, nothing out of line ---------------------------------------------------
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await tab.evaluate(`(async () => {
      const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
      const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
      const db = await openTicketlyDb();
      await openYearReview({ db, snapshot: ${JSON.stringify(persona('20-medium').data())}, regenerate: true, onClose: closeYearReview });
      return true;
    })()`);
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-nav-row')", 'desktop player', 200);
    let desktopArea = null;
    for (let i = 0; i < 4; i += 1) {
      const m = await tab.evaluate(`(() => {
        const nav = document.querySelector('.yr-nav-row'); const bar = document.querySelector('.yr-toolbar').getBoundingClientRect();
        const prev = nav.firstElementChild.getBoundingClientRect(); const next = nav.lastElementChild.getBoundingClientRect();
        const heights = [...document.querySelectorAll('.yr-action-row button')].map(node => Math.round(node.getBoundingClientRect().height));
        return { same: prev.width === next.width && prev.height === next.height, mirror: Math.abs((prev.left - bar.left) - (bar.right - next.right)) <= 1.5,
          heights, barHeight: Math.round(bar.height), inside: bar.right <= innerWidth && bar.left >= 0, page: document.querySelector('.yr').dataset.page };
      })()`);
      assert.ok(m.same && m.mirror && m.inside && new Set(m.heights).size === 1 && m.heights[0] >= 44, `desktop ${m.page}: aligned controls ${JSON.stringify(m)}`);
      desktopArea ||= m.barHeight;
      assert.equal(m.barHeight, desktopArea, `desktop ${m.page}: the control area keeps its height`);
      await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
      await sleep(150);
    }
    await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

    // ---- 12 格: zh hides the tag menu, ja shows it; an empty month is a ring, not a glyph; candidates exist ---------------
    await tab.evaluate(`(async () => {
      const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
      const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
      const db = await openTicketlyDb();
      await openYearReview({ db, snapshot: ${JSON.stringify(persona('20-medium').data())}, regenerate: true, initialPageId: 'months', onClose: closeYearReview });
      return true;
    })()`);
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'months'", '12 格 opens', 200);
    const grid = await tab.evaluate(`(() => {
      const visible = node => Boolean(node) && getComputedStyle(node).display !== 'none' && node.getBoundingClientRect().width > 0;
      const tag = document.querySelector('.yr-month-tag-field'); const language = document.querySelector('.yr-month-language');
      const zh = { tag: visible(tag), newTag: visible(document.querySelector('.yr-month-new-tag')) };
      language.value = 'ja'; language.dispatchEvent(new Event('change', { bubbles: true }));
      const ja = { tag: visible(tag), newTag: visible(document.querySelector('.yr-month-new-tag')) };
      language.value = 'zh'; language.dispatchEvent(new Event('change', { bubbles: true }));
      const svg = document.querySelector('.yr-month-frame');
      return { zh, ja, rings: svg.querySelectorAll('[data-empty-mark="ring"]').length, dots: [...svg.querySelectorAll('text')].filter(node => node.textContent === '·').length,
        lists: [...document.querySelectorAll('.yr-month-note')].filter(input => input.getAttribute('list')).length,
        options: [...document.querySelectorAll('datalist option')].map(option => option.value) };
    })()`);
    assert.deepEqual(grid.zh, { tag: false, newTag: false }, 'Chinese posts show no year-tag menu');
    assert.deepEqual(grid.ja, { tag: true, newTag: true }, 'Japanese posts show it');
    assert.ok(grid.rings >= 1 && grid.dots === 0, 'empty months use a drawn ring, never a font glyph');
    assert.ok(grid.lists >= 3 && grid.options.length >= 6, 'months with visits offer note candidates');
    assert.ok(grid.options.every(value => !/張|部/.test(value)), 'candidates carry days and people only, no tickets or parts');
    assert.ok(grid.options.some(value => /^這個月出門 \d+ 天$/.test(value)));
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', output: outDir || null }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
