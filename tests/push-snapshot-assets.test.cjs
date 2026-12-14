'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('Production snapshot refresh uses only the authenticated published Pages snapshot relay and persists valid updates', async t => {
  const { createPublishedSnapshotAssets } = await import('../src/deploy/push/published-snapshot-assets.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'seigan-push-snapshots-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests = [];
  const assets = createPublishedSnapshotAssets({
    origin: 'https://seigan.pages.dev', token: 's'.repeat(40), enabled: true, directory,
    now: () => Date.parse('2030-01-01T00:00:00Z'),
    fetchImpl: async request => {
      requests.push(request);
      const sales = request.url.endsWith('akb48-69th.json');
      const body = sales ? { fetchedAt: '2030-01-01T00:00:00.000Z', data: { entmasters: [] } } : { schemaVersion: 2, sourceConfirmedAt: '2030-01-01T00:00:00.000Z', validUntil: '2030-01-02T00:00:00.000Z', rounds: [], announcements: [], claimPlaceTypes: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const result = await assets.refresh();
  assert.equal(result.updated, 2);
  assert.deepEqual(requests.map(request => new URL(request.url).pathname), [
    '/api/push/source/akb48-69th.json', '/api/push/source/push-schedule.json',
  ]);
  assert.ok(requests.every(request => request.headers.get('authorization') === `Bearer ${'s'.repeat(40)}`));
  const loaded = await assets.fetch(new Request('https://seigan.pages.dev/snapshots/akb48-69th.json'));
  assert.equal(loaded.status, 200);
  assert.equal(JSON.parse(await loaded.text()).fetchedAt, '2030-01-01T00:00:00.000Z');
  assert.ok((await readFile(join(directory, 'akb48-69th.json'), 'utf8')).includes('entmasters'));
});

test('Production snapshot refresh rejects future/invalid data and does not replace the last known good file', async t => {
  const { createPublishedSnapshotAssets } = await import('../src/deploy/push/published-snapshot-assets.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'seigan-push-snapshots-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let future = true;
  const assets = createPublishedSnapshotAssets({
    origin: 'https://seigan.pages.dev', token: 's'.repeat(40), enabled: true, directory, now: () => Date.parse('2030-01-01T00:00:00Z'),
    fetchImpl: async request => new Response(JSON.stringify(request.url.endsWith('akb48-69th.json')
      ? { fetchedAt: future ? '2030-01-01T00:06:00Z' : '2030-01-01T00:00:00Z', data: { entmasters: [] } }
      : { schemaVersion: 2, sourceConfirmedAt: '2030-01-01T00:00:00.000Z', validUntil: '2030-01-02T00:00:00.000Z', rounds: [], announcements: [], claimPlaceTypes: [] }), { status: 200 }),
  });
  const rejected = await assets.refresh();
  assert.equal(rejected.updated, 1);
  assert.equal(rejected.failed, 1);
  const noFile = await assets.fetch(new Request('https://seigan.pages.dev/snapshots/akb48-69th.json'));
  assert.equal(noFile.status, 200, 'an invalid update leaves the immutable image snapshot as fallback');
  assert.notEqual(JSON.parse(await noFile.text()).fetchedAt, '2030-01-01T00:06:00Z');
  future = false;
  assert.equal((await assets.refresh()).updated, 1);
  const previous = await readFile(join(directory, 'akb48-69th.json'), 'utf8');
  future = true;
  await assets.refresh();
  assert.equal(await readFile(join(directory, 'akb48-69th.json'), 'utf8'), previous);
});
