// /api/push/* : Web Push control plane. Fail-closed: unless the deployment explicitly declares itself Preview (own database, VAPID secrets and
// dispatch token) or - with an explicit release flag and an exact production origin - Production, every endpoint is inert.
// WHO may use it is decided on the server from the verified Firebase ID token's custom claims (seiganPro / seiganAdmin), never by the UI.
import { verifyFirebaseIdToken } from './auth.mjs';
import { createStore, normalizePrefs, DEFAULT_PREFS } from './store.mjs';
import { runDispatch, DEFAULT_MAX_SENDS_PER_RUN, DEFAULT_MAX_SNAPSHOT_AGE_MS } from './dispatch.mjs';
import { salesSnapshotIsStale } from './snapshot-freshness.mjs';
import { entitlementFromClaims, recordEntitlement, runSweep, serviceAccountFrom, DEFAULT_SWEEP_INTERVAL_MS, SWEEP_TTL_MS, NO_SWEEP_TTL_MS } from './entitlements.mjs';
import { loadSources } from './sources.mjs';
import { validateSchedule, previewEvents, scheduleView, MAX_SCHEDULES, CLAIM_CLOCK_SKEW_MS } from './schedules.mjs';
import { mergeRounds, roundsFromAdminSchedules, claimEventsFromSchedules, newsIdFromUrl, derivePlannedEvents } from './schedule.mjs';
import { sendWebPush, isAllowedPushEndpoint, base64urlDecode } from './webpush.mjs';
import { KINDS } from './schedule.mjs';

const MAX_BODY = 8 * 1024;
const TEST_TITLES = Object.freeze({
  lottery_start: ['抽選開始', '官方新一輪申込受付開始（這是測試通知）。'],
  lottery_soon: ['抽選即將截止', '距離截止還有 3 小時（這是測試通知）。'],
  lottery_end: ['抽選已截止', '本輪受付已截止（這是測試通知）。'],
  payment_start: ['付款開始', '官方付款期間已開始（這是測試通知）。'],
  payment_soon: ['付款即將截止', '距離付款截止還有 3 小時（這是測試通知）。'],
  payment_end: ['付款截止', '官方付款期限已截止（這是測試通知）。'],
  claim_reminder: ['領券提醒', '官方活動即將舉行，請確認領券方式（這是測試通知）。'],
  claim_notice: ['領券公告', '官方已發布 WithLIVE 領券公告（這是測試通知）。'],
});

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});
const fail = (status, code, message) => json({ error: code, message }, status);

const clampNumber = (raw, min, max, fallback) => (Number.isFinite(Number(raw)) && raw !== '' && raw != null ? Math.min(max, Math.max(min, Number(raw))) : fallback);

