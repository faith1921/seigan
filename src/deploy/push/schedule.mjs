// Lottery-round and announcement schedule -> due notification events. Pure functions: no I/O, no clock reads.
// Principles:
//  * Only OFFICIALLY SOURCED, explicitly confirmed times can produce a notification. Unknown/unverified => no event.
//  * Sold-out statistics are never used to guess a round's start or end.
//  * An "expected claim date" is not an announcement and can never trigger the claim notification.
//  * Event keys are deterministic, so recomputation (re-runs, many workers, re-fetched notices) yields identical keys.
export const KINDS = Object.freeze(['lottery_start', 'lottery_soon', 'lottery_end', 'payment_start', 'payment_soon', 'payment_end', 'claim_reminder', 'claim_notice']);
export const DEFAULT_LEAD_MINUTES = 180;
export const CURATED_SOURCE_MAX_AGE_MS = 24 * 60 * 60_000;
// How long after its moment an event may still be announced (e.g. after an outage); older events are dropped, never sent late.
const MAX_LATE_MS = Object.freeze({ lottery_start: 24 * 3600e3, lottery_end: 24 * 3600e3, payment_start: 24 * 3600e3, payment_end: 24 * 3600e3, claim_reminder: 72 * 3600e3, claim_notice: 72 * 3600e3 });
const OFFICIAL_HOSTS = new Set(['www.akb48.co.jp', 'official-cd.akb48.co.jp', 'api-official-cd.akb48.co.jp']);
export const OFFICIAL_API_SOURCE = 'https://api-official-cd.akb48.co.jp/api/events/akb48-69th/entmasters?state=open';

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const ZONES = { tokyo: 'Asia/Tokyo', taipei: 'Asia/Taipei' };

/** Official API times are Japan wall-clock `YYYY-MM-DD HH:mm:ss` (no zone). Returns epoch ms or null. */
export function parseJstWallClock(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(text ?? ''));
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const utc = Date.UTC(year, month - 1, day, hour - 9, minute, second || 0);
  const check = new Date(utc + 9 * 3600e3);   // reject 2026-02-31, 25:00 ... by round-tripping
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  return utc;
}

export function parseIsoWithZone(text) {
  if (typeof text !== 'string' || !ISO_WITH_OFFSET.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

/** File-level human verification is separate from an event's occurrence/publishedAt time. */
export function curatedSourceFreshness(file, now = Date.now()) {
  const sourceConfirmedAt = parseIsoWithZone(file?.sourceConfirmedAt);
  const validUntil = parseIsoWithZone(file?.validUntil);
  const ageMs = Number.isFinite(sourceConfirmedAt) ? now - sourceConfirmedAt : null;
  const validityMs = Number.isFinite(sourceConfirmedAt) && Number.isFinite(validUntil) ? validUntil - sourceConfirmedAt : null;
  const collectionsValid = Array.isArray(file?.rounds) && Array.isArray(file?.announcements) && Array.isArray(file?.claimPlaceTypes);
  const fresh = file?.schemaVersion === 2 && collectionsValid && Number.isFinite(sourceConfirmedAt) && Number.isFinite(validUntil)
    && ageMs >= -5 * 60_000 && ageMs <= CURATED_SOURCE_MAX_AGE_MS
    && validityMs > 0 && validityMs <= CURATED_SOURCE_MAX_AGE_MS && now < validUntil;
  return { fresh, sourceConfirmedAt: Number.isFinite(sourceConfirmedAt) ? sourceConfirmedAt : null,
    validUntil: Number.isFinite(validUntil) ? validUntil : null, ageMs };
}

export function formatInZone(ms, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, month: Number(parts.month), day: Number(parts.day) };
}

/** "日本時間 1/17 13:00（台灣時間 1/17 12:00）" - the date is formatted per zone, so day/month/year boundaries stay correct. */
export function formatBothZones(ms) {
  const jp = formatInZone(ms, ZONES.tokyo), tw = formatInZone(ms, ZONES.taipei);
  const short = zone => `${zone.month}/${zone.day} ${zone.time}`;
  return `日本時間 ${short(jp)}（台灣時間 ${tw.date === jp.date ? tw.time : short(tw)}）`;
}

export const officialUrl = value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && OFFICIAL_HOSTS.has(url.hostname) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
};
const ROUND_ID = /^[a-z0-9][a-z0-9:_-]{2,79}$/;

