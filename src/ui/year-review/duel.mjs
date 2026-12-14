import { showdownOf, supremeOf, tiedAtTop } from '../../services/year-review/showdown.mjs';
import { say } from '../../services/year-review/wording.mjs';
import { outroLine } from '../../services/year-review/picks.mjs';
import { poster, node, text, textWidth, counter, reveal, card, avatar, fmt, shortDate, wrapLines } from './svg.mjs';
import { hidesTicketCounts, isSharePolicy, sharePolicy, ticketText } from './share-policy.mjs';

/** 今年的修羅場 (top three head to head) and its replacement for a one-person year, 至高無上的單推. */

const GOLD = '#ffd166';
const SOFT = '#ffe3ee';

const wrapText = wrapLines;

function topRow(svg, model, data, policy) {
  const hidden = hidesTicketCounts(policy);
  const width = 1020 / data.contenders.length;
  data.contenders.forEach((contender, i) => {
    const member = model.members.find(item => item.id === contender.id);
    const cx = 30 + width * i + width / 2;
    const first = contender.rank === 1;
    const parts = [avatar(member, cx, 238, 74)];
    if (first) parts.push(node('circle', { cx, cy: 238, r: 87, fill: 'none', stroke: GOLD, 'stroke-width': 8 }), text('👑', cx, 155, { size: 46 }));
    parts.push(
      text(say('duel.rank', { 名次: contender.rank }), cx, 368, { size: 40, weight: 700, fill: SOFT }),
      node('rect', { x: cx - 60, y: 514, width: 120, height: 10, rx: 5, fill: member.color }));
    const label = hidden ? ticketText(model, contender.count, policy) : '';
    if (hidden) { if (label) parts.push(text(label, cx, 502, { size: 88, weight: 900, fill: first ? GOLD : '#fff', max: width - 30 })); }
    else parts.push(counter(contender.count, cx, 502, { size: 88, weight: 900, fill: first ? GOLD : '#fff', max: width - 30 }));
    if (textWidth(contender.name, 40) <= width - 16) {
      parts.push(text(contender.name, cx, 420, { size: 40, weight: 900, max: width - 16 }));
    }
    if (contender.style.label) {
      const tag = Math.min(width - 12, textWidth(contender.style.label, 40) + 44);
      parts.push(card(cx - tag / 2, 536, tag, 58, { opacity: 0.25, radius: 29 }),
        text(contender.style.label, cx, 579, { size: 40, weight: 850, max: tag - 16 }),
        text(contender.style.evidence, cx, 636, { size: 40, weight: 600, fill: SOFT, max: width - 12 }));
    }
    svg.append(reveal(i + 1, ...parts));
  });
}

