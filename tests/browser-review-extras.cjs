'use strict';
// #020 the social pack: invitation line, 給明年的我, 心中第一名場次, keyword, four closing-line modes, closing sentence,
// 今年的最後一面, 12 格 rotation. Real Chromium + IndexedDB; synthetic personas only. Optional output: REVIEW_EXTRAS_DIR.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');

const persona = id => PERSONAS.find(item => item.id === id).data();
const outDir = process.env.REVIEW_EXTRAS_DIR;
if (outDir) fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const shot = async name => { if (!outDir) return; const r = await tab.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(outDir, name), Buffer.from(r.data, 'base64')); };
    const open = async (id = '20-medium') => {
      await tab.evaluate(`(async () => {
        const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
        const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
        const db = await openTicketlyDb();
        await openYearReview({ db, snapshot: ${JSON.stringify(persona(id))}, regenerate: false, onClose: closeYearReview });
        return true;
      })()`);
      await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-frame')", 'player opens', 200);
    };
    const close = async () => { await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true"); await tab.waitFor("!document.querySelector('.yr')", 'closed', 60); };
    const pageId = () => tab.evaluate("document.querySelector('.yr').dataset.page");
    const goTo = async id => {
      for (let i = 0; i < 30 && (await pageId()) !== id; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
      for (let i = 0; i < 30 && (await pageId()) !== id; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); true");
      await sleep(200);
      assert.equal(await pageId(), id, `reached ${id}`);
    };
    const svgText = () => tab.evaluate("[...document.querySelector('.yr-stage svg').querySelectorAll('text')].map(node => node.textContent).join('|')");
    const dots = () => tab.evaluate("document.querySelectorAll('.yr-dot').length");
    const setting = async (selector, value) => {
      await tab.evaluate(`(() => { const panel = document.querySelector('.yr > .yr-panel:not(.yr-picker)'); if (panel.hidden) document.querySelector('.yr-settings').click();
        const node = document.querySelector(${JSON.stringify(selector)}); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`);
      await sleep(350);
    };
    const closeSettings = () => tab.evaluate("document.querySelector('.yr > .yr-panel:not(.yr-picker) .yr-panel-close').click(); true");

    await open();
    const pagesBefore = await dots();
    assert.equal(await tab.evaluate("[...document.querySelectorAll('.yr-dot')].length"), pagesBefore);

    // ---- keyword (cover + share card) ----------------------------------------------------------------------------------------
    assert.ok(!(await svgText()).includes('今年的關鍵字'), 'no keyword, no line, no gap');
    await setting('.yr-extra-keyword', '推し活');
    assert.ok((await svgText()).includes('今年的關鍵字：推し活'), 'the keyword shows on the cover, word for word');
    await shot('keyword-cover.png');

    // ---- 給明年的我: appears only when written, is last, exact text, saved ---------------------------------------------------
    await setting('.yr-extra-nextyear', '明年也想好好笑著回家');
    assert.equal(await dots(), pagesBefore + 1, 'writing a sentence adds one page');
    assert.equal(await pageId(), 'cover', 'the page you were on stays');
    await closeSettings();
    await goTo('nextyear');
    const nextText = await svgText();
    assert.ok(nextText.includes('明年也想好好笑著回家') && nextText.includes('給明年的我') && nextText.includes('今年的你，辛苦了。'), 'the sentence is shown as written, with the closing line');
    assert.equal(await tab.evaluate("document.querySelector('.yr-dot:last-child').classList.contains('yr-dot-done')"), true, 'it is the last page');
    assert.ok(await tab.evaluate("Boolean(document.querySelector('.yr-save'))"), 'it can be saved as an image');
    await shot('nextyear-written.png');
    // The 12 格 card is no longer last, so it has no closing line of its own.
    await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); true");
    await sleep(200);
    assert.equal(await pageId(), 'months');
    assert.ok(!(await svgText()).includes('今年的你，辛苦了。'), 'with 給明年的我 present the closing line is on that page only');

    // ---- favourite session -------------------------------------------------------------------------------------------------
    await goTo('share');
    assert.ok(!(await svgText()).includes('最想再去一次'), 'nothing picked: nothing shown');
    await setting('.yr-extra-favorite', '1');
    const favText = await svgText();
    assert.ok(/最想再去一次：\d+月\d+日/.test(favText.replace(/\|/g, '')), 'the picked session is on the share card');
    assert.ok(favText.includes('今年的關鍵字：推し活'), 'the keyword is on the share card too');
    await shot('share-favorite-keyword.png');
    await closeSettings();

    // ---- it all survives closing and reopening --------------------------------------------------------------------------------
    await close();
    await open();
    assert.equal(await dots(), pagesBefore + 1, 'the written page is still there after reopening');
    assert.ok((await svgText()).includes('今年的關鍵字：推し活'), 'the keyword is still on the cover');
    const saved = await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const request = db.transaction(['settings'], 'readonly').objectStore('settings').get('reviewSaved:2026');
      const value = await new Promise(resolve => { request.onsuccess = () => resolve(request.result?.value); }); db.close();
      return { version: value.version, extras: value.model.extras }; })()`);
    assert.equal(saved.version, 5, 'the save version is unchanged');
    assert.equal(saved.extras.nextYear, '明年也想好好笑著回家');
    assert.ok(saved.extras.favorite?.date, 'the picked session is saved');

    // ---- the four closing-line modes ------------------------------------------------------------------------------------------
    await goTo('showdown');
    const modeText = async mode => { await tab.evaluate(`(() => { const select = document.querySelector('.yr-outro-mode'); select.value = ${JSON.stringify(mode)}; select.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await sleep(250); return svgText(); };
    const auto = await modeText('auto');
    assert.ok(/今年(沒有修羅場|的修羅場，)/.test(auto), 'auto: the page sentence');
    await shot('outro-auto.png');
    assert.ok((await modeText('wry')).includes('今年的我，腳程比行事曆還快。'), 'wry: the self-deprecating sentence');
    await shot('outro-wry.png');
    const emptyCustom = await modeText('custom');
    assert.ok(/今年(沒有修羅場|的修羅場，)/.test(emptyCustom), 'custom with nothing written falls back to the page sentence');
    await setting('.yr-extra-outro', '今年也辛苦自己了');
    await closeSettings();
    assert.ok((await svgText()).includes('今年也辛苦自己了'), 'custom: the player\'s own sentence');
    await shot('outro-custom.png');
    const off = await modeText('off');
    assert.ok(!off.includes('今年也辛苦自己了') && !/今年(沒有修羅場|的修羅場，)/.test(off) && !off.includes('腳程比行事曆'), 'off: no closing line');
    await shot('outro-off.png');
    assert.equal(await pageId(), 'showdown', 'changing the mode does not move the page');

    // ---- the invitation line --------------------------------------------------------------------------------------------------
    await goTo('months');
    const post = () => tab.evaluate("document.querySelector('.yr-month-post').value");
    assert.ok((await post()).includes('你的今年冠軍是誰？'), 'the Chinese post ends with the invitation (on by default)');
    assert.ok((await post()).trim().endsWith('你的今年冠軍是誰？') && !/#/.test(await post()), 'it is the last sentence and Chinese posts keep zero hashtags');
    const adjacent = await tab.evaluate("(() => { const row = document.querySelector('.yr-action-row'); const kids = [...row.children]; const copy = kids.findIndex(node => node.classList.contains('yr-month-copy')); return { copy, next: kids[copy + 1]?.classList.contains('yr-invite-switch') }; })()");
    assert.ok(adjacent.copy >= 0 && adjacent.next, 'the switch sits right beside the copy button');
    await shot('invite-on.png');
    await tab.evaluate("(() => { const box = document.querySelector('.yr-invite'); box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    assert.ok(!(await post()).includes('冠軍是誰'), 'switched off: the post has no invitation');
    await shot('invite-off.png');
    await tab.evaluate("(() => { const box = document.querySelector('.yr-invite'); box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); const language = document.querySelector('.yr-month-language'); language.value = 'ja'; language.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    const ja = await post();
    assert.ok(ja.includes('あなたの今年の冠軍は誰？') && ja.indexOf('あなたの今年の冠軍は誰？') < ja.indexOf('#'), 'Japanese: the invitation comes after the sentence, before the tags');
    assert.ok(!(await tab.evaluate("document.querySelector('.yr-stage svg').textContent")).includes('冠軍是誰'), 'the invitation never goes onto the picture');
    await close();

    // ---- empty the text again: the page goes away -----------------------------------------------------------------------------
    await open();
    await setting('.yr-extra-nextyear', '');
    assert.equal(await dots(), pagesBefore, 'clearing the sentence removes the page');
    await closeSettings();
    await shot('nextyear-cleared-last-page.png');
    await goTo('months');
    assert.ok((await svgText()).includes('今年的你，辛苦了。'), 'with no 給明年的我 page the 12 格 card is last and carries the closing line');
    await close();

    // ---- 今年的最後一面 and the 12 格 rotation, from the models -----------------------------------------------------------------
    const model = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { availablePages } = await import('/src/ui/year-review/slides.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const { buildMonthGrid, EMPTY_MONTH_NOTES } = await import('/src/services/year-review/month-grid.mjs');
      const text = svg => [...svg.querySelectorAll('text')].map(node => node.textContent).join('|');
      const many = buildYearReview(${JSON.stringify(persona('20-medium'))}, { todayJapan: '2026-12-11' });
      const one = buildYearReview(${JSON.stringify(persona('07-rookie'))}, { todayJapan: '2026-12-11' });
      const lastPage = availablePages(many).find(page => page.id === 'lastday');
      const lastDate = many.days.filter(day => day.dateBasis === 'event').at(-1).date;
      const notes = buildMonthGrid({ year: 2026, todayJapan: '2026-12-11', members: [], days: [] }).map(item => item.note);
      const spaced = buildMonthGrid({ year: 2026, todayJapan: '2026-12-11', members: [{ id: 'a', name: 'x' }], days: [1, 4, 7, 10].map(m => ({ date: '2026-' + String(m).padStart(2, '0') + '-05', dateBasis: 'event', activityMemberIds: ['a'] })) }).filter(item => item.empty).map(item => item.note);
      return { manyHasLast: Boolean(lastPage), oneHasLast: availablePages(one).some(page => page.id === 'lastday'), lastDate,
        text: lastPage ? text(lastPage.render(many, sharePolicy(false))) : '', notes, spaced, sentences: EMPTY_MONTH_NOTES.length,
        oneDays: one.days.filter(day => day.dateBasis === 'event').length, manyDays: many.days.filter(day => day.dateBasis === 'event').length };
    })()`);
    assert.ok(model.manyDays >= 2 && model.manyHasLast, 'with two or more sessions the last-face page is there');
    assert.ok(model.oneDays === 1 && !model.oneHasLast, 'with a single session there is no last-face page (it would repeat はじめまして)');
    assert.ok(model.text.includes('今年的最後一面') && /\d+\/\d+/.test(model.text) && !/\d{3,}/.test(model.text.replace(/20\d\d/g, '')), 'date and people, no ticket count');
    assert.equal(model.sentences, 3, 'three rotating sentences');
    assert.ok(model.notes.every((note, index) => index === 0 || note !== model.notes[index - 1]), 'no two neighbouring empty months share a sentence');
    assert.ok(Math.max(...Object.values(model.notes.reduce((map, note) => ({ ...map, [note]: (map[note] || 0) + 1 }), {}))) <= 4, 'no sentence is used more than four times in twelve empty months');
    assert.ok(model.spaced.every((note, index) => index === 0 || note !== model.spaced[index - 1]), 'months with records in between do not make the rotation repeat');
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', output: outDir || null }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
