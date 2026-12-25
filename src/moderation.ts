import { REVIEWER_DELETED_LABEL } from './reviewer-card-visibility';
import { moderationV2Enabled, moderationVisibilityEnabled } from './moderation-v2';
import { delistedCardLookup, pendingProposals } from './moderation-proposals';
import { reviewerNames, UNSET_REVIEWER } from './reviewer-name';
import { moderationSettings } from '../shared/moderation-settings';
import {managedWork} from './work-policy';
import {syncManagedRestriction} from './work-fence';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { requireReviewer, requireMember, isReviewer, memberNsfw, memberByHandle, memberProfile, reviewerRole, cardAuthorMemberSql } from './members';
import { coverState, saveReviewerCover, type CoverFlags } from './cover-sensitive';
import { correctRating, floorForCard } from './rating-correction';
import { badgeCollection } from './community/badges';
import { quotaForMember, PACK_MAX } from './quota';
import { auditStmt } from './audit';
import { FLAGGED } from './comment-moderation';
import { bumpOp } from './ops-metrics';
import { pickLocale, HttpError, type Env, type Localized } from './types';
import { communityAdmin, requireCommunityAdmin } from './staff';
import { syncPermanentRemoval } from './permanent-removal';
import { resolveFandom } from './fandom';
import { buildSearchName, upstream } from './upstream';
import { staffSearch } from './moderation-search';
import { FLIP_COLUMNS, flipState, type FlipColumns } from './review-flip';
import { NOT_DECIDED, NOT_WITHDRAWING, REOPEN_PROVIDER_BLOCKED, reviewReopenTarget } from './review';
import { manualReviewHistory } from './review-manual';
import { DEFAULT_PROVIDER } from './providers';
import { dropLandingEdge, eligibleLandingIds } from './landing';


export const moderationRoutes = new Hono<{ Bindings: Env }>();
type Action = 'delist' | 'suspend' | 'restore_listing' | 'restore_public';
type StaffRole = 'reviewer' | 'manager' | 'owner';
interface CaseRow { migration_operation_id?:string|null;card_number:number;rating:string|null;public_evidence:string;id:string; provider:string; source_role_id:string; version_id:string; title:string; author_member_id:string; action:Action; reason:string; created_by:string; status:string; created_at:number; decided_at:number|null; resolution:string|null;resolved_by:string|null }
interface ManagedCard extends CoverFlags { reviewer_deleted?:number; landing_excluded?:number; fandom:string;fandom_qid:string|null;featured_at:number|null; summaries:string;background_url:string|null;search_text:string;card_number:number;id:string; provider:string; source_role_id:string; approved_version_id:string|null; reviewed_hash:string; names:string; tags:string; status:string; board_hidden:number; public_blocked:number; rating:string|null; author_member_id:string }
const cardSelect = (forDisplay: boolean) => `SELECT c.*,${forDisplay ? REVIEWER_DELETED_LABEL + ',' : ''}cn.cover_author_sensitive,cn.cover_review_sensitive,cn.cover_review_url,(SELECT num FROM card_numbers WHERE provider=c.provider AND source_role_id=c.source_role_id) AS card_number,EXISTS(SELECT 1 FROM landing_exclusions x WHERE x.card_id=c.id) AS landing_excluded,${cardAuthorMemberSql('c')} AS author_member_id FROM cards c
 LEFT JOIN card_numbers cn ON cn.num=c.id`;
const CARD = cardSelect(false);
const DISPLAY_CARD = cardSelect(true);
const reasonOf = (v:unknown) => { if(typeof v!=='string'||!v.trim()||v.length>2000)throw new HttpError(400,'moderation_reason_required');return v.trim(); };
export const operationOf = (v:unknown) => { if(typeof v!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(v))throw new HttpError(400,'invalid_arguments');return v; };
async function roleOf(db:D1Database,id:string):Promise<StaffRole>{return (await db.prepare('SELECT role FROM reviewers WHERE member_id=? AND revoked_at IS NULL').bind(id).first<{role:StaffRole}>())?.role ?? 'reviewer';}
async function manager(db:D1Database,id:string){if(await roleOf(db,id)==='reviewer')throw new HttpError(403,'moderation_manager_required');}
async function cardOf(db:D1Database,id:string,query=CARD){const row=await db.prepare(query+' WHERE c.id=?').bind(id).first<ManagedCard>();if(!row)throw new HttpError(404,'card not found');return row;}
async function caseOf(db:D1Database,id:string){const row=await db.prepare('SELECT * FROM moderation_cases WHERE id=?').bind(id).first<CaseRow>();if(!row)throw new HttpError(404,'not_found');return row;}
async function guardCard(db:D1Database,card:ManagedCard,memberId:string){
 if(card.author_member_id===memberId)throw new HttpError(403,'moderation_self_review');
 if(card.rating==='R'&&(await memberNsfw(db,memberId)).ageVerifiedAt===null)throw new HttpError(403,'age_verification_required');
}
async function guardCase(db:D1Database,row:CaseRow,memberId:string){
 if(row.rating==='R'&&(await memberNsfw(db,memberId)).ageVerifiedAt===null)throw new HttpError(403,'age_verification_required');
 if(row.author_member_id===memberId)throw new HttpError(403,'moderation_self_review');
 const card=await db.prepare(CARD+' WHERE c.provider=? AND c.source_role_id=?').bind(row.provider,row.source_role_id).first<ManagedCard>();
 if(card)await guardCard(db,card,memberId);
}
async function syncCase(env:Env,row:CaseRow){
 if(row.provider===DEFAULT_PROVIDER)await syncManagedRestriction(env,row.provider,row.source_role_id,'moderation:'+row.id+':'+row.status);
}
async function managedCase(db:D1Database,row:CaseRow){return row.provider===DEFAULT_PROVIDER&&await managedWork(db,row.provider,row.source_role_id);}
const publicCase=(r:CaseRow,memberId:string)=>({id:r.id,cardNumber:r.card_number,action:r.action,title:r.title,reason:r.reason,status:r.status,createdAt:r.created_at,decidedAt:r.decided_at,version:r.version_id,createdByMe:r.created_by===memberId,resolution:r.resolution,...(r.migration_operation_id?{migrated:true}:{})});
const projection=(r:ManagedCard,lang:string)=>({id:String(r.id),provider:r.provider,featured:r.featured_at!=null,name:pickLocale(JSON.parse(r.names) as Localized,lang),tags:JSON.parse(r.tags) as string[],fandom:r.fandom??'',fandomId:r.fandom_qid??null,status:r.status,boardHidden:!!r.board_hidden,publicBlocked:!!r.public_blocked,reviewerDeleted:!!r.reviewer_deleted,landingExcluded:!!r.landing_excluded,version:r.approved_version_id||r.reviewed_hash,rating:r.rating??null,cardNumber:r.card_number??null,...(r.status==='approved'?{coverUrl:r.background_url,...coverState(r,r.background_url)}:{})});
async function mutate<T>(run:()=>Promise<T>):Promise<T>{try{return await run();}catch(e){if(e instanceof HttpError)throw e;if(/moderation_conflict|UNIQUE constraint/.test(String(e)))throw new HttpError(409,'moderation_conflict');throw e;}}

