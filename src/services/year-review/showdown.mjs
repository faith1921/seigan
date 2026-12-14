import { say } from './wording.mjs';

/**
 * 今年的修羅場 and 至高無上的單推. Pure: everything is derived from a ReviewModel (race series, slots, days),
 * so the numbers follow the same counting rules as every other page.
 * "Activity day" series include every day with tickets; single-day / single-part highs use event-dated data only,
 * like 最大的一場.
 */
export const SUPREME_SHARE = 0.9;
export const SUPREME_MIN_TICKETS = 30;
const CLOSE_GAP = 0.15;
const WIDE_GAP = 0.35;

/** The page that replaces the rivalry when the year belongs to one person. Too few tickets never triggers it. */
export function isSupreme(model) {
  const first = model.members[0];
  if (!first || model.totals.tickets < SUPREME_MIN_TICKETS) return false;
  return model.members.length === 1 || first.count >= model.totals.tickets * SUPREME_SHARE;
}

/** How many members share first place. */
export function tiedAtTop(model) {
  return model.members.filter(member => member.count === model.members[0]?.count).length;
}

/** Competition ranking: equal counts share a rank (1, 1, 3). */
export function rankOf(members, member) {
  return 1 + members.filter(other => other.count > member.count).length;
}

/** Per-day counts of one member, aligned with model.race.dates. */
function dailyOf(model, id) {
  const series = model.race.series[id] || [];
  return series.map((value, i) => value - (i ? series[i - 1] : 0));
}

/** The strict leader after each activity day (ties keep the previous leader) and the days it changed hands. */
function leadHistory(model, ids) {
  const changes = [];
  const leaders = [];
  let leader = null;
  model.race.dates.forEach((date, i) => {
    const values = ids.map(id => model.race.series[id][i]);
    const top = Math.max(...values);
    const holders = ids.filter((_, n) => values[n] === top);
    if (top > 0 && holders.length === 1 && holders[0] !== leader) {
      if (leader !== null) changes.push({ index: i, date, from: leader, to: holders[0], values: Object.fromEntries(ids.map((id, n) => [id, values[n]])) });
      leader = holders[0];
    }
    leaders.push(top > 0 && holders.length === 1 ? holders[0] : null);
  });
  return { changes, leaders };
}

/** The one-line ending shared by the race's final frame and the rivalry page. It must never contradict the gap. */
export function verdict(model) {
  const [first, second] = model.members;
  if (!first) return '';
  if (!second) return first.count >= 20 ? say('verdict.wide', { 冠軍: first.name }) : say('verdict.plain', { 冠軍: first.name });
  const tied = tiedAtTop(model);
  if (tied > 3) return say('verdict.tieOverflow', { 人數: tied - 3 });
  if (tied === 3) return say('verdict.tieMany', { 人數: tied });
  if (tied === 2) return say('verdict.tieTwo', { 名字一: first.name, 名字二: second.name });
  if (first.count < 20) return say('verdict.plain', { 冠軍: first.name });
  const gap = (first.count - second.count) / first.count;
  if (gap <= CLOSE_GAP) return say('verdict.close', { 冠軍: first.name });
  if (gap >= WIDE_GAP) return say('verdict.wide', { 冠軍: first.name });
  // "decided early" would be false if the lead still changed hands in the last third of the year.
  const { changes } = leadHistory(model, [first.id, second.id]);
  const late = changes.length && changes.at(-1).index >= (model.race.dates.length * 2) / 3;
  return late ? say('verdict.late', { 冠軍: first.name }) : say('verdict.early');
}

function styleOf(model, contender, contenders, leaders) {
  const { id, count, days, bestDay, daily } = contender;
  const totalDays = model.race.dates.length;
  // No label means no sentence either: the comparison table already has the numbers.
  const none = { key: '', label: '', evidence: '' };
  const style = (key, label, evidence) => ({ key, label: say(label), evidence });
  if (totalDays < 4 || count < 20) return none;
  if (leaders.every(leader => leader === id)) return style('lead', 'duel.styleLead', say('duel.proofLead'));
  let comeback = 0;
  for (const rival of contenders) {
    if (rival.id === id || rival.count >= count) continue;
    const behind = Math.max(...daily.map((_, i) => model.race.series[rival.id][i] - model.race.series[id][i]));
    if (behind >= Math.max(10, count * 0.1) && behind > comeback) comeback = behind;
  }
  if (comeback) return style('comeback', 'duel.styleComeback', say('duel.proofComeback'));
  if (bestDay.count >= 10 && bestDay.count >= count * 0.25) return style('burst', 'duel.styleBurst', say('duel.proofBurst', { 百分比: Math.round((bestDay.count / count) * 100) }));
  if (days === totalDays) return style('full', 'duel.styleFull', say('duel.proofSteadyFull'));
  if (days >= totalDays * 0.85) return style('steady', 'duel.styleSteady', say('duel.proofSteady', { 天數: totalDays - days }));
  return none;
}

