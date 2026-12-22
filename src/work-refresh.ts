import {bumpOp} from './ops-metrics';
import {type Env,HttpError} from './types';
import {policyOperationId,workPolicyGateway,type ManagedWork} from './work-policy';
import {type CurrentWorkRead,readCurrentWorkPolicies,WORK_READ_BUDGET} from './work-read';
import { DEFAULT_PROVIDER } from './providers';
import { NOT_REVIEWER_DELETED } from './reviewer-card-visibility';


type RefreshRow=ManagedWork&{card_id:number|null;card_approved_role:string|null;card_version:string|null;retirable_submission_version:string|null};

const orphanBindWaitMs=15*60*1000;
// Keep legacy repair off until requests from the pre-atomic enrollment
// version have drained. Prepared-at time does not establish fence age.
const retirableSubmission=(env:Env)=>`SELECT v.version_id FROM hosting_versions v
 LEFT JOIN visibility_operations o ON o.work_id=p.work_id AND o.operation_id=p.sync_operation_id
 WHERE v.work_id=p.work_id AND v.provider=p.provider AND v.source_role_id=p.source_role_id
 AND v.submission_id IS NULL AND v.hosted_revision_id IS NULL
 AND json_extract(v.visibility_consent,'$.providerEpoch')=0
 AND (
  (o.state='conflict' AND o.receipt IS NULL AND o.root_operation_id=o.operation_id
   AND json_extract(o.command,'$.action')='bind' AND json_extract(o.command,'$.expectedEpoch')=0
   AND json_extract(o.command,'$.workId')=p.work_id AND json_extract(o.command,'$.operationId')=p.sync_operation_id
   AND json_extract(v.visibility_consent,'$.providerRevision')=json_extract(o.command,'$.expectedOwnerRevision')
   AND json_extract(v.visibility_consent,'$.initialAccess')=json_extract(o.command,'$.access'))
  OR (${env.WORK_LEGACY_BIND_RECOVERY_ENABLED==='true'?1:0}=1 AND o.operation_id IS NULL AND v.created_at<=unixepoch('subsec')*1000-${orphanBindWaitMs}
   AND p.approved_role_id IS NULL AND json_extract(v.visibility_consent,'$.initialAccess')=p.access
   AND NOT EXISTS(SELECT 1 FROM visibility_operations history WHERE history.work_id=p.work_id)
   AND NOT EXISTS(SELECT 1 FROM author_visibility_operations history WHERE history.work_id=p.work_id)
   AND NOT EXISTS(SELECT 1 FROM hosting_versions history WHERE history.work_id=p.work_id AND
    (history.submission_id IS NOT NULL OR history.hosted_revision_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM work_publication_permits g WHERE g.version_id=history.version_id)))
   AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.provider=p.provider AND c.source_role_id=p.source_role_id AND
    (c.status='approved' OR c.approved_version_id IS NOT NULL OR c.approved_hosted_role_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id))))
 )
 AND NOT EXISTS(SELECT 1 FROM work_publication_permits g WHERE g.version_id=v.version_id)
 AND NOT EXISTS(SELECT 1 FROM author_visibility_operations a WHERE a.work_id=p.work_id
  AND (a.provider_operation_id=p.sync_operation_id OR a.state='pending'))
 AND NOT EXISTS(SELECT 1 FROM visibility_operations other WHERE other.work_id=p.work_id AND other.state IN ('intent','pending'))`;

const unsubmittedPreparation="v.state IN ('preparing','cancelling')";

