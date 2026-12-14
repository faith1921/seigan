// Reads the deployed public data through the Pages ASSETS binding (never the official site, never GitHub).
import { roundsFromSalesSnapshot, claimEventsFromSalesSnapshot, parseCuratedSchedule, curatedSourceFreshness, mergeRounds } from './schedule.mjs';

const MAX_BYTES = 1024 * 1024;

async function readJson(assets, origin, path) {
  const response = await assets.fetch(new Request(origin + path, { method: 'GET', headers: { Accept: 'application/json' } }));
  if (!response?.ok) throw new Error('source-unavailable:' + path);
  const text = await response.text();
  if (text.length > MAX_BYTES * 8) throw new Error('source-too-large:' + path);
  return JSON.parse(text);
}

/** live: official sales snapshot (entmasters) + curated official notices.  synthetic: the fake fixture only (Preview demos/tests). */
export async function loadSources({ assets, origin, synthetic = false, now = Date.now() }) {
  if (synthetic) {
    const curated = parseCuratedSchedule(await readJson(assets, origin, '/snapshots/push-schedule.synthetic.json'));
    return { rounds: curated.rounds, announcements: curated.announcements, claimPlaceTypes: curated.claimPlaceTypes, claims: [], problems: curated.problems, curatedFresh: true };
  }
  const [sales, curatedFile] = await Promise.all([
    readJson(assets, origin, '/snapshots/akb48-69th.json').catch(() => null),
    readJson(assets, origin, '/snapshots/push-schedule.json').catch(() => null),
  ]);
  const curated = parseCuratedSchedule(curatedFile);
  const curatedStatus = curatedSourceFreshness(curatedFile, now);
  const salesAvailable = !!sales && Number.isFinite(Date.parse(sales.fetchedAt)) && Array.isArray(sales.data?.entmasters);
  const curatedAvailable = !!curatedFile && curatedFile.schemaVersion === 2;
  const curatedFresh = curatedAvailable && curatedStatus.fresh && curated.problems.length === 0;
  const curatedData = curatedFresh ? curated : { rounds: [], announcements: [], claimPlaceTypes: [], problems: curated.problems };
  const salesRounds = sales ? roundsFromSalesSnapshot(sales) : [];
  // A stale human correction/cancellation must never be applied as an active event, but it must
  // continue suppressing the matching API round until a fresh reviewed schedule resolves it.
  const heldRoundIds = new Set(curatedFresh ? [] : (Array.isArray(curatedFile?.rounds) ? curatedFile.rounds : [])
    .map(round => typeof round?.roundId === 'string' ? round.roundId : '')
    .filter(roundId => /^akb48-69th:(?:ent|round):[A-Za-z0-9:_-]{1,64}$/.test(roundId)));
  const safeSalesRounds = salesRounds.filter(round => !heldRoundIds.has(round.roundId));
  return { rounds: mergeRounds(safeSalesRounds, curatedData.rounds), announcements: curatedData.announcements,
    claimPlaceTypes: curatedData.claimPlaceTypes, claims: sales ? claimEventsFromSalesSnapshot(sales, curatedData.claimPlaceTypes) : [],
    salesFetchedAt: salesAvailable ? Date.parse(sales.fetchedAt) : null,
    curatedFresh, curatedMissing: !curatedFile, curatedConfirmedAt: curatedStatus.sourceConfirmedAt, curatedValidUntil: curatedStatus.validUntil,
    heldRoundIds: [...heldRoundIds],
    problems: [...curated.problems, ...(!salesAvailable ? ['sales-unavailable'] : []), ...(!curatedAvailable ? ['curated-unavailable'] : []),
      ...(curatedAvailable && !curatedStatus.fresh ? ['curated-stale'] : []), ...(curatedAvailable && curatedStatus.fresh && curated.problems.length ? ['curated-incomplete'] : [])],
    // Official sales is independently authoritative for lottery/payment times. Missing/expired
    // curated evidence only suppresses its own event classes and held round IDs.
    complete: salesAvailable };
}