const shortDate = date => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** The three moments the page shows (when they exist): biggest deficit, turning point, last overtake. */
function momentsOf(model, contenders, changes, leaders) {
  const [champion, ...rivals] = contenders;
  const { dates, series } = model.race;
  const nameOf = id => contenders.find(item => item.id === id).name;
  const moments = [];
  // A tie has no champion, so champion-centred moments are left out.
  const tiedTop = rivals[0].count === champion.count;

  if (!tiedTop) {
    let worst = { behind: 0 };
    dates.forEach((date, i) => {
      const own = series[champion.id][i];
      for (const rival of rivals) {
        const behind = series[rival.id][i] - own;
        if (behind > worst.behind) worst = { behind, date, own, theirs: series[rival.id][i] };
      }
    });
    if (worst.behind) {
      moments.push({ key: 'deficit', title: say('duel.deficit', { 冠軍: champion.name }),
        value: say('duel.deficitValue', { 日期: shortDate(worst.date), 差距: worst.behind, 冠軍張數: worst.own, 對手張數: worst.theirs }),
        hiddenValue: say('duel.deficitHidden', { 日期: shortDate(worst.date), 冠軍: champion.name }) });
    } else {
      const always = leaders.every(leader => leader === champion.id);
      moments.push({ key: 'deficit', title: say(always ? 'duel.alwaysAhead' : 'duel.neverBehind'),
        value: say('duel.neverBehindValue', { 冠軍: champion.name, 天數: dates.length }),
        hiddenValue: say('duel.neverBehindValue', { 冠軍: champion.name, 天數: dates.length }) });
    }

    let swing = { net: 0 };
    champion.daily.forEach((own, i) => {
      const best = Math.max(...rivals.map(rival => rival.daily[i]));
      if (own - best > swing.net) swing = { net: own - best, own, date: dates[i], others: rivals.map(rival => rival.daily[i]) };
    });
    if (swing.net) {
      moments.push({ key: 'swing', title: say('duel.swing'),
        value: say(rivals.length > 1 ? 'duel.swingValue' : 'duel.swingValueTwo', { 日期: shortDate(swing.date), 冠軍: champion.name, 數字: swing.own, 其他: swing.others.join('、') }),
        hiddenValue: say('duel.swingHidden', { 日期: shortDate(swing.date), 冠軍: champion.name }) });
    }
  }

  const last = changes.at(-1);
  const value = last
    ? say('duel.overtakeValue', { 日期: shortDate(last.date), 名字: nameOf(last.to), 比分: contenders.map(item => last.values[item.id]).join('-') })
    : say(leaders.every(leader => leader === null) ? 'duel.neverAlone' : 'duel.noOvertake');
  const hiddenValue = last
    ? say('duel.overtakeHidden', { 日期: shortDate(last.date), 名字: nameOf(last.to) })
    : value;
  moments.push({ key: 'overtake', title: say('duel.overtake'), value, hiddenValue });
  return moments;
}

/** The closest the contenders ever were (check page only; it carried no story on the poster). */
function closestDay(model, contenders) {
  let closest = null;
  model.race.dates.forEach((date, i) => {
    if (i < 2) return;
    const values = contenders.map(item => model.race.series[item.id][i]);
    if (Math.min(...values) <= 0) return;
    const spread = Math.max(...values) - Math.min(...values);
    if (!closest || spread < closest.spread) closest = { spread, date, values };
  });
  return closest;
}

/** The top three (or two). Null when there is no one to compare, too few days to draw, or the supreme page applies. */
export function showdownOf(model) {
  if (isSupreme(model) || model.members.length < 2 || model.race.dates.length < 2) return null;
  const top = model.members.slice(0, 3);
  const eventDays = new Set(model.days.filter(day => day.dateBasis === 'event').map(day => day.date));
  const contenders = top.map(member => {
    const daily = dailyOf(model, member.id);
    const slots = model.slots.map(slot => slot.members.find(entry => entry.id === member.id)?.count || 0).filter(Boolean);
    let bestDay = { count: 0, date: '' };
    daily.forEach((count, i) => {
      const date = model.race.dates[i];
      if (eventDays.has(date) && count > bestDay.count) bestDay = { count, date };
    });
    return {
      id: member.id, name: member.name, count: member.count, rank: rankOf(model.members, member), daily,
      days: daily.filter(count => count > 0).length, partCount: slots.length, bestPart: Math.max(0, ...slots), bestDay, wins: 0,
    };
  });
  model.race.dates.forEach((_, i) => {
    const best = Math.max(...contenders.map(item => item.daily[i]));
    const holders = contenders.filter(item => item.daily[i] === best);
    if (best > 0 && holders.length === 1) holders[0].wins += 1;
  });
  const ids = contenders.map(item => item.id);
  const { changes, leaders } = leadHistory(model, ids);
  for (const contender of contenders) contender.style = styleOf(model, contender, contenders, leaders);
  const meetings = model.slots.filter(slot => ids.every(id => slot.members.some(entry => entry.id === id))).length;
  return { contenders, changes, meetings, moments: momentsOf(model, contenders, changes, leaders), closest: closestDay(model, contenders), verdict: verdict(model) };
}

/** The numbers and words of 至高無上的單推. Null unless it applies. */
export function supremeOf(model) {
  if (!isSupreme(model)) return null;
  const [member, ...others] = model.members;
  const total = model.totals.tickets;
  const pure = member.count === total;
  const daily = dailyOf(model, member.id);
  const eventDays = new Set(model.days.filter(day => day.dateBasis === 'event').map(day => day.date));
  const stray = total - member.count;
  return {
    member, pure,
    // Never rounds up to 100 while someone else has a ticket.
    purity: pure ? 100 : Math.floor((member.count / total) * 100),
    tickets: member.count,
    days: daily.filter(count => count > 0).length,
    totalDays: model.race.dates.length,
    partCount: model.slots.filter(slot => slot.members.some(entry => entry.id === member.id)).length,
    bestDay: Math.max(0, ...daily.filter((_, i) => eventDays.has(model.race.dates[i]))),
    stray,
    others: others.map(other => ({ name: other.name, count: other.count })),
    // One line, about the user only: nobody else is named on the poster.
    line: pure ? say('supreme.pure') : say('supreme.stray', { 數字: stray }),
  };
}
