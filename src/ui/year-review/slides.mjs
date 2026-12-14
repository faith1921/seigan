import { yearChanges, firstAppearances, availableQuips, queueRecordName, signCollection } from '../../services/year-review/picks.mjs';
import { worthShowing, hasRunnerStory, hasFocusStory } from '../../services/year-review/records.mjs';
import { say } from '../../services/year-review/wording.mjs';
import { buildMonthGrid } from '../../services/year-review/month-grid.mjs';
import { showdownPage, supremePage, duelCard } from './duel.mjs';
import { poster, node, text, textWidth, counter, reveal, card, avatar, fmt, shortDate, wrapLines } from './svg.mjs';
import {
  hidesTicketCounts, isSharePolicy, rankGeometry, selectedShareType,
  shareActivityStats, sharePolicy, ticketGeometryValue, ticketText, ticketTexts,
} from './share-policy.mjs';

/**
 * Every poster page except the race: { id, title, isAvailable(model), render(model) -> <svg> }.
 * A page whose data is too thin is skipped entirely. Words come from wording.mjs.
 */

const GOLD = '#ffd166';
const SOFT = '#ffd5e4';
const splitLabel = (value, size, maxWidth) => {
  const charsPerLine = Math.max(1, Math.floor(maxWidth / size));
  const chars = Array.from(String(value));
  const lines = [];
  while (chars.length) lines.push(chars.splice(0, charsPerLine).join(''));
  return lines;
};
const byId = model => new Map([...model.members, ...(model.signOnlyMembers || [])].map(member => [member.id, member]));
/** 3月7日 form: never a bare M/D that reads like a score. */
export const formatLongDate = date => longDate(date);
const longDate = date => say('signs.date', { 月: Number(date.slice(5, 7)), 日: Number(date.slice(8, 10)) });
const nameOf = (model, id) => byId(model).get(id)?.name || say('common.unknownMember');

function heading(svg, title, subtitle) {
  svg.append(reveal(0, text(title, 540, 180, { size: 90, weight: 900 })));
  if (subtitle) {
    const lines = wrapPosterText(subtitle, 1020);
    const size = lines.length === 1 ? 50 : 40;
    svg.append(reveal(1, ...lines.map((line, index) => text(line, 540, 272 + index * 40, { size, weight: 600, fill: SOFT, max: 1020 }))));
  }
}

function footnote(svg, model, policy) {
  if ((!isSharePolicy(policy) || policy.showTicketCounts) && model.coverage.importedDateTickets > 0) {
    svg.append(text(say('common.imported', { 數字: fmt(model.coverage.importedDateTickets) }), 540, 1872, { size: 40, weight: 500, fill: SOFT }));
  }
}

function ticketElement(model, value, x, y, options, policy, smallFallback = '', groupLabel = null) {
  if (!isSharePolicy(policy) || policy.showTicketCounts) return counter(value, x, y, options);
  const label = (groupLabel ?? ticketText(model, value, policy)) || smallFallback;
  return label ? text(label, x, y, options) : null;
}

const wrapPosterText = wrapLines;

const cover = {
  id: 'cover', title: say('cover.title'), isAvailable: () => true,
  render(model, policy) {
    const svg = poster('cover', say('player.label', { 年: model.year }));
    const champion = model.members[0];
    svg.append(
      reveal(0, champion?.photo ? avatar(champion, 540, 255, 150) : text('★', 540, 330, { size: 130, fill: SOFT })),
      reveal(1, text(String(model.year), 540, 580, { size: 190, weight: 900 })),
      reveal(2, text(say('cover.title'), 540, 705, { size: 80, weight: 800 })),
      ...(model.extras?.keyword ? [reveal(3, text(say('keyword.line', { 詞: model.extras.keyword }), 540, 860, { size: 60, weight: 800, fill: GOLD, max: 980 }))] : []),
      reveal(4, hidesTicketCounts(policy)
        ? text(say('cover.hiddenTitle'), 540, 1180, { size: 150, weight: 900 })
        : counter(model.totals.tickets, 540, 1180, { size: 390, weight: 900 })),
      reveal(6, text(say('cover.totals', { 天數: fmt(model.totals.days), 人數: fmt(model.totals.members) }), 540, 1370, { size: 64, weight: 700 })),
      reveal(8, card(270, 1580, 540, 130, { opacity: 0.22, radius: 65 }), text(say('cover.start'), 540, 1665, { size: 56, weight: 800 })),
    );
    footnote(svg, model, policy);
    return svg;
  },
};

