import { hasRunnerStory } from './records.mjs';
import { say } from './wording.mjs';

/** The rules that decide which line (if any) a page shows. The wording itself lives in wording.mjs. */


/** Who rose most in the second half. Nobody who dropped off is ever singled out. */
export function yearChanges(model) {
  const delta = member => member.h2 - member.h1;
  const riserMinimum = Math.max(10, model.totals.tickets * 0.05);
  const riser = [...model.members].filter(member => delta(member) >= riserMinimum).sort((a, b) => delta(b) - delta(a))[0] || null;
  return { riser };
}

export function queueRecordName(value) {
  return say(value >= 6 ? 'runner.busiest' : 'runner.queueChanges');
}

/**
 * Everyone who first shows up in this year's records, with the month they first appeared (event dates only).
 * With older history the label says "new this year"; without it, the honest "first appeared in the records".
 */
export function firstAppearances(model) {
  const knowsHistory = model.members.some(member => member.priorYearCount !== null);
  const firstDay = model.days[0]?.date;
  const members = model.members
    .filter(member => (knowsHistory ? member.priorYearCount === 0 : member.firstDate > firstDay))
    .map(member => ({ member, month: member.firstEventDate ? Number(member.firstEventDate.slice(5, 7)) : null }))
    .sort((a, b) => (a.member.firstEventDate || '9').localeCompare(b.member.firstEventDate || '9') || b.member.count - a.member.count);
  return { knowsHistory, members, subtitleKey: knowsHistory ? 'newface.subtitle' : 'newface.subtitleFirstSeen' };
}

export const QUIP_DRY_MINIMUM = 3;

/** The self-deprecating line a share card may carry (one at most, off by default): only when the data backs it. */
export function availableQuips(model) {
  const quips = [];
  if ((model.draws?.longestDrySlots || 0) >= QUIP_DRY_MINIMUM) quips.push('dry');
  if (hasRunnerStory(model.records)) quips.push('legs');
  return quips;
}

/**
 * Signatures actually won this year, grouped by date, member and type. `total` always equals the luck page's wins.
 */
export function signCollection(model) {
  const groups = new Map();
  for (const sign of model.signs) {
    const key = JSON.stringify([sign.date, sign.memberId, sign.type]);
    const entry = groups.get(key) || { memberId: sign.memberId, type: sign.type, date: sign.date, count: 0 };
    entry.count += sign.count;
    groups.set(key, entry);
  }
  const entries = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type, 'ja') || a.memberId.localeCompare(b.memberId, 'ja'));
  const byType = {};
  for (const sign of model.signs) byType[sign.type] = (byType[sign.type] || 0) + sign.count;
  // One row per person for the signature page: this year's wins added up; most first, ties by who appeared first.
  const people = new Map();
  for (const sign of [...model.signs].sort((x, y) => x.date.localeCompare(y.date))) {
    const person = people.get(sign.memberId) || { memberId: sign.memberId, count: 0, firstDate: sign.date };
    person.count += sign.count;
    person.lastDate = sign.date;   // signs are visited in date order, so this ends on her latest
    people.set(sign.memberId, person);
  }
  const byPerson = [...people.values()].sort((x, y) => y.count - x.count || x.firstDate.localeCompare(y.firstDate) || x.memberId.localeCompare(y.memberId, 'ja'));
  return { total: Object.values(byType).reduce((sum, count) => sum + count, 0), entries, byType, byPerson };
}


/**
 * The closing line some pages end on (推しレース, 修羅場, 修羅場分享卡, 單推), in one of four modes:
 *   auto   the page's own sentence
 *   wry    one self-deprecating sentence (about me, nobody else named)
 *   custom the player's own text (falls back to the page's sentence while it is empty)
 *   off    no closing line at all
 * The mode lives in `model.view.outroMode` for this viewing only; the custom text is saved with the review.
 */
export const OUTRO_MODES = Object.freeze(['auto', 'wry', 'custom', 'off']);

export function outroMode(model) {
  return OUTRO_MODES.includes(model?.view?.outroMode) ? model.view.outroMode : 'auto';
}

/** The sentence to draw, or '' when the closing line is switched off. */
export function outroLine(model, autoSentence) {
  const mode = outroMode(model);
  if (mode === 'off') return '';
  if (mode === 'wry') return say('outro.wry');
  if (mode === 'custom') return String(model?.extras?.outroText || '').trim() || autoSentence;
  return autoSentence;
}