// 只有分享活動的設定路由（五語介紹、橫幅上傳）超過 16 KB，上限在 campaign-routes.ts 自己設；聯機檢舉與房間禁言由 room-moderation-routes.ts 自帶 JSON 16 KB 上限與標頭。
const moderationBodyLimit=bodyLimit({maxSize:16000});
moderationRoutes.use('/v1/moderation/*',(c,next)=>/^\/v1\/moderation\/(campaigns(?:\/|$)|room-reports(?:\/|$)|room-text-rules$|room-alerts$|members\/[^/]+\/room-mute$)/.test(c.req.path)?next():moderationBodyLimit(c,next));
moderationRoutes.use('/v1/moderation/*',async(c,next)=>{
 c.header('Cache-Control','private, no-store');
 await next();
 // 留言審核、分享活動、工坊、投訴、聯機檢舉與新制提案各有自己的計數。
 if(/^\/v1\/moderation\/(comment|settings$|members\/[^/]+\/(?:comment|room)-mute$|campaign|workshop|card-reports|room-reports(?:\/|$)|room-text-rules$|room-alerts$|proposals(?:\/|$))/.test(c.req.path))return;
 const op=c.req.path.endsWith('/vote')?'vote':c.req.path.endsWith('/resolve')?'resolve':c.req.path.endsWith('/tags')?'tags':c.req.path.endsWith('/fandom')?'fandom':c.req.path.endsWith('/compensation')?'compensation':c.req.path.endsWith('/staff')?'staff':c.req.method==='POST'&&c.req.path.endsWith('/packs')?'packs':c.req.method==='POST'?'propose':'read';
 const outcome=c.res.status<400?'success':c.res.status<500?'denied':'error';
 try{await c.env.DB.prepare('INSERT INTO moderation_metrics VALUES(?,?,1) ON CONFLICT(operation,outcome) DO UPDATE SET value=value+1').bind(op,outcome).run();}catch{console.warn('Moderation request metric unavailable');}
});
export async function reviewSummary(db:D1Database,member:{id:string},isAdmin=false,flags:Pick<Env,"MODERATION_V2_ENABLED">={}){
 if(!await isReviewer(db,member.id))return {reviewer:false,pending:0,cases:0,reviews:0,comments:0};
 const role=await roleOf(db,member.id);const nsfw=await memberNsfw(db,member.id);const age=nsfw.ageVerifiedAt!==null;const wsAdult=nsfw.countryRegion!=='CN'&&age;
 const cases=moderationV2Enabled(flags) ? await pendingProposals(db,member.id)
   : moderationVisibilityEnabled(flags) ? {n:0}
   : await db.prepare(`SELECT count(*) n FROM moderation_cases k
 LEFT JOIN cards c ON c.provider=k.provider AND c.source_role_id=k.source_role_id
 WHERE k.author_member_id<>? AND (k.rating IS NOT 'R' OR ?) AND k.created_by<>?
 AND NOT EXISTS(SELECT 1 FROM moderation_votes v WHERE v.case_id=k.id AND v.member_id=?)
 AND (k.status='pending' OR (k.status='disputed' AND ?))`).bind(member.id,Number(age),member.id,member.id,Number(role!=='reviewer')).first<{n:number}>();
 const cutoff=Date.now()-45*60*1000;
 const reviews=await db.prepare(`SELECT count(*) n FROM review_submissions s JOIN cards c ON c.id=s.card_id
 WHERE s.status='pending' AND ${NOT_DECIDED} AND ${NOT_WITHDRAWING} AND NOT (${REOPEN_PROVIDER_BLOCKED}) AND (s.rating IS NOT 'R' OR ?) AND (s.claimed_by IS NULL OR s.claimed_by=? OR s.claimed_at<?)
 AND NOT EXISTS(SELECT 1 FROM review_drops d WHERE d.submission_id=s.id AND d.restored_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM review_stamps st WHERE st.submission_id=s.id AND st.member_id=?)
 AND NOT EXISTS(SELECT 1 FROM member_identities i WHERE i.member_id=? AND i.provider=c.provider AND i.external_id=CAST(c.author_num_id AS TEXT))
 AND NOT EXISTS(SELECT 1 FROM member_connections i WHERE i.owner_member_id=? AND i.provider=c.provider AND i.external_id=CAST(c.author_num_id AS TEXT))`).bind(Number(age),member.id,cutoff,member.id,member.id,member.id).first<{n:number}>();
 const comments=await db.prepare(`SELECT count(*) n FROM comments c
 LEFT JOIN cards k ON k.id=c.card_id
 LEFT JOIN workshops w ON w.id=c.workshop_id
 LEFT JOIN cards wk ON wk.id=w.card_id
 WHERE ${FLAGGED} AND c.member_id<>?1
 AND (k.id IS NOT NULL OR c.post_id IS NOT NULL OR w.id IS NOT NULL)
 AND (c.post_id IS NOT NULL OR ?2 OR (k.rating IS NOT 'R' AND w.rating IS NOT 'R' AND wk.rating IS NOT 'R'))`).bind(member.id,Number(wsAdult)).first<{n:number}>();
 const totalReviews=reviews?.n??0;
 return {reviewer:true,role,cases:cases?.n??0,reviews:totalReviews,pending:(cases?.n??0)+totalReviews,comments:comments?.n??0};
}
moderationRoutes.get('/v1/moderation/summary',async c=>c.json(await reviewSummary(c.env.DB,await requireMember(c),await communityAdmin(c),c.env)));
moderationRoutes.get('/v1/moderation/cases',async c=>{
 const member=await requireReviewer(c);const role=await roleOf(c.env.DB,member.id);const age=(await memberNsfw(c.env.DB,member.id)).ageVerifiedAt!==null;
 const names=moderationV2Enabled(c.env)?await reviewerNames(c.env.DB):null;
 const history=c.req.query('history')==='1';const offset=Math.max(0,Math.floor(Number(c.req.query('offset'))||0));
 const filter=staffSearch('case',c.req.query('q'),c.req.query('tag'));
 const rows=await c.env.DB.prepare(`WITH page AS MATERIALIZED (
   SELECT k.id FROM moderation_cases k
   WHERE (k.rating IS NOT 'R' OR ?) AND ${history?"k.status IN ('confirmed','dismissed')":"k.status IN ('pending','disputed')"}${filter.sql}
   ORDER BY (k.action='suspend') DESC,k.created_at DESC,k.id LIMIT 31 OFFSET ?)
   SELECT k.*,n.cover_review_sensitive,n.cover_author_sensitive,c.background_url FROM page
   JOIN moderation_cases k ON k.id=page.id LEFT JOIN card_numbers n ON n.num=k.card_number LEFT JOIN cards c ON c.id=k.card_number
   ORDER BY (k.action='suspend') DESC,k.created_at DESC,k.id`)
   .bind(Number(age),...filter.args,offset).all<CaseRow & CoverFlags & {background_url:string|null}>();
 const items=await Promise.all(rows.results.slice(0,30).map(async r=>{
   const snapshot=JSON.parse(r.public_evidence);
   const coverUrl=snapshot.avatarUrl??null;
   // Old snapshots did not record sensitivity. Do not reveal an unverified previous cover.
   const coverSensitive=coverState(r,coverUrl).coverSensitive || (snapshot.coverSensitive ?? coverUrl!==r.background_url);
   return {...publicCase(r,member.id),tags:snapshot.tags??[],coverUrl,coverSensitive,
   ...(names?{createdBy:names.get(r.created_by)??UNSET_REVIEWER, resolvedBy:r.resolved_by?names.get(r.resolved_by)??UNSET_REVIEWER:undefined}:{}),
   canVote:!moderationVisibilityEnabled(c.env)&&r.status==='pending'&&r.author_member_id!==member.id&&!await c.env.DB.prepare('SELECT 1 FROM moderation_votes WHERE case_id=? AND member_id=?').bind(r.id,member.id).first(),
   canResolve:!moderationVisibilityEnabled(c.env)&&role!=='reviewer'&&r.status==='disputed'&&r.author_member_id!==member.id&&r.created_by!==member.id&&!await c.env.DB.prepare('SELECT 1 FROM moderation_votes WHERE case_id=? AND member_id=?').bind(r.id,member.id).first(),
   votes:(await c.env.DB.prepare('SELECT member_id,vote,reason,created_at AS at FROM moderation_votes WHERE case_id=? ORDER BY created_at').bind(r.id).all<{member_id:string;vote:string;reason:string;at:number}>()).results.map(({member_id,...vote})=>names?{...vote,actor:names.get(member_id)??UNSET_REVIEWER}:vote),
 };}));
 return c.json({items,hasNext:rows.results.length>30});
});
moderationRoutes.get('/v1/moderation/cards',async c=>{
 const member=await requireReviewer(c);const age=(await memberNsfw(c.env.DB,member.id)).ageVerifiedAt!==null;const q=(c.req.query('q')??'').trim().slice(0,100);const offset=Math.max(0,Math.floor(Number(c.req.query('offset'))||0));
 const filter=staffSearch('card',q,c.req.query('tag'));
 // Walk the registration index only until a page matches. Number searches use the primary key.
 const exact=filter.sql.includes('c.id=?');
 const index=exact?'':'INDEXED BY idx_cards_registered';
 const includeDelisted=exact&&moderationV2Enabled(c.env);
 const visible=includeDelisted?`(c.status='approved' OR (${delistedCardLookup}))`:"c.status='approved'";
 const rows=await c.env.DB.prepare(`WITH page AS MATERIALIZED (
   SELECT c.id FROM cards c ${index} WHERE ${visible} AND (c.rating IS NOT 'R' OR ?)${filter.sql}
   ORDER BY c.registered_at DESC,c.id LIMIT 31 OFFSET ?)
   ${DISPLAY_CARD} JOIN page ON page.id=c.id ORDER BY c.registered_at DESC,c.id`).bind(...(includeDelisted?[member.id]:[]),Number(age),...filter.args,offset).all<ManagedCard>();
 return c.json({items:rows.results.slice(0,30).map(r=>projection(r,c.req.query('lang')||'zh-Hant')),hasNext:rows.results.length>30});
});
moderationRoutes.get('/v1/moderation/cards/:id',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;const card=await cardOf(db,c.req.param('id'),DISPLAY_CARD);
 if(card.rating==='R'&&(await memberNsfw(db,member.id)).ageVerifiedAt===null)throw new HttpError(403,'age_verification_required');
 const target=await reviewReopenTarget(db,String(card.id),member.id);
 const reopen={state:target.unavailable==='already_pending'?'in_progress':target.unavailable??'available',
  pendingId:target.unavailable==='already_pending'?target.card.pending_reopen:null, frozenOnly:target.source==='public'};
 const cases=await db.prepare('SELECT * FROM moderation_cases WHERE provider=? AND source_role_id=? ORDER BY created_at DESC LIMIT 100').bind(card.provider,card.source_role_id).all<CaseRow>();
 const names=moderationV2Enabled(c.env)?await reviewerNames(db):undefined;
 const [events,manualEvents]=await Promise.all([
  db.prepare(`SELECT e.action,e.reason,e.before_value AS beforeValue,e.after_value AS afterValue,e.created_at AS at,e.actor actorKey,COALESCE(NULLIF(m.display_name,''),m.handle) AS actor FROM moderation_events e LEFT JOIN members m ON m.id=e.actor WHERE e.provider=? AND e.source_role_id=? AND (e.action<>'cover_mark' OR ?) ORDER BY e.created_at DESC LIMIT 100`).bind(card.provider,card.source_role_id,Number(card.status==='approved')).all<{at:number;actor:string;actorKey:string}>(),
  manualReviewHistory(db,card.id,member.id,names),
 ]);
 const historyEvents=[...events.results.map(({actorKey,...e})=>names?{...e,actor:names.get(actorKey)??UNSET_REVIEWER}:e),...manualEvents].sort((a,b)=>b.at-a.at).slice(0,100);
 const manager=['manager','owner'].includes(String(await reviewerRole(db,member.id)));
 const reviewRows=await db.prepare(`SELECT s.id,s.kind,s.status,s.submitted_at AS submittedAt,s.decided_at AS decidedAt,COALESCE(NULLIF(s.note,''),NULLIF(s.reopen_reason,''),CASE WHEN ?2 THEN s.flip_reason ELSE '' END) AS note,s.content_hash AS version,s.reopen_of IS NOT NULL AS reopen,
  (s.reopen_of IS NOT NULL AND s.status='superseded' AND EXISTS(
    SELECT 1 FROM audit_log a WHERE a.subject_kind='review_reopen' AND a.subject_id=s.id AND a.action='withdraw'
  )) AS reopenWithdrawn,
  s.flip_of AS flipOf,${FLIP_COLUMNS('s','?3')}
  FROM review_submissions s WHERE s.card_id=?1 ORDER BY s.submitted_at DESC LIMIT 100`).bind(card.id,manager?1:0,member.id).all<{id:string;status:string;reopen:number;reopenWithdrawn:number}&FlipColumns&Record<string,unknown>>();
 const reviews={results:reviewRows.results.map(({flip_pending_id,flip_approved_id,flip_version_rejected,flip_actor_allowed,...r})=>({
  ...r,reopen:!!r.reopen,reopenWithdrawn:!!r.reopenWithdrawn,
  flip:flipState({flip_pending_id,flip_approved_id,flip_version_rejected,flip_actor_allowed,status:r.status,reopen:r.reopen}),
 }))};
 const author=card.author_member_id?await db.prepare('SELECT handle FROM members WHERE id=?').bind(card.author_member_id).first<{handle:string}>():null;
 // 介紹頁的自動條件（分級、標籤、封面、檢舉、公開狀態⋯⋯），不算人工排除：後台照實說這張卡現在能不能上介紹頁
 const landingEligible=(await eligibleLandingIds(db,[String(card.id)],{ignoreExclusion:true})).length>0;
 return c.json({card:{...projection(card,c.req.query('lang')||'zh-Hant'),landingEligible,authorHandle:author?.handle??null,ratingFloor:await floorForCard(db,card.id),canCorrectRating:card.author_member_id!==member.id&&(card.status==='approved'||manager),reopen},cases:cases.results.map(r=>({...publicCase(r,member.id),...(names?{createdBy:names.get(r.created_by)??UNSET_REVIEWER}:{} )})),events:historyEvents,reviews:reviews.results});
});
moderationRoutes.post('/v1/moderation/cards/:id/cover',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;
 const card=await cardOf(db,c.req.param('id'));await guardCard(db,card,member.id);
 if(card.status!=='approved')throw new HttpError(404,'not_found');
 const body=await c.req.json<Record<string,unknown>>().catch(()=>({}));
 return c.json(await mutate(()=>saveReviewerCover(db,String(card.id),member.id,card.background_url,body)),200,{'Cache-Control':'private, no-store'});
});

