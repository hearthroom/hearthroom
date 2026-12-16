-- Async background sealing queue: authors receive an immediate submission
-- receipt while Harbor sealing, snapshot capture, and review-queue handoff
-- complete asynchronously with bounded retries and internal failure alerts.
-- No author bearer tokens or private card text are stored here.
CREATE TABLE hosting_seal_jobs (
 version_id TEXT PRIMARY KEY REFERENCES hosting_versions(version_id) ON DELETE CASCADE,
 work_id TEXT NOT NULL,
 member_id TEXT NOT NULL,
 provider TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 account_num_id INTEGER NOT NULL,
 expected_epoch INTEGER NOT NULL CHECK(expected_epoch > 0),
 fandom_json TEXT NOT NULL DEFAULT '{}',
 rating_json TEXT NOT NULL,
 pack_id TEXT,
 device_hash TEXT,
 draft_role_json TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','superseded','failed')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at INTEGER NOT NULL,
 last_error TEXT,
 alerted_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX hosting_seal_jobs_due ON hosting_seal_jobs(state, next_attempt_at) WHERE state='queued';
CREATE INDEX hosting_seal_jobs_source_queued ON hosting_seal_jobs(provider, source_role_id) WHERE state='queued';

CREATE TRIGGER reviewer_card_deletion_clear_seal_jobs AFTER UPDATE OF content_cleared_at ON reviewer_card_deletions
WHEN NEW.state='purging' AND OLD.content_cleared_at IS NULL AND NEW.content_cleared_at IS NOT NULL
BEGIN
 UPDATE hosting_seal_jobs SET state='superseded', draft_role_json='{}', fandom_json='{}', updated_at=NEW.content_cleared_at
  WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND state='queued';
END;
