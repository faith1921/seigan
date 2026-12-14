-- PREVIEW D1 ONLY. Verify the database ID in Cloudflare before running.
-- Removes marked fixtures and test-notification history; preserves devices, official events,
-- real schedules, personal data without fixture IDs, and all Production/Firebase data.

DELETE FROM deliveries
WHERE event_key IN (
  SELECT event_key FROM events
  WHERE synthetic = 1 OR scope = 'test' OR event_key LIKE 'preview-seed:%'
     OR source_id LIKE 'preview-seed:reminder:%'
)
   OR event_key LIKE 'test:%'
   OR event_key LIKE 'preview-seed:%'
   OR event_key LIKE 'reminder:preview-seed:reminder:%';

DELETE FROM push_log
WHERE event_key IN (
  SELECT event_key FROM events
  WHERE synthetic = 1 OR scope = 'test' OR event_key LIKE 'preview-seed:%'
     OR source_id LIKE 'preview-seed:reminder:%'
)
   OR event_key LIKE 'test:%'
   OR event_key LIKE 'preview-seed:%'
   OR event_key LIKE 'reminder:preview-seed:reminder:%';

DELETE FROM events
WHERE synthetic = 1 OR scope = 'test' OR event_key LIKE 'preview-seed:%'
   OR source_id LIKE 'preview-seed:reminder:%';

DELETE FROM schedule_audit
WHERE schedule_id LIKE 'preview-seed:%';

DELETE FROM schedules
WHERE created_by = 'preview-fixture-v1'
  AND id LIKE 'preview-seed:%';

DELETE FROM reminders
WHERE id LIKE 'preview-seed:reminder:%';

-- All counts must be zero after cleanup.
SELECT 'marked_events' AS check_name, COUNT(*) AS remaining FROM events
WHERE synthetic = 1 OR scope = 'test' OR event_key LIKE 'preview-seed:%'
   OR source_id LIKE 'preview-seed:reminder:%'
UNION ALL
SELECT 'marked_deliveries', COUNT(*) FROM deliveries
WHERE event_key LIKE 'preview-seed:%'
   OR event_key LIKE 'test:%'
   OR event_key LIKE 'reminder:preview-seed:reminder:%'
UNION ALL
SELECT 'fixture_schedules', COUNT(*) FROM schedules
WHERE created_by = 'preview-fixture-v1' AND id LIKE 'preview-seed:%'
UNION ALL
SELECT 'fixture_schedule_audit', COUNT(*) FROM schedule_audit
WHERE schedule_id LIKE 'preview-seed:%'
UNION ALL
SELECT 'fixture_reminders', COUNT(*) FROM reminders
WHERE id LIKE 'preview-seed:reminder:%';
