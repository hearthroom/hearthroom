-- Stored random readable short code (`RR-XXXX-XXXX`) for room report groups (2026-12-26).
-- Reserved migration number: 0249 (confirmed with SDK integration line; 0247/0248 reserved by sibling branches).
-- Partial UNIQUE index enforces DB-level uniqueness on non-null codes while allowing existing
-- rows to start NULL and be backfilled idempotently via `backfillRoomReportShortCodes`.
ALTER TABLE room_report_groups ADD COLUMN short_code TEXT CHECK(short_code IS NULL OR short_code <> '');
CREATE UNIQUE INDEX room_report_groups_short_code
  ON room_report_groups(short_code)
  WHERE short_code IS NOT NULL;
CREATE INDEX room_report_groups_missing_short_code
  ON room_report_groups(id)
  WHERE short_code IS NULL;