/**
 * 介紹頁卡牆的人工排除（2026-12-11 landing-page）：審核員一鍵把這張卡從介紹頁拿掉，或放回來。
 * 只影響介紹頁；卡牆每次讀取都重判，本機邊緣的那份順手清掉，其他機房最遲 LANDING_EDGE_TTL 秒後生效。
 */
moderationRoutes.post('/v1/moderation/cards/:id/landing',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;
 const card=await cardOf(db,c.req.param('id'));await guardCard(db,card,member.id);
 const body=await c.req.json<{excluded?:unknown}>().catch(()=>({} as {excluded?:unknown}));
 if(typeof body.excluded!=='boolean')throw new HttpError(400,'invalid_arguments');
 if(moderationVisibilityEnabled(c.env))throw new HttpError(409,'moderation_conflict');
 const before=!!card.landing_excluded;
 if(before!==body.excluded){
  const now=Date.now();
  await db.batch([
   body.excluded
    ?db.prepare('INSERT OR IGNORE INTO landing_exclusions(card_id,excluded_by,excluded_at) VALUES(?,?,?)').bind(card.id,member.id,now)
    :db.prepare('DELETE FROM landing_exclusions WHERE card_id=?').bind(card.id),
   db.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES(?,?,?,?,'landing','',?,?,?,?)`)
    .bind(crypto.randomUUID(),card.provider,card.source_role_id,member.id,before?'hidden':'shown',body.excluded?'hidden':'shown',now,crypto.randomUUID()),
  ]);
  await bumpOp(db,'landing_showcase',body.excluded?'exclude':'include','success');
  c.executionCtx.waitUntil(dropLandingEdge(Date.now()).catch(()=>{}));
 }
 return c.json({id:String(card.id),landingExcluded:body.excluded});
});

/**
 * 真人審核員可直接更正分級。與作品管理共用這個入口及稽核；
 * 不能改自己的卡，調高至限制級或變更已是限制級的卡，須先驗證年齡。
 */
moderationRoutes.post('/v1/moderation/cards/:id/rating',async c=>{
 const db=c.env.DB;
 try{
  const member=await requireReviewer(c);
  const card=await cardOf(db,c.req.param('id'));await guardCard(db,card,member.id);
  const body=(await c.req.json<Record<string,unknown>>().catch(()=>null))??{};
  const hasContext=body.reviewId!==undefined||body.claimGeneration!==undefined;
  const claim=typeof body.reviewId==='string'&&typeof body.claimGeneration==='string'&&body.reviewId&&body.claimGeneration
   ? {reviewId:body.reviewId,generation:body.claimGeneration}:undefined;
  const role=await reviewerRole(db,member.id);
  if(!role)throw new HttpError(403,'not a reviewer');
  const requirePublished=!claim&&role==='reviewer';
  if((hasContext&&!claim)||(requirePublished&&card.status!=='approved')){
   throw new HttpError(409,'review_rating_claim_required');
  }
  if((body.rating==='R'||await db.prepare("SELECT 1 FROM review_submissions WHERE card_id=? AND status='pending' AND rating='R' LIMIT 1").bind(card.id).first())
    &&(await memberNsfw(db,member.id)).ageVerifiedAt===null)throw new HttpError(403,'age_verification_required');
  const expected=body.expected;
  if(expected!==undefined&&(typeof expected!=='object'||expected===null||Array.isArray(expected)))throw new HttpError(400,'invalid_arguments');
  return c.json(await mutate(()=>correctRating(db,{cardId:Number(card.id),rating:body.rating,reason:body.reason,memberId:member.id,operationId:typeof body.operationId==='string'?body.operationId:'',now:Date.now(),claim,requirePublished,expected:expected as Parameters<typeof correctRating>[1]["expected"]})),200,{'Cache-Control':'private, no-store'});
 }catch(error){
  if(!(error instanceof HttpError)||error.message!=='rating_unchanged'){
   const outcome=error instanceof HttpError&&error.status<500?(error.status===409?'conflict':'denied'):'error';
   await bumpOp(db,'rating_correction','correct',outcome);
  }
  throw error;
 }
});
moderationRoutes.get('/v1/moderation/cases/:id/evidence',async c=>{
 const member=await requireReviewer(c);const row=await caseOf(c.env.DB,c.req.param('id'));
 if(row.rating==='R'&&(await memberNsfw(c.env.DB,member.id)).ageVerifiedAt===null)throw new HttpError(403,'age_verification_required');
 return c.json({...JSON.parse(row.public_evidence),cardNumber:row.card_number,version:row.version_id});
});
// The live card may already point to a newer revision. Only use the approval
// blocked by this case, and re-check eligibility after the remote read.
async function suspensionEvidence(env:Env,id:string,member:string){
 // A vote or revocation from another device can be ahead of the request replica.
 const raw=env.proofShadowDb??env.DB;
 const db=raw.withSession('first-primary');
 const row=await db.prepare(`SELECT k.version_id,v.hosted_revision_id,
   (k.rating='R' OR c.rating='R' OR v.rating='R') AND m.age_verified_at IS NULL AS needs_age,
   k.created_by<>?2 AND k.author_member_id<>?2 AND w.member_id<>?2
   AND (k.status='pending' OR r.role IN ('manager','owner'))
   AND NOT EXISTS(SELECT 1 FROM moderation_votes x WHERE x.case_id=k.id AND x.member_id=?2)
   AND NOT EXISTS(SELECT 1 FROM review_agents a WHERE a.member_id=?2 AND a.revoked_at IS NULL) AS eligible
 FROM moderation_cases k
 JOIN members m ON m.id=?2
 JOIN reviewers r ON r.member_id=m.id AND r.revoked_at IS NULL
 JOIN cards c ON c.id=k.card_number AND c.provider=k.provider AND c.source_role_id=k.source_role_id
 JOIN moderation_blocked_versions b ON b.case_id=k.id AND b.version_id=k.version_id
 JOIN hosting_versions v ON v.version_id=b.version_id AND v.card_id=c.id AND v.provider=k.provider
   AND v.source_role_id=k.source_role_id AND v.state='approved'
 JOIN works w ON w.id=v.work_id AND w.source_provider=k.provider AND w.source_role_id=k.source_role_id
   AND w.member_id=v.member_id AND w.member_id=k.author_member_id
 WHERE k.id=?1 AND k.action='suspend' AND k.status IN ('pending','disputed') AND k.provider=?3
   AND c.public_blocked=1 AND c.provider_public_blocked=0
   AND NOT EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.card_id=c.id AND d.state<>'restored')
   AND NOT EXISTS(SELECT 1 FROM permanent_card_removals p WHERE p.provider=k.provider AND p.source_role_id=k.source_role_id AND p.removed=1)`)
   .bind(id,member,DEFAULT_PROVIDER).first<{version_id:string;hosted_revision_id:string|null;eligible:number;needs_age:number}>();
 if(!row?.hosted_revision_id)throw new HttpError(404,'not_found');
 if(!row.eligible)throw new HttpError(403,'forbidden');
 if(row.needs_age)throw new HttpError(403,'age_verification_required');
 return {version:row.version_id,revision:row.hosted_revision_id};
}

moderationRoutes.get('/v1/moderation/cases/:id/settings',async c=>{
 const member=await requireReviewer(c);
 const evidence=()=>suspensionEvidence(c.env,c.req.param('id'),member.id);
 const {version,revision}=await evidence();
 const settings=await upstream.readSealedForReview(c.env,revision,DEFAULT_PROVIDER,'moderation');
 const current=await evidence();
 if(current.version!==version||current.revision!==revision)throw new HttpError(404,'not_found');
 return c.json({version,...moderationSettings(settings)});
});

moderationRoutes.post('/v1/moderation/cards/:id/permanent-removal/sync',async c=>{
 const member=await requireMember(c);
 if(member.provider!==DEFAULT_PROVIDER||member.accountClass==='test')throw new HttpError(403,'community_admin_required');
 await requireCommunityAdmin(c);
 return c.json(await syncPermanentRemoval(c.env,c.req.param('id')));
});
moderationRoutes.post('/v1/moderation/cases',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;const body=await c.req.json<Record<string,unknown>>();
 const reason=reasonOf(body.reason);const op=operationOf(body.operationId);const action=body.action as Action;
 if(!['delist','suspend','restore_listing','restore_public'].includes(action))throw new HttpError(400,'invalid_arguments');
 const card=await cardOf(db,String(body.cardId));await guardCard(db,card,member.id);
 const existing=await db.prepare('SELECT * FROM moderation_cases WHERE created_by=? AND operation_id=?').bind(member.id,op).first<CaseRow>();
 if(existing){if(existing.provider!==card.provider||existing.source_role_id!==card.source_role_id||existing.action!==action||existing.reason!==reason)throw new HttpError(409,'moderation_conflict');if(!moderationVisibilityEnabled(c.env))await syncCase(c.env,existing);return c.json(publicCase(existing,member.id));}
 if(moderationVisibilityEnabled(c.env))throw new HttpError(409,'moderation_conflict');
 const delist=action==='delist';
 // Old workbench tabs still describe a two-reviewer proposal. Their fresh requests must refresh.
 if(delist&&body.confirmImmediateDelist!==true)throw new HttpError(409,'moderation_conflict');
 if(card.status!=='approved'||(action==='delist'&&card.board_hidden)||(action==='suspend'&&card.public_blocked)||(action==='restore_listing'&&!card.board_hidden)||(action==='restore_public'&&!card.public_blocked))throw new HttpError(409,'moderation_conflict');
 const frozen=card.approved_version_id?await db.prepare('SELECT public_role FROM hosting_versions WHERE version_id=?').bind(card.approved_version_id).first<{public_role:string}>():null;
 const published=frozen?JSON.parse(frozen.public_role):null;
 const evidence=JSON.stringify({names:JSON.parse(card.names),summaries:JSON.parse(card.summaries),tags:JSON.parse(card.tags),avatarUrl:card.background_url,coverSensitive:coverState(card,card.background_url).coverSensitive,rating:card.rating,welcome:published?.welcome??'',searchText:card.search_text??''});
 const id=crypto.randomUUID();const now=Date.now();
 const version=card.approved_version_id||card.reviewed_hash;
 await mutate(()=>db.batch([
  db.prepare('INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES(?,?)').bind(card.provider,card.source_role_id),
  ... (action==='suspend'?[db.prepare("UPDATE moderation_cases SET status='dismissed',decided_at=?,resolution='Superseded by urgent suspension' WHERE provider=? AND source_role_id=? AND status IN ('pending','disputed') AND action IN ('delist','restore_listing')").bind(now,card.provider,card.source_role_id)]:[]),
  // A fresh delist replaces an old one-vote proposal. A disputed case still goes through manager resolution.
  ...(delist?[db.prepare(`UPDATE moderation_cases SET status='dismissed',decided_at=?,resolved_by=?,resolution='moderation.resolution.replacedByDelist'
    WHERE provider=? AND source_role_id=? AND action='delist' AND status='pending'`).bind(now,member.id,card.provider,card.source_role_id)]:[]),
  // The first delist releases the open-case index in this same batch. Recheck the current
  // card before inserting so a racing request can't create another confirmed case.
  // If no case is inserted, the existing vote guard aborts and rolls back the batch.
  db.prepare(`INSERT INTO moderation_cases(id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?
    WHERE ?=0 OR EXISTS(SELECT 1 FROM cards WHERE id=? AND status='approved' AND board_hidden=0 AND rating IS ? AND COALESCE(approved_version_id,reviewed_hash)=?)`)
    .bind(id,card.provider,card.source_role_id,version,pickLocale(JSON.parse(card.names),'zh-Hant'),card.author_member_id,action,reason,member.id,op,now,card.card_number,card.rating,evidence,Number(delist),card.id,card.rating,version),
  db.prepare("INSERT INTO moderation_votes VALUES(?,?,'confirm',?,?)").bind(id,member.id,reason,now),
  ...(delist?[db.prepare("UPDATE moderation_cases SET status='confirmed',decided_at=? WHERE id=?").bind(now,id)]:[]),
 ]));
 const created=await caseOf(db,id);await syncCase(c.env,created);
 return c.json(publicCase(created,member.id),201);
});
moderationRoutes.post('/v1/moderation/cases/:id/vote',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;const row=await caseOf(db,c.req.param('id'));await guardCase(db,row,member.id);
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);
 if(b.vote!=='confirm'&&b.vote!=='oppose')throw new HttpError(400,'invalid_arguments');
 const prior=await db.prepare('SELECT vote,reason FROM moderation_votes WHERE case_id=? AND member_id=?').bind(row.id,member.id).first<{vote:string;reason:string}>();
 if(prior&&(moderationVisibilityEnabled(c.env)||await managedCase(db,row))){
  if(prior.vote!==b.vote||prior.reason!==reason)throw new HttpError(409,'moderation_conflict');
  if(!moderationVisibilityEnabled(c.env))await syncCase(c.env,row);return c.json(publicCase(row,member.id));
 }

 if(moderationVisibilityEnabled(c.env))throw new HttpError(409,'moderation_conflict');
 await mutate(()=>db.prepare('INSERT INTO moderation_votes VALUES(?,?,?,?,?)').bind(row.id,member.id,b.vote,reason,Date.now()).run());
 const decided=await caseOf(db,row.id);await syncCase(c.env,decided);
 return c.json(publicCase(decided,member.id));
});
moderationRoutes.post('/v1/moderation/cases/:id/resolve',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;await manager(db,member.id);
 const row=await caseOf(db,c.req.param('id'));await guardCase(db,row,member.id);
 if(row.created_by===member.id||await db.prepare('SELECT 1 FROM moderation_votes WHERE case_id=? AND member_id=?').bind(row.id,member.id).first())throw new HttpError(403,'moderation_independent_required');
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);
 if(b.decision!=='confirm'&&b.decision!=='dismiss')throw new HttpError(400,'invalid_arguments');
 if(row.status===(b.decision==='confirm'?'confirmed':'dismissed')&&row.resolved_by===member.id&&row.resolution===reason&&(moderationVisibilityEnabled(c.env)||await managedCase(db,row))){
  if(!moderationVisibilityEnabled(c.env))await syncCase(c.env,row);return c.json(publicCase(row,member.id));
 }

 if(moderationVisibilityEnabled(c.env))throw new HttpError(409,'moderation_conflict');
 const result=await mutate(()=>db.prepare("UPDATE moderation_cases SET status=?,resolution=?,resolved_by=?,decided_at=? WHERE id=? AND status='disputed'").bind(b.decision==='confirm'?'confirmed':'dismissed',reason,member.id,Date.now(),row.id).run());
 if(!result.meta.changes)throw new HttpError(409,'moderation_conflict');
 const decided=await caseOf(db,row.id);await syncCase(c.env,decided);
 return c.json(publicCase(decided,member.id));
});

export async function moderationMetrics(db:D1Database):Promise<string>{
 const rows=await db.prepare('SELECT operation,outcome,value FROM moderation_metrics ORDER BY operation,outcome').all<{operation:string;outcome:string;value:number}>();
 return '# HELP hearthroom_moderation_requests_total Community moderation requests.\n# TYPE hearthroom_moderation_requests_total counter\n'+rows.results.filter(r=>/^(read|propose|vote|resolve|tags|fandom|compensation|staff|packs)$/.test(r.operation)&&/^(success|denied|error)$/.test(r.outcome)).map(r=>`hearthroom_moderation_requests_total{operation="${r.operation}",outcome="${r.outcome}"} ${r.value}`).join('\n')+'\n';
}

for(const action of ['tags','compensation'] as const)moderationRoutes.post(`/v1/moderation/cards/:id/${action}`,async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;await manager(db,member.id);
 const card=await cardOf(db,c.req.param('id'));await guardCard(db,card,member.id);
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);const op=operationOf(b.operationId);
 let after:string;
 if(action==='tags'){
  after=JSON.stringify(normalizeTags(b.tags));
 }else{
  if(!['day','week','month'].includes(String(b.board))||typeof b.hours!=='number'||!Number.isFinite(b.hours)||b.hours<=0||b.hours>720)throw new HttpError(400,'invalid_arguments');
  after=JSON.stringify({board:b.board,milliseconds:Math.round(b.hours*3600000)});
 }
 const existing=await db.prepare('SELECT * FROM moderation_events WHERE actor=? AND operation_id=?').bind(member.id,op).first<{action:string;provider:string;source_role_id:string;after_value:string;reason:string}>();
 if(existing){if(existing.action!==action||existing.provider!==card.provider||existing.source_role_id!==card.source_role_id||existing.after_value!==after||existing.reason!==reason)throw new HttpError(409,'moderation_conflict');return c.json({ok:true});}
 const id=crypto.randomUUID();const statements=[
  db.prepare('INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES(?,?)').bind(card.provider,card.source_role_id),
  db.prepare('INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) SELECT ?,provider,source_role_id,?,?,?,tags,?,?,? FROM cards WHERE id=?').bind(id,member.id,action,reason,after,Date.now(),op,card.id),
 ];
 if(action==='tags')statements.push(db.prepare('UPDATE moderation_state SET tags_override=? WHERE provider=? AND source_role_id=?').bind(after,card.provider,card.source_role_id));
 else{const comp=JSON.parse(after) as {board:string;milliseconds:number};statements.push(db.prepare('INSERT INTO moderation_compensation VALUES(?,?,?,?,?)').bind(id,card.provider,card.source_role_id,comp.board,comp.milliseconds));}
 await mutate(()=>db.batch(statements));return c.json({ok:true});
});

/**
 * 站方過審後改原作（owner 2026-10-03）：既有的卡沒填原作、或作者填錯，管理員直接對上去，不必作者重送。
 * 寫進 moderation_state.fandom_override（再過審時優先於作者那一版）並直接改卡；名稱欄索引一併重算。
 */
moderationRoutes.post('/v1/moderation/cards/:id/fandom',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;await manager(db,member.id);
 const card=await cardOf(db,c.req.param('id'));await guardCard(db,card,member.id);
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);const op=operationOf(b.operationId);
 const resolved=await resolveFandom(db,b);
 if(!resolved)throw new HttpError(400,'invalid_arguments');
 const after=JSON.stringify(resolved);
 const existing=await db.prepare('SELECT * FROM moderation_events WHERE actor=? AND operation_id=?').bind(member.id,op).first<{action:string;provider:string;source_role_id:string;after_value:string;reason:string}>();
 if(existing){if(existing.action!=='fandom'||existing.provider!==card.provider||existing.source_role_id!==card.source_role_id||existing.after_value!==after||existing.reason!==reason)throw new HttpError(409,'moderation_conflict');return c.json({ok:true});}
 const names=JSON.parse(card.names) as Localized;
 const searchName=buildSearchName({names,fandom:resolved.fandom,fandomSearch:resolved.search} as Parameters<typeof buildSearchName>[0]);
 await mutate(()=>db.batch([
  db.prepare('INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES(?,?)').bind(card.provider,card.source_role_id),
  db.prepare('INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) SELECT ?,provider,source_role_id,?,?,?,fandom,?,?,? FROM cards WHERE id=?').bind(crypto.randomUUID(),member.id,'fandom',reason,after,Date.now(),op,card.id),
  db.prepare('UPDATE moderation_state SET fandom_override=? WHERE provider=? AND source_role_id=?').bind(after,card.provider,card.source_role_id),
  db.prepare('UPDATE cards SET fandom=?,fandom_qid=?,fandom_key=?,search_name=? WHERE id=?').bind(resolved.fandom,resolved.qid,resolved.key,searchName,card.id),
 ]));
 return c.json({ok:true,fandom:resolved.fandom,fandomId:resolved.qid??undefined});
});

/** 站方改標籤的輸入：字串陣列、去頭尾空白、去重。空的或過長的整批不收。 */
export function normalizeTags(raw:unknown):string[]{
 if(!Array.isArray(raw)||raw.length>30||raw.some(t=>typeof t!=='string'||!t.trim()||t.length>60))throw new HttpError(400,'invalid_arguments');
 return [...new Set((raw as string[]).map(t=>t.trim()))];
}


// ---- 成員 ----------------------------------------------------------------
//
// 上面的處置全部對「作品」；補充包這類是發給「人」的，走這一組。發補充包跟審卡是同一個權限等級
// （owner 2026-09-29）：能審卡的人都能發；每一筆都留發的人、理由與操作 ID（同一個操作重送不會多發一包）。
// 徽章管理仍是 manager/owner（community/badges.ts）。
const PACK=`SELECT p.id,p.granted,p.granted-(SELECT COUNT(*) FROM card_registrations r WHERE r.pack_id=p.id) AS remaining,p.reason,p.created_at,m.handle AS member,g.handle AS granted_by
 FROM registration_packs p JOIN members m ON m.id=p.member_id JOIN members g ON g.id=p.granted_by`;
interface PackRow{id:string;granted:number;remaining:number;reason:string;created_at:number;member:string;granted_by:string}
const publicPack=(p:PackRow)=>({id:p.id,member:p.member,granted:p.granted,remaining:p.remaining,reason:p.reason,grantedBy:p.granted_by,at:p.created_at});
async function targetOf(c:{env:Env;req:{param(k:'handle'):string}},actor:string){
 const id=await memberByHandle(c.env.DB,c.req.param('handle').replace(/^@/,''));
 if(!id)throw new HttpError(404,'community_member_missing');
 if(id===actor)throw new HttpError(403,'moderation_self_review');
 return id;
}
async function memberDetail(env:Env,memberId:string){
 const db=env.DB;const profile=await memberProfile(db,memberId);if(!profile)throw new HttpError(404,'community_member_missing');
 const [quota,packs,staff,badges,badgeAudit,deviceExempt]=await Promise.all([
  quotaForMember(db,memberId,Date.now()),
  db.prepare(PACK+' WHERE p.member_id=? ORDER BY p.created_at DESC,p.id LIMIT 100').bind(memberId).all<PackRow>(),
  db.prepare('SELECT role FROM reviewers WHERE member_id=? AND revoked_at IS NULL').bind(memberId).first<{role:StaffRole}>(),
  badgeCollection(env,memberId),
  db.prepare('SELECT a.request_id AS id,a.badge,d.titles,a.action,a.reason,a.created_at AS at,m.handle AS actor FROM community_badge_audit a JOIN members m ON m.id=a.actor LEFT JOIN community_badge_definitions d ON d.key=a.badge WHERE a.member_id=? ORDER BY a.created_at DESC LIMIT 100').bind(memberId).all<{id:string;badge:string;titles:string|null;action:string;reason:string;at:number;actor:string}>(),
  db.prepare('SELECT e.reason,e.created_at,g.handle AS granted_by FROM quota_device_exemptions e JOIN members g ON g.id=e.granted_by WHERE e.member_id=? AND e.revoked_at IS NULL').bind(memberId).first<{reason:string;created_at:number;granted_by:string}>(),
 ]);
 return {
  member:{handle:profile.handle,displayName:profile.displayName,avatarUrl:profile.avatarUrl,memberSince:profile.memberSince,providers:[...new Set(profile.identities.map(i=>i.provider))],role:staff?.role??null},
  quota,packs:packs.results.map(publicPack),
  deviceQuotaExempt: deviceExempt ? { active: true, reason: deviceExempt.reason, grantedBy: deviceExempt.granted_by, at: deviceExempt.created_at } : null,
  badges:badges.items.filter(b=>b.state==='earned').map(b=>({key:b.key,icon:b.icon,titles:b.titles,earnedAt:b.earnedAt,expiresAt:b.expiresAt})),
  badgeAudit:badgeAudit.results.map(a=>({...a,titles:a.titles?JSON.parse(a.titles) as Record<string,string>:null})),
 };
}
moderationRoutes.get('/v1/moderation/members/:handle',async c=>{
 await requireReviewer(c);
 const id=await memberByHandle(c.env.DB,c.req.param('handle').replace(/^@/,''));if(!id)throw new HttpError(404,'community_member_missing');
 return c.json(await memberDetail(c.env,id));
});
moderationRoutes.get('/v1/moderation/packs',async c=>{
 await requireReviewer(c);const offset=Math.max(0,Math.floor(Number(c.req.query('offset'))||0));
 const rows=await c.env.DB.prepare(PACK+' ORDER BY p.created_at DESC,p.id LIMIT 31 OFFSET ?').bind(offset).all<PackRow>();
 return c.json({items:rows.results.slice(0,30).map(publicPack),hasNext:rows.results.length>30});
});
moderationRoutes.post('/v1/moderation/members/:handle/packs',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;
 const target=await targetOf(c,member.id);
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);const op=operationOf(b.operationId);const granted=b.granted;
 if(typeof granted!=='number'||!Number.isInteger(granted)||granted<1||granted>PACK_MAX)throw new HttpError(400,'invalid_arguments');
 const existing=await db.prepare('SELECT member_id,granted,reason FROM registration_packs WHERE granted_by=? AND operation_id=?').bind(member.id,op).first<{member_id:string;granted:number;reason:string}>();
 if(existing){if(existing.member_id!==target||existing.granted!==granted||existing.reason!==reason)throw new HttpError(409,'moderation_conflict');return c.json(await memberDetail(c.env,target));}
 const id=crypto.randomUUID();const now=Date.now();
 await mutate(()=>db.batch([
  db.prepare('INSERT INTO registration_packs(id,member_id,granted,reason,granted_by,operation_id,created_at) VALUES(?,?,?,?,?,?,?)').bind(id,target,granted,reason,member.id,op,now),
  // 通知跟其他社群通知一樣尊重「要不要收通知」；帶他去「我的卡片」看額度
  // 站內通知預設開（migration 0047）：只有明確關閉的人不收。
  // 通知只說幾次；發放原因是寫給社管看的紀錄，不給作者。
  db.prepare("INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,extra) SELECT ?,?,'registration_pack','/mine',?,json_object('granted',?) WHERE NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=? AND p.notifications=0)").bind('pack:'+id,target,now,granted,target),
 ]));
 return c.json(await memberDetail(c.env,target),201);
});

moderationRoutes.post('/v1/moderation/members/:handle/device-quota-exemption',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;
 const target=await targetOf(c,member.id);
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);const op=operationOf(b.operationId);
 const prior=await db.prepare("SELECT subject_kind,subject_id,action,reason FROM audit_log WHERE actor_member_id=? AND operation_id=?").bind(member.id,op).first<{subject_kind:string;subject_id:string;action:string;reason:string|null}>();
 if(prior){
  if(prior.subject_kind!=='quota_device_exemption'||prior.subject_id!==target||prior.action!=='grant'||prior.reason!==reason)throw new HttpError(409,'moderation_conflict');
  await bumpOp(db,'card_reward_device_cap','exemption','replay');
  return c.json(await memberDetail(c.env,target),200);
 }
 const now=Date.now();
 await mutate(()=>db.batch([
  db.prepare(`INSERT INTO quota_device_exemptions(member_id,reason,granted_by,operation_id,created_at,revoked_at,revoked_by,revoke_reason)
   VALUES(?,?,?,?,?,NULL,NULL,NULL)
   ON CONFLICT(member_id) DO UPDATE SET reason=excluded.reason,granted_by=excluded.granted_by,operation_id=excluded.operation_id,created_at=excluded.created_at,revoked_at=NULL,revoked_by=NULL,revoke_reason=NULL`)
   .bind(target,reason,member.id,op,now),
  auditStmt(db,{subjectKind:'quota_device_exemption',subjectId:target,actorMemberId:member.id,actorKind:'human',action:'grant',reason,after:{active:true},operationId:op,now}),
 ]));
 await bumpOp(db,'card_reward_device_cap','exemption','granted');
 return c.json(await memberDetail(c.env,target),201);
});

moderationRoutes.delete('/v1/moderation/members/:handle/device-quota-exemption',async c=>{
 const member=await requireReviewer(c);const db=c.env.DB;
 const target=await targetOf(c,member.id);
 const b=await c.req.json<Record<string,unknown>>();const reason=reasonOf(b.reason);const op=operationOf(b.operationId);
 const prior=await db.prepare("SELECT subject_kind,subject_id,action,reason FROM audit_log WHERE actor_member_id=? AND operation_id=?").bind(member.id,op).first<{subject_kind:string;subject_id:string;action:string;reason:string|null}>();
 if(prior){
  if(prior.subject_kind!=='quota_device_exemption'||prior.subject_id!==target||prior.action!=='revoke'||prior.reason!==reason)throw new HttpError(409,'moderation_conflict');
  await bumpOp(db,'card_reward_device_cap','exemption','replay');
  return c.json(await memberDetail(c.env,target),200);
 }
 const now=Date.now();
 await mutate(()=>db.batch([
  db.prepare('UPDATE quota_device_exemptions SET revoked_at=?,revoked_by=?,revoke_reason=? WHERE member_id=? AND revoked_at IS NULL')
   .bind(now,member.id,reason,target),
  auditStmt(db,{subjectKind:'quota_device_exemption',subjectId:target,actorMemberId:member.id,actorKind:'human',action:'revoke',reason,after:{active:false},operationId:op,now}),
 ]));
 await bumpOp(db,'card_reward_device_cap','exemption','revoked');
 return c.json(await memberDetail(c.env,target),200);
});
