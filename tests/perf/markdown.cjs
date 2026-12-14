'use strict';
// Markdown before/after table for the PR description: node tests/perf/markdown.cjs before after
const path = require('node:path');
const [a, b] = process.argv.slice(2);
const A = require(path.join(__dirname, 'results', a + '.json'));
const B = require(path.join(__dirname, 'results', b + '.json'));
const rows = [
  ['cold start: page visible (ms)', r => Math.round(r.cold.firstScheduleAt)],
  ['cold start: visible steps', r => r.cold.changes],
  ['warm start: page visible (ms)', r => Math.round(r.warm.firstScheduleAt)],
  ['warm start: visible steps', r => r.warm.changes],
  ['layout shift (CLS)', r => r.warm.shifts],
  ['first statistics click (ms, blocking)', r => r.statistics.clickSyncMs],
  ['first statistics click → painted (ms)', r => r.statistics.clickToFrameMs],
  ['sales, first-ever visit (ms to content)', r => Math.round(r.salesFirst.contentAt)],
  ['sales, repeat visit (ms to content)', r => Math.round(r.salesRevisit.contentAt)],
  ['sales, repeat visit: visible steps', r => r.salesRevisit.changesAfterClick],
  ['lottery, first-ever visit (ms to content)', r => Math.round(r.lotteryFirst.contentAt)],
  ['lottery, repeat visit (ms to content)', r => Math.round(r.lotteryRevisit.contentAt)],
  ['lottery, repeat visit: visible steps', r => r.lotteryRevisit.changesAfterClick],
];
const sizes = Object.keys(A);
console.log(['| metric', ...sizes.map(s => `${s} before | ${s} after`)].join(' | ') + ' |');
console.log('|' + ['---', ...sizes.flatMap(() => ['---:', '---:'])].join('|') + '|');
for (const [name, f] of rows) console.log(`| ${name} | ` + sizes.flatMap(s => [f(A[s]), f(B[s])]).join(' | ') + ' |');
