import { assertReviewerCardVisible } from "./reviewer-card-visibility";
import {parseReviewReasons} from '../shared/review-reasons';
import {FLIP_HIDDEN} from './review';
import {sourceUpdateEligibility} from './card-update';
import {Hono} from 'hono';
import {CARD_NUMBER,getCard,type CardRow} from './cards';
import {requireMember} from './members';
import {managedWork,workPolicyGateway,type WorkAccess,type WorkOwnerView,type ManagedWork} from './work-policy';
import {type Env,HttpError} from './types';
import {refreshWorkAccess} from './work-refresh';
import {recoverCompletedFence} from './work-reconcile';
import {readLocalUpstreamPolicies,WORK_READ_BUDGET} from './work-read';
import {bumpOp} from './ops-metrics';
import {needsFirstRegistration} from './quota';
import {note,type Pending} from './analytics';
import {d1ReadFailure} from './work-read-failures';
import { DEFAULT_PROVIDER } from './providers';


export interface WorkVisibility {
 requiresReview?:boolean;moderationNote?:string;restoredPrivate?:boolean;
 nextMajorUpdateAt?:number;
 updateCooldownExempt?:boolean;
 firstRegistrationRequired?:boolean;
 rewardRetention?:{publicUntil:string;days:number;recoveryCredits:number};
 access:WorkAccess;effectiveAccess:'owner'|'link'|'public'|'denied'|'unavailable';
 review:'none'|'pending'|'rejected'|'needs_review'|'revoked';update:'none'|'pending'|'rejected';
 everPublic:boolean;revisionState:'same'|'changed'|'unknown';restorable:boolean;
 restoreReason:'none'|'no_approval'|'content_changed'|'revision_unknown'|'restricted'|'unavailable';draftChanged:boolean;
 restriction:'none'|'delisted'|'suspended'|'takedown';reviewNote?:string;restrictionNote?:string;
 /** 審卡 V2：最近一張是駁回時的理由代碼與單號（作者結果頁）；最近一張在審時的送審時間 */
 reviewReasons?:string[];reviewId?:string;reviewSince?:number;
 /** 最近一張通過時附的改進建議代碼 */
 reviewSuggestions?:string[];
 policyRevision:string;approvalRevision:string;
 actions:('set_private'|'set_unlisted'|'restore_public'|'submit_review'|'submit_update'|'cancel_review')[];
 syncState:'complete'|'changing'|'unavailable';
}
type ReviewRow={permit_epoch?:number;id:string;kind:string;status:string;note:string;submitted_at:number;decided_at:number|null;reject_reasons?:string|null;approve_suggestions?:string|null};
type QueuedSealRow={source_role_id:string;version_id:string;expected_epoch:number;created_at:number};
function mergeQueuedSeal(review:ReviewRow|null,queued:QueuedSealRow|null|undefined,row:CardRow|null):ReviewRow|null{
 if(!queued)return review;
 if(review&&review.status==='pending'&&review.submitted_at>queued.created_at)return review;
 return {
  id:`seal:${queued.version_id}`,
  kind:row?.approved_version_id?'re':'first',
  status:'pending',
  note:'',
  submitted_at:queued.created_at,
  decided_at:null,
  permit_epoch:queued.expected_epoch,
 };
}
const permitEpoch = `(SELECT g.epoch FROM hosting_versions v JOIN work_publication_permits g ON g.version_id=v.version_id
 WHERE v.submission_id=s.id) AS permit_epoch`;
// Both legacy submission IDs and versions tied to this source count.
const OWNER_REVIEW_MATCHES = `WITH matching(row_id) AS (
 SELECT s.rowid FROM review_submissions s WHERE s.provider='${DEFAULT_PROVIDER}' AND s.source_role_id=?1
 UNION
 SELECT s.rowid FROM hosting_versions v
 CROSS JOIN review_submissions s ON s.id=v.submission_id AND s.provider='${DEFAULT_PROVIDER}'
 WHERE v.provider='${DEFAULT_PROVIDER}' AND v.source_role_id=?1 AND v.submission_id IS NOT NULL
)`;
async function revision(value:unknown):Promise<string>{
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
 return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
}
export async function ownerCardSource(env:Env,id:string):Promise<{source:string;row:CardRow|null}>{
 const row=await getCard(env.DB,id,DEFAULT_PROVIDER);
 if(row)return {source:row.source_role_id,row};
 if(CARD_NUMBER.test(id)){
  const number=await env.DB.prepare(`SELECT source_role_id FROM card_numbers WHERE num=? AND provider='${DEFAULT_PROVIDER}'`).bind(Number(id)).first<{source_role_id:string}>();
  if(!number)throw new HttpError(404,'card_not_found');return {source:number.source_role_id,row:null};
 }
 return {source:id,row:null};
}
type OwnerRestrictionReasons = { suspension: string | null; other: string | null };
// 介紹頁展示開關不影響作品處置理由。
const ownerRestrictionReasons = `WITH requested(source) AS MATERIALIZED (SELECT value FROM json_each(?))
 SELECT requested.source AS source_role_id,
 (SELECT k.reason FROM moderation_cases k WHERE k.provider='${DEFAULT_PROVIDER}' AND k.source_role_id=requested.source
  AND k.action='suspend' AND k.status IN ('pending','disputed','confirmed') ORDER BY k.created_at DESC,k.rowid DESC LIMIT 1) AS suspension,
 (SELECT e.reason FROM moderation_events e WHERE e.provider='${DEFAULT_PROVIDER}' AND e.source_role_id=requested.source AND e.action<>'landing'
  ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1) AS other
 FROM requested`;

