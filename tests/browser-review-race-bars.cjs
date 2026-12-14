'use strict';
// #034: with counts hidden the race bars are the true ratio to the leader, snapped to 5% steps (floor 110px), in every frame.
const { assert, startServer, startChrome, openTab } = require('./browser-harness.cjs');

const people = [['佐藤綺星', 100], ['長友彩海', 50], ['秋山由奈', 33], ['山﨑空', 4]];
const data = factor => ({
  members: people.map(([name], i) => ({ id: `m:${i}`, name, group: '', aliases: [] })),
  ticketLots: people.flatMap(([, total], i) => [['2026-02-01', Math.floor(total * 0.3)], ['2026-05-10', Math.floor(total * 0.3)], ['2026-09-20', total - 2 * Math.floor(total * 0.3)]].map(([date, count]) => ({
    id: `ticket:${i}:${date}`, eventId: `ev:${date}`, eventDate: date, memberId: `m:${i}`, part: 1 + (i % 3), format: 'online', activityType: 'talk', ownedQuantity: count * factor, attendedQuantity: null,
    participationStatus: 'unknown', paymentStatus: 'unknown', benefit: '', ticketComposition: [], source: { kind: 'withlive_online' }, deletedAt: null, userEdits: {} }))),
});

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    const measure = factor => tab.evaluate(`(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { createRace } = await import('/src/ui/year-review/race.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      const model = buildYearReview(${JSON.stringify(data(factor))}, { todayJapan: '2026-12-11' });
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      // A bar is the rounded rectangle 104px tall starting at x=170; the name written right after it says whose it is.
      let bar = null; let frame = {};
      const arcTo = context.arcTo.bind(context);
      context.arcTo = (x1, y1, x2, y2, r) => { if (r === 24 && x1 === x2 && Math.round(y2 - y1) === 104) bar = x1 - 170; arcTo(x1, y1, x2, y2, r); };
      const fillText = context.fillText.bind(context);
      context.fillText = (value, x, ...rest) => { if (x === 192 && bar !== null) { frame[value] = bar; bar = null; } fillText(value, x, ...rest); };
      const race = createRace({ model, canvas, sharePolicy: sharePolicy(false) });
      const grab = draw => { frame = {}; bar = null; draw(); return frame; };
      const final = grab(() => race.drawFinal());
      const stills = Array.from({ length: 41 }, (_, i) => grab(() => race.drawAt(race.timeline.totalMs * i / 40)));
      const count = race.videoFrameCount();
      const video = []; for (let k = 0; k < count; k += 1) video.push(grab(() => race.paintVideoFrame(k, count)));
      race.destroy();
      return { final, stills, video };
    })()`);
    const one = await measure(1);
    const expected = [760, 380, 251, 110];   // 100% / 50% / 33% / 4%→floor — the true ratio in both modes (Owner 2026-12-13)
    assert.deepEqual(people.map(([name]) => Math.round(one.final[name])), expected, 'final frame: each bar is the true ratio');
    for (const [label, frames] of [['still', one.stills], ['video', one.video]]) {
      const widths = frames.flatMap(frame => Object.values(frame));
      assert.ok(widths.length > frames.length, `${label}: bars were measured (${widths.length})`);
      assert.deepEqual([...new Set(widths.filter(width => width < 110 - 1e-6 || width > 760 + 1e-6))], [], `${label} frames: every width is within the floor and the full bar`);
    }
    assert.deepEqual(people.map(([name]) => Math.round(one.video.at(-1)[name])), expected, 'the last video frame too');
    const ten = await measure(10);
    assert.deepEqual(ten, one, 'multiplying every count by 10 changes no width in any frame');
    assert.deepEqual(tab.external, []); assert.deepEqual(tab.problems, []);
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', final: one.final, videoFrames: one.video.length }));
  } finally { chrome.close(); site.server?.close?.(); }
})().catch(error => { console.error(error); process.exit(1); });
