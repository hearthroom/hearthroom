-- 房間存檔（保留 30 天）底層表與功能開關（預設 off，不進第三班）。
-- 1. 重建 feature_gates 加入 'room_save'（沿用 0245 做法並重建 0239 trigger）。
DROP TRIGGER IF EXISTS drop_ungated_game_before_approval;
CREATE TABLE feature_gates_next_room_save (
  feature TEXT PRIMARY KEY CHECK(feature IN ('games','events','rooms','room_ai','room_save')),
  mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
  group_id TEXT REFERENCES test_groups(id),
  updated_at INTEGER NOT NULL,
  CHECK((mode = 'group') = (group_id IS NOT NULL))
) WITHOUT ROWID;
INSERT INTO feature_gates_next_room_save(feature, mode, group_id, updated_at)
  SELECT feature, mode, group_id, updated_at FROM feature_gates;
DROP TABLE feature_gates;
ALTER TABLE feature_gates_next_room_save RENAME TO feature_gates;
CREATE TRIGGER drop_ungated_game_before_approval BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status='approved' AND OLD.status IS NOT 'approved' BEGIN
  UPDATE card_game_reviews SET status='none', generation=lower(hex(randomblob(16)))
  WHERE status='pending'
    AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id)
    AND NOT EXISTS(SELECT 1 FROM hosting_versions v WHERE v.submission_id=NEW.id AND (
      EXISTS(SELECT 1 FROM feature_gates f WHERE f.feature='games' AND (f.mode='on' OR (f.mode='group' AND EXISTS(
        SELECT 1 FROM test_group_members t WHERE t.group_id=f.group_id AND t.member_id=v.member_id))))
      OR EXISTS(SELECT 1 FROM cards c WHERE c.id=v.card_id AND c.is_game=1)));
END;
INSERT OR IGNORE INTO feature_gates (feature, mode, group_id, updated_at)
  VALUES ('room_save', 'off', NULL, 1798329600000);

-- 2. room_card_versions 增加保留天數與最近活躍時間（巡查只掃近 26 小時有活動的房，休眠房靠 /enter 擋）。
ALTER TABLE room_card_versions ADD COLUMN keep_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE room_card_versions ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0;
UPDATE room_card_versions SET last_active_at = created_at WHERE last_active_at = 0;

DROP INDEX IF EXISTS idx_room_card_versions_card_active;
CREATE INDEX idx_room_card_versions_card_active
  ON room_card_versions (provider, source_role_id, version_token, ended_at, expires_at, created_at, last_active_at, room_id)
  WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_room_card_versions_active_window
  ON room_card_versions (ended_at, last_active_at, expires_at, room_id)
  WHERE ended_at IS NULL;

-- 3. member_recent_rooms 增加保留天數、可續玩截止日、移出時間與最後 /enter 時間。
ALTER TABLE member_recent_rooms ADD COLUMN keep_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_recent_rooms ADD COLUMN keep_until INTEGER;
ALTER TABLE member_recent_rooms ADD COLUMN removed_at INTEGER;
ALTER TABLE member_recent_rooms ADD COLUMN last_entered_at INTEGER NOT NULL DEFAULT 0;
UPDATE member_recent_rooms SET last_entered_at = joined_at WHERE last_entered_at = 0;

CREATE INDEX IF NOT EXISTS member_recent_rooms_active_sweep
  ON member_recent_rooms (last_entered_at DESC, member_id)
  WHERE ended_at IS NULL AND removed_at IS NULL;

CREATE INDEX IF NOT EXISTS member_recent_rooms_member_entered
  ON member_recent_rooms (member_id, last_entered_at DESC, room_code);

CREATE INDEX IF NOT EXISTS member_recent_rooms_keep
  ON member_recent_rooms (member_id, keep_until DESC)
  WHERE keep_until IS NOT NULL AND ended_at IS NULL AND removed_at IS NULL;