/** Rounds from the published official sales snapshot (`entmasters?state=open`, the same data the 販售情報 tab shows). */
export function roundsFromSalesSnapshot(snapshot, slug = 'akb48-69th') {
  const confirmedAt = Date.parse(snapshot?.fetchedAt);
  if (!Number.isFinite(confirmedAt) || !Array.isArray(snapshot?.data?.entmasters)) return [];
  return snapshot.data.entmasters.map(row => {
    const startAt = parseJstWallClock(row.entry_start_date), endAt = parseJstWallClock(row.entry_end_date);
    const paymentStartAt = parseJstWallClock(row.payment_start_date), paymentEndAt = parseJstWallClock(row.payment_end_date);
    const officialId = String(row.id ?? '');
    return {
      roundId: `${slug}:ent:${officialId}`, label: `${slug} ${row.no}`.slice(0, 120),
      startAt, endAt, paymentStartAt, paymentEndAt, status: 'open', sourceUrl: OFFICIAL_API_SOURCE, confirmedAt, origin: 'official-api',
    };
  }).filter(round => round.roundId.length <= 80 && /^akb48-69th:ent:[A-Za-z0-9_-]{1,64}$/.test(round.roundId));
}

/** Curated, officially announced rounds/notices (snapshots/push-schedule.json). Invalid entries are reported, never guessed. */
export function parseCuratedSchedule(file) {
  const problems = [], rounds = [], announcements = [], claimPlaceTypes = [];
  if (!file || ![1, 2].includes(file.schemaVersion)) return { rounds, announcements, claimPlaceTypes, problems: ['schema'] };
  for (const raw of file.rounds || []) {
    const confirmedAt = parseIsoWithZone(raw?.confirmedAt), sourceUrl = officialUrl(raw?.sourceUrl);
    const status = ['scheduled', 'open', 'closed', 'cancelled'].includes(raw?.status) ? raw.status : null;
    // The reminder lead is fixed (DEFAULT_LEAD_MINUTES): a curated file may not move it.
    if (!ROUND_ID.test(String(raw?.roundId)) || !confirmedAt || !sourceUrl || !status || (raw.reminderLeadMinutes !== undefined && raw.reminderLeadMinutes !== DEFAULT_LEAD_MINUTES)) { problems.push(`round:${raw?.roundId}`); continue; }
    rounds.push({
      roundId: raw.roundId, label: String(raw.label || raw.roundId).slice(0, 120),
      startAt: parseIsoWithZone(raw.startAt), endAt: parseIsoWithZone(raw.endAt), status, sourceUrl, confirmedAt, origin: 'curated',
      paymentStartAt: parseIsoWithZone(raw.paymentStartAt), paymentEndAt: parseIsoWithZone(raw.paymentEndAt),
    });
  }
  for (const raw of file.announcements || []) {
    const url = officialUrl(raw?.url), id = /^\/news\/detailpage\/(\d{6,12})$/.exec(url ? new URL(url).pathname : '')?.[1];
    const publishedAt = parseIsoWithZone(raw?.publishedAt), confirmedAt = parseIsoWithZone(raw?.confirmedAt);
    // Only a real, published, official notice counts. `expectedClaimDate` / estimates are deliberately not accepted here.
    if (raw?.kind !== 'withlive-claim' || !id || !publishedAt || !confirmedAt || typeof raw.title !== 'string' || !raw.title.trim()) { problems.push(`announcement:${raw?.url}`); continue; }
    announcements.push({ announcementId: id, title: raw.title.trim().slice(0, 120), url, publishedAt, confirmedAt });
  }
  for (const raw of file.claimPlaceTypes || []) {
    const sourceUrl = officialUrl(raw?.sourceUrl), confirmedAt = parseIsoWithZone(raw?.confirmedAt);
    if (typeof raw?.place !== 'string' || !raw.place.trim() || raw.place.length > 120 || !sourceUrl || !confirmedAt
      || typeof raw?.basis !== 'string' || !raw.basis.trim() || raw.basis.length > 500) { problems.push(`claim-place-type:${raw?.place}`); continue; }
    claimPlaceTypes.push({ place: raw.place.trim(), sourceUrl, confirmedAt, basis: raw.basis.trim() });
  }
  return { rounds, announcements, claimPlaceTypes, problems };
}

/** Merge by roundId and source authority. A refreshed lower-authority snapshot cannot revive a reviewed or admin-cancelled round.
 *  Payment times only ever come from the official data: a human correction of the lottery window (which has no payment fields) keeps them. */
