'use strict';
// Measures cold start, warm start and first tab switches with synthetic tickets (500 / 2,000 / 5,000 by default).
// Usage: node tests/perf/startup-perf.cjs --label before [--sizes 500,2000] [--shots dir] [--latency 150]
const fs = require('node:fs');
const path = require('node:path');
const { root, sleep, startServer, startChrome, newTab, RECORDER, SEED, WIPE } = require('./perf-lib.cjs');

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : fallback; };
const label = opt('label', 'run');
const sizes = opt('sizes', '500,2000,5000').split(',').map(Number);
const latency = Number(opt('latency', '150'));
const shotDir = opt('shots', '');
const netLatency = Number(opt('net', '0'));   // emulated round-trip latency (ms) for page requests; 0 = loopback
const startupOnly = opt('only', '') === 'startup';
const out = opt('out', path.join(root, 'tests/perf/results', label + '.json'));

async function load(port, url, { cacheDisabled = false } = {}) {
  const tab = await newTab(port);
  await tab.send('Network.setCacheDisabled', { cacheDisabled });
  if (netLatency > 0) await tab.send('Network.emulateNetworkConditions', { offline: false, latency: netLatency, downloadThroughput: 4 * 1024 * 1024 / 8 * 8, uploadThroughput: 1024 * 1024, connectionType: 'cellular4g' });
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORDER });
  await tab.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: true });
  const started = Date.now();
  await tab.send('Page.navigate', { url });
  await tab.waitFor("document.documentElement.dataset.appReady === 'true'", 'app ready', 600);
  const readyWall = Date.now() - started;
  return { tab, readyWall };
}

const summarize = async (tab, since = 0) => tab.evaluate(`(() => {
  const p = window.__perf; const frames = p.frames.filter(f => f.t >= ${since});
  const nav = performance.getEntriesByType('navigation')[0];
  return { fcp: p.fcp, shifts: Math.round(p.shifts * 1000) / 1000, shiftCount: p.shiftCount, changes: frames.length, frames, errors: p.errors, domNodes: document.getElementsByTagName('*').length,
    domContentLoaded: nav && nav.domContentLoadedEventEnd, load: nav && nav.loadEventEnd,
    marks: Object.fromEntries(performance.getEntriesByType('mark').filter(m => m.name.startsWith('ticketly:')).map(m => [m.name.slice(9), Math.round(m.startTime)])) };
})()`);

const visibleChanges = frames => frames.filter(f => f.sig.scheduleCards >= 0 || f.sig.slot === 'login' || f.sig.slot === 'avatar').length;
const firstWhere = (frames, test) => { const f = frames.find(x => test(x.sig)); return f ? f.t : null; };

async function shot(tab, name) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  const { data } = await tab.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(data, 'base64'));
}

async function clickTab(tab, name, settle) {
  const before = await tab.evaluate('performance.now()');
  const sync = await tab.evaluate(`(async () => { const t = performance.now(); document.querySelector('[data-app-tab=${name}]').click(); const sync = performance.now() - t;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return { sync, toFrame: performance.now() - t }; })()`);
  await sleep(settle);
  return { before, ...sync };
}

