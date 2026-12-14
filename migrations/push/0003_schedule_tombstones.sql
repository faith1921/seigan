-- Preserve deleted/cancelled administrator schedule identities so a later public snapshot cannot revive them.
-- Additive only: existing subscriptions, events, deliveries, reminders and schedule audit rows are untouched.
ALTER TABLE schedules ADD COLUMN deleted_at INTEGER;
CREATE INDEX IF NOT EXISTS schedules_round_state ON schedules(round_id, status, deleted_at);
