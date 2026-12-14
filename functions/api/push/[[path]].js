import { readLatestPublishedSales } from '../../../src/sales/published-proxy.mjs';

const responseJson = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});
const PUSH_PROXY_ROUTES = new Set(['config', 'me', 'devices', 'inbox', 'subscribe', 'unsubscribe', 'prefs', 'test', 'admin-source-preview', 'admin-schedules', 'admin-preview', 'admin-schedule-update', 'admin-schedule-delete', 'admin-claim-now']);

function backendOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) return null;
    if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname.endsWith('.pages.dev') || /^\d+(?:\.\d+){3}$/.test(url.hostname)) return null;
    return url.origin;
  } catch { return null; }
}

function pagesOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

/** Pages Preview is a same-origin, fail-closed proxy to the isolated Rootless SQLite Preview service. */
export async function onRequest(context) {
  const { request, env = {} } = context;
  let source;
  try { source = new URL(request.url); } catch { return responseJson(400, { error: 'bad-request' }); }

  // The only unauthenticated Pages->backend data path is a read-only snapshot relay.
  // The backend calls it with a Production-only sync token and the Pages Function
  // reads from the deployed ASSETS binding, preserving the existing publisher.
  const snapshot = /^\/api\/push\/source\/(akb48-69th\.json|push-schedule\.json)$/.exec(source.pathname);
  if (source.pathname.startsWith('/api/push/source/') && !snapshot) return responseJson(404, { error: 'not-found' });
  if (source.pathname === '/api/push/dispatch') return responseJson(404, { error: 'not-found' });
  const productionOrigin = pagesOrigin(env.PUSH_PRODUCTION_ORIGIN);
  if (snapshot) {
    if (env.CF_PAGES_BRANCH !== 'main' || env.PUSH_ENV !== 'production' || env.PUSH_PRODUCTION_ENABLED !== 'yes'
      || env.PUSH_SNAPSHOT_SOURCE_ENABLED !== 'yes' || source.origin !== productionOrigin
      || !env.PUSH_SNAPSHOT_SYNC_TOKEN || String(env.PUSH_SNAPSHOT_SYNC_TOKEN).length < 32
      || request.method !== 'GET' || request.headers.get('authorization') !== `Bearer ${env.PUSH_SNAPSHOT_SYNC_TOKEN}`
      || !context.env?.ASSETS?.fetch) return responseJson(404, { error: 'not-found' });
    try {
      if (snapshot[1] === 'akb48-69th.json') {
        const { _snapshotSource, ...value } = await readLatestPublishedSales('akb48-69th', context);
        const body = JSON.stringify(value);
        if (new TextEncoder().encode(body).byteLength > 8 * 1024 * 1024)
          return responseJson(413, { error: 'snapshot-too-large' });
        return new Response(body, { status: 200, headers: {
          'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        } });
      }
      // Curated announcements remain served from the existing private Pages asset.
      const upstream = await context.env.ASSETS.fetch(new Request(new URL('/snapshots/push-schedule.json', source.origin), { method: 'GET' }));
      if (!upstream.ok) return responseJson(503, { error: 'snapshot-unavailable' });
      const text = await upstream.text();
      if (text.length > 8 * 1024 * 1024) return responseJson(413, { error: 'snapshot-too-large' });
      JSON.parse(text);
      return new Response(text, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    } catch { return responseJson(503, { error: 'snapshot-unavailable' }); }
  }

  let origin;
  if (env.CF_PAGES_BRANCH === 'main' && env.PUSH_ENV === 'production' && env.PUSH_PRODUCTION_ENABLED === 'yes'
    && source.origin === productionOrigin) {
    origin = backendOrigin(env.PUSH_PRODUCTION_BACKEND_URL);
  } else if (env.CF_PAGES_BRANCH && env.CF_PAGES_BRANCH === env.PUSH_PREVIEW_BRANCH && env.PUSH_ENV === 'preview') {
    origin = backendOrigin(env.PUSH_BACKEND_URL);
  }
  if (!origin) return responseJson(503, { error: 'push-backend-unavailable' });
  if (!source.pathname.startsWith('/api/push/')) return responseJson(404, { error: 'not-found' });
  if (!PUSH_PROXY_ROUTES.has(source.pathname.slice('/api/push/'.length))) return responseJson(404, { error: 'not-found' });
  const target = new URL(source.pathname + source.search, origin);
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 16 * 1024) return responseJson(413, { error: 'too-large' });
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'origin']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (headers.has('origin') && headers.get('origin') !== source.origin) return responseJson(403, { error: 'bad-origin' });
  // Same-origin GET fetches do not carry an Origin header. The branch gate above is
  // the trust boundary for this injected value; unsafe cross-origin Origins fail closed.
  if (!headers.has('origin')) headers.set('origin', source.origin);
  try {
    const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
    if (body?.byteLength > 16 * 1024) return responseJson(413, { error: 'too-large' });
    const upstream = await (context.fetch || fetch)(new Request(target, { method: request.method, headers, body, redirect: 'manual' }));
    if (upstream.status >= 300 && upstream.status < 400) return responseJson(502, { error: 'push-backend-redirect' });
    const responseHeaders = new Headers();
    for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    responseHeaders.set('cache-control', 'no-store');
    return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return responseJson(503, { error: 'preview-backend-unavailable' });
  }
}
