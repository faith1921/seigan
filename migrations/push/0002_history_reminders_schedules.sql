-- Web Push v1 phase 2. SQLite-compatible and non-destructive: only adds columns, indexes and tables.
-- Existing devices / events / deliveries / rate_limits / push_log rows (including the registered iPhone) are kept as they are.

-- 1. Per-user notification history ------------------------------------------------------------------------------------------------
ALTER TABLE events ADD COLUMN scope TEXT NOT NULL DEFAULT 'global';   -- global (official, shared) | user (personal reminder) | test
ALTER TABLE events ADD COLUMN owner_uid TEXT;                          -- set for user / test events; NULL for global ones
ALTER TABLE deliveries ADD COLUMN uid TEXT;                            -- whose device this delivery was for (survives device deletion)
UPDATE deliveries SET uid = (SELECT uid FROM devices WHERE devices.id = deliveries.device_id) WHERE uid IS NULL;
CREATE INDEX IF NOT EXISTS deliveries_uid ON deliveries(uid, updated_at);

-- 2. My custom reminders (one-shot; `recurrence` is reserved for later) --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  fire_at INTEGER NOT NULL,              -- UTC milliseconds
  timezone TEXT NOT NULL DEFAULT 'Asia/Taipei',
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'scheduled',   -- scheduled | sent | missed (no enabled device) | expired | cancelled
  recurrence TEXT,                       -- reserved (NULL = one-shot)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS reminders_uid ON reminders(uid, fire_at);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status, enabled, fire_at);

-- 3. Official schedules entered by administrators (the source for the three lottery notifications + the claim notice) -----------------
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL UNIQUE,         -- round identifier; also the root of the deterministic event keys
  title TEXT NOT NULL,
  source_url TEXT NOT NULL,              -- official announcement URL (allow-listed hosts)
  start_at INTEGER,                      -- UTC ms of 抽選開始 (entered in Asia/Tokyo)
  end_at INTEGER,                        -- UTC ms of 抽選截止
  claim_at INTEGER,                      -- UTC ms of the 領券公告 (NULL = not scheduled)
  lead_minutes INTEGER NOT NULL DEFAULT 180,   -- 截止前提醒 lead time (3 hours by default)
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active', -- active | paused | cancelled
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS schedules_status ON schedules(status, updated_at);

-- 4. Change history of schedules (who changed what, before/after) -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schedule_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor_uid TEXT NOT NULL,
  action TEXT NOT NULL,                  -- create | update | pause | resume | cancel | delete | publish-claim
  before_json TEXT,
  after_json TEXT
);
CREATE INDEX IF NOT EXISTS schedule_audit_by_schedule ON schedule_audit(schedule_id, at);
