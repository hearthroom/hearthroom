ALTER TABLE comment_keywords ADD COLUMN category TEXT NOT NULL DEFAULT 'general'
  CHECK (category IN ('general', 'advertising'));
ALTER TABLE comment_keywords ADD COLUMN match_key TEXT;
CREATE UNIQUE INDEX idx_comment_keywords_match_key ON comment_keywords(match_key)
  WHERE match_key IS NOT NULL;

INSERT INTO comment_keywords (id, pattern, created_by, created_at, category, match_key)
VALUES
  ('advertising-invite-zh-hans', '代邀请', 'system', CAST(unixepoch('subsec') * 1000 AS INTEGER), 'advertising', '代邀请'),
  ('advertising-invite-zh-hant', '代邀請', 'system', CAST(unixepoch('subsec') * 1000 AS INTEGER), 'advertising', '代邀請'),
  ('advertising-recruitment-agent', '代拉新', 'system', CAST(unixepoch('subsec') * 1000 AS INTEGER), 'advertising', '代拉新'),
  ('advertising-recruitment', '拉新', 'system', CAST(unixepoch('subsec') * 1000 AS INTEGER), 'advertising', '拉新')
ON CONFLICT(pattern) DO UPDATE SET category = excluded.category, match_key = excluded.match_key;

CREATE INDEX idx_comments_advertising_hits ON comments(member_id, created_at)
  WHERE hold_reason = 'advertising_keyword';
CREATE INDEX idx_comments_review_queue ON comments(created_at)
  WHERE status IN ('visible', 'held') AND hold_reason IS NOT NULL;
CREATE INDEX idx_comments_advertising_own_replies ON comments(root_id, member_id)
  WHERE status = 'held' AND root_id IS NOT NULL AND deleted_at IS NULL;

CREATE TRIGGER community_comment_advertising_release
AFTER UPDATE OF status ON comments
WHEN OLD.status = 'held' AND OLD.hold_reason = 'advertising_keyword' AND NEW.status = 'visible'
BEGIN
  INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,workshop_id,extra)
  SELECT 'comment:'||NEW.id,c.member_id,'comment_reply',
    IIF(NEW.post_id IS NOT NULL,'/blog/p/'||NEW.post_id,IIF(NEW.workshop_id IS NOT NULL,'/workshops/'||NEW.workshop_id,'/cards/'||NEW.card_id)),
    NEW.moderated_at,NEW.member_id,NULLIF(NEW.card_id,0),NEW.workshop_id,json_object('comment',NEW.id)
  FROM comments c WHERE c.id=NEW.parent_id AND c.member_id<>NEW.member_id AND c.status='visible'
  AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=c.member_id AND p.notifications=0);

  INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,extra,delivered,push_at)
  SELECT 'card_comments:'||NEW.card_id,o.member_id,'card_comments','/cards/'||NEW.card_id||'#comments',
    NEW.moderated_at,NEW.member_id,NEW.card_id,json_object('count',1),1,NEW.moderated_at
  FROM (SELECT DISTINCT card_id,member_id FROM community_card_owners WHERE card_id=NEW.card_id AND member_id IS NOT NULL) o
  WHERE NEW.post_id IS NULL AND NEW.card_id>0 AND o.member_id<>NEW.member_id
   AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=o.member_id AND p.notifications=0)
  ON CONFLICT(event_key) DO UPDATE SET
    member_id=excluded.member_id,
    path=excluded.path,
    created_at=excluded.created_at,
    actor_id=excluded.actor_id,
    card_id=excluded.card_id,
    delivered=1,
    push_at=excluded.push_at,
    extra=IIF(community_notifications.read_at IS NULL AND community_notifications.member_id=excluded.member_id,
      json_set(community_notifications.extra,'$.count',COALESCE(json_extract(community_notifications.extra,'$.count'),0)+1),
      excluded.extra),
    read_at=NULL;

  INSERT INTO card_comment_digest_entries(comment_id,event_key)
  SELECT NEW.id,'card_comments:'||NEW.card_id WHERE changes()>0;
END;
