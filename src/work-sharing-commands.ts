import { auditStmtIfChanged } from './audit';
import { resetQueueCountsMemo } from './review';
import { upstream } from './upstream';
import { isPublicationRefusal, publicationRefusalDetail } from '../shared/publication-fields';
import { DEFAULT_PROVIDER, openApiBaseOf } from './providers';
import {assertNormalMember} from './test-accounts';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {activeEntry,EVENT_RELEASED,eventReleased} from './card-events';
import {getCard,upsertCard,finishManagedWithdrawal,type CardRow} from './cards';
import {hostGateway,assertPublicationCover,assertPublicationFields,assertPresetTag} from './hosting';
import {requireMember,resolveMember} from './members';
import {ownerCardSource,readOwnerVisibility} from './work-sharing';
import {managedWork,parseWorkPolicyReceipt,policyOperationId,workPolicyCommandHash,runWorkPolicyOperation,workPolicyGateway,type WorkPolicyCommand,type WorkPolicyReceipt,type WorkOwnerView} from './work-policy';
import {bumpOp} from './ops-metrics';
import {type Env,HttpError} from './types';
import {projectCurrentWorkshopState} from './workshop-policy';
import {registerPrivateDraft} from './work-share-registration';

export interface AuthorOperation {member_id:string;operation_id:string;source_role_id:string;work_id:string;provider_operation_id:string;intent:string;command:string;state:'pending'|'complete'|'conflict'}
interface AuthorCommand {operationId:string;action:'set_access'|'cancel_review';targetAccess?:'private'|'unlisted'|'public';expectedPolicyRevision:string;expectedApprovalRevision:string}
function parseCommand(value:unknown):AuthorCommand{
 const b=value as Record<string,unknown>|null;
 if(!b||Array.isArray(b)||Object.keys(b).some(k=>!['operationId','action','targetAccess','expectedPolicyRevision','expectedApprovalRevision'].includes(k))
  ||typeof b.operationId!=='string'||!(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(b.operationId))
  ||typeof b.expectedPolicyRevision!=='string'||b.expectedPolicyRevision.length>128||b.expectedPolicyRevision.length<16
  ||typeof b.expectedApprovalRevision!=='string'||b.expectedApprovalRevision.length>128||b.expectedApprovalRevision.length<16
  ||(b.action!==undefined&&b.action!=='set_access'&&b.action!=='cancel_review')
  ||(b.action==='cancel_review'?b.targetAccess!==undefined:!['private','unlisted','public'].includes(String(b.targetAccess))))throw new HttpError(400,'invalid_arguments');
 return {operationId:b.operationId,action:b.action==='cancel_review'?'cancel_review':'set_access',...(b.action==='cancel_review'?{}:{targetAccess:b.targetAccess as AuthorCommand['targetAccess']}),expectedPolicyRevision:b.expectedPolicyRevision,expectedApprovalRevision:b.expectedApprovalRevision};
}
// 參賽卡只能收回私人；隨賽事公開過的可以再設回公開（EVENT_RELEASED）。檢查之後才報名的，由寫入語句裡的這個條件擋下
const NOT_ENTERED=`NOT EXISTS(SELECT 1 FROM card_event_entries WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id=? AND state='entered')`;
const findOperation=(env:Env,member:string,id:string)=>env.DB.prepare('SELECT * FROM author_visibility_operations WHERE member_id=? AND operation_id=?').bind(member,id).first<AuthorOperation>();

// Old DELETE is explicit author intent to withdraw. Enroll it through the same
// durable aggregate as the new command; it must never delete the community row.
export async function withdrawLegacyVisibility(env:Env,row:CardRow,account:number,token:string):Promise<void>{
 const source=row.source_role_id,memberId=await resolveMember(env.DB,DEFAULT_PROVIDER,account,Date.now());
 let op=await env.DB.prepare("SELECT * FROM author_visibility_operations WHERE member_id=? AND source_role_id=? AND state='pending' AND json_extract(intent,'$.targetAccess')='private' ORDER BY created_at DESC LIMIT 1").bind(memberId,source).first<AuthorOperation>();
 if(op)await workPolicyGateway.owner(env,DEFAULT_PROVIDER,source,token,true);
 else{
  const view=await readOwnerVisibility(env,source,token,row,true);
  if(view.workVisibility.syncState!=='complete')throw new HttpError(503,'visibility_sync_pending');
  if(!view.workVisibility.actions.includes('set_private'))throw new HttpError(409,'visibility_restricted');
  const command:AuthorCommand={operationId:await policyOperationId('legacy-withdraw:'+memberId+':'+source+':'+view.workVisibility.policyRevision),action:'set_access',targetAccess:'private',expectedPolicyRevision:view.workVisibility.policyRevision,expectedApprovalRevision:view.workVisibility.approvalRevision};
  const intent=JSON.stringify(command);
  await enrollAuthorOperation(env,{id:memberId,externalId:account},source,token,row,command,intent,view.provider);
  op=await findOperation(env,memberId,command.operationId);
 }
 if(!op)throw new HttpError(409,'visibility_operation_conflict');
 let state:AuthorOperation['state'];
 try{state=await recoverAuthorVisibility(env,op,token);}catch{state='pending';}
 if(state==='conflict')throw new HttpError(409,'visibility_operation_conflict');
 if(state!=='complete')throw new HttpError(503,'visibility_sync_pending',undefined,{operationId:op.operation_id,state:'pending'});
}

