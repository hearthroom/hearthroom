CREATE TABLE reviewer_card_deletions (
  removal_id TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  source_role_id TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  previous_blocked INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('hiding','hidden','restoring','restored','purging','purged')),
  hidden_at INTEGER,
  expires_at INTEGER,
  transition_id TEXT UNIQUE,
  restore_reviewer_id TEXT,
  content_cleared_at INTEGER,
  cover_keys TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX reviewer_card_deletion_active
  ON reviewer_card_deletions(card_id) WHERE state <> 'restored';
CREATE INDEX reviewer_card_deletion_source
  ON reviewer_card_deletions(provider, source_role_id) WHERE state <> 'restored';
CREATE INDEX reviewer_card_deletion_due ON reviewer_card_deletions(state, expires_at, card_id);
CREATE INDEX reviewer_card_deletion_retry ON reviewer_card_deletions(state, updated_at);
CREATE INDEX reviewer_card_deletion_list ON reviewer_card_deletions(card_id)
  WHERE state IN ('hiding','hidden','restoring','purging');
CREATE INDEX reviewer_card_deletion_share_tokens ON card_share_tokens(card_id);

CREATE TRIGGER reviewer_card_deletion_fence_insert AFTER INSERT ON cards
WHEN NEW.public_blocked=0 AND EXISTS(
  SELECT 1 FROM reviewer_card_deletions WHERE card_id=NEW.id AND state<>'restored')
BEGIN
  UPDATE cards SET public_blocked=1 WHERE id=NEW.id;
END;

CREATE TRIGGER reviewer_card_deletion_fence_update AFTER UPDATE OF public_blocked ON cards
WHEN NEW.public_blocked=0 AND EXISTS(
  SELECT 1 FROM reviewer_card_deletions WHERE card_id=NEW.id AND state<>'restored')
BEGIN
  UPDATE cards SET public_blocked=1 WHERE id=NEW.id;
END;

CREATE TRIGGER reviewer_card_deletion_hide AFTER INSERT ON reviewer_card_deletions
BEGIN
  -- Provider temporarily returns not found during this hide. Invalidate any
  -- outstanding background sync of the card before requesting that change.
  UPDATE cards SET public_blocked=1, provider_public_epoch=provider_public_epoch+1 WHERE id=NEW.card_id;
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
  UPDATE review_submissions SET claimed_by=NULL, claimed_at=NULL, claim_generation=''
    WHERE card_id=NEW.card_id AND status='pending';
END;

CREATE TRIGGER reviewer_card_deletion_restore AFTER UPDATE OF state ON reviewer_card_deletions
WHEN OLD.state='restoring' AND NEW.state='restored'
BEGIN
  UPDATE cards SET public_blocked = CASE
    WHEN EXISTS(SELECT 1 FROM permanent_card_removals p
      WHERE p.provider=NEW.provider AND p.source_role_id=NEW.source_role_id AND p.removed=1) THEN 1
    ELSE COALESCE((SELECT m.public_blocked FROM moderation_state m
      WHERE m.provider=NEW.provider AND m.source_role_id=NEW.source_role_id), NEW.previous_blocked)
  END, provider_public_epoch=provider_public_epoch+1 WHERE id=NEW.card_id;
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER reviewer_card_deletion_block_submit BEFORE INSERT ON review_submissions
WHEN NEW.status IN ('pending','approved') AND EXISTS(
  SELECT 1 FROM reviewer_card_deletions WHERE card_id=NEW.card_id AND state<>'restored')
BEGIN
  SELECT RAISE(ABORT,'reviewer_card_deletion_restricted');
END;

CREATE TRIGGER reviewer_card_deletion_block_decision BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status IN ('pending','approved','rejected') AND NEW.status<>OLD.status AND EXISTS(
  SELECT 1 FROM reviewer_card_deletions WHERE card_id=NEW.card_id AND state<>'restored')
BEGIN
  SELECT RAISE(ABORT,'reviewer_card_deletion_restricted');
