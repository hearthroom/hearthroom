import type { ProviderId } from './providers';
import type { WorkRestriction } from './work-policy';

interface Target {
  provider: ProviderId;
  sourceRoleId: string;
  now: number;
}
interface PrivateReceipt extends Target {
  workId: string;
  operationId: string;
  expectedEpoch: number;
  epoch: number;
  restriction: WorkRestriction;
  authorNote?: string;
  restored?: boolean;
}

// The caller owns the operation guard. Run in the same batch as the successful
// hide/private receipt, never on proposal or while a provider result is unknown.
export function invalidateReviewStatements(db: D1Database, target: Target): D1PreparedStatement[] {
  const source = [target.provider, target.sourceRoleId];
  const card = '(SELECT id FROM cards WHERE provider=? AND source_role_id=?)';
  const work = '(SELECT id FROM works WHERE source_provider=? AND source_role_id=?)';
  return [
    // Remove pending snapshots before retiring their submissions. Keep decided history.
    db.prepare(`DELETE FROM review_snapshots WHERE submission_id IN
      (SELECT id FROM review_submissions WHERE card_id=${card} AND status='pending')`).bind(...source),
    db.prepare(`UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL,
      claim_generation='',decided_at=? WHERE card_id=${card} AND status='pending'`).bind(target.now,...source),
    db.prepare(`UPDATE hosting_versions SET state='superseded'
      WHERE work_id=${work} AND submission_id IS NULL AND state IN ('preparing','cancelling','failed')`).bind(...source),
    db.prepare(`UPDATE hosting_seal_jobs SET state='superseded',draft_role_json='{}',fandom_json='{}',updated_at=?
      WHERE provider=? AND source_role_id=? AND state='queued'`).bind(target.now,...source),
    // A rejected version may still carry a prepared permit for a later flip.
    db.prepare(`UPDATE work_publication_permits SET state='cancelled'
      WHERE version_id IN (SELECT version_id FROM hosting_versions WHERE work_id=${work}) AND state='prepared'`).bind(...source),
    db.prepare(`DELETE FROM card_share_tokens WHERE card_id=${card}`).bind(...source),
  ];
}

// D1 batch has no conditional branching in JS. Fail within SQLite on stale
// ownership so the caller's operation and notice cannot commit independently.
const requireOne = (db: D1Database) =>
  db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json('stale_private_projection') END");

export function privateProjectionStatements(db: D1Database, r: PrivateReceipt): D1PreparedStatement[] {
  return [
    db.prepare(`UPDATE managed_work_access SET access='private',approved_role_id=NULL,epoch=?,restriction=?,
      requires_review=1,review_epoch_floor=?,moderation_reason=?,sync_state='complete',sync_operation_id=NULL
      WHERE work_id=? AND provider=? AND source_role_id=? AND sync_state='changing'
      AND sync_operation_id=? AND epoch=? AND epoch<? AND moderation_revision=confirmed_moderation_revision
      AND EXISTS(SELECT 1 FROM works WHERE id=managed_work_access.work_id
        AND source_provider=managed_work_access.provider AND source_role_id=managed_work_access.source_role_id)`)
      .bind(r.epoch,r.restriction,r.epoch,r.restored?null:(r.authorNote??'').trim(),r.workId,r.provider,r.sourceRoleId,r.operationId,r.expectedEpoch,r.epoch),
    requireOne(db),
    // Retain approved_version_id as review history, not as an active role grant.
    db.prepare(`UPDATE cards SET status='unshared',approved_hosted_role_id=NULL,provider_public_epoch=provider_public_epoch+1
      WHERE provider=? AND source_role_id=?`).bind(r.provider,r.sourceRoleId),
    requireOne(db),
    ...invalidateReviewStatements(db,r),
  ];
}
