// Persistence over the D1-compatible prepare/bind/run/first/all/batch interface. Preview uses the SQLite adapter; every guarantee that
// matters under concurrency (one delivery per event per device, one claimant per delivery, rate-limit counters) lives in SQL, not memory.
import { KINDS } from './schedule.mjs';

export const DEFAULT_PREFS = Object.freeze({ lottery_start: 1, lottery_soon: 1, lottery_end: 1, payment_start: 0, payment_soon: 0, payment_end: 0, claim_reminder: 0, claim_notice: 1 });
export const MAX_DEVICES_PER_USER = 4;   // a handful of phones/tablets/desktops per account; the free quota is small
export const QUERY_PARAM_LIMIT = 90;      // Keep the shared SQL below Cloudflare D1's 100-parameter limit and bound SQLite statements too.
export const ENTITLEMENT_PREFIX = 'ent:';
export const WITHDRAWN_PREFIX = 'wd:'
export const SNAPSHOT_MARK_KEY = 'snap:official-api';   // tombstone of an official round that left the data before its deadline; window_start = capture time of the snapshot that proved it
export const LEASE_MS = 60_000;
export const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizePrefs(input, base = DEFAULT_PREFS) {
  const out = { ...base };
  for (const kind of KINDS) if (input && Object.hasOwn(input, kind)) out[kind] = input[kind] ? 1 : 0;
  return out;
}

export function retryDelayMs(attempts, retryAfterSeconds = 0) {
  return Math.max(BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)], Math.min(retryAfterSeconds, 3600) * 1000);
}

