'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const origin = 'https://seigan.pages.dev';
const sales = fetchedAt => ({ schemaVersion: 1, slug: 'akb48-69th', fetchedAt: new Date(fetchedAt).toISOString(),
  data: { members: [], places: [], membersecs: [], entmasters: [] } });
const schedule = (confirmedAt, overrides = {}) => ({
  schemaVersion: 2,
  sourceConfirmedAt: new Date(confirmedAt).toISOString(),
  validUntil: new Date(confirmedAt + DAY).toISOString(),
  rounds: [{ roundId: 'akb48:round:1', label: 'official round', startAt: '2030-01-10T10:00:00+09:00', endAt: '2030-01-17T13:00:00+09:00', status: 'open', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/486379501', confirmedAt: new Date(confirmedAt).toISOString() }],
  announcements: [], claimPlaceTypes: [], ...overrides,
});

test('a fresh manual confirmation keeps a future-dated event; stale or missing confirmation hides curated events', async () => {
  const { loadSources } = await import('../src/deploy/push/sources.mjs');
  const now = Date.parse('2030-01-05T00:00:00Z');
  let document = schedule(now - DAY - 1, {
    announcements: [{ kind: 'withlive-claim', title: 'claim notice', url: 'https://www.akb48.co.jp/news/detailpage/486379502', publishedAt: '2030-01-05T00:00:00Z', confirmedAt: '2030-01-05T00:00:00Z' }],
    claimPlaceTypes: [{ place: 'Tokyo', sourceUrl: 'https://www.akb48.co.jp/news/detailpage/486379503', confirmedAt: '2030-01-05T00:00:00Z', basis: 'official notice' }],
  });
  const assets = { fetch: async request => {
    const path = new URL(request.url).pathname;
    return new Response(JSON.stringify(path.endsWith('push-schedule.json') ? document : sales(now)));
  } };

  const expired = await loadSources({ assets, origin, now });
  assert.equal(expired.curatedFresh, false);
  assert.deepEqual(expired.rounds, [], 'a file past validUntil cannot produce events');
  assert.deepEqual(expired.announcements, []);
  assert.deepEqual(expired.claimPlaceTypes, []);

  const workflow = await (await import('node:fs/promises')).readFile('.github/workflows/sales-snapshot-publish.yml', 'utf8');
  const runbook = await (await import('node:fs/promises')).readFile('docs/push-production-runbook.md', 'utf8');
  assert.match(workflow, /\n  schedule:[\s\S]*'30 4 \* \* \*'[\s\S]*'45 4 \* \* \*'/, 'the daily publisher runs at 12:30 and 12:45 Taiwan');
  assert.match(runbook, /30 4 \* \* \*/);
  assert.match(runbook, /45 4 \* \* \*/);
  assert.match(runbook, /失敗／資料 stale 會建立或更新 Issue/);

  document = schedule(now, { rounds: [{ ...schedule(now).rounds[0], startAt: '2030-01-10T10:00:00+09:00' }] });
  const fresh = await loadSources({ assets, origin, now });
  assert.equal(fresh.curatedFresh, true);
  assert.equal(fresh.rounds[0].startAt, Date.parse('2030-01-10T01:00:00Z'), 'event occurrence date remains separate from its recent source confirmation');

  document = { ...document, sourceConfirmedAt: undefined, validUntil: undefined };
  const unproven = await loadSources({ assets, origin, now });
  assert.equal(unproven.curatedFresh, false);
  assert.deepEqual(unproven.rounds, [], 'schema-only curated data fails closed');
});

test('expired curated schedules fail closed per record without blocking independent official sales rounds', async () => {
  const { loadSources } = await import('../src/deploy/push/sources.mjs');
  const now = Date.parse('2030-01-05T00:00:00Z');
  const cancelledId = 'akb48-69th:ent:cancelled';
  const officialRows = [
    { id: 'cancelled', no: 'cancelled round', entry_start_date: '2030-01-04 10:00:00', entry_end_date: '2030-01-10 13:00:00' },
    { id: 'active', no: 'active round', entry_start_date: '2030-01-04 10:00:00', entry_end_date: '2030-01-10 13:00:00', payment_start_date: '2030-01-11 10:00:00', payment_end_date: '2030-01-12 13:00:00' },
  ];
  const expiredSchedule = schedule(now - 2 * DAY, {
    rounds: [{ roundId: cancelledId, label: 'round cancelled by official notice', status: 'cancelled', startAt: null, endAt: null,
      sourceUrl: 'https://www.akb48.co.jp/news/detailpage/486379501', confirmedAt: new Date(now - 2 * DAY).toISOString() }],
    announcements: [{ kind: 'withlive-claim', title: 'expired claim announcement', url: 'https://www.akb48.co.jp/news/detailpage/486379502', publishedAt: new Date(now).toISOString(), confirmedAt: new Date(now).toISOString() }],
  });
  const salesFile = { fetchedAt: new Date(now).toISOString(), data: { entmasters: officialRows } };
  const assets = { fetch: async request => new Response(JSON.stringify(new URL(request.url).pathname.endsWith('push-schedule.json') ? expiredSchedule : salesFile)) };
  const loaded = await loadSources({ assets, origin, now });

  assert.equal(loaded.complete, true, 'fresh official sales is independently complete');
  assert.equal(loaded.curatedFresh, false);
  assert.deepEqual(loaded.announcements, [], 'stale human notices cannot produce events');
  assert.deepEqual(loaded.rounds.map(round => round.roundId), ['akb48-69th:ent:active'], 'a stale cancellation suppresses its matching round while unrelated official rounds continue');
  assert.equal(loaded.rounds[0].paymentEndAt, Date.parse('2030-01-12T04:00:00Z'), 'verified official payment data remains available');

  const malformedFresh = schedule(now, { rounds: [{ roundId: cancelledId, status: 'cancelled' }] });
  const incomplete = await loadSources({ assets: { fetch: async request => new Response(JSON.stringify(new URL(request.url).pathname.endsWith('push-schedule.json') ? malformedFresh : salesFile)) }, origin, now });
  assert.equal(incomplete.curatedFresh, false, 'a current confirmation does not make a malformed curated list complete');
  assert.deepEqual(incomplete.rounds.map(round => round.roundId), ['akb48-69th:ent:active'], 'an incomplete cancellation record still holds its matching official event');
});

test('a missing curated file is distinguished from an expired file so dispatch can fail closed', async () => {
  const { loadSources } = await import('../src/deploy/push/sources.mjs');
  const now = Date.parse('2030-01-05T00:00:00Z');
  const salesFile = { fetchedAt: new Date(now).toISOString(), data: { entmasters: [
    { id: 'active', no: 'active round', entry_start_date: '2030-01-04 10:00:00', entry_end_date: '2030-01-10 13:00:00' },
  ] } };
  const loaded = await loadSources({ assets: { fetch: async request => {
    if (new URL(request.url).pathname.endsWith('push-schedule.json')) return new Response('unavailable', { status: 503 });
    return new Response(JSON.stringify(salesFile));
  } }, origin, now });
  assert.equal(loaded.complete, true, 'fresh Sales completeness remains independently observable');
  assert.equal(loaded.curatedMissing, true, 'absence is explicit and cannot be mistaken for a verified empty schedule');
  assert.equal(loaded.curatedFresh, false);
  assert.deepEqual(loaded.rounds.map(round => round.roundId), ['akb48-69th:ent:active'], 'Sales records remain available to non-dispatch readers');
});

test('snapshot refresh preserves newer sales and curated LKG when the relay rolls back', async t => {
  const { createPublishedSnapshotAssets } = await import('../src/deploy/push/published-snapshot-assets.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'seigan-push-freshness-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.parse('2030-01-01T00:00:00Z');
  let responseSales = sales(now);
  let responseSchedule = schedule(now, { rounds: [{ ...schedule(now).rounds[0], status: 'cancelled' }] });
  const assets = createPublishedSnapshotAssets({
    origin, token: 's'.repeat(40), enabled: true, directory, now: () => now,
    fetchImpl: async request => new Response(JSON.stringify(request.url.endsWith('akb48-69th.json') ? responseSales : responseSchedule)),
  });

  assert.deepEqual(await assets.refresh(), { updated: 2, failed: 0, failedSources: [] });
  const salesPath = join(directory, 'akb48-69th.json');
  const schedulePath = join(directory, 'push-schedule.json');
  const goodSales = await readFile(salesPath, 'utf8');
  const goodSchedule = await readFile(schedulePath, 'utf8');

  now += HOUR;
  responseSales = sales(now - 70 * 60_000);
  responseSchedule = schedule(now - 70 * 60_000, { rounds: [{ ...schedule(now).rounds[0], status: 'open' }] });
  assert.deepEqual(await assets.refresh(), { updated: 0, failed: 2, failedSources: ['akb48-69th.json', 'push-schedule.json'] });
  assert.equal(await readFile(salesPath, 'utf8'), goodSales, 'an older API capture cannot replace the sales LKG');
  assert.equal(await readFile(schedulePath, 'utf8'), goodSchedule, 'an older confirmation cannot undo a newer cancellation');
});

test('Production snapshot status expires each source independently and rejects curated validity longer than 24 hours', async t => {
  const { createPublishedSnapshotAssets } = await import('../src/deploy/push/published-snapshot-assets.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'seigan-push-validity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.parse('2030-01-01T00:00:00Z');
  const publishedAt = now;
  let responseSchedule = schedule(now, { validUntil: new Date(now + 7 * DAY).toISOString() });
  const assets = createPublishedSnapshotAssets({
    origin, token: 's'.repeat(40), enabled: true, directory, now: () => now,
    fetchImpl: async request => new Response(JSON.stringify(request.url.endsWith('akb48-69th.json') ? sales(publishedAt) : responseSchedule)),
  });
  assert.deepEqual(await assets.refresh(), { updated: 1, failed: 1, failedSources: ['push-schedule.json'] });
  assert.equal((await assets.status()).fresh, true, 'fresh sales remains ready when no valid curated notice is available');
  assert.equal((await assets.status()).curated.fresh, false);

  responseSchedule = schedule(now);
  assert.deepEqual(await assets.refresh(), { updated: 1, failed: 0, failedSources: [] });
  assert.equal((await assets.status()).fresh, true);
  assert.equal((await assets.status(168 * HOUR)).maxAgeMs, DAY + 90 * 60_000, 'readiness uses the bounded daily publication window plus 90-minute grace');
  now += DAY + 90 * 60_000 + 1;
  const status = await assets.status();
  assert.equal(status.sales.fresh, false);
  assert.equal(status.curated.fresh, false);
  assert.equal(status.fresh, false, 'sales LKG does not stay ready beyond the daily publication window plus grace');
  assert.deepEqual(await assets.refresh(), { updated: 0, failed: 2, failedSources: ['akb48-69th.json', 'push-schedule.json'] }, 'an expired relay publication does not replace either source LKG');
});

test('fresh sales remains ready when curated notices have expired, and a stale boundary refresh adopts the new daily publication', async t => {
  const { createPublishedSnapshotAssets } = await import('../src/deploy/push/published-snapshot-assets.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'seigan-push-daily-boundary-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.parse('2030-01-01T12:30:00+08:00');
  let publishedSales = sales(now);
  assert.deepEqual(Object.keys(publishedSales.data), ['members', 'places', 'membersecs', 'entmasters'], 'the Pages consumer accepts the existing sales publisher contract');
  let publishedSchedule = schedule(now - 2 * DAY);
  let salesRequests = 0;
  let failSales = false;
  const relayRequests = [];
  const assets = createPublishedSnapshotAssets({
    origin, token: 's'.repeat(40), enabled: true, directory, now: () => now,
    fetchImpl: async request => {
      relayRequests.push(new URL(request.url));
      if (request.url.endsWith('akb48-69th.json')) { salesRequests++; return failSales ? new Response('unavailable', { status: 503 }) : new Response(JSON.stringify(publishedSales)); }
      return new Response(JSON.stringify(publishedSchedule));
    },
  });
  assert.deepEqual(await assets.refresh(), { updated: 1, failed: 1, failedSources: ['push-schedule.json'] }, 'expired curated source stays excluded while fresh sales is adopted');
  let status = await assets.status();
  assert.equal(status.fresh, true, 'readiness follows the essential official sales source');
  assert.equal(status.sales.fresh, true);
  assert.equal(status.curated.fresh, false, 'curated staleness remains visible for its own fail-closed event class');

  now += DAY + 90 * 60_000 + 1;
  status = await assets.status();
  assert.equal(status.sales.fresh, false, 'the hard cap expires after the next daily slot and 90-minute grace');
  failSales = true;
  const failed = await assets.refreshIfSalesStale();
  assert.equal(failed.failed, 2, 'a failed relay update keeps last-known-good without extending its validity');
  assert.equal((await assets.status()).sales.fresh, false, 'stale LKG remains untrusted after update failure');
  failSales = false;
  now += 5 * 60_000;
  publishedSales = sales(now);
  assert.deepEqual(await assets.refreshIfSalesStale(), { updated: 1, failed: 1, failedSources: ['push-schedule.json'] });
  status = await assets.status();
  assert.equal(status.sales.fresh, true, 'the 12:30/12:45 Pages publication can restore freshness immediately after the strict TTL boundary');
  assert.equal(status.curated.fresh, false);
  assert.equal(salesRequests, 3, 'the stale refresh fails once, then the bounded retry after cooldown succeeds');
  assert.ok(relayRequests.every(url => url.origin === origin && url.pathname.startsWith('/api/push/source/')), 'refresh reads only the deployed Pages relay, never the official API');
});

test('sales freshness matches the 12:30 Taiwan publication, 12:45 retry, and 90-minute hard grace', async () => {
  const { salesSnapshotIsStale: snapshotIsStale, SALES_SNAPSHOT_MAX_AGE_MS } = await import('../src/deploy/push/snapshot-freshness.mjs');
  const publishedAt = Date.parse('2030-01-01T12:30:00+08:00');
  assert.equal(SALES_SNAPSHOT_MAX_AGE_MS, DAY + 90 * 60_000);
  assert.equal(snapshotIsStale(publishedAt, Date.parse('2030-01-01T12:45:00+08:00')), false,
    'unchanged 12:45 verification keeps the 12:30 publication fresh');
  assert.equal(snapshotIsStale(publishedAt, Date.parse('2030-01-02T12:30:00+08:00')), false,
    'the next daily first publication is allowed to start');
  assert.equal(snapshotIsStale(publishedAt, Date.parse('2030-01-02T13:59:59+08:00')), false,
    'late publisher retries have the full bounded grace');
  assert.equal(snapshotIsStale(publishedAt, Date.parse('2030-01-02T14:00:01+08:00')), true,
    'missed 12:30 and 12:45 checks fail closed after the 90-minute grace');
  assert.equal(snapshotIsStale(Number.NaN, Date.parse('2030-01-01T12:45:00+08:00')), true,
    'an invalid timestamp never becomes fresh');
  assert.equal(snapshotIsStale(publishedAt, publishedAt - 6 * 60_000), true, 'a capture time too far in the future is untrusted');
});

test('the push freshness bound is push-local: the shared public-sales staleness rule is not changed by this branch', async () => {
  const { readFile } = require('node:fs/promises');
  const shared = await readFile(join(__dirname, '../src/sales/snapshot-schedule.mjs'), 'utf8');
  assert.doesNotMatch(shared, /SALES_SNAPSHOT_MAX_AGE_MS/, 'push limits live in src/deploy/push/snapshot-freshness.mjs');
});
