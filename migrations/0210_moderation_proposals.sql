-- Pending proposals must not invoke the legacy immediate-suspension triggers.
CREATE TABLE moderation_proposals (
 id TEXT PRIMARY KEY NOT NULL,
 provider TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 card_id INTEGER NOT NULL,
 author_member_id TEXT NOT NULL,
 version_id TEXT NOT NULL,
 hosted_revision_id TEXT,
 expected_epoch INTEGER NOT NULL CHECK(expected_epoch>=0),
 rating TEXT,
 report_id TEXT,
 report_group_id TEXT,
 action TEXT NOT NULL CHECK(action IN ('make_private','delete')),
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 author_note TEXT NOT NULL DEFAULT '' CHECK(length(author_note)<=200),
 created_by TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applying','applied','rejected','withdrawn','stale','failed')),
 created_at INTEGER NOT NULL,
 decided_by TEXT,
 decided_at INTEGER,
 decision_note TEXT,
 decision_operation_id TEXT,
 failure_code TEXT,
 UNIQUE(created_by,operation_id),
 UNIQUE(decided_by,decision_operation_id),
 CHECK(created_by<>author_member_id),
 CHECK(status='withdrawn' OR decided_by IS NULL OR (decided_by<>created_by AND decided_by<>author_member_id))
);
CREATE UNIQUE INDEX moderation_proposals_active ON moderation_proposals(provider,source_role_id)
 WHERE status IN ('pending','applying');
CREATE INDEX moderation_proposals_queue ON moderation_proposals(status,created_at DESC,id DESC);
CREATE INDEX moderation_proposals_card ON moderation_proposals(card_id,created_at DESC,id DESC);
CREATE INDEX moderation_proposals_applied_report ON moderation_proposals(report_group_id,card_id)
 WHERE status='applied';

CREATE TABLE moderation_operations (
 operation_id TEXT PRIMARY KEY NOT NULL,
 provider TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 card_id INTEGER NOT NULL,
 action TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','applying','complete','failed','conflict')),
 intent_hash TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 proposal_id TEXT,
 actor_member_id TEXT,
 work_id TEXT,
 expected_epoch INTEGER,
 command TEXT,
 receipt TEXT,
 error_code TEXT,
 retry_at INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX moderation_operations_active ON moderation_operations(provider,source_role_id)
 WHERE state IN ('pending','applying');
CREATE INDEX moderation_operations_retry ON moderation_operations(state,retry_at,operation_id);
CREATE INDEX moderation_operations_proposal ON moderation_operations(proposal_id);

ALTER TABLE managed_work_access ADD COLUMN requires_review INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_work_access ADD COLUMN review_epoch_floor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_work_access ADD COLUMN moderation_reason TEXT;
ALTER TABLE hosting_versions ADD COLUMN published_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE card_reports ADD COLUMN version_id TEXT;
ALTER TABLE card_reports ADD COLUMN hosted_revision_id TEXT;
ALTER TABLE reviewer_card_deletions ADD COLUMN proposal_id TEXT;
ALTER TABLE reviewer_card_deletions ADD COLUMN author_note TEXT;

CREATE TRIGGER moderation_private_insert BEFORE INSERT ON managed_work_access
WHEN NEW.requires_review NOT IN (0,1) OR (NEW.requires_review=1 AND NEW.access<>'private')
BEGIN
 SELECT RAISE(ABORT,'review_required');
END;

CREATE TRIGGER moderation_private_update BEFORE UPDATE OF access,requires_review,review_epoch_floor ON managed_work_access
WHEN NEW.requires_review NOT IN (0,1) OR (NEW.requires_review=1 AND NEW.access<>'private')
 OR NEW.review_epoch_floor<OLD.review_epoch_floor
BEGIN
 SELECT RAISE(ABORT,'review_required');
END;

-- A started moderation operation owns the existing work sync slot. It can
-- release that slot on projection. An unrelated operation cannot replace it.
CREATE TRIGGER moderation_sync_owner BEFORE UPDATE OF sync_operation_id ON managed_work_access
WHEN NEW.sync_operation_id IS NOT NULL AND EXISTS (
 SELECT 1 FROM moderation_operations o
 WHERE o.provider=NEW.provider AND o.source_role_id=NEW.source_role_id
  AND o.state IN ('pending','applying') AND o.operation_id<>NEW.sync_operation_id
)
BEGIN
 SELECT RAISE(ABORT,'moderation_conflict');
END;
