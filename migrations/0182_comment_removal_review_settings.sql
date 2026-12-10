-- Identify the historical batch by its audit operations, without touching the
-- reviewer-entered reason, comment status, or the existing review queue.
UPDATE comments AS c SET removal_source = 'system_batch'
WHERE c.status = 'removed' AND c.removal_source = 'manual_violation'
  AND EXISTS (
    SELECT 1 FROM audit_log AS a
    WHERE a.subject_kind = 'comment' AND a.subject_id = c.id AND a.action = 'remove'
      AND a.reason = '刷每日評論獎勵清理'
      AND substr(a.operation_id, 1, instr(a.operation_id, ':') - 1) IN (
        'reward-comment-cleanup-20261126',
        'reward-comment-cleanup-keywords-20261127',
        'reward-comment-cleanup-round3-20261128'
      )
  );

INSERT OR IGNORE INTO community_settings (key, value, updated_by, updated_at) VALUES
  ('commentRemovalThreshold', '3', NULL, unixepoch() * 1000),
  ('commentRemovalWindowDays', '30', NULL, unixepoch() * 1000),
  ('commentRemovalReviewDays', '7', NULL, unixepoch() * 1000);

-- Establish both counter series before the first qualifying comment.
INSERT OR IGNORE INTO ops_metrics (metric, operation, outcome, value) VALUES
  ('comment_removal_review', 'recent_removals', 'success', 0),
  ('comment_removal_review', 'none', 'success', 0);