/** Cumulative lines, activity days evenly spaced. Lines draw in on screen; the saved image has them complete. */
function chart(svg, model, data, policy) {
  const hidden = hidesTicketCounts(policy);
  const { dates, series } = model.race;
  const left = 70;
  const right = 730;
  const top = 700;
  const bottom = 945;
  const max = Math.max(1, ...data.contenders.map(item => item.count));
  const x = i => left + (dates.length > 1 ? (i / (dates.length - 1)) * (right - left) : 0);
  const y = value => bottom - (value / max) * (bottom - top);
  // Hidden counts: the lines carry the order of the three on each day, nothing else.
  const yRank = (id, index) => top + placeOf(data.contenders.map(item => series[item.id][index]), series[id][index]) * ((bottom - top) / Math.max(1, data.contenders.length - 1));
  svg.append(card(30, 658, 1020, 358, { opacity: 0.09, radius: 28 }),
    node('line', { x1: left, y1: bottom, x2: right, y2: bottom, stroke: '#ffd5e4', 'stroke-width': 2, opacity: 0.6 }),
    text(shortDate(dates[0]), left - 20, 1000, { size: 40, weight: 600, anchor: 'start', fill: SOFT }),
    text(shortDate(dates.at(-1)), right, 1000, { size: 40, weight: 600, anchor: 'end', fill: SOFT }));
  const colors = new Map(model.members.map(member => [member.id, member.color]));
  for (const contender of [...data.contenders].reverse()) {
    const points = series[contender.id].map((value, i) => `${x(i).toFixed(1)},${(hidden ? yRank(contender.id, i) : y(value)).toFixed(1)}`).join(' L');
    const base = { d: `M${points}`, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', pathLength: 1, class: 'yr-draw' };
    svg.append(node('path', { ...base, stroke: '#fff', 'stroke-width': 12, opacity: 0.55 }), node('path', { ...base, stroke: colors.get(contender.id), 'stroke-width': 8 }));
  }
  for (const change of data.changes) {
    svg.append(node('circle', { cx: x(change.index), cy: hidden ? yRank(change.to, change.index) : y(change.values[change.to]), r: 12, fill: GOLD, stroke: '#3b1636', 'stroke-width': 3 }));
  }
  // Only the last change gets its date: it is the one the story below talks about.
  const last = data.changes.at(-1);
  if (last) svg.append(text(shortDate(last.date), Math.max(130, Math.min(710, x(last.index))), Math.max(705, (hidden ? yRank(last.to, last.index) : y(last.values[last.to])) - 30), { size: 40, weight: 900, fill: GOLD }));
  // Names at the end of each line (their totals are already above), pushed apart when the finishes are close.
  let previous = -Infinity;
  for (const contender of data.contenders) {
    const endY = hidden ? yRank(contender.id, dates.length - 1) : y(contender.count);
    const at = Math.max(endY, previous + 56);
    previous = at;
    svg.append(node('circle', { cx: right, cy: endY, r: 9, fill: colors.get(contender.id), stroke: '#fff', 'stroke-width': 2 }),
      node('rect', { x: 750, y: at - 6, width: 16, height: 16, rx: 4, fill: colors.get(contender.id), stroke: '#fff', 'stroke-width': 2 }),
      text(textWidth(contender.name, 40) <= 270 ? contender.name : say('duel.rank', { 名次: contender.rank }), 778, at + 15,
        { size: 40, weight: 800, anchor: 'start', max: 270 }));
  }
}

function moments(svg, data, policy) {
  data.moments.slice(0, 3).forEach((moment, i) => {
    const y = 1030 + i * 126;
    svg.append(reveal(i + 3,
      card(30, y, 1020, 116, { radius: 22 }),
      text(moment.title, 62, y + 46, { size: 40, weight: 850, anchor: 'start', fill: GOLD, max: 950 }),
      text(hidesTicketCounts(policy) ? (moment.hiddenValue ?? moment.value) : moment.value, 62, y + 97, { size: 46, weight: 800, anchor: 'start', max: 960 })));
  });
}

function table(svg, data, policy) {
  const hidden = hidesTicketCounts(policy);
  const width = 800 / data.contenders.length;
  const at = i => 240 + width * i + width / 2;
  // A dash, not zero, when the records carry no part numbers or dates.
  const dash = say('duel.none');
  const allRows = [
    ['duel.rowDays', item => say('duel.days', { 天數: item.days })],
    ['duel.rowParts', item => (item.partCount ? fmt(item.partCount) : dash)],
    ['duel.rowBestDay', item => (item.bestDay.count ? fmt(item.bestDay.count) : dash)],
    ['duel.rowBestPart', item => (item.bestPart ? fmt(item.bestPart) : dash)],
    ['duel.rowWins', item => say('duel.days', { 天數: item.wins })],
  ];
  const rows = hidden ? allRows.filter(([label]) => ['duel.rowDays', 'duel.rowWins'].includes(label)) : allRows;
  const parts = [card(30, 1414, 1020, hidden ? 270 : 376, { opacity: 0.1, radius: 24 })];
  const nameLines = data.contenders.map(item => wrapText(item.name, width - 8));
  nameLines.forEach((lines, i) => lines.forEach((line, row) => parts.push(
    text(line, at(i), 1465 + row * 36, { size: 40, weight: 850, fill: GOLD, max: width - 8 }),
  )));
  const maxNameLines = Math.max(1, ...nameLines.map(lines => lines.length));
  const rowStart = 1530 + (maxNameLines - 1) * 25;
  const rowStep = 60 - (maxNameLines - 1) * 6;
  const rowFont = Math.max(40, Math.min(50, rowStep - 2));
  rows.forEach(([label, value], row) => {
    const y = rowStart + row * rowStep;
    parts.push(text(say(label), 42, y, { size: 42, weight: 700, anchor: 'start', fill: SOFT, max: 190 }));
    data.contenders.forEach((item, i) => parts.push(text(value(item), at(i), y, { size: rowFont, weight: 900, max: width - 8 })));
  });
  svg.append(reveal(7, ...parts));
}

/** Competition ranking: equal values share a place, so nobody is placed below someone they tie with. */
const placeOf = (values, value) => values.filter(other => other > value).length;

/**
 * 今年的修羅場 as its own share card: the top three side by side, "where my wallet went". Everyone is drawn the same
 * size; no crowns, no rank words. Hidden counts: lines carry the order only, labels are whole-percent or absent.
 */
export const duelCard = {
  outro: true, id: 'duel', title: say('share.duelTitle'), live: true, isAvailable: model => Boolean(showdownOf(model)),
  render(model, policy) {
    const data = showdownOf(model);
    const share = policy ?? sharePolicy(false);
    const svg = poster('duel', say('share.duelTitle'));
    svg.dataset.shareKind = 'duel';
    svg.append(reveal(0, text(say('share.duelTitle'), 540, 190, { size: 78, weight: 900, max: 1020 })));
    const count = data.contenders.length;
    const width = 1020 / count;
    // A long name wraps onto a second line; everything below moves down by that line.
    const nameLines = data.contenders.map(item => wrapText(item.name, width - 16, 44));
    const dy = (Math.min(2, Math.max(...nameLines.map(lines => lines.length))) - 1) * 54;
    data.contenders.forEach((contender, index) => {
      const member = model.members.find(item => item.id === contender.id);
      const cx = 30 + width * index + width / 2;
      const label = ticketText(model, contender.count, share);
      const face = avatar(member, cx, 360, Math.min(120, width / 2 - 20));
      face.dataset.shareFace = 'duel';
      const parts = [face,
        node('rect', { x: cx - 60, y: 500, width: 120, height: 10, rx: 5, fill: member.color }),
        ...nameLines[index].slice(0, 2).map((line, row) => text(line, cx, 580 + row * 54, { size: 50, weight: 900, max: width - 16 })),
        text(say('duel.days', { 天數: contender.days }), cx, 648 + dy, { size: 42, weight: 700, fill: SOFT, max: width - 14 })];
      if (label) parts.push(text(label, cx, 730 + dy, { size: 60, weight: 900, fill: GOLD, max: width - 14 }));
      svg.append(reveal(index + 1, ...parts));
    });
    // Lines: the order of the three on each activity day (hidden), or the cumulative values (shown).
    const { dates, series } = model.race;
    const left = 70;
    const right = 1000;
    const top = 880 + dy;
    const bottom = 1250 + dy;
    const x = index => left + (dates.length > 1 ? (index / (dates.length - 1)) * (right - left) : 0);
    const max = Math.max(1, ...data.contenders.map(item => item.count));
    const hidden = hidesTicketCounts(share);
    const colors = new Map(model.members.map(member => [member.id, member.color]));
    svg.append(card(30, 790 + dy, 1020, 560, { opacity: 0.09, radius: 28 }),
      node('line', { x1: left, y1: bottom + 18, x2: right, y2: bottom + 18, stroke: '#ffd5e4', 'stroke-width': 2, opacity: 0.6 }),
      text(shortDate(dates[0]), left, 1325 + dy, { size: 44, weight: 600, anchor: 'start', fill: SOFT }),
      text(shortDate(dates.at(-1)), right, 1325 + dy, { size: 44, weight: 600, anchor: 'end', fill: SOFT }));
    const yAt = (id, index) => {
      if (!hidden) return bottom - (series[id][index] / max) * (bottom - top);
      const place = placeOf(data.contenders.map(item => series[item.id][index]), series[id][index]);
      return top + place * ((bottom - top) / Math.max(1, count - 1));
    };
    for (const contender of [...data.contenders].reverse()) {
      const points = dates.map((_, index) => `${x(index).toFixed(1)},${yAt(contender.id, index).toFixed(1)}`).join(' L');
      const base = { d: `M${points}`, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', pathLength: 1, class: 'yr-draw' };
      svg.append(node('path', { ...base, stroke: '#fff', 'stroke-width': 12, opacity: 0.45 }), node('path', { ...base, stroke: colors.get(contender.id), 'stroke-width': 8 }));
    }
    for (const contender of data.contenders) {
      svg.append(node('circle', { cx: right, cy: yAt(contender.id, dates.length - 1), r: 11, fill: colors.get(contender.id), stroke: '#fff', 'stroke-width': 3 }));
    }
    const names = new Map(data.contenders.map(item => [item.id, item.name]));
    // With nobody ahead there is no "where I went most" to name, and the card says so without picking one.
    const tied = tiedAtTop(model) > 1;
    const lines = data.changes.length
      ? data.changes.slice(-2).map(change => say('share.routeChange', { 日期: shortDate(change.date), 名字: names.get(change.to) }))
      : [say(tied ? 'share.routeTie' : 'share.routeSteady', { 名字: data.contenders[0]?.name || '' })];
    lines.forEach((value, index) => {
      const y = 1385 + dy + index * 96;
      svg.append(reveal(index + 4, card(45, y, 990, 82, { radius: 28 }), text(value, 540, y + 57, { size: 46, weight: 800, max: 940 })));
    });
    // The closing line is one switch (顯示結語) shared with the race, the showdown and the solo page.
    const ending = outroLine(model, say('share.duelEnding', { 人數: count }));
    if (ending) svg.append(text(ending, 540, 1680 + dy, { size: 50, weight: 850, fill: GOLD, max: 1020 }));
    svg.append(text(say('share.brand'), 540, 1860, { size: 42, fill: SOFT }));
    if (svg.querySelector('image[data-official]')) svg.append(text(say('common.credit'), 1035, 1895, { size: 26, weight: 500, anchor: 'end', fill: SOFT, minor: true }));
    return svg;
  },
};

export const showdownPage = {
  outro: true, id: 'showdown', title: say('duel.title'), isAvailable: model => Boolean(showdownOf(model)),
  render(model, policy) {
    const data = showdownOf(model);
    const svg = poster('showdown', say('duel.title'));
    svg.append(reveal(0, text(say('duel.title'), 540, 92, { size: 74, weight: 900 })));
    topRow(svg, model, data, policy);
    chart(svg, model, data, policy);
    moments(svg, data, policy);
    table(svg, data, policy);
    const closing = outroLine(model, data.verdict);
    if (closing) svg.append(reveal(9, text(closing, 540, 1858, { size: 46, weight: 900, fill: GOLD, max: 1040 })));
    return svg;
  },
};

/** Made to be screenshotted and shown off. */
export const supremePage = {
  outro: true, id: 'supreme', title: say('supreme.title'), isAvailable: model => Boolean(supremeOf(model)),
  render(model, policy) {
    const data = supremeOf(model);
    const share = isSharePolicy(policy);
    const title = share ? say('share.soloTitle') : say('supreme.title');
    const svg = poster('supreme', title);
    const cx = 540;
    const cy = 545;
    svg.append(node('defs', {},
      node('radialGradient', { id: 'yr-halo' },
        node('stop', { offset: 0.5, 'stop-color': GOLD, 'stop-opacity': 0.75 }),
        node('stop', { offset: 1, 'stop-color': GOLD, 'stop-opacity': 0 }))));
    svg.append(node('circle', { cx, cy, r: 470, fill: 'url(#yr-halo)' }));
    for (let i = 0; i < 24; i += 1) {
      const angle = (i / 24) * Math.PI * 2;
      const inner = 345;
      const outer = i % 2 ? 385 : 415;
      svg.append(node('line', { x1: cx + Math.cos(angle) * inner, y1: cy + Math.sin(angle) * inner, x2: cx + Math.cos(angle) * outer, y2: cy + Math.sin(angle) * outer, stroke: GOLD, 'stroke-width': 7, 'stroke-linecap': 'round', opacity: 0.85 }));
    }
    svg.append(
      reveal(0, text(title, 540, 135, { size: 90, weight: 900, fill: GOLD })),
      reveal(1, avatar(data.member, cx, cy, 290),
        node('circle', { cx, cy, r: 305, fill: 'none', stroke: GOLD, 'stroke-width': 24 }),
        node('circle', { cx, cy, r: 326, fill: 'none', stroke: '#fff3cc', 'stroke-width': 4 }),
        text('👑', cx, 258, { size: 110 })),
      reveal(3, text(data.member.name, 540, 1045, { size: 104, weight: 900 })),
      reveal(4, text(share ? say('share.ratioLabel') : say('supreme.purity'), 540, 1130, { size: 56, weight: 800, fill: SOFT }),
        share && !policy.showTicketCounts
          ? text(`${data.purity}%`, 540, 1320, { size: 210, weight: 900, fill: GOLD })
          : share
            ? counter(data.tickets, 540, 1320, { size: 210, weight: 900, fill: GOLD })
            : counter(data.purity, 540, 1320, { size: 210, weight: 900, fill: GOLD, suffix: '%' })),
    );
    const stats = share
      ? [
        ...(policy.showTicketCounts ? [[say('share.ticketTotalLabel'), fmt(data.tickets)], [say('supreme.parts'), data.partCount ? fmt(data.partCount) : say('duel.none')]] : []),
        [say('supreme.present'), say('supreme.presentValue', { 出現: data.days, 全部: data.totalDays })],
      ]
      : [
        [say('supreme.total'), fmt(data.tickets)],
        [say('supreme.parts'), data.partCount ? fmt(data.partCount) : say('duel.none')],
        [say('supreme.bestDay'), data.bestDay ? fmt(data.bestDay) : say('duel.none')],
        [say('supreme.present'), say('supreme.presentValue', { 出現: data.days, 全部: data.totalDays })],
      ];
    stats.forEach(([label, value], i) => {
      const x = stats.length === 1 ? 305 : 60 + (i % 2) * 490;
      const y = 1360 + Math.floor(i / 2) * 170;
      svg.append(reveal(i + 5, card(x, y, 470, 152, { radius: 26, stroke: GOLD }),
        text(label, x + 235, y + 58, { size: 44, weight: 700, fill: SOFT, max: 440 }),
        text(value, x + 235, y + 128, { size: 68, weight: 900, max: 440 })));
    });
    const solo = outroLine(model, share ? say('share.soloLine') : data.line);
    if (solo) svg.append(reveal(9, text(solo, 540, 1800, { size: 52, weight: 850, max: 1020 })));
    return svg;
  },
};
