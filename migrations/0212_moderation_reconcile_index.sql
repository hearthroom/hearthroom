-- Keep the recovery queue proportional to unfinished operations.
CREATE INDEX managed_work_access_reconcile_due ON managed_work_access(reconcile_at,work_id)
 WHERE sync_state='changing' OR moderation_revision>confirmed_moderation_revision;
