import {type Env,HttpError} from './types';
import type {ProviderId} from './providers';
import {bumpOp} from './ops-metrics';
import {fenceManagedWork,syncManagedRestriction} from './work-fence';
import {finalizeManagedReview,PUBLICATION_RETRY_DELAY_MS} from './work-publication';
import {correctReview} from './review-correction';
import {projectWorkReceipt,runWorkPolicyOperation,workPolicyGateway,policyOperationId,type WorkPolicyCommand} from './work-policy';
import {finishManagedWithdrawal} from './cards';
import {recoverAuthorVisibility,type AuthorOperation} from './work-sharing-commands';
import {refreshWorkAccess} from './work-refresh';
import {readMaintenance} from './maintenance';
import {scheduledFailureKind} from './scheduled-failure';
import {emit} from './analytics';
import {publicationStep} from './work-publication-telemetry';

const UNFENCED_PUBLICATION = `s.status='pending' AND v.state='pending' AND g.state='prepared' AND g.epoch>=p.epoch
 AND p.sync_state='complete' AND p.sync_operation_id IS NULL
 AND p.moderation_revision=p.confirmed_moderation_revision AND p.restriction<>'suspended'`;
const PUBLICATION_RETRY_LIMIT=4;

export async function reconcileUnfencedPublications(env:Env,now:number):Promise<void>{
 const db=env.DB;
 const {results}=await publicationStep(env,'retry_pick',()=>db.prepare(`
  WITH due AS MATERIALIZED (
    SELECT version_id,state,epoch,recovery_activity_at
    FROM work_publication_permits INDEXED BY work_publication_prepared_retry
    WHERE state='prepared' AND recovery_activity_at IS NOT NULL AND recovery_activity_at<=?
    ORDER BY recovery_activity_at,version_id LIMIT ?
  )
  SELECT g.version_id,g.recovery_activity_at,
    CASE WHEN d.submission_id IS NOT NULL AND ${UNFENCED_PUBLICATION} THEN s.id END AS submission_id
  FROM due g
  LEFT JOIN hosting_versions v ON v.version_id=g.version_id
  LEFT JOIN review_submissions s ON s.id=v.submission_id
  LEFT JOIN work_review_decisions d ON d.submission_id=s.id
  LEFT JOIN managed_work_access p ON p.work_id=v.work_id
  ORDER BY g.recovery_activity_at,g.version_id`)
  .bind(now-PUBLICATION_RETRY_DELAY_MS,PUBLICATION_RETRY_LIMIT).all<{submission_id:string|null;version_id:string;recovery_activity_at:number}>());
 for(const row of results){
  let outcome:'success'|'pending'|'conflict'='success';
  try{
   const startedAt=Math.max(now,Date.now());
   // A blocked entry moves to the back of the queue without taking an execution lease.
   const attempt=await publicationStep(env,'retry_claim',()=>db.prepare(`
    UPDATE work_publication_permits SET recovery_activity_at=?,recovery_claimed_at=COALESCE(?,recovery_claimed_at)
    WHERE version_id=? AND state='prepared' AND recovery_activity_at=?`)
    .bind(startedAt,row.submission_id?startedAt:null,row.version_id,row.recovery_activity_at).run());
   if(!attempt.meta.changes||!row.submission_id)continue;
   await finalizeManagedReview(env,row.submission_id,'recovery',{requireUnfenced:true});
  }catch(error){
   outcome=error instanceof HttpError&&error.status===409?'conflict':'pending';
  }
  emit(env,undefined,{event:'work_publication_retry',client:'server',outcome});
  await bumpOp(db,'work_access','publish_retry',outcome);
 }
}

