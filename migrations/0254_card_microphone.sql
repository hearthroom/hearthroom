-- 卡片使用麥克風（任務 2026-12-22-sandbox-microphone）：總開關與送審單上的標示。
-- feature_gates 的 CHECK 是固定清單，SQLite 改不了約束，所以重建；原有列原樣複製（線上模式可能已被改過）。
-- 0239 的觸發器內文提到這張表：改名時 SQLite 會檢查它，所以先拿掉、換完表再原樣建回（沿用 0246_room_save.sql）。

DROP TRIGGER IF EXISTS drop_ungated_game_before_approval;
CREATE TABLE feature_gates_next_microphone (
  feature TEXT PRIMARY KEY CHECK(feature IN ('games','events','rooms','room_ai','room_save','microphone')),
  mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
  group_id TEXT REFERENCES test_groups(id),
  updated_at INTEGER NOT NULL,
  CHECK((mode = 'group') = (group_id IS NOT NULL))
) WITHOUT ROWID;
INSERT INTO feature_gates_next_microphone(feature, mode, group_id, updated_at)
  SELECT feature, mode, group_id, updated_at FROM feature_gates;
DROP TABLE feature_gates;
ALTER TABLE feature_gates_next_microphone RENAME TO feature_gates;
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

-- 上線時對所有人都是關的。
INSERT OR IGNORE INTO feature_gates(feature, mode, group_id, updated_at)
  VALUES ('microphone', 'off', NULL, 1798070400000);

-- 這次送審的版本有沒有宣告麥克風。舊單在有這個宣告之前送出，一律是沒有。
ALTER TABLE review_submissions ADD COLUMN review_microphone INTEGER NOT NULL DEFAULT 0 CHECK(review_microphone IN (0,1));
