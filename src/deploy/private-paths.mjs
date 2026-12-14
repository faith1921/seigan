import { withSecurityHeaders } from './security-headers.mjs';

// Cloudflare Pages publishes the repository root, so repository-only files (AGENTS.md, docs/,
// tests/, .github/, functions/ ...) would otherwise be downloadable. Defence in depth:
//   1. `_routes.json` sends every request to the Pages Function EXCEPT the exact static site
//      files it lists (so normal page loads never invoke a Function). Only exact file names are
//      excluded: a `/src/*` wildcard was shown to let `/src/..%2fAGENTS.md` and `/src//../AGENTS.md`
//      reach the static server. New files under src/ must be added to `_routes.json` (tests enforce it).
//   2. functions/_middleware.js is DEFAULT-DENY: only the allowlist below reaches the static
//      asset; everything else (any case, encoding, traversal or double-slash variant) gets 404.
// Cloudflare's static asset lookup is case-insensitive and tolerant of encoded paths, so
// blocking by a deny-list of repository paths is not sufficient; keep this an allowlist.
const SITE_FILES = new Set(['/', '/index.html', '/app.js', '/styles.css', '/favicon.svg', '/manifest.webmanifest', '/sw.js', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png', '/icons/brand-star.webp', '/icons/login-key.webp', '/firebase-config.json', '/vendor/firebase.js']);
const SRC_MODULE = /^\/src\/(?!deploy\/)(?:[a-z0-9-]+\/)*[a-z0-9-]+\.mjs$/;
// Bundled member photos (tools/fetch-member-photos.mjs): numeric file names only. Too many to list in _routes.json,
// so they pass through the Function and this allowlist.
const MEMBER_PHOTO = /^\/assets\/members\/[0-9]{1,6}\.jpg$/;
const SALES_API = /^\/api\/sales\/[A-Za-z0-9-]+\/[a-z]+$/;
const PUSH_API = new Set(['config', 'me', 'devices', 'inbox', 'subscribe', 'unsubscribe', 'prefs', 'test', 'admin-source-preview', 'admin-schedules', 'admin-preview', 'admin-schedule-update', 'admin-schedule-delete', 'admin-claim-now'].map(route => `/api/push/${route}`));
const PUSH_SOURCE_RELAY = /^\/api\/push\/source\/(?:akb48-69th|push-schedule)\.json$/;
const MEMBER_ROSTER_API = '/api/members/roster';
// Firebase Auth handler files, proxied same-origin by functions/__/ so home-screen apps can sign in (see firebase-auth-proxy.mjs).
const FIREBASE_AUTH_PROXY = /^\/__\/(?:auth|firebase)\/[A-Za-z0-9._-]+$/;

export function isPublicSitePath(pathname) {
  const path = String(pathname ?? '');
  // Reject anything that is not the plain canonical spelling of a site path.
  if (!path.startsWith('/') || /[%\\]|\/\/|\/\.{1,2}(?:\/|$)|[\u0000-\u001f\u007f]/.test(path)) return false;
  return SITE_FILES.has(path) || SRC_MODULE.test(path) || MEMBER_PHOTO.test(path) || SALES_API.test(path) || PUSH_API.has(path)
    || PUSH_SOURCE_RELAY.test(path) || path === MEMBER_ROSTER_API || FIREBASE_AUTH_PROXY.test(path);
}

export function isPrivateRepositoryPath(pathname) {
  return !isPublicSitePath(pathname);
}

export function privatePathResponse() {
  return withSecurityHeaders(new Response('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  }));
}
