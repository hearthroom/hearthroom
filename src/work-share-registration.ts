import {CARD_NUMBER,getCard,upsertCard,type CardRow} from './cards';
import {managedWork} from './work-policy';
import {resolveMember} from './members';
import {upstream,type UpstreamRole} from './upstream';
import {readCurrentWorkPolicies} from './work-read';
import {type Env,HttpError} from './types';
import { DEFAULT_PROVIDER } from './providers';
import { assertNotPermanentlyRemoved } from './permanent-removal';


// A legacy public link can acquire a stable social identity without becoming a
// policy enrollment or a publication. No caller-supplied author/content is used.
export async function registerLegacyShare(env:Env,source:string,canReadUnreviewed:()=>Promise<boolean>):Promise<CardRow|null>{
 // 卡號查不到就是沒這張卡；只有上游的卡片 ID 才值得去上游問
 if(CARD_NUMBER.test(source))throw new HttpError(404,'card not found');
 try {
  await assertNotPermanentlyRemoved(env.DB,DEFAULT_PROVIDER,source);
 } catch (error) {
  if(error instanceof HttpError && error.message==='visibility_restricted')throw new HttpError(404,'card not found');
  throw error;
 }
 // A confirmed private work may have no card row yet. Only its author can read it,
 // through the caller's fallback; an unconfirmed change keeps the retry answer below.
 const local=await managedWork(env.DB,DEFAULT_PROVIDER,source);
 if(local?.access==='private'&&local.restriction==='none'&&local.sync_state==='complete'&&local.moderation_revision===local.confirmed_moderation_revision)return null;
 const [authority]=await readCurrentWorkPolicies(env,[{sourceRoleId:source,workId:'00000000-0000-0000-0000-000000000000',targetRoleId:source}]);
 if(authority.managed)throw new HttpError(503,'visibility_sync_pending');
 // A private source may still be read by its authenticated author. The caller
 // handles that fallback without creating a public community registration.
 if(!authority.targetReadable)return null;
 if(authority.shareRoleId!==source)throw new HttpError(404,'card not found');
 if(!await canReadUnreviewed())throw new HttpError(403,'adult_content',undefined,{reason:'unrated'});
 // Link-readable by policy but hidden from anonymous content reads (test accounts):
 // nothing to register, and the caller's author fallback still applies.
 const role=await upstream.fetchRole(env,source,DEFAULT_PROVIDER).catch(error=>{if(error instanceof HttpError&&error.status===404)return null;throw error;});
 if(!role)return null;
 if(role.roleId!==source||!Number.isSafeInteger(role.authorNumId)||role.authorNumId<1||role.creationMethod!=='hearthroom')throw new HttpError(404,'card not found');
 const blocked=await env.DB.prepare(`SELECT public_blocked FROM moderation_state WHERE provider='${DEFAULT_PROVIDER}' AND source_role_id=?`).bind(source).first<{public_blocked:number}>();
 if(blocked?.public_blocked)throw new HttpError(404,'card not found');
 const member=await resolveMember(env.DB,DEFAULT_PROVIDER,role.authorNumId,Date.now());
 await env.DB.prepare("INSERT OR IGNORE INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),member,DEFAULT_PROVIDER,source,Date.now()).run();
 await upsertCard(env.DB,role,0,{status:'unlisted',preserveExisting:true,additionalWrites:cardId=>[
  env.DB.prepare("UPDATE cards SET rating='R' WHERE id=? AND registered_at=0 AND approved_version_id IS NULL").bind(cardId),
 ]});
 const row=await getCard(env.DB,source,DEFAULT_PROVIDER);if(!row)throw new HttpError(503,'visibility_sync_pending');return row;
}

/** A managed work always needs a card row before anything beyond its author's draft can use it.
 * The caller has verified the author; the row stays unlisted from every public surface. */
export async function registerPrivateDraft(db:D1Database,role:UpstreamRole,adult:boolean):Promise<void>{
 await upsertCard(db,role,0,{status:'unshared',preserveExisting:true,...(adult?{additionalWrites:(cardId:string)=>[
  db.prepare("UPDATE cards SET rating='R' WHERE id=? AND registered_at=0 AND approved_version_id IS NULL").bind(cardId),
 ]}:{})});
}