export function mergeRounds(...lists) {
  const authority = { 'official-api': 1, curated: 2, admin: 3 };
  const byId = new Map();
  const all = lists.flat();
  for (const round of all) {
    const current = byId.get(round.roundId);
    const nextRank = authority[round.origin] || 0, currentRank = authority[current?.origin] || 0;
    if (!current || nextRank > currentRank || (nextRank === currentRank && round.confirmedAt > current.confirmedAt)) byId.set(round.roundId, round);
  }
  return [...byId.values()].map(winner => {
    if (winner.status === 'cancelled') return winner;   // a cancellation stands on its own: nothing is filled back in
    const donors = all.filter(round => round.roundId === winner.roundId && round !== winner && round.status !== 'cancelled')
      .sort((a, b) => (authority[b.origin] || 0) - (authority[a.origin] || 0) || b.confirmedAt - a.confirmedAt);
    if (!donors.length) return winner;
    const filled = { ...winner };
    // Payment times come only from the official data. A correction of the lottery window by a human (which has no payment fields) keeps them,
    // and a field the human left empty keeps the official value instead of erasing it.
    for (const field of ['paymentStartAt', 'paymentEndAt', 'startAt', 'endAt']) {
      if (Number.isFinite(filled[field])) continue;
      const donor = donors.find(round => Number.isFinite(round[field]));
      if (donor) filled[field] = donor[field];
    }
    return filled;
  });
}

const validWindow = round => Number.isFinite(round.startAt ?? NaN) && Number.isFinite(round.endAt ?? NaN) ? round.startAt < round.endAt : true;

function roundEvents(round) {
  if (round.status === 'cancelled' || round.status === 'closed' && !Number.isFinite(round.endAt) || !validWindow(round)) return [];
  const events = [];
  const base = { sourceId: round.roundId, sourceUrl: round.sourceUrl, confirmedAt: round.confirmedAt, urlTab: 'lottery' };
  const label = round.label;
  if (Number.isFinite(round.startAt) && round.status !== 'closed') {
    const expiresAt = Math.min(Number.isFinite(round.endAt) ? round.endAt : Infinity, round.startAt + MAX_LATE_MS.lottery_start);
    events.push({ ...base, kind: 'lottery_start', eventKey: `lottery_start:${round.roundId}`, fireAt: round.startAt, expiresAt,
      title: '抽選開始', body: `${label} 已開始受付${Number.isFinite(round.endAt) ? '，截止：' + formatBothZones(round.endAt) : ''}` });
  }
  if (Number.isFinite(round.endAt)) {
    events.push({ ...base, kind: 'lottery_soon', eventKey: `lottery_soon:${round.roundId}`, fireAt: round.endAt - DEFAULT_LEAD_MINUTES * 60e3, expiresAt: round.endAt, leadMinutes: DEFAULT_LEAD_MINUTES,
      title: '抽選即將截止', body: `${label} 將於 ${formatBothZones(round.endAt)} 截止，請確認申込內容。` });
    events.push({ ...base, kind: 'lottery_end', eventKey: `lottery_end:${round.roundId}`, fireAt: round.endAt, expiresAt: round.endAt + MAX_LATE_MS.lottery_end,
      title: '抽選已截止', body: `${label} 的受付已於 ${formatBothZones(round.endAt)} 截止。` });
  }
  // An impossible payment window (start not before end) is a data fault: no payment notification at all rather than a guessed one.
  const paymentOk = !(Number.isFinite(round.paymentStartAt ?? NaN) && Number.isFinite(round.paymentEndAt ?? NaN) && round.paymentStartAt >= round.paymentEndAt);
  if (paymentOk && Number.isFinite(round.paymentStartAt)) events.push({ ...base, kind: 'payment_start', eventKey: `payment_start:${round.roundId}`, fireAt: round.paymentStartAt,
    expiresAt: Math.min(Number.isFinite(round.paymentEndAt) ? round.paymentEndAt : Infinity, round.paymentStartAt + MAX_LATE_MS.payment_start),
    title: '付款開始', body: `${label} 已開始付款${Number.isFinite(round.paymentEndAt) ? `，截止：${formatBothZones(round.paymentEndAt)}` : ''}` });
  if (paymentOk && Number.isFinite(round.paymentEndAt)) {
    const fireAt = round.paymentEndAt - DEFAULT_LEAD_MINUTES * 60e3;
    events.push({ ...base, kind: 'payment_soon', eventKey: `payment_soon:${round.roundId}`, fireAt, expiresAt: round.paymentEndAt,
      leadMinutes: DEFAULT_LEAD_MINUTES, title: '付款即將截止', body: `${label} 將於 ${formatBothZones(round.paymentEndAt)} 截止，請確認付款。` });
    events.push({ ...base, kind: 'payment_end', eventKey: `payment_end:${round.roundId}`, fireAt: round.paymentEndAt, expiresAt: round.paymentEndAt + MAX_LATE_MS.payment_end,
      title: '付款截止', body: `${label} 的付款期限已於 ${formatBothZones(round.paymentEndAt)} 截止。` });
  }
  return events;
}