export async function readOwnerVisibility(env:Env,source:string,token:string,row:CardRow|null,requireWrite=false):Promise<{workVisibility:WorkVisibility;provider:WorkOwnerView}>{
 await assertReviewerCardVisible(env.DB,DEFAULT_PROVIDER,source);
 let provider=await workPolicyGateway.owner(env,DEFAULT_PROVIDER,source,token,requireWrite);
 let local=await managedWork(env.DB,DEFAULT_PROVIDER,source);
 if(local&&(!provider.managed||provider.workId!==local.work_id))throw new HttpError(503,'visibility_provider_unavailable');
 if(local?.sync_state==='changing'&&await recoverCompletedFence(env,DEFAULT_PROVIDER,source)){
  provider=await workPolicyGateway.owner(env,DEFAULT_PROVIDER,source,token,requireWrite);
  local=await managedWork(env.DB,DEFAULT_PROVIDER,source);row=await getCard(env.DB,source,DEFAULT_PROVIDER);
  if(local&&(!provider.managed||provider.workId!==local.work_id))throw new HttpError(503,'visibility_provider_unavailable');
 }
 if(savedEpochAdvanced(provider,local)){
  await refreshWorkAccess(env,1,[],[local!.work_id]);
  // A save or command may race the issuer read. Re-read current authority and
  // local facts; a remaining mismatch still fails closed in the projection.
  provider=await workPolicyGateway.owner(env,DEFAULT_PROVIDER,source,token,requireWrite);
  local=await managedWork(env.DB,DEFAULT_PROVIDER,source);row=await getCard(env.DB,source,DEFAULT_PROVIDER);
  if(local&&(!provider.managed||provider.workId!==local.work_id))throw new HttpError(503,'visibility_provider_unavailable');
 }
 const [reviews,queuedSeal,history,moderation,firstRegistrationRequired]=await Promise.all([
  env.DB.prepare(`${OWNER_REVIEW_MATCHES}
    SELECT s.id,s.kind,s.status,s.note,s.submitted_at,s.decided_at,s.reject_reasons,s.approve_suggestions,${permitEpoch}
    FROM matching m CROSS JOIN review_submissions s ON s.rowid=m.row_id
    WHERE NOT ${FLIP_HIDDEN('s')} ORDER BY s.submitted_at DESC,s.rowid DESC LIMIT 1`).bind(source).first<ReviewRow>(),
  env.DB.prepare(`SELECT source_role_id,version_id,expected_epoch,created_at FROM hosting_seal_jobs
    WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id=? AND state='queued'
    ORDER BY created_at DESC LIMIT 1`).bind(source).first<QueuedSealRow>(),
  env.DB.prepare(`${OWNER_REVIEW_MATCHES}
    SELECT EXISTS(SELECT 1 FROM matching m CROSS JOIN review_submissions s ON s.rowid=m.row_id
      WHERE s.status='approved') AS ever_public`).bind(source).first<{ever_public:number}>(),
  env.DB.prepare(ownerRestrictionReasons).bind(JSON.stringify([source])).first<OwnerRestrictionReasons>(),
  needsFirstRegistration(env.DB,DEFAULT_PROVIDER,source),
 ]);
 const effectiveReview=mergeQueuedSeal(reviews,queuedSeal,row);
 const times=await sourceUpdateEligibility(env.DB,[source]);
 return {workVisibility:{...await projectOwnerVisibility(provider,local,row,effectiveReview,history?.ever_public===1,moderation),firstRegistrationRequired,...(times.get(source)??{nextMajorUpdateAt:0,updateCooldownExempt:false})},provider};
}

