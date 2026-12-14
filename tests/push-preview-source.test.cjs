'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const ORIGIN = 'https://notify-preview.seigan.pages.dev';

test('isolated Node adapter reads private official publications but exposes no unrelated files or origins', async () => {
  const { createPreviewSnapshotAssets } = await import('../src/deploy/push/preview-snapshot-assets.mjs');
  const assets = createPreviewSnapshotAssets({ origin: ORIGIN });
  const response = await assets.fetch(new Request(ORIGIN + '/snapshots/akb48-69th.json'));
  assert.equal(response.status, 200);
  const publication = await response.json();
  assert.equal(publication.schemaVersion, 1);
  assert.equal(publication.slug, 'akb48-69th');
  assert.equal(Array.isArray(publication.data.entmasters), true);

  const sources = await (await import('../src/deploy/push/sources.mjs')).loadSources({
    assets, origin: ORIGIN,
  });
  assert.equal(sources.complete, true);
  assert.deepEqual(sources.problems, ['curated-stale'], 'stale manual confirmations are reported and excluded while sales data remains available');
  assert.equal(sources.curatedFresh, false);
  const { roundsFromSalesSnapshot } = await import('../src/deploy/push/schedule.mjs');
  const held = new Set(sources.heldRoundIds || []);
  const expectedIds = roundsFromSalesSnapshot(publication).filter(round => !held.has(round.roundId)).map(round => round.roundId).sort();
  assert.deepEqual(sources.rounds.map(round => round.roundId).sort(), expectedIds, 'live official rounds must match the published snapshot without reviving stale curated rounds');
  assert.equal(sources.rounds.some(round => round.origin === 'curated'), false, 'expired human-reviewed schedules must stay suppressed');
  assert.equal(sources.salesFetchedAt, Date.parse(publication.fetchedAt));

  for (const url of [
    ORIGIN + '/AGENTS.md', ORIGIN + '/snapshots/../AGENTS.md', ORIGIN + '/snapshots/unknown.json',
    ORIGIN + '/snapshots/akb48-69th.json?query=1',
    'https://api-official-cd.akb48.co.jp/snapshots/akb48-69th.json',
    'https://evil.example/snapshots/akb48-69th.json',
  ]) assert.notEqual((await assets.fetch(new Request(url))).status, 200, url);
  assert.equal((await assets.fetch(new Request(ORIGIN + '/snapshots/akb48-69th.json', { method: 'POST' }))).status, 404);
});

test('snapshot source is included in the isolated Docker image but private in Pages routing', async () => {
  const dockerfile = fs.readFileSync('deploy/push-preview/Dockerfile', 'utf8');
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  assert.match(dockerfile, /COPY .*snapshots\/akb48-69th\.json/);
  assert.equal(isPublicSitePath('/snapshots/akb48-69th.json'), false);
  assert.equal(isPublicSitePath('/snapshots/push-schedule.json'), false);
});