/** 到點才發送已核准的預發布卡。重用原上架流程和補發機制，避免重複上架或跳過審核。 */
export async function releaseEventCards(env:Env,now:number):Promise<void>{
 const db=env.DB,at=Math.min(now,Date.now());
 if(!await db.prepare("SELECT 1 FROM card_event_release_queue WHERE release_at<=? LIMIT 1").bind(at).first())return;
 const due=await db.prepare(`SELECT q.version_id,v.submission_id FROM card_event_release_queue q
  JOIN work_publication_permits p ON p.version_id=q.version_id
  JOIN hosting_versions v ON v.version_id=p.version_id
  WHERE q.release_at<=? AND p.state='prepared' AND p.recovery_activity_at IS NULL
  ORDER BY q.release_at,q.card_id LIMIT 10`).bind(at).all<{version_id:string;submission_id:string}>();
 for(const row of due.results){
  const [claim]=await db.batch([
   db.prepare(`UPDATE work_publication_permits SET recovery_activity_at=?,recovery_claimed_at=?
    WHERE version_id=? AND state='prepared' AND recovery_activity_at IS NULL`).bind(at,at,row.version_id),
   db.prepare("UPDATE card_event_release_queue SET started_at=? WHERE version_id=? AND changes()>0").bind(at,row.version_id),
  ]);
  if(!claim.meta.changes)continue;
  try{await finalizeManagedReview(env,row.submission_id,'recovery',{requireUnfenced:true});}
  catch(error){console.warn('Card event publication failed',scheduledFailureKind(error));}
 }
 // 同一開賽時間的卡一起進榜。已送出但供應商暫時失敗的卡仍是私人，交由補發處理。
 // 用批次同時清快取版本，防止在這輪中途讀到的空榜單停留在快取裡。
 // 移出佇列會改卡片列的待放出旗標；維運搬移鎖住的卡改不了，先留在佇列，解鎖後下一輪再放，不拖住同組其他卡。
 await db.batch([
  db.prepare(`DELETE FROM card_event_release_queue WHERE release_at<=? AND release_at NOT IN (
   SELECT q.release_at FROM card_event_release_queue q JOIN work_publication_permits p ON p.version_id=q.version_id
   WHERE q.release_at<=? AND p.state='prepared' AND (q.started_at IS NULL OR q.started_at>?))
   AND NOT EXISTS(SELECT 1 FROM cards c JOIN draft_transfer_gate_nodes n ON n.node IN ('r:'||c.provider||':'||c.source_role_id,'c:'||c.id)
    WHERE c.id=card_event_release_queue.card_id)`).bind(at,at,at-PUBLICATION_RETRY_DELAY_MS),
  db.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND changes()>0"),
 ]);
}

export const WORK_RECONCILE_CRON='8 * * * *';
const BATCH_LIMIT=10;
// Leave headroom for an in-flight row and telemetry. Never race a mutation against a timer.
const ROUND_BUDGET_MS=10*60_000;
const DUE_WORK=`SELECT p.work_id AS work_id,p.provider,p.source_role_id,p.sync_operation_id,p.epoch,p.moderation_revision,p.confirmed_moderation_revision,o.command,o.root_operation_id,o.state AS operation_state,p.reconcile_at AS due,0 AS prepare_only
 FROM managed_work_access p LEFT JOIN visibility_operations o ON o.work_id=p.work_id AND o.operation_id=p.sync_operation_id
 WHERE (p.sync_state='changing' OR p.moderation_revision>p.confirmed_moderation_revision)
 AND (p.moderation_revision>p.confirmed_moderation_revision OR NOT EXISTS(SELECT 1 FROM author_visibility_operations a WHERE a.work_id=p.work_id AND a.provider_operation_id=p.sync_operation_id AND a.state='conflict'))
 AND NOT EXISTS(SELECT 1 FROM moderation_operations m WHERE m.operation_id=p.sync_operation_id AND m.work_id=p.work_id)
 AND (?1 IS NULL OR p.work_id=?1)
 UNION ALL
 SELECT p.work_id AS work_id,p.provider,p.source_role_id,o.operation_id,p.epoch,p.moderation_revision,p.confirmed_moderation_revision,o.command,o.root_operation_id,o.state,o.updated_at AS due,1 AS prepare_only
 FROM visibility_operations o JOIN managed_work_access p ON p.work_id=o.work_id
 WHERE o.state IN ('intent','pending') AND json_extract(o.command,'$.action')='prepare' AND p.sync_state='complete'
 AND p.moderation_revision=p.confirmed_moderation_revision AND p.sync_operation_id IS NOT o.operation_id AND (?1 IS NULL OR p.work_id=?1)`;

