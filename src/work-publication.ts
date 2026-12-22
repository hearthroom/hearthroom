import { auditStmtIfChanged } from './audit';
import { composeApprovedAlternateCover } from './alternate-cover';
import { NOT_DELETED } from './card-events';
import { serviceRewardOnApproval } from './card-reward-service';
import { reserveUpdateNotification } from './card-update';
import {assertPublicSource} from './test-accounts';
import {type Env,HttpError} from './types';
import type {ProviderId} from './providers';
import {bumpOp} from './ops-metrics';
import {publicationStep,recordPublicationFailure} from './work-publication-telemetry';
import {managedWork,policyOperationId,supersedeOlderWorkIntents,runWorkPolicyOperation,workPolicyGateway,type WorkPolicyCommand,type WorkPolicyReceipt} from './work-policy';

export const PUBLICATION_RETRY_DELAY_MS=5*60_000;

export async function prepareManagedPublication(env:Env,provider:ProviderId,source:string,work:string,version:string,role:string,consent?:{providerEpoch:number;providerRevision?:string}):Promise<void>{
 await assertPublicSource(env.DB,provider,source);
 const managed=await managedWork(env.DB,provider,source);if(!managed)return;
 if(managed.requires_review&&!consent)throw new HttpError(409,'review_required');
 if(managed.work_id!==work||managed.sync_state!=='complete'||consent&&managed.epoch!==consent.providerEpoch)throw new HttpError(409,'visibility_operation_conflict');
 let permit=await env.DB.prepare('SELECT operation_id,epoch FROM work_publication_permits WHERE version_id=?').bind(version).first<{operation_id:string;epoch:number}>();
 if(!permit){
  const current=consent?{workId:work,epoch:consent.providerEpoch}:await workPolicyGateway.state(env,provider,source);if(!current||current.workId!==work)throw new HttpError(503,'visibility_sync_pending');
  const op=await policyOperationId('publication:'+version);
  await env.DB.prepare("INSERT OR IGNORE INTO work_publication_permits(version_id,operation_id,epoch,state) VALUES(?,?,?,'prepared')").bind(version,op,current.epoch).run();
  permit=await env.DB.prepare('SELECT operation_id,epoch FROM work_publication_permits WHERE version_id=?').bind(version).first<{operation_id:string;epoch:number}>();
 }
 if(permit&&managed.review_epoch_floor>0&&(permit.epoch<managed.review_epoch_floor||permit.epoch!==managed.epoch))throw new HttpError(409,'visibility_operation_conflict');
 if(!permit)throw new HttpError(503,'visibility_sync_pending');
 const command:WorkPolicyCommand={workId:work,operationId:permit.operation_id,expectedEpoch:permit.epoch,action:'prepare',versionRoleId:role,...(consent?.providerRevision?{expectedOwnerRevision:consent.providerRevision}:{})};
 const receipt=await runWorkPolicyOperation(env,provider,source,command);
 if(receipt.state!=='prepared')throw new HttpError(409,'visibility_operation_conflict');
}

