-- Keep receipts after inbox expiry so replay cannot recreate a notification.
-- Provider receipts also advance the last known state on repeated deliveries.
CREATE TABLE card_moderation_receipts (
  event_key TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  provider_role_id TEXT,
  notify_author INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX card_moderation_provider_order ON card_moderation_receipts(provider_role_id,created_at DESC)
WHERE provider_role_id IS NOT NULL;
CREATE INDEX moderation_case_reason ON moderation_cases(provider,source_role_id,action,created_at DESC);
CREATE INDEX moderation_event_reason ON moderation_events(provider,source_role_id,created_at DESC);

CREATE TRIGGER card_moderation_inbox AFTER INSERT ON card_moderation_receipts
WHEN NEW.notify_author=1
BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,extra,delivered,push_at)
 SELECT NEW.event_key,owner.id,'card_moderation','/cards/'||c.id||'/edit',NEW.created_at,
  json_object('action',NEW.action,'reason',NEW.reason,'names',json(c.names)),1,NEW.created_at
 FROM cards c
 JOIN members owner ON owner.id=COALESCE(
  (SELECT w.member_id FROM works w WHERE w.source_provider=c.provider AND w.source_role_id=c.source_role_id),
  (SELECT m.owner_member_id FROM member_connections m WHERE m.provider=c.provider AND m.external_id=CAST(c.author_num_id AS TEXT)),
  (SELECT m.member_id FROM member_identities m WHERE m.provider=c.provider AND m.external_id=CAST(c.author_num_id AS TEXT)))
 WHERE c.id=NEW.card_id AND owner.account_class='normal'
  AND NOT EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=owner.id);
 INSERT INTO ops_metrics(metric,operation,outcome,value)
 VALUES('card_moderation_notice',NEW.action,IIF(changes()>0,'delivered','no_recipient'),1)
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;

-- Match the same write as moderation_suspend. The guard prevents a concurrent
-- proposal from opening another case after the first has already suspended it.
CREATE TRIGGER card_moderation_suspend_notice BEFORE INSERT ON moderation_cases
WHEN NEW.action='suspend'
BEGIN
 SELECT RAISE(ABORT,'moderation_conflict')
 WHERE EXISTS(SELECT 1 FROM cards WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND public_blocked=1);
 INSERT INTO card_moderation_receipts(event_key,card_id,action,reason,created_at)
 SELECT 'card-moderation:'||NEW.id,id,'suspend',NEW.reason,NEW.created_at
 FROM cards WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND status='approved';
END;

CREATE TRIGGER card_moderation_case_notice BEFORE UPDATE OF status ON moderation_cases
WHEN NEW.status IS NOT OLD.status AND (
 (NEW.status='confirmed' AND NEW.action IN ('delist','restore_listing','restore_public'))
 OR (NEW.status='dismissed' AND NEW.action='suspend')
)
BEGIN
 INSERT INTO card_moderation_receipts(event_key,card_id,action,reason,created_at)
 SELECT 'card-moderation:decision:'||NEW.id,id,IIF(NEW.status='dismissed','restore_public',NEW.action),
  COALESCE(NULLIF(NEW.resolution,''),NEW.reason),COALESCE(NEW.decided_at,NEW.created_at)
 FROM cards
 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND status='approved'
  AND ((NEW.action='delist' AND board_hidden=0) OR (NEW.action='restore_listing' AND board_hidden=1)
    OR (NEW.action IN ('restore_public','suspend') AND public_blocked=1));
END;

-- Reopening can apply both public metadata fields with one approved stamp.
-- Keep separate audit entries, but share one notification for that decision.
ALTER TABLE moderation_events ADD COLUMN review_notice_id TEXT;
ALTER TABLE moderation_events ADD COLUMN public_change INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER card_moderation_edit_notice AFTER INSERT ON moderation_events
WHEN NEW.public_change=1
 AND NEW.action IN ('tags','fandom','rating','rating_floor','cover_mark','compensation')
 AND (NEW.action NOT IN ('tags','rating','cover_mark') OR NEW.before_value IS NOT NEW.after_value)
BEGIN
 INSERT OR IGNORE INTO card_moderation_receipts(event_key,card_id,action,reason,created_at)
 SELECT 'card-moderation:edit:'||COALESCE(NEW.review_notice_id,NEW.id),id,
  IIF(NEW.review_notice_id IS NOT NULL,'review_metadata',
    IIF(NEW.action='cover_mark',IIF(NEW.after_value='1','cover_mark','cover_clear'),NEW.action)),
  IIF(NEW.review_notice_id IS NOT NULL,'',NEW.reason),NEW.created_at
 FROM cards WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND status='approved'
  AND IIF(NEW.action='fandom' AND NEW.review_notice_id IS NULL AND json_valid(NEW.after_value),
    fandom IS NOT json_extract(NEW.after_value,'$.fandom')
    OR fandom_qid IS NOT json_extract(NEW.after_value,'$.qid')
    OR fandom_key IS NOT json_extract(NEW.after_value,'$.key'),1);
END;