export function pushRuntime(env = {}, requestOrigin = null) {
  const problems = [];
  const configuredOrigin = (raw, previewOnly = false) => {
    try {
      const target = new URL(raw);
      const labels = target.hostname.split('.');
      const previewHost = target.protocol === 'https:' && labels.length === 4 && labels[2] === 'pages' && labels[3] === 'dev'
        && /^[a-z0-9-]+$/.test(labels[0]) && /^[a-z0-9-]+$/.test(labels[1]);
      if (target.protocol !== 'https:' || target.username || target.password || target.port || target.pathname !== '/' || target.search || target.hash) return null;
      if (previewOnly && !previewHost) return null;
      // Production: a custom domain or the project's own exact Pages hostname (<project>.pages.dev). Preview branch / deployment hosts
      // (<id>.<project>.pages.dev) and the bare pages.dev can never be a Production origin.
      if (!previewOnly && (previewHost || target.hostname === 'pages.dev' || (target.hostname.endsWith('.pages.dev') && labels.length !== 3))) return null;
      return target.origin;
    } catch { return null; }
  };
  const previewOrigin = configuredOrigin(env.PUSH_PREVIEW_ORIGIN, true);
  const productionOrigin = configuredOrigin(env.PUSH_PRODUCTION_ORIGIN);
  const preview = env.PUSH_ENV === 'preview' && !!previewOrigin;
  const production = env.PUSH_ENV === 'production' && env.PUSH_PRODUCTION_ENABLED === 'yes' && !!productionOrigin;
  if (!preview && !production) problems.push(env.PUSH_ENV === 'production' ? 'production-not-approved' : 'preview-origin-not-configured');
  const expectedOrigin = production ? productionOrigin : preview ? previewOrigin : null;
  if (expectedOrigin && requestOrigin && requestOrigin !== expectedOrigin) problems.push('origin-mismatch');
  if (!env.PUSH_DB?.prepare) problems.push('no-database');
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) problems.push('no-vapid');
  if (!/^(?:mailto:[^@\s]+@[^@\s]+\.[^@\s]+|https:\/\/[^\s]+)$/.test(env.VAPID_SUBJECT || '')) problems.push('no-subject');
  if (!env.PUSH_DISPATCH_TOKEN || String(env.PUSH_DISPATCH_TOKEN).length < 24) problems.push('no-dispatch-token');
  const projectId = env.PUSH_FIREBASE_PROJECT_ID || (production ? 'seigan48' : null);
  if (production && (projectId !== 'seigan48' || env.PUSH_PRODUCTION_FIREBASE_PROJECT_ID !== 'seigan48')) problems.push('production-firebase-project-mismatch');
  if (production && (env.PUSH_SNAPSHOT_SOURCE_ENABLED !== 'yes' || String(env.PUSH_SNAPSHOT_SYNC_TOKEN || '').length < 32)) {
    problems.push('production-snapshot-source-not-configured');
  }
  if (preview && (!projectId || /^demo-/i.test(projectId) || !env.PUSH_PRODUCTION_FIREBASE_PROJECT_ID || projectId === env.PUSH_PRODUCTION_FIREBASE_PROJECT_ID)) {
    problems.push('preview-firebase-project-not-isolated');
  }
  const sweepConfigured = !!serviceAccountFrom(env, projectId);
  if (production && !sweepConfigured) problems.push('production-firebase-sweep-not-configured');
  if (production && !env.PUSH_DISPATCH_STATE_FILE) problems.push('production-dispatch-state-file-not-configured');
  return {
    enabled: problems.length === 0, problems, environment: production ? 'production' : preview ? 'preview' : null, expectedOrigin,
    vapid: { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT },
    projectId,
    // Global delivery is opt-in and also has a separate static pause and live file kill switch.
    dispatchPaused: env.PUSH_DISPATCH_ENABLED !== 'yes' || env.PUSH_DISPATCH_PAUSED !== 'no',
    sweepConfigured, sweepIntervalMs: clampNumber(env.PUSH_ENTITLEMENT_SWEEP_MINUTES, 15, 1440, DEFAULT_SWEEP_INTERVAL_MS / 60_000) * 60_000,
    entitlementTtlMs: clampNumber(env.PUSH_ENTITLEMENT_TTL_HOURS, 1, 336, (sweepConfigured ? SWEEP_TTL_MS : NO_SWEEP_TTL_MS) / 3600_000) * 3600_000,
    maxSnapshotAgeMs: DEFAULT_MAX_SNAPSHOT_AGE_MS,
    maxSends: Math.floor(clampNumber(env.PUSH_MAX_SENDS_PER_RUN, 1, 40, DEFAULT_MAX_SENDS_PER_RUN)),
  };
}

async function readBody(request) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) throw Object.assign(new Error('content-type'), { status: 415 });
  const text = await request.text();
  if (text.length > MAX_BODY) throw Object.assign(new Error('too-large'), { status: 413 });
  try { const body = JSON.parse(text || '{}'); if (body && typeof body === 'object' && !Array.isArray(body)) return body; } catch { /* below */ }
  throw Object.assign(new Error('bad-json'), { status: 400 });
}

