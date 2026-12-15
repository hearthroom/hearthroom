import {createExecutionContext,env,waitOnExecutionContext} from 'cloudflare:test';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import worker from '../src/index';
import {getCard,upsertCard} from '../src/cards';
import {identitiesFor,makeMember,resetDb,restoreUpstream,role} from './helpers';
import {upstream,type MyRole} from '../src/upstream';
import {mineCache} from '../src/mine';
import {opsMetrics} from '../src/ops-metrics';
import {policyOperationId} from '../src/work-policy';
import {FLIP_HIDDEN} from '../src/review';

beforeEach(resetDb);afterEach(()=>{vi.restoreAllMocks();restoreUpstream();});
async function fixture(count=30){
 const member=await makeMember(11);identitiesFor({arkolink:{owner:11}});
 const roles:MyRole[]=Array.from({length:count},(_,i)=>({roleId:crypto.randomUUID(),name:'Draft '+i,summary:'',avatarUrl:null,backgroundUrl:null,zone:'all',visibility:i<23?'private':'unlisted',talkNum:0}));
 const lists=vi.spyOn(upstream,'fetchMyRoles').mockImplementation(async(_e,_t,page,size)=>({items:roles.slice((page-1)*size,page*size),total:roles.length,hasNext:page*size<roles.length}));
 const views=roles.map(r=>({sourceRoleId:r.roleId,workId:'00000000-0000-0000-0000-000000000000',managed:false,access:r.visibility,epoch:0,restriction:'none',state:'complete',replayed:false,approvedRoleId:'',policyRevision:'policy-'+r.roleId,approvalRevision:'approval-'+r.roleId,revisionState:'unknown',restorable:false,restoreReason:'not_approved',providerRestriction:'none'}));
 const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
  if(!String(input).endsWith('/hosting/work-access/owner-batch'))throw new Error('Unexpected mine request');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer owner');
  const {sourceRoleIds}=JSON.parse(String(init?.body)) as {sourceRoleIds:string[]};
  return Response.json({items:sourceRoleIds.map(id=>views.find(v=>v.sourceRoleId===id))});
 });
 return {member,roles,views,lists,network};
}
async function request(query='',enabled=true,db: D1Database=env.DB){
 const context=createExecutionContext();const res=await worker.fetch(new Request('https://c.test/v1/me/cards'+query,{headers:{Authorization:'Bearer owner'}}),{...env,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer',WORK_SHARING_ENABLED:enabled?'true':'false'},context);
 await waitOnExecutionContext(context);return res;
}
it('keeps the unfiltered inventory available while a first publication bind is unconfirmed', async () => {
  const {member, roles, network} = await fixture(2);
  const draft = roles[0];
  const work = crypto.randomUUID();
  const version = crypto.randomUUID();
  const operation = await policyOperationId('submission-enroll:' + version);
  await upsertCard(env.DB, role({roleId:draft.roleId, authorNumId:11}), 0, {status:'unlisted'});
  await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(work, member, 'arkolink', draft.roleId, 0).run();
  await env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,created_at,visibility_consent) VALUES(?,?,?,?,?,'arkolink',?,?)")
    .bind(version, work, member, crypto.randomUUID(), draft.roleId, Date.now() - 86400000, JSON.stringify({providerEpoch:0,providerRevision:'fixture-revision',initialAccess:'private'})).run();
  await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,sync_operation_id) VALUES(?,'arkolink',?,'private',0,'none','changing',?)")
    .bind(work, draft.roleId, operation).run();

  const response = await request('?fresh=1');
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toMatchObject({total:2, items:[
    {roleId:draft.roleId, workVisibility:{syncState:'unavailable', effectiveAccess:'unavailable', restorable:false, actions:[]}},
    {roleId:roles[1].roleId, workVisibility:{syncState:'complete', effectiveAccess:'owner'}},
  ]});
  expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_reads_total{surface="owner_inventory",outcome="unavailable"} 1');
  const filtered = await request('?fresh=1&access=private');
  expect(filtered.status).toBe(503);
  expect(await filtered.json()).toEqual({error:'visibility_provider_unavailable'});
  expect(network.mock.calls.every(([target]) => String(target).endsWith('/owner-batch'))).toBe(true);
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM visibility_operations').first()).toEqual({n:0});
  expect(await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first())
    .toEqual({epoch:0,sync_state:'changing'});

  await env.DB.prepare('UPDATE managed_work_access SET epoch=1 WHERE work_id=?').bind(work).run();
  expect((await request('?fresh=1')).status).toBe(503);
});