const campaigns = {
  id: 'campaigns', title: say('campaigns.title'), isAvailable: model => model.campaigns.length >= 1,
  render(model, policy) {
    const svg = poster('campaigns', say('campaigns.title'));
    heading(svg, say('campaigns.title'), say('campaigns.subtitle', { 場數: model.campaigns.length }));
    // Only the single longest break is worth a line; ordinary gaps are not.
    const longest = model.campaigns.filter(item => item.collapsedGap).sort((a, b) => b.gapBeforeDays - a.gapBeforeDays)[0];
    const height = list => list.reduce((sum, item) => {
      const venue = item.venue || say('common.noVenue');
      return sum + 156 + Math.max(0, wrapPosterText(venue, 600).length - 1) * 38;
    }, 0) + (list.includes(longest) ? 76 : 0);
    // Keep the biggest campaigns that fit one poster, in calendar order.
    const ranked = [...model.campaigns].sort((a, b) => b.count - a.count);
    let keep = ranked.length;
    let shown;
    do {
      const set = new Set(ranked.slice(0, keep));
      shown = model.campaigns.filter(item => set.has(item));
      keep -= 1;
    } while (height(shown) > 1420 && keep > 0);
    let y = 330;
    // Every campaign makes up the year: the shares are worked out as one group (sum 100, never 0%), shown or not.
    const campaignTexts = ticketTexts(model, model.campaigns.map(entry => entry.count), policy);
    const campaignLabels = new Map(model.campaigns.map((item, i) => [item, campaignTexts[i]]));
    svg.append(node('line', { x1: 90, y1: 345, x2: 90, y2: 310 + height(shown), stroke: SOFT, 'stroke-width': 5, opacity: 0.6 }));
    shown.forEach((item, index) => {
      if (item === longest) {
        svg.append(reveal(index + 2, text(say('campaigns.gap', { 天數: item.gapBeforeDays }), 150, y + 48, { size: 46, weight: 700, anchor: 'start', fill: GOLD })));
        y += 76;
      }
      const range = item.from === item.to ? shortDate(item.from) : `${shortDate(item.from)}–${shortDate(item.to)}`;
      const venueLines = wrapPosterText(item.venue || say('common.noVenue'), 600);
      const cardHeight = 140 + (venueLines.length - 1) * 38;
      svg.append(reveal(index + 2,
        node('circle', { cx: 90, cy: y + 70, r: 18, fill: '#fff' }),
        card(140, y, 890, cardHeight, { radius: 28 }),
        text(range, 175, y + 60, { size: 50, weight: 850, anchor: 'start', max: 520 }),
        ...venueLines.map((line, lineIndex) => text(line, 175, y + 116 + lineIndex * 38, { size: 40, weight: 500, anchor: 'start', fill: SOFT, max: 600 })),
        ticketElement(model, item.count, 995, y + 95, { size: 58, weight: 900, anchor: 'end', max: 220 }, policy, '', campaignLabels.get(item))));
      y += cardHeight + 16;
    });
    const hidden = model.campaigns.length - shown.length;
    if (hidden > 0) svg.append(text(say('campaigns.more', { 場數: hidden }), 540, 1815, { size: 44, weight: 600, fill: SOFT }));
    footnote(svg, model, policy);
    return svg;
  },
};

const suffixOf = (key, value) => say(key, { 數字: value }).replace(String(value), '');

// ---- 跑步達人 / 同一部、同一人: one record per page, the faces are the point ---------------------------------------

const join = list => list.join(say('common.listJoin'));

/** Per member on one day: tickets and the parts they were in (from the review's own slots and days). */
function dayInfo(model, date) {
  const people = new Map();
  const touch = id => { if (!people.has(id)) people.set(id, { id, count: 0, parts: new Set() }); return people.get(id); };
  for (const entry of model.days.find(day => day.date === date)?.members || []) touch(entry.id).count = entry.count;
  for (const slot of model.slots.filter(item => item.date === date)) {
    for (const entry of slot.members) touch(entry.id).parts.add(slot.part);
  }
  return people;
}
const firstPart = info => (info.parts.size ? Math.min(...info.parts) : Infinity);
const codepointOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Shown counts: most tickets first. Hidden counts: part order first (never tickets), then name. */
function orderPeople(model, infos, hidden) {
  const name = info => nameOf(model, info.id);
  return [...infos].sort(hidden
    ? (a, b) => firstPart(a) - firstPart(b) || codepointOrder(name(a), name(b))
    : (a, b) => b.count - a.count || firstPart(a) - firstPart(b) || codepointOrder(name(a), name(b)));
}
const venueOf = (model, date) => model.days.find(day => day.date === date)?.venue || say('common.noVenue');
const dateLine = (model, date) => `${say('runner.when', { 日期: shortDate(date) })}　${say('runner.venue', { 場地: venueOf(model, date) })}`;

/** A big number under the title: the count when counts are shown, a head-count or nothing when hidden. */
function bigNumber(svg, { value, suffix, shownText, hiddenText }, hidden, y = 520) {
  if (hidden) {
    if (hiddenText) svg.append(reveal(2, text(hiddenText, 540, y, { size: 200, weight: 900, fill: GOLD, max: 1000 })));
  } else svg.append(reveal(2, shownText ? text(shownText, 540, y, { size: 200, weight: 900, fill: GOLD, max: 1000 }) : counter(value, 540, y, { size: 240, weight: 900, fill: GOLD, suffix, max: 1000 })));
}

/** Faces filling the space: as many columns as the head count needs, the biggest faces that fit, names underneath. */
function faceWall(svg, model, ids, { top, bottom }) {
  const n = ids.length;
  const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  const cellW = 980 / cols;
  const cellH = Math.min(420, (bottom - top) / rows);
  const radius = Math.max(40, Math.min(170, cellW / 2 - 24, (cellH - 130) / 2));
  const blockH = rows * cellH;
  const startY = top + Math.max(0, ((bottom - top) - blockH) / 2);
  ids.forEach((id, index) => {
    const member = byId(model).get(id);
    if (!member) return;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const inRow = Math.min(cols, n - row * cols);
    const cx = 540 + (col - (inRow - 1) / 2) * cellW;
    const cy = startY + row * cellH + radius + 10;
    const face = avatar(member, cx, cy, radius);
    face.dataset.recordFace = 'true';
    const lines = wrapLines(member.name, cellW - 16, 44).slice(0, 2);
    svg.append(reveal(index % 8 + 3, face, ...lines.map((line, k) => text(line, cx, cy + radius + 56 + k * 50, { size: 44, weight: 800, max: cellW - 12 }))));
  });
}

const storyGate = model => hasRunnerStory(model.records);
const focusGate = model => hasFocusStory(model.records);

/** 趕場王: the day with the most queue switches, and everyone met that day. */
const runnerPage = {
  id: 'runner', title: say('runner.busiest'),
  isAvailable: model => storyGate(model) && worthShowing(model.records, 'busiest'),
  render(model, policy) {
    const record = model.records.busiest;
    const hidden = hidesTicketCounts(policy);
    const svg = poster('runner', say('runner.busiest'));
    heading(svg, queueRecordName(record.value), dateLine(model, record.date));
    bigNumber(svg, { value: record.value, suffix: suffixOf('runner.switches', record.value) }, hidden);
    faceWall(svg, model, orderPeople(model, [...dayInfo(model, record.date).values()], hidden).map(info => info.id), { top: hidden ? 300 : 640, bottom: 1840 });
    return svg;
  },
};

