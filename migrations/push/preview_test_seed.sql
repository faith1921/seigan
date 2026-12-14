-- PREVIEW ONLY: synthetic UI fixtures, AFTER 0001_init.sql and 0002_history_reminders_schedules.sql.
-- Never run against Production. INSERT OR IGNORE: repeatable, no data loss.
-- All active synthetic notification times are >= 60 days ahead on first insert.
-- No subscriptions, push deliveries, sent history or external requests are created.
-- The placeholder URLs do NOT represent real AKB48 announcements.

INSERT OR IGNORE INTO schedules
  (id, round_id, title, source_url, start_at, end_at, claim_at, lead_minutes, notes, status, version, created_by, created_at, updated_at)
VALUES
  ('preview-seed:active', 'preview-seed:lottery-a',
   '【Preview 測試資料】抽選 A（非真實活動）',
   'https://www.akb48.co.jp/news/detailpage/900000001',
   CAST(strftime('%s', date('now', '+60 days') || ' 01:00:00') AS INTEGER) * 1000,
   CAST(strftime('%s', date('now', '+67 days') || ' 04:00:00') AS INTEGER) * 1000,
   CAST(strftime('%s', date('now', '+70 days') || ' 03:00:00') AS INTEGER) * 1000,
   180, '合成資料，用於驗收 Preview 排程顯示；不是官方公告。',
   'active', 1, 'preview-fixture-v1',
   CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

INSERT OR IGNORE INTO schedules
  (id, round_id, title, source_url, start_at, end_at, claim_at, lead_minutes, notes, status, version, created_by, created_at, updated_at)
VALUES
  ('preview-seed:paused', 'preview-seed:lottery-paused',
   '【Preview 測試資料】已暫停抽選（非真實活動）',
   'https://www.akb48.co.jp/news/detailpage/900000002',
   CAST(strftime('%s', date('now', '+75 days') || ' 01:00:00') AS INTEGER) * 1000,
   CAST(strftime('%s', date('now', '+78 days') || ' 04:00:00') AS INTEGER) * 1000,
   NULL, 180, '確認暫停標籤和恢復操作。',
   'paused', 1, 'preview-fixture-v1',
   CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

INSERT OR IGNORE INTO schedules
  (id, round_id, title, source_url, start_at, end_at, claim_at, lead_minutes, notes, status, version, created_by, created_at, updated_at)
VALUES
  ('preview-seed:cancelled', 'preview-seed:lottery-cancelled',
   '【Preview 測試資料】已取消抽選（非真實活動）',
   'https://www.akb48.co.jp/news/detailpage/900000003',
   CAST(strftime('%s', date('now', '-9 days') || ' 01:00:00') AS INTEGER) * 1000,
   CAST(strftime('%s', date('now', '-7 days') || ' 04:00:00') AS INTEGER) * 1000,
   NULL, 180, '確認取消標籤；不得重新派送舊通知。',
   'cancelled', 1, 'preview-fixture-v1',
   CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

-- Audit rows are written once, only for fixtures we created.
INSERT INTO schedule_audit (schedule_id, at, actor_uid, action, before_json, after_json)
SELECT s.id, s.created_at, 'preview-fixture-v1', 'create', NULL,
       json_object('fixture', 1, 'roundId', s.round_id, 'status', s.status)
FROM schedules s
WHERE s.created_by = 'preview-fixture-v1'
  AND s.id IN ('preview-seed:active', 'preview-seed:paused', 'preview-seed:cancelled')
  AND NOT EXISTS (SELECT 1 FROM schedule_audit a WHERE a.schedule_id = s.id AND a.actor_uid = 'preview-fixture-v1');

-- Personal reminder UI and dispatch are retired. Do not create new reminder rows;
-- existing reminders are retained untouched for compatibility and data preservation.
