'use strict';
// Every synthetic persona, every page, rendered in real Chromium: nothing crashes, no text leaves the poster, and the
// words never contradict the numbers.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');

const TODAY = '2026-12-11';
const ALL = ['cover', 'campaigns', 'runner', 'people', 'parts', 'inpart', 'combo', 'solo', 'race', 'supreme', 'showdown', 'duel', 'change', 'newface', 'lastday', 'signs', 'qa', 'best', 'share', 'months', 'nextyear'];
// Wording the owner banned outright (hype, speaking for a member, pointing at someone who dropped off).
const BANNED = ['包辦', '最華麗', '保底在哪裡', '歐皇認證', '部別人格', '撐起', '退燒', '記得你的臉', '認得你', '頒獎', '到極限', '喊到沒聲音', '健身房', '鞋子', '抬頭看到', '在想你', '歸零', '嘴上說', '本命揭曉', '雙修', '就當你手滑', '純度', '活動日她在場', '全勤安定型', '開門到關門'];
const shots = process.env.REVIEW_SCREENSHOT_DIR;
if (shots) fs.mkdirSync(shots, { recursive: true });

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  const report = [];
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    for (const persona of PERSONAS) {
      const result = await tab.evaluate(`(async () => {
        const { buildYearReview } = await import('/src/services/year-review/build.mjs');
        const { availablePages } = await import('/src/ui/year-review/slides.mjs');
        const { createRace } = await import('/src/ui/year-review/race.mjs');
        const { attachPhotos } = await import('/src/ui/year-review/photos.mjs');
        const { svgToPngBlob } = await import('/src/ui/year-review/export.mjs');
        const { signCollection } = await import('/src/services/year-review/picks.mjs');
        const { glamourRanking } = await import('/src/services/year-review/records.mjs');
        const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
        const { verdict, isSupreme } = await import('/src/services/year-review/showdown.mjs');
        const model = buildYearReview(${JSON.stringify(persona.data())}, { todayJapan: '${TODAY}' });
        if (!model.totals.tickets) return { tickets: 0, pages: [] };
        await attachPhotos(model.members);
        const pages = availablePages(model);
        const sheet = document.createElement('canvas'); sheet.width = 270 * pages.length; sheet.height = 480;
        const out = [];
        for (const [i, page] of pages.entries()) {
          if (page.canvas) {
            const canvas = document.createElement('canvas');
            const drawn = [];
            const context = canvas.getContext('2d');
            const original = context.fillText.bind(context);
            context.fillText = (value, ...rest) => { drawn.push(String(value)); original(value, ...rest); };
            const race = createRace({ model, canvas });
            race.drawFinal();
            sheet.getContext('2d').drawImage(canvas, i * 270, 0, 270, 480);
            out.push({ id: page.id, text: drawn.join(' | '), overflow: [], small: [], truncated: drawn.filter(value => /…$/.test(value)), rows: new Set(race.timeline.steps.at(-1).order).size });
            race.destroy();
            continue;
          }
          // Pages meant to be posted are checked as the share version (hidden counts, then shown); the others as the private view.
          const variants = page.live ? [[page.id + ':hidden', sharePolicy(false), page.id], [page.id, sharePolicy(true)]] : [[page.id, undefined]];
          if (page.renderExport && signCollection(model).entries.length) variants.push([page.id + ':card', sharePolicy(false), null, true]);
          for (const [id, policy, , card] of variants) {
            const svg = card ? page.renderExport(model, policy, { pick: 0 }) : page.render(model, policy);
            document.body.append(svg);
            const height = Number(svg.getAttribute('height'));
            const texts = [...svg.querySelectorAll('text')];
            const overflow = texts.filter(node => { const box = node.getBBox(); return box.x < -4 || box.x + box.width > 1084 || box.y + box.height > height + 5; }).map(node => node.textContent);
            const small = texts.filter(node => !node.dataset.minor && Number(node.getAttribute('font-size')) < 40).map(node => node.textContent + '@' + node.getAttribute('font-size'));
            svg.remove();
            if (id === page.id || card) {
              const bitmap = await createImageBitmap(await svgToPngBlob(svg));
              if (!card) sheet.getContext('2d').drawImage(bitmap, i * 270, 0, 270, 270 * height / 1080);
            }
            out.push({ id, text: texts.map(node => node.textContent).join(' | '), overflow, small, truncated: texts.filter(node => /…$/.test(node.textContent)).map(node => node.textContent) });
          }
        }
        const signs = signCollection(model);
        return {
          wins: model.draws.wins, signTotal: signs.total,
          glamour: glamourRanking(model)[0] ? { score: glamourRanking(model)[0].score, people: glamourRanking(model)[0].people.length } : null,
          tickets: model.totals.tickets, pages: out, members: model.members.map(m => [m.name, m.count]), colors: new Set(model.members.map(m => m.color)).size,
          memberSum: model.members.reduce((s, m) => s + m.count, 0),
          verdict: verdict(model), supreme: isSupreme(model), sheet: sheet.toDataURL('image/png'),
        };
      })()`);

      if (!result.tickets) {
        report.push({ persona: persona.label, pages: 0, hidden: '全部（入口擋下）', verdict: '' });
        assert.equal(persona.id, '10-empty');
        continue;
      }
      if (shots) fs.writeFileSync(path.join(shots, `${persona.id}.png`), Buffer.from(result.sheet.split(',')[1], 'base64'));
      const ids = result.pages.map(page => page.id).filter(id => !id.includes(':'));
      const all = result.pages.map(page => page.text).join(' | ');
      const [first, second] = result.members;
      const gap = second ? (first[1] - second[1]) / first[1] : 1;
      const where = persona.id;

      assert.equal(result.signTotal, result.wins, `${where}: signature page and luck page agree`);
      assert.equal(ids.includes('signs'), result.wins > 0, `${where}: no wins, no signature page`);
      assert.equal(result.pages.some(page => page.id === 'signs:card'), result.wins > 0, `${where}: one keepsake card per signature`);
      // Venue names are data (幕張メッセ); no sentence of ours may say 張 (the opt-in share footer's 「張數」 label is the one exception).
      assert.doesNotMatch(all.replaceAll('幕張', '').replaceAll('・張數 ', '・'), /張/, `${where}: no 張 anywhere`);
      for (const word of BANNED) assert.ok(!all.includes(word), `${where}: banned wording 「${word}」`);
      for (const page of result.pages) assert.deepEqual(page.small, [], `${where} ${page.id}: body text is at least 40`);
      assert.equal(result.memberSum, result.tickets, `${where}: member counts add up`);
      assert.equal(result.colors, result.members.length, `${where}: no two members share a colour`);
      assert.doesNotMatch(all, /undefined|NaN|Infinity|\bnull\b|\[object/, `${where}: no broken values`);
      for (const page of result.pages) assert.deepEqual(page.overflow, [], `${where} ${page.id}: text stays on the poster`);
      for (const page of result.pages) assert.deepEqual(page.truncated, [], `${where} ${page.id}: no poster text ends in an ellipsis`);
      if (gap > 0.15 || gap === 0) assert.doesNotMatch(all, /險勝/, `${where}: no 險勝 with gap ${gap.toFixed(2)}`);
      if (gap >= 0.35) assert.doesNotMatch(all, /雙推修羅場|早早就分出勝負/, `${where}: wide gap is not a fight`);
      if (second && gap === 0) assert.doesNotMatch(all, /比第二名的/, `${where}: a tie has no margin`);
      if (result.tickets < 30) assert.doesNotMatch(all, /至高無上|歐皇認證/, `${where}`);
      assert.ok(!(ids.includes('supreme') && ids.includes('showdown')), `${where}: supreme replaces the showdown`);
      const level = result.members.filter(member => member[1] === first[1]).length;
      if (level > 2) {
        if (level > 3) assert.match(result.verdict, new RegExp(`還有 ${level - 3} 人同分`), `${where}: a ${level}-way tie names those not on stage`);
        else assert.match(result.verdict, new RegExp(`${level} 個人打成平手`), `${where}: a ${level}-way tie names the count`);
        assert.doesNotMatch(all, /雙推修羅場/, `${where}: not a two-way fight`);
      }
      assert.ok(result.pages.find(page => page.id === 'share').text.includes(result.tickets.toLocaleString('ja-JP')), `${where}: share card total when counts are shown`);
      const race = result.pages.find(page => page.id === 'race');
      if (race) { assert.ok(race.rows <= 10, `${where}: race shows at most ten`); assert.ok(race.text.includes(result.verdict), `${where}: final frame carries the ending`); }
      report.push({ persona: persona.label, tickets: result.tickets, pages: ids.length, hidden: ALL.filter(id => !ids.includes(id) && id !== (result.supreme ? 'showdown' : 'supreme')).join(' ') || '—', verdict: result.members.length > 1 || result.supreme ? result.verdict : '' });
      persona.result = { ids, all, pages: result.pages, glamour: result.glamour };
    }

    const get = id => PERSONAS.find(item => item.id === id).result;
    assert.ok(get('02-solo').ids.includes('supreme'));
    assert.match(get('02-solo').all, /佔比 \| 100% .*其他成員的隊列長什麼樣，你不知道。/);
    assert.ok(get('11-solo95').ids.includes('supreme'));
    assert.match(get('11-solo95').all, /95% .*其餘 10，分給了其他成員。/);
    for (const id of ['07-rookie', '12-solo5']) assert.ok(!get(id).ids.includes('supreme') && !get(id).ids.includes('showdown'), `${id}: too few tickets`);
    assert.match(get('04-dd').all, /還有 \d+ 人/);
    assert.match(get('03-gap').all, /今年沒有修羅場，只有佐藤綺星。/);
    assert.match(get('09-tie').all, /打成平手/);
    assert.match(get('15-longText').all.replaceAll(' | ', ''), /幕張メッセ 国際展示場 イベントホール 正面入口側 A棟/, 'the long venue name is written in full (wrapped over lines, never cut)');
    assert.equal((get('15-longText').all.match(/共 2 部/g) || []).length, 3, 'a three-way tie lists all three people, one row each with 共幾部');
    const longSigns = get('16-long-signs').pages.find(page => page.id === 'signs');
    assert.match(longSigns.text, /千葉恵里 \| 中選 ×13/, 'one row per person: her twelve unclassified wins and one more add up to ×13');
    assert.doesNotMatch(longSigns.text, /長種類合成測試用サイン/);
    assert.match(longSigns.text, /中選 ×13/, 'the person\'s combined count is written on her row');
    assert.doesNotMatch(longSigns.text, /\d+月\d+日|\d+\/\d+|サイン \|/, 'the list has no date and no kind: only face, name and 中選 ×N');
    assert.deepEqual(longSigns.truncated, [], 'long signature details do not truncate the count');
    assert.deepEqual(get('17-lone-glamour').glamour, { score: 10, people: 1 });
    const freeShare = get('18-free').pages.find(page => page.id === 'share');
    assert.doesNotMatch(freeShare.text, /部別人格|自由型|下方分布/);
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');

    // Capture every page in five representative personas at an actual 390px mobile viewport.
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const screenshotPersonas = ['01-light', '20-medium', '08-heavy', '04-dd', '02-solo', '06-broken', '16-long-signs', '09-tie'];
    for (const id of screenshotPersonas) {
      const persona = PERSONAS.find(item => item.id === id);
      await tab.evaluate(`(async () => {
        const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
        const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
        const db = await openTicketlyDb();
        await openYearReview({ db, snapshot: ${JSON.stringify(persona.data())}, regenerate: true, onClose: closeYearReview });
        return true;
      })()`);
      await tab.waitFor("document.querySelector('.yr')?.dataset.page && (document.querySelector('.yr-frame') || document.querySelector('.yr-stage canvas'))", `${id} first page`, 200);
      for (let index = 0; index < 20; index += 1) {
        const page = await tab.evaluate("document.querySelector('.yr')?.dataset.page || ''");
        if (shots) {
          const screenshot = await tab.send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(shots, `${id}-${page}-390.png`), Buffer.from(screenshot.data, 'base64'));
        }
        if (page === 'months') break;
        await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
        await tab.waitFor(`document.querySelector('.yr')?.dataset.page && document.querySelector('.yr').dataset.page !== '${page}'`, `${id} next page`, 100);
      }
      await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");
      await tab.waitFor("!document.querySelector('.yr')", `${id} closes`, 50);
    }
    await tab.evaluate(`(async () => {
      const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
      const db = await openTicketlyDb();
      const transaction = db.transaction(['settings'], 'readwrite');
      transaction.objectStore('settings').delete('reviewSaved:2026');
      await new Promise(resolve => { transaction.oncomplete = resolve; });
      db.close();
      return true;
    })()`);
    await tab.send('Emulation.setEmulatedMedia', { features: [] });
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    // The empty year is blocked at the entrance, in the real app.
    const empty = PERSONAS.find(item => item.id === '10-empty').data();
    await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      const data = ${JSON.stringify({ members: empty.members, events: empty.events, ticketLots: empty.ticketLots })};
      await idb.transact(db, Object.keys(data), null, tx => { for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).put(row); });
      db.close(); return true; })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready', 300);
    await tab.waitFor("document.querySelector('[data-review-open]').disabled", 'entry blocked', 50);
    assert.equal(await tab.evaluate("document.querySelector('[data-review-open]').textContent"), '2026 還沒有紀錄可以回顧');
    tab.close();
    console.table(report);
    console.log(JSON.stringify({ status: 'PASS', report }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