/** 一日最多人: the most people met in one day; the page is a wall of faces. */
const peoplePage = {
  id: 'people', title: say('runner.mostPeople'),
  isAvailable: model => storyGate(model) && worthShowing(model.records, 'mostPeople'),
  render(model, policy) {
    const record = model.records.mostPeople;
    const hidden = hidesTicketCounts(policy);
    const svg = poster('people', say('runner.mostPeople'));
    heading(svg, say('runner.mostPeople'), dateLine(model, record.date));
    const text1 = `${record.value}${suffixOf('runner.people', record.value)}`;
    bigNumber(svg, { shownText: text1, hiddenText: text1 }, false);
    const info = dayInfo(model, record.date);
    const infos = record.memberIds.map(id => info.get(id) || { id, count: 0, parts: new Set() });
    faceWall(svg, model, orderPeople(model, infos, hidden).map(item => item.id), { top: 640, bottom: 1840 });
    return svg;
  },
};

/** 一日最多部: which parts that day, and who was in each. */
const partsPage = {
  id: 'parts', title: say('runner.mostParts'),
  isAvailable: model => storyGate(model) && worthShowing(model.records, 'mostParts'),
  render(model, policy) {
    const record = model.records.mostParts;
    const hidden = hidesTicketCounts(policy);
    const svg = poster('parts', say('runner.mostParts'));
    heading(svg, say('runner.mostParts'), dateLine(model, record.date));
    bigNumber(svg, { value: record.value, suffix: suffixOf('runner.parts', record.value) }, hidden);
    // Parts with the very same people are written once ("第 1～8 部：…").
    const perPart = record.parts.map(part => {
      const slot = model.slots.find(item => item.date === record.date && item.part === part);
      const infos = (slot?.members || []).map(entry => ({ id: entry.id, count: entry.count, parts: new Set([part]) }));
      return { part, names: join(orderPeople(model, infos, hidden).map(info => nameOf(model, info.id))) };
    });
    const merged = [];
    for (const entry of perPart) {
      const last = merged.at(-1);
      if (last && last.names === entry.names && last.parts.at(-1) + 1 === entry.part) last.parts.push(entry.part);
      else merged.push({ parts: [entry.part], names: entry.names });
    }
    const blocks = merged.map(entry => {
      const label = entry.parts.length > 2 ? say('common.partRange', { 起: entry.parts[0], 迄: entry.parts.at(-1) }) : entry.parts.join(say('common.partJoin'));
      return { label: say('runner.partGroup', { 部: label }), lines: wrapLines(entry.names, 920, 52) };
    });
    const total = blocks.reduce((sum, block) => sum + 70 + block.lines.length * 64 + 24, 0);
    const room = hidden ? 1500 : 1120;
    let y = (hidden ? 300 : 700) + Math.max(0, (room - total) / 2);
    blocks.forEach((block, index) => {
      svg.append(reveal(index + 3, text(block.label, 80, y + 50, { size: 52, weight: 900, fill: GOLD, anchor: 'start', max: 900 }),
        ...block.lines.map((line, k) => text(line, 80, y + 118 + k * 64, { size: 52, weight: 700, anchor: 'start', max: 920 }))));
      y += 70 + block.lines.length * 64 + 24;
    });
    return svg;
  },
};

/** 同部最多人: the most people in one part. */
const inPartPage = {
  id: 'inpart', title: say('focus.mostPeopleInPart'),
  isAvailable: model => focusGate(model) && worthShowing(model.records, 'mostPeopleInPart'),
  render(model, policy) {
    const record = model.records.mostPeopleInPart;
    const hidden = hidesTicketCounts(policy);
    const svg = poster('inpart', say('focus.mostPeopleInPart'));
    heading(svg, say('focus.mostPeopleInPart'), say('focus.whenPart', { 日期: shortDate(record.date), 部: record.part }));
    const text1 = `${record.value}${suffixOf('focus.people', record.value)}`;
    bigNumber(svg, { shownText: text1, hiddenText: text1 }, false);
    const slot = model.slots.find(item => item.date === record.date && item.part === record.part);
    const infos = record.memberIds.map(id => ({ id, count: slot?.members.find(entry => entry.id === id)?.count || 0, parts: new Set([record.part]) }));
    faceWall(svg, model, orderPeople(model, infos, hidden).map(item => item.id), { top: 640, bottom: 1840 });
    return svg;
  },
};

/** 同部單人最多: one face, and at most one line about who else reached it. */
const comboPage = {
  id: 'combo', title: say('focus.longestCombo'),
  isAvailable: model => focusGate(model) && worthShowing(model.records, 'longestCombo'),
  render(model, policy) {
    const record = model.records.longestCombo;
    const hidden = hidesTicketCounts(policy);
    const svg = poster('combo', say('focus.longestCombo'));
    heading(svg, say('focus.longestCombo'), say('focus.whenPart', { 日期: shortDate(record.date), 部: record.part }));
    if (!hidden) bigNumber(svg, { value: record.value, suffix: suffixOf('focus.combo', record.value) }, false, 480);
    const member = byId(model).get(record.memberId) || model.members[0];
    const face = avatar(member, 540, hidden ? 760 : 830, hidden ? 300 : 260);
    face.dataset.recordFace = 'true';
    svg.append(reveal(3, face, ...wrapLines(nameOf(model, record.memberId), 960, 100).slice(0, 2).map((line, k) => text(line, 540, (hidden ? 1180 : 1210) + k * 110, { size: 100, weight: 900, max: 960 }))));
    const peers = record.peers || [];
    const sameDay = peers.filter(peer => peer.date === record.date);
    const pool = sameDay.length ? sameDay : peers;
    if (pool.length) {
      const names = [...new Set(pool.map(peer => nameOf(model, peer.memberId)))];
      const line = say(sameDay.length ? 'focus.alsoSame' : 'focus.alsoOther', { 名單: join(names) });
      svg.append(reveal(5, ...wrapLines(line, 940, 52).slice(0, 3).map((entry, k) => text(entry, 540, 1560 + k * 66, { size: 52, weight: 700, fill: SOFT, max: 960 }))));
    }
    return svg;
  },
};

