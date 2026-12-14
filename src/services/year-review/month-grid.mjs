import { say } from './wording.mjs';

/**
 * One representative for each month, based on distinct recorded event dates.
 * Ticket quantities never participate in selection or leave this function.
 */
export const EMPTY_MONTH_NOTES = Object.freeze([
  say('months.emptyNote1'), say('months.emptyNote2'), say('months.emptyNote3'),
]);

const codepointOrder = (left, right) => left < right ? -1 : left > right ? 1 : 0;

export const MONTH_REPRESENTATIVE_RULE = '最多不同活動日；同數依最早活動日、成員名稱 Unicode 編碼字典序、成員 ID 字典序。每個活動日每人只算一次，不看張數。';

export function normalizeMonthNote(value) {
  return Array.from(String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()).slice(0, 36).join('');
}

export const pickKey = name => String(name || '').normalize('NFKC').replace(/\s+/g, '');

/**
 * The member a player put into a month by hand. It can be someone from this year's review, someone from the member
 * directory, or an official-photo member who is not in the records at all (another group, another event).
 * `model.pickMembers` (runtime only, never saved) holds the ones whose photo was loaded.
 */
export function memberFromPick(model, pick) {
  if (!pick?.name) return null;
  const known = (model?.members || []).find(member => (pick.id && member.id === pick.id) || pickKey(member.name) === pickKey(pick.name));
  if (known) return known;
  const loaded = model?.pickMembers?.get?.(pickKey(pick.name));
  if (loaded) return loaded;
  return { id: pick.id || `pick:${pick.name}`, name: pick.name, initial: Array.from(String(pick.name).trim())[0] || '?', color: '#c9a0dc', count: 0 };
}

/** Return 12 months in calendar order, including empty months and their editable note candidates. */
export function buildMonthGrid(model, { notes = model?.monthlyNotes || {} } = {}) {
  const year = String(model?.year || 2026);
  const today = String(model?.todayJapan || `${year}-12-31`);
  const members = new Map((model?.members || []).map(member => [String(member.id), member]));
  const visits = Array.from({ length: 12 }, () => new Map());

  for (const day of model?.days || []) {
    const date = String(day?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.slice(0, 4) !== year || date > today) continue;
    const monthIndex = Number(date.slice(5, 7)) - 1;
    if (monthIndex < 0 || monthIndex >= 12) continue;
    const ids = day.dateBasis === 'event' || day.dateBasis === 'mixed'
      ? Array.isArray(day.activityMemberIds)
        ? day.activityMemberIds
        : day.dateBasis === 'event' ? (day.members || []).map(member => member.id) : []
      : [];
    for (const rawId of new Set(ids.map(String))) {
      if (!members.has(rawId)) continue;
      const month = visits[monthIndex];
      if (!month.has(rawId)) month.set(rawId, new Set());
      month.get(rawId).add(date);
    }
  }

  const hasSavedNote = (month) => Object.hasOwn(notes || {}, String(month));
  let emptySeen = 0;   // suggestions rotate over the empty months in order, so no sentence repeats more than the three allow
  return visits.map((byMember, index) => {
    const month = index + 1;
    const choices = [...byMember].map(([id, dates]) => ({
      member: members.get(id), visitDays: dates.size, firstDate: [...dates].sort()[0],
    })).sort((left, right) => right.visitDays - left.visitDays
      || left.firstDate.localeCompare(right.firstDate)
      || codepointOrder(String(left.member.name), String(right.member.name))
      || codepointOrder(String(left.member.id), String(right.member.id)));
    const picked = memberFromPick(model, model?.monthlyPicks?.[String(month)]);
    const empty = choices.length === 0 && !picked;
    const autoNote = empty ? EMPTY_MONTH_NOTES[emptySeen++ % EMPTY_MONTH_NOTES.length] : '';
    const stored = hasSavedNote(month) ? normalizeMonthNote(notes[month]) : null;
    return {
      month,
      member: picked || choices[0]?.member || null,
      manual: Boolean(picked),
      visitDays: choices[0]?.visitDays || 0,
      firstDate: choices[0]?.firstDate || '',
      empty,
      note: stored ?? autoNote,
    };
  });
}

/**
 * Short-note suggestions for each month, taken from the facts of that month's event days (day counts, people, names).
 * Ticket quantities and part counts never appear. The player picks or rewrites; nothing is applied automatically.
 */
export function monthNoteCandidates(model) {
  const year = String(model?.year || 2026);
  const today = String(model?.todayJapan || `${year}-12-31`);
  const grid = buildMonthGrid(model, { notes: {} });
  return grid.map(item => {
    const month = String(item.month).padStart(2, '0');
    const days = (model?.days || []).filter(day => String(day.date).startsWith(`${year}-${month}-`) && day.date <= today
      && (day.dateBasis === 'event' || day.dateBasis === 'mixed') && (day.activityMemberIds?.length || day.members?.length));
    if (!days.length) return [];
    const candidates = [say('months.candDays', { 天數: days.length })];
    const crowded = [...days].sort((a, b) => (b.activityMemberIds?.length || 0) - (a.activityMemberIds?.length || 0) || a.date.localeCompare(b.date))[0];
    const people = crowded.activityMemberIds?.length || 0;
    if (people >= 2) candidates.push(say('months.candPeople', { 日: Number(crowded.date.slice(8, 10)), 人數: people }));
    if (item.member && !item.manual) candidates.push(say('months.candMember', { 日: Number(item.firstDate.slice(8, 10)), 名字: item.member.name }));
    return candidates.map(normalizeMonthNote);
  });
}
