import {HttpError} from './types';
import { hashSession, requestSiteSession, siteSessionCookie, type SiteSessionRead } from './session-read';
import { DEFAULT_PROVIDER } from './providers';


/** Server-owned member classification, also usable by scheduled delivery. */
export async function assertNormalMember(db:D1Database,...ids:(string|null|undefined)[]):Promise<void>{
 const values=[...new Set(ids.filter((id):id is string=>!!id))];
 if(!values.length)return;
 const row=await db.prepare(`SELECT 1 FROM members WHERE (account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=members.id)) AND id IN(SELECT value FROM json_each(?)) LIMIT 1`).bind(JSON.stringify(values)).first();
 if(row)throw new HttpError(403,'test_account_operation_not_allowed');
}
// Resolve both identities from the indexed exclusion set. Keep the small fence
// outside the members lookup even after ANALYZE changes the join estimates.
const EXCLUDED_MEMBERS_CTE = `excluded_members AS MATERIALIZED (
 SELECT id FROM members WHERE account_class='test'
 UNION SELECT m.id FROM legacy_account_fence f CROSS JOIN members m ON m.id=f.member_id
 )`;
const EXCLUDED_AUTHOR_KEYS = `SELECT i.provider,i.external_id FROM excluded_members em CROSS JOIN member_identities i ON i.member_id=em.id
 UNION SELECT x.provider,x.external_id FROM excluded_members em CROSS JOIN member_connections x ON x.owner_member_id=em.id`;
export const EXCLUDED_AUTHOR_CTES = `${EXCLUDED_MEMBERS_CTE}, excluded_authors AS MATERIALIZED (
 ${EXCLUDED_AUTHOR_KEYS}
 )`;

export async function excludedAuthorKeys(db:D1Database):Promise<Set<string>>{
 // Test and retired subjects are a small indexed set. Resolve their identities once,
 // rather than re-reading cards by primary key or repeating across aggregate batches.
 const rows=await db.prepare(`WITH ${EXCLUDED_MEMBERS_CTE} ${EXCLUDED_AUTHOR_KEYS}`)
  .all<{provider:string;external_id:string}>();
 return new Set(rows.results.map(r=>`${r.provider}\0${r.external_id}`));
}
const EXCLUDED_AUTHOR_MEMO_MS = 300_000;
type ExcludedAuthorMemo = { at: number; revision: number; keys: ReadonlySet<string> };
const excludedAuthorMemo = new WeakMap<D1Database, ExcludedAuthorMemo>();
async function cachedExcludedAuthorKeys(db: D1Database, binding: D1Database): Promise<ReadonlySet<string>> {
 const cached = excludedAuthorMemo.get(binding), now = Date.now();
 if(cached && now-cached.at<EXCLUDED_AUTHOR_MEMO_MS){
  const current = await db.prepare('SELECT revision FROM excluded_author_revision WHERE id=1').first<{revision:number}>();
  if(current?.revision===cached.revision)return cached.keys;
 }
 // Read the generation and its keys in one SQLite snapshot. A replica that
 // returns an older generation cannot replace a newer isolate entry.
 const {results} = await db.prepare(`WITH ${EXCLUDED_AUTHOR_CTES}
  SELECT provider,external_id,NULL AS revision FROM excluded_authors
  UNION ALL SELECT NULL,NULL,revision FROM excluded_author_revision WHERE id=1`)
  .all<{provider:string|null;external_id:string|null;revision:number|null}>();
 const keys = new Set(results.flatMap(row => row.provider!==null && row.external_id!==null ? [`${row.provider}\0${row.external_id}`] : []));
 const revision = results.find(row => row.revision!==null)?.revision;
 const latest = excludedAuthorMemo.get(binding);
 if(revision!=null && (!latest || revision>latest.revision || (revision===latest.revision && now>=latest.at))){
  excludedAuthorMemo.set(binding,{at:now,revision,keys});
 }
 return keys;
}