/** 同一人一日最多部: one row per person who got there, with how many parts. */
const soloPage = {
  id: 'solo', title: say('focus.mostPartsOnePerson'),
  isAvailable: model => focusGate(model) && worthShowing(model.records, 'mostPartsOnePerson'),
  render(model, policy) {
    const record = model.records.mostPartsOnePerson;
    const svg = poster('solo', say('focus.mostPartsOnePerson'));
    heading(svg, say('focus.mostPartsOnePerson'));
    const holders = record.holders;
    const step = Math.min(420, Math.floor(1400 / holders.length));
    const top = 280 + Math.max(0, (1500 - step * holders.length) / 2);
    holders.forEach((holder, index) => {
      const member = byId(model).get(holder.memberId);
      if (!member) return;
      const cy = top + index * step + step / 2;
      const radius = Math.min(150, step / 2 - 30);
      const face = avatar(member, 230, cy, radius);
      face.dataset.recordFace = 'true';
      svg.append(reveal(index + 2, card(60, cy - step / 2 + 10, 960, step - 20, { radius: 50 }), face,
        ...wrapLines(member.name, 560, 76).slice(0, 2).map((line, k, all) => text(line, 420, cy - (all.length - 1) * 38 + k * 80 - 6, { size: 76, weight: 900, anchor: 'start', max: 580 })),
        text(say('focus.partsTotal', { 數: holder.parts.length }), 420, cy + 76, { size: 60, weight: 800, fill: GOLD, anchor: 'start', max: 580 })));
    });
    return svg;
  },
};

/** Who rose most from the first half to the second. Site only; the export side keeps only newcomers (はじめまして). */
const changes = {
  id: 'change', title: say('change.title'),
  isAvailable: model => model.members.length >= 2 && model.members.some(m => m.h1 > 0) && model.members.some(m => m.h2 > 0) && Boolean(yearChanges(model).riser),
  render(model, policy) {
    const { riser } = yearChanges(model);
    const svg = poster('change', say('change.title'));
    heading(svg, say('change.title'), say('change.subtitle'));
    const y = 640;
    const hidden = hidesTicketCounts(policy);
    svg.append(reveal(2,
      card(70, y, 940, 640, { radius: 44 }),
      text(say('change.riser'), 540, y + 90, { size: 58, weight: 800, fill: SOFT }),
      avatar(riser, 540, y + 270, 135),
      text(riser.name, 540, y + 495, { size: 90, weight: 900, max: 1020 }),
      text(hidden
        ? (ticketText(model, riser.h1, policy) ? say('change.deltaShare', { 上半年: ticketText(model, riser.h1, policy), 下半年: ticketText(model, riser.h2, policy) }) : say('change.deltaPlain'))
        : say('change.delta', { 上半年: fmt(riser.h1), 下半年: fmt(riser.h2) }), 540, y + 595, { size: hidden ? 46 : 64, weight: 900, fill: GOLD, max: 880 })));
    footnote(svg, model, policy);
    return svg;
  },
};


function cardFooter(svg, y = 1860) {
  svg.append(text(say('share.brand'), 540, y, { size: 42, fill: SOFT }));
  if (svg.querySelector('image[data-official]')) svg.append(text(say('common.credit'), 1035, y + 38, { size: 26, weight: 500, anchor: 'end', fill: SOFT, minor: true }));
}

/** Grid for n faces: columns, face radius. */
function faceGrid(n) {
  if (n <= 1) return { cols: 1, radius: 220 };
  if (n === 2) return { cols: 2, radius: 165 };
  if (n === 3) return { cols: 3, radius: 125 };
  if (n === 4) return { cols: 2, radius: 125 };
  return { cols: 3, radius: 110 };
}

/** はじめまして: this year's first appearances, face + month. Carries no numbers, so it reads the same in either policy. */
const newface = {
  id: 'newface', title: say('newface.title'), live: true,
  isAvailable: model => firstAppearances(model).members.length >= 1,
  render(model) {
    const { members, subtitleKey } = firstAppearances(model);
    const svg = poster('newface', say('newface.title'));
    svg.dataset.shareKind = 'newface';
    svg.append(reveal(0, text(say('newface.title'), 540, 200, { size: 104, weight: 900 })),
      reveal(1, text(say(subtitleKey), 540, 285, { size: 52, weight: 650, fill: SOFT, max: 1000 })));
    const shown = members.slice(0, 6);
    const { cols, radius } = faceGrid(shown.length);
    const rows = Math.ceil(shown.length / cols);
    const nameSize = radius >= 160 ? 72 : 52;
    const cellHeight = radius * 2 + 40 + nameSize * 2 + 76;
    const gap = 40;
    const more = members.length - shown.length;
    const blockHeight = rows * cellHeight + (rows - 1) * gap;
    const top = 340 + Math.max(0, (1920 - 340 - 200 - blockHeight - (more ? 60 : 0)) / 2);
    shown.forEach(({ member, month }, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      const inRow = Math.min(cols, shown.length - row * cols);
      const cx = 540 + (col - (inRow - 1) / 2) * (1000 / cols);
      const cy = top + row * (cellHeight + gap) + radius;
      const face = avatar(member, cx, cy, radius);
      face.dataset.shareFace = 'newcomer';
      const lines = wrapLines(member.name, 1000 / cols - 20, nameSize).slice(0, 2);
      const nameY = cy + radius + 40 + nameSize * 0.8;
      const parts = [face, ...lines.map((line, row) => text(line, cx, nameY + row * (nameSize + 6), { size: nameSize, weight: 900, max: 1000 / cols - 20 }))];
      if (month) parts.push(text(say('newface.month', { 月: month }), cx, nameY + (lines.length - 1) * (nameSize + 6) + 62, { size: 44, weight: 700, fill: GOLD }));
      svg.append(reveal(index + 2, ...parts));
    });
    if (more) svg.append(text(say('common.morePeople', { 人數: more }), 540, top + blockHeight + 60, { size: 44, fill: SOFT }));
    cardFooter(svg);
    return svg;
  },
};