it('filters author access before pagination and batches the current full projection',async()=>{
 const {roles,network}=await fixture();
 const res=await request('?access=unlisted&pageSize=3&page=2');expect(res.status).toBe(200);
 const body=await res.json() as {items:{roleId:string;workVisibility:{access:string}}[];total:number;hasNext:boolean};
 expect(body.items.map(i=>i.roleId)).toEqual(roles.slice(26,29).map(r=>r.roleId));expect(body.total).toBe(7);expect(body.hasNext).toBe(true);
 expect(body.items.every(i=>i.workVisibility.access==='unlisted')).toBe(true);expect(network).toHaveBeenCalledTimes(1);
 expect(res.headers.get('Cache-Control')).toBe('private, no-store');
});

it.each(['private', 'unlisted'])('uses the published count in the public and %s filters', async (access) => {
  const {member,roles,views} = await fixture(2);
  const [published,privateCard] = roles;
  views[0].access = 'public';
  published.talkNum = 4;
  privateCard.talkNum = 7;
  for (const source of roles) {
    await upsertCard(env.DB, role({roleId:source.roleId,authorNumId:11,talkNum:31}), 1, {status:'approved'});
    await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE source_role_id=?')
      .bind(crypto.randomUUID(),source.roleId).run();
  }
  const workId = crypto.randomUUID();
  const privateRow = (await getCard(env.DB, privateCard.roleId))!;
  await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)')
    .bind(workId, member, 'arkolink', privateCard.roleId, 0).run();
  Object.assign(views[1], {managed:true,workId,access,epoch:1,approvedRoleId:privateRow.approved_hosted_role_id});
  await env.DB.prepare(`INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,approved_role_id)
    VALUES(?,'arkolink',?,?,1,'none','complete',?)`)
    .bind(workId, privateCard.roleId, access, privateRow.approved_hosted_role_id).run();
  await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(privateRow.id).run();

  const publicList = await request('?access=public&fresh=1');
  expect(publicList.status).toBe(200);
  expect(await publicList.json()).toMatchObject({items:[{roleId:published.roleId,talkNum:31}]});
  const nonpublicList = await request(`?access=${access}`);
  expect(nonpublicList.status).toBe(200);
  expect(await nonpublicList.json()).toMatchObject({items:[{roleId:privateCard.roleId,talkNum:31}]});
});

it('reuses the raw author inventory but filters a fresh visibility change',async()=>{
 const {roles,views,lists,network}=await fixture(2);
 const first=await request('?access=nonpublic&fresh=1');
 expect(first.status).toBe(200);
 expect(first.headers.get('X-Cache')).toBe('bypass');
 const initial=await first.json() as {items:{roleId:string}[]};
 expect(initial.items.map(card=>card.roleId)).toEqual(roles.map(card=>card.roleId));

 views[0]!.access='unlisted';
 const filtered=await request('?access=unlisted&pageSize=1');
 expect(filtered.status).toBe(200);
 expect(filtered.headers.get('X-Cache')).toBe('hit');
 expect(filtered.headers.get('Cache-Control')).toBe('private, no-store');
 expect(await filtered.json()).toMatchObject({
  items:[{roleId:roles[0]!.roleId,workVisibility:{access:'unlisted'}}],total:1,hasNext:false,
 });
 expect(lists).toHaveBeenCalledTimes(1);
 expect(network).toHaveBeenCalledTimes(2);
});

