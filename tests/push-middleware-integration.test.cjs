'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('Production snapshot relay allowlist survives middleware and retains authorization boundaries', async () => {
  const [{ onRequest: middleware }, { onRequest: pushFunction }] = await Promise.all([
    import('../functions/_middleware.js'), import('../functions/api/push/[[path]].js'),
  ]);
  const origin = 'https://seigan.pages.dev';
  const token = 'production-snapshot-sync-token-1234567890';
  const salesSnapshot = JSON.parse(readFileSync(join(__dirname, '../snapshots/akb48-69th.json'), 'utf8'));
  const env = {
    CF_PAGES_BRANCH: 'main', PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes',
    PUSH_PRODUCTION_ORIGIN: origin, PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: token,
    ASSETS: { fetch: async request => new Response(JSON.stringify(new URL(request.url).pathname.endsWith('akb48-69th.json') ? salesSnapshot : { path: new URL(request.url).pathname }), { status: 200 }) },
  };
  async function throughMiddleware(path, authorization) {
    const request = new Request(origin + path, { headers: authorization ? { authorization } : {} });
    let reachedFunction = false;
    const response = await middleware({ request, next: async () => {
      reachedFunction = true;
      return pushFunction({ request, env });
    } });
    return { response, reachedFunction };
  }

  for (const name of ['akb48-69th.json', 'push-schedule.json']) {
    const allowed = await throughMiddleware(`/api/push/source/${name}`, `Bearer ${token}`);
    assert.equal(allowed.reachedFunction, true, `${name} reaches the Pages Function`);
    assert.equal(allowed.response.status, 200, `${name} sync token can read the published snapshot`);
    if (name === 'akb48-69th.json') {
      const result = await allowed.response.json();
      assert.equal(result.fetchedAt, salesSnapshot.fetchedAt);
      assert.equal(result.data.membersecs.length, salesSnapshot.data.membersecs.length);
    } else assert.deepEqual(await allowed.response.json(), { path: `/snapshots/${name}` });
    const denied = await throughMiddleware(`/api/push/source/${name}`, 'Bearer wrong-token');
    assert.equal(denied.response.status, 404, `${name} rejects unauthorized sync requests`);
  }

  const dispatch = await throughMiddleware('/api/push/dispatch', `Bearer ${token}`);
  assert.equal(dispatch.response.status, 404);
  assert.equal(dispatch.reachedFunction, false, 'dispatch stays outside the middleware allowlist');
  for (const path of ['/api/push/source/other.json', '/api/push/source/push-schedule.synthetic.json', '/.env', '/src/deploy/push/api.mjs']) {
    const denied = await throughMiddleware(path, `Bearer ${token}`);
    assert.equal(denied.response.status, 404, path);
    assert.equal(denied.reachedFunction, false, `${path} does not reach a Function`);
  }
});
