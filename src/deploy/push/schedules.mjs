// Administrator-managed official schedules: validation of the form, and the preview of the notifications it will generate.
// Official AKB48 times are entered in Japan time (Asia/Tokyo); everything is stored as UTC milliseconds.
import { localToUtc, formatLocal, ZONES } from './reminders.mjs';
import { deriveAllEvents, roundsFromAdminSchedules, claimEventsFromSchedules, formatBothZones, officialUrl, newsIdFromUrl, DEFAULT_LEAD_MINUTES } from './schedule.mjs';

export const SCHEDULE_ZONE = 'Asia/Tokyo';
export const MAX_SCHEDULES = 200;
const ROUND_ID = /^[a-z0-9][a-z0-9:_-]{2,79}$/;
const strip = text => String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

const optionalLocal = (value, label) => {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value !== 'object' || typeof value.date !== 'string' || typeof value.time !== 'string') return { error: `bad-${label}` };
  const ms = localToUtc(value.date, value.time, SCHEDULE_ZONE);
  return ms === null ? { error: `bad-${label}` } : { value: ms };
};

/** input: { title, sourceUrl, roundId, start:{date,time}?, end:{date,time}?, claim:{date,time}?, leadMinutes?, notes?, status? } (all times in Japan time) */
export const CLAIM_CLOCK_SKEW_MS = 5 * 60_000;
export function validateSchedule(input, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object') return { error: 'bad-request' };
  const title = strip(input.title);
  if (!title || title.length > 80) return { error: 'bad-title' };
  const sourceUrl = officialUrl(strip(input.sourceUrl));
  if (!sourceUrl) return { error: 'bad-source-url' };             // official hosts only: every schedule is traceable to an official page
  const roundId = strip(input.roundId);
  if (!ROUND_ID.test(roundId)) return { error: 'bad-round-id' };
  const start = optionalLocal(input.start, 'start'), end = optionalLocal(input.end, 'end'), claim = optionalLocal(input.claim, 'claim');
  for (const part of [start, end, claim]) if (part.error) return { error: part.error };
  if (start.value === null && end.value === null && claim.value === null) return { error: 'no-times' };
  if (start.value !== null && end.value !== null && start.value >= end.value) return { error: 'end-before-start' };
  // The 截止前提醒 lead is fixed at 180 minutes for lottery and payment alike; it is accepted in the request only for compatibility.
  const leadMinutes = DEFAULT_LEAD_MINUTES;
  if (input.leadMinutes !== undefined && input.leadMinutes !== DEFAULT_LEAD_MINUTES) return { error: 'bad-lead' };
  // A 領券公告 is evidence-based: the source must be the official news page of that very notice, and the time is when the notice was
  // PUBLISHED (not an event date, not a guess), so it can never lie in the future.
  if (claim.value !== null) {
    if (!newsIdFromUrl(sourceUrl)) return { error: 'claim-needs-news-url' };
    if (claim.value > now + CLAIM_CLOCK_SKEW_MS) return { error: 'claim-in-future' };
  }
  const notes = strip(input.notes);
  if (notes.length > 200) return { error: 'bad-notes' };
  const status = input.status === undefined ? 'active' : input.status;
  if (!['active', 'paused', 'cancelled'].includes(status)) return { error: 'bad-status' };
  return { value: { title, sourceUrl, roundId, startAt: start.value, endAt: end.value, claimAt: claim.value, leadMinutes, notes, status } };
}

const eventLabel = { lottery_start: '抽選開始通知', lottery_soon: '截止前提醒', lottery_end: '抽選截止通知', claim_notice: '領券公告' };

/** The notifications a (candidate) schedule will generate, with their planned send times in Japan and Taiwan time. */
export function previewEvents(value, { now = Date.now(), id = 'preview' } = {}) {
  const row = { id, round_id: value.roundId, title: value.title, source_url: value.sourceUrl, start_at: value.startAt, end_at: value.endAt, claim_at: value.claimAt,
    lead_minutes: value.leadMinutes, notes: value.notes, status: 'active', updated_at: now };
  return deriveAllEvents({ rounds: roundsFromAdminSchedules([row]), claims: claimEventsFromSchedules([row]), leadMinutes: value.leadMinutes }).map(event => ({
    kind: event.kind, label: eventLabel[event.kind], title: event.title, body: event.body, fireAt: event.fireAt, when: formatBothZones(event.fireAt), eventKey: event.eventKey,
    inPast: event.fireAt <= now,
  }));
}
export { ZONES, eventLabel };

/** One schedule as the admin UI shows it: Japan-time fields for the form, Taiwan time alongside, and what each generated notification is doing. */
export function scheduleView(row, now, stateMap = new Map()) {
  const local = ms => (Number.isFinite(ms ?? NaN) ? formatLocal(ms, SCHEDULE_ZONE) : null);
  const value = { roundId: row.round_id, title: row.title, sourceUrl: row.source_url, startAt: row.start_at, endAt: row.end_at, claimAt: row.claim_at, leadMinutes: row.lead_minutes, notes: row.notes };
  const events = previewEvents(value, { now, id: row.id }).map(event => {
    const state = stateMap.get(event.eventKey);
    let status;
    if (row.status !== 'active') status = row.status;            // paused | cancelled
    else if (state && state.fanned_out_at != null) status = state.sent > 0 ? 'sent' : state.pending > 0 ? 'pending' : state.failed > 0 ? 'failed' : state.total === 0 ? 'no-device' : 'sent';
    else status = event.fireAt > now ? 'upcoming' : event.fireAt + (event.kind === 'claim_notice' ? 72 : 24) * 3600e3 > now ? 'due' : 'expired';
    return { kind: event.kind, label: event.label, title: event.title, when: event.when, fireAt: event.fireAt, status, devices: state?.sent ?? 0 };
  });
  return {
    id: row.id, roundId: row.round_id, title: row.title, sourceUrl: row.source_url, status: row.status, version: row.version, notes: row.notes, leadMinutes: row.lead_minutes,
    start: local(row.start_at), end: local(row.end_at), claim: local(row.claim_at), startAt: row.start_at, endAt: row.end_at, claimAt: row.claim_at,
    events, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
