'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

test('deployment surface: service worker and push API are public, every server-side file and data file stays private', async () => {
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  for (const ok of ['/sw.js', '/api/push/config', '/api/push/subscribe', '/api/push/source/akb48-69th.json', '/api/push/source/push-schedule.json', '/src/push/client.mjs', '/src/ui/notification-center.mjs']) assert.equal(isPublicSitePath(ok), true, ok);
  for (const hidden of ['/migrations/push/0001_init.sql', '/snapshots/push-schedule.json', '/snapshots/push-schedule.synthetic.json', '/src/deploy/push/api.mjs', '/src/deploy/push/webpush.mjs', '/api/push/', '/api/push/a/b', '/api/push/Config', '/api/push/dispatch', '/api/push/source/other.json', '/api/push/source/push-schedule.synthetic.json', '/api/push/%2e%2e', '/SW.js', '/sw.js/', '/tests/helpers/push-world.mjs', '/docs/web-push-preview.md', '/functions/api/push/[[path]].js']) {
    assert.equal(isPublicSitePath(hidden), false, hidden);
  }
});

test('the retired public dispatch workflow and Pages cron bridge are absent', () => {
  for (const file of [
    '.github/workflows/push-preview-dispatch.yml',
    'tools/push-cron/worker.mjs', 'tools/push-cron/wrangler.toml', 'tools/push-cron/wrangler.production.toml',
  ]) assert.equal(fs.existsSync(file), false, file);
});

test('_routes.json lists the new static files so page loads do not invoke a Function', () => {
  const routes = JSON.parse(fs.readFileSync('_routes.json', 'utf8'));
  for (const file of ['/sw.js', '/src/push/client.mjs', '/src/ui/notification-center.mjs']) assert.ok(routes.exclude.includes(file), file);
  assert.ok(!routes.exclude.some(entry => entry.startsWith('/api/push') || entry.startsWith('/src/deploy') || entry.includes('snapshots/push')));
});

test('CSP stays strict: workers from this origin only, exact Preview Auth origin and Google Trusted Types policies', () => {
  const csp = fs.readFileSync('_headers', 'utf8').split('\n').find(line => line.includes('Content-Security-Policy:'));
  assert.match(csp, /worker-src 'self';/);
  assert.match(csp, /trusted-types ticketly-ui ticketly-xml ticketly-sw gapi#gapi goog#html default;/);
  assert.match(csp, /frame-src https:\/\/seigan48\.firebaseapp\.com https:\/\/seigan48-preview\.firebaseapp\.com 'self'/);
  assert.match(csp, /connect-src 'self' https:\/\/firestore\.googleapis\.com https:\/\/identitytoolkit\.googleapis\.com https:\/\/securetoken\.googleapis\.com https:\/\/www\.googleapis\.com;/, 'the browser never talks to a push service directly from page code; push services are called by the server');
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|script-src[^;]*\*/);
});

test('the Pages Function mounts the push API and the middleware still guards it', () => {
  const source = fs.readFileSync('functions/api/push/[[path]].js', 'utf8');
  assert.match(source, /PUSH_BACKEND_URL/);
  assert.match(source, /CF_PAGES_BRANCH/);
  assert.doesNotMatch(source, /PUSH_PROXY_TOKEN|x-seigan-push-proxy-token/);
  assert.match(fs.readFileSync('functions/_middleware.js', 'utf8'), /pathname\.startsWith\('\/api\/'\) \? withSecurityHeaders/);
});

test('no secrets, private keys or real subscription endpoints are committed with the push feature', () => {
  const files = execSync(`git -C "${process.cwd()}" ls-files -co --exclude-standard`, { encoding: 'utf8', env: { ...process.env, GIT_DISCOVERY_ACROSS_FILESYSTEM: '1' } }).split('\n').filter(file => file && fs.existsSync(file) && /^(src\/(deploy\/push|push|ui)|functions|migrations|tests\/(helpers|push|browser-push)|sw\.js|docs|snapshots\/push|\.github|wrangler)/.test(file));
  assert.ok(files.length > 10);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, file);
    assert.doesNotMatch(text, /VAPID_PRIVATE_KEY\s*[=:]\s*["']?[A-Za-z0-9_-]{30,}/, file);
    // a real endpoint carries a long opaque token; test fixtures use short readable names
    for (const match of text.matchAll(/https:\/\/(?:fcm\.googleapis\.com\/fcm\/send|updates\.push\.services\.mozilla\.com\/wpush|web\.push\.apple\.com)\/([A-Za-z0-9_:-]+)/g)) {
      assert.ok(match[1].length < 40, `${file}: looks like a real push endpoint`);
    }
  }
});