END;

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
  WHERE NEW.state='hidden';
  UPDATE community_notifications SET path='/me/notifications',
    extra=json_set(extra,'$.cardNumber',NEW.card_id,'$.restoreUntil',NEW.expires_at)
    WHERE NEW.state='hidden' AND event_key='reviewer-card-deletion:'||NEW.removal_id;

  INSERT INTO ops_metrics(metric,operation,outcome,value)
  VALUES('reviewer_card_deletion',CASE NEW.state WHEN 'hidden' THEN 'delete' WHEN 'restored' THEN 'restore' ELSE 'purge' END,'success',1)
  ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;

-- Permit scrubbing an immutable update note only while the exact card's
-- retention purge is running. The kind stays immutable in every state.
DROP TRIGGER card_update_intent_immutable;
CREATE TRIGGER card_update_intent_immutable BEFORE UPDATE OF update_kind,update_note ON hosting_versions
WHEN OLD.update_kind<>NEW.update_kind OR (OLD.update_note<>NEW.update_note AND NOT (
 NEW.update_note='' AND EXISTS(SELECT 1 FROM reviewer_card_deletions d
   WHERE d.provider=OLD.provider AND d.source_role_id=OLD.source_role_id AND d.state='purging' AND d.content_cleared_at IS NOT NULL
     AND (d.card_id=OLD.card_id OR EXISTS(
       SELECT 1 FROM review_submissions s WHERE s.id=OLD.submission_id AND s.card_id=d.card_id)))))
BEGIN SELECT RAISE(ABORT,'hosting_operation_conflict'); END;

CREATE TRIGGER reviewer_card_deletion_clear_content AFTER UPDATE OF content_cleared_at ON reviewer_card_deletions
WHEN NEW.state='purging' AND OLD.content_cleared_at IS NULL AND NEW.content_cleared_at IS NOT NULL
BEGIN
  DELETE FROM review_snapshots WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.card_id);
  DELETE FROM review_submission_diffs WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.card_id);
  DELETE FROM review_submission_features WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.card_id);
  DELETE FROM review_snapshot_retention WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.card_id);
  UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL
    WHERE card_id=NEW.card_id AND status='pending';
  UPDATE hosting_versions SET public_role=NULL,update_note='',cover_alternate_key=NULL
    WHERE card_id=NEW.card_id OR submission_id IN(SELECT id FROM review_submissions WHERE card_id=NEW.card_id);
  UPDATE moderation_cases SET title='',public_evidence='{}' WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id;
  UPDATE moderation_state SET tags_override=NULL WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id
    AND tags_override IS NOT NULL;
  UPDATE card_numbers SET cover_alternate_key=NULL,cover_alternate_digest=NULL,cover_alternate_enabled=0
    WHERE num=NEW.card_id AND provider=NEW.provider AND source_role_id=NEW.source_role_id;
  UPDATE community_notifications SET extra=json_remove(extra,'$.note')
    WHERE id IN (SELECT n.id FROM hosting_versions v JOIN community_notifications n
      ON n.event_key>='update:'||v.version_id||':' AND n.event_key<'update:'||v.version_id||';'
      WHERE v.card_id=NEW.card_id AND n.kind='followed_work' AND json_valid(n.extra));
  DELETE FROM card_share_tokens WHERE card_id=NEW.card_id;
  UPDATE community_notifications SET extra=json_remove(extra,'$.names')
    WHERE event_key='reviewer-card-deletion:'||NEW.removal_id AND json_valid(extra);
  UPDATE cards SET names='{}',summaries='{}',tags='[]',background_url=NULL,share_image_url=NULL,landscape_url=NULL,
    slug=NULL,search_text='',search_body='',search_name='',fandom='',fandom_key='',fandom_qid=NULL,
    approved_hosted_role_id=NULL,approved_version_id=NULL,last_public_version_id=NULL,public_blocked=1,status='unshared'
    WHERE id=NEW.card_id;
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;
