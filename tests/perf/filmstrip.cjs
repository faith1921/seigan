'use strict';
// Captures every painted frame of a cold start (CDP screencast) so the sequence a visitor sees can be compared.
// node tests/perf/filmstrip.cjs <out-dir> [tickets=2000]
const fs = require('node:fs');
const path = require('node:path');
const { sleep, startServer, startChrome, newTab, SEED, WIPE } = require('./perf-lib.cjs');
const out = process.argv[2];
const size = Number(process.argv[3] || 2000);
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const { server, origin } = await startServer();
  const chrome = await startChrome();
  try {
    const seed = await newTab(chrome.port);
    await seed.send('Page.navigate', { url: origin + '/' });
    await seed.waitFor("document.documentElement.dataset.appReady === 'true'", 'seed', 600);
    await seed.evaluate(WIPE);
    await seed.send('Page.navigate', { url: origin + '/' });
    await seed.waitFor("document.documentElement.dataset.appReady === 'true'", 'seed2', 600);
    await sleep(200);
    await seed.evaluate(SEED(size));
    seed.close();
    const tab = await newTab(chrome.port);
    await tab.send('Network.setCacheDisabled', { cacheDisabled: true });
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });
    // CPU slow-down makes the intermediate frames of the old build visible to the screencast, like a mid-range phone.
    await tab.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const frames = [];
    tab.listeners.push(message => {
      if (message.method !== 'Page.screencastFrame') return;
      frames.push({ t: message.params.metadata.timestamp, data: message.params.data });
      tab.send('Page.screencastFrameAck', { sessionId: message.params.sessionId }).catch(() => {});
    });
    await tab.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    await tab.send('Page.navigate', { url: origin + '/' });
    await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'ready', 800);
    await sleep(1500);
    await tab.send('Page.stopScreencast');
    // Keep one file per distinct picture.
    let last = ''; let n = 0; const t0 = frames[0]?.t || 0;
    for (const frame of frames) {
      if (frame.data === last) continue;
      last = frame.data; n += 1;
      fs.writeFileSync(path.join(out, `frame-${String(n).padStart(2, '0')}-${Math.round((frame.t - t0) * 1000)}ms.png`), Buffer.from(frame.data, 'base64'));
    }
    console.log(`${n} distinct frames in ${out}`);
  } finally { chrome.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
