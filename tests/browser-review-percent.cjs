'use strict';
// #029: the hidden-count 今年的戰役 page and the share card draw percentages worked out as one group:
// they add up to 100 and a campaign with tickets never reads 0%. Synthetic counts reproduce the reported 96% page.
const { assert, startServer, startChrome, openTab } = require('./browser-harness.cjs');

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    const out = await tab.evaluate(`(async () => {
      const { PAGES } = await import('/src/ui/year-review/slides.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const counts = [31, 37, 1, 37, 97, 40, 52];
      const days = ['01-10', '02-14', '03-21', '04-18', '06-06', '08-22', '10-31'];
      const campaigns = counts.map((count, i) => ({ from: '2026-' + days[i], to: '2026-' + days[i], venue: '会場' + (i + 1), count, gapBeforeDays: 20, collapsedGap: false }));
      const members = counts.map((count, i) => ({ id: 'm:' + i, name: '成員' + (i + 1), count, color: '#c77dff', initial: '成', tier: 'C' }));
      const model = { year: 2026, totals: { tickets: 295, days: 7, members: 7 }, campaigns, members, coverage: { importedDateTickets: 0 }, extras: {}, days: [], slots: [], signs: [] };
      const read = (page, policy) => [...page.render(model, policy).querySelectorAll('text')].map(node => node.textContent);
      const percents = texts => texts.filter(value => /^\\d+%$/.test(value)).map(value => Number.parseInt(value, 10));
      const campaignsPage = PAGES.find(page => page.id === 'campaigns');
      return { hidden: percents(read(campaignsPage, sharePolicy(false))), shown: read(campaignsPage, sharePolicy(true)).filter(value => /^\\d+$/.test(value)).map(Number) };
    })()`);
    assert.deepEqual(out.hidden, [10, 12, 1, 12, 33, 14, 18], 'campaign shares as one group');
    assert.equal(out.hidden.reduce((a, b) => a + b, 0), 100, 'they add up to 100');
    assert.equal(Math.min(...out.hidden), 1, 'the one-ticket campaign reads 1%, not 0%');
    assert.deepEqual([31, 37, 1, 97, 40, 52].filter(value => !out.shown.includes(value)), [], 'opt-in still shows the real counts');
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', hidden: out.hidden }));
  } finally { chrome.close(); site.server?.close?.(); }
})().catch(error => { console.error(error); process.exit(1); });