function savedEpochAdvanced(provider:WorkOwnerView,local:ManagedWork|null):boolean{
 return !!local&&local.epoch>0&&local.sync_state==='complete'&&provider.managed&&provider.workId===local.work_id
  &&provider.epoch>local.epoch&&provider.access===local.access&&provider.restriction===local.restriction;
}

async function projectOwnerVisibility(provider:WorkOwnerView,local:ManagedWork|null,row:CardRow|null,reviews:ReviewRow|null,everPublic:boolean,moderation:OwnerRestrictionReasons|null):Promise<WorkVisibility>{
 const access:WorkAccess=provider.managed?provider.access:row?.status==='approved'?'public':provider.access==='private'?'private':'unlisted';
 const restriction=provider.providerRestriction==='takedown'?'takedown':row?.public_blocked?'suspended':row?.board_hidden?'delisted':provider.restriction;
 const syncState:WorkVisibility['syncState']=local&&(local.sync_state!=='complete'||local.epoch!==provider.epoch||local.access!==provider.access||local.restriction!==provider.restriction||local.moderation_revision!==local.confirmed_moderation_revision||provider.approvedRoleId!==(row?.approved_hosted_role_id??'')||provider.approvedRoleId!==(local.approved_role_id??''))?'changing':provider.managed&&!local?'unavailable':'complete';
 if(local?.requires_review&&(reviews?.permit_epoch??-1)<local.review_epoch_floor)reviews=null;
 const update:WorkVisibility['update']=access==='public'&&reviews&&['pending','rejected'].includes(reviews.status)?reviews.status as 'pending'|'rejected':'none';
 const requiresReview=!!(provider.requiresReview||local?.requires_review);
 const revoked=!requiresReview&&provider.managed&&everPublic&&['approval_unavailable','not_approved'].includes(provider.restoreReason);
 const review:WorkVisibility['review']=update!=='none'?'none':reviews?.status==='pending'?'pending':reviews?.status==='rejected'?'rejected':revoked?'revoked':row?.status==='needs_review'?'needs_review':'none';
 const restrictionNote=restriction==='suspended'?moderation?.suspension:moderation?.other;
 const restorable=!requiresReview&&provider.restorable&&restriction==='none'&&syncState==='complete';
 const actions:WorkVisibility['actions']=[];
 if(syncState==='complete'&&restriction!=='takedown'){
  if(!requiresReview&&!provider.rewardRetention)actions.push('set_private');
  if(!requiresReview&&restriction!=='suspended'&&!provider.rewardRetention)actions.push('set_unlisted');
  if(restriction==='none'||restriction==='delisted'){
   if(restorable)actions.push('restore_public');
   else if(!requiresReview||review!=='pending')actions.push(access==='public'?'submit_update':'submit_review');
  }
  if(review==='pending'||update==='pending')actions.push('cancel_review');
 }
 const workVisibility:WorkVisibility={access,...(requiresReview?{requiresReview:true,...(local?.moderation_reason===null?{restoredPrivate:true}:local?.moderation_reason?{moderationNote:local.moderation_reason}:{})}:{}),effectiveAccess:syncState!=='complete'?'unavailable':restriction==='suspended'||restriction==='takedown'?'denied':access==='private'?'owner':access==='unlisted'||restriction==='delisted'?'link':'public',
  ...(provider.rewardRetention?{rewardRetention:provider.rewardRetention}:{}),review,update,everPublic,revisionState:provider.revisionState,restorable,
  restoreReason:syncState!=='complete'?'unavailable':restriction!=='none'?'restricted':restorable?'none':provider.restoreReason==='content_changed'?'content_changed':provider.restoreReason==='not_approved'?'no_approval':'revision_unknown',
  draftChanged:provider.revisionState==='changed',restriction,...(reviews?.status==='rejected'&&reviews.note?{reviewNote:reviews.note}:{}),
  // 審卡 V2：駁回理由代碼與結果頁的單號；待審的送審時間（等太久時作者端多一行提示，不分是否被不受理）
  ...(reviews?.status==='rejected'?{reviewReasons:parseReviewReasons(reviews.reject_reasons),reviewId:reviews.id}:{}),
  ...(reviews?.status==='pending'?{reviewSince:reviews.submitted_at}:{}),
  // 通過並附改進建議：最近一張是通過且附了建議，作者卡片列與結果頁要用
  ...(reviews?.status==='approved'&&reviews.approve_suggestions?{reviewSuggestions:parseReviewReasons(reviews.approve_suggestions),reviewId:reviews.id}:{}),
  ...(restriction!=='none'&&restrictionNote?{restrictionNote}:{}),
  policyRevision:await revision({...(requiresReview?{requiresReview:true}:{}),rewardRetention:provider.rewardRetention??null,provider:provider.policyRevision,local:local?[local.work_id,local.provider,local.source_role_id,local.access,local.epoch,local.restriction,local.approved_role_id,local.sync_state,local.sync_operation_id,local.moderation_revision,local.confirmed_moderation_revision]:null,row:row?[row.status,row.approved_version_id,row.approved_hosted_role_id,row.board_hidden,row.public_blocked]:null,reviews:reviews?{...reviews,permit_epoch:undefined}:null,everPublic}),
  approvalRevision:await revision({provider:provider.approvalRevision,approved:row?.approved_version_id??null,role:row?.approved_hosted_role_id??null,everPublic}),actions,syncState};
 return workVisibility;
}