function announcementEvent(item) {
  return {
    kind: 'claim_notice', eventKey: `claim_notice:${item.announcementId}`, sourceId: `news:${item.announcementId}`, sourceUrl: item.url,
    confirmedAt: item.confirmedAt, urlTab: 'schedule', fireAt: item.publishedAt, expiresAt: item.publishedAt + MAX_LATE_MS.claim_notice,
    title: '領券公告', body: item.title,
  };
}

/** Rounds entered by administrators in the web UI (D1 `schedules`). Paused / cancelled schedules produce nothing. */
export function roundsFromAdminSchedules(rows) {
  return rows.map(row => ({
    roundId: row.round_id, label: row.title, startAt: row.start_at ?? null, endAt: row.end_at ?? null,
    status: row.status === 'active' ? 'scheduled' : 'cancelled', sourceUrl: officialUrl(row.source_url) || row.source_url,
    confirmedAt: row.updated_at, origin: 'admin',
  }));
}

/** Only exact official place labels with separately reviewed WithLIVE evidence may produce a claim reminder. */
export function claimEventsFromSalesSnapshot(snapshot, verifiedPlaceTypes = []) {
  const fetchedAt = Date.parse(snapshot?.fetchedAt), places = snapshot?.data?.places;
  if (!Number.isFinite(fetchedAt) || !Array.isArray(places)) return [];
  const allowed = new Map(verifiedPlaceTypes.map(item => [item.place, item]));
  return places.flatMap(place => {
    const proof = allowed.get(place?.place), date = /^\d{4}-\d{2}-\d{2}$/.test(place?.date || '') ? place.date : '';
    const placeId = Number(place?.place_id);
    if (!proof || !Number.isSafeInteger(placeId) || placeId <= 0 || !date || !Number.isFinite(proof.confirmedAt)) return [];
    const [year, month, day] = date.split('-').map(Number), eventDate = new Date(Date.UTC(year, month - 1, day));
    if (eventDate.getUTCFullYear() !== year || eventDate.getUTCMonth() !== month - 1 || eventDate.getUTCDate() !== day) return [];
    eventDate.setUTCDate(eventDate.getUTCDate() - 5); // Calendar days, not 120 hours.
    const fireAt = Date.UTC(eventDate.getUTCFullYear(), eventDate.getUTCMonth(), eventDate.getUTCDate(), 9); // 17:00 Asia/Taipei.
    return [{ kind: 'claim_reminder', eventKey: `claim_reminder:place:${placeId}`, sourceId: `place:${placeId}`,
      sourceUrl: proof.sourceUrl, confirmedAt: Math.min(fetchedAt, proof.confirmedAt), urlTab: 'schedule', fireAt,
      expiresAt: fireAt + MAX_LATE_MS.claim_reminder, title: '領券提醒', body: `${place.place} 活動將於五天後舉行，請前往官方網站確認領券方式。` }];
  });
}

const NEWS_PATH = /^\/news\/detailpage\/(\d{6,12})$/;
/** The official news id of a 領券公告 evidence URL, or null when the URL is not a real akb48.co.jp news page. */
export const newsIdFromUrl = value => {
  const url = officialUrl(value);
  return url ? NEWS_PATH.exec(new URL(url).pathname)?.[1] || null : null;
};

/** The 領券公告 an administrator recorded. Evidence = the official news page (source_url) + the notice's own publication time (claim_at).
 *  Keyed by the news id, so the same official notice recorded in the curated file AND by an administrator is ONE event. */
export function claimEventsFromSchedules(rows) {
  return rows.filter(row => row.status === 'active' && row.deleted_at == null && Number.isFinite(row.claim_at ?? NaN)).flatMap(row => {
    const id = newsIdFromUrl(row.source_url);
    if (!id) return [];   // no verifiable official notice -> no announcement
    return [{
      kind: 'claim_notice', eventKey: `claim_notice:${id}`, sourceId: `news:${id}`, sourceUrl: officialUrl(row.source_url),
      confirmedAt: row.updated_at, urlTab: 'schedule', fireAt: row.claim_at, expiresAt: row.claim_at + MAX_LATE_MS.claim_notice,
      title: '領券公告', body: (row.notes && row.notes.trim()) || `${row.title} 的領券公告已發布，請至官方網站確認。`,
    }];
  });
}

