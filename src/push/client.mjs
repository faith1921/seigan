// Browser side of Web Push: capability detection, subscribe / unsubscribe, preferences, test notification.
// Permission is only ever requested from an explicit button press (enable()). Nothing here runs on page load except a
// read-only status check, and nothing touches IndexedDB tickets, sync or login state.
export const KINDS = Object.freeze(['lottery_start', 'lottery_soon', 'lottery_end', 'payment_start', 'payment_soon', 'payment_end', 'claim_reminder', 'claim_notice']);
export const DEFAULT_PREFS = Object.freeze({ lottery_start: true, lottery_soon: true, lottery_end: true, payment_start: false, payment_soon: false, payment_end: false, claim_reminder: false, claim_notice: true });
export const KIND_LABELS = Object.freeze({
  lottery_start: ['抽選開始', '官方新一輪申込受付開始時提醒'],
  lottery_soon: ['抽選即將截止', '預設截止前 3 小時提醒一次'],
  lottery_end: ['抽選截止', '正式受付期間結束時提醒'],
  payment_start: ['付款開始', '官方付款期間開始時提醒'],
  payment_soon: ['付款即將截止', '預設付款截止前 3 小時提醒一次'],
  payment_end: ['付款截止', '官方付款期間結束時提醒'],
  claim_reminder: ['領券提醒', '符合官方領券活動類型的活動日前 5 天，台灣時間 17:00 提醒'],
  claim_notice: ['領券公告', '官方發布 WithLIVE 領券公告時提醒'],
});
// Everything this device remembers about push is scoped to the signed-in account: `<base>:<uid>`. With nobody signed in nothing is read or
// written, so a second account on the same browser can never see (or inherit) the first account's device, draft or unsaved choices.
export const DEVICE_BASE = 'seigan48-push-device';
export const DRAFT_BASE = 'seigan48-push-prefs-draft';
export const UNSAVED_BASE = 'seigan48-push-prefs-unsaved';
export const scopedKey = (base, uid) => (uid ? `${base}:${uid}` : '');
function readDraft(store) {
  let saved = {};
  try { saved = JSON.parse(store.get(DRAFT_BASE) || '{}') || {}; } catch { saved = {}; }
  return Object.fromEntries(KINDS.map(kind => [kind, typeof saved[kind] === 'boolean' ? saved[kind] : DEFAULT_PREFS[kind]]));
}
const normalizePrefs = prefs => Object.fromEntries(KINDS.map(kind => [kind,
  typeof prefs?.[kind] === 'boolean' ? prefs[kind] : typeof prefs?.[kind] === 'number' ? prefs[kind] === 1 : DEFAULT_PREFS[kind]]));

const storeFor = w => ({
  get(key) { try { return w.localStorage?.getItem(key) || ''; } catch { return ''; } },
  set(key, value) { try { value ? w.localStorage?.setItem(key, value) : w.localStorage?.removeItem(key); } catch { /* optional convenience */ } },
});

export function urlBase64ToUint8Array(text) {
  const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - text.length % 4) % 4);
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

/** Pure: decides what the settings card should offer. `env` carries only plain facts so this is unit-testable. */
export function describeSupport(env) {
  const { ios, iosVersion = 0, standalone, hasServiceWorker, hasPush, hasNotification, permission } = env;
  if (ios && iosVersion && iosVersion < 16.4) return { state: 'unsupported', reason: 'ios-too-old' };
  if (ios && !standalone) return { state: 'ios-install-required', reason: 'ios-not-installed' };   // iOS only allows Web Push for Home Screen apps
  if (!hasServiceWorker || !hasPush || !hasNotification) return { state: 'unsupported', reason: 'no-api' };
  if (permission === 'denied') return { state: 'denied', reason: 'permission-denied' };
  return { state: permission === 'granted' ? 'ready-granted' : 'ready', reason: '' };
}

export function readEnvironment(w = globalThis) {
  const ua = w.navigator?.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (w.navigator?.platform === 'MacIntel' && w.navigator?.maxTouchPoints > 1);
  const version = /OS (\d+)[_.](\d+)/.exec(ua);
  return {
    ios, iosVersion: version ? Number(version[1]) + Number(version[2]) / 100 : 0,
    standalone: w.navigator?.standalone === true || !!w.matchMedia?.('(display-mode: standalone)')?.matches,
    hasServiceWorker: !!w.navigator?.serviceWorker, hasPush: 'PushManager' in w, hasNotification: 'Notification' in w,
    permission: 'Notification' in w ? w.Notification.permission : 'default',
  };
}