const signs = {
  id: 'signs', title: say('signs.title'), isAvailable: model => model.signs.length > 0,
  render(model, policy) {
    const { total, byPerson: entries } = signCollection(model);   // one row per person, her wins added up
    const svg = poster('signs', say('signs.title'));
    heading(svg, say('signs.title'), say('signs.subtitle', { 個數: total }));
    const shown = entries.length > 12 ? entries.slice(0, 11) : entries;
    const rest = entries.slice(shown.length).reduce((sum, entry) => sum + (entry.count || 1), 0);
    const step = Math.min(shown.length <= 4 ? 240 : 150, Math.floor(1440 / (shown.length + (rest ? 1 : 0))));
    const big = step >= 200;
    const top = 340 + Math.max(0, (1440 - step * shown.length) / 2);
    shown.forEach((entry, index) => {
      const member = byId(model).get(entry.memberId);
      if (!member) return;
      const y = top + index * step;
      const middle = y + (step - 14) / 2;
      svg.append(reveal(index + 2,
        card(60, y, 960, step - 14, { radius: 30 }),
        avatar(member, big ? 150 : 135, middle, Math.min(big ? 80 : 40, (step - 30) / 2)),
        text(member.name, big ? 250 : 205, middle + (big ? 20 : 16), { size: big ? 56 : 46, weight: 850, anchor: 'start', max: big ? 460 : 470 }),
        text(say('signs.wins', { 個數: fmt(entry.count) }), 990, middle + (big ? 20 : 16), { size: big ? 60 : 54, weight: 900, anchor: 'end', fill: GOLD, max: 330 })));
    });
    if (rest) svg.append(text(say('signs.more', { 個數: rest }), 540, top + shown.length * step + 60, { size: 46, fill: SOFT }));
    footnote(svg, model, policy);
    return svg;
  },
};


/** One person's signatures as a keepsake card (never a wall): face, name, her year's total, kind, dates. */
export function renderTreasure(model, policy, { pick } = {}) {
  const { entries, byPerson } = signCollection(model);
  const person = byPerson[Number.isInteger(pick) && pick >= 0 && pick < byPerson.length ? pick : byPerson.length - 1];
  const member = byId(model).get(person.memberId);
  const types = [...new Set(entries.filter(entry => entry.memberId === person.memberId).map(entry => entry.type))];
  const typeLabel = types.length === 1 ? types[0] : 'サイン';
  const dateLine = person.firstDate === person.lastDate
    ? say('treasure.date', { 日期: longDate(person.firstDate) })
    : say('treasure.span', { 開始: longDate(person.firstDate), 結束: longDate(person.lastDate) });
  const svg = poster('treasure', say('treasure.title'));
  svg.dataset.shareKind = 'treasure';
  svg.append(
    reveal(0, text(say('treasure.title'), 540, 200, { size: 100, weight: 900, fill: GOLD })),
    node('rect', { x: 120, y: 290, width: 840, height: 1340, rx: 60, fill: '#fff', 'fill-opacity': 0.1, stroke: GOLD, 'stroke-width': 8 }),
    node('rect', { x: 146, y: 316, width: 788, height: 1288, rx: 40, fill: 'none', stroke: '#fff3cc', 'stroke-width': 3, opacity: 0.7 }),
    reveal(1, avatar(member, 540, 720, 250)),
    reveal(2, ...wrapLines(member.name, 760, 72).slice(0, 2).map((line, row, all) => text(line, 540, (all.length > 1 ? 1110 : 1150) + row * 80, { size: 72, weight: 900, max: 760 }))),
    reveal(3, card(190, 1210, 700, 140, { fill: GOLD, opacity: 1, radius: 70 }), text(typeLabel, 540, 1305, { size: 76, weight: 900, fill: '#3b1636', max: 640 })),
    reveal(4, text(say('treasure.wins', { 個數: fmt(person.count) }), 540, 1450, { size: 68, weight: 900, fill: GOLD }),
      text(dateLine, 540, 1535, { size: 52, weight: 700, fill: SOFT })));
  cardFooter(svg);
  return svg;
}

export function treasureChoices(model) {
  return signCollection(model).byPerson.map(person => say('treasure.option', { 名字: nameOf(model, person.memberId), 個數: fmt(person.count) }));
}


/** 推活問答: a few questions, answers computed from the data. Same question set in both share policies. */
export function qaItems(model, policy) {
  const stats = shareActivityStats(model);
  const items = [];
  if (stats.days) items.push({ q: say('qa.qDays'), a: say('qa.aDays', { 天數: fmt(stats.days) }) });
  if (stats.people) items.push({ q: say('qa.qPeople'), a: say('qa.aPeople', { 人數: fmt(stats.people) }) });
  const top = model.members[0];
  if (top) {
    const label = ticketText(model, top.count, policy);
    const showCount = !isSharePolicy(policy) || policy.showTicketCounts;
    items.push({ q: say('qa.qTop'), a: !label ? say('qa.aTop', { 名字: top.name })
      : say(showCount ? 'qa.aTopCount' : 'qa.aTopShare', { 名字: top.name, 數字: label }) });
  }
  const signTotal = signCollection(model).total;
  if (signTotal > 0) items.push({ q: say('qa.qSigns'), a: say('qa.aSigns', { 個數: fmt(signTotal) }) });
  if (model.draws.wins > 0) items.push({ q: say('qa.qDraws'), a: say('qa.aDraws', { 次數: fmt(model.draws.wins) }) });
  if (stats.visits && stats.visits !== stats.days) items.push({ q: say('qa.qVisits'), a: say('qa.aVisits', { 場數: fmt(stats.visits) }) });
  const gap = model.campaigns.filter(item => item.collapsedGap).sort((a, b) => b.gapBeforeDays - a.gapBeforeDays)[0];
  if (gap) items.push({ q: say('qa.qGap'), a: say('qa.aGap', { 天數: gap.gapBeforeDays }) });
  return items.slice(0, 5);
}

