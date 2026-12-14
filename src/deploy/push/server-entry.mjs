import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createSqlitePushDb } from './sqlite-db.mjs';
import { createStore } from './store.mjs';
import { handlePushRequest, pushRuntime } from './api.mjs';
import { createPushServer, createPushSnapshotAssets, startPushScheduler } from './node-server.mjs';

const environment = process.env.PUSH_ENV === 'production' ? 'production' : 'preview';
const databasePath = resolve(process.env.PUSH_DB_PATH || `/data/push-${environment}.sqlite`);
mkdirSync(dirname(databasePath), { recursive: true });
let firebaseServiceAccountJson;
if (process.env.FIREBASE_SERVICE_ACCOUNT_FILE) {
  try { firebaseServiceAccountJson = await readFile(process.env.FIREBASE_SERVICE_ACCOUNT_FILE, 'utf8'); }
  catch (error) { console.warn('push-firebase-sweep-credential-unavailable', { code: String(error?.code || 'read-failed') }); }
}
const env = { ...process.env, ...(firebaseServiceAccountJson ? { FIREBASE_SERVICE_ACCOUNT_JSON: firebaseServiceAccountJson } : {}), PUSH_DB: createSqlitePushDb(databasePath) };
const assets = createPushSnapshotAssets(env);
const server = createPushServer(env, { assets });
const port = Number(process.env.PORT) || 8787;
const host = process.env.HOST || '0.0.0.0';
const origin = pushRuntime(env).expectedOrigin;
if (env.PUSH_ENV === 'production' && env.PUSH_PRODUCTION_ENABLED === 'yes' && env.PUSH_SNAPSHOT_SOURCE_ENABLED === 'yes')
  void assets.refresh().catch(error => console.warn('push-snapshot-refresh-failed', { code: String(error?.name || 'error') }));
const scheduler = startPushScheduler(env, {
  store: createStore(env.PUSH_DB), assets,
  dispatch: async () => {
    if (!origin) throw new Error('push-origin-not-configured');
    const request = new Request(new URL('/api/push/dispatch', origin), {
      method: 'POST', headers: { authorization: `Bearer ${env.PUSH_DISPATCH_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'live' }),
    });
    const response = await handlePushRequest({ request, env }, { assets });
    if (!response.ok) throw new Error(`dispatch-http-${response.status}`);
    const body = await response.json();
    if (body.ok !== true || body.mode !== 'live') throw new Error('dispatch-invalid-response');
  },
});
const snapshotRefresh = env.PUSH_ENV === 'production' && env.PUSH_PRODUCTION_ENABLED === 'yes' && env.PUSH_SNAPSHOT_SOURCE_ENABLED === 'yes' && !scheduler.enabled ? assets.start() : null;

server.listen(port, host, () => console.info('push-preview-listening', { host, port, scheduler: scheduler.enabled, intervalMs: scheduler.intervalMs || null }));

let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  console.info('push-preview-stopping', { signal });
  scheduler.stop();
  snapshotRefresh?.stop();
  server.close(() => { env.PUSH_DB.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
