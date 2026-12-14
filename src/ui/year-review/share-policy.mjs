import { fmt } from './svg.mjs';

/** Review screens keep their full model; exports receive an explicit, immutable share policy. */
export const isSharePolicy = policy => policy?.audience === 'share';
export const hidesTicketCounts = policy => isSharePolicy(policy) && !policy.showTicketCounts;
export const smallShareSample = model => model.totals.tickets < 30;

export const SHARE_TYPE_CHOICES = Object.freeze(['auto', 'solo', 'lean', 'dd', 'box', 'off']);
const SHARE_TYPE_VALUES = new Set(['solo', 'lean', 'dd', 'box']);

/** One editable line belongs to the player. Keep it one line and bound the saved draft size. */
export function normalizeShareQuote(value) {
  return Array.from(String(value || '').replace(/[\r\n\t ]+/g, ' ').trim()).slice(0, 36).join('');
}

/** Neutral ratio suggestions; the player can choose another term or turn the label off. */
export function recommendedShareType(model) {
  const total = Number(model?.totals?.tickets) || 0;
  const first = model?.members?.[0];
  if (!(total > 0) || !first) return null;
  const share = first.count / total;
  if (share >= 0.9) return 'solo';
  if (share >= 0.7) return 'lean';
  if (share >= 0.4) return 'dd';
  return 'box';
}

/** The selection is persisted with the review draft; invalid old values fall back to the current suggestion. */
export function selectedShareType(model, choice = 'auto') {
  if (choice === 'off') return null;
  if (SHARE_TYPE_VALUES.has(choice)) return choice;
  return recommendedShareType(model);
}

/** Public footer stats count event dates and distinct date/part visits, never imported-date guesses. */
export function shareActivityStats(model) {
  const days = (model.days || []).filter(day => day.activityMemberIds?.length);
  const people = new Set(days.flatMap(day => day.activityMemberIds || []));
  const slotDates = new Set((model.slots || []).map(slot => slot.date));
  const visits = (model.slots || []).length + days.filter(day => !slotDates.has(day.date)).length;
  return { days: days.length, visits, people: people.size };
}

export function sharePolicy(showTicketCounts = false) {
  return Object.freeze({ audience: 'share', showTicketCounts: Boolean(showTicketCounts) });
}

/** Absolute counts in a share are exact only after the user opts in; otherwise show a floored yearly share. */
export function ticketText(model, value, policy) {
  if (!isSharePolicy(policy) || policy.showTicketCounts) return fmt(value);
  if (smallShareSample(model)) return '';
  return `${Math.floor((value / model.totals.tickets) * 100)}%`;
}

/**
 * Labels for a whole group of values that together make up (part of) the year, e.g. every campaign. Exact counts on
 * opt-in; otherwise percentages of the full year worked out as one group: largest remainder so a full partition adds
 * up to 100, and anything with tickets shows at least 1% (never 0%). A group that is only partly on the page keeps
 * the values worked out for the whole group (no renormalising). More than 100 non-empty items cannot all have 1%:
 * the guarantee is kept for the largest 100 and the rest show 1% too, so the sum may exceed 100 there.
 */
export function ticketTexts(model, values, policy) {
  if (!isSharePolicy(policy) || policy.showTicketCounts) return values.map(value => fmt(value));
  if (smallShareSample(model)) return values.map(() => '');
  return sharePercents(values, model.totals.tickets).map(percent => `${percent}%`);
}

export function sharePercents(values, total) {
  const exact = values.map(value => (total > 0 ? (value / total) * 100 : 0));
  const base = values.map((value, i) => (value > 0 ? Math.max(1, Math.floor(exact[i])) : 0));
  const target = Math.round((values.reduce((sum, value) => sum + value, 0) / Math.max(1, total)) * 100);
  let remaining = target - base.reduce((sum, value) => sum + value, 0);
  const order = (list, key) => list.sort((a, b) => key(b) - key(a) || values[b] - values[a] || a - b);
  const all = values.map((_, i) => i);
  while (remaining > 0) {
    const [pick] = order(all.filter(i => values[i] > 0), i => exact[i] - base[i]);
    if (pick === undefined) break;
    base[pick] += 1;
    remaining -= 1;
  }
  while (remaining < 0) {
    const [pick] = order(all.filter(i => base[i] > 1), i => base[i] - exact[i]);
    if (pick === undefined) break;
    base[pick] -= 1;
    remaining += 1;
  }
  return base;
}

/** Share chart values: exact only by opt-in, otherwise quantized to 5% of the full year. */
export function ticketGeometryValue(model, value, policy) {
  if (!isSharePolicy(policy) || policy.showTicketCounts) return value;
  if (smallShareSample(model)) return null;
  return Math.floor((value / model.totals.tickets) * 20) / 20;
}

/** Small samples keep their order and use equal rank spacing; they never publish a guessed percentage. */
export function rankGeometry(rank, total) {
  return total <= 1 ? 1 : 1 - (rank / (total - 1));
}
