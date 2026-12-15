-- An administrative conversion applies its visibility projection and notice
-- explicitly, without temporarily restoring the public version.
-- Resolution is free-form reviewer input. Only the migration sets this field.
ALTER TABLE moderation_cases ADD COLUMN migration_operation_id TEXT
 CHECK(migration_operation_id IS NULL OR
  (length(trim(migration_operation_id))>0 AND action='suspend' AND status='dismissed'));

DROP TRIGGER moderation_dismiss;
CREATE TRIGGER moderation_dismiss AFTER UPDATE OF status ON moderation_cases WHEN NEW.status='dismissed' AND NEW.action='suspend'
 AND NEW.migration_operation_id IS NULL
BEGIN
 DELETE FROM moderation_blocked_versions WHERE case_id=NEW.id;
 UPDATE moderation_state SET public_blocked=0 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id;
END;

DROP TRIGGER card_moderation_case_notice;
CREATE TRIGGER card_moderation_case_notice BEFORE UPDATE OF status ON moderation_cases
WHEN NEW.status IS NOT OLD.status AND NEW.migration_operation_id IS NULL AND (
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

DROP TRIGGER reviewer_card_deletion_receipt;
CREATE TRIGGER reviewer_card_deletion_receipt AFTER UPDATE OF state ON reviewer_card_deletions
WHEN NEW.state<>OLD.state AND NEW.state IN ('hidden','restored','purged')
  AND NOT (OLD.state='restoring' AND NEW.state='hidden')
BEGIN
  INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,reason,operation_id,created_at)
  VALUES('reviewer-card-deletion:'||NEW.removal_id||':'||NEW.state,'card',CAST(NEW.card_id AS TEXT),
    CASE NEW.state WHEN 'hidden' THEN NEW.reviewer_id WHEN 'restored' THEN NEW.restore_reviewer_id ELSE NULL END,
    CASE NEW.state WHEN 'purged' THEN 'system' ELSE 'human' END,
    CASE NEW.state WHEN 'hidden' THEN 'reviewer_card_delete' WHEN 'restored' THEN 'reviewer_card_restore' ELSE 'reviewer_card_purge' END,
    NEW.reason, 'reviewer-card-deletion:'||NEW.removal_id||':'||NEW.state, NEW.updated_at);

  INSERT INTO card_moderation_receipts(event_key,card_id,action,reason,created_at)
  SELECT 'reviewer-card-deletion:'||NEW.removal_id,NEW.card_id,'suspend',NEW.reason,NEW.updated_at
  WHERE NEW.state='hidden' AND NEW.proposal_id IS NULL;
  UPDATE community_notifications SET path='/me/notifications',
    extra=json_set(extra,'$.cardNumber',NEW.card_id,'$.restoreUntil',NEW.expires_at)
    WHERE NEW.state='hidden' AND NEW.proposal_id IS NULL AND event_key='reviewer-card-deletion:'||NEW.removal_id;

  INSERT INTO ops_metrics(metric,operation,outcome,value)
  VALUES('reviewer_card_deletion',CASE NEW.state WHEN 'hidden' THEN 'delete' WHEN 'restored' THEN 'restore' ELSE 'purge' END,'success',1)
  ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;

DROP TRIGGER card_moderation_inbox;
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
 UPDATE community_notifications SET path='/me/notifications',
    extra=json_set(extra,'$.cardNumber',NEW.card_id,'$.restoreUntil',(
      SELECT expires_at FROM reviewer_card_deletions
      WHERE removal_id=substr(NEW.event_key,length('reviewer-card-deletion:')+1) AND card_id=NEW.card_id
    ))
 WHERE NEW.action='deleted' AND event_key=NEW.event_key;
END;
