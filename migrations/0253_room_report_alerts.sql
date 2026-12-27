-- Outbox table for immediate new room-report moderation alerts (2026-12-26-room-report-new-alert).
-- Reserved migration number: 0253 (issued by release duty hub 76da05df; 0251 event awards, 0252 card save version check).
-- Only newly created room_report_groups insert a row atomically inside submitRoomReport;
-- monotonic commit-order `id` + partial index `WHERE sent_at IS NULL` gives 0 idle D1 reads,
-- exact burst counts, and zero missed or duplicate notifications.
CREATE TABLE room_report_alerts (
  id INTEGER PRIMARY KEY,
  group_id TEXT NOT NULL UNIQUE REFERENCES room_report_groups(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX room_report_alerts_pending
  ON room_report_alerts(id ASC)
  WHERE sent_at IS NULL;