it('does not mix independently expired pages of the raw author inventory',async()=>{
 const {roles,lists}=await fixture(105);
 const first=await request('?access=nonpublic&fresh=1&page=5&pageSize=24');
 expect(first.status).toBe(200);
 const initial=await first.json();
 const originalFirst=roles.shift()!;
 roles.push(originalFirst);
 // Before the inventory was cached together, page one could disappear while page two was warm.
 const cache=await caches.open(mineCache.namespace);
 await cache.delete('https://personae.internal/me/harbor/11/sharing?page=1&q=');

 const cached=await request('?access=nonpublic&page=5&pageSize=24');
 expect(cached.status).toBe(200);
 expect(cached.headers.get('X-Cache')).toBe('hit');
 expect(await cached.json()).toEqual(initial);
 expect(lists).toHaveBeenCalledTimes(2);

 const fresh=await request('?access=nonpublic&fresh=1&page=5&pageSize=24');
 expect(fresh.status).toBe(200);
 expect(await fresh.json()).toMatchObject({total:105,items:roles.slice(96).map(({roleId})=>({roleId}))});
 expect(lists).toHaveBeenCalledTimes(4);
});
it('refreshes only saved cards on the requested author page in a bounded current-policy batch',async()=>{
 const {member,roles,views,network}=await fixture(12);
 for(const [i,r] of roles.entries()){
  const work=crypto.randomUUID();await upsertCard(env.DB,role({roleId:r.roleId,authorNumId:11}),0,{status:'unshared'});
  await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(work,member,'arkolink',r.roleId,0).run();
  await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction) VALUES(?,'arkolink',?,'unlisted',2,'none')").bind(work,r.roleId).run();
  Object.assign(views[i],{managed:true,workId:work,access:'unlisted',epoch:5,revisionState:'changed'});
 }
 const owner=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  if(!String(input).endsWith('/work-access/batch'))return owner(input,init);
  const {items}=JSON.parse(String(init?.body));
  return Response.json({items:items.map((item:any)=>({...views.find(v=>v.sourceRoleId===item.sourceRoleId),...item,shareRoleId:item.sourceRoleId,targetReadable:true,listed:false}))});
 });
 const response=await request('?pageSize=12');expect(response.status).toBe(200);
 const body=await response.json() as {items:{workVisibility:{syncState:string;actions:string[]}}[]};
 expect(body.items).toHaveLength(12);
 expect(body.items.every(i=>i.workVisibility.syncState==='complete'&&i.workVisibility.actions.includes('set_private'))).toBe(true);
 expect(network.mock.calls.filter(([input])=>String(input).endsWith('/work-access/batch'))).toHaveLength(1);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM managed_work_access WHERE epoch=5').first()).toEqual({n:12});
 expect(await env.DB.prepare('SELECT count(*) AS n FROM author_visibility_operations').first()).toEqual({n:0});
});
it('keeps share-only registration independent of the old listed filter',async()=>{
 const {roles}=await fixture(2);await upsertCard(env.DB,role({roleId:roles[0].roleId,authorNumId:11}),0,{status:'unshared'});
 const response=await request('?filter=listed');expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({items:[],total:0,registeredTotal:0});
 const unlisted=await request('?filter=unlisted');expect(await unlisted.json()).toMatchObject({total:2,registeredTotal:0});
 expect((await getCard(env.DB,roles[0].roleId))?.registered_at).toBe(0);
});
it('merges private and link-only cards into one nonpublic filter before pagination',async()=>{
 const {roles,network}=await fixture();await upsertCard(env.DB,role({roleId:roles[1].roleId,authorNumId:11}),Date.now(),{status:'approved'});
 const first=await request('?access=nonpublic&pageSize=24');expect(first.status).toBe(200);
 const body=await first.json() as {items:{roleId:string;workVisibility:{access:string}}[];total:number;hasNext:boolean};
 expect(body.total).toBe(29);expect(body.hasNext).toBe(true);
 expect(body.items.map(i=>i.roleId)).toEqual([roles[0],...roles.slice(2,25)].map(r=>r.roleId));
 const second=await(await request('?access=nonpublic&pageSize=24&page=2')).json() as typeof body;
 expect(second.items.map(i=>i.roleId)).toEqual(roles.slice(25).map(r=>r.roleId));expect(second.hasNext).toBe(false);
 expect([...body.items,...second.items].map(i=>i.workVisibility.access)).not.toContain('public');
 expect(network).toHaveBeenCalledTimes(2);
 expect((await request('?access=nonpublic',false)).status).toBe(409);
});
it('rejects an unknown access filter instead of silently switching to all',async()=>{
 await fixture();expect((await request('?access=typo')).status).toBe(400);
});
it('filters a 401-work owner catalog in bounded authority batches before slicing the page',async()=>{
 const {roles,network,lists,views}=await fixture(401);views[400].access='private';
 const response=await request('?access=private&pageSize=24');expect(response.status).toBe(200);
 const body=await response.json() as any;expect(body.total).toBe(24);expect(body.hasNext).toBe(false);expect(body.items.map((r:any)=>r.roleId)).toEqual([...roles.slice(0,23),roles[400]].map(r=>r.roleId));
 expect(lists).toHaveBeenCalledTimes(5);expect(network.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).sourceRoleIds.length)).toEqual([200,200,1]);
 const warm=await request('?access=private&pageSize=24');expect(warm.status).toBe(200);expect(lists).toHaveBeenCalledTimes(5);expect(network).toHaveBeenCalledTimes(6);
});
it('returns no partial author catalog when a later authority batch is unavailable',async()=>{
 const {network}=await fixture(201),original=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>JSON.parse(String(init?.body)).sourceRoleIds.length===1?Response.json({items:[]}):original(input,init));
 const response=await request('?access=private');expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'visibility_provider_unavailable'});expect(network).toHaveBeenCalledTimes(2);
});
it('rejects a repeated upstream inventory page rather than looping or returning a partial filter',async()=>{
 const {lists,network,roles}=await fixture(201);lists.mockResolvedValue({items:roles.slice(0,100),hasNext:true,total:201});
 const response=await request('?access=private');expect(response.status).toBe(503);expect(lists).toHaveBeenCalledTimes(2);expect(network).not.toHaveBeenCalled();
});
it('keeps ordinary inventory pages available beyond the access-filter budget',async()=>{
 const {network}=await fixture(201);const response=await request('?page=2&pageSize=24');
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({total:201,hasNext:true});
 expect(network).toHaveBeenCalledTimes(1);
});
it('does not count a share-only card as submitted when the new UI is disabled',async()=>{
 const {roles}=await fixture(2);await upsertCard(env.DB,role({roleId:roles[0].roleId,authorNumId:11}),0,{status:'unshared'});
 expect(await(await request('?filter=listed',false)).json()).toMatchObject({items:[],registeredTotal:0});
});
it.each(['missing','duplicate','foreign','offline'])('does not use cached or partial author permissions when batch is %s',async mode=>{
 const {network,views}=await fixture(2);
 if(mode==='offline')network.mockRejectedValue(new Error('Fixture offline'));
 else network.mockResolvedValue(Response.json({items:mode==='missing'?[]:mode==='duplicate'?[views[0],views[0]]:[views[0],{...views[1],sourceRoleId:crypto.randomUUID()}]}));
 expect((await request()).status).toBe(503);
});