async function retireSubmissionBind(env:Env,p:RefreshRow,version:string):Promise<void>{
 if(await policyOperationId('submission-enroll:'+version)!==p.sync_operation_id)throw new HttpError(409,'visibility_operation_conflict');
 const guard=(state:string)=>`EXISTS(SELECT 1 FROM managed_work_access p LEFT JOIN cards c ON c.provider=p.provider AND c.source_role_id=p.source_role_id
  WHERE p.work_id=? AND p.epoch=0 AND p.sync_state='changing' AND p.sync_operation_id=?
  AND p.moderation_revision=? AND p.confirmed_moderation_revision=? AND c.id IS ? AND c.approved_hosted_role_id IS ?
  AND EXISTS(${retirableSubmission(env)} AND v.version_id=? AND ${state}))`;
 const args=[p.work_id,p.sync_operation_id,p.moderation_revision,p.confirmed_moderation_revision,p.card_id,p.card_approved_role,version];
 // Both statements recheck the same fence in one batch. Superseding the old
 // preparation prevents a late response from reviving it or issuing a permit.
 const [retired,removed]=await env.DB.batch([
  env.DB.prepare(`UPDATE hosting_versions SET state='superseded' WHERE version_id=? AND ${guard(unsubmittedPreparation)}`).bind(version,...args),
  env.DB.prepare(`DELETE FROM managed_work_access WHERE work_id=? AND ${guard("v.state='superseded'")}`).bind(p.work_id,...args),
 ]);
 if(!retired.meta.changes||!removed.meta.changes)throw new HttpError(409,'visibility_operation_conflict');
 await bumpOp(env.DB,'publication_recovery','cancel','complete');
}
// A source save advances the issuer epoch without making the suspended target
// readable. Only catch up the counter, never replay publication or retire reviews.
export async function refreshSuspendedEpoch(db:D1Database,p:ManagedWork,r:CurrentWorkRead){
 const shareRole=p.access==='public'?p.approved_role_id:p.access==='unlisted'?p.source_role_id:'';
 if(p.provider!==DEFAULT_PROVIDER||p.epoch<1||p.sync_state!=='complete'||p.sync_operation_id!==null
  ||p.restriction!=='suspended'||!p.approved_role_id
  ||p.moderation_revision!==p.confirmed_moderation_revision
  ||!r.managed||r.workId!==p.work_id||r.sourceRoleId!==p.source_role_id||r.epoch<=p.epoch
  ||r.access!==p.access||r.restriction!==p.restriction||r.targetReadable||r.listed
  ||r.targetRoleId!==p.approved_role_id||r.shareRoleId!==shareRole||r.approvedRoleId!==p.approved_role_id)return false;
 const result=await db.prepare(`UPDATE managed_work_access SET epoch=?
  WHERE work_id=? AND provider=? AND source_role_id=? AND epoch=? AND approved_role_id=?
   AND access=? AND restriction='suspended' AND sync_state='complete' AND sync_operation_id IS NULL
   AND moderation_revision=? AND confirmed_moderation_revision=moderation_revision
   AND EXISTS(SELECT 1 FROM cards c WHERE c.provider=managed_work_access.provider
    AND c.source_role_id=managed_work_access.source_role_id AND c.public_blocked=1 AND c.provider_public_blocked=0
    AND c.approved_version_id IS NOT NULL AND c.approved_hosted_role_id=managed_work_access.approved_role_id
    AND ${NOT_REVIEWER_DELETED('c.id')})`)
  .bind(r.epoch,p.work_id,p.provider,p.source_role_id,p.epoch,p.approved_role_id,p.access,p.moderation_revision).run();
 // D1 also counts the discovery and catalog triggers on this unique-key update.
 return result.meta.changes>0;
}

