'use strict';
// Prints a compact table from tests/perf/results/<label>.json (one or two labels for a before/after comparison).
const path = require('node:path');
const labels = process.argv.slice(2);
const data = Object.fromEntries(labels.map(l => [l, require(path.join(__dirname, 'results', l + '.json'))]));
const pick = (r, k) => ({
  'cold ready (ms)': r.cold.readyAt, 'cold first schedule (ms)': r.cold.firstScheduleAt, 'cold visible changes': r.cold.changes, 'cold marks': JSON.stringify(r.cold.marks || {}), 'cold slot': r.cold.slotSequence.join('>'),
  'warm ready (ms)': r.warm.readyAt, 'warm visible changes': r.warm.changes, 'warm layout shift': r.warm.shifts,
  'stats click sync (ms)': r.statistics.clickSyncMs, 'stats click->frame (ms)': r.statistics.clickToFrameMs, 'stats changes after click': r.statistics.changesAfterClick,
  'lottery 1st visit content (ms)': Math.round(r.lotteryFirst.contentAt), 'lottery 1st changes': r.lotteryFirst.changesAfterClick,
  'lottery revisit content (ms)': Math.round(r.lotteryRevisit.contentAt), 'lottery revisit changes': r.lotteryRevisit.changesAfterClick, 'lottery revisit status': r.lotteryRevisit.statusSeq.length,
  'sales 1st visit content (ms)': Math.round(r.salesFirst.contentAt), 'sales 1st changes': r.salesFirst.changesAfterClick,
  'sales revisit content (ms)': Math.round(r.salesRevisit.contentAt), 'sales revisit changes': r.salesRevisit.changesAfterClick, 'sales revisit status': r.salesRevisit.statusSeq.length,
}[k]);
const keys = ['cold marks', 'cold ready (ms)', 'cold first schedule (ms)', 'cold visible changes', 'cold slot', 'warm ready (ms)', 'warm visible changes', 'warm layout shift', 'stats click sync (ms)', 'stats click->frame (ms)', 'stats changes after click',
  'lottery 1st visit content (ms)', 'lottery 1st changes', 'lottery revisit content (ms)', 'lottery revisit changes', 'sales 1st visit content (ms)', 'sales 1st changes', 'sales revisit content (ms)', 'sales revisit changes'];
const sizes = Object.keys(data[labels[0]]);
const rows = [['metric', ...sizes.flatMap(s => labels.map(l => `${s}:${l}`))]];
for (const k of keys) rows.push([k, ...sizes.flatMap(s => labels.map(l => String(pick(data[l][s], k) ?? '-')))]);
const widths = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
for (const r of rows) console.log(r.map((c, i) => c.padEnd(widths[i])).join('  '));
