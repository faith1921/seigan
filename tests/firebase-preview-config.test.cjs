'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const request = new Request('https://notify-preview.seigan.pages.dev/firebase-config.json');

test('Pages main keeps its existing production Firebase config asset', async () => {
  const { onRequest } = await import('../functions/firebase-config.json.js');
  const productionAsset = new Response('{"enabled":true}', { headers: { 'content-type': 'application/json' } });
  const response = await onRequest({ request, env: { CF_PAGES_BRANCH: 'main' }, next: async () => productionAsset });
  assert.equal(await response.text(), '{"enabled":true}');
});

test('Preview never falls back to the production Firebase project when isolated settings are missing or mismatched', async () => {
  const { onRequest } = await import('../functions/firebase-config.json.js');
  const base = { CF_PAGES_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PREVIEW_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48' };
  const missing = await onRequest({ request, env: base });
  assert.deepEqual(await missing.json(), { enabled: false });
  const mismatched = await onRequest({ request, env: {
    ...base, FIREBASE_PREVIEW_API_KEY: 'preview-key', FIREBASE_PREVIEW_AUTH_DOMAIN: 'seigan48.firebaseapp.com',
    FIREBASE_PREVIEW_PROJECT_ID: 'seigan48', FIREBASE_PREVIEW_APP_ID: 'preview-app', PUSH_FIREBASE_PROJECT_ID: 'seigan48',
  } });
  assert.deepEqual(await mismatched.json(), { enabled: false });
});

test('isolated Preview Firebase config is served only when Auth and push token verification share the dedicated project', async () => {
  const { onRequest } = await import('../functions/firebase-config.json.js');
  const response = await onRequest({ request, env: {
    CF_PAGES_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PREVIEW_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    FIREBASE_PREVIEW_API_KEY: 'preview-key', FIREBASE_PREVIEW_AUTH_DOMAIN: 'seigan-notify-preview.firebaseapp.com',
    FIREBASE_PREVIEW_PROJECT_ID: 'seigan-notify-preview', FIREBASE_PREVIEW_APP_ID: 'preview-app', PUSH_FIREBASE_PROJECT_ID: 'seigan-notify-preview',
  } });
  assert.deepEqual(await response.json(), { enabled: true, firebase: {
    apiKey: 'preview-key', authDomain: 'seigan-notify-preview.firebaseapp.com', projectId: 'seigan-notify-preview', appId: 'preview-app',
  } });
  const other = await onRequest({ request, env: {
    CF_PAGES_BRANCH: 'feat/other', PUSH_PREVIEW_BRANCH: 'codex/pro-notify-preview-20261019', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    FIREBASE_PREVIEW_API_KEY: 'preview-key', FIREBASE_PREVIEW_AUTH_DOMAIN: 'seigan-notify-preview.firebaseapp.com',
    FIREBASE_PREVIEW_PROJECT_ID: 'seigan-notify-preview', FIREBASE_PREVIEW_APP_ID: 'preview-app', PUSH_FIREBASE_PROJECT_ID: 'seigan-notify-preview',
  } });
  assert.deepEqual(await other.json(), { enabled: false }, 'preview auth config is reserved for the dedicated integration branch');
});