export const SUPPORT_TEXT = Object.freeze({
  'ios-not-installed': 'iPhone / iPad 需先把本站加入主畫面，並從主畫面圖示開啟，才能接收通知：Safari 點「分享」→「加入主畫面」→ 從主畫面開啟星願 → 點右上角鈴鐺 →「通知設定」（齒輪）啟用通知。',
  'ios-too-old': '此裝置的 iOS 版本過舊，需要 iOS / iPadOS 16.4 以上才支援網頁通知。',
  'no-api': '此瀏覽器不支援網頁推播通知。',
  'permission-denied': '通知權限已被封鎖。請到系統設定（iPhone：設定 → 通知 → 星願；Android / 桌面：瀏覽器網站設定）允許通知後，再回來按「啟用通知」。',
});

/**
 * createPushClient({ getToken, fetchImpl, win }) - getToken() resolves a fresh Firebase ID token or null when signed out.
 * Everything that talks to the server sends that token; the server decides identity, never this code.
 */
export function createPushClient({ getToken, getUid = () => null, fetchImpl = (...args) => fetch(...args), win = globalThis } = {}) {
  let config = null;
  let resynced = false;
  const rawStore = storeFor(win);
  const uid = () => getUid() || null;
  // Scoped storage: reads give '' and writes are dropped while nobody is signed in.
  const store = {
    get: base => { const key = scopedKey(base, uid()); return key ? rawStore.get(key) : ''; },
    set: (base, value) => { const key = scopedKey(base, uid()); if (key) rawStore.set(key, value); },
  };
  // Keys written before accounts were separated cannot be attributed to anyone. The device id is only ever ADOPTED by the account the
  // server lists it under (see status()); the rest is discarded.
  const legacyDevice = rawStore.get(DEVICE_BASE);
  for (const base of [DEVICE_BASE, DRAFT_BASE, UNSAVED_BASE]) rawStore.set(base, '');
  const lostListeners = new Set();
  let forcedFor = null;
  let sessionSeq = 0;   // bumped by resetSession(): an entitlement check that started in an older session may not consume the new one's single forced refresh
  const DEVICE_KEY = DEVICE_BASE, DRAFT_KEY = DRAFT_BASE;   // scoped to the signed-in account by `store`

  // Every request is same-origin and sends the site's cookies (`same-origin`): a deployment behind Cloudflare Access (the Preview) keeps its
  // CF_Authorization cookie on this origin, and with `omit` the request would be bounced to the Access login host, which the browser can only
  // report as an opaque network failure. `redirect: 'manual'` turns such a bounce into something we can name instead of "unreachable".
  const FETCH_OPTIONS = Object.freeze({ credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });

  /** Names what a non-JSON-API answer means. `reason` is a stable code the UI maps to guidance. */
  function classify(response) {
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400) || response.redirected) return 'access-blocked';
    return null;
  }
  async function readJson(response) {
    try { return { data: await response.json() }; } catch { return { data: null }; }
  }

  async function call(path, { method = 'GET', body, forceRefresh = false, probe = false } = {}) {
    const before = uid();
    const token = await getToken({ forceRefresh });
    // The account may change while the token is being fetched: a token belongs to whoever is signed in NOW, never to a stale caller.
    if (!token || (before && uid() !== before)) return { ok: false, status: 401, code: 'unauthenticated' };
    let response;
    try {
      response = await fetchImpl('/api/push/' + path, {
        ...FETCH_OPTIONS, method,
        headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { return { ok: false, status: 0, code: 'unreachable' }; }
    const blocked = classify(response);
    if (blocked) return { ok: false, status: response.status, code: blocked };
    const { data } = await readJson(response);
    if (!data || typeof data !== 'object') {
      // An Access / gateway page (401/403 HTML) or any other non-API answer
      return { ok: false, status: response.status, code: response.status === 401 || response.status === 403 ? 'access-blocked' : 'bad-response' };
    }
    if (response.status === 403 && data.error === 'not-pro' && !probe) for (const listener of [...lostListeners]) { try { listener(); } catch { /* a bad subscriber must not break the call */ } }
    return { ok: response.ok, status: response.status, code: data.error, message: data.message, data };
  }

  /**
   * What the SERVER says this account may use. Fail closed: anything but a positive answer is "no access".
   * A just-granted Pro is only visible in a refreshed ID token, so one "not-pro" answer is retried ONCE per account and page load with a
   * force-refreshed token (a Free user costs one extra token refresh per page load, never a loop).
   */
  async function entitlement() {
    const none = { pro: false, admin: false, uid: null, reason: 'free' };
    const seq = sessionSeq;
    const cfg = await loadConfig();
    if (!cfg.enabled) return { ...none, reason: 'disabled' };
    let me = await call('me', { probe: true });   // a probe's own "not-pro" is the answer, not a lost access (it must not cancel the retry below)
    if (me.code === 'unauthenticated') return { ...none, reason: 'signed-out' };
    if (me.code === 'not-pro') {
      const who = uid();
      if (!who || forcedFor === who || seq !== sessionSeq) return none;
      forcedFor = who;
      me = await call('me', { forceRefresh: true, probe: true });
    }
    if (me.ok && me.data?.pro === true) return { pro: true, admin: me.data.admin === true, uid: uid(), reason: '', me };
    return { ...none, reason: me.code === 'not-pro' ? 'free' : 'unavailable' };
  }

  /** The capability probe. Only a positive answer is cached; every failure and "not enabled" is probed again on the next call, and
   *  `reason` says WHY push is unavailable: disabled | unreachable | access-blocked | bad-response | http-<status>. */
  async function loadConfig({ force = false } = {}) {
    if (force) { config = null; resynced = false; }
    if (config) return config;
    let response;
    try { response = await fetchImpl('/api/push/config', FETCH_OPTIONS); }
    catch { return { enabled: false, reason: 'unreachable' }; }
    const blocked = classify(response);
    if (blocked) return { enabled: false, reason: blocked };
    const { data } = await readJson(response);
    if (!data || typeof data !== 'object') return { enabled: false, reason: response.status === 401 || response.status === 403 ? 'access-blocked' : response.ok ? 'bad-response' : 'http-' + response.status };
    if (!response.ok) return { enabled: false, reason: 'http-' + response.status };
    if (data.enabled === true && typeof data.vapidPublicKey === 'string') { config = data; return config; }
    return { enabled: false, reason: 'disabled' };
  }

  // `require-trusted-types-for 'script'`: the worker URL goes through a policy that only ever accepts this site's /sw.js.
  let swPolicy = null;
  function workerUrl() {
    if (!win.trustedTypes) return './sw.js';
    swPolicy ||= win.trustedTypes.createPolicy('ticketly-sw', {
      createScriptURL: value => {
        const url = new URL(value, win.location.href);
        if (url.origin === win.location.origin && url.pathname === '/sw.js' && !url.search) return url.href;
        throw new TypeError('service worker URL not allowed');
      },
    });
    return swPolicy.createScriptURL('./sw.js');
  }
  async function registration() {
    return win.navigator.serviceWorker.register(workerUrl(), { scope: './' });
  }

  async function refreshWorker() {
    if (!win.navigator.serviceWorker) return null;
    let reg = await win.navigator.serviceWorker.getRegistration('./').catch(() => null);
    if (reg) { await reg.update?.().catch?.(() => {}); return reg; }
    return null;   // do not install/register until the user explicitly enables push
  }

  async function currentSubscription() {
    if (!win.navigator.serviceWorker) return null;
    try {
      const reg = await win.navigator.serviceWorker.getRegistration('./');
      return (await reg?.pushManager.getSubscription()) || null;
    } catch { return null; }
  }

  return {
    loadConfig,
    refreshWorker,
    uid,
    entitlement,
    /** Called when the server answers "not-pro" to any call: the UI hides everything at once. */
    onAccessLost(listener) { lostListeners.add(listener); return () => lostListeners.delete(listener); },
    /** "重新檢查": forget everything cached and ask the server again. */
    recheck: () => loadConfig({ force: true }),
    deviceId: () => store.get(DEVICE_KEY),
    /** Choices made before this device is subscribed (kept locally, sent with the subscription). */
    draftPrefs: () => readDraft(store),
    /** Edits not yet saved with 「儲存設定」, kept per account so a reload cannot lose them and another account never sees them. */
    unsavedPrefs() {
      try {
        const value = JSON.parse(store.get(UNSAVED_BASE) || 'null');
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        return Object.fromEntries(KINDS.map(kind => [kind, typeof value[kind] === 'boolean' ? value[kind] : DEFAULT_PREFS[kind]]));
      } catch { return null; }
    },
    setUnsavedPrefs(prefs) { store.set(UNSAVED_BASE, prefs ? JSON.stringify(Object.fromEntries(KINDS.map(kind => [kind, !!prefs[kind]]))) : ''); },
    setDraftPrefs(prefs) { const next = Object.fromEntries(KINDS.map(kind => [kind, !!prefs?.[kind]])); store.set(DRAFT_KEY, JSON.stringify(next)); return next; },
    setDraftPref(kind, on) { const next = { ...readDraft(store), [kind]: !!on }; store.set(DRAFT_KEY, JSON.stringify(next)); return next; },
    environment: () => readEnvironment(win),
    support: () => describeSupport(readEnvironment(win)),

    /** Must be called from a click handler: this is the only place that asks for permission. */
    async enable(prefs = readDraft(store)) {
      const cfg = await loadConfig();
      if (!cfg.enabled) return { ok: false, code: 'not-enabled' };
      const permission = await win.Notification.requestPermission();
      if (permission !== 'granted') return { ok: false, code: permission === 'denied' ? 'permission-denied' : 'permission-dismissed' };
      const reg = await registration();
      await win.navigator.serviceWorker.ready;
      // Always start from a fresh subscription: an old one may have been revoked by the push service (the server then disabled
      // the device), and re-registering a dead endpoint would look enabled while delivering nothing.
      const stale = await reg.pushManager.getSubscription();
      const staleId = store.get(DEVICE_KEY);
      if (stale) await stale.unsubscribe().catch(() => {});
      if (staleId) { await call('unsubscribe', { method: 'POST', body: { deviceId: staleId } }); store.set(DEVICE_KEY, ''); }
      const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey) });
      const json = subscription.toJSON();
      const result = await call('subscribe', { method: 'POST', body: { subscription: { endpoint: json.endpoint, keys: json.keys }, prefs } });
      if (!result.ok) {
        // Keep browser and server consistent: never leave a live subscription the server does not know about.
        if (result.code !== 'unauthenticated') await subscription.unsubscribe().catch(() => {});
        return { ok: false, code: result.code || 'subscribe-failed', message: result.message };
      }
      store.set(DEVICE_KEY, result.data.device.id);
      return { ok: true, device: result.data.device };
    },

    async disable() {
      const id = store.get(DEVICE_KEY);
      const subscription = await currentSubscription();
      let serverOk = true;
      if (id) serverOk = (await call('unsubscribe', { method: 'POST', body: { deviceId: id } })).ok || false;
      if (subscription) await subscription.unsubscribe().catch(() => {});
      if (serverOk) store.set(DEVICE_KEY, '');
      return { ok: serverOk };
    },

    async setPrefs(prefs) {
      const id = store.get(DEVICE_KEY);
      if (!id) return { ok: false, code: 'no-device' };
      return call('prefs', { method: 'POST', body: { deviceId: id, prefs } });
    },
    async sendTest(kind, sourceEventKey = null, delaySeconds = null) {
      const id = store.get(DEVICE_KEY);
      if (!id) return { ok: false, code: 'no-device' };
      return call('test', { method: 'POST', body: { deviceId: id, kind,
        ...(sourceEventKey ? { sourceEventKey } : {}), ...(delaySeconds !== null ? { delaySeconds } : {}) } });
    },
    async status() {
      const cfg = await loadConfig();
      if (!cfg.enabled) return { enabled: false, reason: cfg.reason };
      let me = await call('me');
      if (me.code === 'unauthenticated') return { enabled: true, signedIn: false };
      if (me.code === 'not-pro') {
        const access = await entitlement();   // may retry once with a refreshed token (a just-granted Pro)
        if (!access.pro) return access.reason === 'signed-out' ? { enabled: true, signedIn: false } : { enabled: true, signedIn: true, allowed: false };
        me = access.me;
      }
      if (!me.ok) return { enabled: true, signedIn: true, allowed: true, unavailable: ['unreachable', 'access-blocked', 'bad-response'].includes(me.code) ? me.code : 'http-' + me.status };
      let id = store.get(DEVICE_KEY);
      if (!id && legacyDevice && me.data.devices.some(item => item.id === legacyDevice)) { id = legacyDevice; store.set(DEVICE_KEY, id); }   // adopted only by the account the server lists it under
      const device = me.data.devices.find(item => item.id === id && item.enabled);
      const subscription = await currentSubscription();
      if (device && subscription && !resynced) {
        // The browser may have rotated the subscription (pushsubscriptionchange); the idempotent upsert keeps the server current.
        resynced = true;
        const json = subscription.toJSON();
        const prefs = normalizePrefs(device.prefs);
        const again = await call('subscribe', { method: 'POST', body: { subscription: { endpoint: json.endpoint, keys: json.keys }, prefs } });
        if (again.ok && again.data.device.id !== id) {      // rotated endpoint = a new device row; retire the old one
          store.set(DEVICE_KEY, again.data.device.id);
          await call('unsubscribe', { method: 'POST', body: { deviceId: id } });
          return { enabled: true, signedIn: true, allowed: true, device: again.data.device, orphaned: false };
        }
      }
      return { enabled: true, signedIn: true, allowed: true, admin: me.data.admin === true, device: device && subscription ? device : null, orphaned: !!device && !subscription };
    },
    async inbox() { return call('inbox'); },
    // my reminders (the server scopes everything by the verified account)
    reminders: () => call('reminders'),
    createReminder: fields => call('reminders', { method: 'POST', body: fields }),
    updateReminder: (id, fields) => call('reminder-update', { method: 'POST', body: { id, ...fields } }),
    deleteReminder: id => call('reminder-delete', { method: 'POST', body: { id } }),
    // official schedules (administrators; the server re-checks on every call)
    adminSourcePreview: () => call('admin-source-preview'),
    adminSchedules: () => call('admin-schedules'),
    adminPreview: form => call('admin-preview', { method: 'POST', body: form }),
    adminCreate: form => call('admin-schedules', { method: 'POST', body: form }),
    adminUpdate: (id, version, fields) => call('admin-schedule-update', { method: 'POST', body: { id, version, ...fields } }),
    adminDelete: id => call('admin-schedule-delete', { method: 'POST', body: { id } }),
    adminClaimNow: id => call('admin-claim-now', { method: 'POST', body: { id } }),
    /** The signed-in account changed: forget per-session state so the next status() re-checks this device. */
    resetSession() { resynced = false; forcedFor = null; sessionSeq++; },
  };
}