const qa = {
  id: 'qa', title: say('qa.title', { 年: 2026 }), live: true,
  isAvailable: model => qaItems(model, sharePolicy(false)).length >= 4,
  render(model, policy) {
    const items = qaItems(model, policy ?? sharePolicy(false));
    const title = say('qa.title', { 年: model.year });
    const svg = poster('qa', title);
    svg.dataset.shareKind = 'qa';
    svg.append(reveal(0, text(title, 540, 190, { size: 90, weight: 900 })));
    const step = Math.min(300, Math.floor(1380 / items.length));
    const top = 330 + Math.max(0, (1400 - items.length * step) / 2);
    items.forEach((item, index) => {
      const y = top + index * step;
      svg.append(reveal(index + 1,
        node('circle', { cx: 100, cy: y + 38, r: 30, fill: GOLD }),
        text(say('qa.markQ'), 100, y + 52, { size: 40, weight: 900, fill: '#3b1636', minor: true }),
        text(item.q, 160, y + 52, { size: 50, weight: 700, anchor: 'start', fill: SOFT, max: 860 }),
        node('circle', { cx: 100, cy: y + 124, r: 30, fill: '#fff' }),
        text(say('qa.markA'), 100, y + 138, { size: 40, weight: 900, fill: '#7a2461', minor: true }),
        ...wrapLines(item.a, 860, 76).slice(0, 2).map((line, k) => text(line, 160, y + 150 + k * 80, { size: 76, weight: 900, anchor: 'start', max: 860 }))));
    });
    cardFooter(svg);
    return svg;
  },
};


/** 我的推し: the top three as a podium list. Equal totals share a number. */
const best = {
  id: 'best', title: say('best.title'), live: true,
  isAvailable: model => model.members.length >= 2,
  render(model, policy) {
    const shown = model.members.slice(0, 3);
    const title = say('best.title');
    const svg = poster('best', title);
    svg.dataset.shareKind = 'best';
    svg.append(reveal(0, text(title, 540, 190, { size: 84, weight: 900, max: 1000 })));
    const showCount = !isSharePolicy(policy) || policy.showTicketCounts;
    const rowHeight = 400;
    const top = 330 + Math.max(0, (1400 - shown.length * rowHeight) / 2);
    shown.forEach((member, index) => {
      const rank = 1 + model.members.filter(other => other.count > member.count).length;
      const y = top + index * rowHeight;
      const label = ticketText(model, member.count, policy ?? sharePolicy(false));
      const face = avatar(member, 225, y + 180, 130);
      face.dataset.shareFace = 'best';
      svg.append(reveal(index + 1,
        card(60, y, 960, 360, { radius: 50, stroke: rank === 1 ? GOLD : undefined }),
        face,
        text(say('best.rank', { 名次: rank }), 390, y + 110, { size: 52, weight: 800, anchor: 'start', fill: GOLD }),
        ...wrapLines(member.name, label ? 420 : 600, 64).slice(0, 2).map((line, row, all) => text(line, 390, y + (all.length > 1 ? 190 : 210) + row * 66, { size: 64, weight: 900, anchor: 'start', max: label ? 420 : 600 })),
        label ? text(showCount ? label : say('best.share', { 數字: label }), 990, y + 320, { size: 52, weight: 800, anchor: 'end', fill: SOFT, max: 560 }) : null));
    });
    cardFooter(svg);
    return svg;
  },
};

const SHARE_TYPE_COPY = Object.freeze({ solo: 'share.typeSolo', lean: 'share.typeLean', dd: 'share.typeDD', box: 'share.typeBox' });

function shareRows(model, policy) {
  const rows = model.members.slice(0, 5).map(member => ({ name: member.name, value: member.count, color: member.color }));
  if (model.members.length > 5) {
    rows.push({
      name: say('share.other'),
      value: model.members.slice(5).reduce((sum, member) => sum + member.count, 0),
      color: '#d8a8ca',
    });
  }
  // The rows (top five and 其他) partition the year, so their shares are one group.
  const labels = ticketTexts(model, rows.map(row => row.value), policy);
  return rows.map((row, index) => {
    const coarse = ticketGeometryValue(model, row.value, policy);
    const ratio = coarse === null
      ? rankGeometry(index, rows.length)
      : (isSharePolicy(policy) && !policy.showTicketCounts ? coarse : row.value / Math.max(1, model.totals.tickets));
    return { ...row, label: labels[index], ratio: Math.max(0, Math.min(1, ratio)) };
  });
}