it('rejects a valid access filter when the capability is disabled instead of returning unfiltered data',async()=>{
 const {network,lists}=await fixture();const res=await request('?access=private',false);
 expect(res.status).toBe(409);expect(await res.json()).toEqual({error:'visibility_disabled'});
 expect(network).not.toHaveBeenCalled();expect(lists).not.toHaveBeenCalled();
});


it.each(['', '?access=unlisted'])('returns no displayed rating in the unlisted author inventory (%s)',async query=>{
 const {roles,views}=await fixture(1);
 Object.assign(roles[0],{rating:'R'});Object.assign(views[0],{access:'unlisted'});
 await upsertCard(env.DB,role({roleId:roles[0].roleId,authorNumId:11}),0,{status:'unlisted'});
 await env.DB.prepare("UPDATE cards SET rating='R' WHERE source_role_id=?").bind(roles[0].roleId).run();
 const response=await request(query);expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({items:[{roleId:roles[0].roleId,rating:null,workVisibility:{access:'unlisted'}}]});
 expect((await getCard(env.DB,roles[0].roleId))?.rating).toBe('R');
});

it('omits the rating of a legacy unlisted card when visibility controls are disabled',async()=>{
 const {roles}=await fixture(1);
 await upsertCard(env.DB,role({roleId:roles[0].roleId,authorNumId:11}),0,{status:'unlisted'});
 await env.DB.prepare("UPDATE cards SET rating='R' WHERE source_role_id=?").bind(roles[0].roleId).run();
 expect(await(await request('',false)).json()).toMatchObject({items:[{rating:null}]});
});
// 重新審核（審核員 2026-11-08）：作品分享開著時，「我的卡片」的每一條路都要帶出重新審核中，不帶理由
it('marks a card under re-review on every sharing list path, without the reason',async()=>{
 const {roles}=await fixture(4);
 await upsertCard(env.DB,role({roleId:roles[0].roleId,authorNumId:11}),0,{status:'approved'});
 const card=(await env.DB.prepare('SELECT id FROM cards WHERE source_role_id=?').bind(roles[0].roleId).first<{id:number}>())!.id;
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at,reopen_of,reopened_by,reopen_reason) VALUES('reopen-1',?,'arkolink','hosted-revision-1','re','pending','version:v1',1,'orig','member-x','疑似盜用')").bind(card).run();
 // 重審單的 source_role_id 是過審那一版的封存編號（不是作者的草稿），作者的「新版審核中」不會被它觸發
 for(const query of ['','?access=public']){
  const res=await request(query);expect(res.status).toBe(200);
  const body=await res.json() as {items:{roleId:string;reReview?:boolean}[]};
  expect(body.items.find(i=>i.roleId===roles[0].roleId)?.reReview,query).toBe(true);
  expect(body.items.filter(i=>i.reReview)).toHaveLength(1);
  expect(JSON.stringify(body)).not.toContain('疑似盜用');
  expect((body.items.find(i=>i.roleId===roles[0].roleId) as {workVisibility?:{update?:string}}).workVisibility?.update).not.toBe('pending');
 }
});