test('wrangler / Pages config never binds the push database or VAPID secrets for Production', () => {
  assert.equal(fs.existsSync('wrangler.toml'), false, 'resources are bound in the Cloudflare dashboard for the Preview environment only');
  assert.match(fs.readFileSync('deploy/push-preview/compose.yaml', 'utf8'), /PUSH_ENV: preview/);
  const docs = fs.readFileSync('docs/web-push-preview.md', 'utf8');
  assert.match(docs, /Preview/);
  assert.match(docs, /GO \/ NO-GO|NO-GO/);
});

test('a Production Pages branch stays disabled even if Preview secrets and PUSH_ENV are accidentally present', async () => {
  const { pushRuntime } = await import('../src/deploy/push/api.mjs');
  const isolated = { PUSH_PREVIEW_ORIGIN: 'https://feat-web-push-v1.seigan.pages.dev/', PUSH_ENV: 'preview', PUSH_DB: { prepare() {} }, VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com', PUSH_DISPATCH_TOKEN: 'x'.repeat(32), PUSH_FIREBASE_PROJECT_ID: 'seigan-notify-preview', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48' };
  const preview = pushRuntime(isolated, 'https://feat-web-push-v1.seigan.pages.dev');
  const production = pushRuntime(isolated, 'https://seigan.pages.dev');
  assert.equal(preview.enabled, true);
  assert.equal(production.enabled, false);
  assert.ok(production.problems.includes('origin-mismatch'));
  const readyForPreviewFlagOnly = pushRuntime(isolated, 'https://seigan.pages.dev');
  assert.equal(readyForPreviewFlagOnly.enabled, false, 'Preview configuration alone never activates Production');
});

test('Preview requires an explicit Firebase project ID different from Production', async () => {
  const { pushRuntime } = await import('../src/deploy/push/api.mjs');
  const base = { PUSH_PREVIEW_ORIGIN: 'https://feat-web-push-v1.seigan.pages.dev', PUSH_ENV: 'preview', PUSH_DB: { prepare() {} }, VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com', PUSH_DISPATCH_TOKEN: 'x'.repeat(32), PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48' };
  assert.equal(pushRuntime(base, 'https://feat-web-push-v1.seigan.pages.dev').enabled, false, 'Preview may not fall back to a Production Firebase project');
  assert.equal(pushRuntime({ ...base, PUSH_FIREBASE_PROJECT_ID: 'seigan48' }, 'https://feat-web-push-v1.seigan.pages.dev').enabled, false, 'Preview explicitly rejects Production Firebase');
  assert.equal(pushRuntime({ ...base, PUSH_FIREBASE_PROJECT_ID: 'demo-seigan48' }, 'https://feat-web-push-v1.seigan.pages.dev').enabled, false, 'an Emulator demo project cannot activate a deployed Preview');
  assert.equal(pushRuntime({ ...base, PUSH_FIREBASE_PROJECT_ID: 'seigan-notify-preview' }, 'https://feat-web-push-v1.seigan.pages.dev').enabled, true, 'an isolated Firebase project enables Preview');
});