interface Publication {
 review_epoch_floor:number;requires_review:number;permit_epoch:number;
 version_id:string;work_id:string;provider:ProviderId;source_role_id:string;hosted_revision_id:string;
 operation_id:string;state:string;card_id:string;status:string;content_hash:string;kind:string;decided_at:number;
 cover_alternate_key:string|null;
}
export async function finalizeManagedReview(
 env:Env,submission:string,path:'stamp'|'recovery'='recovery',options:{requireUnfenced?:boolean}={},
):Promise<void>{
 const db=env.DB;
 const row=await publicationStep(env,'lookup',async()=>{
  const publication=await db.prepare(`SELECT v.version_id,v.work_id,v.provider,v.source_role_id,v.hosted_revision_id,
  p.review_epoch_floor,p.requires_review,g.epoch AS permit_epoch,g.operation_id,g.state,s.card_id,s.status,s.content_hash,s.kind,d.decided_at,v.cover_alternate_key
  FROM hosting_versions v JOIN managed_work_access p ON p.work_id=v.work_id JOIN work_publication_permits g ON g.version_id=v.version_id
  JOIN review_submissions s ON s.id=v.submission_id JOIN work_review_decisions d ON d.submission_id=s.id
  WHERE s.id=?`).bind(submission).first<Publication>();
  if(!publication)throw new HttpError(503,'visibility_sync_pending');
  return publication;
 });
 await publicationStep(env,'eligibility',()=>assertPublicSource(db,row.provider,row.source_role_id));
 if(row.status==='approved'&&row.state==='published')return;
 if(row.status!=='pending'||row.state==='conflict'||row.state==='cancelled')throw new HttpError(409,'visibility_operation_conflict');
 const release=await publicationStep(env,'hold',async()=>{
  const entry=await db.prepare(`SELECT CASE WHEN ev.rehearsal=0 AND ev.state IN ('open','settled') THEN g.release_at END AS release_at,
   ${NOT_DELETED("e")}
   AND NOT EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.provider=e.provider AND d.source_role_id=e.source_role_id AND d.state<>'restored')
   AS eligible
   FROM card_event_entries e JOIN card_events ev ON ev.id=e.event_id
   LEFT JOIN card_event_groups g ON g.event_id=e.event_id AND g.no=e.group_no
   WHERE e.provider=? AND e.source_role_id=? AND e.state='entered'`)
   .bind(row.provider,row.source_role_id).first<{release_at:number|null;eligible:number}>();
  if(!entry)return null;
  if(entry.release_at!==null&&entry.release_at<=Date.now()){
   if(!entry.eligible)throw new HttpError(409,'visibility_operation_conflict');
   return entry.release_at;
  }
  // 預發布獨立排程，不佔用普通補發佇列。換卡或退出作廢許可時，觸發器也移除排程。
  const hold=db.prepare("UPDATE work_publication_permits SET recovery_activity_at=NULL WHERE version_id=? AND state='prepared'").bind(row.version_id);
  if(entry.release_at===null)await db.batch([hold,db.prepare('DELETE FROM card_event_release_queue WHERE version_id=?').bind(row.version_id)]);
  else await db.batch([hold,db.prepare(`INSERT OR REPLACE INTO card_event_release_queue(card_id,version_id,release_at)
    SELECT ?,?,? WHERE changes()>0`).bind(row.card_id,row.version_id,entry.release_at)]);
  return 'held';
 });
 if(release==='held'){
  await bumpOp(db,'card_event','hold','held');
  return;
 }
 await publicationStep(env,'notification',()=>reserveUpdateNotification(db,submission,Date.now()));
 await publicationStep(env,'fence',async()=>{
  const lock=await db.prepare(`UPDATE managed_work_access SET sync_state='changing',sync_operation_id=?
 WHERE work_id=? AND (sync_operation_id IS NULL OR sync_operation_id=?)
 AND EXISTS(SELECT 1 FROM review_submissions WHERE id=? AND status='pending')
 AND (review_epoch_floor=0 OR (review_epoch_floor=? AND epoch=? AND epoch>=review_epoch_floor
  AND EXISTS(SELECT 1 FROM work_publication_permits g WHERE g.version_id=? AND g.operation_id=? AND g.state='prepared')))
 AND (?='stamp' OR (?=0 AND sync_operation_id=?) OR (
  sync_state='complete' AND moderation_revision=confirmed_moderation_revision AND restriction<>'suspended'
  AND EXISTS(SELECT 1 FROM work_publication_permits g JOIN hosting_versions v ON v.version_id=g.version_id
   WHERE g.version_id=? AND g.operation_id=? AND g.state='prepared' AND g.epoch>=managed_work_access.epoch
   AND v.submission_id=? AND v.state='pending')
 ))`).bind(row.operation_id,row.work_id,row.operation_id,submission,row.review_epoch_floor,row.permit_epoch,row.version_id,row.operation_id,path,Number(!!options.requireUnfenced),row.operation_id,row.version_id,row.operation_id,submission).run();
  if(!lock.meta.changes)throw new HttpError(409,'visibility_operation_conflict');
 });
 let receipt:WorkPolicyReceipt;
 let current:WorkPolicyReceipt|null=null;
 let providerStage:'provider_receipt'|'provider_commit'|'provider_state'='provider_receipt';
 try{
  const recovered=await workPolicyGateway.operation(env,row.provider,row.source_role_id,row.work_id,row.operation_id);
  if(recovered?.state==='complete')receipt=recovered;
  else{
   providerStage='provider_commit';
   receipt=await workPolicyGateway.commit(env,row.provider,row.source_role_id,row.work_id,row.operation_id);
  }
  providerStage='provider_state';
  current=await workPolicyGateway.state(env,row.provider,row.source_role_id);
  if(!current||current.workId!==row.work_id||current.epoch<receipt.epoch)throw new HttpError(503,'visibility_sync_pending');
  // A stale or incomplete receipt cannot release the moderation fence. Keep
  // the operation recoverable until the issuer confirms the same generation.
  if(receipt.requiresReview||current.requiresReview||(row.review_epoch_floor>0&&(
   receipt.reviewEpochFloor!==row.review_epoch_floor||current.reviewEpochFloor!==row.review_epoch_floor
   ||receipt.epoch<=row.review_epoch_floor||receipt.requiresReview!==false||current.requiresReview!==false
  )))throw new HttpError(503,'visibility_sync_pending');
  if(current.epoch!==receipt.epoch||current.restriction!==receipt.restriction||current.access!=='public'||!['none','delisted'].includes(current.restriction)
   ||receipt.state!=='complete'||receipt.access!=='public'||!['none','delisted'].includes(receipt.restriction))throw new HttpError(409,'visibility_operation_conflict');
 }catch(error){
  await recordPublicationFailure(env,providerStage,error);
  if(error instanceof HttpError&&error.status===409){
   current??=await workPolicyGateway.state(env,row.provider,row.source_role_id).catch(()=>null);
   if(current?.workId===row.work_id){
    // A refusal settles only its own fence. A stale read leaves the permit
    // prepared so reconciliation can retry against a confirmed Harbor policy.
    const [,permit,,latest]=await db.batch<{state:string}>([
     db.prepare(`UPDATE managed_work_access SET epoch=?,access=?,restriction=?,sync_state='complete',sync_operation_id=NULL
      WHERE work_id=? AND sync_state='changing' AND sync_operation_id=? AND epoch<=?`)
      .bind(current.epoch,current.access,current.restriction,row.work_id,row.operation_id,current.epoch),
     db.prepare(`UPDATE work_publication_permits SET state='conflict' WHERE version_id=? AND state='prepared'
      AND NOT EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND sync_state='changing' AND sync_operation_id=?)`)
      .bind(row.version_id,row.work_id,row.operation_id),
     db.prepare(`UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL WHERE id=? AND status='pending'
      AND EXISTS(SELECT 1 FROM work_publication_permits WHERE version_id=? AND state='conflict')`).bind(submission,row.version_id),
     db.prepare('SELECT state FROM work_publication_permits WHERE version_id=?').bind(row.version_id),
    ]);
    if(permit.meta.changes)await bumpOp(db,'work_access','publish','conflict');
    if(latest.results[0]?.state!=='prepared')throw error;
   }
  }
  await bumpOp(db,'work_access','publish','pending');
  throw new HttpError(503,'visibility_sync_pending',undefined,{operationId:row.operation_id,state:'pending'});
 }
 // A newer cancel/restriction owns sync_operation_id or a higher epoch. It can
 // never be overwritten by a delayed receipt from the old publication.
 const firstPublication=release!==null&&row.kind==='first'?Math.max(release,row.decided_at):null;
 const final=await publicationStep(env,'local_commit',()=>db.batch([
  db.prepare(`UPDATE managed_work_access SET access=?,epoch=?,restriction=?,approved_role_id=?,requires_review=0,moderation_reason=NULL,sync_state='complete',sync_operation_id=NULL
   WHERE work_id=? AND epoch<=? AND sync_operation_id=? AND review_epoch_floor=? AND EXISTS(SELECT 1 FROM review_submissions WHERE id=? AND status='pending')`)
   .bind(receipt.access,receipt.epoch,receipt.restriction,row.hosted_revision_id,row.work_id,receipt.epoch,row.operation_id,row.review_epoch_floor,submission),
  db.prepare(`UPDATE work_publication_permits SET state='published',published_epoch=? WHERE version_id=? AND state='prepared'
   AND EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND epoch=? AND approved_role_id=? AND sync_state='complete')`)
   .bind(receipt.epoch,row.version_id,row.work_id,receipt.epoch,row.hosted_revision_id),
  db.prepare(`UPDATE hosting_versions SET published_epoch=?,published_at=COALESCE(published_at,?) WHERE version_id=? AND submission_id=?
   AND EXISTS(SELECT 1 FROM work_publication_permits WHERE version_id=? AND state='published' AND published_epoch=?)`)
   .bind(receipt.epoch,firstPublication,row.version_id,submission,row.version_id,receipt.epoch),
  // 首次送審的改判（0152）：卡片此刻是「已駁回」，先回到待審再核准，跟一般首次上架一樣（追蹤者的新作通知看這個轉換）
  db.prepare(`UPDATE cards SET status='pending' WHERE id=? AND approved_version_id IS NULL AND status='rejected'
   AND EXISTS(SELECT 1 FROM review_submissions WHERE id=? AND status='pending' AND flip_of IS NOT NULL)
   AND EXISTS(SELECT 1 FROM work_publication_permits WHERE version_id=? AND state='published')`).bind(row.card_id,submission,row.version_id),
  db.prepare(`UPDATE review_submissions SET status='approved',decided_at=? WHERE id=? AND status='pending'
   AND EXISTS(SELECT 1 FROM work_publication_permits WHERE version_id=? AND state='published')`).bind(row.decided_at,submission,row.version_id),
  auditStmtIfChanged(db, {subjectKind:'card_reward',subjectId:submission,actorMemberId:null,actorKind:'system',action:'approval',after:{path,cardId:Number(row.card_id)},operationId:crypto.randomUUID(),now:Date.now()}),
  db.prepare(`UPDATE cards SET status='approved',reviewed_hash=?,registered_at=CASE WHEN ?='first' THEN ? ELSE registered_at END
   WHERE id=? AND EXISTS(SELECT 1 FROM review_submissions WHERE id=? AND status='approved')`).bind(row.content_hash,row.kind,firstPublication??row.decided_at,row.card_id,submission),
  // 如果開賽後才過審，但同組仍在逐張發布，這一張也要等全組一起上榜。
  ...(firstPublication!==null?[db.prepare(`INSERT OR IGNORE INTO card_event_release_queue(card_id,version_id,release_at,started_at)
   SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM card_event_release_queue WHERE release_at=?)
   AND EXISTS(SELECT 1 FROM work_publication_permits WHERE version_id=? AND state='published')`)
   .bind(row.card_id,row.version_id,release,Date.now(),release,row.version_id)]:[]),
  // 有保留期的快照留給審核員複核，到期由排程刪（review.ts purgeRetainedSnapshots）；沒有保留期的照舊在上架時刪
  db.prepare("DELETE FROM review_snapshots WHERE submission_id=? AND EXISTS(SELECT 1 FROM review_submissions WHERE id=? AND status='approved') AND NOT EXISTS(SELECT 1 FROM review_snapshot_retention WHERE submission_id=?)").bind(submission,submission,submission),
  supersedeOlderWorkIntents(env,receipt),
 ]));
 if(!final[4].meta.changes)throw new HttpError(409,'visibility_operation_conflict');
 await bumpOp(db,'work_access','publish','success');
 if(await db.prepare('SELECT 1 FROM review_submissions WHERE id=? AND flip_of IS NOT NULL').bind(submission).first())await bumpOp(db,'review_flip','approve','success');
 if(row.cover_alternate_key)await composeApprovedAlternateCover(env,row.cover_alternate_key);
 await serviceRewardOnApproval(env,Number(row.card_id),path);
}
