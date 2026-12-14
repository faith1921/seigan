/**
 * 跑步達人: six single-day feats, "who you met on the most days", the most glamorous part, and the day that
 * holds the most records. Pure.
 * `rows` are the review's counted rows (happened, attended-first, deduplicated).
 * - Single-day records skip rows whose date is only the import date, like 最大的一場.
 * - Rows without a part number count toward day records but not part records.
 * - Ties: 加權 (S×10 A×6 B×3 C×1, each person once; only for records that carry a member set), then more tickets,
 *   then the earlier date. mostPartsOnePerson and mostDays list up to three.
 *   Every record also keeps `days`: all dates that reach its value, including those that lost the tie-break.
 */
const MAX_TIED = 3;
const hasPart = row => Number.isSafeInteger(row.part) && row.part > 0;
const memberKey = row => String(row.memberId || `unknown:${row.memberName || row.id}`);

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()];
}

const tickets = rows => rows.reduce((sum, row) => sum + row.reviewCount, 0);

/** Member ids of some rows, most tickets first. */
function membersOf(rows) {
  return groupBy(rows, memberKey).map(list => ({ id: memberKey(list[0]), count: tickets(list) }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)).map(entry => entry.id);
}

const partsOf = rows => [...new Set(rows.filter(hasPart).map(row => row.part))].sort((a, b) => a - b);
/** 完売級別 weight of the distinct members in some rows (S×10, A×6, B×3, C×1; each person once). Tie-break only. */
const weightOf = rows => groupBy(rows, memberKey).reduce((sum, list) => sum + TIER_WEIGHTS[defaultTier(list[0].memberName)], 0);
// Order: the main value, then 加權 (only candidates that carry a member set have one), then tickets, date, part.
const byRank = (a, b) => b.value - a.value || (b.weight ?? 0) - (a.weight ?? 0) || b.tickets - a.tickets || a.date.localeCompare(b.date) || (a.part ?? 0) - (b.part ?? 0);
const tiedDays = (items, value) => [...new Set(items.filter(item => item.value === value).map(item => item.date))].sort();
const best = candidates => {
  const winner = candidates.filter(item => item.value > 0).sort(byRank)[0];
  return winner ? { ...winner, days: tiedDays(candidates, winner.value), tied: candidates.filter(item => item.value === winner.value).length } : null;
};

export function recordsOf(rows) {
  const dated = rows.filter(row => row.dateBasis === 'event');
  const parted = dated.filter(hasPart);
  const days = groupBy(dated, row => row.date);
  const partedDays = groupBy(parted, row => row.date);

  const mostPeople = best(days.map(list => {
    const memberIds = membersOf(list);
    return { value: memberIds.length, weight: weightOf(list), date: list[0].date, tickets: tickets(list), memberIds };
  }));

  const mostPeopleInPart = best(groupBy(parted, row => `${row.date}|${row.part}`).map(list => {
    const memberIds = membersOf(list);
    return { value: memberIds.length, weight: weightOf(list), date: list[0].date, part: list[0].part, tickets: tickets(list), memberIds };
  }));

  const personDays = groupBy(parted, row => `${row.date}|${memberKey(row)}`).map(list => ({
    value: partsOf(list).length, date: list[0].date, memberId: memberKey(list[0]), parts: partsOf(list), tickets: tickets(list),
  })).sort(byRank);
  const mostPartsOnePerson = personDays.length ? {
    value: personDays[0].value,
    days: tiedDays(personDays, personDays[0].value),
    tied: personDays.filter(item => item.value === personDays[0].value).length,
    holders: personDays.filter(item => item.value === personDays[0].value).slice(0, MAX_TIED).sort((a, b) => a.date.localeCompare(b.date)),
  } : null;

  const mostParts = best(partedDays.map(list => ({
    value: partsOf(list).length, date: list[0].date, parts: partsOf(list),
    tickets: tickets(days.find(day => day[0].date === list[0].date)),   // the whole day's tickets
  })));

  const comboCandidates = groupBy(parted, row => `${row.date}|${row.part}|${memberKey(row)}`).map(list => ({
    value: tickets(list), tickets: tickets(list), date: list[0].date, part: list[0].part, memberId: memberKey(list[0]),
  }));
  const longestCombo = best(comboCandidates);
  // Others who reached the same value, listed as plain facts next to the winner.
  if (longestCombo) longestCombo.peers = comboCandidates.filter(item => item.value === longestCombo.value
    && !(item.date === longestCombo.date && item.part === longestCombo.part && item.memberId === longestCombo.memberId))
    .sort((x, y) => x.date.localeCompare(y.date) || x.part - y.part).slice(0, 8)
    .map(({ memberId, date, part }) => ({ memberId, date, part }));

  // Queue switches: within each part, every extra member means one more queue.
  const busiest = best(partedDays.map(list => {
    const day = days.find(item => item[0].date === list[0].date);
    return {
      value: groupBy(list, row => row.part).reduce((sum, part) => sum + membersOf(part).length - 1, 0),
      date: list[0].date, people: membersOf(day).length, tickets: tickets(day),
    };
  }));

  const totalDays = new Set(rows.map(row => row.date)).size;
  const seen = groupBy(rows, memberKey)
    .map(list => ({ id: memberKey(list[0]), days: new Set(list.map(row => row.date)).size, tickets: tickets(list) }))
    .sort((a, b) => b.days - a.days || b.tickets - a.tickets || a.id.localeCompare(b.id));
  const mostDays = seen.length ? {
    days: seen[0].days, totalDays, memberIds: seen.filter(item => item.days === seen[0].days).slice(0, MAX_TIED).map(item => item.id),
    tied: seen.filter(item => item.days === seen[0].days).length,
  } : null;

  return { mostPeople, mostPeopleInPart, mostPartsOnePerson, mostParts, longestCombo, busiest, mostDays };
}

