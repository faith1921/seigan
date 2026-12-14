'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const win = ({ standalone = false, mq = false, href = 'https://firebase-preview.seigan.pages.dev/' } = {}) => {
  const location = new URL(href);
  return { location, navigator: { standalone }, matchMedia: () => ({ matches: mq }) };
};
const CONFIG = { apiKey: 'k', authDomain: 'seigan48.firebaseapp.com', projectId: 'seigan48', appId: 'a' };

test('authDomain becomes this site only inside a home-screen app over https', async () => {
  const { authConfigFor, isStandaloneApp } = await import('../src/cloud/config.mjs');
  assert.equal(isStandaloneApp(win({ standalone: true })), true);
  assert.equal(isStandaloneApp(win({ mq: true })), true);
  assert.equal(isStandaloneApp(win()), false);
  assert.equal(authConfigFor(CONFIG, win()).authDomain, 'seigan48.firebaseapp.com');
  assert.equal(authConfigFor(CONFIG, win({ standalone: true })).authDomain, 'firebase-preview.seigan.pages.dev');
  assert.equal(authConfigFor(CONFIG, win({ standalone: true, href: 'http://localhost:8788/' })).authDomain, 'seigan48.firebaseapp.com');
  assert.equal(CONFIG.authDomain, 'seigan48.firebaseapp.com', 'input config is not mutated');
});

test('Firebase auth proxy paths are public, everything near them is not', async () => {
  const { isPublicSitePath } = await import('../src/deploy/private-paths.mjs');
  for (const p of ['/__/auth/handler', '/__/auth/iframe', '/__/auth/handler.js', '/__/auth/iframe.js', '/__/firebase/init.json']) assert.equal(isPublicSitePath(p), true, p);
  for (const p of ['/__/auth/', '/__/auth/../AGENTS.md', '/__/auth//handler', '/__/other/handler', '/__/auth/a/b', '/__/auth/%2e%2e']) assert.equal(isPublicSitePath(p), false, p);
});

test('proxy forwards only GET/HEAD to the configured firebaseapp.com host and strips cookies', async () => {
  const { proxyFirebaseAuth } = await import('../src/deploy/firebase-auth-proxy.mjs');
  const env = { CF_PAGES_BRANCH: 'main', ASSETS: { fetch: async () => new Response(JSON.stringify({ firebase: { authDomain: 'seigan48.firebaseapp.com' } })) } };
  const seen = [];
  const upstream = async (url, init) => { seen.push({ url: String(url), init }); return new Response('<html>handler</html>', { status: 200, headers: { 'content-type': 'text/html', 'set-cookie': 'x=1', 'content-encoding': 'gzip' } }); };
  const res = await proxyFirebaseAuth({ request: new Request('https://site.example/__/auth/handler?apiKey=k', { headers: { cookie: 'secret=1', accept: 'text/html' } }), env }, upstream);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '<html>handler</html>');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('content-encoding'), null);
  assert.equal(seen[0].url, 'https://seigan48.firebaseapp.com/__/auth/handler?apiKey=k');
  assert.equal(seen[0].init.headers.get('cookie'), null);
  assert.equal((await proxyFirebaseAuth({ request: new Request('https://site.example/__/auth/handler', { method: 'POST', body: 'x' }), env }, upstream)).status, 405);
  assert.equal(seen.length, 1);
});

test('proxy refuses a config whose authDomain is not *.firebaseapp.com', async () => {
  const { proxyFirebaseAuth } = await import('../src/deploy/firebase-auth-proxy.mjs');
  for (const authDomain of ['evil.example.com', 'x.firebaseapp.com.evil.com', 'localhost']) {
    const env = { CF_PAGES_BRANCH: 'main', ASSETS: { fetch: async () => new Response(JSON.stringify({ firebase: { authDomain } })) } };
    const res = await proxyFirebaseAuth({ request: new Request('https://site.example/__/auth/handler'), env }, async () => { throw new Error('must not fetch'); });
    assert.equal(res.status, 404, authDomain);
  }
});

test('the sign-in code uses a redirect only in standalone mode and resumes it on load', () => {
  const src = fs.readFileSync('src/cloud/controller.mjs', 'utf8');
  assert.match(src, /isStandaloneApp\(\)\)[\s\S]*signInWithRedirect/);
  assert.match(src, /getRedirectResult/);
  assert.match(src, /sdk\.signInWithPopup/);
  assert.match(src, /function googleSignInProvider\(\)[\s\S]*setCustomParameters\(\{\s*prompt:\s*'select_account'/);
  assert.match(src, /signInWithRedirect\(auth, googleSignInProvider\(\)\)/);
  assert.match(src, /signInWithPopup\(auth, googleSignInProvider\(\)\)/);
});

test('Preview standalone auth handler uses the isolated Firebase project rather than the checked-in production asset', async () => {
  const { proxyFirebaseAuth } = await import('../src/deploy/firebase-auth-proxy.mjs');
  let productionAssetReads = 0;
  const branch = 'codex/pro-notify-preview-20261019';
  const env = {
    CF_PAGES_BRANCH: branch, PUSH_PREVIEW_BRANCH: branch,
    PUSH_FIREBASE_PROJECT_ID: 'seigan48-preview', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    FIREBASE_PREVIEW_API_KEY: 'preview-api-key', FIREBASE_PREVIEW_AUTH_DOMAIN: 'seigan48-preview.firebaseapp.com',
    FIREBASE_PREVIEW_PROJECT_ID: 'seigan48-preview', FIREBASE_PREVIEW_APP_ID: 'preview-app-id',
    ASSETS: { fetch: async () => {
      productionAssetReads += 1;
      return new Response(JSON.stringify({ enabled: true, firebase: { authDomain: 'seigan48.firebaseapp.com' } }));
    } },
  };
  const seen = [];
  const upstream = async url => {
    seen.push(String(url));
    return new Response('preview handler ok', { status: 200 });
  };
  const request = new Request('https://codex-pro-notify-preview-202.seigan.pages.dev/__/auth/handler?apiKey=preview-api-key');
  const response = await proxyFirebaseAuth({ request, env }, upstream);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'preview handler ok');
  assert.deepEqual(seen, ['https://seigan48-preview.firebaseapp.com/__/auth/handler?apiKey=preview-api-key']);
  assert.equal(productionAssetReads, 0, 'must not bypass Pages config function for the committed production asset');

  const missingConfig = { ...env, FIREBASE_PREVIEW_PROJECT_ID: 'seigan48' };
  assert.equal((await proxyFirebaseAuth({ request, env: missingConfig }, upstream)).status, 404);
  const unrelatedBranch = { ...env, CF_PAGES_BRANCH: 'feat/unrelated' };
  assert.equal((await proxyFirebaseAuth({ request, env: unrelatedBranch }, upstream)).status, 404);
  assert.equal(seen.length, 1, 'invalid Preview branch/config cannot reach any Firebase auth upstream');
});
