CREATE TABLE card_heat_sync_cursor (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  last_id INTEGER NOT NULL DEFAULT 0,
  high_water INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL DEFAULT 0,
  scanned INTEGER NOT NULL DEFAULT 0,
  failed_batches INTEGER NOT NULL DEFAULT 0,
  lease TEXT NOT NULL DEFAULT '',
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO card_heat_sync_cursor (singleton) VALUES (1);
