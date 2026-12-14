// Synthetic world for Web Push tests: in-memory D1 (real SQLite), fake push service, fake devices. No network, no real data.
import { createD1 } from './d1-sqlite.mjs';
import { createStore, DEFAULT_PREFS } from '../../src/deploy/push/store.mjs';
import { makeSubscriber, decryptPayload } from './webpush-decrypt.mjs';
import { base64urlEncode } from '../../src/deploy/push/webpush.mjs';

export const T = (iso) => Date.parse(iso);
export const JST = (text) => Date.parse(text.replace(' ', 'T') + '+09:00');

export async function makeVapid() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { publicKey: base64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d, subject: 'mailto:owner@example.invalid' };
}

export async function createWorld() {
  const db = createD1();
  const store = createStore(db);
  const vapid = await makeVapid();
  const devices = new Map();      // endpoint -> { subscriber, status, received[] }
  const requests = [];
  let counter = 0;
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    const device = devices.get(url);
    if (!device) return new Response(null, { status: 404 });
    const status = typeof device.status === 'function' ? device.status() : device.status;
    if (status === 'throw') throw Object.assign(new Error('offline'), { name: 'NetworkError' });
    if (status >= 200 && status < 300) device.received.push(JSON.parse(await decryptPayload(init.body, device.subscriber)));
    return new Response(null, { status, headers: device.retryAfter ? { 'retry-after': String(device.retryAfter) } : {} });
  };
  async function addDevice(uid, { prefs, now = T('2030-01-01T00:00:00Z'), status = 201, entitled = true } = {}) {
    const subscriber = await makeSubscriber();
    const endpoint = `https://fcm.googleapis.com/fcm/send/device-${++counter}`;
    devices.set(endpoint, { subscriber, status, received: [] });
    const result = await store.upsertDevice({ uid, endpoint, ...subscriber.keys, prefs: { ...DEFAULT_PREFS, ...prefs }, label: null, now });
    // Synthetic accounts are Pro for the whole test (verified far in the future so scripted clocks never age the record out).
    if (entitled) await store.setEntitlement(uid, { pro: true, admin: false }, T('2100-01-01T00:00:00Z'));
    return { id: result.device.id, endpoint, uid, subscriber, fake: devices.get(endpoint) };
  }
  return { db, store, vapid, fetchImpl, requests, devices, addDevice };
}

export const round = (extra = {}) => ({
  roundId: 'test:round:1', label: '測試輪次', startAt: JST('2030-01-10 10:00:00'), endAt: JST('2030-01-17 13:00:00'), status: 'open',
  sourceUrl: 'https://www.akb48.co.jp/news/detailpage/900000001', confirmedAt: T('2030-01-05T00:00:00Z'), origin: 'curated', ...extra,
});
export const notice = (extra = {}) => ({ announcementId: '900000003', title: '測試領券公告', url: 'https://www.akb48.co.jp/news/detailpage/900000003', publishedAt: JST('2030-01-20 12:00:00'), confirmedAt: JST('2030-01-20 12:30:00'), ...extra });
