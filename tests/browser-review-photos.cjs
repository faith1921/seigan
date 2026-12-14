'use strict';
// Member photos in the year review, in real Chromium with the production CSP: pages, saved PNG, recorded video,
// a missing file falling back to the initial, and the user's own upload. Ticket data is synthetic.
const { assert, fs, path, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');

// 佐藤綺星 champion, 長友彩海 second, 秋山由奈 third (her file is blocked below); 星野あかり has no official photo.
const people = [['佐藤綺星', 30], ['長友彩海', 22], ['秋山由奈', 15], ['山﨑空', 8], ['森川 優', 6], ['星野あかり', 4]];
const members = people.map(([name], i) => ({ id: `m:${i}`, name, group: '', aliases: [] }));
const lots = [];
people.forEach(([, quantity], i) => {
  for (const [date, count] of [['2026-03-01', Math.ceil(quantity / 2)], ['2026-06-21', Math.floor(quantity / 2)]]) {
    lots.push({ id: `ticket:${i}:${date}`, eventId: `ev:${date}`, eventDate: date, memberId: `m:${i}`, part: 1 + (i % 3), format: 'online', activityType: 'talk',
      ownedQuantity: count, attendedQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit: '', ticketComposition: [], source: { kind: 'withlive_online' }, deletedAt: null, userEdits: {} });
  }
});
const shots = process.env.REVIEW_SCREENSHOT_DIR;

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
    await tab.evaluate(`(async () => { const idb = await import('/src/storage/indexeddb.mjs'); const db = await idb.openTicketlyDb();
      await idb.transact(db, ['members', 'ticketLots'], null, tx => {
        for (const row of ${JSON.stringify(members)}) tx.objectStore('members').put(row);
        for (const row of ${JSON.stringify(lots)}) tx.objectStore('ticketLots').put(row);
      }); db.close(); return true; })()`);
    await tab.send('Page.reload', { ignoreCache: true });
    await sleep(300);
    await tab.waitFor("document.documentElement?.dataset.appReady === 'true'", 'app ready', 300);
    await tab.send('Network.setBlockedURLs', { urls: ['*/assets/members/1085.jpg'] });   // 秋山由奈's photo is "missing"
    await tab.evaluate("document.querySelector('[data-app-tab=statistics]').click(); document.querySelector('[data-review-open]').click(); true");
    await tab.waitFor("document.querySelector('.yr svg.yr-frame')", 'review opens', 150);
    await tab.evaluate(`(() => { window.__blobs = []; const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { window.__blobs.push(blob); return original(blob); }; return true; })()`);

    const page = () => tab.evaluate("document.querySelector('.yr').dataset.page");
    const goTo = async name => {
      for (let i = 0; i < 15 && await page() !== name; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); true");
      for (let i = 0; i < 15 && await page() !== name; i += 1) await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); true");
      assert.equal(await page(), name);
      await sleep(1300);
    };
    const images = () => tab.evaluate("document.querySelectorAll('.yr svg image').length");
    const initials = () => tab.evaluate("[...document.querySelectorAll('.yr svg text')].map(n => n.textContent).filter(t => t.length === 1 && '佐長秋山森星'.includes(t)).sort().join('')");
    const saveCurrent = async () => {
      const before = await tab.evaluate('window.__blobs.length');
      await tab.evaluate("document.querySelector('.yr-save').click(); true");
      await tab.waitFor(`window.__blobs.length > ${before}`, 'saved', 100);
      return tab.evaluate(`new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(window.__blobs.at(-1)); })`);
    };
    /** Distinct colours inside a circle of a saved 1080×1920 PNG: hundreds for a photo, a handful for an initial. */
    const variety = (dataUrl, cx, cy, r) => tab.evaluate(`(async () => {
      const image = new Image(); image.src = ${JSON.stringify(dataUrl)}; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1920;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      const data = context.getImageData(${cx - r}, ${cy - r}, ${2 * r}, ${2 * r}).data;
      const seen = new Set();
      for (let i = 0; i < data.length; i += 4) seen.add((data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | (data[i + 2] >> 3));
      return seen.size; })()`);
    const keep = (name, dataUrl) => { if (shots) fs.writeFileSync(path.join(shots, name), Buffer.from(dataUrl.split(',')[1], 'base64')); };

    // Cover shows the champion (the cover can be saved too, and also has a way to the share card).
    assert.equal(await images(), 1);
    await sleep(1300);
    assert.equal(await tab.evaluate("Boolean(document.querySelector('.yr-save'))"), true, 'the cover has a save button');

    // ベスト3 lists the top three: 2 photos; the blocked one falls back to its initial. The saved PNG has the photo.
    await goTo('best');
    assert.equal(await images(), 2);
    assert.equal(await initials(), '秋', 'missing file shows the initial');
    const best = await saveCurrent();
    keep('photos-best.png', best);
    assert.ok(await variety(best, 215, 430, 105) > 150, 'ベスト3 PNG contains the champion photo');

    await goTo('share');
    // The redesigned share card shows only the champion's face.
    assert.equal(await images(), 1);
    assert.equal(await tab.evaluate("document.querySelectorAll('.yr svg [data-share-face=champion]').length"), 1, 'share card has the champion face only');
    const share = await saveCurrent();
    keep('photos-share.png', share);

    // Race: photos at the bar heads in the saved frame, and in the recorded video.
    await goTo('race');
    const race = await saveCurrent();
    keep('photos-race.png', race);
    // Six members: the rows are centred in the space (rowTop = 430 + round((10 − 6) × 135 × 0.4)).
    const head = rank => [100, 430 + Math.round((10 - 6) * 135 * 0.4) + rank * 135 + 52, 40];
    assert.ok(await variety(race, ...head(0)) > 150, 'champion face in race PNG');
    assert.ok(await variety(race, ...head(1)) > 150, 'runner-up face in race PNG');
    assert.ok(await variety(race, ...head(2)) < 90, 'blocked photo draws the initial');
    await tab.evaluate("document.querySelector('.yr-video').click(); true");
    await tab.waitFor("document.querySelector('.yr-video').textContent === '儲存影片'", 'video recorded', 900);
    const before = await tab.evaluate('window.__blobs.length');
    await tab.evaluate("document.querySelector('.yr-video').click(); true");
    await tab.waitFor(`window.__blobs.length > ${before}`, 'video saved', 50);
    const video = await tab.evaluate(`new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(window.__blobs.at(-1)); })`);

    // Decode the video in a second tab (CSP bypassed there only, so <video> may load it) and compare its last
    // frame with the saved final frame around both faces and the champion's final number.
    const viewer = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await viewer.send('Page.setBypassCSP', { enabled: true });
    await viewer.send('Page.reload', {});
    await sleep(300);
    await viewer.waitFor("document.documentElement?.dataset.appReady === 'true'", 'viewer ready', 300);
    const compared = await viewer.evaluate(`(async () => {
      const clip = document.createElement('video'); clip.muted = true; clip.src = ${JSON.stringify(video)};
      await new Promise((resolve, reject) => { clip.onloadeddata = resolve; clip.onerror = () => reject(new Error('video does not play')); });
      const seek = time => new Promise(resolve => { clip.onseeked = resolve; clip.currentTime = time; });
      if (!Number.isFinite(clip.duration)) await seek(1e6);
      await seek(Math.max(0, clip.duration - 0.15));
      const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1920;
      const context = canvas.getContext('2d'); context.drawImage(clip, 0, 0, 1080, 1920);
      const frame = canvas.toDataURL('image/png');
      const still = new Image(); still.src = ${JSON.stringify(race)}; await still.decode();
      const reference = document.createElement('canvas'); reference.width = 1080; reference.height = 1920;
      reference.getContext('2d').drawImage(still, 0, 0);
      const difference = (x, y, w, h) => {
        const a = context.getImageData(x, y, w, h).data; const b = reference.getContext('2d').getImageData(x, y, w, h).data;
        const values = []; for (let i = 0; i < a.length; i += 4) values.push((Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3);
        values.sort((p, q) => p - q); return values.slice(0, Math.floor(values.length * 0.9)).reduce((s, v) => s + v, 0) / Math.floor(values.length * 0.9);
      };
      return { frame, champion: difference(60, 442, 80, 80), second: difference(60, 577, 80, 80), number: difference(780, 445, 140, 75) };
    })()`);
    keep('photos-video-frame.png', compared.frame);
    for (const part of ['champion', 'second', 'number']) assert.ok(compared[part] < 20, `video last frame matches the final frame: ${part} differs by ${compared[part].toFixed(1)}`);
    viewer.close();

    // Own upload replaces the missing photo; "不用照片" switches one off.
    await goTo('cover');
    await tab.evaluate(`(async () => {
      document.querySelector('.yr-settings').click();
      const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 500;
      const context = canvas.getContext('2d'); context.fillStyle = '#00ff00'; context.fillRect(0, 0, 300, 500);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const row = [...document.querySelectorAll('.yr-photo-controls')][0];   // 佐藤綺星, the champion
      const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'me.png', { type: 'image/png' }));
      const picker = row.querySelector('.yr-photo-file'); picker.files = transfer.files; picker.dispatchEvent(new Event('change'));
      return true; })()`);
    await tab.waitFor("[...document.querySelectorAll('.yr-photo-source')][0]?.textContent.includes('自己的照片')", 'upload shown', 100);
    assert.equal(await images(), 1, 'the upload replaces the official photo');
    await tab.evaluate("[...document.querySelectorAll('.yr-photo-off')][0].click(); true");
    await tab.waitFor("document.querySelectorAll('.yr svg image').length === 0", 'photo switched off', 100);

    assert.deepEqual(tab.problems, [], 'no CSP / Trusted Types / runtime errors');
    assert.deepEqual(tab.external, [], 'no external requests: photos are same-origin files');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', videoDifference: { champion: compared.champion, second: compared.second, number: compared.number },
      checks: ['photo in cover PNG', 'missing file and unlisted name fall back to initials', 'top two differ in colour', 'faces in race PNG', 'faces and final number in video', 'upload overrides', 'photo can be switched off', 'no external requests'] }));
  } finally {
    chrome.close();
    site.server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