/** The page meant to be posted. It contains only the champion, coarse ratios, and the player's line or a labelled suggestion. */
const share = {
  id: 'share', title: say('share.pageTitle'), isAvailable: () => true, live: true,
  render(model, policy) {
    const short = false;   // 9:16 only (1080×1920)
    const title = say('share.title', { 年: model.year });
    const svg = poster('share', title);
    svg.dataset.shareAspect = '9:16';
    const champion = model.members[0];
    const quote = String(model.shareCard?.quote || '').trim();
    const quoteSize = short ? 42 : 48;
    const quoteLines = quote ? wrapPosterText(quote, 940, quoteSize) : [];
    const typeChoice = model.shareCard?.typeChoice || 'auto';
    const selectedType = selectedShareType(model, typeChoice);
    const typeText = selectedType ? say(SHARE_TYPE_COPY[selectedType]) : '';
    const typeLabel = typeText
      ? say(['solo', 'lean', 'dd', 'box'].includes(typeChoice) ? 'share.typeLine' : 'share.typeSuggestedLine', { 類型: typeText })
      : '';
    const rows = shareRows(model, policy);
    const stats = shareActivityStats(model);
    const showTotal = !isSharePolicy(policy) || policy.showTicketCounts;
    const ticketFoot = showTotal
      ? say('share.statsLineWithTickets', { 活動天: fmt(stats.days), 現場數: fmt(stats.visits), 人數: fmt(stats.people), 張數: fmt(model.totals.tickets) })
      : say('share.statsLine', { 活動天: fmt(stats.days), 現場數: fmt(stats.visits), 人數: fmt(stats.people) });
    // Optional small lines: extra-draw wins (on unless turned off) and at most one self-deprecating line (off unless chosen).
    const drawsLine = model.shareCard?.showDraws !== false && (model.draws?.wins || 0) > 0 ? say('share.drawsLine', { 次數: fmt(model.draws.wins) }) : '';
    const quipChoice = model.shareCard?.quip;
    const quipLine = availableQuips(model).includes(quipChoice) ? say(quipChoice === 'dry' ? 'share.quipDryLine' : 'share.quipLegsLine') : '';
    // Player-written / player-picked extras: the keyword, and "the one session I would go to again".
    const keywordLine = model.extras?.keyword ? say('keyword.line', { 詞: model.extras.keyword }) : '';
    const favorite = model.extras?.favorite;
    const favoriteLines = favorite ? wrapLines(say('share.favLine', { 日期: longDate(favorite.date), 名稱: favorite.name }), 1000, 44).slice(0, 2) : [];
    const footLines = [keywordLine, ...favoriteLines, ticketFoot, drawsLine, quipLine].filter(Boolean);

    // Vertical rhythm: a small sample (few rows) gets a bigger face, taller rows and more air, so the card does not
    // end in an empty middle. Pick the largest "grow" level whose content still fits above the footer.
    const footY = short ? 1190 : 1755;
    const brandY = short ? 1295 : 1850;
    const limit = footY - (short ? 60 : 80);
    const lineStep = short ? 56 : 68;
    const unit = short ? 1 : 1.45;
    const measure = grow => {
      const faceR = (short ? 56 : 92) + Math.min(grow, 4) * 14 * unit;
      let y = short ? 150 : 215;                       // below the title
      const faceY = y + faceR;
      y = faceY + faceR + (short ? 14 : 20);
      const nameY = y + (short ? 46 : 60);
      y = nameY + (short ? 14 : 20);
      let typeY = null;
      if (typeLabel) { typeY = y + (short ? 40 : 50); y = typeY + (short ? 16 : 22); }
      const quoteY = [];
      for (let i = 0; i < quoteLines.length; i += 1) { quoteY.push(y + (short ? 44 : 52) + i * (short ? 54 : 62)); }
      if (quoteLines.length) y = quoteY.at(-1) + (short ? 18 : 24);
      const step = (short ? 72 : 110) + grow * (short ? 16 : 22);
      const chartTop = y + (short ? 58 : 68);
      const lastLine = chartTop + (rows.length - 1) * step + (short ? 30 : 40) + (short ? 64 : 84) + (footLines.length - 1) * lineStep;
      return { faceR, faceY, nameY, typeY, quoteY, step, chartTop, lastLine, grow };
    };
    let layout = measure(0);
    for (const grow of [8, 7, 6, 5, 4, 3, 2, 1]) { const candidate = measure(grow); if (candidate.lastLine <= limit) { layout = candidate; break; } }
    const shift = Math.max(0, Math.min(short ? 70 : 120, Math.floor((limit - layout.lastLine) / 2)));
    const rowSize = (short ? 38 : 50) + layout.grow * 2;
    const barHeight = (short ? 15 : 19) + layout.grow;
    const trackX = 100;
    const trackWidth = 880;

    svg.append(reveal(0, text(title, 540, short ? 100 : 145, { size: short ? 62 : 84, weight: 900 })));
    if (champion) {
      const face = avatar(champion, 540, layout.faceY + shift, layout.faceR);
      face.dataset.shareFace = 'champion';
      svg.append(reveal(1, face,
        text(champion.name, 540, layout.nameY + shift, { size: short ? 62 : 82, weight: 900, max: 980 })));
    }
    if (typeLabel) {
      svg.append(reveal(2, text(typeLabel, 540, layout.typeY + shift,
        { size: short ? 42 : 52, weight: 750, fill: GOLD, max: 980 })));
    }
    quoteLines.forEach((line, index) => {
      const quoteNode = text(line, 540, layout.quoteY[index] + shift, {
        size: quoteSize, weight: 700, fill: '#fff', max: 940,
      });
      quoteNode.dataset.shareQuote = 'true';
      svg.append(reveal(index + 3, quoteNode));
    });
    rows.forEach((row, index) => {
      const y = layout.chartTop + shift + index * layout.step;
      const barWidth = Math.max(4, Math.round(trackWidth * row.ratio));
      const group = node('g', { 'data-share-ratio-row': 'true' },
        text(row.name, trackX, y, { size: rowSize, weight: 800, anchor: 'start', max: trackWidth - (row.label ? Math.min(170, textWidth(row.label, rowSize)) + 24 : 0) }),
        row.label ? text(row.label, trackX + trackWidth, y, { size: rowSize, weight: 800, anchor: 'end', max: 170 }) : null,
        node('rect', { x: trackX, y: y + (short ? 12 : 17), width: trackWidth, height: barHeight, rx: barHeight / 2, fill: '#fff', opacity: 0.17 }),
        node('rect', { x: trackX, y: y + (short ? 12 : 17), width: barWidth, height: barHeight, rx: barHeight / 2, fill: row.color, 'data-share-bar': 'true' }));
      svg.append(reveal(index + 4, group));
    });
    const footTop = layout.chartTop + shift + (rows.length - 1) * layout.step + (short ? 30 : 40) + (short ? 64 : 84);
    footLines.forEach((line, index) => svg.append(text(line, 540, footTop + index * lineStep, { size: short ? 36 : 44, weight: 650, fill: SOFT, max: 1030 })));
    svg.append(
      text(say('share.brand'), 540, brandY, { size: short ? 34 : 42, fill: SOFT }),
    );
    if (svg.querySelector('image[data-official]')) {
      svg.append(text(say('common.credit'), 1035, short ? 1335 : 1908, { size: 26, weight: 500, anchor: 'end', fill: SOFT, minor: true }));
    }
    return svg;
  },
};

