-- Shared room AI gets its own switch, separate from rooms (default OFF).
-- The CHECK on feature_gates lists every feature, so the table is rebuilt the way 0242 did it: existing rows are
-- copied as they are, and 0239's trigger is dropped and recreated around the swap.
DROP TRIGGER IF EXISTS drop_ungated_game_before_approval;
CREATE TABLE feature_gates_next_room_ai (
 feature TEXT PRIMARY KEY CHECK(feature IN ('games','events','rooms','room_ai')),
 mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
 group_id TEXT REFERENCES test_groups(id),
 updated_at INTEGER NOT NULL,
 CHECK((mode = 'group') = (group_id IS NOT NULL))
) WITHOUT ROWID;
INSERT INTO feature_gates_next_room_ai(feature, mode, group_id, updated_at) SELECT feature, mode, group_id, updated_at FROM feature_gates;
DROP TABLE feature_gates;
ALTER TABLE feature_gates_next_room_ai RENAME TO feature_gates;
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
INSERT INTO feature_gates (feature, mode, group_id, updated_at) VALUES ('room_ai', 'off', NULL, 1798243200000);
