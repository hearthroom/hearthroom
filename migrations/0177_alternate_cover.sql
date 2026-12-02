ALTER TABLE card_numbers ADD COLUMN cover_alternate_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (cover_alternate_enabled IN (0,1) AND NOT (cover_alternate_enabled=1 AND cover_author_sensitive=1));
ALTER TABLE card_numbers ADD COLUMN cover_alternate_key TEXT;
ALTER TABLE card_numbers ADD COLUMN cover_alternate_digest TEXT;
ALTER TABLE hosting_versions ADD COLUMN cover_alternate_key TEXT;

CREATE INDEX idx_card_numbers_alternate_cover_key ON card_numbers(cover_alternate_key) WHERE cover_alternate_key IS NOT NULL;
CREATE INDEX idx_hosting_versions_alternate_cover_key ON hosting_versions(cover_alternate_key) WHERE cover_alternate_key IS NOT NULL;

CREATE TRIGGER cover_alternate_draft_ref
AFTER UPDATE OF cover_alternate_key ON card_numbers
WHEN OLD.cover_alternate_key IS NOT NEW.cover_alternate_key
BEGIN
  DELETE FROM avatar_cleanup WHERE key='alternate-covers/'||NEW.cover_alternate_key;
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT 'alternate-covers/'||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE OLD.cover_alternate_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END;

CREATE TRIGGER cover_alternate_version_ref
AFTER UPDATE OF cover_alternate_key ON hosting_versions
WHEN OLD.cover_alternate_key IS NOT NEW.cover_alternate_key
BEGIN
  DELETE FROM avatar_cleanup WHERE key='alternate-covers/'||NEW.cover_alternate_key;
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT 'alternate-covers/'||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE OLD.cover_alternate_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=OLD.cover_alternate_key)
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END;

CREATE TRIGGER cover_alternate_version_removed
AFTER DELETE ON hosting_versions
WHEN OLD.cover_alternate_key IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT 'alternate-covers/'||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE NOT EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=OLD.cover_alternate_key)
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END;

CREATE TRIGGER cover_alternate_board_revision
AFTER UPDATE OF cover_alternate_enabled, cover_alternate_key ON card_numbers
WHEN (OLD.cover_alternate_enabled<>NEW.cover_alternate_enabled
   OR (NEW.cover_alternate_enabled=1 AND OLD.cover_alternate_key IS NOT NEW.cover_alternate_key))
 AND (OLD.cover_author_sensitive OR OLD.cover_review_sensitive) = (NEW.cover_author_sensitive OR NEW.cover_review_sensitive)
 AND EXISTS (SELECT 1 FROM cards WHERE id=NEW.num AND status='approved')
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

-- Read-only preview of the one-time change. A flag without a catalog row is
-- outside this batch because the source draft and its owner are unknown here.
CREATE VIEW cover_tag_rule_affected AS
SELECT c.id AS card_id, COALESCE(
  (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
  (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))
) AS member_id
FROM card_numbers n CROSS JOIN cards c ON c.id=n.num
WHERE n.cover_author_sensitive=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(c.tags) t WHERE lower(trim(t.value)) IN ('r18g','重口味','hardcore','ハード','하드코어')
);

-- Schema installation alone changes no existing marks or notifications. The
-- operator inserts the reviewed aggregate counts after the database write is
-- approved. The single statement keeps the notification and flag changes atomic.
CREATE TABLE cover_tag_rule_rollout (
  id INTEGER PRIMARY KEY CHECK (id=1),
  expected_cards INTEGER NOT NULL CHECK (expected_cards>=0),
  expected_authors INTEGER NOT NULL CHECK (expected_authors>=0),
  applied_at INTEGER NOT NULL
);

CREATE TRIGGER apply_cover_tag_rule
AFTER INSERT ON cover_tag_rule_rollout
BEGIN
  SELECT CASE WHEN COUNT(*)<>NEW.expected_cards OR COUNT(DISTINCT a.member_id)<>NEW.expected_authors
    OR COUNT(m.id)<>COUNT(*) THEN RAISE(ABORT, 'cover_tag_rule_count_changed') END
  FROM cover_tag_rule_affected a LEFT JOIN members m ON m.id=a.member_id AND m.account_class='normal';

  INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,extra,delivered,push_at,card_id)
  SELECT 'cover-tag-rule-v1:'||member_id,member_id,'cover_tag_rule',
    CASE WHEN COUNT(*)=1 THEN '/cards/'||MIN(card_id)||'/edit' ELSE '/mine' END,
    NEW.applied_at,
    json_object('count',COUNT(*)),
    1,NEW.applied_at,CASE WHEN COUNT(*)=1 THEN MIN(card_id) END
  FROM cover_tag_rule_affected GROUP BY member_id;

  UPDATE card_numbers SET cover_author_sensitive=0 WHERE num IN (SELECT card_id FROM cover_tag_rule_affected);
  INSERT INTO ops_metrics(metric,operation,outcome,value)
  VALUES ('cover_alternate','migration','clear',NEW.expected_cards)
  ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+excluded.value;
END;