type Counts={complete:number;pending:number};
type Round={phase:'maintenance'|'select'|'row'|'refresh'|'remaining';deadline:number;timedOut:boolean;reconcile:Counts;refresh:Counts};

// AE records the start independently of the D1 metrics buffer. A missing terminal
// event is evidence to check against the Worker outcome, not proof of a timeout.
export async function runWorkReconciliation(env:Env):Promise<boolean>{
 const start=Date.now();
 const round:Round={phase:'maintenance',deadline:start+ROUND_BUDGET_MS,timedOut:false,reconcile:{complete:0,pending:0},refresh:{complete:0,pending:0}};
 emit(env,undefined,{event:'work_reconcile',client:'server',outcome:'started'});
 let remaining=-1,detail='';
 let outcome:'ok'|'partial'|'timeout'|'error';
 try{
  // Keep the same fail-closed primary check as every other scheduled task.
  if((await readMaintenance(env.DB)).enabled){
   emit(env,undefined,{event:'work_reconcile',client:'server',outcome:'held',offset:-1});
   return false;
  }
  round.phase='select';
  await reconcileWorkAccess(env,BATCH_LIMIT,undefined,round);
  // Same predicate, after writes. Excludes healthy projections checked with spare capacity.
  round.phase='remaining';
  remaining=await env.DB.prepare(`SELECT count(*) AS n FROM (${DUE_WORK})`).bind(null).first<number>('n')??-1;
  outcome=round.timedOut?'timeout':round.reconcile.pending+round.refresh.pending?'partial':'ok';
 }catch(error){
  detail=scheduledFailureKind(error);
  outcome=detail==='timeout'||detail==='d1_timeout'?'timeout':'error';
  console.warn('Work access recovery unavailable',round.phase,detail);
  emit(env,undefined,{event:'work_reconcile_failure',client:'server',outcome:detail,detail:round.phase});
 }
 const failed=round.reconcile.pending+round.refresh.pending;
 const processed=round.reconcile.complete+round.refresh.complete+failed;
 emit(env,undefined,{event:'work_reconcile',client:'server',outcome,detail,
  durationMs:Date.now()-start,resultCount:processed,offset:remaining,status:failed});
 // A failed maintenance check must not start any D1 writes, even telemetry.
 if(round.phase==='maintenance')return false;
 await bumpOp(env.DB,'work_reconcile_runs','run',outcome);
 for(const phase of ['reconcile','refresh'] as const){
  await bumpOp(env.DB,'work_reconcile_rows',phase,'success',round[phase].complete);
  await bumpOp(env.DB,'work_reconcile_rows',phase,'failed',round[phase].pending);
 }
 return true;
}