it.each([false, true])('loads only requested author review histories with analyzed statistics=%s', async analyzed => {
  const {member, roles} = await fixture(4);
  const [source, alias, tied] = roles.map(row => row.roleId);
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2400)
    INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at)
    SELECT 'unrelated-'||i,100000+i,'arkolink','unrelated-source-'||i,'first','approved',i FROM n`).run();

  const submission = (id: string, roleId: string, status: string, time: number,
    flipOf: string | null = null, provider = 'arkolink') =>
    env.DB.prepare(`INSERT INTO review_submissions
      (id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at,note,flip_of)
      VALUES (?,100001,?,?,'first',?,?,?,?,?)`).bind(id,provider,roleId,status,time,time,`note ${id}`,flipOf);
  await env.DB.batch([
    submission('approved',source,'approved',10),
    submission('corrected',alias,'rejected',20,'approved'),
    submission('hidden',source,'pending',30,'approved'),
    submission('tie-first',tied,'pending',20),
    submission('tie-last',tied,'rejected',20),
    submission('foreign',source,'rejected',40,null,'retired'),
  ]);
  await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind('work',member,'arkolink',source,0).run();
  await env.DB.prepare(`INSERT INTO hosting_versions
    (version_id,work_id,member_id,operation_id,source_role_id,provider,created_at,submission_id,state)
    VALUES ('version','work',?,'op',?,'arkolink',20,'corrected','approved')`).bind(member,source).run();
  await env.DB.prepare(`INSERT INTO work_publication_permits(version_id,operation_id,epoch,state)
    VALUES ('version','publish-op',7,'cancelled')`).run();
  await env.DB.prepare(`INSERT INTO review_corrections
    (operation_id,submission_id,actor_member_id,actor_role,note,original_decided_at,created_at,state)
    VALUES ('correction','corrected',?,'admin','fixture',10,20,'complete')`).bind(member).run();
  if (analyzed) await env.DB.exec('ANALYZE');

  const samples: {sql:string; values:unknown[]; rows:unknown[]; reads:number}[] = [];
  const wrapDb = <T extends D1Database | D1DatabaseSession>(db:T):T => new Proxy(db, {get(target,key) {
    if (key === 'withSession' && 'withSession' in target) {
      return (constraint?:string) => wrapDb(target.withSession(constraint));
    }
    if (key !== 'prepare') {
      const value = Reflect.get(target,key);
      return typeof value === 'function' ? value.bind(target) : value;
    }
    return (sql: string) => {
      const statement = target.prepare(sql);
      if (!sql.includes('AS ever_public') || !sql.includes('ROW_NUMBER()')) return statement;
      return {bind: (...values:unknown[]) => ({all: async () => {
        const result = await statement.bind(...values).all();
        samples.push({sql, values, rows:result.results, reads:result.meta.rows_read});
        return result;
      }})};
    };
  }});

  const response = await request('?access=nonpublic&pageSize=4',true,wrapDb(env.DB));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({items:[
    {roleId:source,workVisibility:{everPublic:true,review:'rejected',reviewId:'corrected'}},
    {roleId:alias,workVisibility:{everPublic:false,review:'none'}},
    {roleId:tied,workVisibility:{everPublic:false,review:'rejected',reviewId:'tie-last'}},
    {roleId:roles[3].roleId,workVisibility:{everPublic:false,review:'none'}},
  ]});
  expect(samples).toHaveLength(1);
  const [sample] = samples;
  const old = await env.DB.prepare(`SELECT * FROM (
    SELECT s.id,s.kind,s.status,s.note,s.submitted_at,s.decided_at,s.reject_reasons,s.approve_suggestions,
      COALESCE(v.source_role_id,s.source_role_id) AS source,g.epoch AS permit_epoch,
      ROW_NUMBER() OVER(PARTITION BY COALESCE(v.source_role_id,s.source_role_id) ORDER BY s.submitted_at DESC,s.rowid DESC) AS n,
      MAX(CASE WHEN s.status='approved' THEN 1 ELSE 0 END) OVER(PARTITION BY COALESCE(v.source_role_id,s.source_role_id)) AS ever_public
    FROM review_submissions s LEFT JOIN hosting_versions v ON v.submission_id=s.id
    LEFT JOIN work_publication_permits g ON g.version_id=v.version_id
    WHERE s.provider='arkolink' AND COALESCE(v.source_role_id,s.source_role_id) IN(SELECT value FROM json_each(?))
      AND NOT ${FLIP_HIDDEN('s')}) WHERE n=1`).bind(...sample.values).all();
  expect(sample.rows).toEqual(old.results);
  const plan = await env.DB.prepare('EXPLAIN QUERY PLAN '+sample.sql).bind(...sample.values).all<{detail:string}>();
  console.log('Owner review batch rows read', {analyzed, baseline:old.meta.rows_read, optimized:sample.reads});
  expect(sample.reads).toBeLessThan(old.meta.rows_read / 10);
  expect(plan.results.map(row=>row.detail).join('\n')).toContain('idx_owner_review_submissions_source');
  expect(plan.results.map(row=>row.detail).join('\n')).toContain('idx_owner_review_hosting_source');
});