export function createStore(db) {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
  const changed = result => result?.meta?.changes ?? 0;
  /** Runs `fn(chunk)` over `items` in bounded slices and concatenates the results. */
  const chunked = async (items, size, fn) => {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(...await fn(items.slice(i, i + size)));
    return out;
  };
  const runBatch = async statements => {
    const out = [];
    for (let i = 0; i < statements.length; i += 40) out.push(...await db.batch(statements.slice(i, i + 40)));
    return out;
  };

  return {
    async log(now, code, { deviceId = null, eventKey = null, detail = null } = {}) {
      await run('INSERT INTO push_log (at, code, device_id, event_key, detail) VALUES (?, ?, ?, ?, ?)', now, code, deviceId, eventKey, detail && String(detail).slice(0, 200));
    },
    async pruneLog(now) { await run('DELETE FROM push_log WHERE at < ?', now - 30 * 86400_000); },

    /** Returns the new hit count in the fixed window; callers compare it with their limit. */
    async hit(key, windowMs, now) {
      const windowStart = Math.floor(now / windowMs) * windowMs;
      const row = await first(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
        ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window_start < ?2 THEN 1 ELSE count + 1 END, window_start = MAX(window_start, ?2)
        RETURNING count`, key, windowStart);
      return row.count;
    },

    async countDevices(uid) { return (await first('SELECT COUNT(*) AS n FROM devices WHERE uid = ?', uid)).n; },
    async upsertDevice({ uid, endpoint, p256dh, auth, prefs, label, now }) {
      const hash = await sha256Hex(endpoint);
      const existing = await first('SELECT id, uid FROM devices WHERE endpoint_hash = ?', hash);
      if (!existing && await this.countDevices(uid) >= MAX_DEVICES_PER_USER) return { error: 'too-many-devices' };
      // The endpoint is a capability held only by that browser, so presenting it (with its keys) re-homes it to the caller.
      await run(`INSERT INTO devices (id, uid, endpoint, endpoint_hash, p256dh, auth, prefs, label, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(endpoint_hash) DO UPDATE SET uid = excluded.uid, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label,
          prefs = CASE WHEN devices.uid = excluded.uid THEN devices.prefs ELSE excluded.prefs END,
          enabled = 1, disabled_reason = NULL, fail_count = 0, updated_at = excluded.updated_at`,
        crypto.randomUUID(), uid, endpoint, hash, p256dh, auth, JSON.stringify(prefs), label ?? null, now, now);
      if (existing && existing.uid !== uid) await run("UPDATE deliveries SET state = 'skipped', last_error = 'owner-changed' WHERE device_id = ? AND state IN ('pending','retry','sending')", existing.id);
      return { device: await first('SELECT id, prefs, enabled, created_at FROM devices WHERE endpoint_hash = ?', hash) };
    },
    async getDevice(id) { return first('SELECT * FROM devices WHERE id = ?', id); },
    async listDevices(uid) { return all('SELECT id, prefs, label, enabled, disabled_reason, created_at, last_ok_at FROM devices WHERE uid = ? ORDER BY created_at', uid); },
    async setPrefs(id, uid, prefs, now) {
      return changed(await run('UPDATE devices SET prefs = ?, updated_at = ? WHERE id = ? AND uid = ?', JSON.stringify(prefs), now, id, uid)) === 1;
    },
    async removeDevice(id, uid) {
      const device = await first('SELECT id FROM devices WHERE id = ? AND uid = ?', id, uid);
      if (!device) return false;
      await db.batch([
        db.prepare("UPDATE deliveries SET state = 'skipped', last_error = 'unsubscribed' WHERE device_id = ? AND state IN ('pending','retry','sending')").bind(id),
        db.prepare('DELETE FROM devices WHERE id = ?').bind(id),
      ]);
      return true;
    },
    async disableDevice(id, reason, now) {
      await run("UPDATE devices SET enabled = 0, disabled_reason = ?, endpoint = '', p256dh = '', auth = '', updated_at = ? WHERE id = ?", reason, now, id);
      await run("UPDATE deliveries SET state = 'skipped', last_error = ? WHERE device_id = ? AND state IN ('pending','retry','sending')", reason, id);
    },
    async recordDeviceOk(id, now) { await run('UPDATE devices SET last_ok_at = ?, fail_count = 0 WHERE id = ?', now, id); },

    /** INSERT OR IGNORE on the stable key; later source corrections refresh only events that have not been sent. */
    async insertEvent(event, now, synthetic = false, { scope = 'global', ownerUid = null } = {}) {
      const inserted = changed(await run(`INSERT OR IGNORE INTO events (event_key, kind, source_id, title, body, url_tab, source_url, fire_at, expires_at, synthetic, created_at, scope, owner_uid)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, event.eventKey, event.kind, event.sourceId, event.title, event.body, event.urlTab,
      event.sourceUrl ?? null, event.fireAt, event.expiresAt, synthetic ? 1 : 0, now, scope, ownerUid)) === 1;
      if (!inserted && scope === 'global') await run(`UPDATE events SET kind = ?, source_id = ?, title = ?, body = ?, url_tab = ?, source_url = ?, fire_at = ?, expires_at = ?, synthetic = ?
        WHERE event_key = ? AND NOT EXISTS (SELECT 1 FROM deliveries WHERE deliveries.event_key = events.event_key AND deliveries.state = 'sent')`,
      event.kind, event.sourceId, event.title, event.body, event.urlTab, event.sourceUrl ?? null, event.fireAt, event.expiresAt, synthetic ? 1 : 0, event.eventKey);
      return inserted;
    },
    /** Stored official-API events (for the lifecycle of rounds that left the `state=open` list). Reads only. */
    async officialRoundRows(sourceUrl, since) {
      return all("SELECT event_key, kind, source_id, fire_at, expires_at FROM events WHERE scope = 'global' AND synthetic = 0 AND source_url = ?1 AND fire_at > ?2 LIMIT 600", sourceUrl, since);
    },
    /** Next future deadline for an unsent official event. Used to restore the Node one-shot timer after a restart. */
    async nextOfficialFireAt(now) {
      const row = await first("SELECT MIN(fire_at) AS fire_at FROM events WHERE scope = 'global' AND synthetic = 0 AND fanned_out_at IS NULL AND fire_at > ?1 AND expires_at > ?1", now);
      return row?.fire_at == null ? null : Number(row.fire_at);
    },
    /** Forget planned events of a withdrawn round that have not fired to anyone yet. Sent history is never touched. */
    async dropUnfiredEvents(keys) {
      let dropped = 0;
      for (let i = 0; i < keys.length; i += QUERY_PARAM_LIMIT) {
        const part = keys.slice(i, i + QUERY_PARAM_LIMIT);
        const marks = part.map(() => '?').join(',');
        await runBatch([
          db.prepare(`DELETE FROM deliveries WHERE event_key IN (${marks}) AND state != 'sent' AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.event_key = deliveries.event_key AND x.state = 'sent')`).bind(...part),
          db.prepare(`DELETE FROM events WHERE event_key IN (${marks}) AND scope = 'global' AND NOT EXISTS (SELECT 1 FROM deliveries WHERE deliveries.event_key = events.event_key AND deliveries.state = 'sent')`).bind(...part),
        ]);
        dropped += part.length;
      }
      return dropped;
    },
    /**
     * Record every PLANNED official event ahead of its time (idempotent, written only when something changed):
     *  - new key                      -> inserted, waits for its moment;
     *  - same key, details changed    -> refreshed (unless already sent);
     *  - official TIME changed, event not yet sent to anyone -> rescheduled: unsent deliveries are dropped and it fans out again at the new time;
     *  - official time changed AFTER a send -> the corrected time becomes its own occurrence `<key>#<fireAt>` (a new notification),
     *    while the old occurrence is superseded by the validity re-check. Nothing is ever lost by "already fanned out".
     */
    async planEvents(events, now, synthetic = false) {
      const summary = { planned: 0, inserted: 0, refreshed: 0, rescheduled: 0 };
      if (!events.length) return summary;
      const keys = [...new Set(events.flatMap(event => [event.eventKey, `${event.eventKey}#${event.fireAt}`]))];
      const existing = new Map((await chunked(keys, QUERY_PARAM_LIMIT, part => all(`SELECT event_key, kind, source_id, title, body, url_tab, source_url, fire_at, expires_at, synthetic, fanned_out_at FROM events WHERE event_key IN (${part.map(() => '?').join(',')})`, ...part))).map(row => [row.event_key, row]));
      const columns = '(event_key, kind, source_id, title, body, url_tab, source_url, fire_at, expires_at, synthetic, created_at, scope, owner_uid)';
      const values = (key, event) => [key, event.kind, event.sourceId, event.title, event.body, event.urlTab, event.sourceUrl ?? null, event.fireAt, event.expiresAt, synthetic ? 1 : 0, now];
      const notSent = 'NOT EXISTS (SELECT 1 FROM deliveries WHERE deliveries.event_key = events.event_key AND deliveries.state = \'sent\')';
      const statements = [];
      for (const event of events) {
        summary.planned++;
        const row = existing.get(event.eventKey);
        if (!row) { statements.push(db.prepare(`INSERT OR IGNORE INTO events ${columns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'global', NULL)`).bind(...values(event.eventKey, event))); summary.inserted++; continue; }
        const same = row.fire_at === event.fireAt && row.expires_at === event.expiresAt && row.title === event.title && row.body === event.body && row.kind === event.kind
          && row.source_id === event.sourceId && row.url_tab === event.urlTab && row.source_url === (event.sourceUrl ?? null) && row.synthetic === (synthetic ? 1 : 0);
        if (same) continue;
        const update = (extra = '') => db.prepare(`UPDATE events SET kind = ?, source_id = ?, title = ?, body = ?, url_tab = ?, source_url = ?, fire_at = ?, expires_at = ?, synthetic = ?${extra} WHERE event_key = ? AND ${notSent}`)
          .bind(event.kind, event.sourceId, event.title, event.body, event.urlTab, event.sourceUrl ?? null, event.fireAt, event.expiresAt, synthetic ? 1 : 0, event.eventKey);
        if (row.fire_at === event.fireAt || row.fanned_out_at == null) { statements.push(update()); summary.refreshed++; continue; }
        // The official time moved after this event had already been fanned out.
        const revisionKey = `${event.eventKey}#${event.fireAt}`;
        if (!existing.has(revisionKey)) statements.push(db.prepare(`INSERT OR IGNORE INTO events ${columns} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'global', NULL WHERE EXISTS (SELECT 1 FROM deliveries WHERE event_key = ? AND state = 'sent')`).bind(...values(revisionKey, event), event.eventKey));
        statements.push(db.prepare(`DELETE FROM deliveries WHERE event_key = ?1 AND NOT EXISTS (SELECT 1 FROM deliveries WHERE event_key = ?1 AND state = 'sent')`).bind(event.eventKey));
        statements.push(update(', fanned_out_at = NULL'));
        summary.rescheduled++;
      }
      if (statements.length) await runBatch(statements);
      return summary;
    },
    async getEvent(key) { return first('SELECT * FROM events WHERE event_key = ?', key); },
    /** Official events whose moment has come and which were not fanned out yet. Future events are recorded earlier (planEvents) but wait here. */
    async pendingFanOut(now) { return all("SELECT * FROM events WHERE fanned_out_at IS NULL AND scope = 'global' AND fire_at <= ?1 AND expires_at > ?1 ORDER BY fire_at LIMIT 100", now); },
    /** One delivery per ENABLED, currently ENTITLED device that existed when the event fired and opted in to its kind.
     *  `entitledSince`: the oldest acceptable "entitlement last verified" time; a device whose account has no fresh Pro record gets nothing. */
    async fanOut(event, now, { entitledSince } = {}) {
      if (event.scope === 'global' && Number.isFinite(entitledSince)) {
        await run(`INSERT OR IGNORE INTO deliveries (event_key, device_id, uid, state, attempts, next_attempt_at, created_at, updated_at)
          SELECT ?1, id, uid, 'pending', 0, ?2, ?2, ?2 FROM devices WHERE enabled = 1 AND created_at <= ?3 AND json_extract(prefs, ?4) = 1
          AND EXISTS (SELECT 1 FROM rate_limits r WHERE r.key = ?6 || devices.uid AND (r.count & 1) = 1 AND r.window_start >= ?5)`,
        event.event_key, now, event.fire_at, '$.' + event.kind, entitledSince, ENTITLEMENT_PREFIX);
      }
      await run('UPDATE events SET fanned_out_at = ? WHERE event_key = ? AND fanned_out_at IS NULL', now, event.event_key);
    },
    async countDeliveries(key) { return (await first('SELECT COUNT(*) AS n FROM deliveries WHERE event_key = ?', key)).n; },

    /** A test notification is pushed directly; this records it (event + one delivery) so it shows in the sender's history, marked 測試. */
    async recordTest({ uid, deviceId, kind, title, body, state, status = null, now }) {
      const key = 'test:' + crypto.randomUUID();
      await db.batch([
        db.prepare(`INSERT INTO events (event_key, kind, source_id, title, body, url_tab, fire_at, expires_at, synthetic, created_at, fanned_out_at, scope, owner_uid)
          VALUES (?1, ?2, 'test', ?3, ?4, 'schedule', ?5, ?5, 0, ?5, ?5, 'test', ?6)`).bind(key, kind, title, body, now, uid),
        db.prepare(`INSERT INTO deliveries (event_key, device_id, uid, state, attempts, next_attempt_at, last_status, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?5, ?5)`).bind(key, deviceId, uid, state, now, status),
      ]);
      return key;
    },

    /** The bell: ONLY what was actually delivered (or tried) to THIS user's devices - official events, their own reminders, their tests.
     *  One row per event however many devices; 'sent' means the push service accepted it, never that a phone confirmed receipt. */
    async inbox(uid, limit = 30) {
      const rows = await all(`SELECT e.event_key, e.kind, e.scope, e.title, e.body, e.source_url, e.fire_at, e.synthetic,
          SUM(CASE WHEN d.state = 'sent' THEN 1 ELSE 0 END) AS n_sent,
          SUM(CASE WHEN d.state IN ('pending','retry','sending') THEN 1 ELSE 0 END) AS n_pending,
          SUM(CASE WHEN d.state = 'failed' THEN 1 ELSE 0 END) AS n_failed,
          MAX(CASE WHEN d.state = 'sent' THEN d.updated_at END) AS sent_at,
          MAX(d.updated_at) AS touched_at
        FROM deliveries d JOIN events e ON e.event_key = d.event_key
        WHERE d.uid = ?1 AND d.state IN ('sent','pending','retry','sending','failed') AND (e.scope = 'global' OR e.owner_uid = ?1)
        GROUP BY e.event_key
        ORDER BY COALESCE(MAX(CASE WHEN d.state = 'sent' THEN d.updated_at END), MAX(d.updated_at)) DESC, e.event_key LIMIT ?2`, uid, limit);
      return rows.map(row => ({ ...row, status: row.n_sent > 0 ? 'sent' : row.n_pending > 0 ? 'pending' : 'failed', at: row.sent_at ?? row.touched_at }));
    },

    // ---- withdrawn-round tombstones (stored in `rate_limits` like the entitlement records: no schema change) ----
    /** Remember that FRESH data captured at `capturedAt` no longer listed these rounds before their deadline. Keeps the newest capture. */
    /**
     * Highest official-snapshot capture time ever accepted (a monotonic high-water mark, one atomic UPSERT ... RETURNING, safe under parallel runs).
     * A snapshot OLDER than the returned mark is a rollback / cached copy and must not drive planning or withdrawal.
     */
    async advanceSnapshotMark(capturedAt) {
      const row = await first('INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET window_start = MAX(window_start, ?2) RETURNING window_start', SNAPSHOT_MARK_KEY, capturedAt);
      return row.window_start;
    },
    /**
     * Withdraw rounds: record the permanent tombstones AND forget the unfired events. The tombstones are written FIRST (idempotent, MAX of capture time):
     * if anything fails midway, the leftover state is "tombstoned but events still present", which the next run finishes (the rows still show the round
     * as withdrawn). The reverse order would leave "events gone, no tombstone" - invisible to every later run and revivable by an older snapshot.
     * When everything fits one D1 batch the whole thing is a single atomic transaction.
     */
    async withdrawRounds({ roundIds, eventKeys, capturedAt }) {
      const marks = [];
      for (const id of roundIds) marks.push(db.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET window_start = MAX(window_start, ?2)').bind(WITHDRAWN_PREFIX + id, capturedAt));
      const drops = [];
      for (let i = 0; i < eventKeys.length; i += QUERY_PARAM_LIMIT) {
        const part = eventKeys.slice(i, i + QUERY_PARAM_LIMIT);
        const slots = part.map(() => '?').join(',');
        drops.push(
          db.prepare(`DELETE FROM deliveries WHERE event_key IN (${slots}) AND state != 'sent' AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.event_key = deliveries.event_key AND x.state = 'sent')`).bind(...part),
          db.prepare(`DELETE FROM events WHERE event_key IN (${slots}) AND scope = 'global' AND NOT EXISTS (SELECT 1 FROM deliveries WHERE deliveries.event_key = events.event_key AND deliveries.state = 'sent')`).bind(...part),
        );
      }
      if (marks.length + drops.length <= 40) await db.batch([...marks, ...drops]);
      else { await runBatch(marks); await runBatch(drops); }
      return eventKeys.length;
    },
    async markWithdrawn(roundIds, capturedAt) {
      for (let i = 0; i < roundIds.length; i += QUERY_PARAM_LIMIT / 3) {
        await runBatch(roundIds.slice(i, i + QUERY_PARAM_LIMIT / 3).map(id => db.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET window_start = MAX(window_start, ?2)').bind(WITHDRAWN_PREFIX + id, capturedAt)));
      }
    },
    /** roundId -> capture time of the snapshot that withdrew it (only for the ids asked about). */
    async withdrawnRounds(roundIds) {
      const rows = await chunked([...new Set(roundIds)], QUERY_PARAM_LIMIT, part => all(`SELECT key, window_start FROM rate_limits WHERE key IN (${part.map(() => '?').join(',')})`, ...part.map(id => WITHDRAWN_PREFIX + id)));
      return new Map(rows.map(row => [row.key.slice(WITHDRAWN_PREFIX.length), row.window_start]));
    },
    async clearWithdrawn(roundIds) {
      for (let i = 0; i < roundIds.length; i += QUERY_PARAM_LIMIT) {
        const part = roundIds.slice(i, i + QUERY_PARAM_LIMIT);
        await run(`DELETE FROM rate_limits WHERE key IN (${part.map(() => '?').join(',')})`, ...part.map(id => WITHDRAWN_PREFIX + id));
      }
    },

    // ---- entitlement records (who may receive official notifications) ----
    // Stored in `rate_limits` (key `ent:<uid>`, count = bit 1 pro / bit 2 admin, window_start = when it was last VERIFIED) so that no schema
    // change is needed; see docs/web-push-preview.md for the proposed dedicated table.
    async setEntitlement(uid, { pro, admin }, now) {
      await run('INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET window_start = ?2, count = ?3', ENTITLEMENT_PREFIX + uid, now, (pro ? 1 : 0) | (admin ? 2 : 0));
    },
    async setEntitlements(records, now) {
      await runBatch(records.map(([uid, { pro, admin }]) => db.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET window_start = ?2, count = ?3').bind(ENTITLEMENT_PREFIX + uid, now, (pro ? 1 : 0) | (admin ? 2 : 0))));
    },
    async getEntitlement(uid) {
      const row = await first('SELECT window_start, count FROM rate_limits WHERE key = ?', ENTITLEMENT_PREFIX + uid);
      return row ? { pro: (row.count & 1) === 1, admin: (row.count & 2) === 2, verifiedAt: row.window_start } : null;
    },
    async getEntitlements(uids) {
      const rows = await chunked([...new Set(uids)], QUERY_PARAM_LIMIT, part => all(`SELECT key, window_start, count FROM rate_limits WHERE key IN (${part.map(() => '?').join(',')})`, ...part.map(uid => ENTITLEMENT_PREFIX + uid)));
      return new Map(rows.map(row => [row.key.slice(ENTITLEMENT_PREFIX.length), { pro: (row.count & 1) === 1, admin: (row.count & 2) === 2, verifiedAt: row.window_start }]));
    },
    async entitlementUids() {
      // Accounts that were already verified as NOT Pro leave the periodic sweep (they cannot receive anything and must not eat its quota);
      // only never-verified device owners and currently-Pro records are re-checked. A revoked account comes back via its own next API call.
      return (await all('SELECT DISTINCT uid FROM devices WHERE enabled = 1 AND NOT EXISTS (SELECT 1 FROM rate_limits r WHERE r.key = ?3 || devices.uid AND (r.count & 1) = 0) UNION SELECT substr(key, ?1) FROM rate_limits WHERE key LIKE ?2 AND (count & 1) = 1', ENTITLEMENT_PREFIX.length + 1, ENTITLEMENT_PREFIX + '%', ENTITLEMENT_PREFIX)).map(row => row.uid ?? Object.values(row)[0]);
    },

    // ---- my reminders: every statement is scoped by uid, so another account's id simply matches nothing ----
    async countActiveReminders(uid) { return (await first("SELECT COUNT(*) AS n FROM reminders WHERE uid = ? AND status = 'scheduled'", uid)).n; },
    async createReminder({ uid, title, body, fireAt, timezone, enabled, now }) {
      const id = crypto.randomUUID();
      await run('INSERT INTO reminders (id, uid, title, body, fire_at, timezone, enabled, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, uid, title, body, fireAt, timezone, enabled ? 1 : 0, 'scheduled', now, now);
      return id;
    },
    async listReminders(uid) { return all('SELECT * FROM reminders WHERE uid = ? ORDER BY fire_at DESC LIMIT 100', uid); },
    async getReminder(id, uid) { return first('SELECT * FROM reminders WHERE id = ? AND uid = ?', id, uid); },
    async updateReminder(id, uid, { title, body, fireAt, timezone, enabled, now }) {
      const old = await first('SELECT fire_at FROM reminders WHERE id = ? AND uid = ?', id, uid);
      if (!old) return false;
      const result = await db.batch([
        db.prepare("UPDATE reminders SET title = ?, body = ?, fire_at = ?, timezone = ?, enabled = ?, status = 'scheduled', sent_at = NULL, updated_at = ? WHERE id = ? AND uid = ?")
          .bind(title, body, fireAt, timezone, enabled ? 1 : 0, now, id, uid),
        // An earlier occurrence that was queued but not yet pushed must not go out any more.
        db.prepare("UPDATE deliveries SET state = 'skipped', last_error = 'reminder-changed' WHERE event_key LIKE ? AND uid = ? AND state IN ('pending','retry','sending')")
          .bind(`reminder:${id}:%`, uid),
      ]);
      return changed(result[0]) === 1;
    },
    async deleteReminder(id, uid) {
      const found = await first('SELECT id FROM reminders WHERE id = ? AND uid = ?', id, uid);
      if (!found) return false;
      await db.batch([
        db.prepare("UPDATE deliveries SET state = 'skipped', last_error = 'reminder-deleted' WHERE event_key LIKE ?1 AND uid = ?2 AND state IN ('pending','retry','sending')").bind(`reminder:${id}:%`, uid),
        db.prepare('DELETE FROM reminders WHERE id = ?1 AND uid = ?2').bind(id, uid),
      ]);
      return true;
    },
    async dueReminders(now, windowMs) { return all("SELECT * FROM reminders WHERE enabled = 1 AND status = 'scheduled' AND fire_at <= ?1 AND fire_at > ?2 ORDER BY fire_at LIMIT 200", now, now - windowMs); },
    async expireReminders(now, windowMs) { await run("UPDATE reminders SET status = 'expired', updated_at = ?1 WHERE enabled = 1 AND status = 'scheduled' AND fire_at <= ?2", now, now - windowMs); },
    /** Atomic: only the worker whose UPDATE changed the row hands the reminder over, so overlapping dispatchers cannot double-create it. */
    async markReminder(id, status, now) {
      return changed(await run("UPDATE reminders SET status = ?1, sent_at = CASE WHEN ?1 = 'sent' THEN ?2 ELSE sent_at END, updated_at = ?2 WHERE id = ?3 AND status = 'scheduled'", status, now, id)) === 1;
    },
    /** Atomically claim the exact reminder version read by this dispatcher and create its private event. */
    async claimReminder(reminder, now, event) {
      const result = await db.batch([
        db.prepare("UPDATE reminders SET status = 'sent', sent_at = ?1, updated_at = ?1 WHERE id = ?2 AND uid = ?3 AND status = 'scheduled' AND enabled = 1 AND fire_at = ?4 AND updated_at = ?5 AND title = ?6 AND body = ?7")
          .bind(now, reminder.id, reminder.uid, reminder.fire_at, reminder.updated_at, reminder.title, reminder.body),
        db.prepare(`INSERT OR IGNORE INTO events (event_key, kind, source_id, title, body, url_tab, source_url, fire_at, expires_at, synthetic, created_at, scope, owner_uid)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8, 0, ?9, 'user', ?10
          WHERE EXISTS (SELECT 1 FROM reminders WHERE id = ?11 AND uid = ?10 AND status = 'sent' AND sent_at = ?9 AND fire_at = ?7 AND title = ?4 AND body = ?12)`)
          .bind(event.eventKey, event.kind, event.sourceId, event.title, event.body, event.urlTab, event.fireAt, event.expiresAt, now, reminder.uid, reminder.id, reminder.body),
      ]);
      return changed(result[0]) === 1;
    },
    async markReminderByEventKey(key, status, now) {
      const [, id] = key.split(':');
      await run("UPDATE reminders SET status = ?1, updated_at = ?2 WHERE id = ?3 AND status = 'sent'", status, now, id);
    },

    // ---- official schedules (administrators) ----
    async listSchedules() { return all('SELECT * FROM schedules WHERE deleted_at IS NULL ORDER BY COALESCE(end_at, start_at, claim_at) DESC, created_at DESC LIMIT 200'); },
    async schedulesForMerge() { return all('SELECT * FROM schedules'); },
    async getSchedule(id) { return first('SELECT * FROM schedules WHERE id = ?', id); },
    async countSchedules() { return (await first('SELECT COUNT(*) AS n FROM schedules WHERE deleted_at IS NULL')).n; },
    async createSchedule(actor, value, now) {
      const id = crypto.randomUUID();
      const after = JSON.stringify(value);
      await db.batch([
        db.prepare(`INSERT INTO schedules (id, round_id, title, source_url, start_at, end_at, claim_at, lead_minutes, notes, status, version, created_by, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, ?12, ?12)`).bind(id, value.roundId, value.title, value.sourceUrl, value.startAt, value.endAt, value.claimAt, value.leadMinutes, value.notes, value.status, actor, now),
        db.prepare('INSERT INTO schedule_audit (schedule_id, at, actor_uid, action, before_json, after_json) VALUES (?1, ?2, ?3, ?4, NULL, ?5)').bind(id, now, actor, 'create', after),
      ]);
      return id;
    },
    /** Optimistic version check: a stale editor cannot silently overwrite a newer change. */
    async updateSchedule(id, actor, expectedVersion, value, action, now) {
      const before = await first('SELECT * FROM schedules WHERE id = ?', id);
      if (!before) return { error: 'not-found' };
      if (before.version !== expectedVersion) return { error: 'conflict', current: before };
      const result = await run(`UPDATE schedules SET round_id = ?, title = ?, source_url = ?, start_at = ?, end_at = ?, claim_at = ?, lead_minutes = ?, notes = ?, status = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND version = ?`, value.roundId, value.title, value.sourceUrl, value.startAt, value.endAt, value.claimAt, value.leadMinutes, value.notes, value.status, now, id, expectedVersion);
      if (changed(result) !== 1) return { error: 'conflict' };
      await run('INSERT INTO schedule_audit (schedule_id, at, actor_uid, action, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)', id, now, actor, action, JSON.stringify(before), JSON.stringify(value));
      return { ok: true };
    },
    async deleteSchedule(id, actor, now) {
      const before = await first('SELECT * FROM schedules WHERE id = ?', id);
      if (!before) return false;
      if (before.deleted_at != null) return false;
      await db.batch([
        db.prepare('INSERT INTO schedule_audit (schedule_id, at, actor_uid, action, before_json, after_json) VALUES (?1, ?2, ?3, ?4, ?5, NULL)').bind(id, now, actor, 'delete', JSON.stringify(before)),
        db.prepare("UPDATE schedules SET deleted_at = ?1, status = 'cancelled', version = version + 1, updated_at = ?1 WHERE id = ?2").bind(now, id),
      ]);
      return true;
    },
    async scheduleAudit(id, limit = 20) { return all('SELECT at, actor_uid, action FROM schedule_audit WHERE schedule_id = ? ORDER BY id DESC LIMIT ?', id, limit); },
    /** Delivery state per event key. Chunked: D1 rejects statements with more than 100 bound parameters. */
    async eventStates(keys) {
      const unique = [...new Set(keys)];
      if (!unique.length) return new Map();
      const rows = await chunked(unique, QUERY_PARAM_LIMIT, async part => all(`SELECT e.event_key, e.fanned_out_at, SUM(CASE WHEN d.state = 'sent' THEN 1 ELSE 0 END) AS sent, SUM(CASE WHEN d.state IN ('pending','retry','sending') THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN d.state = 'failed' THEN 1 ELSE 0 END) AS failed, COUNT(d.device_id) AS total FROM events e LEFT JOIN deliveries d ON d.event_key = e.event_key WHERE e.event_key IN (${part.map(() => '?').join(',')}) GROUP BY e.event_key`, ...part));
      return new Map(rows.map(row => [row.event_key, row]));
    },

    /** Atomically take ownership of due deliveries: ONE statement flips them to 'sending' (so overlapping dispatchers can never both own a
     *  row) and a second one reads what is needed to send them. Two D1 queries however many rows are claimed. */
    async claimDue(now, limit, { excludeSourceUrl = null, excludeKinds = [] } = {}) {
      // Deferred rows are not claimed at all: no attempt is consumed and no state changes, so they resume untouched once the source is trusted again.
      const kinds = excludeKinds.length ? JSON.stringify(excludeKinds) : null;
      const claimed = await all(`UPDATE deliveries SET state = 'sending', attempts = attempts + 1, lease_until = ?1 + ?2, updated_at = ?1
        WHERE rowid IN (SELECT d.rowid FROM deliveries d JOIN events e ON e.event_key = d.event_key
          WHERE ((d.state IN ('pending','retry') AND d.next_attempt_at <= ?1) OR (d.state = 'sending' AND d.lease_until < ?1))
            AND (?4 IS NULL OR e.source_url IS NULL OR e.source_url <> ?4)
            AND (?5 IS NULL OR e.scope <> 'global' OR e.kind NOT IN (SELECT value FROM json_each(?5)))
          ORDER BY d.next_attempt_at LIMIT ?3)
        RETURNING event_key, device_id`, now, LEASE_MS, Math.min(limit, 40), excludeSourceUrl, kinds);
      if (!claimed.length) return [];
      const marks = claimed.map(() => '(?, ?)').join(',');
      return all(`SELECT d.event_key, d.device_id, d.attempts, e.kind, e.title, e.body, e.url_tab, e.source_url, e.fire_at, e.expires_at, e.synthetic, e.source_id, e.scope, e.owner_uid,
          v.uid, v.endpoint, v.p256dh, v.auth, v.prefs, v.enabled
        FROM deliveries d JOIN events e ON e.event_key = d.event_key LEFT JOIN devices v ON v.id = d.device_id
        WHERE d.state = 'sending' AND (d.event_key, d.device_id) IN (VALUES ${marks})`, ...claimed.flatMap(row => [row.event_key, row.device_id]));
    },
    async finishDelivery(key, deviceId, { attempt, state, status = null, error = null, nextAttemptAt = 0, now }) {
      return changed(await run('UPDATE deliveries SET state = ?, last_status = ?, last_error = ?, next_attempt_at = ?, lease_until = NULL, updated_at = ? WHERE event_key = ? AND device_id = ? AND state = ? AND attempts = ?',
        state, status, error, nextAttemptAt, now, key, deviceId, 'sending', attempt)) === 1;
    },
    async bumpFailure(deviceId) { await run('UPDATE devices SET fail_count = fail_count + 1 WHERE id = ?', deviceId); },
    /**
     * Writes the outcome of a whole send round in batched statements (D1 counts queries per invocation). Every statement is fenced on
     * the delivery still being OUR 'sending' attempt, so a worker whose lease was taken over changes nothing. Returns the applied/stale
     * flag per outcome: { row, state, status, error, nextAttemptAt, device: 'ok'|'gone'|'fail'|null }.
     */
    async applyOutcomes(outcomes, now) {
      if (!outcomes.length) return [];
      const statements = [], index = [];
      for (const o of outcomes) {
        const fence = 'EXISTS (SELECT 1 FROM deliveries WHERE event_key = ? AND device_id = ? AND state = \'sending\' AND attempts = ?)';
        const fenceArgs = [o.row.event_key, o.row.device_id, o.row.attempts];
        if (o.device === 'ok') statements.push(db.prepare(`UPDATE devices SET last_ok_at = ?, fail_count = 0 WHERE id = ? AND ${fence}`).bind(now, o.row.device_id, ...fenceArgs));
        if (o.device === 'fail') statements.push(db.prepare(`UPDATE devices SET fail_count = fail_count + 1 WHERE id = ? AND ${fence}`).bind(o.row.device_id, ...fenceArgs));
        if (o.device === 'gone') {
          statements.push(db.prepare(`UPDATE devices SET enabled = 0, disabled_reason = 'subscription-gone', endpoint = '', p256dh = '', auth = '', updated_at = ? WHERE id = ? AND ${fence}`).bind(now, o.row.device_id, ...fenceArgs));
          statements.push(db.prepare(`UPDATE deliveries SET state = 'skipped', last_error = 'subscription-gone' WHERE device_id = ? AND state IN ('pending','retry') AND ${fence}`).bind(o.row.device_id, ...fenceArgs));
        }
        index.push(statements.length);
        statements.push(db.prepare('UPDATE deliveries SET state = ?, last_status = ?, last_error = ?, next_attempt_at = ?, lease_until = NULL, updated_at = ? WHERE event_key = ? AND device_id = ? AND state = \'sending\' AND attempts = ?')
          .bind(o.state, o.status ?? null, o.error ?? null, o.nextAttemptAt ?? 0, now, o.row.event_key, o.row.device_id, o.row.attempts));
        if (o.log) statements.push(db.prepare('INSERT INTO push_log (at, code, device_id, event_key, detail) VALUES (?, ?, ?, ?, ?)').bind(now, o.log.code, o.row.device_id, o.row.event_key, o.log.detail == null ? null : String(o.log.detail).slice(0, 200)));
      }
      const results = await runBatch(statements);
      return index.map(position => changed(results[position]) === 1);
    },

    async deliveryStates(key) { return all('SELECT device_id, state, attempts, last_status FROM deliveries WHERE event_key = ? ORDER BY device_id', key); },
  };
}
