import {Hono} from 'hono';
import {note,type Pending} from './analytics';
import {requireMember} from './members';
import {ownerCardSource,readOwnerVisibility} from './work-sharing';
import {bumpOp} from './ops-metrics';
import {parseReviewReasons} from '../shared/review-reasons';
import {FLIP_HIDDEN} from './review';
import {type Env,HttpError} from './types';
import { DEFAULT_PROVIDER } from './providers';
import {d1ReadFailure} from './work-read-failures';


/** Author metadata only. Never select a review snapshot, stamp, claim or private document. */
export const reviewStatusRoutes=new Hono<{Bindings:Env;Variables:{ev:Pending;summaryFailure?:'d1_overloaded'|'d1_timeout'|'d1_reset'|'d1_connection'|'other'}}>();
reviewStatusRoutes.get('/v1/me/cards/:id/review-status',async c=>{
 c.header('Cache-Control','private, no-store');
 try{
  const member=await requireMember(c);
  if(member.provider!==DEFAULT_PROVIDER)throw new HttpError(404,'card_not_found');
  const {source,row}=await ownerCardSource(c.env,c.req.param('id'));
  const token=c.req.header('Authorization')!.replace(/^Bearer\s+/i,'');
  // Same issuer owner/read-scope check as author visibility. A public card is not proof of ownership.
  const {workVisibility}=await readOwnerVisibility(c.env,source,token,row);
  const latest=row?await c.env.DB.prepare(`SELECT s.id,s.kind,s.status,s.submitted_at AS submittedAt,
   CASE WHEN s.status='rejected' THEN NULLIF(s.note,'') ELSE NULL END AS rejectionReason,
   CASE WHEN s.status='rejected' THEN s.reject_reasons ELSE NULL END AS rejectionCodes,
   v.version_id AS versionId,v.update_kind AS updateKind,
   CASE WHEN v.update_kind='minor' THEN 1 WHEN v.update_kind='major' THEN 0 ELSE NULL END AS silentUpdate
   FROM review_submissions s LEFT JOIN hosting_versions v ON v.submission_id=s.id
   LEFT JOIN works w ON w.id=v.work_id
   WHERE s.provider='${DEFAULT_PROVIDER}' AND s.card_id=? AND (s.source_role_id=? OR v.source_role_id=?) AND NOT ${FLIP_HIDDEN('s')}
    AND (v.version_id IS NULL OR (v.member_id=? AND w.member_id=?))
   ORDER BY s.submitted_at DESC,s.rowid DESC LIMIT 1`).bind(row.id,source,source,member.id,member.id).first<{
    id:string;kind:string;status:string;submittedAt:number;rejectionReason:string|null;rejectionCodes:string|null;
    versionId:string|null;updateKind:string|null;silentUpdate:number|null;
   }>():null;
  const queued=await c.env.DB.prepare(`SELECT j.version_id AS versionId,j.created_at AS submittedAt,v.update_kind AS updateKind,
   CASE WHEN v.update_kind='minor' THEN 1 WHEN v.update_kind='major' THEN 0 ELSE NULL END AS silentUpdate
   FROM hosting_seal_jobs j LEFT JOIN hosting_versions v ON v.version_id=j.version_id
   WHERE j.provider='${DEFAULT_PROVIDER}' AND j.source_role_id=? AND j.member_id=? AND j.state='queued'
   ORDER BY j.created_at DESC LIMIT 1`).bind(source,member.id).first<{versionId:string;submittedAt:number;updateKind:string|null;silentUpdate:number|null}>();
  const effectiveLatest=queued&&(!latest||queued.submittedAt>=latest.submittedAt)?{
   id:`seal:${queued.versionId}`,
   kind:row?.approved_version_id?'re':'first',
   status:'pending',
   submittedAt:queued.submittedAt,
   rejectionReason:null,
   rejectionCodes:null,
   versionId:queued.versionId,
   updateKind:queued.updateKind,
   silentUpdate:queued.silentUpdate,
  }:latest;
  const publicVersionId=row?.status==='approved'&&workVisibility.effectiveAccess==='public'?row.approved_version_id:null;
  await bumpOp(c.env.DB,'review_status','read','success');
  // rejectionReasonCodes：審卡 V2 的駁回理由代碼（新增欄位，舊用戶端照舊讀 rejectionReason）
  const {rejectionCodes,...rest}=effectiveLatest??{} as Record<string,unknown>;
  return c.json({publicVersionId:publicVersionId??null,latestSubmission:effectiveLatest?{...rest,rejectionReasonCodes:parseReviewReasons(rejectionCodes as string|null),silentUpdate:effectiveLatest.silentUpdate===null?null:effectiveLatest.silentUpdate===1}:null});
 }catch(error){
  const d1Failure=d1ReadFailure(error);
  if(d1Failure!=='d1_other'){
   c.set('summaryFailure',d1Failure);
   note(c,{outcome:'unavailable',detail:`review_status_${d1Failure}`});
   await bumpOp(c.env.DB,'review_status','read','unavailable');
   return c.json({error:'review_status_unavailable'},503,{'Cache-Control':'private, no-store','Retry-After':'2'});
  }
  if(error instanceof HttpError&&error.status===503)c.header('Retry-After','2');
  await bumpOp(c.env.DB,'review_status','read',error instanceof HttpError&&[401,403,404].includes(error.status)?'denied':'error');
  throw error;
 }
});

/** The receipt names the accepted submission, including its current state on an idempotent replay. */
export async function submissionReceipt(db:D1Database,versionId:string):Promise<{submissionId?:string;submissionStatus:string}>{
 const receipt=await db.prepare(`SELECT s.id AS submissionId,s.status AS submissionStatus
  FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id WHERE v.version_id=?`)
  .bind(versionId).first<{submissionId:string;submissionStatus:string}>();
 if(receipt)return receipt;
 const queued=await db.prepare("SELECT 1 FROM hosting_seal_jobs WHERE version_id=? AND state='queued'").bind(versionId).first();
 if(queued)return {submissionStatus:'pending'};
 throw new HttpError(503,'visibility_sync_pending');
}
