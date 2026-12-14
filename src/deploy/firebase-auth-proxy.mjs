import { onRequest as firebaseConfigResponse } from '../../functions/firebase-config.json.js';

// Same-origin proxy for Firebase Auth's handler pages (/__/auth/*, /__/firebase/*).
// Home-screen apps (iOS especially) cannot receive a sign-in result through a different site's storage, so the app uses its own
// host as Firebase `authDomain` and this function serves Firebase's own handler files from that host. Nothing is rewritten or
// stored: GET/HEAD only, no cookies or credentials forwarded, upstream host taken from the deployed firebase-config.json and
// restricted to *.firebaseapp.com.
const UPSTREAM_HOST = /^[a-z0-9-]+\.firebaseapp\.com$/;
const PASS_REQUEST_HEADERS = ['accept', 'accept-language', 'user-agent'];
const DROP_RESPONSE_HEADERS = ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection'];

export async function upstreamHostFromConfig(env, origin) {
  try {
    // ASSETS.fetch() bypasses Pages Functions. On a Preview branch it returns
    // the committed PRODUCTION firebase-config.json instead of the dynamic
    // Preview config. Reuse the same branch- and project-validated response
    // used by the site's public /firebase-config.json endpoint.
    const response = await firebaseConfigResponse({
      env,
      next: () => env.ASSETS.fetch(new Request(new URL('/firebase-config.json', origin))),
    });
    if (!response.ok) return null;
    const host = (await response.json())?.firebase?.authDomain;
    return typeof host === 'string' && UPSTREAM_HOST.test(host) ? host : null;
  } catch { return null; }
}

export async function proxyFirebaseAuth({ request, env }, fetchImpl = globalThis.fetch) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  const url = new URL(request.url);
  const host = await upstreamHostFromConfig(env, url.origin);
  if (!host) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const headers = new Headers();
  for (const name of PASS_REQUEST_HEADERS) if (request.headers.get(name)) headers.set(name, request.headers.get(name));
  const upstream = await fetchImpl(new URL(url.pathname + url.search, `https://${host}`), { method: request.method, headers, redirect: 'manual' });
  const out = new Headers(upstream.headers);
  for (const name of DROP_RESPONSE_HEADERS) out.delete(name);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}
