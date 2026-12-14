'use strict';
// #018 顯示結語 switch (race, showdown, duel card, solo page) and #019 the race video starts on the bars, no cover.
// Real Chromium, real MediaRecorder; synthetic personas only. Optional output: REVIEW_OUTRO_DIR.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');

const persona = id => PERSONAS.find(item => item.id === id).data();
const outDir = process.env.REVIEW_OUTRO_DIR;
if (outDir) fs.mkdirSync(outDir, { recursive: true });
const save = (name, dataUrl) => { if (outDir) fs.writeFileSync(path.join(outDir, name), Buffer.from(dataUrl.split(',')[1], 'base64')); };

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

    // ---- the sentences the one switch governs: with it off they are gone, with it on they are there --------------------
    const sentences = await tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { availablePages } = await import('/src/ui/year-review/slides.mjs');
      const { createRace } = await import('/src/ui/year-review/race.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const text = svg => [...svg.querySelectorAll('text')].map(node => node.textContent).join(' | ');
      const heavy = buildYearReview(${JSON.stringify(persona('08-heavy'))}, { todayJapan: '2026-12-11' });
      const solo = buildYearReview(${JSON.stringify(persona('02-solo'))}, { todayJapan: '2026-12-11' });
      const render = (model, id, on) => { model.view = { outroMode: on ? 'auto' : 'off' }; return text(availablePages(model).find(page => page.id === id).render(model, sharePolicy(false))); };
      const race = on => { heavy.view = { outroMode: on ? 'auto' : 'off' }; const canvas = document.createElement('canvas'); const labels = [];
        const context = canvas.getContext('2d'); const native = context.fillText.bind(context); context.fillText = (v, ...r) => { labels.push(String(v)); return native(v, ...r); };
        const r = createRace({ model: heavy, canvas, sharePolicy: sharePolicy(false) }); r.drawFinal(); r.destroy(); return { labels: labels.join('|'), image: canvas.toDataURL() }; };
      return {
        showdownOn: render(heavy, 'showdown', true), showdownOff: render(heavy, 'showdown', false),
        duelOn: render(heavy, 'duel', true), duelOff: render(heavy, 'duel', false),
        supremeOn: render(solo, 'supreme', true), supremeOff: render(solo, 'supreme', false),
        raceOn: race(true), raceOff: race(false),
      };
    })()`);
    assert.ok(/今年(沒有修羅場|的修羅場，)/.test(sentences.showdownOn) && !/今年(沒有修羅場|的修羅場，)/.test(sentences.showdownOff), 'showdown verdict follows the switch');
    assert.ok(sentences.duelOn.includes('我的錢包，跑了這') && !sentences.duelOff.includes('我的錢包，跑了這'), 'duel card ending follows the switch');
    assert.ok(sentences.supremeOn.includes('今年的行程多半安排在這裡') && !sentences.supremeOff.includes('今年的行程多半安排在這裡'), 'solo page closing line follows the switch');
    assert.ok(/路線不只一條|我常去/.test(sentences.raceOn.labels) && !/路線不只一條|我常去/.test(sentences.raceOff.labels), 'race ending follows the switch');
    assert.notEqual(sentences.raceOn.image, sentences.raceOff.image);

    // ---- the real player: the switch sits with the hide switch, redraws at once, default on, not remembered ------------------
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const openPlayer = () => tab.evaluate(`(async () => {
      const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
      const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
      const db = await openTicketlyDb();
      await openYearReview({ db, snapshot: ${JSON.stringify(persona('08-heavy'))}, regenerate: true, onClose: closeYearReview });
      return true;
    })()`);
    const goTo = async id => {
      for (let i = 0; i < 25 && (await tab.evaluate("document.querySelector('.yr').dataset.page")) !== id; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
      await sleep(250);
    };
    // gold pill pixel of the ending line (the canvas is 1080×1920; pill centre ≈ (540, 1824))
    const pill = () => tab.evaluate(`(() => { const canvas = document.querySelector('.yr-stage canvas'); const d = canvas.getContext('2d').getImageData(200, 1800, 1, 1).data; return [d[0], d[1], d[2]]; })()`);
    await openPlayer();
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-frame')", 'player', 200);
    await goTo('race');
    const geometry = await tab.evaluate(`(() => { const outro = document.querySelector('.yr-outro-mode'); const hide = document.querySelector('.yr-share-hide');
      const o = outro?.getBoundingClientRect(); const h = hide?.getBoundingClientRect(); const bar = document.querySelector('.yr-toolbar').getBoundingClientRect();
      return { has: Boolean(outro), checked: outro?.value === 'auto', sameRow: Boolean(o && h && Math.abs((o.top + o.bottom) / 2 - (h.top + h.bottom) / 2) < 4), inside: Boolean(o && o.left >= bar.left && o.right <= bar.right), size: o && [o.width, o.height] }; })()`);
    assert.ok(geometry.has && geometry.checked && geometry.sameRow && geometry.inside, `the switch is on, beside the hide switch, inside the control area ${JSON.stringify(geometry)}`);
    const onPill = await pill();
    save('race-player-on.png', 'data:image/png;base64,' + (await tab.send('Page.captureScreenshot', { format: 'png' })).data);
    await tab.evaluate("(() => { const box = document.querySelector('.yr-outro-mode'); box.value = 'off'; box.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    await sleep(300);
    const offPill = await pill();
    assert.ok(onPill[0] > 240 && onPill[1] > 190 && onPill[2] < 140, `with the switch on the ending pill is drawn ${onPill}`);
    assert.notDeepEqual(offPill, onPill, `with it off there is no pill ${offPill}`);
    save('race-player-off.png', 'data:image/png;base64,' + (await tab.send('Page.captureScreenshot', { format: 'png' })).data);
    assert.equal(await tab.evaluate("document.querySelector('.yr').dataset.page"), 'race', 'toggling does not move the page');
    await goTo('showdown');
    assert.equal(await tab.evaluate("document.querySelector('.yr-outro-mode').value"), 'off', 'the mode is shared across the pages it governs');
    assert.ok(!/今年(沒有修羅場|的修羅場，)/.test(await tab.evaluate("document.querySelector('.yr-stage svg').textContent")), 'showdown has no verdict line while the switch is off');
    await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");
    await openPlayer();
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'cover' && document.querySelector('.yr-frame')", 'player again', 200);
    await goTo('race');
    assert.equal(await tab.evaluate("document.querySelector('.yr-outro-mode').value"), 'auto', 'the mode is not remembered between viewings');
    await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");

    // ---- the video: bars from the first frame, no cover; the closing line follows the switch --------------------------------
    await tab.send('Emulation.setEmulatedMedia', { features: [] });
    const videos = {};
    for (const outro of [true, false]) {
      videos[outro] = await tab.evaluate(`(async () => {
        const { buildYearReview } = await import('/src/services/year-review/build.mjs');
        const { createRace } = await import('/src/ui/year-review/race.mjs');
        const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
        const { attachPhotos } = await import('/src/ui/year-review/photos.mjs');
        const model = buildYearReview(${JSON.stringify(persona('20-medium'))}, { todayJapan: '2026-12-11' });
        await attachPhotos(model.members);
        model.view = { outroMode: ${outro ? "'auto'" : "'off'"} };
        const canvas = document.createElement('canvas'); const labels = []; const context = canvas.getContext('2d');
        const native = context.fillText.bind(context); context.fillText = (value, ...rest) => { labels.push(String(value)); return native(value, ...rest); };
        const race = createRace({ model, canvas, sharePolicy: sharePolicy(false) });
        const blob = await race.record(); race.destroy();
        const reference = (at) => { const c = document.createElement('canvas'); const r = createRace({ model, canvas: c, sharePolicy: sharePolicy(false) }); if (at === 'final') r.drawFinal(); else r.drawAt(at); const url = c.toDataURL(); r.destroy(); return url; };
        const url = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); });
        return { url, bytes: blob.size, labels: labels.join('|'), first: reference(0), last: reference('final') };
      })()`);
      assert.ok(videos[outro].bytes > 50_000, `the video has content (${videos[outro].bytes})`);
      assert.ok(!videos[outro].labels.includes('我最常去的是'), 'no cover text is ever drawn while recording');
    }
    const viewer = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await viewer.send('Page.setBypassCSP', { enabled: true });
    await viewer.send('Page.reload', {});
    await sleep(300);
    await viewer.waitFor("document.documentElement?.dataset.appReady === 'true'", 'viewer ready', 300);
    const compare = (video, first, last) => viewer.evaluate(`(async () => {
      const clip = document.createElement('video'); clip.muted = true; clip.src = ${JSON.stringify(video)};
      await new Promise((resolve, reject) => { clip.onloadeddata = resolve; clip.onerror = () => reject(new Error('video does not play')); });
      const seek = time => new Promise(resolve => { clip.onseeked = resolve; clip.currentTime = time; });
      if (!Number.isFinite(clip.duration)) await seek(1e6);
      const grab = async time => { await seek(time); const c = document.createElement('canvas'); c.width = 1080; c.height = 1920; c.getContext('2d').drawImage(clip, 0, 0, 1080, 1920); return c; };
      const load = async url => { const i = new Image(); i.src = url; await i.decode(); const c = document.createElement('canvas'); c.width = 1080; c.height = 1920; c.getContext('2d').drawImage(i, 0, 0); return c; };
      const difference = (a, b) => { const x = a.getContext('2d').getImageData(0, 0, 1080, 1920).data; const y = b.getContext('2d').getImageData(0, 0, 1080, 1920).data; let sum = 0; let n = 0;
        for (let i = 0; i < x.length; i += 64) { sum += (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2])) / 3; n += 1; } return sum / n; };
      const early = await grab(0.05);
      const late = await grab(Math.max(0, clip.duration - 0.15));
      const firstRef = await load(${JSON.stringify(first)});
      const lastRef = await load(${JSON.stringify(last)});
      return { toFirst: difference(early, firstRef), toLast: difference(late, lastRef), earlyToLast: difference(early, lastRef), duration: clip.duration, early: early.toDataURL('image/png'), late: late.toDataURL('image/png') };
    })()`);
    const withOutro = await compare(videos[true].url, videos[true].first, videos[true].last);
    const without = await compare(videos[false].url, videos[false].first, videos[false].last);
    assert.ok(withOutro.toFirst < 25, `frame 0 of the video is the first bar frame, not a cover (difference ${withOutro.toFirst.toFixed(1)})`);
    assert.ok(without.toFirst < 25, `same with the closing line off (${without.toFirst.toFixed(1)})`);
    assert.ok(withOutro.toLast < 25 && without.toLast < 25, `the last frame is the final bars (${withOutro.toLast.toFixed(1)} / ${without.toLast.toFixed(1)})`);
    assert.ok(withOutro.earlyToLast > withOutro.toFirst, 'the first frame is not the final frame');
    // The closing line: the last frame matches the reference made with the same switch, and the references differ.
    const crossed = await compare(videos[false].url, videos[false].first, videos[true].last);
    assert.ok(crossed.toLast > without.toLast, 'with the line off, the last frame matches the "off" reference better than the "on" one');
    save('video-first-frame.png', withOutro.early);
    save('video-last-frame-outro-on.png', withOutro.late);
    save('video-last-frame-outro-off.png', without.late);
    viewer.close();
    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', toFirst: [withOutro.toFirst, without.toFirst], toLast: [withOutro.toLast, without.toLast], output: outDir || null }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