test('Production requires its own explicit enable flag, branch binding and database', async () => {
  const { pushRuntime } = await import('../src/deploy/push/api.mjs');
  const base = { PUSH_PRODUCTION_ORIGIN: 'https://seigan.example/', PUSH_ENV: 'production', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48', FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'push@seigan48.iam.gserviceaccount.com', private_key: 'not-used-by-runtime', project_id: 'seigan48' }), PUSH_DISPATCH_STATE_FILE: '/tmp/push-state', PUSH_DB: { prepare() {} }, VAPID_PUBLIC_KEY: 'production-public', VAPID_PRIVATE_KEY: 'production-private', VAPID_SUBJECT: 'mailto:ops@example.com', PUSH_DISPATCH_TOKEN: 'p'.repeat(32), PUSH_SNAPSHOT_SOURCE_ENABLED: 'yes', PUSH_SNAPSHOT_SYNC_TOKEN: 's'.repeat(40) };
  assert.equal(pushRuntime(base).enabled, false, 'Production remains off without the explicit release flag');
  const enabled = pushRuntime({ ...base, PUSH_PRODUCTION_ENABLED: 'yes' }, 'https://seigan.example');
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.environment, 'production');
  assert.equal(enabled.projectId, 'seigan48');
  assert.equal(enabled.dispatchPaused, true, 'delivery defaults to paused even when the service is enabled');
  assert.equal('allowed' in enabled, false, 'access is decided by the verified Pro/Admin claims, not by an environment allow-list');
  assert.equal(pushRuntime({ ...base, PUSH_PRODUCTION_ENABLED: 'yes', PUSH_FIREBASE_PROJECT_ID: 'seigan48-preview' }, 'https://seigan.example').enabled, false);
  assert.equal(pushRuntime({ ...base, PUSH_PRODUCTION_ENABLED: 'yes', FIREBASE_SERVICE_ACCOUNT_JSON: '' }, 'https://seigan.example').problems.includes('production-firebase-sweep-not-configured'), true);
  assert.equal(pushRuntime({ ...base, PUSH_PRODUCTION_ENABLED: 'yes', PUSH_DISPATCH_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no' }, 'https://seigan.example').dispatchPaused, false);
});

test('Production snapshot freshness has one fixed 25.5-hour publisher-window limit and ignores env extensions', async () => {
  const { pushRuntime } = await import('../src/deploy/push/api.mjs');
  assert.equal(pushRuntime({ PUSH_SNAPSHOT_MAX_AGE_HOURS: '168' }).maxSnapshotAgeMs, 25.5 * 60 * 60_000);
  assert.equal(pushRuntime({ PUSH_SNAPSHOT_MAX_AGE_HOURS: '1' }).maxSnapshotAgeMs, 25.5 * 60 * 60_000);
});

test('Preview Firebase configuration fails closed against the fixed Production project ID even when the comparison variable is missing', async () => {
  const { onRequest } = await import('../functions/firebase-config.json.js');
  let nextCalled = false;
  const response = await onRequest({ env: { CF_PAGES_BRANCH: 'feature/notify', PUSH_PREVIEW_BRANCH: 'feature/notify', PUSH_FIREBASE_PROJECT_ID: 'seigan48', FIREBASE_PREVIEW_API_KEY: 'api', FIREBASE_PREVIEW_AUTH_DOMAIN: 'seigan48.firebaseapp.com', FIREBASE_PREVIEW_PROJECT_ID: 'seigan48', FIREBASE_PREVIEW_APP_ID: 'app' }, next: () => { nextCalled = true; } });
  assert.deepEqual(await response.json(), { enabled: false });
  assert.equal(nextCalled, false);
  const safe = await onRequest({ env: { CF_PAGES_BRANCH: 'feature/notify', PUSH_PREVIEW_BRANCH: 'feature/notify', PUSH_FIREBASE_PROJECT_ID: 'seigan48-preview', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48', FIREBASE_PREVIEW_API_KEY: 'api', FIREBASE_PREVIEW_AUTH_DOMAIN: 'seigan48-preview.firebaseapp.com', FIREBASE_PREVIEW_PROJECT_ID: 'seigan48-preview', FIREBASE_PREVIEW_APP_ID: 'app' }, next: () => {} });
  assert.equal((await safe.json()).enabled, true);
});

test('every push module the browser loads is covered by the existing module-preload and router tests', async () => {
  const preload = fs.readFileSync('index.html', 'utf8');
  assert.match(preload, /\.\/src\/push\/client\.mjs/);
  assert.match(preload, /\.\/src\/ui\/notification-center\.mjs/);
  assert.doesNotMatch(preload.split('id="data-panel"')[1] || '', /notify|通知/, '資料與設定 has no notification card');
  assert.ok(!/<script[^>]+sw\.js/.test(preload), 'the worker is registered on demand, never on load');
  const main = fs.readFileSync('src/main.mjs', 'utf8');
  assert.doesNotMatch(main, /serviceWorker\.register/, 'registration only happens from the enable button path');
  assert.doesNotMatch(main, /requestPermission/, 'permission is only requested from the push client');
  assert.equal([...fs.readFileSync('src/push/client.mjs', 'utf8').matchAll(/requestPermission\(/g)].length, 1);
});
