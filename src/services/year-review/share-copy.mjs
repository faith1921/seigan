import { say } from './wording.mjs';

export const MONTH_REVIEW_TAGS = Object.freeze({
  early: say('months.tagEarly'),
  late: say('months.tagLate'),
});

/** Use Japan's calendar day so the tag changes with the audience's year-end window. */
export function japanToday(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** December's lower third starts on the 21st. The choice remains editable in the composer. */
export function defaultMonthReviewTag(today = japanToday()) {
  const day = Number(String(today).slice(8, 10));
  return day >= 21 ? MONTH_REVIEW_TAGS.late : MONTH_REVIEW_TAGS.early;
}

/** Build the default editable copy. Only event days may be supplied; ticket totals are never read here. */
export function buildMonthReviewPost({ language = 'zh', year = 2026, eventDays = 0, tag = defaultMonthReviewTag(), addDryLine = false, invite = true } = {}) {
  const locale = language === 'ja' ? 'ja' : 'zh';
  const days = Number.isSafeInteger(eventDays) && eventDays > 0 ? eventDays : 0;
  const sentence = say(`months.post${locale === 'ja' ? 'Ja' : 'Zh'}${days ? '' : 'NoDays'}`, { 年: year, 天數: days });
  const lines = [sentence];
  if (addDryLine) lines.push(say(locale === 'ja' ? 'months.dryJa' : 'months.dryZh'));
  // The invitation to answer back; one switch, on by default. It is text only: never on an image or a video.
  if (invite) lines.push(say(locale === 'ja' ? 'months.inviteJa' : 'months.inviteZh'));
  if (locale === 'ja') lines.push('', tag || MONTH_REVIEW_TAGS.early, say('months.brandTag'));
  return lines.join('\n');
}
