'use strict';
// Summarises tests/perf/results/<label>-<n>.json runs: first time ANY part of the page (header/tabs/content/footer) is
// visible, visible states from then on, layout shift, header height changes. node tests/perf/firstscreen.cjs label...
const path = require('node:path');
const fs = require('node:fs');
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const label of process.argv.slice(2)) {
  const files = fs.readdirSync(path.join(__dirname, 'results')).filter(f => f.startsWith(label + '-run')).sort();
  const runs = files.map(f => require(path.join(__dirname, 'results', f)));
  for (const size of Object.keys(runs[0])) {
    const row = {};
    for (const kind of ['cold', 'warm']) {
      const per = runs.map(run => {
        const frames = run[size][kind + 'Frames'];
        const shown = frames.filter(f => f.sig.header || f.sig.tabs || f.sig.footer || f.sig.scheduleCards >= 0);
        const states = new Set(shown.map(f => JSON.stringify({ ...f.sig, headerH: 0 }))).size;
        return { firstPage: shown[0]?.t, firstFull: frames.find(f => f.sig.header && f.sig.tabs && f.sig.footer && f.sig.scheduleCards > 0)?.t,
          steps: shown.length, states, cls: run[size][kind].shifts, headerH: new Set(shown.map(f => f.sig.headerH)).size,
          partial: shown.filter(f => !(f.sig.header && f.sig.tabs && f.sig.footer && f.sig.scheduleCards > 0)).length };
      });
      row[kind] = { firstPageMs: Math.round(median(per.map(p => p.firstPage))), firstFullMs: Math.round(median(per.map(p => p.firstFull))), visibleSteps: median(per.map(p => p.steps)), partialFrames: median(per.map(p => p.partial)), cls: Math.max(...per.map(p => p.cls)), headerHeights: Math.max(...per.map(p => p.headerH)) };
    }
    console.log(label.padEnd(8), String(size).padStart(5), JSON.stringify(row));
  }
}
