import {workPolicyGateway,type WorkPolicyReceipt} from '../src/work-policy';
import { createExecutionContext, env, SELF, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../src/index';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { GENERAL_RATING, reviewUpstream, sealedReads, settingsReads, resetDb, makeMember, makeReviewer, makeAgent, role, identities, bearer, restoreUpstream, appAdmins } from './helpers';
import { upstream } from '../src/upstream';
import { upsertCard } from '../src/cards';

let card: string;
const request = (path: string, token = 'r1', body?: unknown) => SELF.fetch('https://c.test/v1/moderation' + path, {
  method: body ? 'POST' : 'GET', headers: { ...bearer(token), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const proposal = (action: string, token = 'r1') => request('/cases', token, { cardId: card, action, reason: 'A specific review reason', operationId: crypto.randomUUID(), ...(action==='delist'?{confirmImmediateDelist:true}:{}) });
beforeEach(async () => {
  await resetDb();
  await makeMember(10001);
  await makeReviewer(2); await makeReviewer(3); await makeReviewer(4);
  identities({author:10001,r1:2,r2:3,manager:4});
  card = (await upsertCard(env.DB, role({roleId:'reviewed',name:'Synthetic card',authorNumId:10001}), Date.now())).id;
});
afterEach(() => { restoreUpstream(); vi.restoreAllMocks(); });
it('returns an empty card search for an oversized LIKE pattern', async () => {
 const response=await request('/cards?q='+encodeURIComponent('字'.repeat(30)));
 expect(response.status).toBe(200);
 expect(await response.json()).toEqual({items:[],hasNext:false});
});
it('distinguishes completed reviewer deletions from ordinary blocks in search and detail', async () => {
  const db = env.DB;
  const check = async (reviewerDeleted:boolean) => {
    const expected = {publicBlocked:true, reviewerDeleted};
    expect(await (await request('/cards?q='+card)).json()).toMatchObject({items:[expected]});
    expect(await (await request('/cards/'+card)).json()).toMatchObject({card:expected});
  };
  await db.prepare("UPDATE cards SET public_blocked=1 WHERE id=?").bind(card).run();
  await check(false);
  await db.prepare(`INSERT INTO reviewer_card_deletions
    (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
    SELECT 'test-removal',id,provider,source_role_id,'member-2','internal',1,'hiding',1 FROM cards WHERE id=?`).bind(card).run();
  await check(false);
  for (const state of ['hidden','restoring','restored']) {
    await db.prepare("UPDATE reviewer_card_deletions SET state=? WHERE card_id=?").bind(state,card).run();
    await check(state!=='restored');
  }
});

async function legacyDelist() {
  const id = crypto.randomUUID();
  const operationId = crypto.randomUUID();
  const reason = 'Original proposal';
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO moderation_state(provider,source_role_id) VALUES('arkolink','reviewed')"),
    env.DB.prepare(`INSERT INTO moderation_cases
      (id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
      SELECT ?,'arkolink','reviewed',reviewed_hash,'Synthetic card','member-10001','delist',?,'member-2',?,?,1,rating,'{}'
      FROM cards WHERE id=?`).bind(id,reason,operationId,now,card),
    env.DB.prepare("INSERT INTO moderation_votes VALUES(?,'member-2','confirm',?,?)").bind(id,reason,now),
  ]);
  return {id,operationId,reason};
}
it('one reviewer delists with a durable audit, keeps direct sharing, and can request restoration', async () => {
  const lists = ['?zone=all&sort=day', '?zone=all&q=Synthetic'].map(q => 'https://c.test/v1/cards'+q);
  for (const url of lists) {
    expect((await SELF.fetch(url).then(r=>r.json()) as any).items).toHaveLength(1);
    expect((await SELF.fetch(url)).headers.get('X-Cache')).toBe('hit');
  }
  const suggestions = () => SELF.fetch('https://c.test/v1/suggest?zone=all&q=Synthetic').then(r=>r.json()) as Promise<{cards: unknown[]}>;
  expect((await suggestions()).cards).toHaveLength(1);
  const body = {cardId:card, action:'delist', confirmImmediateDelist:true, reason:'  Specific quality issue  ', operationId:crypto.randomUUID()};
  const res = await request('/cases','r1',body);
  expect(res.status).toBe(201);
  const c = await res.json() as any;
  expect(c.createdAt).toBeGreaterThan(0);
  expect(c).toMatchObject({status:'confirmed', reason:'Specific quality issue', decidedAt:c.createdAt, createdByMe:true});
  expect(await env.DB.prepare('SELECT created_by,reason,decided_at FROM moderation_cases WHERE id=?').bind(c.id).first()).toEqual({
    created_by:'member-2', reason:'Specific quality issue', decided_at:c.createdAt,
  });
  expect(await env.DB.prepare('SELECT member_id,vote,created_at FROM moderation_votes WHERE case_id=?').bind(c.id).all().then(r=>r.results))
    .toEqual([{member_id:'member-2',vote:'confirm',created_at:c.createdAt}]);
  expect(await request('/cases','r1',body).then(r=>r.json())).toEqual(c);
  expect((await request(`/cases/${c.id}/vote`,'r2',{vote:'confirm',reason:'Extra vote'})).status).toBe(409);
  expect((await request('/cases','r2').then(r=>r.json()) as any).items).toHaveLength(0);
  for (const url of lists) {
    const removed = await SELF.fetch(url);
    expect(removed.headers.get('X-Cache')).toBe('miss');
    expect((await removed.json() as any).items).toHaveLength(0);
  }
  expect((await suggestions()).cards).toHaveLength(0);
  expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(200);
  expect((await request(`/cards/${card}`).then(r=>r.json()) as any).card).toMatchObject({boardHidden:true,publicBlocked:false});
  expect(await SELF.fetch('https://c.test/metrics').then(r=>r.text())).toContain('hearthroom_moderation_requests_total{operation="propose",outcome="success"}');
  const restore = await proposal('restore_listing').then(r=>r.json()) as any;
  expect(restore.status).toBe('pending');
  expect((await request(`/cases/${restore.id}/vote`,'r1',{vote:'confirm',reason:'Same reviewer'})).status).toBe(409);
  expect((await request(`/cases/${restore.id}/vote`,'r2',{vote:'confirm',reason:'Issue resolved'})).status).toBe(200);
  expect((await SELF.fetch(lists[0]).then(r=>r.json()) as any).items).toHaveLength(1);
});
it('rejects a stale workbench request that did not confirm immediate delisting', async () => {
  const body = {cardId:card, action:'delist', reason:'Expected peer approval', operationId:crypto.randomUUID()};
  const res = await request('/cases','r1',body);
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({error:'moderation_conflict'});
  expect(await env.DB.prepare('SELECT board_hidden FROM cards WHERE id=?').bind(card).first()).toEqual({board_hidden:0});
  expect(await env.DB.prepare('SELECT count(*) n FROM moderation_cases').first()).toEqual({n:0});
});
it('requires a fresh explicit delist to replace a pre-existing pending proposal', async () => {
  const legacy = await legacyDelist();
  expect((await request('/cases','r1',{...legacy,cardId:card,action:'delist'}).then(r=>r.json()) as any).status).toBe('pending');
  expect(await env.DB.prepare('SELECT board_hidden FROM cards WHERE id=?').bind(card).first()).toEqual({board_hidden:0});
  const res = await proposal('delist');
  expect(res.status).toBe(201);
  const applied = await res.json() as any;
  expect(applied).toMatchObject({status:'confirmed',reason:'A specific review reason'});
  expect(applied.id).not.toBe(legacy.id);
  expect(await env.DB.prepare('SELECT status,reason,resolved_by,resolution FROM moderation_cases WHERE id=?').bind(legacy.id).first()).toEqual({
    status:'dismissed', reason:legacy.reason, resolved_by:'member-2', resolution:'moderation.resolution.replacedByDelist',
  });
  expect((await request('/cases','r2').then(r=>r.json()) as any).items).toHaveLength(0);
});
it('keeps the existing manager resolution path for a disputed legacy delist', async () => {
  const legacy = await legacyDelist();
  expect((await request(`/cases/${legacy.id}/vote`,'r2',{vote:'oppose',reason:'Needs resolution'})).status).toBe(200);
  expect((await proposal('delist')).status).toBe(409);
  expect(await env.DB.prepare('SELECT status FROM moderation_cases WHERE id=?').bind(legacy.id).first()).toEqual({status:'disputed'});
  expect(await env.DB.prepare('SELECT board_hidden FROM cards WHERE id=?').bind(card).first()).toEqual({board_hidden:0});
});
it('rejects a delist when the rating changes after authorization and preserves the legacy proposal', async () => {
  const legacy = await legacyDelist();
  let interleaved = false;
  const db = new Proxy(env.DB,{
    get(target,key) {
      if(key==='withSession')return (...args:Parameters<D1Database['withSession']>)=>new Proxy(target.withSession(...args),{
        get(session, name) {
          if(name==='batch')return async (statements:D1PreparedStatement[])=>{
            await target.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(card).run();
            interleaved = true;
            return session.batch(statements);
          };
          const value=Reflect.get(session,name,session);
          return typeof value==='function'?value.bind(session):value;
        },
      });
      const value=Reflect.get(target,key,target);
      return typeof value==='function'?value.bind(target):value;
    },
  });
  const ctx=createExecutionContext();
  const res=await worker.fetch(new Request('https://c.test/v1/moderation/cases',{
    method:'POST',headers:{...bearer('r1'),'Content-Type':'application/json'},
    body:JSON.stringify({cardId:card,action:'delist',reason:'Quality issue',operationId:crypto.randomUUID(),confirmImmediateDelist:true}),
  }),{...env,DB:db},ctx);
  await waitOnExecutionContext(ctx);
  expect(interleaved).toBe(true);
  expect(res.status).toBe(409);
  expect(await env.DB.prepare('SELECT board_hidden,rating FROM cards WHERE id=?').bind(card).first()).toEqual({board_hidden:0,rating:'R'});
  expect(await env.DB.prepare('SELECT status FROM moderation_cases WHERE id=?').bind(legacy.id).first()).toEqual({status:'pending'});
});
it('accepts just one of two simultaneous delists for the same listed card', async () => {
  const responses = await Promise.all(['r1','r2'].map(token=>proposal('delist',token)));
  expect(responses.map(r=>r.status).sort()).toEqual([201,409]);
  expect(await env.DB.prepare("SELECT count(*) n FROM moderation_cases WHERE action='delist' AND status='confirmed'").first()).toEqual({n:1});
});
it('one severe report immediately blocks public links, a dispute stays blocked until independent manager resolution',async()=>{
  const listUrl='https://c.test/v1/cards?zone=all';
  await SELF.fetch(listUrl);
  expect((await SELF.fetch(listUrl)).headers.get('X-Cache')).toBe('hit');
  const res=await proposal('suspend');expect(res.status).toBe(201);const c=await res.json() as any;
  const removed=await SELF.fetch(listUrl);
  expect(removed.headers.get('X-Cache')).toBe('miss');
  expect((await removed.json() as any).items).toHaveLength(0);
  expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
  expect((await SELF.fetch('https://c.test/v1/cards/reviewed/platforms')).status).toBe(404);
  expect((await request(`/cases/${c.id}/vote`,'r2',{vote:'oppose',reason:'Needs discussion'})).status).toBe(200);
  expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
  expect((await request(`/cases/${c.id}/resolve`,'r1',{decision:'dismiss',reason:'undo'})).status).toBe(403);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
  expect((await request(`/cases/${c.id}/resolve`,'manager',{decision:'dismiss',reason:'False positive'})).status).toBe(200);
  expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(200);
});
it('rejects non-reviewers and self-review, requires reasons, and replays an operation without duplicate cases',async()=>{
  expect((await proposal('suspend','author')).status).toBe(403);
  await makeReviewer(10001);
  expect((await proposal('suspend','author')).status).toBe(403);
  expect((await request('/cases','r1',{cardId:card,action:'suspend',reason:' ',operationId:crypto.randomUUID()})).status).toBe(400);
  const body={cardId:card,action:'suspend',reason:'Specific problem',operationId:crypto.randomUUID()};
  const a=await request('/cases','r1',body);const b=await request('/cases','r1',body);
  expect(a.status).toBe(201);expect(b.status).toBe(200);
  expect((await a.json() as any).id).toBe((await b.json() as any).id);
});
it('summary counts actionable peer votes only and metadata history omits private snapshots',async()=>{
  appAdmins(); // Both reviewers have a local role and no upstream admin privileges.
  const res=await proposal('suspend');expect(res.status).toBe(201);
  const mine=await request('/summary','r1').then(r=>r.json()) as any;
  const peer=await request('/summary','r2').then(r=>r.json()) as any;
  expect(mine.cases).toBe(0);expect(peer.cases).toBe(1);
  const history=await request(`/cards/${card}`).then(r=>r.json()) as any;
  expect(history.cases).toHaveLength(1);expect(history).not.toHaveProperty('snapshot');
  const metrics=await SELF.fetch('https://c.test/metrics').then(r=>r.text());
  expect(metrics).toContain('hearthroom_moderation_requests_total');
  expect(metrics).not.toContain('member-');
});
it('restoration needs two votes, suspension survives re-registration and cannot be cleared by a new approval',async()=>{
 const c=await proposal('suspend').then(r=>r.json()) as any;
 await request(`/cases/${c.id}/vote`,'r2',{vote:'confirm',reason:'Confirmed problem'});
 await env.DB.prepare('DELETE FROM cards WHERE id=?').bind(card).run();
 card=(await upsertCard(env.DB,role({roleId:'reviewed',authorNumId:10001}),Date.now())).id;
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
 const restore=await proposal('restore_public').then(r=>r.json()) as any;
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
 expect((await request(`/cases/${restore.id}/vote`,'r2',{vote:'confirm',reason:'Issue resolved'})).status).toBe(200);
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(200);
});
it('manager tag corrections survive source sync, compensation is scoped, audited and idempotent',async()=>{
 const b={tags:['Mystery'],reason:'Correct classification',operationId:crypto.randomUUID()};
 expect((await request(`/cards/${card}/tags`,'r1',b)).status).toBe(403);
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
 expect((await request(`/cards/${card}/tags`,'manager',b)).status).toBe(200);
 await upsertCard(env.DB,role({roleId:'reviewed',authorNumId:10001,tags:['Old']}),Date.now());
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed').then(r=>r.json()) as any).tags).toEqual(['Mystery']);
 const old=Date.now()-30*60*60*1000;
 await env.DB.prepare('UPDATE cards SET registered_at=? WHERE id=?').bind(old,card).run();
 const compensation={board:'day',hours:12,reason:'Site outage',operationId:crypto.randomUUID()};
 expect((await request(`/cards/${card}/compensation`,'manager',compensation)).status).toBe(200);
 expect((await request(`/cards/${card}/compensation`,'manager',compensation)).status).toBe(200);
 expect((await env.DB.prepare('SELECT count(*) n FROM moderation_compensation').first<any>()).n).toBe(1);
 expect((await env.DB.prepare('SELECT registered_at FROM cards WHERE id=?').bind(card).first<any>()).registered_at).toBe(old);
 expect((await SELF.fetch('https://c.test/v1/cards?zone=all&sort=day').then(r=>r.json()) as any).items).toHaveLength(1);
});
it('an urgent suspension can supersede a pending quality vote',async()=>{
 const legacy=await legacyDelist();
 expect((await proposal('suspend','r2')).status).toBe(201);
 expect(await env.DB.prepare('SELECT status FROM moderation_cases WHERE id=?').bind(legacy.id).first()).toEqual({status:'dismissed'});
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
});
it('suspension revokes every approved hosting decision and later approvals cannot reopen the work',async()=>{
 const {submitHosted,hostingDecision,hostGateway}=await import('../src/hosting');
 const {upstream}=await import('../src/upstream');const {claim,stamp}=await import('../src/review');
 const author=await makeMember(10001);const source=role({roleId:'hosted-draft',authorNumId:10001});
 vi.spyOn(hostGateway,'seal').mockImplementation(async(_e,_t,_id,workId,versionId)=>({workId,versionId,hostedRevisionId:'frozen-'+versionId}));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>({...source,roleId:id}));
 vi.spyOn(upstream,'readForReview').mockResolvedValue({document:{roleName:"Fixture",roleTag:["Roleplay"],roleDetailDesc:'字'.repeat(3001)},greetings:{welcome:"Welcome",alternates:[],prologue:[]},hashes:{card:'',welcome:'',worldbook:'',authorAsset:'',content:''}});
 const submit=()=>submitHosted(env,{memberId:author,account:10001,role:source,token:'author',rating:GENERAL_RATING,operationId:crypto.randomUUID(),now:Date.now()});
 const approve=async()=>{const sub=await env.DB.prepare("SELECT id FROM review_submissions WHERE status='pending'").first<any>();for(const m of ['a','b']){await claim(env.DB,sub.id,m,Date.now());await stamp(env.DB,{submissionId:sub.id,memberId:m,verdict:'approve',note:'',now:Date.now()});if((await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(sub.id).first<any>()).status==='approved')break;}};
 const a=await submit();await approve();const b=await submit();await approve();
 card=(await env.DB.prepare("SELECT id FROM cards WHERE source_role_id='hosted-draft'").first<any>()).id;
 expect((await proposal('delist').then(r=>r.json()) as any).status).toBe('confirmed');
 expect((await hostingDecision(env.DB,a.versionId)).status).toBe('approved');
 expect((await hostingDecision(env.DB,b.versionId)).status).toBe('approved');
 expect((await proposal('suspend')).status).toBe(201);
 expect((await hostingDecision(env.DB,a.versionId)).status).toBe('revoked');
 expect((await hostingDecision(env.DB,b.versionId)).status).toBe('revoked');
 const third=await submit();await approve();expect((await hostingDecision(env.DB,third.versionId)).status).toBe('revoked');
 const pending=await env.DB.prepare("SELECT id FROM moderation_cases WHERE action='suspend' AND status='pending'").first<any>();await request(`/cases/${pending.id}/vote`,'r2',{vote:'confirm',reason:'Serious problem'});
 const staleRestore=await proposal('restore_public').then(r=>r.json()) as any;
 const fourth=await submit();await approve();
 expect((await request(`/cases/${staleRestore.id}/vote`,'r2',{vote:'confirm',reason:'Stale review'})).status).toBe(409);
 const restore=await proposal('restore_public').then(r=>r.json()) as any;await request(`/cases/${restore.id}/vote`,'r2',{vote:'confirm',reason:'Reviewed revised version'});
 expect((await hostingDecision(env.DB,fourth.versionId)).status).toBe('approved');
 expect((await hostingDecision(env.DB,third.versionId)).status).toBe('revoked');
 expect((await hostingDecision(env.DB,a.versionId)).status).toBe('revoked');
 expect((await hostingDecision(env.DB,b.versionId)).status).toBe('revoked');
});
it('concurrent confirmations produce one decision and preserve independent voter identity',async()=>{
 const c=await proposal('suspend').then(r=>r.json()) as any;
 const outcomes=await Promise.all(['r2','manager'].map(t=>request(`/cases/${c.id}/vote`,t,{vote:'confirm',reason:'Checked independently'})));
 expect(outcomes.map(r=>r.status).sort()).toEqual([200,409]);
 expect((await env.DB.prepare('SELECT count(*) n FROM moderation_votes WHERE case_id=?').bind(c.id).first<any>()).n).toBe(2);
});
it('keeps the reported public version available only to eligible reviewers after suspension',async()=>{
 const c=await proposal('suspend').then(r=>r.json()) as any;
 expect((await request(`/cases/${c.id}/evidence`,'author')).status).toBe(403);
 const evidence=await request(`/cases/${c.id}/evidence`,'r2');expect(evidence.status).toBe(200);
 const original=await evidence.json() as any;expect(original.cardNumber).toBeGreaterThan(0);expect(original.names).toBeDefined();
 await upsertCard(env.DB,role({roleId:'reviewed',name:'Changed'}),Date.now());
 expect(await request(`/cases/${c.id}/evidence`,'r2').then(r=>r.json())).toEqual(original);
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
});
// 遊戲模式已整個下線（2026-09-26 刪除程式；2026-09-13 起就沒有入口）：留著的配置不再從任何地方讀得到
it('no longer serves game configurations, even for a card that still has one stored',async()=>{
 const roleId='99999999-1234-1234-1234-123456789abc';
 card=(await upsertCard(env.DB,role({roleId}),Date.now())).id;
 await env.DB.prepare('INSERT INTO game_worlds VALUES(?,?,?,?)').bind(roleId,10001,'{"enabled":true}',Date.now()).run();
 // 那條 API 已經不存在：沒有一份 JSON、更不會有配置內容（未知的路徑照舊落到站台的殼頁）
 const res=await SELF.fetch(`https://c.test/v1/cards/${roleId}/game`);
 expect(res.headers.get('content-type')??'').not.toContain('application/json');
 expect(await res.text()).not.toContain('"enabled"');
});
it('atomically rejects a restoration inserted from a stale version read',async()=>{
 const c=await proposal('suspend').then(r=>r.json()) as any;await request(`/cases/${c.id}/vote`,'r2',{vote:'confirm',reason:'Checked'});
 const restore=await proposal('restore_public').then(r=>r.json()) as any;
 // Models a proposal whose earlier card read lost a race to a new version.
 await env.DB.prepare("UPDATE moderation_cases SET version_id='stale-version' WHERE id=?").bind(restore.id).run();
 expect((await request(`/cases/${restore.id}/vote`,'r2',{vote:'confirm',reason:'Stale evidence'})).status).toBe(409);
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
});

it('returns provider and durable featured state in workbench list and detail',async()=>{
 await env.DB.prepare('UPDATE cards SET featured_at=123 WHERE id=?').bind(card).run();
 const list=await request('/cards');expect(list.status).toBe(200);
 expect((await list.json() as any).items[0]).toMatchObject({id:card,provider:'arkolink',featured:true});
 expect((await request(`/cards/${card}`).then(r=>r.json()) as any).card).toMatchObject({provider:'arkolink',featured:true});
});

it('requires PG restriction readback before suspension success and fences a later dismissal',async()=>{
 const work=crypto.randomUUID();await env.DB.prepare('INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,?,?,?)').bind(work,'member-10001','arkolink','reviewed',Date.now()).run();
 await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink','reviewed','public',1,'none','approved-role')").bind(work).run();
 let epoch=1;let restriction:'none'|'suspended'='none';let lose=true;const receipts=new Map<string,WorkPolicyReceipt>();
 vi.spyOn(workPolicyGateway,'state').mockImplementation(async()=>({sourceRoleId:'reviewed',workId:work,operationId:'',access:'public',restriction,epoch,state:'complete',replayed:false}));
 vi.spyOn(workPolicyGateway,'operation').mockImplementation(async(_env,_provider,_source,_work,op)=>receipts.get(op)??null);
 const change=vi.spyOn(workPolicyGateway,'change').mockImplementation(async(_env,_provider,source,command)=>{
  epoch++;restriction=command.restriction as 'none'|'suspended';const receipt:WorkPolicyReceipt={sourceRoleId:source,workId:work,operationId:command.operationId,access:'public',restriction,epoch,state:'complete',replayed:false};receipts.set(command.operationId,receipt);
  if(lose){lose=false;throw new Error('reply lost after restriction')};return receipt;
 });
 const body={cardId:card,action:'suspend',reason:'A concrete suspension',operationId:crypto.randomUUID()};
 expect((await request('/cases','r1',body)).status).toBe(503);
 expect((await SELF.fetch('https://c.test/v1/cards/reviewed')).status).toBe(404);
 const retry=await request('/cases','r1',body);expect(retry.status).toBe(200);const c=await retry.json() as {id:string};expect(change).toHaveBeenCalledTimes(1);
 expect((await request(`/cases/${c.id}/vote`,'r2',{vote:'oppose',reason:'Needs discussion'})).status).toBe(200);
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
 expect((await request(`/cases/${c.id}/resolve`,'manager',{decision:'dismiss',reason:'False positive'})).status).toBe(200);
 // Each new moderation decision fences the current intent; readback retries do not resend.
 expect(change).toHaveBeenCalledTimes(3);expect(restriction).toBe('none');
 expect(await env.DB.prepare('SELECT restriction,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({restriction:'none',sync_state:'complete'});
});
it('fences a managed delist before reporting success and projects link access for the author', async () => {
  const work = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,?,?,?)')
    .bind(work,'member-10001','arkolink','reviewed',Date.now()).run();
  await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink','reviewed','public',1,'none','approved-role')").bind(work).run();
  await env.DB.prepare("UPDATE cards SET approved_hosted_role_id='approved-role' WHERE id=?").bind(card).run();
  let receipt: WorkPolicyReceipt = {sourceRoleId:'reviewed',workId:work,operationId:'',access:'public',restriction:'none',epoch:1,state:'complete',replayed:false};
  vi.spyOn(workPolicyGateway,'state').mockImplementation(async()=>receipt);
  vi.spyOn(workPolicyGateway,'operation').mockImplementation(async(_env,_provider,_source,_work,op)=>op===receipt.operationId?receipt:null);
  vi.spyOn(workPolicyGateway,'owner').mockImplementation(async()=>({
    ...receipt, managed:true, approvedRoleId:'approved-role', policyRevision:'owner-policy', approvalRevision:'approved-revision',
    revisionState:'same', restorable:false, restoreReason:'not_approved', providerRestriction:'none',
  }));
  const change = vi.spyOn(workPolicyGateway,'change').mockImplementation(async(_env,_provider,_source,command)=>{
    receipt = {...receipt, operationId:command.operationId, restriction:command.restriction!, epoch:receipt.epoch+1};
    return receipt;
  });
  const endpoint = `https://c.test/v1/me/cards/${card}/visibility`;
  const readOwner = () => SELF.fetch(endpoint,{headers:bearer('author')});
  expect((await readOwner()).status).toBe(200);
  expect(await readOwner().then(r=>r.json())).toMatchObject({workVisibility:{restriction:'none',effectiveAccess:'public'}});
  expect(await proposal('delist').then(r=>r.json())).toMatchObject({status:'confirmed'});
  expect(change).toHaveBeenCalledTimes(1);
  expect(receipt.restriction).toBe('delisted');
  expect(await readOwner().then(r=>r.json())).toMatchObject({workVisibility:{restriction:'delisted',effectiveAccess:'link',syncState:'complete'}});
  // 作者看到的說明取最近一筆有理由的處置紀錄；之後再切介紹頁展示（沒有理由的後台開關）不能把它蓋掉
  await env.DB.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES(?,'arkolink','reviewed','member-2','tags','A specific review reason','[]','[]',?,?)`).bind(crypto.randomUUID(),Date.now()+500,crypto.randomUUID()).run();
  expect(await readOwner().then(r=>r.json())).toMatchObject({workVisibility:{restrictionNote:'A specific review reason'}});
  await env.DB.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES(?,'arkolink','reviewed','member-2','landing','','shown','hidden',?,?)`).bind(crypto.randomUUID(),Date.now()+1000,crypto.randomUUID()).run();
  expect(await readOwner().then(r=>r.json())).toMatchObject({workVisibility:{restrictionNote:'A specific review reason'}});
});

it('allows a verified human reviewer to correct a rating and keeps author, agent and age denials', async () => {
 const path=`/cards/${card}/rating`;
 const body={rating:'R',reason:'Synthetic correction',operationId:crypto.randomUUID()};
 await env.DB.prepare("UPDATE cards SET rating='PG12' WHERE id=?").bind(card).run();
 identities({author:10001,r1:2,r2:3,agent:5,outsider:6});
 await makeAgent(5);
 await makeReviewer(10001);
 await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id IN ('member-5','member-10001')").bind(Date.now()).run();
 for(const [token,error] of [['r1','age_verification_required'],['author','moderation_self_review'],['agent','agent_not_allowed'],['outsider','not a reviewer']]){
  const res=await request(path,token,body);
  expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({error});
 }
 expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action='rating_correction'").first()).toEqual({n:0});
 await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id='member-2'").bind(Date.now()).run();
 const applied=await request(path,'r1',body);
 expect(applied.status).toBe(200);
 expect(await applied.json()).toMatchObject({rating:'R',floor:'R',before:{rating:'PG12'}});
 const downgrade=await request(path,'r2',{...body,rating:'PG15',operationId:crypto.randomUUID()});
 expect(downgrade.status).toBe(403);
 expect(await downgrade.json()).toMatchObject({error:'age_verification_required'});
 expect(await env.DB.prepare("SELECT actor_member_id FROM audit_log WHERE action='rating_correction'").all().then(r=>r.results)).toEqual([{actor_member_id:'member-2'}]);
 const metrics=await SELF.fetch('https://c.test/metrics').then(r=>r.text());
 expect(metrics).toContain('hearthroom_rating_correction_total{operation="correct",outcome="applied"} 1');
 expect(metrics).toContain('hearthroom_rating_correction_total{operation="correct",outcome="denied"} 5');
});

it('manager rating correction applies directly, audits, records history and sets a floor', async () => {
 const b={rating:'PG15',reason:'分級不符',operationId:crypto.randomUUID()};
 await env.DB.prepare("UPDATE cards SET rating='PG12' WHERE id=?").bind(card).run();
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
 expect((await request(`/cards/${card}/rating`,'manager',{...b,reason:' '})).status).toBe(400);
 expect((await request(`/cards/${card}/rating`,'manager',{...b,rating:'X'})).status).toBe(400);
 const res=await request(`/cards/${card}/rating`,'manager',b);
 expect(res.status).toBe(200);
 expect(await res.json()).toMatchObject({rating:'PG15',floor:'PG15',before:{rating:'PG12'}});
 expect((await env.DB.prepare('SELECT rating FROM cards WHERE id=?').bind(card).first<any>()).rating).toBe('PG15');
 expect((await env.DB.prepare("SELECT reason FROM audit_log WHERE action='rating_correction' AND subject_id=?").bind(card).first<any>()).reason).toBe('分級不符');
 expect((await env.DB.prepare("SELECT before_value,after_value FROM moderation_events WHERE action='rating'").first<any>())).toEqual({before_value:'PG12',after_value:'PG15'});
 expect(((await request(`/cards/${card}`,'manager').then(r=>r.json())) as any).card).toMatchObject({ratingFloor:'PG15',rating:'PG15'});
 // 同一個 operation 重送：回當時的結果，不會多記一筆
 const replay=await request(`/cards/${card}/rating`,'manager',b);
 expect(replay.status).toBe(200);
 expect(await replay.json()).toMatchObject({rating:'PG15',before:{rating:'PG12'}});
 expect((await request(`/cards/${card}/rating`,'manager',{...b,operationId:crypto.randomUUID()})).status).toBe(409);
 expect((await env.DB.prepare("SELECT count(*) n FROM audit_log WHERE action='rating_correction'").first<any>()).n).toBe(1);
 // 同一個 operation 換了分級：衝突，什麼都不改
 expect((await request(`/cards/${card}/rating`,'manager',{...b,rating:'G'})).status).toBe(409);
 expect((await env.DB.prepare('SELECT rating FROM cards WHERE id=?').bind(card).first<any>()).rating).toBe('PG15');
 // 可降級，下限跟著降
 expect((await request(`/cards/${card}/rating`,'manager',{...b,rating:'P',operationId:crypto.randomUUID()})).status).toBe(200);
 expect((await env.DB.prepare('SELECT rating FROM review_rating_floors WHERE card_id=?').bind(card).first<any>()).rating).toBe('P');
});
it('a backfill cannot overwrite a moderation decision made after preview', async () => {
 await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(card).run();
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
 const expected={rating:'PG12',floor:null,floorSetAt:null,status:'approved',approvedVersionId:null};
 const res=await request(`/cards/${card}/rating`,'manager',{rating:'PG15',reason:'合成回溯',operationId:crypto.randomUUID(),expected});
 expect(res.status).toBe(409);
 expect(await res.json()).toMatchObject({error:'moderation_conflict'});
 expect(await env.DB.prepare("SELECT rating FROM cards WHERE id=?").bind(card).first()).toEqual({rating:'G'});
});
it('a manager can lock the current rating as a floor without changing the card', async () => {
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
 await env.DB.prepare("UPDATE cards SET rating='PG15' WHERE id=?").bind(card).run();
 const b={rating:'PG15',reason:'鎖定下限',operationId:crypto.randomUUID()};
 const res=await request(`/cards/${card}/rating`,'manager',b);
 expect(res.status).toBe(200);
 expect(await res.json()).toMatchObject({rating:'PG15',floor:'PG15',lockOnly:true,before:{rating:'PG15',floor:null}});
 expect((await env.DB.prepare('SELECT rating FROM review_rating_floors WHERE card_id=?').bind(card).first<any>()).rating).toBe('PG15');
 expect(await env.DB.prepare("SELECT action,before_value,after_value FROM moderation_events WHERE action LIKE 'rating%'").first<any>()).toEqual({action:'rating_floor',before_value:'',after_value:'PG15'});
 // 分級和下限都一樣了：沒有改變
 expect((await request(`/cards/${card}/rating`,'manager',{...b,operationId:crypto.randomUUID()})).status).toBe(409);
});

it('records reviewer cover changes once, independently of the author setting', async () => {
  const path = '/cards/'+card+'/cover';
  const body = { sensitive:true, reason:'  Synthetic review reason  ', operationId:crypto.randomUUID() };
  expect((await request(path,'author',body)).status).toBe(403);
  const marked = await request(path,'r1',body);
  expect(marked.status).toBe(200);
  expect(await marked.json()).toMatchObject({coverReviewSensitive:true, coverSensitive:true});
  expect((await request(path,'r1',body)).status).toBe(200);
  expect((await request(path,'r1',{...body,sensitive:false})).status).toBe(409);
  const history = await request('/cards/'+card).then(r=>r.json()) as {events:unknown[]};
  expect(history.events).toEqual([expect.objectContaining({action:'cover_mark',reason:'Synthetic review reason',actor:expect.any(String),at:expect.any(Number)})]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='cover_mark'").first()).toEqual({n:1});
  await env.DB.prepare('UPDATE card_numbers SET cover_author_sensitive=1 WHERE num=?').bind(card).run();
  const cleared = await request(path,'r1',{...body,sensitive:false,operationId:crypto.randomUUID()});
  expect(await cleared.json()).toMatchObject({coverAuthorSensitive:true,coverReviewSensitive:false,coverSensitive:true});
  const metrics = await env.DB.prepare("SELECT outcome,value FROM ops_metrics WHERE metric='cover_sensitive' AND operation='review' ORDER BY outcome").all();
  expect(metrics.results).toEqual([{outcome:'clear',value:1},{outcome:'set',value:1}]);
  const exposition=await SELF.fetch('https://c.test/metrics').then(r=>r.text());
  expect(exposition).toContain('hearthroom_cover_sensitive_flag_total{source="review",outcome="set"} 1');
});

it('notifies the author once at suspension and once at restoration using the effective case reasons', async () => {
  const op = { cardId: card, action: 'suspend', reason: 'Fix the public description.', operationId: crypto.randomUUID() };
  const created = await request('/cases', 'r1', op);
  expect(created.status).toBe(201);
  const c = await created.json() as { id: string };
  expect((await request('/cases', 'r1', op)).status).toBe(200);
  const notices = () => env.DB.prepare("SELECT member_id, path, extra FROM community_notifications WHERE kind='card_moderation' ORDER BY created_at").all()
    .then(r=>r.results.map(n=>({...n,extra:JSON.parse(String(n.extra))})));
  expect(await notices()).toEqual([{ member_id:'member-10001', path:`/cards/${card}/edit`, extra:{
    action:'suspend', reason:'Fix the public description.', names:{zh:'Synthetic card',en:'',ja:'',ko:''},
  }}]);
  expect((await request(`/cases/${c.id}/vote`, 'r2', {vote:'confirm',reason:'Reviewer ballot only'})).status).toBe(200);
  expect(await notices()).toHaveLength(1);
  const restore = await proposal('restore_public').then(r=>r.json()) as {id:string};
  expect(await notices()).toHaveLength(1);
  expect((await request(`/cases/${restore.id}/vote`, 'r2', {vote:'confirm',reason:'Reviewed revised version'})).status).toBe(200);
  expect(await notices()).toEqual([
    expect.objectContaining({extra:expect.objectContaining({action:'suspend',reason:'Fix the public description.'})}),
    expect.objectContaining({extra:expect.objectContaining({action:'restore_public',reason:'A specific review reason'})}),
  ]);
});

it('sends one author notice for a confirmed delist and none for replay or a denied request', async () => {
  expect((await proposal('delist','author')).status).toBe(403);
  const body = {cardId:card,action:'delist',reason:'Wrong discovery tags',operationId:crypto.randomUUID(),confirmImmediateDelist:true};
  expect((await request('/cases','r1',body)).status).toBe(201);
  expect((await request('/cases','r1',body)).status).toBe(200);
  const rows=await env.DB.prepare("SELECT member_id,json_extract(extra,'$.action') action FROM community_notifications WHERE kind='card_moderation'").all();
  expect(rows.results).toEqual([{member_id:'member-10001',action:'delist'}]);
});

it('notifies actual public media and metadata changes without copying author preferences or hidden action notes', async () => {
  await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(card).run();
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-4'").run();
  await env.DB.prepare("INSERT INTO community_preferences(member_id,notifications) VALUES('member-10001',0) ON CONFLICT(member_id) DO UPDATE SET notifications=0").run();
  const update=(path:string,body:Record<string,unknown>)=>request(`/cards/${card}/`+path,'manager',{
    operationId:crypto.randomUUID(), reason:'Public moderation explanation', ...body,
  });
  expect((await update('tags',{tags:['懸疑']})).status).toBe(200);
  expect((await update('tags',{tags:['科幻']})).status).toBe(200);
  expect((await update('cover',{sensitive:true})).status).toBe(200);
  expect((await update('cover',{sensitive:false})).status).toBe(200);
  expect((await update('rating',{rating:'G'})).status).toBe(200);
  expect((await update('rating',{rating:'P'})).status).toBe(200);
  expect((await update('compensation',{board:'day',hours:2})).status).toBe(200);
  const notices=await SELF.fetch('https://c.test/v1/me/community/notifications',{headers:bearer('author')}).then(r=>r.json()) as {
    items:{kind:string;extra:{action:string;reason:string}}[];
  };
  expect(notices.items.filter(n=>n.kind==='card_moderation').map(n=>n.extra.action).sort())
    .toEqual(['compensation','cover_clear','cover_mark','rating','rating_floor','tags']);
  expect(notices.items.every(n=>n.extra.reason==='Public moderation explanation')).toBe(true);
  expect(await SELF.fetch('https://c.test/metrics').then(r=>r.text()))
    .toContain('hearthroom_card_moderation_notices_total{action="cover_mark",outcome="delivered"} 1');
});

async function suspendedReview() {
 const author=await makeMember(10001);
 await env.DB.batch([
  env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('work',?,'arkolink','reviewed',1)").bind(author),
  env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,card_id,public_role,state,created_at)
   VALUES('original','work',?,'op','reviewed','arkolink','sealed-original',?,'{}','approved',1)`).bind(author,card),
  env.DB.prepare("UPDATE cards SET approved_version_id='original',approved_hosted_role_id='sealed-original' WHERE id=?").bind(card),
 ]);
 const response=await proposal('suspend');
 expect(response.status).toBe(201);
 const {id}=await response.json<{id:string}>();
 reviewUpstream(roleId=>({
   document:{roleDetailDesc:'Setting for '+roleId,roleAvatar:'omit-image',world:JSON.stringify({characters:[{name:'One',description:'Persona',lorebookId:'omit-id'}]})},
   authorNumId:10001,authorAsset:{rules:[{id:'omit-rule-id',find:'Display',replace:'<script>inert</script>'}]},
   worldbooks:[{worldbookId:'omit-book-id',entries:[{content:'Book text'}]}],
 }));
 return {id,path:`/cases/${id}/settings`};
}

it('lets the second reviewer inspect only the sealed version at suspension, without public or edit access',async()=>{
 const {id,path}=await suspendedReview();
 await env.DB.prepare("UPDATE cards SET approved_version_id='later',approved_hosted_role_id='other' WHERE id=?").bind(card).run();
 const response=await request(path,'r2');
 expect(response.status).toBe(200);
 expect(response.headers.get('cache-control')).toContain('no-store');
 const data=await response.json();
 expect(data).toMatchObject({version:'original',document:{roleDetailDesc:'Setting for sealed-original'}});
 expect(data).toMatchObject({world:{characters:[{description:'Persona'}]},worldbooks:[{entries:[{content:'Book text'}]}],rules:[{find:'Display',replace:'<script>inert</script>'}]});
 expect(data).not.toHaveProperty('authorNumId');
 expect(data).not.toHaveProperty('hashes');
 expect(JSON.stringify(data)).not.toContain('omit-');
 expect(sealedReads).toEqual([{roleId:'sealed-original',provider:'arkolink'}]);
 expect(settingsReads).toHaveLength(0);
 expect(await (await request(`/cases/${id}/evidence`,'r1')).json()).not.toHaveProperty('document');
 identities({r2:3,reader:6});
 for(const path of [`/v1/cards/${card}?view=0`,`/v1/cards/${card}/platforms`,`/v1/me/cards/${card}/author-reference`]){
  for(const token of ['r2','reader']){
   expect((await SELF.fetch('https://c.test'+path,{headers:bearer(token)})).status).toBe(404);
  }
  expect((await SELF.fetch('https://c.test'+path)).status).toBe(path.includes('author-reference')?401:404);
 }
});

it('does not read sealed settings for the proposer, author, agents, non-reviewers, minors or closed cases',async()=>{
 const {id,path}=await suspendedReview();
 await makeReviewer(10001);
 await makeAgent(5);
 identities({author:10001,r1:2,r2:3,agent:5,reader:6,manager:4});
 expect((await SELF.fetch('https://c.test/v1/moderation'+path)).status).toBe(401);
 for(const token of ['r1','author','agent','reader'])expect((await request(path,token)).status).toBe(403);
 await env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(card).run();
 expect((await request(path,'r2')).status).toBe(403);
 await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(card).run();
 expect((await request(`/cases/${id}/vote`,'r2',{vote:'confirm',reason:'Reviewed independently'})).status).toBe(200);
 expect((await request(path,'manager')).status).toBe(404);
 expect(sealedReads).toHaveLength(0);
});

it('rejects missing or mismatched sealed evidence instead of reading the author draft',async()=>{
 const {path}=await suspendedReview();
 await env.DB.prepare("UPDATE hosting_versions SET source_role_id='different' WHERE version_id='original'").run();
 expect((await request(path,'r2')).status).toBe(404);
 await env.DB.prepare("DELETE FROM hosting_versions WHERE version_id='original'").run();
 expect((await request(path,'r2')).status).toBe(404);
 expect(sealedReads).toHaveLength(0);
 expect(settingsReads).toHaveLength(0);
});

it('withholds the sealed response if the case closes during the Provider read',async()=>{
 const {id,path}=await suspendedReview();
 const read=upstream.readSealedForReview;
 upstream.readSealedForReview=async (...args)=>{
  expect((await request(`/cases/${id}/vote`,'manager',{vote:'confirm',reason:'Independent confirmation'})).status).toBe(200);
  return read(...args);
 };
 const response=await request(path,'r2');
 expect(sealedReads).toHaveLength(1);
 expect(response.status).toBe(404);
 expect(await response.text()).not.toContain('Setting for');
});

it('only lets an uninvolved manager inspect a disputed suspension before resolution',async()=>{
 const {id,path}=await suspendedReview();
 expect((await request(`/cases/${id}/vote`,'r2',{vote:'oppose',reason:'Requires manager review'})).status).toBe(200);
 expect((await request(path,'manager')).status).toBe(403);
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id IN ('member-3','member-4')").run();
 expect((await request(path,'r2')).status).toBe(403);
 expect((await request(path,'manager')).status).toBe(200);
 expect((await request(`/cases/${id}/resolve`,'manager',{decision:'confirm',reason:'Manager decision'})).status).toBe(200);
 expect((await request(path,'manager')).status).toBe(404);
 expect(sealedReads).toHaveLength(1);
});

it('rechecks reviewer revocation before returning a sealed response',async()=>{
 const {path}=await suspendedReview();
 const read=upstream.readSealedForReview;
 upstream.readSealedForReview=async (...args)=>{
  await env.DB.prepare("UPDATE reviewers SET revoked_at=1 WHERE member_id='member-3'").run();
  return read(...args);
 };
 const response=await request(path,'r2');
 expect(sealedReads).toHaveLength(1);
 expect(response.status).toBe(404);
 expect(await response.text()).not.toContain('Setting for');
});

it('uses a fresh primary read on both sides of the sealed lookup despite a stale bookmark',async()=>{
 const {path}=await suspendedReview();
 const checks:string[]=[];
 const db=new Proxy(env.DB,{
  get(target,key){
   if(key==='withSession')return (constraint:string)=>{
    const session=target.withSession(constraint);
    let first=true;
    return new Proxy(session,{
     get(handle,prop){
      if(prop==='prepare')return (sql:string)=>{
       if(sql.includes('JOIN moderation_blocked_versions b'))checks.push(first?constraint:'reused');
       first=false;
       return handle.prepare(sql);
      };
      const value=Reflect.get(handle,prop);
      return typeof value==='function'?value.bind(handle):value;
     },
    });
   };
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  },
 });
 const ctx=createExecutionContext();
 const result=await worker.fetch(new Request('https://c.test/v1/moderation'+path,{
  headers:{...bearer('r2'),Cookie:'hr_d1b=aa-bb'},
 }),{...env,DB:db},ctx);
 await waitOnExecutionContext(ctx);
 expect(result.status).toBe(200);
 expect(checks).toEqual(['first-primary','first-primary']);
});

it('filters before pagination by all catalog tags and searches frozen case titles and numbers',async()=>{
 const query=async(path:string)=>(await request(path,'r2')).json() as Promise<any>;
 await env.DB.prepare("UPDATE cards SET tags=?,background_url='https://example.test/cover' WHERE id=?").bind('["劇情","Roleplay"]',card).run();
 await env.DB.prepare("UPDATE card_numbers SET cover_review_sensitive=1 WHERE num=?").bind(card).run();
 expect(await query('/cards?tag=story,roleplay')).toMatchObject({items:[{id:String(card)}]});
 expect(await query('/cards?tag=story,world-sim')).toMatchObject({items:[]});
 expect((await proposal('suspend')).status).toBe(201);
 await env.DB.prepare("UPDATE cards SET tags='[]' WHERE id=?").bind(card).run();
 for(const q of ['Synthetic',card]){
  const {items}=await query('/cases?tag=story,roleplay&q='+q);
  expect(items).toMatchObject([{tags:['劇情','Roleplay'],coverSensitive:true,cardNumber:Number(card)}]);
  expect(items[0]).not.toHaveProperty('public_evidence');
 }
 expect(await query('/cases?tag=world-sim')).toMatchObject({items:[]});
 expect(await query('/cases?q=unrelated')).toMatchObject({items:[]});
});

it.each([false,true])('distinguishes a recorded conversion from free-form dismissal text (migrated=%s)',async migrated=>{
  const source=await proposal('suspend').then(r=>r.json()) as {id:string};
  await env.DB.prepare("UPDATE moderation_cases SET status='dismissed',resolution='制度轉換',migration_operation_id=? WHERE id=?")
    .bind(migrated?'internal-conversion-key':null,source.id).run();
  for(const path of [`/cards/${card}`,'/cases?history=1']){
    const result=await request(path).then(r=>r.json()) as {cases?:unknown[];items?:unknown[]};
    const row=(result.cases??result.items)![0] as {migrated?:true};
    expect(row.migrated).toBe(migrated?true:undefined);
    expect(JSON.stringify(row)).not.toContain('internal-conversion-key');
  }
});
