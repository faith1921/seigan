// Drives the real /api/push handler in-process: real SQLite (D1 look-alike), fake Firebase tokens, fake push service, mutable clock.
import { readFileSync, existsSync } from 'node:fs';
import * as api from '../../src/deploy/push/api.mjs';
import * as auth from '../../src/deploy/push/auth.mjs';
import { createWorld } from './push-world.mjs';
import { createFirebaseFake } from './fake-firebase.mjs';
import { makeSubscriber } from './webpush-decrypt.mjs';

export const ORIGIN = 'https://preview.example.pages.dev';
export const DISPATCH_TOKEN = 'dispatch-token-for-tests-0123456789';

export async function setupApi({ now = Date.UTC(2030, 0, 10, 1, 0), envOverrides = {}, testers = 'alice,bob,carol,root', admins = 'root' } = {}) {
  auth.resetAuthCacheForTests();
  const world = await createWorld();
  const firebase = await createFirebaseFake('test-project');
  const env = { PUSH_ENV: 'preview', PUSH_PREVIEW_ORIGIN: ORIGIN, PUSH_DB: world.db, VAPID_PUBLIC_KEY: world.vapid.publicKey, VAPID_PRIVATE_KEY: world.vapid.privateKey, VAPID_SUBJECT: world.vapid.subject,
    PUSH_DISPATCH_TOKEN: DISPATCH_TOKEN, PUSH_DISPATCH_ENABLED: 'yes', PUSH_DISPATCH_PAUSED: 'no', PUSH_FIREBASE_PROJECT_ID: 'test-project', PUSH_PRODUCTION_FIREBASE_PROJECT_ID: 'seigan48',
    // scripted clocks jump days ahead: keep accounts "recently verified" unless a test shortens the window on purpose
    PUSH_ENTITLEMENT_TTL_HOURS: '336', ...envOverrides };
  for (const uid of testers.split(',').filter(Boolean)) firebase.setRole(uid, { seiganPro: true, seiganAdmin: admins.split(',').includes(uid) });
  let clock = now;
  const fetchImpl = async (url, init) => (String(url).includes('googleapis.com/service_accounts') ? firebase.fetchJwks() : world.fetchImpl(url, init));
  const assets = { fetch: async request => { const file = new URL(request.url).pathname.slice(1); return existsSync(file) ? new Response(readFileSync(file, 'utf8')) : new Response('no', { status: 404 }); } };
  async function call(method, route, { uid, body, token, origin = ORIGIN, headers = {} } = {}) {
    const bearer = token ?? (uid ? await firebase.token(uid, { now: clock }) : null);
    const request = new Request(`${ORIGIN}/api/push/${route}`, { method, headers: { ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...(origin && method !== 'GET' ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const response = await api.handlePushRequest({ request, env }, { now: () => clock, fetchImpl, assets });
    return { status: response.status, body: await response.json() };
  }
  async function subscribe(uid, prefs) {
    const subscriber = await makeSubscriber();
    const endpoint = `https://fcm.googleapis.com/fcm/send/api-${Math.random().toString(36).slice(2)}`;
    world.devices.set(endpoint, { subscriber, status: 201, received: [] });
    const response = await call('POST', 'subscribe', { uid, body: { subscription: { endpoint, keys: subscriber.keys }, prefs } });
    return { response, endpoint, fake: world.devices.get(endpoint), id: response.body.device?.id };
  }
  const dispatch = (body = { mode: 'live' }) => call('POST', 'dispatch', { token: DISPATCH_TOKEN, origin: null, body });
  return { world, firebase, env, call, subscribe, dispatch, setClock: value => { clock = value; }, advance: ms => { clock += ms; }, now: () => clock };
}