export async function testCardIdsForRows(
 db:D1Database,
 rows:readonly {id:string|number;provider:string;author_num_id:number}[],
 preloaded?:ReadonlySet<string>,
 binding?:D1Database,
):Promise<Set<string>>{
 if(!rows.length)return new Set();
 const excluded=preloaded??await (binding?cachedExcludedAuthorKeys(db,binding):excludedAuthorKeys(db));
 if(!excluded.size)return new Set();
 const out=new Set<string>();
 for(const r of rows){
  if(excluded.has(`${r.provider}\0${r.author_num_id}`))out.add(String(r.id));
 }
 return out;
}
export async function testCardIds(db:D1Database,ids:string[]):Promise<Set<string>>{
 if(!ids.length)return new Set();
 // A single-card lookup is cheaper with direct indexed owner seeks. The set-based
 // query pays off on page-sized batches; keep detail/shortcut checks on the small path.
 if(ids.length<=8){
  const rows=await db.prepare(`SELECT c.id FROM cards c JOIN members m ON m.id IN(
   (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
   (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)))
   WHERE c.id IN(SELECT value FROM json_each(?)) AND (m.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id))`)
   .bind(JSON.stringify(ids)).all<{id:string}>();
  return new Set(rows.results.map(r=>String(r.id)));
 }
 // Test and retired subjects are a small indexed set. Resolve their identities once,
 // rather than resolving both possible owners again for every card in a page.
 // Both identity paths remain excluded even when a connection overrides display ownership.
 const rows=await db.prepare(`WITH ${EXCLUDED_AUTHOR_CTES}
 SELECT c.id FROM cards c WHERE c.id IN(SELECT value FROM json_each(?))
 AND (c.provider,CAST(c.author_num_id AS TEXT)) IN(SELECT provider,external_id FROM excluded_authors)`)
 .bind(JSON.stringify(ids)).all<{id:string}>();
 return new Set(rows.results.map(r=>String(r.id)));
}
/** n is always a trusted SQL alias, never request input. */
export const eligibleNotification=(n='n')=>`NOT EXISTS(SELECT 1 FROM members qa WHERE (qa.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=qa.id)) AND qa.id IN (${n}.member_id,${n}.actor_id,${n}.author_id))
 AND NOT EXISTS(SELECT 1 FROM community_card_owners qo JOIN members qm ON qm.id=qo.member_id WHERE qo.card_id=${n}.card_id AND (qm.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=qm.id)))`;
export async function isTestUpstreamAccount(db:D1Database,...numbers:(number|undefined)[]):Promise<boolean>{
 const ids=numbers.filter((n):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0).map(String);
 if(!ids.length)return false;
 if(await db.prepare('SELECT 1 FROM legacy_account_fence WHERE CAST(public_no AS TEXT) IN(SELECT value FROM json_each(?)) LIMIT 1').bind(JSON.stringify(ids)).first())return true;
 return !!await db.prepare(`SELECT 1 FROM members m JOIN member_identities i ON m.id IN(i.member_id,(SELECT owner_member_id FROM member_connections WHERE provider=i.provider AND external_id=i.external_id)) WHERE i.provider='${DEFAULT_PROVIDER}' AND i.external_id IN(SELECT value FROM json_each(?)) AND (m.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)) LIMIT 1`).bind(JSON.stringify(ids)).first();
}

export async function assertPublicSource(db:D1Database,provider:string,source:string):Promise<void>{
 const cards=await db.prepare('SELECT CAST(id AS TEXT) AS id FROM cards WHERE provider=? AND source_role_id=?').bind(provider,source).all<{id:string}>();
 if((await testCardIds(db,cards.results.map(r=>r.id))).size)throw new HttpError(403,'test_account_operation_not_allowed');
 const work=await db.prepare('SELECT member_id FROM works WHERE source_provider=? AND source_role_id=?').bind(provider,source).first<{member_id:string}>();
 if(work)await assertNormalMember(db,work.member_id);
}

/** Exclusion only: invalid, paused and old-generation sessions never become measurable guests. */
export async function qaSessionHint(req:Request,db:D1Database,scope?:SiteSessionRead):Promise<boolean>{
 const raw=siteSessionCookie(req.headers.get('Cookie')??undefined);
 if(!raw||raw.length>512)return false;
 if(scope){
  const row=await requestSiteSession(db,raw,scope,true);
  return !!(row?.qa_member || row?.qa_receipt);
 }
 const tokenHash=await hashSession(raw);
 return !!await db.prepare(`SELECT 1 FROM qa_session_exclusion WHERE token_hash=?1 AND expires_at>?2
 UNION ALL SELECT 1 FROM account_sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=?1 AND (m.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)) LIMIT 1`).bind(tokenHash,Date.now()).first();
}