/** Notification clicks carry a unique `notify` value in the destination URL so a resumed/BFCache page can recover the intent. */
export function notificationIntentFromLocation(loc = globalThis.location) {
  try {
    const url = new URL(loc.href);
    if (!url.searchParams.has('notify')) return null;
    return { id: url.searchParams.get('notify') || 'legacy' };
  } catch { return null; }
}

/** Whatever the notification was about, the destination is the home page (我的日程). */
export function tabFromLocation(loc = globalThis.location) {
  return notificationIntentFromLocation(loc) ? 'schedule' : '';
}
export function listenForNotificationClicks(onHome, w = globalThis) {
  const consumed = new Set();
  const inFlight = new Map();
  const handler = event => {
    const data = event.data;
    if (data?.type !== 'seigan48-notification-click') return;
    const id = typeof data.clickId === 'string' && data.clickId ? data.clickId : '';
    const acknowledge = () => {
      try { event.ports?.[0]?.postMessage({ type: 'seigan48-notification-click-ack', clickId: id, routed: true }); } catch { /* navigation token is the fallback */ }
    };
    if (id && consumed.has(id)) { acknowledge(); return; }
    let operation = id ? inFlight.get(id) : null;
    if (!operation) {
      operation = Promise.resolve().then(() => onHome(id || null)).then(result => result !== false);
      if (id) inFlight.set(id, operation);
    }
    operation.then(routed => {
      if (!routed) return;   // keep the worker's URL recovery path if confirmation was declined or routing failed
      if (id) consumed.add(id);
      acknowledge();
    }).catch(() => { /* no ACK: the worker must try its durable URL intent */ }).finally(() => {
      if (id && inFlight.get(id) === operation) inFlight.delete(id);
    });
  };
  w.navigator?.serviceWorker?.addEventListener?.('message', handler);
  return () => w.navigator?.serviceWorker?.removeEventListener?.('message', handler);
}