/** A 4:5 share export with one representative per month and no ticket quantities in either policy mode. */
const months = {
  id: 'months', title: say('months.pageTitle'), isAvailable: () => true,
  render(model) {
    const svg = poster('months', say('months.title', { 年: model.year }));
    svg.dataset.shareKind = 'monthly-grid';
    svg.append(
      text(say('months.title', { 年: model.year }), 540, 140, { size: 84, weight: 900 }),
      text(say('months.subtitle'), 540, 205, { size: 42, weight: 600, fill: SOFT }),
    );
    for (const item of buildMonthGrid(model)) {
      const column = (item.month - 1) % 3;
      const row = Math.floor((item.month - 1) / 3);
      const x = 38 + column * 336;
      const y = 236 + row * 396;
      const width = 324;
      const cell = node('g', { 'data-month': item.month });
      cell.append(card(x, y, width, 388, {
        opacity: item.empty ? 0.075 : 0.16,
        radius: 26,
        stroke: item.empty ? '#ffd5e4' : undefined,
      }));
      cell.append(text(say('months.month', { 月: item.month }), x + width / 2, y + 62, { size: 54, weight: 900, fill: GOLD, max: width - 30 }));
      if (item.member) {
        cell.append(avatar(item.member, x + width / 2, y + 160, 66));
        let nameSize = 36;
        let nameLines = splitLabel(item.member.name, nameSize, width - 30);
        while (nameLines.length > 2 && nameSize > 22) { nameSize -= 2; nameLines = splitLabel(item.member.name, nameSize, width - 30); }
        nameLines.forEach((line, lineIndex) => cell.append(text(line, x + width / 2, y + 268 + lineIndex * (nameSize + 4), { size: nameSize, weight: 800, max: width - 30, minor: true })));
      } else {
        cell.append(node('circle', { cx: x + width / 2, cy: y + 160, r: 34, fill: 'none', stroke: SOFT, 'stroke-width': 7, opacity: 0.7, 'data-empty-mark': 'ring' }));
      }
      if (item.note) {
        let noteSize = 40;
        let noteLines = splitLabel(item.note, noteSize, width - 28);
        while (noteLines.length * (noteSize + 4) > 96 && noteSize > 22) { noteSize -= 4; noteLines = splitLabel(item.note, noteSize, width - 28); }
        const noteStart = y + 346 - ((noteLines.length - 1) * (noteSize + 4)) / 2;
        noteLines.forEach((line, lineIndex) => cell.append(text(line, x + width / 2, noteStart + lineIndex * (noteSize + 4), {
          size: noteSize, weight: 600, fill: item.empty ? GOLD : SOFT, max: width - 28, minor: noteSize < 40,
        })));
      }
      svg.append(cell);
    }
    // With no 給明年的我 page, the 12 格 card is the last page and carries the closing line.
    if (!model.extras?.nextYear) svg.append(text(say('closing.line'), 540, 1856, { size: 44, weight: 700, fill: '#fff' }));
    svg.append(text(say('months.brand'), 540, 1904, { size: 36, fill: SOFT, minor: true }));
    if (svg.querySelector('image[data-official]')) svg.append(text(say('common.credit'), 1035, 1905, { size: 26, weight: 500, anchor: 'end', fill: SOFT, minor: true }));
    return svg;
  },
};

/** Page order. The race ('race') is a canvas page the shell renders itself. */
export const RACE_PAGE = Object.freeze({
  outro: true, id: 'race', title: say('race.title'), canvas: true,
  isAvailable: model => model.members.length >= 2 && model.race.dates.length >= 2,
});
/** 給明年的我: the player's own sentence, word for word. Only exists once something is written. */
const nextYear = {
  id: 'nextyear', title: say('nextyear.title'), live: true,
  isAvailable: model => Boolean(String(model.extras?.nextYear || '').trim()),
  render(model) {
    const svg = poster('nextyear', say('nextyear.title'));
    svg.dataset.shareKind = 'nextyear';
    svg.append(reveal(0, text(say('nextyear.title'), 540, 230, { size: 100, weight: 900, fill: GOLD })));
    const size = 68;
    const lines = wrapLines(String(model.extras.nextYear).trim(), 900, size).slice(0, 8);
    const top = 960 - (lines.length * (size + 30)) / 2;
    svg.append(reveal(1, ...lines.map((line, index) => text(line, 540, top + index * (size + 30), { size, weight: 700, max: 920 }))));
    svg.append(reveal(3, text(say('closing.line'), 540, 1780, { size: 52, weight: 700, fill: SOFT })));
    cardFooter(svg);
    return svg;
  },
};

/** 今年的最後一面: the last session of the year and who was there; the pair of はじめまして. Needs two or more sessions. */
const lastDay = {
  id: 'lastday', title: say('lastday.title'), live: true,
  isAvailable: model => model.days.filter(day => day.dateBasis === 'event').length >= 2,
  render(model, policy) {
    const days = model.days.filter(day => day.dateBasis === 'event');
    const last = days.at(-1);
    const hidden = hidesTicketCounts(policy ?? sharePolicy(false));
    const svg = poster('lastday', say('lastday.title'));
    svg.dataset.shareKind = 'lastday';
    heading(svg, say('lastday.title'), dateLine(model, last.date));
    const infos = [...dayInfo(model, last.date).values()];
    faceWall(svg, model, orderPeople(model, infos, hidden).map(info => info.id), { top: 360, bottom: 1780 });
    cardFooter(svg);
    return svg;
  },
};

signs.renderExport = renderTreasure;
export const PAGES = Object.freeze([cover, campaigns, runnerPage, peoplePage, partsPage, inPartPage, comboPage, soloPage, RACE_PAGE, supremePage, showdownPage, duelCard, changes, newface, lastDay, signs, qa, best, share, months, nextYear]);

export function availablePages(model) {
  return PAGES.filter(page => page.isAvailable(model));
}