// Provider validates each source's actual author and read scope in one RPC.
// D1 facts are set queries rather than per-card network/database round trips.
export async function readOwnerVisibilities(env:Env,sources:string[],token:string,options:{allowUnconfirmedFirstBind?:boolean}={}):Promise<Map<string,WorkVisibility>>{
 if(new Set(sources).size!==sources.length)throw new HttpError(503,'visibility_read_budget_exceeded');
 const out=new Map<string,WorkVisibility>();
 for(let offset=0;offset<sources.length;offset+=WORK_READ_BUDGET){
  const batch=await ownerVisibilityBatch(env,sources.slice(offset,offset+WORK_READ_BUDGET),token,options.allowUnconfirmedFirstBind===true);
  for(const [source,value] of batch)out.set(source,value);
 }
 return out;
}
async function ownerVisibilityBatch(env:Env,sources:string[],token:string,allowUnconfirmedFirstBind:boolean):Promise<Map<string,WorkVisibility>>{
 let provider=await workPolicyGateway.owners(env,DEFAULT_PROVIDER,sources,token);
 const ids=JSON.stringify(sources);
 const prior=await readLocalUpstreamPolicies(env.DB,sources);
 const refresh=sources.flatMap((source,i)=>{
  const local=prior.get(source);
  if(!local)return [];
  // A refused first bind can leave the author's list fenced until maintenance.
  // Recovery still requires a terminal refusal, unmanaged authority and no receipt.
  const firstBindUnconfirmed=local.epoch===0&&local.sync_state==='changing'&&!provider[i].managed;
  return firstBindUnconfirmed||savedEpochAdvanced(provider[i],local)?[local.work_id]:[];
 });
 if(refresh.length){await refreshWorkAccess(env,refresh.length,[],refresh);provider=await workPolicyGateway.owners(env,DEFAULT_PROVIDER,sources,token);}
 // A hosting version is authoritative for the source. Seek that branch first and
 // use the submission source only when no version exists for the submission.
 const [cards,policyMap,reviews,queuedSeals,moderation]=await Promise.all([
  env.DB.prepare(`SELECT * FROM cards WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id IN(SELECT value FROM json_each(?))`).bind(ids).all<CardRow>(),
  refresh.length?readLocalUpstreamPolicies(env.DB,sources):prior,
  env.DB.prepare(`WITH requested(source) AS (SELECT value FROM json_each(?)),
   matching(source,submission_rowid) AS (
    SELECT requested.source,s.rowid FROM requested
    CROSS JOIN hosting_versions v ON v.source_role_id=requested.source AND v.submission_id IS NOT NULL
    CROSS JOIN review_submissions s ON s.id=v.submission_id AND s.provider='${DEFAULT_PROVIDER}'
    UNION ALL
    SELECT requested.source,s.rowid FROM requested
    CROSS JOIN review_submissions s ON s.provider='${DEFAULT_PROVIDER}' AND s.source_role_id=requested.source
    WHERE NOT EXISTS(SELECT 1 FROM hosting_versions v WHERE v.submission_id=s.id)
   )
   SELECT s.*,${permitEpoch} FROM (
    SELECT s.id,s.kind,s.status,s.note,s.submitted_at,s.decided_at,s.reject_reasons,s.approve_suggestions,m.source,
     ROW_NUMBER() OVER(PARTITION BY m.source ORDER BY s.submitted_at DESC,s.rowid DESC) AS n,
     MAX(CASE WHEN s.status='approved' THEN 1 ELSE 0 END) OVER(PARTITION BY m.source) AS ever_public
    FROM matching m CROSS JOIN review_submissions s ON s.rowid=m.submission_rowid
    WHERE NOT ${FLIP_HIDDEN('s')}
   ) s WHERE n=1`).bind(ids).all<ReviewRow&{source:string;ever_public:number}>(),
  env.DB.prepare(`SELECT source_role_id,version_id,expected_epoch,created_at FROM hosting_seal_jobs
   WHERE provider='${DEFAULT_PROVIDER}' AND state='queued' AND source_role_id IN(SELECT value FROM json_each(?))
   ORDER BY created_at DESC`).bind(ids).all<QueuedSealRow>(),
  env.DB.prepare(ownerRestrictionReasons).bind(ids).all<OwnerRestrictionReasons&{source_role_id:string}>(),
 ]);
 const cardMap=new Map(cards.results.map(r=>[r.source_role_id,r]));
 const queuedMap=new Map<string,QueuedSealRow>();
 for(const q of queuedSeals.results)if(!queuedMap.has(q.source_role_id))queuedMap.set(q.source_role_id,q);
 const reviewMap=new Map(reviews.results.map(r=>[r.source,r])),moderationMap=new Map(moderation.results.map(r=>[r.source_role_id,r]));
 const times=await sourceUpdateEligibility(env.DB,sources);
 const out=new Map<string,WorkVisibility>();
 let unconfirmedFirstBind=false;
 for(const [i,source] of sources.entries()){
  const p=policyMap.get(source)??null,r=provider[i],review=reviewMap.get(source)??null,card=cardMap.get(source)??null;
  const mismatched=!!p&&(!r.managed||r.workId!==p.work_id);
  // Harbor has verified the author for every item. The ordinary inventory can
  // show this draft as unavailable while its first policy is being established.
  // Visibility-filtered and individual reads still require decisive authority.
  if(mismatched&&!(allowUnconfirmedFirstBind&&p.epoch===0&&p.sync_state==='changing'&&p.sync_operation_id&&!r.managed&&r.epoch===0)){
   throw new HttpError(503,'visibility_provider_unavailable');
  }
  const effectiveReview=mergeQueuedSeal(review,queuedMap.get(source),card);
  const visibility=await projectOwnerVisibility(r,p,card,effectiveReview,review?.ever_public===1,moderationMap.get(source)??null);
  if(mismatched){
   visibility.syncState='unavailable';
   unconfirmedFirstBind=true;
  }
  out.set(source,{...visibility,...(times.get(source)??{nextMajorUpdateAt:0,updateCooldownExempt:false})});
 }
 if(unconfirmedFirstBind)await bumpOp(env.DB,'visibility_read','owner_inventory','unavailable');
 return out;
}