// Bounded recovery of persisted intent. No identity or bearer is stored. A lost
// author command is read back, but never newly authorized by the scheduler.
export async function reconcileWorkAccess(env:Env,limit=BATCH_LIMIT,onlyWork?:string,round?:Round):Promise<Counts>{
 const rows=await env.DB.prepare(`${DUE_WORK} ORDER BY due,work_id LIMIT ?2`)
 .bind(onlyWork??null,Math.max(1,Math.min(BATCH_LIMIT,limit))).all<{work_id:string;provider:ProviderId;source_role_id:string;sync_operation_id:string;epoch:number;moderation_revision:number;confirmed_moderation_revision:number;command:string|null;root_operation_id:string|null;operation_state:string|null;prepare_only:number}>();
 if(round)round.phase='row';
 const counts=round?.reconcile??{complete:0,pending:0};
 const report=round?(phase:'row'|'refresh_read'|'refresh_row',error:unknown)=>{
  const outcome=scheduledFailureKind(error);
  console.warn('Work access recovery row failed',phase,outcome);
  emit(env,undefined,{event:'work_reconcile_failure',client:'server',outcome,detail:phase});
 }:undefined;
 const expired=()=>{
  if(!round||Date.now()<round.deadline)return false;
  round.timedOut=true;
  return true;
 };
 for(const row of rows.results){
  if(expired())return counts;
  try{
   // Move only admitted rows to the back of the queue, including failures.
   await env.DB.prepare('UPDATE managed_work_access SET reconcile_at=? WHERE work_id=?').bind(Date.now(),row.work_id).run();
   if(row.prepare_only){
    await runWorkPolicyOperation(env,row.provider,row.source_role_id,JSON.parse(row.command!) as WorkPolicyCommand);
    counts.complete++;await bumpOp(env.DB,'work_access','reconcile','success');continue;
   }
   const author=await env.DB.prepare('SELECT * FROM author_visibility_operations WHERE work_id=? AND provider_operation_id=?').bind(row.work_id,row.sync_operation_id).first<AuthorOperation>();
   if(author&&row.moderation_revision===row.confirmed_moderation_revision){
    const state=await recoverAuthorVisibility(env,author);
    if(state==='complete')counts.complete++;else counts.pending++;
    // Never auto-rebase an author's stale CAS command onto a newer choice.
    await bumpOp(env.DB,'work_access','reconcile',state==='complete'?'success':state==='conflict'?'conflict':'pending');
    continue;
   }
   const decision=await env.DB.prepare(`SELECT d.submission_id,g.recovery_claimed_at FROM work_review_decisions d JOIN hosting_versions v ON v.submission_id=d.submission_id
    JOIN work_publication_permits g ON g.version_id=v.version_id WHERE v.work_id=? AND g.operation_id=? AND g.state='prepared'`)
    .bind(row.work_id,row.sync_operation_id).first<{submission_id:string;recovery_claimed_at:number|null}>();
   const candidates=await env.DB.prepare(`SELECT x.submission_id,x.actor_member_id,x.operation_id,x.note FROM review_corrections x JOIN hosting_versions v ON v.submission_id=x.submission_id WHERE v.work_id=? AND x.state='pending'`).bind(row.work_id).all<{submission_id:string;actor_member_id:string;operation_id:string;note:string}>();
   let correction:typeof candidates.results[number]|undefined;
   for(const candidate of candidates.results){if(candidate.operation_id===row.sync_operation_id||await policyOperationId('review-correction-bind:'+candidate.operation_id)===row.sync_operation_id){correction=candidate;break;}}
   if(correction&&row.moderation_revision===row.confirmed_moderation_revision){
    await correctReview(env,{id:correction.submission_id,member:correction.actor_member_id,operationId:correction.operation_id,note:correction.note,now:Date.now()});
    counts.complete++;continue;
   }
   const saved=row.command?JSON.parse(row.command) as WorkPolicyCommand:null;
   if(!saved&&row.epoch===0&&row.moderation_revision===row.confirmed_moderation_revision){
    const refreshed=await refreshWorkAccess(env,1,[],[row.work_id],report);
    if(!refreshed.complete&&!refreshed.pending)throw new HttpError(503,'visibility_sync_pending');
    counts.complete+=refreshed.complete;counts.pending+=refreshed.pending;continue;
   }
   if(row.moderation_revision>row.confirmed_moderation_revision||!saved||saved.action==='restrict'){await syncManagedRestriction(env,row.provider,row.source_role_id,'reconcile');}
   else if(decision){
    if(decision.recovery_claimed_at!==null&&Date.now()<decision.recovery_claimed_at+PUBLICATION_RETRY_DELAY_MS)continue;
    await finalizeManagedReview(env,decision.submission_id,'recovery');
   }else{
    if(!row.command||!row.root_operation_id)throw new HttpError(503,'visibility_sync_pending');
    const command=JSON.parse(row.command) as WorkPolicyCommand;
    if(command.action==='bind'){
     if(row.operation_state==='conflict'){
      const refreshed=await refreshWorkAccess(env,1,[],[row.work_id],report);
      if(!refreshed.complete&&!refreshed.pending)throw new HttpError(409,'visibility_operation_conflict');
      counts.complete+=refreshed.complete;counts.pending+=refreshed.pending;continue;
     }
     const receipt=await runWorkPolicyOperation(env,row.provider,row.source_role_id,command);
     await projectWorkReceipt(env,row.provider,receipt,undefined,'bind');
    }else if(command.action==='prepare'){
     // A known commit conflict superseded the decision. Refresh only this
     // still-owned projection; no approval or first-publication effect follows.
     const state=await workPolicyGateway.state(env,row.provider,row.source_role_id);
     if(!state||state.workId!==row.work_id)throw new HttpError(503,'visibility_sync_pending');
     await projectWorkReceipt(env,row.provider,{...state,operationId:row.sync_operation_id});
    }else if(command.action!=='correct_review'&&command.action!=='moderator_private'){
     if(['private','unlisted','restore'].includes(command.action)){
      const receipt=await workPolicyGateway.operation(env,row.provider,row.source_role_id,row.work_id,command.operationId);
      if(!receipt)throw new HttpError(503,'visibility_sync_pending');
     }
     await fenceManagedWork(env,row.provider,row.source_role_id,'',command.action,{rootOperation:row.root_operation_id,restriction:command.restriction});
     if(command.action==='private'){
      const card=await env.DB.prepare('SELECT id FROM cards WHERE provider=? AND source_role_id=?').bind(row.provider,row.source_role_id).first<{id:string}>();
      if(card)await finishManagedWithdrawal(env.DB,card.id);
     }
    }
   }
   counts.complete++;await bumpOp(env.DB,'work_access','reconcile','success');
  }catch(error){
   report?.('row',error);
   counts.pending++;await bumpOp(env.DB,'work_access','reconcile',error instanceof HttpError&&error.status===409?'conflict':'pending');
  }
 }
 const spare=Math.min(BATCH_LIMIT,limit)-rows.results.length;
 if(onlyWork||spare<1||expired())return counts;
 if(round)round.phase='refresh';
 const refreshed=await refreshWorkAccess(env,spare,rows.results.map(row=>row.work_id),undefined,report);
 if(round)round.refresh=refreshed;
 return {complete:counts.complete+refreshed.complete,pending:counts.pending+refreshed.pending};
}