async function timingSafeEqual(a, b) {
  const [x, y] = await Promise.all([a, b].map(async value => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const bearer = request => /^Bearer ([A-Za-z0-9._~+/=-]{16,4096})$/.exec(request.headers.get('authorization') || '')?.[1] || null;
const publicDevice = device => ({ id: device.id, prefs: normalizePrefs(JSON.parse(device.prefs || '{}')), label: device.label, enabled: !!device.enabled, createdAt: device.created_at, lastOkAt: device.last_ok_at });

function validSubscription(input) {
  const endpoint = input?.endpoint, keys = input?.keys || {};
  if (typeof endpoint !== 'string' || !isAllowedPushEndpoint(endpoint)) return null;
  try {
    if (base64urlDecode(keys.p256dh).length !== 65 || base64urlDecode(keys.auth).length !== 16) return null;
  } catch { return null; }
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

function validPrefs(input) {
  if (input === undefined) return DEFAULT_PREFS;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !KINDS.includes(key) || typeof input[key] !== 'boolean')) return null;
  return normalizePrefs(input);
}

export async function handlePushRequest(context, deps = {}) {
  const { request } = context;
  const env = context.env || {};
  const now = deps.now ? deps.now() : Date.now();
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\/push\//, '');
  const runtime = pushRuntime(env, url.origin);

  if (route === 'config') {
    if (request.method !== 'GET') return fail(405, 'method', '僅支援 GET。');
    return runtime.enabled ? json({ enabled: true, environment: runtime.environment, vapidPublicKey: runtime.vapid.publicKey, kinds: KINDS })
      : json({ enabled: false });
  }
  if (!runtime.enabled) return fail(503, 'not-enabled', '此環境未啟用推播通知。');
  const store = deps.store || createStore(env.PUSH_DB);
  const mutating = request.method !== 'GET';
  if (mutating && route !== 'dispatch' && request.headers.get('origin') !== url.origin) return fail(403, 'bad-origin', '來源不符。');

  try {
    if (route === 'dispatch') return await dispatchRoute({ request, env, runtime, store, now, deps, url });

    const token = bearer(request);
    if (!token) return fail(401, 'unauthenticated', '請先登入。');
    let claims;
    try { claims = await verifyFirebaseIdToken(token, { projectId: runtime.projectId, fetchImpl: deps.fetchImpl || fetch, now }); }
    catch { return fail(401, 'unauthenticated', '登入已失效，請重新登入。'); }
    const uid = claims.sub;
    const entitlement = entitlementFromClaims(claims);
    // Free accounts have NO access to anything below: they only learn that this feature is not available to them. A revoked account's
    // stored record is revoked right here, so its devices stop receiving official notifications without waiting for the TTL.
    if (!entitlement.pro) { await recordEntitlement(store, uid, entitlement, now, claims.iat * 1000); return fail(403, 'not-pro', '此功能目前僅限受邀的 Pro 使用者。'); }
    const storedEntitlement = await recordEntitlement(store, uid, entitlement, now, claims.iat * 1000);
    if (!storedEntitlement?.pro) return fail(403, 'not-pro', '此功能目前僅限 Pro 使用者。');

    // Every state-changing call is rate limited per verified account.
    const limit = async (name, max, windowMs) => (await store.hit(`${name}:${uid}`, windowMs, now)) > max;
    if (mutating && await limit('api', 120, 60_000)) return fail(429, 'rate-limited', '操作太頻繁，請稍後再試。');

    if (route === 'me' && request.method === 'GET') return json({ allowed: true, pro: true, admin: entitlement.admin, uid, devices: (await store.listDevices(uid)).map(publicDevice) });
    if (route === 'devices' && request.method === 'GET') return json({ devices: (await store.listDevices(uid)).map(publicDevice) });
    if (route === 'inbox' && request.method === 'GET') {
      const items = await store.inbox(uid, 30);
      return json({ items: items.map(item => ({ id: item.event_key, kind: item.kind, scope: item.scope, test: item.scope === 'test', title: item.title, body: item.body, status: item.status, devices: item.n_sent, at: item.at, sourceUrl: item.scope === 'global' ? item.source_url : null, synthetic: !!item.synthetic })) });
    }

    // Retired personal reminders: preserve all existing tables/history but reject every API operation.
    if (['reminders', 'reminder-update', 'reminder-delete'].includes(route)) return fail(410, 'reminders-retired', '自訂提醒功能已停用；既有資料已保留。');

    // ---- official schedules: administrators only, decided on the server from the VERIFIED uid ----
    if (route.startsWith('admin-')) {
      if (!entitlement.admin) return fail(403, 'not-admin', '需要管理員權限。');
      return await adminRoute({ route, request, store, uid, now, limit, runtime, deps, env, url });
    }
    if (route === 'subscribe' && request.method === 'POST') {
      if (await limit('subscribe', 20, 3600_000)) return fail(429, 'rate-limited', '訂閱次數過多，請稍後再試。');
      const body = await readBody(request);
      const subscription = validSubscription(body.subscription), prefs = validPrefs(body.prefs);
      if (!subscription || !prefs) return fail(400, 'bad-request', '訂閱資料不正確。');
      const result = await store.upsertDevice({ uid, ...subscription, prefs, label: typeof body.label === 'string' ? body.label.slice(0, 40) : null, now });
      if (result.error) return fail(409, result.error, '已達裝置數量上限，請先停用其他裝置。');
      return json({ device: publicDevice(result.device) }, 201);
    }
    if (route === 'unsubscribe' && request.method === 'POST') {
      const body = await readBody(request);
      if (typeof body.deviceId !== 'string') return fail(400, 'bad-request', '缺少裝置。');
      return (await store.removeDevice(body.deviceId, uid)) ? json({ ok: true }) : fail(404, 'no-device', '找不到此裝置。');
    }
    if (route === 'prefs' && request.method === 'POST') {
      const body = await readBody(request);
      const prefs = body.prefs === undefined ? null : validPrefs(body.prefs);
      if (typeof body.deviceId !== 'string' || !prefs) return fail(400, 'bad-request', '設定資料不正確。');
      const current = await store.getDevice(body.deviceId);
      if (!current || current.uid !== uid) return fail(404, 'no-device', '找不到此裝置。');
      const merged = normalizePrefs(body.prefs, normalizePrefs(JSON.parse(current.prefs || '{}')));
      await store.setPrefs(current.id, uid, merged, now);
      return json({ prefs: merged });
    }
    if (route === 'test' && request.method === 'POST') {
      const body = await readBody(request);
      const kind = body.kind === undefined ? 'lottery_start' : body.kind;
      if (typeof body.deviceId !== 'string' || !KINDS.includes(kind)) return fail(400, 'bad-request', '測試資料不正確。');
      const device = await store.getDevice(body.deviceId);
      // Ownership: a caller may only ever push to a device registered under their own verified uid.
      if (!device || device.uid !== uid || !device.enabled) return fail(404, 'no-device', '找不到此裝置。');
      if (await store.hit(`test-device:${device.id}`, 600_000, now) > 3 || await limit('test', 20, 86400_000)) return fail(429, 'rate-limited', '測試通知次數已達上限，請稍後再試。');
      let [title, text] = TEST_TITLES[kind];
      let testKind = kind;
      if (body.sourceEventKey !== undefined) {
        // A scheduled-content test is Preview/Admin-only and can send to the
        // caller's OWN registered device, never the global dispatch queue.
        if (runtime.environment !== 'preview' || !entitlement.admin) return fail(403, 'admin-only', '僅限 Preview 管理員測試。');
        if (typeof body.sourceEventKey !== 'string' || body.sourceEventKey.length > 180) return fail(400, 'bad-request', '排程識別碼不正確。');
        const source = await liveSources({ store, assets: deps.assets || env.ASSETS, origin: url.origin, now });
        if (source.complete === false) return fail(503, 'official-sources-unavailable', '官方排程快照暫時無法讀取。');
        const event = derivePlannedEvents({ ...source, now }).find(item => item.eventKey === body.sourceEventKey);
        if (!event) return fail(404, 'source-event-not-found', '找不到此排程通知，可能已過期。');
        testKind = event.kind;
        [title, text] = [event.title, event.body + '（排程內容試送，並非正式事件。）'];
      }
      if (body.delaySeconds !== undefined) {
        // Real server-side one-shot timer, separate from the OFF official-dispatch Cron.
        // There is no background scheduler in Pages Functions: only the isolated Preview Node adapter can queue it.
        if (body.delaySeconds !== 120 || runtime.environment !== 'preview' || !entitlement.admin || !body.sourceEventKey)
          return fail(403, 'admin-only', '僅限 Preview 管理員排程測試。');
        if (typeof deps.scheduleTest !== 'function') return fail(503, 'schedule-unavailable', '排程測試服務未啟動。');
        const queued = deps.scheduleTest({ uid, deviceId: device.id, kind: testKind, sourceEventKey: body.sourceEventKey,
          token, delayMs: 120_000 });
        if (!queued.ok) return fail(409, 'test-already-scheduled', '這台裝置已有一筆等待送出的測試，請稍候。');
        return json({ ok: true, scheduled: true, scheduledFor: queued.scheduledFor }, 202);
      }
      const result = await sendWebPush({
        subscription: { endpoint: device.endpoint, p256dh: device.p256dh, auth: device.auth }, vapid: runtime.vapid, fetchImpl: deps.fetchImpl, now, ttl: 300, urgency: 'high',
        payload: { v: 1, kind: testKind, title: '【測試】' + title, body: text, eventKey: 'test:' + crypto.randomUUID(), test: true },
      });
      // Every test is recorded in the SENDER's history, marked 測試. "sent" = the push service accepted it, not that the phone confirmed.
      await store.recordTest({ uid, deviceId: device.id, kind: testKind, title: '【測試】' + title, body: text, state: result.class === 'ok' ? 'sent' : result.class === 'gone' ? 'gone' : 'failed', status: result.status || null, now });
      if (result.class === 'ok') { await store.recordDeviceOk(device.id, now); return json({ ok: true, accepted: true }); }
      if (result.class === 'gone') { await store.disableDevice(device.id, 'subscription-gone', now); return fail(410, 'subscription-gone', '此裝置的訂閱已失效，請重新啟用通知。'); }
      await store.log(now, 'test-failed', { deviceId: device.id, detail: result.status || result.error });
      return fail(502, 'push-service-error', '推播服務暫時無法送達，請稍後再試。');
    }
    return fail(404, 'not-found', '找不到此功能。');
  } catch (error) {
    if (error?.status) return fail(error.status, 'bad-request', '請求格式不正確。');
    return fail(500, 'internal', '伺服器發生問題。');
  }
}

/** Real data sources + the schedules administrators entered in the web UI (Preview SQLite). */
async function liveSources({ store, assets, origin, now = Date.now() }) {
  const base = await loadSources({ assets, origin, synthetic: false, now });
  const rows = await store.schedulesForMerge();
  return { ...base, rounds: mergeRounds(base.rounds, roundsFromAdminSchedules(rows)), claims: [...(base.claims || []), ...claimEventsFromSchedules(rows)] };
}

async function dispatchRoute({ request, env, runtime, store, now, deps, url }) {
  if (request.method !== 'POST') return fail(405, 'method', '僅支援 POST。');
  const token = bearer(request);
  if (!token || !(await timingSafeEqual(token, env.PUSH_DISPATCH_TOKEN))) return fail(401, 'unauthenticated', '未授權。');
  if (await dispatchIsPaused(runtime, env)) return json({ ok: true, mode: 'paused', paused: true });   // kill switch: no database work, no external request
  if (await store.hit('dispatch', 60_000, now) > 30) return fail(429, 'rate-limited', '派送太頻繁。');
  const body = await readBody(request);
  const synthetic = body.mode === 'synthetic';
  if (runtime.environment !== 'preview' && (synthetic || body.asOf !== undefined)) return fail(403, 'preview-only', '合成資料與時間回溯僅限 Preview。');
  if (body.mode !== undefined && !['live', 'synthetic'].includes(body.mode)) return fail(400, 'bad-request', 'mode 不正確。');
  let at = now;
  if (body.asOf !== undefined) {
    // Time travel exists only for the fake fixture; real data always dispatches against the real clock.
    if (!synthetic || typeof body.asOf !== 'string' || !Number.isFinite(Date.parse(body.asOf))) return fail(400, 'bad-request', 'asOf 只可用於合成資料。');
    at = Date.parse(body.asOf);
  }
  const assets = deps.assets || env.ASSETS;
  // The daily publisher has a fixed 24h + 90m bounded freshness window. Refresh only the
  // published Pages relay (never the official API) when the cached sales source is stale.
  if (!synthetic && runtime.environment === 'production') await assets.refreshIfSalesStale?.();
  const sources = synthetic ? await loadSources({ assets, origin: url.origin, synthetic: true }) : await liveSources({ store, assets, origin: url.origin, now });
  if (!synthetic && (sources.complete === false || sources.curatedMissing === true)) return fail(503, 'official-sources-unavailable', '官方排程資料暫時無法確認，已保留待派送通知並將在下次排程重試。');
  const summary = await runDispatchWith({ store, sources, runtime, env, deps, now: at, realNow: now, synthetic });
  if (await store.hit('prune-log', 6 * 3600_000, now) === 1) await store.pruneLog(now);
  return json({ ok: true, mode: synthetic ? 'synthetic' : 'live', asOf: new Date(at).toISOString(), scheduleProblems: sources.problems?.length || 0, summary });
}

async function dispatchIsPaused(runtime, env) {
  if (runtime.dispatchPaused) return true;
  if (runtime.environment === 'production' || env.PUSH_DISPATCH_STATE_FILE) {
    try { return (await (await import('node:fs/promises')).readFile(env.PUSH_DISPATCH_STATE_FILE, 'utf8')).trim() !== 'enabled'; }
    catch { return true; }
  }
  return false;
}

const runDispatchWith = ({ store, sources, runtime, env, deps, now, realNow = now, synthetic = false }) => runDispatch({
  store, sources, vapid: runtime.vapid, fetchImpl: deps.fetchImpl, now, synthetic, entitlementNow: realNow,
  maxSends: runtime.maxSends, entitlementTtlMs: runtime.entitlementTtlMs,
  snapshotFreshnessRequired: runtime.environment === 'production',
  sweep: runtime.sweepConfigured ? at => runSweep({ store, env, projectId: runtime.projectId, fetchImpl: deps.fetchImpl || fetch, now: at, intervalMs: runtime.sweepIntervalMs }) : null,
});

async function adminRoute({ route, request, store, uid, now, limit, runtime, deps, env, url }) {
  const view = async rows => {
    const keys = rows.flatMap(row => previewEvents({ roundId: row.round_id, title: row.title, sourceUrl: row.source_url, startAt: row.start_at, endAt: row.end_at, claimAt: row.claim_at, leadMinutes: row.lead_minutes, notes: row.notes }, { now, id: row.id }).map(event => event.eventKey));
    const states = await store.eventStates(keys);
    return rows.map(row => scheduleView(row, now, states));
  };
  const write = async () => (await limit('admin-write', 60, 3600_000)) ? fail(429, 'rate-limited', '操作太頻繁，請稍後再試。') : null;
  if (route === 'admin-source-preview' && request.method === 'GET') {
    // Read-only official timetable: uses the same verified private publication as dispatch.
    // Never schedules, queues or sends anything, even when the snapshot is stale.
    const sources = await liveSources({ store, assets: deps.assets || env.ASSETS, origin: url.origin, now });
    const fetchedAt = sources.salesFetchedAt;
    const stale = salesSnapshotIsStale(fetchedAt, now);
    const events = sources.complete === false ? [] : derivePlannedEvents({ ...sources, now })
      .sort((a, b) => a.fireAt - b.fireAt).slice(0, 60)
      .map(event => ({ eventKey: event.eventKey, kind: event.kind, title: event.title, body: event.body,
        fireAt: new Date(event.fireAt).toISOString(), sourceUrl: event.sourceUrl, due: event.fireAt <= now }));
    return json({ complete: sources.complete === true, stale, curatedStale: !sources.curatedFresh, fetchedAt: Number.isFinite(fetchedAt) ? new Date(fetchedAt).toISOString() : null,
      problems: sources.problems || [], events, cronEnabled: false });
  }
  if (route === 'admin-schedules' && request.method === 'GET') return json({ schedules: await view(await store.listSchedules()), zone: 'Asia/Tokyo' });
  if (route === 'admin-preview' && request.method === 'POST') {
    const checked = validateSchedule(await readBody(request), { now });
    if (checked.error) return fail(400, checked.error, '排程資料不正確。');
    return json({ events: previewEvents(checked.value, { now }) });
  }
  if (route === 'admin-schedules' && request.method === 'POST') {
    const blocked = await write(); if (blocked) return blocked;
    const checked = validateSchedule(await readBody(request), { now });
    if (checked.error) return fail(400, checked.error, '排程資料不正確。');
    if (await store.countSchedules() >= MAX_SCHEDULES) return fail(409, 'too-many-schedules', '排程數量已達上限。');
    try { const id = await store.createSchedule(uid, checked.value, now); return json({ schedule: (await view([await store.getSchedule(id)]))[0] }, 201); }
    catch (error) { if (/UNIQUE/i.test(String(error?.message))) return fail(409, 'round-id-exists', '這個輪次識別碼已經存在。'); throw error; }
  }
  if (route === 'admin-schedule-update' && request.method === 'POST') {
    const blocked = await write(); if (blocked) return blocked;
    const body = await readBody(request);
    if (typeof body.id !== 'string' || !Number.isInteger(body.version)) return fail(400, 'bad-request', '缺少排程或版本。');
    const row = await store.getSchedule(body.id);
    if (!row) return fail(404, 'no-schedule', '找不到這筆排程。');
    const action = ['pause', 'resume', 'cancel'].includes(body.action) ? body.action : 'update';
    if (row.deleted_at != null || row.status === 'cancelled') return fail(409, 'schedule-terminal', '已取消或刪除的排程不能恢復或修改。');
    let value;
    if (action === 'update') {
      const checked = validateSchedule({ ...body, status: body.status ?? row.status }, { now });
      if (checked.error) return fail(400, checked.error, '排程資料不正確。');
      value = checked.value;
    } else {
      value = { roundId: row.round_id, title: row.title, sourceUrl: row.source_url, startAt: row.start_at, endAt: row.end_at, claimAt: row.claim_at, leadMinutes: row.lead_minutes, notes: row.notes,
        status: action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'cancelled' };
    }
    let result;
    try { result = await store.updateSchedule(body.id, uid, body.version, value, action, now); }
    catch (error) { if (/UNIQUE/i.test(String(error?.message))) return fail(409, 'round-id-exists', '這個輪次識別碼已經存在。'); throw error; }
    if (result.error === 'conflict') return fail(409, 'conflict', '這筆排程已被其他人修改，請重新載入後再編輯。');
    if (result.error) return fail(404, 'no-schedule', '找不到這筆排程。');
    return json({ schedule: (await view([await store.getSchedule(body.id)]))[0] });
  }
  if (route === 'admin-schedule-delete' && request.method === 'POST') {
    const blocked = await write(); if (blocked) return blocked;
    const body = await readBody(request);
    if (typeof body.id !== 'string') return fail(400, 'bad-request', '缺少排程。');
    const row = await store.getSchedule(body.id);
    if (!row || row.deleted_at != null) return fail(404, 'no-schedule', '找不到這筆排程。');
    return (await store.deleteSchedule(body.id, uid, now)) ? json({ ok: true, note: '尚未發送的通知不會再送出；已經送出的通知無法撤回。' }) : fail(404, 'no-schedule', '找不到這筆排程。');
  }
  if (route === 'admin-claim-now' && request.method === 'POST') {
    // Publishing is never "stamping now": the notice's own official publication time and news page were recorded with the schedule.
    // This only asks the dispatcher to deliver that already-evidenced notice right away instead of at the next Cron run.
    const blocked = await write(); if (blocked) return blocked;
    // The kill switch covers every official send path, this one included (own-device test pushes are separate: one device, owner-only, rate-limited).
    if (await dispatchIsPaused(runtime, env)) return fail(503, 'dispatch-paused', '官方通知發送已暫停（緊急開關），目前無法發布。');
    const body = await readBody(request);
    const row = typeof body.id === 'string' ? await store.getSchedule(body.id) : null;
    if (!row || row.deleted_at != null) return fail(404, 'no-schedule', '找不到這筆排程。');
    if (row.status !== 'active') return fail(409, 'not-active', '排程未啟用，無法發布。');
    if (!Number.isFinite(row.claim_at ?? NaN) || !newsIdFromUrl(row.source_url)) return fail(409, 'no-claim-evidence', '這筆排程沒有官方領券公告的新聞連結與發布時間，無法發布。');
    if (row.claim_at > now + CLAIM_CLOCK_SKEW_MS) return fail(409, 'claim-in-future', '公告發布時間不能晚於現在。');
    const sources = await liveSources({ store, assets: deps.assets || env.ASSETS, origin: url.origin, now });
    if (sources.complete === false) return fail(503, 'official-sources-unavailable', '官方排程資料暫時無法確認，請稍後再試。');
    const summary = await runDispatchWith({ store, sources, runtime, env, deps, now });
    return json({ ok: true, summary, schedule: (await view([await store.getSchedule(row.id)]))[0] });
  }
  return fail(404, 'not-found', '找不到此功能。');
}