async function enrollAuthorOperation(env:Env,member:{id:string;externalId:number},source:string,token:string,row:CardRow|null,command:AuthorCommand,intent:string,owner:WorkOwnerView):Promise<void>{
 await assertNormalMember(env.DB,member.id);
 if(command.action==='cancel_review')throw new HttpError(409,'visibility_operation_conflict');
 if(command.targetAccess==='public')throw new HttpError(409,'review_required');
 const role=await hostGateway.read(env,token,source,DEFAULT_PROVIDER);
 if(role.roleId!==source||role.authorNumId!==member.externalId)throw new HttpError(403,'not_the_author');
 if(role.creationMethod!=='hearthroom')throw new HttpError(403,'only cards created on this site can be listed');
 const now=Date.now();
 await env.DB.prepare("INSERT OR IGNORE INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),member.id,DEFAULT_PROVIDER,source,now).run();
 const work=await env.DB.prepare(`SELECT id,member_id FROM works WHERE source_provider='${DEFAULT_PROVIDER}' AND source_role_id=?`).bind(source).first<{id:string;member_id:string}>();
 if(!work||work.member_id!==member.id)throw new HttpError(403,'not_the_author');
 const grants=await env.DB.prepare("SELECT hosted_revision_id FROM hosting_versions WHERE work_id=? AND state='approved' AND hosted_revision_id IS NOT NULL ORDER BY version_id").bind(work.id).all<{hosted_revision_id:string}>();
 const providerOperation=await policyOperationId('author:'+member.id+':'+command.operationId);
 const restriction=row?.public_blocked?'suspended':row?.board_hidden?'delisted':'none';
 const pg:WorkPolicyCommand={workId:work.id,operationId:providerOperation,expectedEpoch:0,expectedOwnerRevision:owner.policyRevision,action:'bind',access:command.targetAccess!,restriction,
  ...(row?.approved_hosted_role_id?{versionRoleId:row.approved_hosted_role_id}:{}),approvedRoles:grants.results.map(g=>g.hosted_revision_id)};
 const hash=await workPolicyCommandHash(DEFAULT_PROVIDER,source,pg);
 // The community row and first managed fence commit together. An unknown bind
 // must never leave an unclassified legacy row readable through link preview.
 await upsertCard(env.DB,role,0,{status:'unshared',preserveExisting:true,additionalWrites:cardId=>[
  env.DB.prepare(`INSERT OR IGNORE INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id,sync_state,sync_operation_id)
   SELECT ?,'${DEFAULT_PROVIDER}',?,?,0,?,?,'changing',?
   WHERE NOT EXISTS(SELECT 1 FROM author_card_deletions WHERE member_id=? AND source_role_id=? AND state<>'rejected')
   AND (?='private' OR ${NOT_ENTERED})`)
   .bind(work.id,source,command.targetAccess,restriction,row?.approved_hosted_role_id??null,providerOperation,member.id,source,command.targetAccess,source),
  env.DB.prepare(`INSERT OR IGNORE INTO author_visibility_operations(member_id,operation_id,source_role_id,work_id,provider_operation_id,intent,command,state,created_at,updated_at) SELECT ?,?,?,?,?,?,?,'pending',?,? WHERE EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND epoch=0 AND sync_operation_id=?)`).bind(member.id,command.operationId,source,work.id,providerOperation,intent,JSON.stringify(pg),now,now,work.id,providerOperation),
  env.DB.prepare(`INSERT OR IGNORE INTO visibility_operations(work_id,operation_id,root_operation_id,command,intent_hash,state,updated_at) SELECT work_id,provider_operation_id,provider_operation_id,command,?,'intent',? FROM author_visibility_operations WHERE member_id=? AND operation_id=? AND intent=? AND state='pending'`).bind(hash,now,member.id,command.operationId,intent),
  env.DB.prepare(`UPDATE cards SET rating='R' WHERE id=? AND approved_version_id IS NULL AND EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND sync_operation_id=?)`).bind(cardId,work.id,providerOperation),
 ]});
}

// Only this source's unchanged, still-owned fence can complete. Historical PG
// receipts are never permission to overwrite a newer epoch or another command.
async function finalize(env:Env,op:AuthorOperation,command:WorkPolicyCommand,receipt:WorkPolicyReceipt):Promise<void>{
 const p=await managedWork(env.DB,DEFAULT_PROVIDER,op.source_role_id);
 if(!p||p.work_id!==op.work_id||p.sync_state!=='changing'||p.sync_operation_id!==op.provider_operation_id)throw new HttpError(409,'visibility_operation_conflict');
 const current=await workPolicyGateway.state(env,DEFAULT_PROVIDER,op.source_role_id);
 if(!current||current.epoch<receipt.epoch||current.epoch<p.epoch)throw new HttpError(503,'visibility_sync_pending');
 const exact=current.workId===op.work_id&&current.epoch===receipt.epoch&&current.access===receipt.access&&current.restriction===receipt.restriction;
 const deletion=command.action==='bind'&&p.epoch===0?await deletionOf(env,op.member_id,op.source_role_id):null;
 const deleted=deletion?.state==='confirmed'||deletion?.state==='complete';
 if(deleted){
  // The local deletion receipt authorizes only a private projection. A fresh
  // issuer read must still identify this exact work before retiring the bind.
  if(env.WORK_LEGACY_BIND_RECOVERY_ENABLED!=='true'||current.workId!==op.work_id||current.state!=='complete'||current.access!=='private')throw new HttpError(503,'visibility_sync_pending');
 }else if(!exact)throw new HttpError(409,'visibility_operation_conflict');
 const card=await getCard(env.DB,op.source_role_id,DEFAULT_PROVIDER);if(!card)throw new HttpError(503,'visibility_sync_pending');
 const now=Date.now();
 const [pendingSub,queuedSeal]=await Promise.all([
  env.DB.prepare(`SELECT s.id,v.version_id FROM review_submissions s INDEXED BY idx_submissions_card
   LEFT JOIN hosting_versions v ON v.submission_id=s.id
   WHERE s.card_id=? AND s.status='pending' AND s.reopen_of IS NULL AND s.flip_of IS NULL
   ORDER BY s.submitted_at DESC,s.rowid DESC LIMIT 1`).bind(card.id).first<{id:string;version_id:string|null}>(),
  env.DB.prepare(`SELECT version_id FROM hosting_seal_jobs WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id=? AND state='queued'
   ORDER BY created_at DESC LIMIT 1`).bind(op.source_role_id).first<{version_id:string}>(),
 ]);
 const guard="EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND sync_operation_id=? AND sync_state='changing' AND moderation_revision=confirmed_moderation_revision)";
 const confirmed="EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND epoch=? AND access=? AND restriction=? AND sync_state='complete' AND sync_operation_id IS NULL AND moderation_revision=confirmed_moderation_revision)";
 const status=current.access==='public'?'approved':'unshared';
 const writes:D1PreparedStatement[]=[
  // 審核員發起的重新審核不隨作者的操作結束（作者改成私密再公開不能讓重審消失）
  env.DB.prepare(`UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL,claim_generation='',decided_at=?
   WHERE card_id=? AND status='pending' AND reopen_of IS NULL AND flip_of IS NULL AND ${guard}`).bind(now,card.id,op.work_id,op.provider_operation_id),
 ];
 const auditOpId=command.action==='cancel'?op.operation_id:crypto.randomUUID();
 if(pendingSub){
  writes.push(auditStmtIfChanged(env.DB,{
   subjectKind:'review_submission',
   subjectId:pendingSub.id,
   actorMemberId:op.member_id,
   actorKind:'human',
   action:'author_withdraw',
   before:{status:'pending',cardId:Number(card.id)},
   after:{status:'superseded',cardId:Number(card.id),sourceRoleId:op.source_role_id,versionId:pendingSub.version_id,access:current.access},
   operationId:auditOpId,
   now,
  }));
 }
 writes.push(
  env.DB.prepare(`DELETE FROM review_snapshots WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=? AND status='superseded') AND ${guard}`).bind(card.id,op.work_id,op.provider_operation_id),
  env.DB.prepare(`UPDATE work_publication_permits SET state='cancelled' WHERE state='prepared' AND version_id IN(SELECT version_id FROM hosting_versions WHERE work_id=? AND state IN ('preparing','cancelling','failed','superseded')) AND ${guard}`).bind(op.work_id,op.work_id,op.provider_operation_id),
 );
 const managedIdx=writes.length;
 writes.push(
  // The database publication guard requires this projection before a retained
  // unshared card may become approved. Both writes remain in one D1 transaction.
  env.DB.prepare(`UPDATE managed_work_access SET access=?,epoch=?,restriction=?,sync_state='complete',sync_operation_id=NULL
   WHERE work_id=? AND sync_operation_id=? AND sync_state='changing' AND epoch=?
   AND moderation_revision=confirmed_moderation_revision`).bind(current.access,current.epoch,current.restriction,op.work_id,op.provider_operation_id,p.epoch),
 );
 const cardIdx=writes.length;
 writes.push(env.DB.prepare(`UPDATE cards SET status=? WHERE id=? AND ${confirmed}`).bind(status,card.id,op.work_id,current.epoch,current.access,current.restriction));
 const authorOpIdx=writes.length;
 writes.push(env.DB.prepare(`UPDATE author_visibility_operations SET state='complete',updated_at=? WHERE member_id=? AND operation_id=? AND state='pending' AND EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND epoch=? AND sync_state='complete' AND sync_operation_id IS NULL)`).bind(now,op.member_id,op.operation_id,op.work_id,current.epoch));
 writes.push(env.DB.prepare(`UPDATE hosting_seal_jobs SET state='superseded',draft_role_json='{}',fandom_json='{}',updated_at=? WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id=? AND state='queued' AND ${confirmed}`).bind(now,op.source_role_id,op.work_id,current.epoch,current.access,current.restriction));
 if(!pendingSub&&queuedSeal){
  writes.push(auditStmtIfChanged(env.DB,{
   subjectKind:'review_submission',
   subjectId:`seal:${queuedSeal.version_id}`,
   actorMemberId:op.member_id,
   actorKind:'human',
   action:'author_withdraw',
   before:{status:'pending',cardId:Number(card.id)},
   after:{status:'superseded',cardId:Number(card.id),sourceRoleId:op.source_role_id,versionId:queuedSeal.version_id,access:current.access},
   operationId:auditOpId,
   now,
  }));
 }
 writes.push(env.DB.prepare(`UPDATE hosting_versions SET state='superseded' WHERE work_id=? AND submission_id IS NULL AND state IN ('preparing','cancelling','failed') AND ${confirmed}`).bind(op.work_id,op.work_id,current.epoch,current.access,current.restriction));
 const results=await env.DB.batch(writes);if(!results[managedIdx].meta.changes||!results[cardIdx].meta.changes||!results[authorOpIdx].meta.changes)throw new HttpError(409,'visibility_operation_conflict');
 resetQueueCountsMemo();
 await bumpOp(env.DB,'work_access',command.action,'success');
}
async function authorConflict(env:Env,op:AuthorOperation):Promise<'conflict'>{
 await env.DB.prepare("UPDATE author_visibility_operations SET state='conflict',updated_at=? WHERE member_id=? AND operation_id=? AND state='pending'").bind(Date.now(),op.member_id,op.operation_id).run();
 return 'conflict';
}
async function completedAuthorVisibility(env: Env, op: AuthorOperation, token?: string): Promise<'complete' | 'pending'> {
 const command = JSON.parse(op.command) as WorkPolicyCommand;
 if (command.action !== 'restore') return 'complete';
 // Keep polling the same operation after the visibility write, including if
 // another request finalized it before this request reached the write fence.
 try {
  const card = await getCard(env.DB, op.source_role_id, DEFAULT_PROVIDER);
  if (card?.status !== 'approved' || card.public_blocked) return 'complete';
  const projected = await projectCurrentWorkshopState(env, DEFAULT_PROVIDER, String(card.id), op.source_role_id, token);
  return projected ? 'complete' : 'pending';
 } catch {
  return 'pending';
 }
}

// A publication refusal commits no Provider mutation. Clear only the original fence
// after fresh owner authority and an absent operation receipt prove its old CAS.
async function settlePublicationRefusal(env:Env,op:AuthorOperation,command:WorkPolicyCommand,token?:string):Promise<AuthorOperation['state']>{
 if(!token)return 'pending';
 const policy=await managedWork(env.DB,DEFAULT_PROVIDER,op.source_role_id);
 if(!policy||policy.sync_state!=='changing'||policy.sync_operation_id!==op.provider_operation_id
  ||policy.epoch!==command.expectedEpoch||policy.moderation_revision!==policy.confirmed_moderation_revision)return 'pending';
 let owner:WorkOwnerView,receipt:WorkPolicyReceipt|null;
 try{
  [owner,receipt]=await Promise.all([
   workPolicyGateway.owner(env,DEFAULT_PROVIDER,op.source_role_id,token,true),
   workPolicyGateway.operation(env,DEFAULT_PROVIDER,op.source_role_id,op.work_id,op.provider_operation_id),
  ]);
 }catch{return 'pending';}
 if(receipt||!owner.managed||owner.workId!==op.work_id||owner.epoch!==command.expectedEpoch
  ||!command.expectedOwnerRevision||owner.policyRevision!==command.expectedOwnerRevision
  ||owner.access!==policy.access||owner.restriction!==policy.restriction
  ||owner.approvedRoleId!==(policy.approved_role_id??''))return 'pending';
 const sameFence="work_id=? AND source_role_id=? AND epoch=? AND sync_operation_id=? AND sync_state='changing' AND moderation_revision=? AND confirmed_moderation_revision=? AND access=? AND restriction=? AND approved_role_id IS ?";
 const args=[op.work_id,op.source_role_id,policy.epoch,op.provider_operation_id,policy.moderation_revision,policy.confirmed_moderation_revision,policy.access,policy.restriction,policy.approved_role_id];
 const refused="EXISTS(SELECT 1 FROM visibility_operations WHERE work_id=? AND operation_id=? AND state='conflict' AND json_extract(receipt,'$.error') IN ('cover_required','publication_fields_required'))";
 const results=await env.DB.batch([
  env.DB.prepare(`UPDATE author_visibility_operations SET state='conflict',updated_at=? WHERE member_id=? AND operation_id=? AND state='pending' AND EXISTS(SELECT 1 FROM managed_work_access WHERE ${sameFence}) AND ${refused}`)
   .bind(Date.now(),op.member_id,op.operation_id,...args,op.work_id,op.provider_operation_id),
  env.DB.prepare(`UPDATE managed_work_access SET sync_state='complete',sync_operation_id=NULL WHERE ${sameFence} AND EXISTS(SELECT 1 FROM author_visibility_operations WHERE member_id=? AND operation_id=? AND state='conflict') AND ${refused}`)
   .bind(...args,op.member_id,op.operation_id,op.work_id,op.provider_operation_id),
 ]);
 return results[1].meta.changes?'conflict':'pending';
}
async function authorConflictResult(env:Env,op:AuthorOperation):Promise<{error:string;detail?:Record<string,unknown>}>{
 const row=await env.DB.prepare("SELECT receipt FROM visibility_operations WHERE work_id=? AND operation_id=? AND state='conflict'").bind(op.work_id,op.provider_operation_id).first<{receipt:string|null}>();
 const refusal=JSON.parse(row?.receipt??'{}') as {error?:string;detail?:unknown};
 if(!isPublicationRefusal(refusal.error))return {error:'visibility_operation_conflict'};
 return {error:refusal.error!,detail:publicationRefusalDetail(refusal.detail)};
}
export async function recoverAuthorVisibility(env:Env,op:AuthorOperation,token?:string,options:{allowTransmit?:boolean;onMissingCancelReceipt?:()=>void}={}):Promise<AuthorOperation['state']>{
 await assertNormalMember(env.DB,op.member_id);
 const latest=await findOperation(env,op.member_id,op.operation_id);if(!latest)throw new HttpError(404,'card_not_found');
 if (latest.state === 'complete') return completedAuthorVisibility(env, latest, token);
 if (latest.state !== 'pending') return latest.state;
 const fence=await managedWork(env.DB,DEFAULT_PROVIDER,op.source_role_id);
 if(fence?.sync_operation_id!==op.provider_operation_id||fence.sync_state!=='changing'){
  const again=await findOperation(env,op.member_id,op.operation_id);
  if(again?.state==='complete')return completedAuthorVisibility(env,again,token);
  await env.DB.batch([
   env.DB.prepare("UPDATE author_visibility_operations SET state='conflict',updated_at=? WHERE member_id=? AND operation_id=? AND state='pending'").bind(Date.now(),op.member_id,op.operation_id),
   env.DB.prepare("UPDATE visibility_operations SET state='conflict',updated_at=? WHERE work_id=? AND operation_id=? AND state IN ('intent','pending')").bind(Date.now(),op.work_id,op.provider_operation_id),
  ]);return 'conflict';
 }
 const command=JSON.parse(op.command) as WorkPolicyCommand;
 // An explicit Provider CAS refusal is terminal even if the process stopped
 // after persisting the lower-level refusal and before updating this aggregate.
 const intent=await env.DB.prepare("SELECT state,receipt,json_extract(receipt,'$.error') AS error FROM visibility_operations WHERE work_id=? AND operation_id=?").bind(op.work_id,op.provider_operation_id).first<{state:string;receipt:string|null;error:string|null}>();
 if(intent?.state==='conflict')return isPublicationRefusal(intent.error)?settlePublicationRefusal(env,op,command,token):authorConflict(env,op);
 let receipt:WorkPolicyReceipt|null;
 try{
  if(intent?.state==='complete'){
   if(!intent.receipt)return 'pending';
   receipt=parseWorkPolicyReceipt(intent.receipt,op.source_role_id,op.work_id,op.provider_operation_id);
  }else{
   receipt=await workPolicyGateway.operation(env,DEFAULT_PROVIDER,op.source_role_id,op.work_id,op.provider_operation_id);
   if(!receipt){
    if(!token||options.allowTransmit===false){
     // Status reads can surface an explicit author retry without transmitting or storing a bearer.
     if(token&&command.action==='cancel'&&(intent?.state==='intent'||intent?.state==='pending')
      &&fence.moderation_revision===fence.confirmed_moderation_revision)options.onMissingCancelReceipt?.();
     return 'pending';
    }
    receipt=await runWorkPolicyOperation(env,DEFAULT_PROVIDER,op.source_role_id,command,token);
   }
  }
 }catch(error){
  if(error instanceof HttpError&&error.status===422&&isPublicationRefusal(error.message))return settlePublicationRefusal(env,op,command,token);
  if(error instanceof HttpError&&error.status===409)return authorConflict(env,op);
  throw error;
 }
 if(receipt.state!=='complete')return 'pending';
 if(intent?.state!=='complete')await env.DB.prepare("UPDATE visibility_operations SET state='complete',receipt=?,updated_at=? WHERE work_id=? AND operation_id=?").bind(JSON.stringify(receipt),Date.now(),op.work_id,op.provider_operation_id).run();
 try {
  await finalize(env, op, command, receipt);
 }
 catch(error){
  const again=await findOperation(env,op.member_id,op.operation_id);
  if(again?.state==='complete')return completedAuthorVisibility(env,again,token);
  if(error instanceof HttpError&&error.status===409)return authorConflict(env,op);
  throw error;
 }
 return completedAuthorVisibility(env,op,token);
}

// Shared managed-work cancel_review execution used by both the visibility endpoint
// and the dedicated author submission withdrawal endpoint.
export async function findManagedCancelOperation(env:Env,memberId:string,operationId:string):Promise<AuthorOperation|null>{
 return findOperation(env,memberId,operationId);
}

export async function cancelManagedPendingSubmission(
 env:Env,
 input:{member:{id:string;externalId:number};source:string;token:string;row:CardRow|null;operationId:string},
):Promise<{state:AuthorOperation['state'];operationId:string;access?:string;effectiveAccess?:string}>{
 const {member,source,token,row,operationId}=input;
 let op=await findOperation(env,member.id,operationId);
 if(op){
  if(op.source_role_id!==source)throw new HttpError(409,'visibility_operation_conflict');
  const parsed=JSON.parse(op.intent) as {action?:string};
  if(parsed.action!=='cancel_review')throw new HttpError(409,'visibility_operation_conflict');
  await workPolicyGateway.owner(env,DEFAULT_PROVIDER,source,token,true);
 }else{
  const view=await readOwnerVisibility(env,source,token,row,true);
  if(view.workVisibility.syncState!=='complete'){
   // Resume an already-admitted pending cancel_review on this work instead of failing closed.
   const existingCancel=await env.DB.prepare(`SELECT a.* FROM managed_work_access w JOIN author_visibility_operations a
    ON a.work_id=w.work_id AND a.provider_operation_id=w.sync_operation_id
    WHERE w.provider='${DEFAULT_PROVIDER}' AND w.source_role_id=? AND w.sync_state='changing'
     AND a.member_id=? AND a.state='pending' AND json_extract(a.intent,'$.action')='cancel_review'
    LIMIT 1`).bind(source,member.id).first<AuthorOperation>();
   if(existingCancel)op=existingCancel;
   else throw new HttpError(503,'visibility_sync_pending');
  }else{
   if(view.workVisibility.restriction==='takedown')throw new HttpError(409,'visibility_restricted');
   if(!view.workVisibility.actions.includes('cancel_review'))throw new HttpError(409,'no_pending_submission');
   const p=await managedWork(env.DB,DEFAULT_PROVIDER,source);
   if(!p||!row)throw new HttpError(503,'visibility_sync_pending');
   const command:AuthorCommand={
    operationId,
    action:'cancel_review',
    expectedPolicyRevision:view.workVisibility.policyRevision,
    expectedApprovalRevision:view.workVisibility.approvalRevision,
   };
   const intent=JSON.stringify(command);
   const pending=await env.DB.prepare("SELECT g.operation_id FROM work_publication_permits g JOIN hosting_versions v ON v.version_id=g.version_id JOIN review_submissions s ON s.id=v.submission_id WHERE v.work_id=? AND s.status='pending' AND s.reopen_of IS NULL AND s.flip_of IS NULL AND g.state IN ('prepared','published') ORDER BY v.created_at DESC LIMIT 1").bind(p.work_id).first<{operation_id:string}>();
   const providerOperation=await policyOperationId('author:'+member.id+':'+command.operationId);
   const pg:WorkPolicyCommand={workId:p.work_id,operationId:providerOperation,expectedEpoch:view.provider.epoch,expectedOwnerRevision:view.provider.policyRevision,action:'cancel',...(pending?{permitId:pending.operation_id}:{})};
   const now=Date.now(),hash=await workPolicyCommandHash(DEFAULT_PROVIDER,source,pg);
   await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO author_visibility_operations(member_id,operation_id,source_role_id,work_id,provider_operation_id,intent,command,state,created_at,updated_at)
     SELECT ?,?,?,?,?,?,?,'pending',?,? WHERE EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND epoch=? AND sync_state='complete' AND moderation_revision=confirmed_moderation_revision)
     AND NOT EXISTS(SELECT 1 FROM author_card_deletions WHERE member_id=? AND source_role_id=? AND state<>'rejected')`)
     .bind(member.id,command.operationId,source,p.work_id,providerOperation,intent,JSON.stringify(pg),now,now,p.work_id,p.epoch,member.id,source),
    env.DB.prepare(`INSERT OR IGNORE INTO visibility_operations(work_id,operation_id,root_operation_id,command,intent_hash,state,updated_at) SELECT work_id,provider_operation_id,provider_operation_id,command,?,'intent',? FROM author_visibility_operations WHERE member_id=? AND operation_id=? AND intent=? AND state='pending'`).bind(hash,now,member.id,command.operationId,intent),
    env.DB.prepare(`UPDATE managed_work_access SET sync_state='changing',sync_operation_id=? WHERE work_id=? AND epoch=? AND sync_state='complete' AND moderation_revision=confirmed_moderation_revision AND EXISTS(SELECT 1 FROM author_visibility_operations WHERE member_id=? AND operation_id=? AND intent=? AND state='pending')`).bind(providerOperation,p.work_id,p.epoch,member.id,command.operationId,intent),
   ]);
   op=await findOperation(env,member.id,command.operationId);
   if(!op||op.intent!==intent)throw new HttpError(409,'visibility_operation_conflict');
  }
 }
 let state=op.state;
 try{state=await recoverAuthorVisibility(env,op,token);}catch(error){if(error instanceof HttpError&&error.status===409)throw error;state='pending';}
 if(state!=='complete')return {state,operationId:op.operation_id};
 const latest=await readOwnerVisibility(env,source,token,await getCard(env.DB,source,DEFAULT_PROVIDER));
 return {state:'complete',operationId:op.operation_id,access:latest.workVisibility.access,effectiveAccess:latest.workVisibility.effectiveAccess};
}

export const workSharingCommandRoutes=new Hono<{Bindings:Env}>();
workSharingCommandRoutes.post('/v1/me/cards/:id/visibility',bodyLimit({maxSize:4096}),async c=>{
 c.header('Cache-Control','private, no-store');const member=await requireMember(c);
 if(c.env.WORK_SHARING_ENABLED!=='true')throw new HttpError(409,'visibility_disabled');
 if(member.provider!==DEFAULT_PROVIDER)throw new HttpError(404,'card_not_found');
 const command=parseCommand(await c.req.json().catch(()=>null));const intent=JSON.stringify(command);
 const owned=await ownerCardSource(c.env,c.req.param('id'));const {source}=owned;let row=owned.row;const token=c.req.header('Authorization')!.replace(/^Bearer\s+/i,'');
 let op=await findOperation(c.env,member.id,command.operationId);
 if(op&&(op.source_role_id!==source||op.intent!==intent))throw new HttpError(409,'visibility_operation_conflict');
 if(op)await workPolicyGateway.owner(c.env,DEFAULT_PROVIDER,source,token,true);
 if(!op){
  const view=await readOwnerVisibility(c.env,source,token,row,true);
  const opens=command.action!=='cancel_review'&&command.targetAccess!=='private';
  if(opens&&await activeEntry(c.env.DB,DEFAULT_PROVIDER,source)&&!(command.targetAccess==='public'&&await eventReleased(c.env.DB,DEFAULT_PROVIDER,source,Date.now())))throw new HttpError(409,'event_entry_locked');
  if(command.action!=='cancel_review'&&command.targetAccess!=='public'&&view.workVisibility.rewardRetention){const r=view.workVisibility.rewardRetention;throw new HttpError(409,'card_reward_public_locked',undefined,{publicUntil:r.publicUntil,publicDays:r.days,requiredCredits:r.recoveryCredits});}
  if(view.workVisibility.policyRevision!==command.expectedPolicyRevision||view.workVisibility.approvalRevision!==command.expectedApprovalRevision)throw new HttpError(409,'visibility_operation_conflict');
  if(view.workVisibility.syncState!=='complete')throw new HttpError(503,'visibility_sync_pending');
  if(view.workVisibility.requiresReview&&command.action!=='cancel_review')throw new HttpError(409,'review_required');
  if(command.action==='cancel_review'&&!view.workVisibility.actions.includes('cancel_review'))throw new HttpError(409,'visibility_operation_conflict');
  if(view.workVisibility.restriction==='takedown'||(view.workVisibility.restriction==='suspended'&&command.targetAccess!=='private'))throw new HttpError(409,'visibility_restricted');
  const p=await managedWork(c.env.DB,DEFAULT_PROVIDER,source);
  if(!p){
   await enrollAuthorOperation(c.env,member,source,token,row,command,intent,view.provider);
  }else{
  if(!row){
   const role=await hostGateway.read(c.env,token,source,DEFAULT_PROVIDER);
   if(role.roleId!==source||role.authorNumId!==Number(member.externalId))throw new HttpError(403,'not_the_author');
   await registerPrivateDraft(c.env.DB,role,true);
   row=await getCard(c.env.DB,source,DEFAULT_PROVIDER);if(!row)throw new HttpError(503,'visibility_sync_pending');
  }
  const action:WorkPolicyCommand['action']=command.action==='cancel_review'?'cancel':command.targetAccess==='public'?'restore':command.targetAccess!;
  if((view.workVisibility.restriction==='suspended'&&action!=='private')||(action==='restore'&&view.workVisibility.restriction!=='none'))throw new HttpError(409,'visibility_restricted');
  if(action==='restore'&&(!view.workVisibility.restorable||!row.approved_version_id||!row.approved_hosted_role_id))throw new HttpError(409,'review_required');
  if(action==='restore'){
   const approved=await hostGateway.read(c.env,token,row.approved_hosted_role_id!,DEFAULT_PROVIDER);
   await assertPresetTag(c.env.DB,approved.tags,'restore');
   await assertPublicationCover(c.env.DB,approved.backgroundUrl||approved.avatarUrl,'restore');
   assertPublicationFields(await upstream.readForReview(c.env,token,row.approved_hosted_role_id!,DEFAULT_PROVIDER));
  }
  const pending=await c.env.DB.prepare("SELECT g.operation_id FROM work_publication_permits g JOIN hosting_versions v ON v.version_id=g.version_id JOIN review_submissions s ON s.id=v.submission_id WHERE v.work_id=? AND s.status='pending' AND g.state IN ('prepared','published') ORDER BY v.created_at DESC LIMIT 1").bind(p.work_id).first<{operation_id:string}>();
  const providerOperation=await policyOperationId('author:'+member.id+':'+command.operationId);
  const pg:WorkPolicyCommand={workId:p.work_id,operationId:providerOperation,expectedEpoch:view.provider.epoch,expectedOwnerRevision:view.provider.policyRevision,action,...(pending?{permitId:pending.operation_id}:{})};
  const now=Date.now(),hash=await workPolicyCommandHash(DEFAULT_PROVIDER,source,pg);
  await c.env.DB.batch([
   c.env.DB.prepare(`INSERT OR IGNORE INTO author_visibility_operations(member_id,operation_id,source_role_id,work_id,provider_operation_id,intent,command,state,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,'pending',?,? WHERE EXISTS(SELECT 1 FROM managed_work_access WHERE work_id=? AND epoch=? AND sync_state='complete' AND moderation_revision=confirmed_moderation_revision)
    AND NOT EXISTS(SELECT 1 FROM author_card_deletions WHERE member_id=? AND source_role_id=? AND state<>'rejected')
    AND (?=0 OR ${NOT_ENTERED} OR (?='public' AND ${EVENT_RELEASED}))`)
    .bind(member.id,command.operationId,source,p.work_id,providerOperation,intent,JSON.stringify(pg),now,now,p.work_id,p.epoch,member.id,source,Number(opens),source,command.targetAccess??null,DEFAULT_PROVIDER,source,now),
   c.env.DB.prepare(`INSERT OR IGNORE INTO visibility_operations(work_id,operation_id,root_operation_id,command,intent_hash,state,updated_at) SELECT work_id,provider_operation_id,provider_operation_id,command,?,'intent',? FROM author_visibility_operations WHERE member_id=? AND operation_id=? AND intent=? AND state='pending'`).bind(hash,now,member.id,command.operationId,intent),
   c.env.DB.prepare(`UPDATE managed_work_access SET sync_state='changing',sync_operation_id=? WHERE work_id=? AND epoch=? AND sync_state='complete' AND moderation_revision=confirmed_moderation_revision AND EXISTS(SELECT 1 FROM author_visibility_operations WHERE member_id=? AND operation_id=? AND intent=? AND state='pending')`).bind(providerOperation,p.work_id,p.epoch,member.id,command.operationId,intent),
  ]);
  }
  op=await findOperation(c.env,member.id,command.operationId);if(!op||op.intent!==intent)throw new HttpError(409,'visibility_operation_conflict');
 }
 let state=op.state;
 try{state=await recoverAuthorVisibility(c.env,op,token);}catch(error){if(error instanceof HttpError&&error.status===409)throw error;state='pending';}
 if(state==='pending')return c.json({operation:{operationId:op.operation_id,state}},202);
 if(state==='conflict')return c.json({...await authorConflictResult(c.env,op),operation:{operationId:op.operation_id,state}},409);
 const latest=await readOwnerVisibility(c.env,source,token,await getCard(c.env.DB,source,DEFAULT_PROVIDER));
 return c.json({workVisibility:latest.workVisibility,operation:{operationId:op.operation_id,state}},200);
});
workSharingCommandRoutes.get('/v1/me/cards/:id/visibility/operations/:operationId',async c=>{
 c.header('Cache-Control','private, no-store');const member=await requireMember(c);
 const {source,row}=await ownerCardSource(c.env,c.req.param('id'));const token=c.req.header('Authorization')!.replace(/^Bearer\s+/i,'');
 await workPolicyGateway.owner(c.env,DEFAULT_PROVIDER,source,token);
 const op=await findOperation(c.env,member.id,c.req.param('operationId'));if(!op||op.source_role_id!==source)throw new HttpError(404,'visibility_operation_not_found');
 let state=op.state,retryable=false;
 try{state=await recoverAuthorVisibility(c.env,op,token,{allowTransmit:false,onMissingCancelReceipt:()=>{retryable=true;}});}catch{state='pending';}
 if(state==='pending')return c.json({operation:{operationId:op.operation_id,state,...(retryable?{retryable:true}:{})}},202);
 if(state==='conflict')return c.json({...await authorConflictResult(c.env,op),operation:{operationId:op.operation_id,state}},409);
 const latest=await readOwnerVisibility(c.env,source,token,await getCard(c.env.DB,source,DEFAULT_PROVIDER));
 return c.json({workVisibility:latest.workVisibility,operation:{operationId:op.operation_id,state}},200);
});

// An accepted consent and cross-service completion state survive lost replies.
interface CardDeletion {recovery_credits:number;state:'pending'|'confirmed'|'complete'|'rejected'}
const deletionOf=(env:Env,member:string,source:string)=>env.DB.prepare('SELECT recovery_credits,state FROM author_card_deletions WHERE member_id=? AND source_role_id=?').bind(member,source).first<CardDeletion>();
workSharingCommandRoutes.get('/v1/me/cards/:id/delete',async c=>{
 c.header('Cache-Control','private, no-store');const member=await requireMember(c);
 if(member.provider!==DEFAULT_PROVIDER)throw new HttpError(404,'card_not_found');
 const {source,row}=await ownerCardSource(c.env,c.req.param('id'));
 if(row&&row.author_num_id!==Number(member.externalId))throw new HttpError(403,'not_the_author');
 const pending=await deletionOf(c.env,member.id,source);
 return c.json({deletion:pending&&pending.state!=='rejected'?{sourceRoleId:source,rewardRecoveryCredits:pending.recovery_credits,state:pending.state}:null});
});
workSharingCommandRoutes.post('/v1/me/cards/:id/delete',bodyLimit({maxSize:1024}),async c=>{
 c.header('Cache-Control','private, no-store');const member=await requireMember(c);
 if(member.provider!==DEFAULT_PROVIDER)throw new HttpError(404,'card_not_found');
 const body=await c.req.json().catch(()=>null) as {rewardRecoveryCredits?:unknown}|null;
 const credits=body?.rewardRecoveryCredits??0;if(typeof credits!=='number'||!Number.isSafeInteger(credits)||credits<0)throw new HttpError(400,'invalid_request');
 const {source,row}=await ownerCardSource(c.env,c.req.param('id'));
 if(row&&row.author_num_id!==Number(member.externalId))throw new HttpError(403,'not_the_author');
 const token=c.req.header('Authorization')!.replace(/^Bearer\s+/i,'');
 let pending=await deletionOf(c.env,member.id,source);
 if(!pending||pending.state==='rejected'){
  await workPolicyGateway.owner(c.env,DEFAULT_PROVIDER,source,token,true);
  // Only a live fence competes with deletion. A superseded author operation
  // can still have a pending ledger row after the fence has moved on.
  await c.env.DB.prepare(`INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at)
   SELECT ?,?,?,'pending',?
   WHERE NOT EXISTS(SELECT 1 FROM managed_work_access WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id=? AND sync_state='changing')
   ON CONFLICT(member_id,source_role_id) DO UPDATE SET recovery_credits=excluded.recovery_credits,state='pending',updated_at=excluded.updated_at WHERE author_card_deletions.state='rejected'`)
   .bind(member.id,source,credits,Date.now(),source).run();
  pending=await deletionOf(c.env,member.id,source);
  if(!pending||pending.state==='rejected')throw new HttpError(503,'visibility_sync_pending');
 }
 if(!pending||pending.recovery_credits!==credits)throw new HttpError(409,'visibility_operation_conflict');
 if(pending.state==='complete')return c.json({message:'success'});
 if(pending.state==='pending'){
  let response:Response;
  try{response=await fetch(`${openApiBaseOf(c.env,DEFAULT_PROVIDER)}/open/v1/role/${encodeURIComponent(source)}`,{method:'DELETE',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({rewardRecoveryCredits:credits}),redirect:'manual',signal:AbortSignal.timeout(20000)});}
  catch{throw new HttpError(503,'temporarily_unavailable');}
  const result=await response.json().catch(()=>null) as Record<string,unknown>|null;
  if(response.status===409&&typeof result?.error==='string'&&['card_reward_recovery_required','card_reward_recovery_insufficient'].includes(result.error)){
   await c.env.DB.prepare("UPDATE author_card_deletions SET state='rejected',updated_at=? WHERE member_id=? AND source_role_id=? AND state='pending' AND recovery_credits=?").bind(Date.now(),member.id,source,credits).run();
   const details:Record<string,unknown>={};for(const key of ['publicUntil','publicDays','requiredCredits','availableCredits','shortfallCredits'])if(typeof result[key]==='number'||(key==='publicUntil'&&typeof result[key]==='string'))details[key]=result[key];
   throw new HttpError(409,result.error,undefined,details);
  }
  if(response.status===401)throw new HttpError(401,'missing bearer token');
  if(response.status===403)throw new HttpError(403,'not_the_author');
  if(response.status!==200||result?.message!=='success')throw new HttpError(503,'temporarily_unavailable');
  await c.env.DB.prepare("UPDATE author_card_deletions SET state='confirmed',updated_at=? WHERE member_id=? AND source_role_id=? AND state IN ('pending','rejected') AND recovery_credits=?").bind(Date.now(),member.id,source,credits).run();
 }
 const complete=c.env.DB.prepare("UPDATE author_card_deletions SET state='complete',updated_at=? WHERE member_id=? AND source_role_id=? AND state='confirmed'").bind(Date.now(),member.id,source);
 try{if(row)await finishManagedWithdrawal(c.env.DB,row.id,[complete]);else await complete.run();}catch{throw new HttpError(503,'temporarily_unavailable');}
 return c.json({message:'success'});
});
