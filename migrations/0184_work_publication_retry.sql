-- Only approved, prepared permits enter the retry queue. The trigger also
-- enqueues decisions written by the old Worker during the rollout.
ALTER TABLE work_publication_permits ADD COLUMN recovery_activity_at INTEGER;
ALTER TABLE work_publication_permits ADD COLUMN recovery_claimed_at INTEGER;
CREATE INDEX work_publication_prepared_retry ON work_publication_permits(recovery_activity_at,version_id)
WHERE state='prepared' AND recovery_activity_at IS NOT NULL;

CREATE TRIGGER work_publication_queue_retry AFTER INSERT ON work_review_decisions
BEGIN
  UPDATE work_publication_permits SET recovery_activity_at=NEW.decided_at
  WHERE state='prepared' AND recovery_activity_at IS NULL AND version_id IN (
    SELECT version_id FROM hosting_versions WHERE submission_id=NEW.submission_id AND state='pending'
  );
END;
