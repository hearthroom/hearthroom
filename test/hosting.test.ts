import { env, SELF } from 'cloudflare:test';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { GENERAL_RATING, ADULT_RATING, ratingBody, resetDb, role, makeMember, makeReviewer, reviewOn, reviewOff } from './helpers';
import { submitHosted, hostingDecision, hostGateway } from '../src/hosting';
import { claim, stamp, statusAmong } from '../src/review';
import { getCard } from '../src/cards';
import { upstream } from '../src/upstream';
import { opsMetrics } from '../src/ops-metrics';

beforeEach(resetDb);
afterEach(()=>{vi.restoreAllMocks();reviewOff();delete (env as {HOSTING_SERVICE_KEY?:string}).HOSTING_SERVICE_KEY;delete (env as {HOSTING_SERVICE_KEY_RETIRED?:string}).HOSTING_SERVICE_KEY_RETIRED;});
it('reviews the sealed revision once, keeps published version during updates, and revokes on withdrawal',async()=>{
 const memberId=await makeMember(10001);
 const me=role({roleId:'draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,roleId,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...me,roleId:id,names:{...me.names,zh:'Frozen title'}}));
 const read=vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'PRIVATE'.repeat(600)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 const input={memberId,account:10001,role:me,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()};
 const first=await submitHosted(env,input);
 expect(read.mock.calls.map(call=>call[2])).toEqual([me.roleId,first.hostedRevisionId]);
 expect((await hostingDecision(env.DB,first.versionId)).status).toBe('pending');
 expect(await env.DB.prepare('SELECT total_chars,setting_chars FROM card_quality_lengths WHERE version_id=?').bind(first.versionId).first())
   .toEqual({total_chars:4000,setting_chars:4000});
 expect(await submitHosted(env,input)).toEqual(first);
 expect(hostGateway.seal).toHaveBeenCalledTimes(1);
 await expect(submitHosted(env,{...input,rating:ADULT_RATING})).rejects.toThrow('hosting_operation_conflict');
 await expect(submitHosted(env,{...input,operationId:crypto.randomUUID()})).rejects.toThrow('submission_pending');
 const sub=await env.DB.prepare('SELECT id FROM review_submissions').first<{id:string}>();
 for (const reviewer of ['first','second']){
  await claim(env.DB,sub!.id,reviewer,Date.now());
  if((await stamp(env.DB,{submissionId:sub!.id,memberId:reviewer,verdict:'approve',note:'',now:Date.now()})).submission.status!=='pending')break;
 }
 expect((await hostingDecision(env.DB,first.versionId)).status).toBe('approved');
 const second=await submitHosted(env,{...input,operationId:crypto.randomUUID(),rating:ADULT_RATING});
 expect(second.versionId).not.toBe(first.versionId);
 expect((await statusAmong(env.DB,['draft'])).get('draft')).toMatchObject({status:'approved',updateStatus:'pending'});
 expect((await getCard(env.DB,'draft','arkolink'))?.status).toBe('approved');
 expect((await hostingDecision(env.DB,first.versionId)).status).toBe('approved');
 const update=await env.DB.prepare("SELECT id FROM review_submissions WHERE status='pending'").first<{id:string}>();
 const adultReviewer = await makeReviewer(20003);
 await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id=?").bind(Date.now(),adultReviewer).run();
 await claim(env.DB,update!.id,adultReviewer,Date.now());
 await stamp(env.DB,{submissionId:update!.id,memberId:adultReviewer,verdict:'reject',note:'revise',now:Date.now()});
 expect((await hostingDecision(env.DB,first.versionId)).status).toBe('approved');
 expect((await hostingDecision(env.DB,second.versionId)).status).toBe('rejected');
 expect((await getCard(env.DB,'draft','arkolink'))?.rating).toBe('G');
 await env.DB.prepare("DELETE FROM cards WHERE source_role_id='draft'").run();
 expect((await hostingDecision(env.DB,first.versionId)).status).toBe('revoked');
});
it('a failed seal remains retryable and concurrent retries leave only one private snapshot',async()=>{
 const memberId=await makeMember(10001);
 const me=role({roleId:'draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockRejectedValueOnce(new DOMException('Seal deadline exceeded','TimeoutError')).mockImplementation(async(_env,_token,_id,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...me,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'字'.repeat(3001)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 const input={memberId,account:10001,role:me,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()};
 await expect(submitHosted(env,input)).rejects.toMatchObject({status:503,message:'visibility_sync_pending',extra:{reason:'submission_not_sent'}});
 const failed=await env.DB.prepare('SELECT version_id,state,submission_id FROM hosting_versions WHERE operation_id=?').bind(input.operationId).first();
 expect(failed).toMatchObject({state:'failed',submission_id:null});
 expect((await env.DB.prepare('SELECT count(*) n FROM review_submissions').first<{n:number}>())?.n).toBe(0);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_publication_recovery_total{operation="submit",outcome="seal_timeout"} 1');
 const results=await Promise.all([submitHosted(env,input),submitHosted(env,input)]);
 expect(results[0]).toEqual(results[1]);
 expect(results[0]?.versionId).toBe(failed?.version_id);
 expect((await env.DB.prepare('SELECT count(*) n FROM review_snapshots').first<{n:number}>())?.n).toBe(1);
 expect((await env.DB.prepare('SELECT count(*) n FROM review_submissions').first<{n:number}>())?.n).toBe(1);
});

it.each(['arkolink','arkolink'] as const)('HTTP submits a private %s draft and exposes only approved hosted choices',async(provider)=>{
 (env as {HOSTING_SERVICE_KEY?:string}).HOSTING_SERVICE_KEY='fixture';(env as {HOSTING_SERVICE_KEY_RETIRED?:string}).HOSTING_SERVICE_KEY_RETIRED='luna-fixture';reviewOn();
 vi.spyOn(upstream,'fetchMe').mockResolvedValue({accountNumId:10001});
 vi.spyOn(upstream,'fetchRole').mockImplementation(async(_env,id)=>{if(id==='private-draft')throw new Error('private draft');return role({roleId:id,authorNumId:10001})});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,_id,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>role({roleId:id,authorNumId:10001}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'字'.repeat(3001)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 const headers={Authorization:'Bearer author','X-Provider':provider,'Content-Type':'application/json'};
 const submissionBody=JSON.stringify({roleId:'private-draft',...ratingBody(false),operationId:crypto.randomUUID()});
 const response=await SELF.fetch('https://c.test/v1/cards',{method:'POST',headers,body:submissionBody});
 expect(response.status).toBe(201);
 expect(upstream.fetchRole).not.toHaveBeenCalled();
 const result=await response.json() as {versionId:string};
 const sub=await env.DB.prepare('SELECT id FROM review_submissions').first<{id:string}>();
 expect(result).toMatchObject({submissionId:sub!.id,submissionStatus:'pending'});
 for(const memberId of ['a','b']){await claim(env.DB,sub!.id,memberId,Date.now());if((await stamp(env.DB,{submissionId:sub!.id,memberId,verdict:'approve',note:'',now:Date.now()})).submission.status!=='pending')break;}
 const replay=await SELF.fetch('https://c.test/v1/cards',{method:'POST',headers,body:submissionBody});
 expect(replay.status).toBe(200);expect(await replay.json()).toMatchObject({submissionId:sub!.id,submissionStatus:'approved',versionId:result.versionId});
 const decision=await SELF.fetch('https://c.test/v1/hosting/versions/'+result.versionId+'/decision');
 expect(decision.headers.get('cache-control')).toContain('no-store');
 const receipt=await decision.json() as {hostedRevisionId:string};
 const choices=await SELF.fetch('https://c.test/v1/cards/'+receipt.hostedRevisionId+'/platforms',{headers});
 expect(await choices.json()).toEqual({platforms:[{provider,roleId:receipt.hostedRevisionId,playable:true}]});
 const publicCard=await SELF.fetch('https://c.test/v1/cards/'+receipt.hostedRevisionId,{headers});
 expect(publicCard.status).toBe(200);
 expect((await publicCard.json() as {roleId:string}).roleId).toBe(receipt.hostedRevisionId);
});
it('a failed review transaction cannot consume a listing slot or leave an empty card',async()=>{
 const memberId=await makeMember(10001);
 const me=role({roleId:'draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,_id,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...me,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'字'.repeat(3001)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 await env.DB.prepare("CREATE TRIGGER fixture_snapshot_failure BEFORE INSERT ON review_snapshots BEGIN SELECT RAISE(ABORT,'fixture_failure'); END").run();
 try {
  await expect(submitHosted(env,{memberId,account:10001,role:me,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()})).rejects.toThrow();
  expect((await env.DB.prepare('SELECT count(*) n FROM cards').first<{n:number}>())?.n).toBe(0);
  expect((await env.DB.prepare('SELECT count(*) n FROM card_registrations').first<{n:number}>())?.n).toBe(0);
 } finally { await env.DB.prepare('DROP TRIGGER fixture_snapshot_failure').run(); }
});

it('never caches an unknown review version decision',async()=>{
 const response=await SELF.fetch('https://c.test/v1/hosting/versions/'+crypto.randomUUID()+'/decision');
 expect(response.status).toBe(404);
 expect(await response.json()).toEqual({error:'version_not_found'});
 expect(response.headers.get('cache-control')).toContain('no-store');
});

it('revalidates a concurrent completed operation before returning its pending receipt',async()=>{
 const memberId=await makeMember(10001),me=role({roleId:'race-draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,_role,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...me,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'fixture'.repeat(600)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 const input={memberId,account:10001,role:me,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()};
 const receipt=await submitHosted(env,input);
 // Deterministically represent the first read preceding another request's commit.
 const staleOnce=()=>{
  let stale=true;
  return new Proxy(env.DB,{get(db,key){
   if(key==='prepare')return (sql:string)=>{
    const statement=db.prepare(sql);
    if(sql==='SELECT * FROM hosting_versions WHERE member_id=? AND operation_id=?'&&stale){
     stale=false;return {bind:()=>({first:async()=>null})};
    }
    return statement;
   };
   const value=Reflect.get(db,key);return typeof value==='function'?value.bind(db):value;
  }});
 };
 await expect(submitHosted({...env,DB:staleOnce()},{...input,updateKind:'major',updateNote:'新增第二章劇情和兩條支線'})).rejects.toThrow('hosting_operation_conflict');
 expect(await submitHosted({...env,DB:staleOnce()},input)).toEqual(receipt);
});
it('an author update cannot go below the rating floor a manager set',async()=>{
 const memberId=await makeMember(10001);
 const me=role({roleId:'draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,roleId,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...me,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'PRIVATE'.repeat(600)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 const input={memberId,account:10001,role:me,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()};
 await submitHosted(env,input);
 const card=await env.DB.prepare("SELECT card_id FROM review_submissions").first<{card_id:number}>();
 await env.DB.prepare("INSERT INTO review_rating_floors(card_id,rating,reason,set_by,set_at) VALUES(?, 'R', 'test', 'm', 0)").bind(card!.card_id).run();
 await env.DB.prepare("UPDATE review_submissions SET status='superseded'").run();
 await expect(submitHosted(env,{...input,operationId:crypto.randomUUID()})).rejects.toMatchObject({status:409,message:'rating_r18_locked'});
 expect(await env.DB.prepare("SELECT 1 FROM review_submissions WHERE status='pending'").first()).toBeNull();
});
it('rolls back a lower submission when the author saves an R18 draft during sealing',async()=>{
 const memberId=await makeMember(10001);
 const draft=role({roleId:'race-draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,_roleId,workId,versionId)=>{
  const {writeAuthorRatingDraft}=await import('../src/author-rating');
  await writeAuthorRatingDraft(env.DB,memberId,'arkolink',draft.roleId,ADULT_RATING,Date.now());
  return {workId,versionId,hostedRevisionId:'sealed-'+versionId};
 });
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...draft,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'PRIVATE'.repeat(600)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 await expect(submitHosted(env,{memberId,account:10001,role:draft,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()})).rejects.toMatchObject({status:409,message:'rating_r18_locked'});
 expect(await env.DB.prepare("SELECT id FROM review_submissions").first()).toBeNull();
 expect(await env.DB.prepare("SELECT 1 FROM card_registrations WHERE source_role_id=?").bind(draft.roleId).first()).toBeNull();
});

it('a manager correction reaches a pending hosted submission and survives approval and re-review',async()=>{
 const memberId=await makeMember(10001);
 const me=role({roleId:'draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_env,_token,roleId,workId,versionId)=>({workId,versionId,hostedRevisionId:'sealed-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,_token,id)=>({...me,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'PRIVATE'.repeat(600)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 await submitHosted(env,{memberId,account:10001,role:me,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()});
 const sub=await env.DB.prepare('SELECT id,card_id FROM review_submissions').first<{id:string;card_id:number}>();
 const {correctRating}=await import('../src/rating-correction');
 const reviewer = await makeReviewer(20001);
 await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id=?").bind(Date.now(),reviewer).run();
 await correctRating(env.DB,{cardId:sub!.card_id,rating:'R',reason:'分級不符',memberId:reviewer,operationId:crypto.randomUUID(),now:Date.now(),requirePublished:false});
 // 待審單提到下限，審核員的年齡門檻看得到
 expect((await env.DB.prepare('SELECT rating FROM review_submissions WHERE id=?').bind(sub!.id).first<any>()).rating).toBe('R');
 await claim(env.DB,sub!.id,reviewer,Date.now());
 await stamp(env.DB,{submissionId:sub!.id,memberId:reviewer,verdict:'approve',note:'',now:Date.now()});
 expect((await getCard(env.DB,'draft','arkolink'))?.rating).toBe('R');
 // 任何路徑把卡片分級寫低，都會被提回下限
 await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(sub!.card_id).run();
 expect((await getCard(env.DB,'draft','arkolink'))?.rating).toBe('R');
 // 待審單的分級除了提到下限以外仍然不可改
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at,rating) SELECT 'p2',card_id,provider,source_role_id,'re','pending',content_hash,0,'R' FROM review_submissions WHERE id=?").bind(sub!.id).run();
 await expect(env.DB.prepare("UPDATE review_submissions SET rating='G' WHERE id='p2'").run()).rejects.toThrow('hosted_revision_immutable');
});
