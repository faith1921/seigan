const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});

export async function onRequest({ env = {}, next }) {
  // Main remains byte-for-byte on its checked-in production config asset. A Preview branch never falls back to that asset.
  if (env.CF_PAGES_BRANCH === 'main') return next();
  if (!env.CF_PAGES_BRANCH || env.CF_PAGES_BRANCH !== env.PUSH_PREVIEW_BRANCH) return json({ enabled: false });
  const values = [env.FIREBASE_PREVIEW_API_KEY, env.FIREBASE_PREVIEW_AUTH_DOMAIN, env.FIREBASE_PREVIEW_PROJECT_ID, env.FIREBASE_PREVIEW_APP_ID];
  const [apiKey, authDomain, projectId, appId] = values;
  const valid = env.CF_PAGES_BRANCH && env.CF_PAGES_BRANCH !== 'main'
    && values.every(value => typeof value === 'string' && value.length > 0 && value.length < 200)
    && /^[a-z0-9.-]+$/i.test(authDomain) && /^[a-z0-9-]+$/.test(projectId)
    && projectId === env.PUSH_FIREBASE_PROJECT_ID
    && env.PUSH_PRODUCTION_FIREBASE_PROJECT_ID === 'seigan48'
    && projectId !== 'seigan48' && projectId.endsWith('-preview');
  if (!valid) return json({ enabled: false });
  return json({ enabled: true, firebase: { apiKey, authDomain, projectId, appId } });
}