// Refresh current facts, never replay a command or infer authority from a receipt.
// An established policy fence clears only after PG advanced past its CAS.
// A refused or unsent first bind has no established policy to project.
// A private work may have no card row yet: an interrupted first submission leaves
// only the policy. Callers naming that work still need its epoch to follow saves.
export async function refreshWorkAccess(env:Env,limit:number,alreadyChecked:string[]=[],onlyWorkIds?:string[],
 onFailure?:(phase:'refresh_read'|'refresh_row',error:unknown)=>void):Promise<{complete:number;pending:number}>{
 if(limit<1)return {complete:0,pending:0};
 const rows=await env.DB.prepare(`SELECT p.*,c.id AS card_id,c.approved_hosted_role_id AS card_approved_role,c.approved_version_id AS card_version,
 CASE WHEN p.epoch=0 THEN (${retirableSubmission(env)} AND ${unsubmittedPreparation}) END AS retirable_submission_version
 FROM managed_work_access p LEFT JOIN cards c ON c.provider=p.provider AND c.source_role_id=p.source_role_id
 WHERE p.provider='${DEFAULT_PROVIDER}' AND ${NOT_REVIEWER_DELETED('c.id')} AND p.epoch>=0 AND p.moderation_revision=p.confirmed_moderation_revision
 AND p.work_id NOT IN(SELECT value FROM json_each(?))
 AND (? IS NULL OR p.work_id IN(SELECT value FROM json_each(?)))
 AND ((c.id IS NOT NULL AND (p.sync_state='complete' OR EXISTS(SELECT 1 FROM author_visibility_operations a
 WHERE a.work_id=p.work_id AND a.provider_operation_id=p.sync_operation_id AND a.state='conflict'
 AND json_extract(a.command,'$.expectedEpoch')<p.epoch+1)))
 OR (? IS NOT NULL AND c.id IS NULL AND p.epoch>0 AND p.access='private' AND p.sync_state='complete')
 OR (p.epoch=0 AND EXISTS(${retirableSubmission(env)} AND ${unsubmittedPreparation})))
 ORDER BY p.reconcile_at,p.work_id LIMIT ?`).bind(JSON.stringify(alreadyChecked),onlyWorkIds?JSON.stringify(onlyWorkIds):null,onlyWorkIds?JSON.stringify(onlyWorkIds):null,onlyWorkIds?1:null,Math.min(onlyWorkIds?WORK_READ_BUDGET:10,limit)).all<RefreshRow>();
 if(!rows.results.length)return {complete:0,pending:0};
 const now=Date.now();
 await env.DB.batch(rows.results.map(p=>env.DB.prepare('UPDATE managed_work_access SET reconcile_at=? WHERE work_id=?').bind(now,p.work_id)));
 let current;
 try{current=await readCurrentWorkPolicies(env,rows.results.map(p=>({sourceRoleId:p.source_role_id,workId:p.work_id,targetRoleId:p.card_approved_role??p.source_role_id})));}
 catch(error){onFailure?.('refresh_read',error);await bumpOp(env.DB,'work_access','reconcile','pending');return {complete:0,pending:rows.results.length};}
 let complete=0,pending=0;
 for(const [index,p] of rows.results.entries()){
  try{
   const r=current[index];
   if(p.epoch===0){
    if(p.sync_state!=='changing'||r.managed||r.epoch!==0||!p.sync_operation_id)throw new HttpError(503,'visibility_sync_pending');
    // This GET must explicitly establish no original receipt. A timeout, stale
    // receipt or a newly established PG policy can never remove this fence.
    if(await workPolicyGateway.operation(env,DEFAULT_PROVIDER,p.source_role_id,p.work_id,p.sync_operation_id))throw new HttpError(503,'visibility_sync_pending');
    if(p.retirable_submission_version){
     await retireSubmissionBind(env,p,p.retirable_submission_version);
     complete++;await bumpOp(env.DB,'work_access','reconcile','success');continue;
    }
    const removed=await env.DB.prepare(`DELETE FROM managed_work_access
     WHERE work_id=? AND epoch=0 AND sync_state='changing' AND sync_operation_id=?
     AND moderation_revision=? AND confirmed_moderation_revision=?
     AND EXISTS(SELECT 1 FROM cards c WHERE c.provider=managed_work_access.provider AND c.source_role_id=managed_work_access.source_role_id AND c.approved_hosted_role_id IS ?)
     AND EXISTS(SELECT 1 FROM author_visibility_operations a JOIN visibility_operations o ON o.work_id=a.work_id AND o.operation_id=a.provider_operation_id
      WHERE a.work_id=managed_work_access.work_id AND a.provider_operation_id=managed_work_access.sync_operation_id AND a.state='conflict' AND o.state='conflict'
      AND json_extract(a.command,'$.action')='bind' AND json_extract(a.command,'$.expectedEpoch')=0
      AND json_extract(o.command,'$.action')='bind' AND json_extract(o.command,'$.expectedEpoch')=0)
     AND NOT EXISTS(SELECT 1 FROM visibility_operations o WHERE o.work_id=managed_work_access.work_id AND o.state IN ('intent','pending'))
     AND NOT EXISTS(SELECT 1 FROM author_visibility_operations a WHERE a.work_id=managed_work_access.work_id AND a.state='pending')`)
     .bind(p.work_id,p.sync_operation_id,p.moderation_revision,p.confirmed_moderation_revision,p.card_approved_role).run();
    if(!removed.meta.changes)throw new HttpError(409,'visibility_operation_conflict');
    complete++;await bumpOp(env.DB,'work_access','reconcile','success');continue;
   }
   if(onlyWorkIds&&p.access==='public'&&p.restriction==='suspended'&&r.access==='public'&&r.restriction==='suspended'){
    if(!await refreshSuspendedEpoch(env.DB,p,r))throw new HttpError(503,'visibility_sync_pending');
    complete++;await bumpOp(env.DB,'work_access','reconcile','success');continue;
   }
   const restrictionRank={none:0,delisted:1,suspended:2};
   if((p.requires_review&&r.access!=='private')||(p.card_id===null&&r.access!=='private')||!r.managed||r.epoch<p.epoch||r.approvedRoleId!==(p.card_approved_role??'')||r.approvedRoleId!==(p.approved_role_id??'')
    ||restrictionRank[r.restriction as keyof typeof restrictionRank]<restrictionRank[p.restriction]
    ||(r.access==='public'&&(!p.card_version||!r.targetReadable||r.shareRoleId!==p.card_approved_role))
    ||(r.access==='unlisted'&&r.restriction!=='suspended'&&(!r.targetReadable||r.shareRoleId!==p.source_role_id))
    ||(r.epoch===p.epoch&&(p.sync_state!=='complete'||r.access!==p.access||r.restriction!==p.restriction)))throw new HttpError(503,'visibility_sync_pending');
   const guard=`EXISTS(SELECT 1 FROM managed_work_access p LEFT JOIN cards c ON c.provider=p.provider AND c.source_role_id=p.source_role_id
    WHERE p.work_id=? AND p.epoch=? AND p.sync_state=? AND p.sync_operation_id IS ?
    AND p.moderation_revision=? AND p.confirmed_moderation_revision=? AND c.id IS ? AND c.approved_hosted_role_id IS ?
    AND ${NOT_REVIEWER_DELETED('c.id')})`;
   const args=[p.work_id,p.epoch,p.sync_state,p.sync_operation_id,p.moderation_revision,p.confirmed_moderation_revision,p.card_id,p.card_approved_role];
   const writes:D1PreparedStatement[]=[];
   const keepPrepared = p.sync_state==='complete' && p.sync_operation_id===null
    && r.access===p.access && r.restriction===p.restriction && r.restriction!=='suspended';
   if(r.epoch>p.epoch){
    // A newer prepare can land after the issuer read. A matching receipt lets
    // that version stay queued while only the issuer read advances the projection.
    writes.push(env.DB.prepare(`UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL,decided_at=?
     WHERE card_id=? AND status='pending' AND reopen_of IS NULL AND ${guard}
     AND (?=0 OR NOT EXISTS(
      SELECT 1 FROM hosting_versions v
      JOIN work_publication_permits g ON g.version_id=v.version_id AND g.state='prepared' AND g.epoch>=?
      JOIN visibility_operations o ON o.work_id=v.work_id AND o.operation_id=g.operation_id AND o.state='complete'
      WHERE v.submission_id=review_submissions.id AND review_submissions.flip_of IS NULL AND v.work_id=? AND v.state='pending'
      AND (json_extract(o.command,'$.action'),json_extract(o.command,'$.workId'),json_extract(o.command,'$.operationId'),
        json_extract(o.command,'$.versionRoleId'),json_extract(o.command,'$.expectedEpoch'))
        =('prepare',v.work_id,g.operation_id,v.hosted_revision_id,g.epoch)
      AND (json_extract(o.receipt,'$.state'),json_extract(o.receipt,'$.workId'),json_extract(o.receipt,'$.operationId'),
        json_extract(o.receipt,'$.sourceRoleId'),json_extract(o.receipt,'$.epoch'),json_extract(o.receipt,'$.access'),json_extract(o.receipt,'$.restriction'))
        =('prepared',v.work_id,g.operation_id,v.source_role_id,g.epoch,?,?)
     ))`).bind(now,p.card_id,...args,Number(keepPrepared),r.epoch,p.work_id,r.access,r.restriction));
    writes.push(env.DB.prepare(`DELETE FROM review_snapshots WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=? AND status='superseded') AND ${guard}`).bind(p.card_id,...args));
    writes.push(env.DB.prepare(`UPDATE hosting_seal_jobs SET state='superseded',draft_role_json='{}',fandom_json='{}',updated_at=?
     WHERE provider=? AND source_role_id=? AND state='queued' AND expected_epoch<? AND ${guard}`).bind(now,p.provider,p.source_role_id,r.epoch,...args));
    writes.push(env.DB.prepare(`UPDATE hosting_versions SET state='superseded'
     WHERE work_id=? AND submission_id IS NULL AND state IN ('preparing','cancelling','failed')
     AND EXISTS(SELECT 1 FROM hosting_seal_jobs j WHERE j.version_id=hosting_versions.version_id AND j.state='superseded') AND ${guard}`).bind(p.work_id,...args));
   }
   const projectionIndex=writes.length;
   writes.push(env.DB.prepare(`UPDATE managed_work_access SET access=?,restriction=?,epoch=?,sync_state='complete',sync_operation_id=NULL
    WHERE work_id=? AND ${guard}`).bind(r.access,r.restriction,r.epoch,p.work_id,...args));
   if(r.epoch>p.epoch&&p.card_id!==null)writes.push(env.DB.prepare(`UPDATE cards SET status=CASE
    WHEN ?='public' THEN 'approved'
    WHEN ?=1 AND status='pending' AND approved_version_id IS NULL
      AND EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=cards.id AND s.kind='first' AND s.status='pending'
       AND s.flip_of IS NULL AND s.reopen_of IS NULL) THEN 'pending'
    ELSE 'unshared' END WHERE id=?
    AND EXISTS(SELECT 1 FROM managed_work_access p WHERE p.work_id=? AND p.epoch=? AND p.access=? AND p.restriction=?
    AND p.sync_state='complete' AND p.sync_operation_id IS NULL AND p.moderation_revision=? AND p.confirmed_moderation_revision=?
    AND cards.approved_hosted_role_id IS ?)`)
    .bind(r.access,Number(keepPrepared),p.card_id,p.work_id,r.epoch,r.access,r.restriction,p.moderation_revision,p.confirmed_moderation_revision,p.card_approved_role));
   const result=await env.DB.batch(writes);
   if(!result[projectionIndex]?.meta.changes||!result.at(-1)?.meta.changes)throw new HttpError(409,'visibility_operation_conflict');
   complete++;await bumpOp(env.DB,'work_access','reconcile','success');
  }catch(error){onFailure?.('refresh_row',error);pending++;await bumpOp(env.DB,'work_access','reconcile','pending');}
 }
 return {complete,pending};
}
