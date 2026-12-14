'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let dir, model;
test.before(async () => { dir = await import('../src/services/member-directory.mjs'); model = await import('../src/domain/model.mjs'); });

const jsonResponse = (body, { ok = true, type = 'application/json; charset=utf-8' } = {}) => ({
  ok, headers: { get: name => (name.toLowerCase() === 'content-type' ? type : null) }, json: async () => body,
});
const roster = [{ member_id: 247, member_name: '秋山 由奈', team_name: 'AKB48' }, { member_id: 248, member_name: '新井 彩永', team_name: 'AKB48' }];

test('roster is read only from the same-origin snapshot endpoint and never from the official shop', async () => {
  const urls = [];
  const cache = new Map();
  const result = await dir.loadOfficialRoster({ cache, fetchImpl: async (url, init) => { urls.push([url, init]); return jsonResponse(roster); } });
  assert.deepEqual(result.members.map(m => m.name), ['秋山 由奈', '新井 彩永']);
  assert.equal(urls.length, 1);
  assert.equal(urls[0][0], '/api/members/roster');
  assert.equal(urls[0][1].credentials, 'omit');
  assert.ok(!urls.some(([url]) => /akb48\.co\.jp/.test(url)), 'no direct official-shop request');
  const failed = await dir.loadOfficialRoster({ cache, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(failed.available,false,'must never use cached browser member data when API fails');
});

test('a failing, malformed or non-JSON roster falls back safely without throwing', async () => {
  for (const fetchImpl of [
    async () => { throw new Error('offline'); },
    async () => jsonResponse([], { ok: false }),
    async () => jsonResponse({ not: 'array' }),
    async () => jsonResponse(roster, { type: 'text/html' }),
    async () => jsonResponse([{ member_id: 1 }, null, 5]),
    undefined,
  ]) {
    const result = await dir.loadOfficialRoster({ cache: new Map(), fetchImpl: fetchImpl ?? null });
    assert.deepEqual(result.members, []);
    assert.equal(result.available, false);
  }
  assert.deepEqual((await dir.loadOfficialRoster({ slug: 'unknown-slug', cache: new Map(), fetchImpl: async () => jsonResponse(roster) })).members, []);
});

test('a prior in-memory roster is not used when current API fetch fails', async () => {
  const cache = new Map();
  let now = 0;
  await dir.loadOfficialRoster({ cache, now: () => now, fetchImpl: async () => jsonResponse(roster) });
  now = 7 * 60 * 60 * 1000;
  const result = await dir.loadOfficialRoster({ cache, now: () => now, fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(result.members.length, 0);
  assert.equal(result.available, false);
});

test('directory keeps every local member, merges only exact normalised names, never fuzzy-merges', () => {
  const akiId = () => model.memberIdFor('秋山由奈');
  const local = [
    { id: akiId(), name: '秋山由奈', group: '' },
    { id: 'old', name: '卒業 太郎', group: 'AKB48' },
  ];
  const official = dir.buildMemberDirectory(local, [
    { officialId: '247', name: '秋山 由奈', team: 'AKB48' },
    { officialId: '248', name: '新井 彩永', team: 'AKB48' },
    { officialId: '300', name: '秋山 由菜', team: 'AKB48' },
  ]);
  const aki = official.find(e => e.id === akiId());
  assert.equal(aki.source, 'both');
  assert.equal(aki.officialId, '247');
  assert.ok(official.find(e => e.id === 'old'), 'former member who left the roster stays selectable');
  const arai = official.find(e => e.name === '新井 彩永');
  assert.equal(arai.source, 'official');
  assert.equal(arai.existing, false);
  assert.equal(arai.id, model.memberIdFor('新井彩永'), 'same id scheme as WithLIVE imports');
  assert.ok(official.find(e => e.name === '秋山 由菜' && e.source === 'official'), 'near-identical names are different people');
  assert.equal(official.filter(e => e.key === '秋山由奈').length, 1);
});

test('two local members with the same name are not collapsed and the roster does not pick one', () => {
  const merged = dir.buildMemberDirectory(
    [{ id: 'a', name: '山田 花', group: 'X' }, { id: 'b', name: '山田花', group: 'Y' }],
    [{ officialId: '9', name: '山田 花', team: 'Z' }]);
  assert.equal(merged.length, 2);
  assert.ok(merged.every(e => e.source === 'local' && !e.officialId));
});

test('search ignores spaces, case and full/half width and can exclude members', () => {
  const directory = dir.buildMemberDirectory([
    { id: 'a', name: '秋山 由奈' }, { id: 'b', name: '秋元 康' }, { id: 'c', name: 'ＡＢＣ　テスト' }], []);
  assert.deepEqual(dir.searchMembers(directory, '秋山由奈').map(e => e.id), ['a']);
  assert.deepEqual(dir.searchMembers(directory, '秋 山').map(e => e.id), ['a']);
  assert.deepEqual(dir.searchMembers(directory, 'abc').map(e => e.id), ['c']);
  assert.deepEqual(dir.searchMembers(directory, '秋', { excludeIds: ['a'] }).map(e => e.id), ['b']);
  assert.equal(dir.searchMembers(directory, '').length, 3);
  assert.equal(dir.searchMembers(directory, 'zzz').length, 0);
});

test('transfer directory contains ONLY official roster names; matching locals affect IDs only',()=>{
  const rows=dir.buildOfficialTransferDirectory([
    {id:'old',name:'畢業成員'},
    {id:'present',name:'秋山由奈'},
    {id:'dup1',name:'新井彩永'},{id:'dup2',name:'新井 彩永'},
  ],[
    {officialId:'247',name:'秋山 由奈',team:'AKB48'},
    {officialId:'248',name:'新井 彩永',team:'AKB48'},
  ]);
  assert.deepEqual(rows.map(x=>x.name),['秋山 由奈','新井 彩永']);
  assert.equal(rows[0].id,'present');
  assert.equal(rows[0].existing,true);
  assert.equal(rows[1].existing,false);
  assert.ok(rows.every(x=>x.source==='official'));
});