const dedupeByKey = events => {
  const seen = new Set();
  return events.filter(event => (seen.has(event.eventKey) ? false : (seen.add(event.eventKey), true)));
};
const allEvents = ({ rounds = [], announcements = [], claims = [] }) =>
  dedupeByKey([...rounds.flatMap(roundEvents), ...announcements.map(announcementEvent), ...claims]);

/** Every event whose moment has arrived and which has not expired, for the CURRENT (merged, corrected) data. */
export function deriveDueEvents({ rounds = [], announcements = [], claims = [], now }) {
  return allEvents({ rounds, announcements, claims }).filter(event => event.fireAt <= now && now < event.expiresAt);
}

/** Every event the current data plans, due or not, minus the ones that already expired: these are recorded ahead of time so that an
 *  official round that later leaves the `state=open` list can still deliver its remaining notifications. */
export function derivePlannedEvents({ rounds = [], announcements = [], claims = [], now }) {
  return allEvents({ rounds, announcements, claims }).filter(event => now < event.expiresAt);
}

/** All events a schedule WILL produce, whatever the time (for the admin preview and status view). */
export function deriveAllEvents({ rounds = [], claims = [] }) {
  return [...rounds.flatMap(roundEvents), ...claims].sort((a, b) => a.fireAt - b.fireAt);
}

/** A superseding occurrence (the official time was corrected AFTER the first notification was already sent) is stored as `<key>#<fireAt>`. */
export const baseEventKey = key => String(key).split('#')[0];
export const ROUND_KINDS = Object.freeze(['lottery_start', 'lottery_soon', 'lottery_end', 'payment_start', 'payment_soon', 'payment_end']);

/**
 * Lifecycle of an official `state=open` round that is no longer listed. The API has no "closed" or "cancelled" listing, so absence is
 * ambiguous and is decided by WHEN the data was captured:
 *   - captured at/after the round's recorded entry end  -> it closed normally; its remaining (e.g. payment) notifications stay valid;
 *   - captured before that end                          -> the official side withdrew it: nothing more is sent.
 * Rounds present in the current data are never retained (the current data is authoritative, including admin/curated cancellations).
 * `rows` = stored official-API event rows ({ event_key, kind, source_id, fire_at, expires_at }).
 */
export function retainedEvents(rows, { currentRoundIds, capturedAt }) {
  const byRound = new Map();
  for (const row of rows) {
    if (!ROUND_KINDS.includes(row.kind) || currentRoundIds.has(row.source_id)) continue;
    (byRound.get(row.source_id) || byRound.set(row.source_id, []).get(row.source_id)).push(row);
  }
  const retained = new Map();
  if (!Number.isFinite(capturedAt)) return retained;
  for (const group of byRound.values()) {
    const end = group.find(row => row.kind === 'lottery_end' && !row.event_key.includes('#'));
    if (!end || capturedAt < end.fire_at) continue;
    for (const row of group) retained.set(row.event_key, { fireAt: row.fire_at, expiresAt: row.expires_at });
  }
  return retained;
}

/**
 * The opposite verdict: stored official-API rounds that are absent from FRESH data captured BEFORE their recorded entry end were withdrawn.
 * Their not-yet-fired events must be forgotten for good, otherwise a snapshot captured after the deadline would wrongly read as "closed normally".
 */
export function withdrawnEventKeys(rows, { currentRoundIds, capturedAt }) {
  if (!Number.isFinite(capturedAt)) return [];
  const byRound = new Map();
  for (const row of rows) {
    if (!ROUND_KINDS.includes(row.kind) || currentRoundIds.has(row.source_id)) continue;
    (byRound.get(row.source_id) || byRound.set(row.source_id, []).get(row.source_id)).push(row);
  }
  const keys = [];
  for (const group of byRound.values()) {
    const end = group.find(row => row.kind === 'lottery_end' && !row.event_key.includes('#'));
    if (end && capturedAt < end.fire_at) keys.push(...group.map(row => row.event_key));
  }
  return keys;
}

/** Re-check an already stored event against current data right before sending (cancellations and corrected times).
 *  `stored.fireAt` must equal the currently planned time: an event whose time was corrected is superseded by its new occurrence. */
export function isEventStillValid(stored, { rounds, announcements, claims = [], retained = new Map(), now }) {
  if (!(now >= 0)) return false;
  const key = String(stored.eventKey), base = baseEventKey(key);
  const live = deriveDueEvents({ rounds, announcements, claims, now }).find(event => event.eventKey === base);
  if (live) return stored.fireAt === undefined || live.fireAt === stored.fireAt;
  const kept = retained.get(key) || retained.get(base);
  return !!kept && kept.fireAt <= now && now < kept.expiresAt && (stored.fireAt === undefined || kept.fireAt === stored.fireAt);
}
