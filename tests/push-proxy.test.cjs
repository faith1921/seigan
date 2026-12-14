'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('Pages Preview fails closed until a backend origin is configured', async () => {
  const { onRequest } = await import('../functions/api/push/[[path]].js');
  const response = await onRequest({ request: new Request('https://notify-preview.seigan.pages.dev/api/push/config'), env: {}, fetch: async () => { throw new Error('must not call'); } });
  assert.equal(response.status, 503);
});

test('Pages Preview proxies same-origin API calls to the isolated backend without a shared proxy secret', async () => {
  const { onRequest } = await import('../functions/api/push/[[path]].js');
  let forwarded;
  const response = await onRequest({
    request: new Request('https://notify-preview.seigan.pages.dev/api/push/prefs?deviceId=synthetic', {
      method: 'POST', headers: { authorization: 'Bearer firebase-id-token', origin: 'https://notify-preview.seigan.pages.dev', 'content-type': 'application/json' }, body: '{"prefs":{}}',
    }),
    env: { CF_PAGES_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PREVIEW_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_ENV: 'preview', PUSH_BACKEND_URL: 'https://push-preview.example.net' },
    fetch: async request => {
      forwarded = request;
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    },
  });
  assert.equal(forwarded.url, 'https://push-preview.example.net/api/push/prefs?deviceId=synthetic');
  assert.equal(forwarded.headers.get('authorization'), 'Bearer firebase-id-token');
  assert.equal(forwarded.headers.get('origin'), 'https://notify-preview.seigan.pages.dev');
  assert.equal(await forwarded.text(), '{"prefs":{}}');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal([...response.headers].some(([name]) => name.includes('proxy-token')), false);
});

test('Preview backend configuration is inert on every other branch', async () => {
  const { onRequest } = await import('../functions/api/push/[[path]].js');
  let called = false;
  const response = await onRequest({
    request: new Request('https://another-preview.seigan.pages.dev/api/push/config'),
    env: { CF_PAGES_BRANCH: 'some-other-preview', PUSH_PREVIEW_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_ENV: 'preview', PUSH_BACKEND_URL: 'https://push-preview.example.net' },
    fetch: async () => { called = true; throw new Error('other branch must not use the shared Preview backend'); },
  });
  assert.equal(response.status, 503);
  assert.equal(called, false);
});

test('Pages never exposes the private global dispatch endpoint to either Preview or Production', async () => {
  const { onRequest } = await import('../functions/api/push/[[path]].js');
  for (const env of [
    { CF_PAGES_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PREVIEW_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_ENV: 'preview', PUSH_BACKEND_URL: 'https://push-preview.example.net' },
    { CF_PAGES_BRANCH: 'main', PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes', PUSH_PRODUCTION_ORIGIN: 'https://seigan.pages.dev', PUSH_PRODUCTION_BACKEND_URL: 'https://push-production.example.net' },
  ]) {
    let called = false;
    const response = await onRequest({ request: new Request(new URL('/api/push/dispatch', env.PUSH_PRODUCTION_ORIGIN || 'https://preview.seigan.pages.dev'), { method: 'POST' }), env, fetch: async () => { called = true; } });
    assert.equal(response.status, 404);
    assert.equal(called, false);
  }
});

test('Production Pages proxy requires main, explicit release gates, and the exact Production origin', async () => {
  const { onRequest } = await import('../functions/api/push/[[path]].js');
  let forwarded;
  const request = new Request('https://seigan.pages.dev/api/push/config');
  const base = {
    CF_PAGES_BRANCH: 'main', PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes',
    PUSH_PRODUCTION_ORIGIN: 'https://seigan.pages.dev',
    PUSH_PRODUCTION_BACKEND_URL: 'https://push-production.example.net',
  };
  const response = await onRequest({ request, env: base, fetch: async req => {
    forwarded = req;
    return new Response('{"enabled":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  assert.equal(response.status, 200);
  assert.equal(forwarded.url, 'https://push-production.example.net/api/push/config');
  assert.equal(forwarded.headers.get('origin'), 'https://seigan.pages.dev');

  for (const env of [
    { ...base, CF_PAGES_BRANCH: 'feature/other' },
    { ...base, PUSH_PRODUCTION_ENABLED: 'no' },
    { ...base, PUSH_ENV: 'preview' },
    { ...base, PUSH_PRODUCTION_ORIGIN: 'https://another.pages.dev' },
    { ...base, PUSH_PRODUCTION_BACKEND_URL: 'https://other-preview.pages.dev' },
  ]) {
    let called = false;
    const blocked = await onRequest({ request, env, fetch: async () => { called = true; throw new Error('must stay inert'); } });
    assert.equal(blocked.status, 503);
    assert.equal(called, false);
  }
});

test('published snapshot relay only serves its fixed files with the Production sync token', async () => {
  const { onRequest } = await import('../functions/api/push/[[path]].js');
  let assetPath;
  const base = {
    CF_PAGES_BRANCH: 'main', PUSH_ENV: 'production', PUSH_PRODUCTION_ENABLED: 'yes', PUSH_PRODUCTION_ORIGIN: 'https://seigan.pages.dev',
    PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: 'z'.repeat(40),
  };
  const make = (path, token = 'z'.repeat(40), env = base) => onRequest({
    request: new Request('https://seigan.pages.dev' + path, { headers: { authorization: `Bearer ${token}` } }),
    env: { ...env, ASSETS: { fetch: async request => { assetPath = new URL(request.url).pathname; return new Response('{"schemaVersion":1}', { status: 200 }); } } },
  });
  const ok = await make('/api/push/source/push-schedule.json');
  assert.equal(ok.status, 200);
  assert.equal(assetPath, '/snapshots/push-schedule.json');
  for (const blocked of [
    await make('/api/push/source/push-schedule.json', 'wrong'),
    await make('/api/push/source/push-schedule.synthetic.json'),
    await make('/api/push/source/push-schedule.json', 'z'.repeat(40), { ...base, CF_PAGES_BRANCH: 'feature/test' }),
  ]) assert.equal(blocked.status, 404);
});
