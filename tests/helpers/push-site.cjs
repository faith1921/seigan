'use strict';
// Browser-test doubles for the push UI: a stand-in `cloud/controller.mjs` (a signed-in session driven by the test, built on the REAL auth gate)
// and a stub /api/push/* whose answers depend only on the "claims" carried by the bearer token, like the real server.
// Token format: `fake.<uid>.<role>` with role free | pro | admin. Synthetic data only.

/** ES module text served in place of /src/cloud/controller.mjs. window.__auth.signIn(uid) / signOut() drive the session;
 *  window.__claims[uid] is what the NEXT issued ID token will say (a cached token keeps its old claims until it is force-refreshed). */
function controllerSource({ uid = null, role = 'free' } = {}) {
  return `import { createAuthGate } from './auth-gate.mjs';
export async function initCloud() {
  const gate = createAuthGate({ timeoutMs: 300 });
  const claims = (window.__claims = window.__claims || {});
  const cache = new Map();
  window.__refreshes = 0;
  const userFor = id => ({ uid: id, email: '', getIdToken: async force => {
    if (force) window.__refreshes++;
    if (force || !cache.has(id)) cache.set(id, (window.__tokens && window.__tokens[id]) || 'fake.' + id + '.' + (claims[id] || 'free'));   // a test may supply real (fake-Firebase signed) ID tokens
    return cache.get(id);
  } });
  window.__auth = { signIn(id) { gate.setUser(userFor(id)); }, signOut() { cache.clear(); gate.setUser(null); } };
  window.__signInClicks = 0;
  ${uid ? `claims[${JSON.stringify(uid)}] = ${JSON.stringify(role)}; setTimeout(() => window.__auth.signIn(${JSON.stringify(uid)}), 0);` : 'setTimeout(() => gate.setUser(null), 0);'}
  return {
    getIdToken: options => gate.getIdToken(options), onAuthChange: listener => gate.onChange(listener), currentUser: () => gate.current(),
    signIn: () => { window.__signInClicks++; }, syncNow: () => false,
    assertTransfersSafe: () => Promise.resolve(), assertTransferSafe: () => Promise.resolve(), beforeDestructive: () => Promise.resolve(true), afterClear: () => Promise.resolve(),
    get active() { return false; },
  };
}
`;
}

const roleOfToken = authorization => {
  const match = /^Bearer fake\.([^.]+)\.(free|pro|admin)$/.exec(authorization || '');
  if (match) return { uid: match[1], role: match[2] };
  return /^Bearer fake-id-token$/.test(authorization || '') ? { uid: 'alice', role: 'pro' } : null;   // legacy single-token fixtures are Pro
};

/** Handles one /api/push/<route> request; returns true when it answered. `state`: { enabled, vapidPublicKey, devices (per uid), inbox, prefsFail, prefsDelayMs, requests, hits }. */
function handleApi(state, route, req, body, json) {
  state.requests.push({ route, method: req.method, auth: req.headers.authorization || '', body: body ? JSON.parse(body) : null });
  if (route === 'config') { json(200, state.enabled ? { enabled: true, vapidPublicKey: state.vapidPublicKey } : { enabled: false }); return true; }
  if (state.apiDown) { json(503, { error: 'unavailable' }); return true; }
  const who = roleOfToken(req.headers.authorization);
  if (!req.headers.authorization || !who) { json(401, { error: 'unauthenticated' }); return true; }
  if (who.role === 'free' || state.revoked?.has(who.uid)) { state.denied = (state.denied || 0) + 1; json(403, { error: 'not-pro' }); return true; }
  const devices = (state.devicesByUid ||= {})[who.uid] ||= (who.uid === 'alice' && state.devices ? state.devices : []);
  const setDevices = list => { state.devicesByUid[who.uid] = list; if (who.uid === 'alice') state.devices = list; };
  if (route === 'me') { json(200, { allowed: true, pro: true, admin: who.role === 'admin', uid: who.uid, devices }); return true; }
  if (route.startsWith('admin-')) {
    if (who.role !== 'admin') { json(403, { error: 'not-admin' }); return true; }
    json(200, route === 'admin-schedules' ? { schedules: state.schedules || [], zone: 'Asia/Tokyo' } : {}); return true;
  }
  if (route === 'subscribe') {
    const device = { id: 'dev-' + who.uid, prefs: Object.fromEntries(Object.entries(JSON.parse(body).prefs).map(([kind, enabled]) => [kind, enabled ? 1 : 0])), enabled: true };
    setDevices([device]); json(201, { device }); return true;
  }
  if (route === 'prefs') {
    if (state.prefsFail > 0) { state.prefsFail--; json(503, { error: 'unavailable', message: 'temporary' }); return true; }
    const apply = () => { for (const [k, v] of Object.entries(JSON.parse(body).prefs)) devices[0].prefs[k] = v ? 1 : 0; json(200, { prefs: devices[0].prefs }); };
    state.prefsDelayMs ? setTimeout(apply, state.prefsDelayMs) : apply(); return true;
  }
  if (route === 'unsubscribe') { setDevices([]); json(200, { ok: true }); return true; }
  if (route === 'test') { json(200, { ok: true }); return true; }
  if (route === 'inbox') { json(200, { items: (state.inboxByUid?.[who.uid]) || state.inbox || [] }); return true; }
  json(404, {}); return true;
}

module.exports = { controllerSource, handleApi, roleOfToken };