/** A request that already confirmed its Harbor receipt can end before the local
 * projection releases the fence (client gone, isolate stopped). The scheduler
 * would replay it later; an author touching the card replays it now, so the
 * card does not sit in "changing" with no actions. Only a completed cancel
 * qualifies: its effect is already settled at Harbor. A publication or an
 * unknown/pending command stays with its own recovery, so an edit still
 * retires an in-flight approval instead of finishing it. */
export async function recoverCompletedFence(env:Env,provider:ProviderId,source:string):Promise<boolean>{
 const stuck=await env.DB.prepare(`SELECT p.work_id FROM managed_work_access p JOIN visibility_operations o ON o.work_id=p.work_id AND o.operation_id=p.sync_operation_id
  WHERE p.provider=? AND p.source_role_id=? AND p.sync_state='changing' AND p.epoch>0 AND o.state='complete' AND o.receipt IS NOT NULL
  AND json_extract(o.command,'$.action')='cancel'
  AND NOT EXISTS(SELECT 1 FROM author_visibility_operations a WHERE a.work_id=p.work_id AND a.provider_operation_id=p.sync_operation_id)`)
  .bind(provider,source).first<{work_id:string}>();
 if(!stuck)return false;
 const result=await reconcileWorkAccess(env,1,stuck.work_id);
 await bumpOp(env.DB,'work_access','fence_recovery',result.complete?'success':'pending');
 return result.complete>0;
}