/** A record below this is not worth showing: "一日最多人: 1" is not a record. */
export const RECORD_MINIMUM = Object.freeze({ mostPeople: 2, mostPeopleInPart: 2, mostPartsOnePerson: 2, mostParts: 2, longestCombo: 3, busiest: 2 });
export function worthShowing(records, key) {
  return (records[key]?.value || 0) >= RECORD_MINIMUM[key];
}
/** 跑步達人 shows the running-around records; 同一部、同一人 shows the ones about a single part or person. */
export const HEADLINE_RECORDS = Object.freeze(['busiest', 'mostPeople', 'mostParts']);
export const FOCUS_RECORDS = Object.freeze(['mostPeopleInPart', 'longestCombo', 'mostPartsOnePerson']);
export function hasFocusStory(records) {
  return FOCUS_RECORDS.filter(key => worthShowing(records, key)).length >= 2;
}
/** The page needs at least two of them, and one that is actually running around (3 or more). */
export function hasRunnerStory(records) {
  const shown = HEADLINE_RECORDS.filter(key => worthShowing(records, key));
  return shown.length >= 2 && shown.some(key => records[key].value >= 3);
}

/** One entry per (date, part): who was queued for, and how many tickets each. */
export function slotsOf(rows) {
  return groupBy(rows.filter(row => row.dateBasis === 'event' && hasPart(row)), row => `${row.date}|${row.part}`).map(list => {
    const venues = groupBy(list.filter(row => row.venueName), row => row.venueName).sort((a, b) => tickets(b) - tickets(a));
    return {
      date: list[0].date, part: list[0].part, venue: venues[0]?.[0].venueName || '', tickets: tickets(list),
      members: membersOf(list).map(id => ({ id, count: tickets(list.filter(row => memberKey(row) === id)) })),
    };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.part - b.part);
}

/** 完売級別 defaults (68th OS盤完売表, 59/59 八人, plus the owner's own loss rate). Editable per member. */
export const TIER_WEIGHTS = Object.freeze({ S: 10, A: 6, B: 3, C: 1 });
export const DEFAULT_TIERS = Object.freeze({
  S: ['小栗有以', '佐藤綺星', '伊藤百花'],
  A: ['倉野尾成美', '秋山由奈', '八木愛月', '山内瑞葵', '下尾みう'],
  B: ['川村結衣', '新井彩永', '千葉恵里', '水島美結', '布袋百椛'],
});
const plainName = name => String(name || '').normalize('NFKC').replace(/\s+/g, '');

export function defaultTier(name) {
  const wanted = plainName(name);
  return Object.keys(DEFAULT_TIERS).find(tier => DEFAULT_TIERS[tier].some(item => plainName(item) === wanted)) || 'C';
}

/** Every part ranked by 華麗度: one weight per person (not per ticket); ties by tickets, then date. */
export function glamourRanking(model) {
  const members = new Map(model.members.map(member => [member.id, member]));
  return model.slots.map(slot => {
    const people = slot.members.map(entry => ({ ...entry, name: members.get(entry.id)?.name || '成員待確認', tier: members.get(entry.id)?.tier || 'C' }))
      .sort((a, b) => TIER_WEIGHTS[b.tier] - TIER_WEIGHTS[a.tier] || b.count - a.count);
    const counts = Object.fromEntries(Object.keys(TIER_WEIGHTS).map(tier => [tier, people.filter(person => person.tier === tier).length]));
    return { ...slot, people, counts, score: people.reduce((sum, person) => sum + TIER_WEIGHTS[person.tier], 0) };
  }).sort((a, b) => b.score - a.score || b.tickets - a.tickets || a.date.localeCompare(b.date) || a.part - b.part);
}
