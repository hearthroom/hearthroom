-- This field is only meaningful for removed comments. The default classifies
-- legacy removals and covers human removals by the previous Worker during rollout.
ALTER TABLE comments ADD COLUMN removal_source TEXT NOT NULL DEFAULT 'manual_violation'
  CHECK (removal_source IN ('manual_violation', 'system_batch'));

CREATE INDEX idx_comments_manual_removals ON comments(member_id, moderated_at)
  WHERE status = 'removed' AND removal_source = 'manual_violation';
