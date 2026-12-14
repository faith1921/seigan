-- Web Push v1 storage. SQLite-compatible Preview schema; never attach Preview storage to Production.
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  endpoint_hash TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  prefs TEXT NOT NULL,
  label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  disabled_reason TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_ok_at INTEGER
);
CREATE INDEX IF NOT EXISTS devices_uid ON devices(uid);

CREATE TABLE IF NOT EXISTS events (
  event_key TEXT PRIMARY KEY,           -- deterministic idempotency key, e.g. lottery_soon:<roundId>
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url_tab TEXT NOT NULL,
  source_url TEXT,
  fire_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  synthetic INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  fanned_out_at INTEGER
);
CREATE INDEX IF NOT EXISTS events_recent ON events(created_at);

CREATE TABLE IF NOT EXISTS deliveries (
  event_key TEXT NOT NULL,
  device_id TEXT NOT NULL,
  state TEXT NOT NULL,                  -- pending | sending | retry | sent | gone | failed | skipped
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_until INTEGER,
  last_status INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (event_key, device_id)    -- the atomic de-duplication: one delivery per event per device, ever
);
CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(state, next_attempt_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS push_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  code TEXT NOT NULL,
  device_id TEXT,
  event_key TEXT,
  detail TEXT                            -- never contains an endpoint, key or token
);