export const workSharingRoutes=new Hono<{Bindings:Env;Variables:{ev:Pending;summaryFailure?:'d1_overloaded'|'d1_timeout'|'d1_reset'|'d1_connection'|'other'}}>();
workSharingRoutes.get('/v1/me/cards/:id/visibility',async c=>{
 c.header('Cache-Control','private, no-store');
 try{
  const member=await requireMember(c);if(member.provider!==DEFAULT_PROVIDER)throw new HttpError(404,'card_not_found');
  const {source,row}=await ownerCardSource(c.env,c.req.param('id'));
  const token=c.req.header('Authorization')!.replace(/^Bearer\s+/i,'');
  const {workVisibility}=await readOwnerVisibility(c.env,source,token,row);
  const pendingCancellation=workVisibility.syncState==='changing' ? await c.env.DB.prepare(`
   SELECT a.operation_id AS operationId,'cancel_review' AS action,
    json_extract(a.intent,'$.expectedPolicyRevision') AS expectedPolicyRevision,
    json_extract(a.intent,'$.expectedApprovalRevision') AS expectedApprovalRevision
   FROM managed_work_access w JOIN author_visibility_operations a
    ON a.work_id=w.work_id AND a.provider_operation_id=w.sync_operation_id
   WHERE w.provider='${DEFAULT_PROVIDER}' AND w.source_role_id=? AND w.sync_state='changing'
    AND a.member_id=? AND a.state='pending' AND json_extract(a.intent,'$.action')='cancel_review'
  `).bind(source,member.id).first() : null;
  return c.json({workVisibility,...(pendingCancellation?{pendingCancellation}:{})});
 }catch(error){
  const d1Failure=d1ReadFailure(error);
  if(d1Failure!=='d1_other'){
   c.set('summaryFailure',d1Failure);
   note(c,{outcome:'unavailable',detail:`visibility_${d1Failure}`});
   return c.json({error:'temporarily_unavailable'},503,{'Cache-Control':'private, no-store','Retry-After':'2'});
  }
  if(error instanceof HttpError&&error.status===503)c.header('Retry-After','2');
  throw error;
 }
});