(async () => {
  const { server, state, origin } = await startServer({ salesDelayMs: latency });
  const chrome = await startChrome();
  const results = {};
  try {
    for (const size of sizes) {
      const r = { size };
      // seed a fresh profile state
      const seedTab = await newTab(chrome.port);
      await seedTab.send('Page.navigate', { url: origin + '/' });
      await seedTab.waitFor("document.documentElement.dataset.appReady === 'true'", 'seed ready', 600);
      await seedTab.evaluate(WIPE);
      await seedTab.send('Page.navigate', { url: origin + '/' });
      await seedTab.waitFor("document.documentElement.dataset.appReady === 'true'", 'seed ready 2', 600);
      await sleep(300);
      await seedTab.evaluate(SEED(size));
      seedTab.close();

      // cold: HTTP cache disabled+cleared, nothing persisted by the app
      const cold = await load(chrome.port, origin + '/', { cacheDisabled: true });
      await sleep(1200);
      const c = await summarize(cold.tab);
      r.cold = { readyWall: cold.readyWall, fcp: c.fcp, readyAt: firstWhere(c.frames, s => s.ready === 'true'), firstScheduleAt: firstWhere(c.frames, s => s.scheduleSummary),
        scheduleDays: c.frames.at(-1).sig.scheduleCards, changes: c.changes, shifts: c.shifts, shiftCount: c.shiftCount, domNodes: c.domNodes, marks: c.marks, slotSequence: c.frames.map(f => f.sig.slot).filter((v, i, a) => i === 0 || v !== a[i - 1]), errors: c.errors };
      r.coldFrames = c.frames;
      await shot(cold.tab, `cold-${size}-schedule`);
      cold.tab.close();

      // warm: same profile, HTTP cache populated
      const warm = await load(chrome.port, origin + '/');
      await sleep(1200);
      const w = await summarize(warm.tab);
      r.warm = { readyWall: warm.readyWall, fcp: w.fcp, readyAt: firstWhere(w.frames, s => s.ready === 'true'), firstScheduleAt: firstWhere(w.frames, s => s.scheduleSummary),
        scheduleDays: w.frames.at(-1).sig.scheduleCards, changes: w.changes, shifts: w.shifts, shiftCount: w.shiftCount, domNodes: w.domNodes, slotSequence: w.frames.map(f => f.sig.slot).filter((v, i, a) => i === 0 || v !== a[i - 1]), errors: w.errors };
      r.warmFrames = w.frames;

      if (startupOnly) { warm.tab.close(); results[size] = r; console.log(JSON.stringify({ size, cold: r.cold, warm: r.warm })); continue; }

      // first statistics switch
      const stat = await clickTab(warm.tab, 'statistics', 600);
      const s = await summarize(warm.tab, stat.before);
      r.statistics = { clickSyncMs: Math.round(stat.sync), clickToFrameMs: Math.round(stat.toFrame), changesAfterClick: s.changes, finalCards: s.frames.at(-1)?.sig.statsCards ?? null, domNodes: s.domNodes };
      await shot(warm.tab, `warm-${size}-statistics`);

      // lottery + sales on a page load that has not seen them yet (first visit in this page session)
      for (const name of ['lottery', 'sales']) {
        // first-ever visit: the public sales cache of earlier runs is removed, so the tab must really load
        const wipe = await newTab(chrome.port);
        await wipe.send('Page.navigate', { url: origin + '/favicon.svg' });
        await sleep(200);
        await wipe.evaluate(`new Promise(r => { const q = indexedDB.deleteDatabase('ticketly-public-cache'); q.onsuccess = q.onerror = q.onblocked = () => r(true); })`);
        wipe.close();
        const firstPage = await load(chrome.port, origin + '/');
        await sleep(300);
        const first = await clickTab(firstPage.tab, name, 1500);
        const f = await summarize(firstPage.tab, first.before);
        const key = name === 'sales' ? 'salesRows' : 'lotteryDays';
        r[name + 'First'] = { clickSyncMs: Math.round(first.sync), changesAfterClick: f.changes, contentAt: (firstWhere(f.frames, x => x[key] > 0) ?? NaN) - first.before, statusSeq: f.frames.map(x => x.sig[name === 'sales' ? 'salesStatus' : 'lotteryStatus']).filter((v, i, a) => i === 0 || v !== a[i - 1]) };
        await shot(firstPage.tab, `${name}-${size}-first-visit`);
        firstPage.tab.close();
      }
      warm.tab.close();

      // second page session (reload): each tab gets its own fresh page, so only persisted data can help
      for (const name of ['lottery', 'sales']) {
        const again = await load(chrome.port, origin + '/');
        await sleep(600);
        const click = await clickTab(again.tab, name, 1500);
        const f = await summarize(again.tab, click.before);
        const key = name === 'sales' ? 'salesRows' : 'lotteryDays';
        r[name + 'Revisit'] = { clickSyncMs: Math.round(click.sync), changesAfterClick: f.changes, contentAt: (firstWhere(f.frames, x => x[key] > 0) ?? NaN) - click.before, statusSeq: f.frames.map(x => x.sig[name === 'sales' ? 'salesStatus' : 'lotteryStatus']).filter((v, i, a) => i === 0 || v !== a[i - 1]) };
        await shot(again.tab, `${name}-${size}-revisit`);
        again.tab.close();
      }
      results[size] = r;
      console.log(JSON.stringify({ size, cold: r.cold, warm: r.warm, statistics: r.statistics, lotteryFirst: r.lotteryFirst, lotteryRevisit: r.lotteryRevisit, salesFirst: r.salesFirst, salesRevisit: r.salesRevisit }, null, 1));
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(results, null, 1));
  } finally { chrome.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
