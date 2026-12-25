import { scoreGateway } from '../src/score-eligibility';
import {createExecutionContext,env,waitOnExecutionContext} from 'cloudflare:test';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import worker,{iconCache} from '../src/index';
import {getCard,upsertCard} from '../src/cards';
import {identitiesFor,makeMember,makeReviewer,recordD1,resetDb,restoreUpstream,role,testHandle} from './helpers';
import {upstream} from '../src/upstream';
import {ADULT_CONSENT_VERSION} from '../shared/adult-consent';
import {signShortcutKey} from '../src/shortcut';
import {opsMetrics} from '../src/ops-metrics';
import {refreshCardSitemap} from '../src/sitemap';
import {workPolicyGateway} from '../src/work-policy';
import {hostGateway} from '../src/hosting';
import {HttpError,type Env} from '../src/types';
import {authorLine} from '../src/head';
import {boardCache,verifiedListKey,writeBoardCache} from '../src/board-cache';
import {lockedDiscoveryKeys} from '../shared/tag-catalog';
import {BOOKMARK_COOKIE} from '../src/d1-session';
import {AggregateProofExpired,AggregateProofRevisionChanged,publicReadFailureDetail,VisibilityProviderUnavailable} from '../src/work-read-failures';
import {provePublicAggregates,proveScheduledPublicCatalog} from '../src/work-read';
import {readScheduledAggregateProof,refreshScheduledAggregateProof} from '../src/scheduled-aggregate-proof';

beforeEach(async () => { await resetDb(); vi.spyOn(scoreGateway, 'read').mockResolvedValue({ eligible: true, turns: 6, credits: '0', requiredTurns: 6, paidTurns: 3, requiredCredits: '500' }); });
afterEach(()=>{vi.restoreAllMocks();restoreUpstream();});

it('does not treat a local author number or profile token as permission to read a managed private card',async()=>{
 const {source}=await managedFixture();providerFixture('private');identitiesFor({arkolink:{author:11}});
 vi.spyOn(workPolicyGateway,'owner').mockRejectedValue(new HttpError(403,'insufficient_scope'));
 const response=await request('/v1/cards/'+source,'author');expect(response.status).toBe(404);expect(await response.text()).not.toContain('Stale managed work');
});
it('uses the actual owner read scope and latest saved source for managed private author preview',async()=>{
 const {source}=await managedFixture();providerFixture('private');identitiesFor({arkolink:{author:11}});
 vi.spyOn(workPolicyGateway,'owner').mockResolvedValue({managed:true} as any);
 const read=vi.spyOn(hostGateway,'read').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Latest owned draft'}));
 const response=await request('/v1/cards/'+source,'author');expect(response.status).toBe(200);expect(await response.json()).toMatchObject({name:'Latest owned draft',canInteract:false,listed:false});expect(read).toHaveBeenCalledTimes(1);
});

async function managedFixture(){
 const source=crypto.randomUUID(),target=crypto.randomUUID(),work=crypto.randomUUID();
 const member=await makeMember(11);
 await upsertCard(env.DB,role({roleId:source,authorNumId:11,name:'Stale managed work'}),Date.now(),{status:'approved'});
 await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE source_role_id=?').bind(target,source).run();
 await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(work,member,'arkolink',source,Date.now()).run();
 await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink',?,'public',1,'none',?)").bind(work,source,target).run();
 return {source,target,work};
}
function providerFixture(access:'public'|'unlisted'|'private'='private'){
 const current={access,mode:'ok' as 'ok'|'offline'|'missing'|'wrongWork'};
 const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
  if(!String(input).endsWith('/hosting/work-access/batch'))throw new Error('Unexpected network in managed board fixture');
  if(current.mode==='offline')throw new Error('Fixture Provider unavailable');
  const body=JSON.parse(String(init?.body)) as {items:{sourceRoleId:string;workId:string;targetRoleId:string}[]};
  return Response.json({items:current.mode==='missing'?[]:body.items.map(item=>({...item,...(current.mode==='wrongWork'?{workId:crypto.randomUUID()}:{}),managed:true,access:current.access,epoch:2,restriction:'none',approvedRoleId:item.targetRoleId===item.sourceRoleId?'':item.targetRoleId,shareRoleId:current.access==='public'?item.targetRoleId:current.access==='unlisted'?item.sourceRoleId:'',targetReadable:current.access!=='private',listed:current.access==='public'}))});
 });
 return {current,network};
}
async function board(vars:Partial<Env>={}){
 const context=createExecutionContext();
 const response=await worker.fetch(new Request('https://c.test/v1/cards'),{...env,HOSTING_SERVICE_KEY:'fixture-issuer',...vars},context);
 const body=await response.json() as {items:unknown[]};
 await waitOnExecutionContext(context);
 return {response,body};
}
async function request(path:string,token?:string,init:RequestInit={},db=env.DB,vars:Partial<Env>={}){
 const context=createExecutionContext();
 const response=await worker.fetch(new Request(path.startsWith('http')?path:'https://c.test'+path,{...init,headers:{...init.headers,...(token?{Authorization:'Bearer '+token}:{})}}),{...env,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer',...vars},context);
 await waitOnExecutionContext(context);return response;
}

function capturePublicReadEvents() {
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}}};
 const captured=()=>events.map(point=>[point.blobs?.[2],point.doubles?.[3],point.blobs?.[13]]);
 return {vars,captured};
}

it.each([
 ['/v1/tags', 'FROM managed_work_access p JOIN cards c', 'D1_ERROR: D1 DB is overloaded. Requests queued for too long.', 'public_d1_overloaded'],
 ['/v1/tags/counts', 'FROM managed_work_access p JOIN cards c', 'D1 DB storage operation exceeded timeout which caused object to be reset.', 'public_d1_timeout'],
 ['/v1/cards', 'FROM moderation_clock', 'D1_ERROR: database admission failed (7429)', 'public_d1_overloaded'],
 ['/v1/tags', 'FROM managed_work_access p JOIN cards c', 'D1_ERROR: SQLITE_CONSTRAINT for fixture 7429', 'public_d1_other'],
 ['/v1/cards', 'FROM moderation_clock', 'D1 DB reset because its code was updated.', 'public_d1_reset'],
 ['/v1/tags/counts', 'FROM managed_work_access p JOIN cards c', 'D1_ERROR: Network connection lost.', 'public_d1_connection'],
 ['/v1/cards', 'FROM moderation_clock', 'Unclassified fixture timed out', 'public_other'],
])('classifies public read 5xx on %s without exposing exception text',async(path,query,message,reason)=>{
 const db=new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return undefined;
  if(key==='prepare')return (sql:string)=>{
   if(sql.includes(query))throw new Error(message);
   return target.prepare(sql);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const {vars,captured}=capturePublicReadEvents();
 const response=await request(`https://${reason}.test${path}`,undefined,{},db,vars);
 const status=reason==='public_other'||reason==='public_d1_other'?500:503;
 expect(response.status).toBe(status);
 expect(await response.json()).toEqual({error:status===500?'internal error':'temporarily_unavailable'});
 expect(captured()).toEqual([[path,status,reason]]);
});
it('revalidates a managed public candidate before returning a stale positive board result',async()=>{
 const {source}=await managedFixture();const {network}=providerFixture();
 const {response,body}=await board();
 expect(response.status).toBe(200);expect(body.items).toEqual([]);expect(network).toHaveBeenCalledTimes(1);
 expect((await getCard(env.DB,source))?.status).toBe('approved');
});

it.each(['network','timeout','503'] as const)('recovers one transient current-policy read (%s) without using a stale grant',async kind=>{
 const {source,work}=await managedFixture();const {network}=providerFixture('public');
 network.mockImplementationOnce(async()=>{
  if(kind==='network')throw new TypeError('Synthetic connection reset');
  if(kind==='timeout')throw new DOMException('Synthetic deadline','TimeoutError');
  return Response.json({error:'synthetic_unavailable'},{status:503});
 });
 const result=await board();expect(result.response.status).toBe(200);expect(result.body.items).toHaveLength(1);expect(network).toHaveBeenCalledTimes(2);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain(`hearthroom_visibility_provider_failures_total{attempt="initial",outcome="${kind==='network'?'transport':kind==='timeout'?'timeout':'http_5xx'}"} 1`);
 expect(metrics).toContain('hearthroom_visibility_provider_retries_total{operation="public_batch",outcome="recovered"} 1');
 expect(metrics).not.toContain(source);expect(metrics).not.toContain(work);
});

it('rechecks a warm candidate cache after a transport retry and honors the current private denial',async()=>{
 await managedFixture();const {network,current}=providerFixture('public');
 expect((await board()).body.items).toHaveLength(1);current.access='private';
 network.mockRejectedValueOnce(new TypeError('Synthetic connection reset'));
 const result=await board();expect(result.response.status).toBe(200);expect(result.response.headers.get('X-Cache')).toBe('hit');expect(result.body.items).toEqual([]);expect(network).toHaveBeenCalledTimes(3);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_provider_retries_total{operation="public_batch",outcome="recovered"} 1');
});

function accelerateRestartRetry() {
 const timer=globalThis.setTimeout;
 return vi.spyOn(globalThis,'setTimeout').mockImplementation(((...params:Parameters<typeof setTimeout>)=>{
  const [callback,ms,...args]=params;
  return timer(callback,typeof ms==='number'&&ms>=6000&&ms<=8500?0:ms,...args);
 }) as typeof setTimeout);
}

it('rechecks a warm public list after the restart window using fresh authority',async()=>{
 await managedFixture();const {network,current}=providerFixture('public');
 expect((await board()).body.items).toHaveLength(1);
 const timer=accelerateRestartRetry();
 network.mockRejectedValueOnce(new TypeError('Fixture restart connection unavailable'));
 network.mockResolvedValueOnce(new Response('Fixture gateway unavailable',{status:503}));
 current.access='private';
 const result=await board();
 expect(result.response.status).toBe(200);
 expect(result.response.headers.get('X-Cache')).toBe('hit');
 expect(result.body.items).toEqual([]);
 expect(network).toHaveBeenCalledTimes(4);
 expect(timer.mock.calls.some(([,ms])=>typeof ms==='number'&&ms>=6000&&ms<=8500)).toBe(true);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_provider_retries_total{operation="public_batch_delayed",outcome="recovered"} 1');
});

it('rechecks a cold aggregate after two quick gateway failures',async()=>{
 await managedFixture();const {network}=providerFixture('public');
 accelerateRestartRetry();
 network.mockResolvedValueOnce(new Response('Fixture bad gateway',{status:502}));
 network.mockResolvedValueOnce(new Response('Fixture gateway deadline',{status:504}));
 const response=await request('https://aggregate-restart.test/v1/tags/counts?zone=zh');
 expect(response.status).toBe(200);
 expect(network).toHaveBeenCalledTimes(3);
});

it('fails closed if a local visibility fence changes during the delayed read',async()=>{
 const {source}=await managedFixture();const {network}=providerFixture('public');
 accelerateRestartRetry();
 const read=network.getMockImplementation()!;
 network.mockResolvedValueOnce(new Response('Fixture gateway unavailable',{status:503}));
 network.mockResolvedValueOnce(new Response('Fixture gateway unavailable',{status:503}));
 network.mockImplementationOnce(async(input,init)=>{
  await env.DB.prepare('UPDATE cards SET board_hidden=1 WHERE source_role_id=?').bind(source).run();
  return read(input,init);
 });
 const result=await board();
 expect(result.response.status).toBe(503);
 expect(result.body).toEqual({error:'visibility_sync_pending'});
 expect(network).toHaveBeenCalledTimes(3);
});

it('omits a card hidden outside the managed batch during delayed proof',async()=>{
 await managedFixture();
 const {network}=providerFixture('public');
 const legacy=crypto.randomUUID();
 await upsertCard(env.DB,role({roleId:legacy,authorNumId:23,name:'Public legacy fixture'}),Date.now(),{status:'approved'});
 const origin='https://aggregate-restart-catalog-change.test';
 const path=origin+'/v1/tags/counts?zone=zh';
 const startedAt=Date.now();
 const now=vi.spyOn(Date,'now').mockReturnValue(startedAt);
 const initial=await request(path);
 expect(initial.status).toBe(200);
 expect(await initial.json()).toMatchObject({ratings:{none:2}});
 const oldRevision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 now.mockReturnValue(startedAt+31_000);
 accelerateRestartRetry();
 const read=network.getMockImplementation()!;
 network.mockResolvedValueOnce(new Response('Fixture gateway unavailable',{status:503}));
 network.mockResolvedValueOnce(new Response('Fixture gateway unavailable',{status:503}));
 network.mockImplementationOnce(async(input,init)=>{
  await env.DB.batch([
   env.DB.prepare("INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES ('arkolink',?)").bind(legacy),
   env.DB.prepare("UPDATE moderation_state SET board_hidden=1 WHERE provider='arkolink' AND source_role_id=?").bind(legacy),
  ]);
  return read(input,init);
 });
 const response=await request(path);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 expect(revision).toBeGreaterThan(oldRevision!);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({ratings:{none:1}});
 expect(network).toHaveBeenCalledTimes(5);
});

it('rechecks current Provider and local visibility for a shared first-screen candidate',async()=>{
 const {source,work}=await managedFixture();const {current,network}=providerFixture('public');
 await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES ('public_candidate_projection_cache','true',1)").run();
 const first=await request('/v1/cards?sort=new&zone=all&lang=en&limit=1');
 expect((await first.json() as {items:unknown[]}).items).toHaveLength(1);
 current.access='private';
 const warm=await request('/v1/cards?sort=new&zone=all&lang=ja&limit=2');
 expect(warm.status).toBe(200);expect(warm.headers.get('X-Cache-Layer')).toBe('edge');
 expect((await warm.json() as {items:unknown[]}).items).toEqual([]);
 expect(network).toHaveBeenCalledTimes(2);
 expect((await getCard(env.DB,source))?.status).toBe('approved');

 current.access='public';
 await env.DB.prepare("UPDATE managed_work_access SET access='private',epoch=3 WHERE work_id=?").bind(work).run();
 const fenced=await request('/v1/cards?sort=new&zone=all&lang=ko&limit=3');
 expect(fenced.status).toBe(200);expect(fenced.headers.get('X-Cache-Layer')).toBe('origin');
 expect((await fenced.json() as {items:unknown[]}).items).toEqual([]);
 expect(network).toHaveBeenCalledTimes(2);
});

it.each(['network','timeout','500','503'] as const)('bounds retries and returns no partial public data for persistent %s',async kind=>{
 await managedFixture();const {network}=providerFixture('public');
 const {vars,captured}=capturePublicReadEvents();
 accelerateRestartRetry();
 const delayed=kind==='network'||kind==='503';
 network.mockImplementation(async()=>{
  if(kind==='network')throw new TypeError('Synthetic connection reset');
  if(kind==='timeout')throw new DOMException('Synthetic deadline','TimeoutError');
  return Response.json({error:'synthetic_unavailable'},{status:Number(kind)});
 });
 const result=await board(vars);expect(result.response.status).toBe(503);expect(result.body).toEqual({error:'visibility_provider_unavailable'});expect(network).toHaveBeenCalledTimes(delayed?3:2);
 expect(captured()).toEqual([['/v1/cards',503,'public_provider_unavailable']]);
 const metrics=await opsMetrics(env.DB);
 for(const attempt of ['initial','retry'])expect(metrics).toContain(`hearthroom_visibility_provider_failures_total{attempt="${attempt}",outcome="${kind==='network'?'transport':kind==='timeout'?'timeout':'http_5xx'}"} 1`);
 expect(metrics).toContain('hearthroom_visibility_provider_retries_total{operation="public_batch",outcome="exhausted"} 1');
 if(delayed)expect(metrics).toContain('hearthroom_visibility_provider_retries_total{operation="public_batch_delayed",outcome="exhausted"} 1');
});

it.each(['401','429','json','missing','wrongWork'] as const)('does not retry an untrusted or backpressured policy response (%s)',async kind=>{
 await managedFixture();const {network,current}=providerFixture('public');
 if(kind==='401'||kind==='429')network.mockImplementation(async()=>Response.json({error:'synthetic_denied'},{status:Number(kind)}));
 else if(kind==='json')network.mockImplementation(async()=>new Response('{',{headers:{'Content-Type':'application/json'}}));
 else current.mode=kind;
 const result=await board();expect(result.response.status).toBe(503);expect(result.body).toEqual({error:'visibility_provider_unavailable'});expect(network).toHaveBeenCalledTimes(1);
 const metrics=await opsMetrics(env.DB);expect(metrics).toContain(`hearthroom_visibility_provider_failures_total{attempt="initial",outcome="${kind==='401'?'http_4xx':kind==='429'?'http_429':'invalid_response'}"} 1`);
 expect(metrics).not.toContain('hearthroom_visibility_provider_retries_total{');
});

async function adultReader(){
 identitiesFor({arkolink:{reader:42,author:11}});const reader=await makeMember(42);
 await env.DB.prepare('UPDATE members SET show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION,reader).run();
 return reader;
}
const jsonBody=(method:string,body:unknown):RequestInit=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

it.each(['comments','comments/count','score'])('denies stale private managed %s reads',async path=>{
 const {source}=await managedFixture();providerFixture('private');const row=(await getCard(env.DB,source))!;
 expect((await request(`/v1/cards/${row.id}/${path}`)).status).toBe(404);
});

it('allows unreviewed unlisted comments and scores while keeping adult and author self-rating rules',async()=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted',approved_role_id=NULL WHERE work_id=?").bind(work).run();
 await env.DB.prepare("UPDATE cards SET status='unshared',approved_hosted_role_id=NULL WHERE source_role_id=?").bind(source).run();
 const row=(await getCard(env.DB,source))!;await adultReader();
 expect((await request(`/v1/cards/${row.id}/comments`)).status).toBe(403);
 expect((await request(`/v1/cards/${row.id}/comments`,'reader')).status).toBe(200);
 const comment=await request(`/v1/cards/${row.id}/comments`,'reader',jsonBody('POST',{content:'Unlisted comment'}));
 expect(comment.status).toBe(201);
 expect((await request(`/v1/cards/${row.id}/score`,'reader',jsonBody('PUT',{score:4}))).status).toBe(204);
 expect(await(await request(`/v1/cards/${row.id}/score`,'reader')).json()).toMatchObject({count:1,mine:4});
 const author=await makeMember(11);
 await env.DB.prepare('UPDATE members SET show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION,author).run();
 const own=await request(`/v1/cards/${row.id}/score`,'author',jsonBody('PUT',{score:5}));
 expect(own.status).toBe(403);expect(await own.json()).toMatchObject({error:'own_card'});
 expect((await env.DB.prepare('SELECT count(*) AS n FROM reward_event_outbox').first<{n:number}>())?.n).toBe(0);
});

it.each(['like','report'])('does not allow comment ID %s to bypass the current private work policy',async action=>{
 const {source}=await managedFixture();providerFixture('private');const row=(await getCard(env.DB,source))!;const reader=await adultReader();
 const comment=crypto.randomUUID(),author=await makeMember(11);
 await env.DB.prepare('INSERT INTO comments(id,card_id,member_id,content,created_at) VALUES(?,?,?,?,?)').bind(comment,row.id,author,'Existing private discussion',Date.now()).run();
 const response=await request(`/v1/comments/${comment}/${action}`,'reader',action==='like'?{method:'PUT'}:jsonBody('POST',{reason:'spam'}));
 expect(response.status).toBe(404);
 expect((await env.DB.prepare('SELECT like_count FROM comments WHERE id=?').bind(comment).first<{like_count:number}>())?.like_count).toBe(0);
 expect((await env.DB.prepare('SELECT count(*) AS n FROM comment_reports').first<{n:number}>())?.n).toBe(0);
});

it('returns only authorized contributors across cold and warm public aggregates',async()=>{
 const {source}=await managedFixture();
 await env.DB.prepare("UPDATE cards SET tags=?,fandom='Denied fandom',fandom_key='denied-fandom' WHERE source_role_id=?").bind(JSON.stringify(['劇情','Stale denied']),source).run();
 await upsertCard(env.DB,role({roleId:crypto.randomUUID(),authorNumId:11,name:'Stale allowed fixture',tags:['劇情','Stale allowed']}),Date.now(),{status:'approved'});
 const {network}=providerFixture('private');
 const origin='https://exclude-public-catalog.test';
 const startedAt=Date.now();
 vi.spyOn(Date,'now').mockReturnValue(startedAt);
 for(let i=0;i<2;i++){
  const cases=[
   ['/v1/tags',{items:expect.arrayContaining([{tag:'劇情',n:1},{tag:'Stale allowed',n:1}])}],
   ['/v1/tags/counts',{counts:{story:1}}],
   ['/v1/authors',{items:[expect.objectContaining({cardCount:1})]}],
   ['/v1/fandoms',{items:[]}],
   ['/v1/suggest?q=Stale',{cards:[expect.objectContaining({name:'Stale allowed fixture'})]}],
  ] as const;
  for(const [path,expected] of cases){
   const response=await request(origin+path);
   expect(response.status,path).toBe(200);
   const body=await response.json();
   expect(body).toMatchObject(expected);
   expect(JSON.stringify(body)).not.toMatch(/Stale (?:denied|managed work)|Denied fandom/);
  }
 }
 expect(network).toHaveBeenCalledTimes(1);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_aggregate_proof_exclusions_total{source="request",outcome="confirmed"} 1');
});

it('rechecks authority instead of accepting a future-dated proof after clock rollback',async()=>{
 await managedFixture();
 const {current,network}=providerFixture('public');
 const origin='https://aggregate-clock-rollback.test';
 const startedAt=Date.now();
 const now=vi.spyOn(Date,'now').mockReturnValue(startedAt);
 const cold=await request(origin+'/v1/tags');
 expect(cold.status).toBe(200);
 expect((await cold.json() as {items:unknown[]}).items.length).toBeGreaterThan(0);
 expect(network).toHaveBeenCalledTimes(1);
 current.access='private';
 now.mockReturnValue(startedAt-180);
 const warm=await request(origin+'/v1/authors');
 expect(warm.status).toBe(200);
 expect(await warm.json()).toMatchObject({items:[]});
 expect(network).toHaveBeenCalledTimes(2);
});

it('rejects the aggregate if the authority response omits a candidate',async()=>{
 await managedFixture();
 const {current}=providerFixture('public');current.mode='missing';
 const response=await request('https://incomplete-aggregate.test/v1/tags');
 expect(response.status).toBe(503);
 expect(await response.json()).toEqual({error:'visibility_provider_unavailable'});
});

it('reuses the zoned proof for tag counts only during its 30 second lifetime',async()=>{
 const origin='https://counts-proof.test';
 const path=origin+'/v1/tags/counts?zone=zh';
 await managedFixture();
 const {current,network}=providerFixture('public');
 const startedAt=Date.now();
 const now=vi.spyOn(Date,'now').mockReturnValue(startedAt);
 const {vars,captured}=capturePublicReadEvents();
 const cold=await request(path,undefined,{},env.DB,vars);
 expect(cold.status).toBe(200);
 expect((await request(origin+'/v1/tags?zone=zh')).status).toBe(200);
 current.access='private';
 now.mockReturnValue(startedAt+24_000);
 const warm=await request(path);
 expect(warm.status).toBe(200);
 expect(await warm.json()).toEqual(await cold.json());
 expect(network).toHaveBeenCalledTimes(1);
 now.mockReturnValue(startedAt+25_000);
 const expired=await request(path,undefined,{},env.DB,vars);
 expect(expired.status).toBe(200);
 expect(await expired.json()).toMatchObject({counts:{story:0}});
 expect(captured()).toEqual([['/v1/tags/counts',200,''],['/v1/tags/counts',200,'']]);
 expect(network).toHaveBeenCalledTimes(2);
});

it('joins concurrent misses for tag counts and top tags',async()=>{
 await managedFixture();
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  await new Promise(resolve=>setTimeout(resolve,30));
  return read(input,init);
 });
 const origin='https://aggregate-concurrent.test';
 const results=await Promise.all([
  request(origin+'/v1/tags/counts?zone=zh'),
  request(origin+'/v1/tags?zone=zh'),
  request(origin+'/v1/tags/counts?zone=zh&tag=story'),
 ]);
 expect(results.map(response=>response.status)).toEqual([200,200,200]);
 expect(network).toHaveBeenCalledTimes(1);
});

it.each(['/v1/tags','/v1/authors','/v1/fandoms','/v1/suggest?q=Stale'])('avoids the global proof scan on a warm %s request',async path=>{
 await managedFixture();const {network}=providerFixture('public');const {db,queries}=recordD1(env.DB);
 const cold=await request(path,undefined,{},db);
 expect(cold.status).toBe(200);expect(cold.headers.get('X-Cache')).toBe('miss');
 expect(network).toHaveBeenCalledTimes(1);
 expect(queries.some(sql=>sql.includes('FROM managed_work_access p JOIN cards c'))).toBe(true);
 queries.length=0;
 const warm=await request(path,undefined,{},db);
 expect(warm.status).toBe(200);expect(warm.headers.get('X-Cache')).toBe('hit');
 expect(await warm.json()).toEqual(await cold.json());
 expect(queries.some(sql=>sql.includes('FROM managed_work_access p JOIN cards c'))).toBe(false);
 expect(network).toHaveBeenCalledTimes(1);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_reads_total{surface="aggregate",outcome="allow"} 1\n');
});

it('shares a proof across aggregate routes in one zone and rechecks authority at 30 seconds',async()=>{
 await managedFixture();const {current,network}=providerFixture('public');
 const startedAt=Date.now();const now=vi.spyOn(Date,'now').mockReturnValue(startedAt);
 expect((await request('/v1/tags?zone=zh')).status).toBe(200);
 expect((await request('/v1/authors?zone=zh')).status).toBe(200);
 expect(network).toHaveBeenCalledTimes(1);
 current.access='private';
 expect(await (await request('/v1/tags?zone=all')).json()).toMatchObject({items:[]});
 now.mockReturnValue(startedAt+30_000);
 for(const path of ['/v1/tags?zone=zh','/v1/authors?zone=zh']){
  const response=await request(path);
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({items:[]});
 }
 expect(network).toHaveBeenCalledTimes(3);
});

it('invalidates warm aggregate results immediately when local visibility changes',async()=>{
 const {work}=await managedFixture();const {network}=providerFixture('public');
 const path='/v1/authors?zone=all';
 expect(await (await request(path)).json()).toMatchObject({items:[{accountNumId:11}]});
 await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 const response=await request(path);
 expect(response.status).toBe(200);expect(response.headers.get('X-Cache')).toBe('miss');
 expect(await response.json()).toMatchObject({items:[]});
 expect(network).toHaveBeenCalledTimes(1);
});

it('invalidates warm tag counts immediately when the local visibility revision changes',async()=>{
 await aggregateFixture(1);
 providerFixture('public');
 const path='https://counts-revision.test/v1/tags/counts?zone=zh';
 expect(await (await request(path)).json()).toMatchObject({counts:{story:1},ratings:{none:1}});
 await env.DB.prepare("UPDATE managed_work_access SET access='private'").run();
 const response=await request(path);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({counts:{story:0},ratings:{none:0}});
});

it.each(['private','delete','expiry'] as const)('reuses a verified public first screen and invalidates it on %s',async change=>{
 const {source,work}=await managedFixture();
 const {current,network}=providerFixture('public');
 const started=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(started);
 const url='https://verified-board.test/v1/cards?zone=zh&limit=5';
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'60'};
 const fetchList=()=>request(url,undefined,{},env.DB,vars);
 const response=await fetchList();
 expect(response.status).toBe(200);
 const original=await response.json();
 expect(original).toMatchObject({items:[{name:'Stale managed work'}]});
 expect(network).toHaveBeenCalledTimes(1);
 current.access='private';
 expect(await (await fetchList()).json()).toEqual(original);
 expect(network).toHaveBeenCalledTimes(1);
 expect((await request('/v1/cards/'+source,undefined,{},env.DB,vars)).status).toBe(404);
 if(change==='private'){
  await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 }else if(change==='delete'){
  await env.DB.prepare('DELETE FROM cards WHERE source_role_id=?').bind(source).run();
 }else{
  clock.mockReturnValue(started+60_000);
 }
 expect(await (await fetchList()).json()).toMatchObject({items:[]});
});


it('memoizes the observed revision briefly and refreshes an expired first page once in the background',async()=>{
 const {work}=await managedFixture();
 const {current,network}=providerFixture('public');
 const now=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(now);
 const {db,queries}=recordD1(env.DB);
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'300'};
 const url='https://board-refresh.test/v1/cards?zone=zh&sort=day&offset=0&lang=zh';
 const first=await request(url,undefined,{},db,vars);
 expect(first.status).toBe(200);
 const payload=await first.json();
 expect(await (await request(url,undefined,{},db,vars)).json()).toEqual(payload);
 expect(queries.filter(sql=>sql.includes('FROM moderation_clock'))).toHaveLength(1);
 const authorSession=env.DB.withSession('first-primary');
 await authorSession.prepare('SELECT 1').first();
 const bookmark=authorSession.getBookmark();
 expect(bookmark).toBeTruthy();
 expect((await request(url,undefined,{headers:{Cookie:`${BOOKMARK_COOKIE}=${bookmark}`}},db,vars)).status).toBe(200);
 expect(queries.filter(sql=>sql.includes('FROM moderation_clock'))).toHaveLength(2);
 expect(network).toHaveBeenCalledTimes(1);
 clock.mockReturnValue(now+299_000);
 expect((await request(url,undefined,{},db,vars)).headers.get('Server-Timing')).toContain('verified-cache;');
 expect(network).toHaveBeenCalledTimes(1);
 clock.mockReturnValue(now+300_000);
 const contexts=[createExecutionContext(),createExecutionContext()];
 const responses=await Promise.all(contexts.map(ctx=>worker.fetch(new Request(url),{...env,...vars,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer'},ctx)));
 for(const response of responses){
  expect(response.status).toBe(200);
  expect(response.headers.get('Server-Timing')).toContain('verified-cache;desc=stale');
  expect(await response.json()).toEqual(payload);
 }
 await Promise.all(contexts.map(waitOnExecutionContext));
 expect(network).toHaveBeenCalledTimes(2);
 const refreshed=await request(url,undefined,{},db,vars);
 expect(refreshed.headers.get('Server-Timing')).toContain('verified-cache;dur=');
 expect(network).toHaveBeenCalledTimes(2);
 current.access='private';
 await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 clock.mockReturnValue(now+309_999);
 expect(await (await request(url,undefined,{},db,vars)).json()).toEqual(payload);
 clock.mockReturnValue(now+310_000);
 expect(await (await request(url,undefined,{},db,vars)).json()).toMatchObject({items:[]});
});

it('keeps an already observed moderation revision when an ordinary session lands on a lagging replica',async()=>{
 await managedFixture();
 providerFixture('public');
 const now=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(now);
 let lagging=false;
 const db=new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return undefined;
  if(key==='prepare')return (sql:string)=>{
    if(!lagging || !sql.includes('FROM moderation_clock'))return target.prepare(sql);
    const result={first:async()=>({revision:0})};
    return {...result,bind:()=>result};
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'300'};
 const url='https://board-replica.test/v1/cards?sort=hot';
 expect((await request(url,undefined,{},db,vars)).status).toBe(200);
 clock.mockReturnValue(now+5_000);
 lagging=true;
 const day=url.replace('sort=hot','sort=day');
 const response=await request(day,undefined,{},db,{...vars,NOV_20_DAILY_RANK_EXTENSION_MINUTES:'360'});
 expect(response.status).toBe(503);
 expect(await response.json()).toEqual({error:'visibility_sync_pending'});
 lagging=false;
 expect((await request(url,undefined,{},db,vars)).status).toBe(200);
});

it('uses an unexpired verified guest first page when the moderation read is overloaded',async()=>{
 const {source,work}=await managedFixture();
 const {current,network}=providerFixture('public');
 const started=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(started);
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'60'};
 const url='https://overload-board.test/v1/cards?zone=zh&sort=day&offset=0&lang=zh';
 const initial=await request(url,undefined,{},env.DB,vars);
 expect(initial.status).toBe(200);
 const body=await initial.json<{items:unknown[]}>();
 expect(body.items).toHaveLength(1);
 // The primary refuses the moderation read, but other queries remain observable.
 const db=new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return undefined;
  if(key==='prepare')return (sql:string)=>{
   if(sql.includes('FROM moderation_clock'))throw new Error('D1_ERROR: database admission failed (7429)');
   return target.prepare(sql);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const {vars:events,captured}=capturePublicReadEvents();
 clock.mockReturnValue(started+59_000);
 const denied=await request(url,undefined,{},db,{...vars,MODERATION_V2_ENABLED:'true'});
 expect(denied.status).toBeGreaterThanOrEqual(500);
 const saved=await request(url,undefined,{},db,{...vars,...events});
 expect(saved.status).toBe(200);
 expect(saved.headers.get('Server-Timing')).toContain('verified-cache;');
 expect(saved.headers.get('X-Adult-Content')).toBe('0');
 expect(await saved.json()).toEqual(body);
 expect(captured()).toEqual([['/v1/cards',200,'first_screen_d1_overload_fallback']]);
 expect(network).toHaveBeenCalledTimes(1);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 const key=await verifiedListKey(url,revision!,{locale:'zh',sort:'day',limit:24,zone:'zh',tagGroups:[],lockedTags:lockedDiscoveryKeys()});
 const storageCtx=createExecutionContext();
 // A delayed write can replace the page under the same revision, but it cannot inherit another write's recovery window.
 await writeBoardCache(env,storageCtx,key,JSON.stringify(body),{edgeOnly:true,expiresAt:started+300_000,recoveryUntil:started+58_000});
 await waitOnExecutionContext(storageCtx);
 expect((await request(url,undefined,{},db,vars)).status).toBe(503);
 for(const [path,token,headers] of [
  [url.replace('offset=0','offset=24'),undefined,{}],
  [url+'&hide=story',undefined,{}],
  [url,'signed-in',{}],
  [url,undefined,{Cookie:'__Host-hr-session=expired-session'}],
 ] as const){
  expect((await request(path,token,{headers},db,vars)).status).toBe(503);
 }
 clock.mockReturnValue(started+60_000);
 expect((await request(url,undefined,{},db,vars)).status).toBe(503);
 current.access='private';
 await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 expect((await request('/v1/cards/'+source,undefined,{},env.DB,vars)).status).toBe(404);
 expect(await (await request(url,undefined,{},env.DB,vars)).json()).toMatchObject({items:[]});
});

it('rechecks the catalog revision before serving a long-lived tag count',async()=>{
 await aggregateFixture(1);
 const {current,network}=providerFixture('public');
 const started=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(started);
 const path='https://response-counts.test/v1/tags/counts?zone=zh';
 const fetchCounts=()=>request(path,undefined,{},env.DB,{PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'1800'});
 expect(await (await fetchCounts()).json()).toMatchObject({counts:{story:1}});
 expect(network).toHaveBeenCalledTimes(1);
 current.access='private';
 await env.DB.prepare("UPDATE managed_work_access SET access='private'").run();
 clock.mockReturnValue(started+1799_000);
 expect(await (await fetchCounts()).json()).toMatchObject({counts:{story:0}});
 expect(network).toHaveBeenCalledTimes(1);
 clock.mockReturnValue(started+1800_000);
 expect(await (await fetchCounts()).json()).toMatchObject({counts:{story:0}});
});

it('shares equivalent first-page defaults and issues the cursor for the actual request',async()=>{
 await aggregateFixture(26);
 const {network}=providerFixture('public');
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'60'};
 const origin='https://canonical-list.test/v1/cards';
 const get=(query:string)=>request(origin+'?'+query,undefined,{},env.DB,vars);
 const first=await get('sort=top');
 expect(first.status).toBe(200);
 const initial=await first.json<{items:unknown[];nextCursor:string}>();
 expect(initial.items).toHaveLength(24);
 expect(initial.nextCursor).toBeTruthy();
 const equivalent='sort=hot&zone=zh&limit=24&lang=zh';
 const warm=await get(equivalent+'&offset=0');
 expect(warm.status).toBe(200);
 expect(warm.headers.get('Server-Timing')).toContain('verified-cache;');
 const body=await warm.json<{items:unknown[];nextCursor:string}>();
 expect(body.items).toEqual(initial.items);
 expect(network).toHaveBeenCalledTimes(1);
 const next=await get(equivalent+'&offset=24&cursor='+encodeURIComponent(body.nextCursor));
 expect(next.status).toBe(200);
 expect((await next.json<{items:unknown[]}>()).items).toHaveLength(2);
});

it('shares only equivalent tag and hide filters on the verified first page',async()=>{
 await aggregateFixture(2);
 await env.DB.prepare(`UPDATE cards SET tags='["科幻"]' WHERE id=100002`).run();
 providerFixture('public');
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'60'};
 const get=(query:string)=>request('https://canonical-filter.test/v1/cards?sort=new&'+query,undefined,{},env.DB,vars);
 const all=await get('offset=0');
 expect((await all.json<{items:unknown[]}>()).items).toHaveLength(2);
 const filtered=await get('hide=story');
 expect((await filtered.json<{items:unknown[]}>()).items).toHaveLength(1);
 const warm=await get('hide=story&zone=zh&offset=0');
 expect(warm.headers.get('Server-Timing')).toContain('verified-cache;');
 expect((await warm.json<{items:unknown[]}>()).items).toHaveLength(1);
});

it.each([
 ['/v1/tags/counts',{counts:{story:1}}],
 ['/v1/tags',{items:[{tag:'劇情',n:1}]}],
] as const)('rebuilds %s on the current revision after a single visibility change',async(path,expected)=>{
 await aggregateFixture(2);
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 network.mockImplementationOnce(async(input,init)=>{
  const response=await read(input,init);
  await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE source_role_id='aggregate-source-1'").run();
  return response;
 });
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}}};
 const url=`https://discovery-revision-retry.test${path}?zone=zh`;
 const response=await request(url,undefined,{},env.DB,vars);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject(expected);
 expect(network).toHaveBeenCalledTimes(2);
 expect(events.map(point=>point.blobs?.[16])).toEqual(['revision_recovered']);
 const warm=await request(url);
 expect(warm.status).toBe(200);
 expect(await warm.json()).toMatchObject(expected);
 expect(network).toHaveBeenCalledTimes(2);
});

it('rejects an aggregate after one retry when the catalog keeps changing',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  const response=await read(input,init);
  await env.DB.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1').run();
  return response;
 });
 const path='https://counts-cold-revision.test/v1/tags/counts?zone=zh';
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}}};
 const response=await request(path,undefined,{},env.DB,vars);
 expect(response.status).toBe(503);
 expect(await response.json()).toEqual({error:'visibility_sync_pending'});
 expect(network).toHaveBeenCalledTimes(2);
 expect(events.map(point=>[point.blobs?.[13],point.blobs?.[16]])).toEqual([['public_proof_revision_changed','revision_changed']]);
});

it('separates proof revision change, expiry, sync pending, and provider outage in publicReadFailureDetail',()=>{
 expect(publicReadFailureDetail(new AggregateProofRevisionChanged(42))).toBe('public_proof_revision_changed');
 expect(publicReadFailureDetail(new AggregateProofExpired())).toBe('public_proof_expired');
 expect(publicReadFailureDetail(new VisibilityProviderUnavailable('timeout'))).toBe('public_provider_unavailable');
 expect(publicReadFailureDetail(new HttpError(503,'visibility_sync_pending'))).toBe('public_proof_unavailable');
 expect(publicReadFailureDetail(new HttpError(503,'visibility_read_budget_exceeded'))).toBe('public_proof_unavailable');
});

it('runs aggregate proof batches with bounded concurrency and preserves multi-batch restart recovery',async()=>{
 await aggregateFixture(1000);
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 let inFlight=0,maxInFlight=0;
 network.mockImplementation(async(input,init)=>{
  inFlight++;
  maxInFlight=Math.max(maxInFlight,inFlight);
  await new Promise(resolve=>setTimeout(resolve,15));
  try{return await read(input,init);}
  finally{inFlight--;}
 });
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 expect(await provePublicAggregates({...env,HOSTING_SERVICE_KEY:'fixture-issuer'},'zh',revision!)).toEqual([]);
 expect(network).toHaveBeenCalledTimes(5);
 expect(maxInFlight).toBeGreaterThan(1);
 expect(maxInFlight).toBeLessThanOrEqual(5);

 // Multi-batch wave 0 still recovers when Provider restarts and returns after the delayed window.
 network.mockClear();
 accelerateRestartRetry();
 let failedBatches=0;
 network.mockImplementation(async(input,init)=>{
  const body=JSON.parse(String(init?.body)) as {items:{sourceRoleId:string}[]};
  const isFirstBatch=body.items[0]?.sourceRoleId==='aggregate-source-1';
  if(isFirstBatch&&failedBatches<2){
   failedBatches++;
   return new Response('Fixture restarting',{status:503});
  }
  if(!isFirstBatch&&failedBatches<2)return new Response('Fixture restarting',{status:503});
  return read(input,init);
 });
 expect(await provePublicAggregates({...env,HOSTING_SERVICE_KEY:'fixture-issuer'},'zh',revision!)).toEqual([]);
});

it('aborts provePublicAggregates and proveScheduledPublicCatalog early when moderation_clock advances mid-scan',async()=>{
 await aggregateFixture(1200);
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 const {db,queries}=recordD1(env.DB);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 let bumped=false;
 network.mockImplementation(async(input,init)=>{
  const response=await read(input,init);
  if(!bumped){
   bumped=true;
   await env.DB.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1').run();
  }
  return response;
 });
 await expect(provePublicAggregates({...env,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer'},'zh',revision!))
  .rejects.toBeInstanceOf(AggregateProofRevisionChanged);
 // Page 1 (5 batches) ran, revision check caught the bump before fetching page 2 (batch 6).
 expect(network).toHaveBeenCalledTimes(5);
 expect(queries.filter(sql=>sql.includes('FROM managed_work_access p JOIN cards c'))).toHaveLength(1);

 // Scheduled proof also aborts between waves without firing wave 2.
 network.mockClear();
 bumped=false;
 const nextRev=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 await expect(proveScheduledPublicCatalog({...env,HOSTING_SERVICE_KEY:'fixture-issuer'},nextRev!,Date.now()+30_000))
  .rejects.toBeInstanceOf(AggregateProofRevisionChanged);
 expect(network).toHaveBeenCalledTimes(5);
});

it('clears backoff on revision_changed, keeps 15s backoff on provider outage, and retries scheduled refresh once after revision drift',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 const started=Date.now();
 vi.spyOn(Date,'now').mockReturnValue(started);
 const period=300_000;
 await expect(refreshScheduledAggregateProof(env.DB,period,'cron',async()=>{
  await env.DB.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1').run();
  const next=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
  throw new AggregateProofRevisionChanged(next!);
 })).rejects.toBeInstanceOf(AggregateProofRevisionChanged);
 const revRow=await env.DB.prepare("SELECT failed_until FROM public_aggregate_proof WHERE scope='scheduled-global-v2'").first<{failed_until:number}>();
 expect(revRow!.failed_until).toBe(0);

 // A real scheduled refresh retries once when moderation_clock advances mid-proof and publishes the newer revision.
 let drifted=false;
 network.mockImplementation(async(input,init)=>{
  const response=await read(input,init);
  if(!drifted){
   drifted=true;
   await env.DB.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1').run();
  }
  return response;
 });
 const ctx=createExecutionContext();
 await worker.scheduled({cron:'* * * * *',scheduledTime:started,noRetry:()=>{}} as ScheduledController,
  {...env,HOSTING_SERVICE_KEY:'fixture-issuer',PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5',PUBLIC_CATALOG_SYNC_ENABLED:'false'},ctx);
 await waitOnExecutionContext(ctx);
 const latestRev=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 expect((await readScheduledAggregateProof(env.DB,latestRev!,period))?.expiresAt).toBeGreaterThan(started);
 expect(network.mock.calls.filter(([url])=>String(url).endsWith('/work-access/batch'))).toHaveLength(2);

 vi.spyOn(Date,'now').mockReturnValue(started+period+1_000);
 await expect(refreshScheduledAggregateProof(env.DB,period,'cron',async()=>{
  throw new VisibilityProviderUnavailable('timeout');
 })).rejects.toBeInstanceOf(VisibilityProviderUnavailable);
 const outageRow=await env.DB.prepare("SELECT failed_until FROM public_aggregate_proof WHERE scope='scheduled-global-v2'").first<{failed_until:number}>();
 expect(outageRow!.failed_until).toBe(started+period+1_000+15_000);
});

it('never retries an aggregate below the revision already observed on primary',async()=>{
 await aggregateFixture(1);
 const previous=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 let primaryAfterWrite=0;
 let changed=false;
 const db=new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return (constraint:Parameters<D1Database['withSession']>[0])=>{
   const session=target.withSession(constraint);
   if(changed&&++primaryAfterWrite===1)return session;
   return new Proxy(session,{get(bound,property){
    if(property==='prepare')return (sql:string)=>sql==='SELECT revision FROM moderation_clock WHERE id=1'
     ? {first:async()=>({revision:previous})} : bound.prepare(sql);
    const value=Reflect.get(bound,property);
    return typeof value==='function'?value.bind(bound):value;
   }});
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const {network}=providerFixture('public');
 const read=network.getMockImplementation()!;
 network.mockImplementationOnce(async(input,init)=>{
  const response=await read(input,init);
  await env.DB.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1').run();
  changed=true;
  return response;
 });
 const result=await request('https://counts-lagging-revision-retry.test/v1/tags/counts?zone=zh',undefined,{},db);
 expect(result.status).toBe(503);
 expect(await result.json()).toEqual({error:'visibility_sync_pending'});
 expect(primaryAfterWrite).toBe(2);
 expect(network).toHaveBeenCalledTimes(1);
});

it('rechecks the viewer’s adult access when retrying the public author aggregate',async()=>{
 const {source}=await managedFixture();
 const {network}=providerFixture('public');
 identitiesFor({arkolink:{reader:42}});
 const reader=await makeMember(42);
 await env.DB.prepare("UPDATE cards SET rating='R' WHERE source_role_id=?").bind(source).run();
 await env.DB.prepare('UPDATE members SET show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION,reader).run();
 const before=await request('https://authors-adult-before-retry.test/v1/authors?zone=zh&nsfw=1','reader');
 expect(before.status).toBe(200);
 expect(await before.json()).toMatchObject({items:[{accountNumId:11}]});

 const read=network.getMockImplementation()!;
 network.mockImplementationOnce(async(input,init)=>{
  const response=await read(input,init);
  await env.DB.batch([
   env.DB.prepare('UPDATE members SET show_nsfw=0 WHERE id=?').bind(reader),
   env.DB.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1'),
  ]);
  return response;
 });
 const after=await request('https://authors-adult-access-retry.test/v1/authors?zone=zh&nsfw=1','reader');
 expect(after.status).toBe(200);
 expect(await after.json()).toMatchObject({items:[]});
 expect(network).toHaveBeenCalledTimes(3);
});

// Real D1 contributors span multiple policy batches; the Provider mock remains
// bounded and returns the current authority for every requested identity.
async function aggregateFixture(size:number){
 const member=await makeMember(11);
 for(let start=0;start<size;start+=50){
  const cards=Array.from({length:Math.min(50,size-start)},(_,i)=>{
   const n=start+i+1;
   return env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,names,tags,zone,status,registered_at,last_synced_at)
    VALUES(?,'arkolink',?,11,'{"zh":"Aggregate fixture"}','["劇情"]','zh','approved',1,1)`).bind(100000+n,`aggregate-source-${n}`);
  });
  await env.DB.batch(cards);
 }
 await env.DB.prepare(`INSERT INTO works(id,member_id,source_provider,source_role_id,created_at)
  SELECT 'aggregate-work-'||id,?,'arkolink',source_role_id,1 FROM cards`).bind(member).run();
 await env.DB.prepare(`INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id)
  SELECT 'aggregate-work-'||id,'arkolink',source_role_id,'public',1,'none',source_role_id FROM cards`).run();
}

it('uses a fresh catalog receipt for cold aggregates in multiple zones',async()=>{
 await aggregateFixture(3);
 const {network}=providerFixture('public');
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 await env.DB.prepare("INSERT INTO public_aggregate_proof(scope,revision,expires_at) VALUES('scheduled-global-v2',?,?)")
  .bind(revision,Date.now()+240_000).run();
 const vars={PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5',PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'0'};
 const {db,queries}=recordD1(env.DB);
 for(const path of ['/v1/tags?zone=zh','/v1/tags/counts?zone=all','/v1/fandoms?zone=en']){
  const response=await request('https://scheduled-aggregate.test'+path,undefined,{},db,vars);
  expect(response.status).toBe(200);
  expect(response.headers.get('Server-Timing')).toContain('aggregate-proof;desc="scheduled"');
 }
 expect(queries.some(sql=>sql.includes('FROM managed_work_access p JOIN cards c'))).toBe(false);
 expect(network).not.toHaveBeenCalled();
 const fallback=await request('https://scheduled-aggregate.test/v1/tags?zone=zh',undefined,{},db,{
  ...vars,PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'0',
 });
 expect(fallback.status).toBe(200);
 expect(fallback.headers.get('Server-Timing')).toContain('aggregate-proof;desc="miss"');
 expect(network).toHaveBeenCalledTimes(1);
});

it('persists scheduled exclusions and applies them to response caches across zones',async()=>{
 await aggregateFixture(3);
 const {network}=providerFixture('public');
 const normal=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  const r=await normal(input,init);
  const b=await r.json<{items:{sourceRoleId:string}[]}>();
  return Response.json({items:b.items.map(item=>item.sourceRoleId==='aggregate-source-2'
   ? {...item,targetReadable:false,listed:false} : item)});
 });
 const proofEnv={...env,HOSTING_SERVICE_KEY:'fixture-issuer',PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5'};
 const rev=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 expect(await refreshScheduledAggregateProof(env.DB,300_000,'cron',
  (revision,deadline)=>proveScheduledPublicCatalog(proofEnv,revision,deadline))).toBe(true);
 expect(await readScheduledAggregateProof(env.DB,rev!,300_000)).toMatchObject({excludedCardIds:[100002]});
 for(const zone of ['zh','all','zh']){
  const response=await request('https://scoped-scheduled-exclusions.test/v1/tags/counts?zone='+zone,undefined,{},env.DB,proofEnv);
  expect(response.status).toBe(200);
  expect(response.headers.get('Server-Timing')).toContain('aggregate-proof;desc="scheduled"');
  expect(await response.json()).toMatchObject({counts:{story:2}});
 }
 expect(network).toHaveBeenCalledTimes(1);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_aggregate_proof_exclusions_total{source="scheduled",outcome="confirmed"} 1');
});

it('keeps aggregate response caches short even while the catalog receipt remains valid',async()=>{
 await managedFixture();
 const {network}=providerFixture('public');
 const started=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(started);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 await env.DB.prepare("INSERT INTO public_aggregate_proof(scope,revision,expires_at) VALUES('scheduled-global-v2',?,?)")
  .bind(revision,started+300_000).run();
 const vars={PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5'};
 const origin='https://scheduled-response.test';
 const tags=()=>request(origin+'/v1/tags',undefined,{},env.DB,vars);
 const author=await request(origin+'/authors/'+testHandle(11),undefined,{},env.DB,vars);
 expect(author.headers.get('Cache-Control')).toBe('public, max-age=30, must-revalidate');
 expect((await tags()).headers.get('X-Cache')).toBe('miss');
 expect((await tags()).headers.get('X-Cache')).toBe('hit');
 clock.mockReturnValue(started+30_000);
 const refreshed=await tags();
 expect(refreshed.headers.get('X-Cache')).toBe('miss');
 expect(refreshed.headers.get('Server-Timing')).toContain('aggregate-proof;desc="scheduled"');
 expect(network).not.toHaveBeenCalled();
});

it('builds one compact proof in bounded Provider batches and refreshes on the configured cadence',async()=>{
 await aggregateFixture(401);
 const {network}=providerFixture('public');
 const {db,queries}=recordD1(env.DB);
 const started=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(started);
 const period=300_000;
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 if(revision===null)throw new Error('Fixture moderation clock missing');
 const build=async(rev:number,deadline:number)=>{
  const excluded=await proveScheduledPublicCatalog({...env,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer'},rev,deadline);
  clock.mockReturnValue(Date.now()+2_000);
  return excluded;
 };
 expect(await refreshScheduledAggregateProof(env.DB,period,'cron',build)).toBe(true);
 expect(await readScheduledAggregateProof(env.DB,revision,period)).toEqual({expiresAt:started+period,excludedCardIds:[]});
 expect(queries.filter(sql=>sql.includes('FROM managed_work_access p JOIN cards c'))).toHaveLength(1);
 expect(network.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).items.length)).toEqual([200,200,1]);
 clock.mockReturnValue(started+180_000);
 expect(await refreshScheduledAggregateProof(env.DB,period,'cron',build)).toBe(false);
 expect(network).toHaveBeenCalledTimes(3);
 clock.mockReturnValue(started+period);
 expect(await readScheduledAggregateProof(env.DB,revision,period)).toBeNull();
 expect(await refreshScheduledAggregateProof(env.DB,period,'cron',build)).toBe(true);
 expect(network).toHaveBeenCalledTimes(6);
});

it('does not publish an in-flight proof superseded by a visibility change',async()=>{
 const {work}=await managedFixture();
 const period=300_000;
 const changes=()=>env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 const entered=Promise.withResolvers<number>();
 const unblock=Promise.withResolvers<void>();
 const original=refreshScheduledAggregateProof(env.DB,period,'cron',async revision=>{
  entered.resolve(revision);
  await unblock.promise;
  return [];
 });
 try{
  const previousRevision=await entered.promise;
  const other=vi.fn<() => Promise<number[]>>();
  expect(await refreshScheduledAggregateProof(env.DB,period,'cron',other)).toBe(false);
  expect(other).not.toHaveBeenCalled();
  await changes();
  expect(await readScheduledAggregateProof(env.DB,previousRevision,period)).toBeNull();
 }finally{
  unblock.resolve();
  expect(await original).toBe(false);
 }
 const build=vi.fn(async()=>[]);
 expect(await refreshScheduledAggregateProof(env.DB,period,'visibility_change',build)).toBe(true);
 expect(build).toHaveBeenCalledTimes(1);
});

it('samples at most one of twenty background observations and shares the existing Provider result',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 await env.DB.prepare('DELETE FROM public_aggregate_proof').run();
 await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('public_aggregate_proof_shadow','true',1)").run();
 for(let i=0;i<21;i++){
  const origin=`https://shadow-sample-${Math.min(i,19)}.test`;
  const response=await request(origin+'/v1/tags/counts?zone=zh');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({counts:{story:1}});
 }
 expect(network).toHaveBeenCalledTimes(20);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM public_aggregate_proof WHERE expires_at>0').first<number>('n')).toBe(1);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain('hearthroom_aggregate_proof_shadow_total{operation="build",outcome="sampled"} 1');
 expect(metrics).toContain('hearthroom_aggregate_proof_shadow_total{operation="build",outcome="success"} 1');
});

it('lets a public response finish while the background publication waits, then stops publication when disabled',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 await env.DB.prepare('DELETE FROM public_aggregate_proof').run();
 await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('public_aggregate_proof_shadow','true',1)").run();
 const release=Promise.withResolvers<void>();
 const entered=Promise.withResolvers<void>();
 const wrapStatement=(statement:D1PreparedStatement):D1PreparedStatement=>new Proxy(statement,{get(target,key){
  if(key==='bind')return (...args:unknown[])=>wrapStatement(target.bind(...args));
  if(key==='run')return async()=>{entered.resolve();await release.promise;return target.run();};
  return Reflect.get(target,key);
 }});
 const wrapDb=<T extends D1Database|D1DatabaseSession>(db:T):T=>new Proxy(db,{get(target,key){
  if(key==='withSession'&&'withSession' in target)return (constraint:string)=>wrapDb(target.withSession(constraint));
  if(key==='prepare')return (sql:string)=>{
   const statement=target.prepare(sql);
   return sql.includes('UPDATE public_aggregate_proof SET expires_at=?')?wrapStatement(statement):statement;
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const contexts=[];
 let watchdog:ReturnType<typeof setTimeout>|undefined;
 try{
  const db=wrapDb(env.DB);
  for(let i=0;i<20;i++){
   const ctx=createExecutionContext();
   contexts.push(ctx);
   const response=await worker.fetch(new Request(`https://shadow-stop-${i}.test/v1/tags/counts?zone=zh`),{...env,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer'},ctx);
   expect(response.status).toBe(200);
  }
  const observed=await Promise.race([entered.promise.then(()=>true),new Promise<boolean>(resolve=>{watchdog=setTimeout(()=>resolve(false),750);})]);
  expect(observed).toBe(true);
  await env.DB.prepare("UPDATE community_settings SET value='false' WHERE key='public_aggregate_proof_shadow'").run();
 }finally{
  clearTimeout(watchdog);
  release.resolve();
  await Promise.all(contexts.map(waitOnExecutionContext));
 }
 expect(network).toHaveBeenCalledTimes(20);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM public_aggregate_proof WHERE expires_at>0 OR lease<>\'\'').first<number>('n')).toBe(0);
 for(let i=0;i<20;i++)expect((await request(`https://shadow-off-${i}.test/v1/tags/counts?zone=zh`)).status).toBe(200);
 expect(network).toHaveBeenCalledTimes(40);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain('hearthroom_aggregate_proof_shadow_total{operation="build",outcome="sampled"} 1');
 expect(metrics).toContain('hearthroom_aggregate_proof_shadow_total{operation="build",outcome="stopped"} 1');
});

it.each(['provider_invalid_response','d1_claim_error'] as const)('records the bounded background cause %s without changing the public outcome',async cause=>{
 await aggregateFixture(1);
 const {current,network}=providerFixture('public');
 await env.DB.prepare('DELETE FROM public_aggregate_proof').run();
 await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('public_aggregate_proof_shadow','true',1)").run();
 const providerFailure=cause==='provider_invalid_response';
 if(providerFailure)current.mode='missing';
 const db=providerFailure?env.DB:new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return undefined;
  if(key==='prepare')return (sql:string)=>{
   if(sql.includes('INSERT INTO public_aggregate_proof'))throw new Error('Synthetic lease claim failure');
   return target.prepare(sql);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 for(let i=0;i<20;i++){
  const response=await request(`https://shadow-${cause}-${i}.test/v1/tags/counts?zone=zh`,undefined,{},db);
  expect(response.status).toBe(providerFailure?503:200);
 }
 expect(network).toHaveBeenCalledTimes(20);
 expect(await opsMetrics(env.DB)).toContain(`hearthroom_aggregate_proof_shadow_failures_total{operation="build",outcome="${cause}"} 1`);
});

it('keeps proof source and phase timings on tag count response hits',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 const points:AnalyticsEngineDataPoint[]=[];
 const vars={PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'1800',EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{points.push(point);}}};
 for(const source of ['cold','cached','scheduled']){
  if(source==='scheduled'){
   // Expire the zone proof but retain the verified response.
   vi.spyOn(Date,'now').mockReturnValue(Date.now()+31_000);
   await env.DB.prepare("INSERT INTO public_aggregate_proof(scope,revision,expires_at) SELECT 'scheduled-global-v2',revision,? FROM moderation_clock WHERE id=1")
    .bind(Date.now()+240_000).run();
  }
  const response=await request('https://tag-phases.test/v1/tags/counts?zone=zh',undefined,{},env.DB,{
   ...vars,PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:source==='scheduled'?'5':'0',
  });
  expect(response.status).toBe(200);
  const point=points.at(-1)!;
  expect(point.blobs?.[17]).toBe(source);
  if(source!=='cold')expect(point.blobs?.[13]).toBe('tag_counts_response_hit');
  expect(point.doubles?.slice(5)).toEqual([expect.any(Number),expect.any(Number),expect.any(Number),expect.any(Number)]);
  expect(point.doubles?.[8]).toBeGreaterThan(0);
 }
 expect(network).toHaveBeenCalledTimes(1);
});

it('pages the local proof past 1000 without widening Provider batches or losing the last denial',async()=>{
 await aggregateFixture(1001);
 const {network,current}=providerFixture('public');
 const read=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  if(network.mock.calls.length===6)current.access='private';
  return read(input,init);
 });
 const {db,queries}=recordD1(env.DB);
 expect(await provePublicAggregates({...env,DB:db,HOSTING_SERVICE_KEY:'fixture-issuer'},'zh')).toEqual([101001]);
 expect(network.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).items.length)).toEqual([200,200,200,200,200,1]);
 expect(queries.filter(sql=>sql.includes('FROM managed_work_access p JOIN cards c'))).toHaveLength(2);
});

it('counts all contributors beyond two full visibility batches and reuses a warm proof',async()=>{
 await aggregateFixture(401);const {network}=providerFixture('public');
 for(let repeat=0;repeat<2;repeat++){
  const response=await request('/v1/tags/counts?zone=zh');
  expect(response.status).toBe(200);
  expect(response.headers.get('X-Cache')).toBe(repeat?'hit':'miss');
  expect(await response.json()).toMatchObject({counts:{story:401},ratings:{none:401}});
 }
 const batches=network.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).items);
 expect(batches.map(batch=>batch.length)).toEqual([200,200,1]);
 expect(new Set(batches.flat().map(item=>item.sourceRoleId)).size).toBe(401);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_reads_total{surface="aggregate",outcome="allow"} 3');
});

it.each(['/v1/tags','/v1/authors','/v1/fandoms','/v1/suggest?q=Aggregate'])('proves every batch for shared aggregate %s',async path=>{
 await aggregateFixture(201);const {network}=providerFixture('public');
 expect((await request(path)).status).toBe(200);expect(network).toHaveBeenCalledTimes(2);
});

it.each(['private','offline','missing','wrongWork'] as const)('distinguishes confirmed denial from an unverifiable second policy batch (%s)',async failure=>{
 await aggregateFixture(201);const {current,network}=providerFixture('public');
 // Change authority only after the first batch has been read, so this catches
 // implementations that return a partial count or stop after their first page.
 const read=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  if(network.mock.calls.length===2){if(failure==='private')current.access='private';else current.mode=failure;}
  return read(input,init);
 });
 const response=await request('/v1/tags/counts?zone=zh');
 if(failure==='private'){
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({counts:{story:200},ratings:{none:200}});
 }else{
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({error:'visibility_provider_unavailable'});
 }
 expect(network).toHaveBeenCalledTimes(failure==='offline'?3:2);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain('hearthroom_visibility_reads_total{surface="aggregate",outcome="allow"} 1');
 expect(metrics).toContain(`hearthroom_visibility_reads_total{surface="aggregate",outcome="${failure==='private'?'denied':'unavailable'}"} 1`);
});

it('keeps zone and all-zone contributors isolated across an exact full batch',async()=>{
 await aggregateFixture(201);const {network}=providerFixture('public');
 await env.DB.prepare("UPDATE cards SET zone=CASE id WHEN 100001 THEN 'all' WHEN 100002 THEN 'en' ELSE 'zh' END").run();
 const zh=await request('/v1/tags/counts?zone=zh');expect(zh.status).toBe(200);expect(await zh.json()).toMatchObject({ratings:{none:200}});
 const en=await request('/v1/tags/counts?zone=en');expect(en.status).toBe(200);expect(await en.json()).toMatchObject({ratings:{none:2}});
 const all=await request('/v1/tags/counts?zone=all');expect(all.status).toBe(200);expect(await all.json()).toMatchObject({ratings:{none:201}});
 expect(network.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).items.length)).toEqual([200,2,200,1]);
});

it('excludes locally private works from author and tag aggregates without granting from a cached approval',async()=>{
 const {work}=await managedFixture();const {network}=providerFixture('public');
 await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 const authors=await request('/v1/authors');expect(authors.status).toBe(200);expect(await authors.json()).toMatchObject({items:[]});
 const tags=await request('/v1/tags');expect(tags.status).toBe(200);expect(await tags.json()).toMatchObject({items:[]});
 expect(network).not.toHaveBeenCalled();
});

it('records fixed-label policy read outcomes without role or work identifiers',async()=>{
 const {source,work}=await managedFixture();const {current}=providerFixture('private');
 await request(`/v1/cards/${source}`);current.access='public';await request(`/v1/cards/${source}`);
 current.mode='offline';await request(`/v1/cards/${source}`);
 const metrics=await opsMetrics(env.DB);
 for(const outcome of ['allow','denied','unavailable'])expect(metrics).toContain(`hearthroom_visibility_reads_total{surface="detail",outcome="${outcome}"} 1`);
 expect(metrics).not.toContain(source);expect(metrics).not.toContain(work);
});

it('revalidates current permission again on a warm board cache hit',async()=>{
 await managedFixture();const {current,network}=providerFixture('public');
 const first=await board();expect(first.response.status).toBe(200);expect(first.body.items).toHaveLength(1);
 current.access='private';
 const second=await board();expect(second.response.status).toBe(200);expect(second.body.items).toEqual([]);
 expect(second.response.headers.get('X-Cache')).toBe('hit');expect(network).toHaveBeenCalledTimes(2);
});

it.each(['offline','missing','wrongWork'] as const)('fails closed for a %s Provider batch without returning private metadata',async mode=>{
 await managedFixture();const {current}=providerFixture('public');current.mode=mode;
 if(mode==='offline')accelerateRestartRetry();
 const {response,body}=await board();
 expect(response.status).toBe(503);expect(body).not.toHaveProperty('items');
 expect(JSON.stringify(body)).not.toContain('Stale managed work');
});

it('honors the local durable fence even if Provider still allows the work',async()=>{
 const {work}=await managedFixture();const {network}=providerFixture('public');
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id=? WHERE work_id=?").bind(crypto.randomUUID(),work).run();
 const {response,body}=await board();
 expect(response.status).toBe(200);expect(body.items).toEqual([]);expect(network).not.toHaveBeenCalled();
});

it('invalidates an empty board candidate cache when a managed work becomes public',async()=>{
 const {work}=await managedFixture();const {network}=providerFixture('public');
 await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 expect((await board()).body.items).toEqual([]);
 await env.DB.prepare("UPDATE managed_work_access SET access='public',epoch=2 WHERE work_id=?").bind(work).run();
 expect((await board()).body.items).toHaveLength(1);
 expect(network).toHaveBeenCalledTimes(1);
});

it('does not return stale approved metadata from a private managed card detail',async()=>{
 const {source}=await managedFixture();providerFixture('private');
 const response=await request('/v1/cards/'+source);
 expect(response.status).toBe(404);
 expect(await response.text()).not.toContain('Stale managed work');
});

it('returns unavailable instead of approved metadata when detail policy cannot be confirmed',async()=>{
 const {source}=await managedFixture();const {current}=providerFixture('public');current.mode='offline';
 const response=await request('/v1/cards/'+source);
 expect(response.status).toBe(503);expect(await response.text()).not.toContain('Stale managed work');
});

it.each(['G','R'])('shares the latest unlisted source without exposing the stored %s rating',async rating=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE cards SET rating=?,rating_descriptors='[\"sex\"]' WHERE source_role_id=?").bind(rating,source).run();
 const before=await getCard(env.DB,source);
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 const read=vi.spyOn(upstream,'fetchRole').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Latest saved title'}));
 const denied=await request('/v1/cards/'+source);
 expect(denied.status).toBe(403);expect(await denied.text()).not.toContain('Latest saved title');expect(read).not.toHaveBeenCalled();
 identitiesFor({arkolink:{reader:42}});const reader=await makeMember(42);
 await env.DB.prepare('UPDATE members SET show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION,reader).run();
 const response=await request('/v1/cards/'+source,'reader');
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({roleId:source,sourceRoleId:source,name:'Latest saved title',rating:null,ratingDescriptors:[],status:'unlisted',canInteract:true,listed:false});
 expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
 expect(response.headers.get('Cache-Control')).toContain('no-store');
 expect(await getCard(env.DB,source)).toEqual(before);
});

it.each(['manifest.webmanifest','icon-192.png','touch-icon.png','platforms'])('checks current permission before returning %s metadata',async file=>{
 const {source}=await managedFixture();providerFixture('private');
 const response=await request(`/v1/cards/${source}/${file}`);
 expect(response.status).toBe(404);expect(await response.text()).not.toContain('Stale managed work');
});

it('shares the full-catalog proof across author HTML and cold aggregate response keys',async()=>{
 await managedFixture();
 const {current,network}=providerFixture('public');
 const origin='https://author-proof.test';
 const handle=testHandle(11);
 const startedAt=Date.now();
 const now=vi.spyOn(Date,'now').mockReturnValue(startedAt);
 const first=await request(origin+'/authors/'+handle);
 expect(first.status).toBe(200);
 expect(await first.text()).toContain('property="og:title"');
 const responses=[];
 for(const path of ['/en/authors/'+handle,'/v1/fandoms?zone=all&q=First','/v1/suggest?zone=all&q=Second']){
  responses.push(await request(origin+path));
 }
 expect(responses.map(response=>response.status)).toEqual([200,200,200]);
 expect(network).toHaveBeenCalledTimes(1);
 for(const response of responses){
  expect(response.headers.get('Server-Timing')).toContain('aggregate-proof;desc="hit"');
 }
 expect(first.headers.get('Cache-Control')).toBe('public, max-age=30, must-revalidate');
 current.access='private';
 now.mockReturnValue(startedAt+24_000);
 const warm=await request(origin+'/authors/'+handle);
 expect(warm.status).toBe(200);
 expect(warm.headers.get('Cache-Control')).toBe('public, max-age=6, must-revalidate');
 now.mockReturnValue(startedAt+25_000);
 const expired=await request(origin+'/authors/'+handle);
 expect(expired.status).toBe(200);
 expect(await expired.text()).toContain(authorLine('zh-Hant',0,0));
 expect(network).toHaveBeenCalledTimes(2);
});

it('reads the new author HTML proof and counts after a local visibility change',async()=>{
 const {work}=await managedFixture();
 const {network}=providerFixture('public');
 const path='https://author-proof-local-revision.test/authors/'+testHandle(11);
 const first=await request(path);
 expect(first.status).toBe(200);
 expect(await first.text()).toContain(authorLine('zh-Hant',1,0));
 await env.DB.prepare("UPDATE managed_work_access SET access='private' WHERE work_id=?").bind(work).run();
 const next=await request(path);
 expect(next.status).toBe(200);
 expect(next.headers.get('Server-Timing')).toContain('aggregate-proof;desc="miss"');
 expect(await next.text()).toContain(authorLine('zh-Hant',0,0));
 expect(network).toHaveBeenCalledTimes(1);
});

it.each(['','en/','ja/'])('removes private card metadata from the %sHTML shell',async prefix=>{
 const {source}=await managedFixture();providerFixture('private');
 const response=await request(`/${prefix}cards/${source}`);
 expect(response.status).toBe(404);expect(await response.text()).not.toContain('Stale managed work');
 expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
 expect(response.headers.get('Cache-Control')).toContain('no-store');
});

it('returns an unlisted noindex HTML shell without fetching or injecting saved source content',async()=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 const read=vi.spyOn(upstream,'fetchRole');
 const response=await request(`/cards/${source}`);
 expect(response.status).toBe(200);expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
 const body=await response.text();expect(body).not.toContain('Stale managed work');expect(body).toContain('name="robots" content="noindex');
 expect(read).not.toHaveBeenCalled();
});

it('checks private permission before serving a previously cached home-screen icon',async()=>{
 const {source}=await managedFixture();const row=(await getCard(env.DB,source))!;providerFixture('private');
 iconCache.namespace='work-read-icon-'+crypto.randomUUID();
 const cache=await caches.open(iconCache.namespace);
 await cache.put(new Request(`https://icon.invalid/${row.id}/192/any?src=${encodeURIComponent(row.background_url!)}`),new Response('Previously cached cover',{headers:{'Content-Type':'image/png'}}));
 const response=await request(`/v1/cards/${source}/icon-192.png`);
 expect(response.status).toBe(404);expect(await response.text()).not.toContain('Previously cached cover');
});

it('requires an adult shortcut credential for unlisted latest-source metadata and rechecks it after private',async()=>{
 const {source,work}=await managedFixture();const {current}=providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 const row=(await getCard(env.DB,source))!;
 const read=vi.spyOn(upstream,'fetchRole').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Latest shortcut name'}));
 expect((await request(`/v1/cards/${source}/manifest.webmanifest`)).status).toBe(404);expect(read).not.toHaveBeenCalled();
 const key=await signShortcutKey('test-shortcut-secret',row.id);
 const response=await request(`/v1/cards/${source}/manifest.webmanifest?k=${encodeURIComponent(key)}`);
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({name:'Latest shortcut name'});
 expect(response.headers.get('Cache-Control')).toContain('no-store');expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
 current.access='private';
 expect((await request(`/v1/cards/${source}/manifest.webmanifest?k=${encodeURIComponent(key)}`)).status).toBe(404);
});

it.each(['D1_ERROR: database admission failed (7429)','Unclassified page failure'])('serves a recoverable shell for a card document when SEO reads fail (%s)',async message=>{
 const db=new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return undefined;
  if(key==='prepare')return (sql:string)=>{
   if(sql.includes('FROM card_numbers WHERE num='))throw new Error(message);
   return target.prepare(sql);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const {vars,captured}=capturePublicReadEvents();
 const headers={Accept:'text/html,application/xhtml+xml'};
 const page=await request('https://sukisuki.ai/en/cards/100254',undefined,{headers},db,vars);
 expect(page.status).toBe(503);
 expect(page.headers.get('Content-Type')).toContain('text/html');
 expect(page.headers.get('Cache-Control')).toBe('private, no-store');
 expect(page.headers.get('X-Robots-Tag')).toContain('noindex');
 expect(await page.text()).toContain('<html');
 expect(captured().map(event=>event.slice(1))).toEqual([[503,message.includes('7429')?'page_shell_d1_overloaded':'page_shell_internal']]);
 for(const path of ['/v1/cards/100254','/%76%31/cards/100254']){
  const api=await request('https://sukisuki.ai'+path,undefined,{headers},db);
  if(message.includes('7429')){
   expect(api.status).toBe(503);
   expect(api.headers.get('Retry-After')).toBe('2');
   expect(await api.json()).toEqual({error:'temporarily_unavailable'});
  }else{
   expect(api.status).toBe(500);
   expect(await api.json()).toEqual({error:'internal error'});
  }
 }
});

it.each(['offline','missing','wrongWork'] as const)('does not emit positive HTML metadata on %s authority',async mode=>{
 const {source}=await managedFixture();const {current}=providerFixture('public');current.mode=mode;
 const response=await request(`/cards/${source}`);
 expect(response.status).toBe(503);expect(await response.text()).not.toContain('Stale managed work');
 expect(response.headers.get('Cache-Control')).toContain('no-store');expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
});

it.each(['https://play.sukisuki.ai/','https://sukisuki.ai/play/','https://sukisuki.ai/en/play/'])('adds noindex on the unlisted play shell %s',async base=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 const row=(await getCard(env.DB,source))!;
 const response=await request(`${base}${row.id}/`);
 expect(response.status).toBe(200);expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
 expect(await response.text()).toContain('name="robots" content="noindex');expect(response.headers.get('Cache-Control')).toContain('no-store');
});


it('issues the same protected shortcut credential for an unrated unlisted card',async()=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 vi.spyOn(upstream,'fetchRole').mockResolvedValue(role({roleId:source,authorNumId:11}));
 await adultReader();
 const response=await request('/v1/cards/'+source,'reader');
 const body=await response.json() as {rating:string|null;shortcutKey?:string};
 expect(response.status).toBe(200);expect(body.rating).toBeNull();expect(body.shortcutKey).toBeTruthy();
 expect((await request(`/v1/cards/${source}/manifest.webmanifest`)).status).toBe(404);
 expect((await request(`/v1/cards/${source}/manifest.webmanifest?k=${encodeURIComponent(body.shortcutKey!)}`)).status).toBe(200);
});

it('keeps unlisted social reads gated and out of public discovery independently of the old approved rating',async()=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 await env.DB.prepare("UPDATE cards SET rating='G' WHERE source_role_id=?").bind(source).run();
 const row=(await getCard(env.DB,source))!;
 for(const suffix of ['', '/comments', '/comments/count', '/score', '/leaderboard', '/honors']){
  const denied=await request('/v1/cards/'+row.id+suffix);
  expect(denied.status,suffix).toBe(403);
 }
 const denied=await request('/v1/cards/'+source);
 expect(await denied.json()).toMatchObject({error:'adult_content',reason:'unrated'});
 const control=await upsertCard(env.DB,role({roleId:crypto.randomUUID(),authorNumId:11,name:'Stale public control'}),Date.now(),{status:'approved'});
 for(let warm=0;warm<2;warm++)for(const path of ['/v1/cards','/v1/cards?q=Stale','/v1/cards?sort=hot','/v1/cards?sort=random','/v1/cards?sort=day']){
  expect(await(await request(path)).json()).toMatchObject({items:[{id:control.id}]});
 }
 await refreshCardSitemap({...env,HOSTING_SERVICE_KEY:'fixture-issuer'} as Env);
 const sitemap=await(await request('/sitemap-cards-1.xml')).text();
 expect(sitemap).toContain(`/cards/${control.id}</loc>`);expect(sitemap).not.toContain(`/cards/${row.id}<`);
 const reader=await adultReader();
 await env.DB.prepare("UPDATE members SET country_region='CN' WHERE id=?").bind(reader).run();
 const cn=await request('/v1/cards/'+source,'reader');
 expect(cn.status).toBe(403);expect(await cn.json()).toMatchObject({error:'region_unavailable'});
});


it('does not reuse an allowed unlisted response for an unverified or CN reader',async()=>{
 const {source,work}=await managedFixture();providerFixture('unlisted');
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 vi.spyOn(upstream,'fetchRole').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Unreviewed source'}));
 const reader=await adultReader();
 const path='/v1/cards/'+source;
 expect(await(await request(path,'reader')).json()).toMatchObject({rating:null,status:'unlisted'});
 for(const assignment of ['age_verified_at=NULL','adult_consent_version=NULL','show_nsfw=0',"country_region='CN'"]){
  await env.DB.prepare('UPDATE members SET age_verified_at=1,adult_consent_version=?,show_nsfw=1,country_region=\'TW\' WHERE id=?').bind(ADULT_CONSENT_VERSION,reader).run();
  await env.DB.prepare(`UPDATE members SET ${assignment} WHERE id=?`).bind(reader).run();
  const denied=await request(path,'reader');expect(denied.status,assignment).toBe(403);
  expect(await denied.text()).not.toContain('Unreviewed source');
 }
 await env.DB.prepare('UPDATE members SET age_verified_at=1,adult_consent_version=?,show_nsfw=1,country_region=\'TW\' WHERE id=?').bind(ADULT_CONSENT_VERSION,reader).run();
 expect(await(await request(path,'reader')).json()).toMatchObject({rating:null,status:'unlisted'});
});

it.each(['G','P','PG12','PG15','R'])('preserves the approved public %s classification',async rating=>{
 const {source}=await managedFixture();providerFixture('public');await adultReader();
 await env.DB.prepare('UPDATE cards SET rating=? WHERE source_role_id=?').bind(rating,source).run();
 const response=await request('/v1/cards/'+source,'reader');
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({rating});
});

it.each(['headers','body'] as const)('enforces the real three-second deadline during %s and exhausts exactly one retry',async phase=>{
 await managedFixture();const {network}=providerFixture('public');const deadlines=vi.spyOn(AbortSignal,'timeout');
 const attempts:AbortSignal[]=[];
 const events:string[]=[];
 network.mockImplementation(async(_input,init)=>{
  const signal=init!.signal!;
  attempts.push(signal);
  events.push('start');
  signal.addEventListener('abort',()=>{ events.push(signal.reason?.name); },{once:true});
  if(phase==='headers')return new Promise<Response>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  return new Response(new ReadableStream({start(controller){
   controller.enqueue(new TextEncoder().encode('{"items":['));
   signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
  }}),{headers:{'Content-Type':'application/json'}});
 });
 const result=await board();expect(result.response.status).toBe(503);expect(result.body).toEqual({error:'visibility_provider_unavailable'});expect(network).toHaveBeenCalledTimes(2);
 // Workers expose the wall clock through performance.now(). Check the real
 // timer that reached each fetch rather than subtracting two wall timestamps.
 expect(events).toEqual(['start','TimeoutError','start','TimeoutError']);
 expect(new Set(attempts).size).toBe(2);
 for(const signal of attempts){
  const i=deadlines.mock.results.findIndex(r=>r.type==='return'&&r.value===signal);
  expect(i).toBeGreaterThanOrEqual(0);
  expect(deadlines.mock.calls[i]).toEqual([3000]);
 }
 const metrics=await opsMetrics(env.DB);for(const attempt of ['initial','retry'])expect(metrics).toContain(`hearthroom_visibility_provider_failures_total{attempt="${attempt}",outcome="timeout"} 1`);
 expect(metrics).toContain('hearthroom_visibility_provider_retries_total{operation="public_batch",outcome="exhausted"} 1');
},15000);

it('removes a reviewer-hidden card from aggregate proof before Provider withdraws it', async () => {
 const {source} = await managedFixture();
 const remaining = await managedFixture();
 const card = Number((await getCard(env.DB,source))!.id);
 const remainingCard = Number((await getCard(env.DB,remaining.source))!.id);
 await makeReviewer(22);
 identitiesFor({arkolink:{reviewer:22}});
 const {network} = providerFixture('public');
 const batch = network.getMockImplementation()!;
 const seen: string[] = [];
 let hidden = false;
 const hiddenAt = Date.now();
 network.mockImplementation(async (input,init) => {
  const payload = JSON.parse(String(init?.body));
  if (String(input).endsWith('/reviewer-deletion')) {
   hidden = payload.action === 'hide';
   if (hidden) {
    expect(await env.DB.prepare('SELECT public_blocked FROM cards WHERE id=?').bind(card).first()).toEqual({public_blocked:1});
    await provePublicAggregates({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
   }
   return Response.json({sourceRoleId:source,removalId:payload.removalId,operationId:payload.operationId,
    state:hidden?'hidden':'restored',hiddenAt,expiresAt:hiddenAt+30*86400000});
  }
  const checked = (payload.items as {sourceRoleId:string}[]).map(row=>row.sourceRoleId);
  seen.push(...checked);
  if (hidden && checked.includes(source)) return Response.json({items:[]});
  return batch(input,init);
 });
 const read = async (host:string) => {
  const search = await request(`https://${host}.test/v1/cards?q=Stale`);
  expect(search.status).toBe(200);
  const body = await search.json<{items:{id:number}[]}>();
  expect((await request(`https://${host}.test/v1/tags/counts`)).status).toBe(200);
  expect((await request(`https://${host}.test/v1/cards?sort=hot`)).status).toBe(200);
  return body.items.map(item=>Number(item.id));
 };
 const action = (name:string,reason?:string) => request(`/v1/review/cards/${card}/${name}`,'reviewer',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operationId:crypto.randomUUID(),reason}),
 });
 expect(await read('deletion-before')).toEqual(expect.arrayContaining([card,remainingCard]));
 seen.length=0;
 const removal=await action('delete','Synthetic aggregate proof');
 expect(removal.status,await removal.clone().text()).toBe(200);
 expect(await read('deletion-after')).toEqual([remainingCard]);
 expect(seen).toContain(remaining.source);
 expect(seen).not.toContain(source);
 expect((await action('restore')).status).toBe(200);
 expect(await read('deletion-restored')).toEqual(expect.arrayContaining([card,remainingCard]));
});

it.each(['https://sukisuki.ai/en/play/', 'https://play.sukisuki.ai/'])(
 'serves only the private resume shell for a reviewer-hidden card on %s', async base => {
  const {source} = await managedFixture();
  const card = (await getCard(env.DB, source))!.id;
  await env.DB.prepare('UPDATE cards SET public_blocked=1 WHERE id=?').bind(card).run();
  const {network} = providerFixture('public');
  const url = base + card;
  const headers = {Accept:'text/html,application/xhtml+xml'};
  const resumed = await request(url + '?resume=' + crypto.randomUUID(), undefined, {headers});
  expect(resumed.status).toBe(200);
  expect(resumed.headers.get('Content-Type')).toContain('text/html');
  expect(resumed.headers.get('Cache-Control')).toBe('private, no-store');
  expect(resumed.headers.get('X-Robots-Tag')).toContain('noindex');
  expect(await resumed.text()).not.toContain('Stale managed work');
  expect(network).not.toHaveBeenCalled();
  expect((await request(url, undefined, {headers})).status).toBe(404);
  expect((await request('/v1/cards/'+card)).status).toBe(404);
 });

it('uses verified author access to advertise the private source for playtesting',async()=>{
 const {source}=await managedFixture();
 providerFixture('private');
 identitiesFor({arkolink:{author:11}});
 vi.spyOn(workPolicyGateway,'owner').mockResolvedValue({managed:true,access:'private'} as any);
 vi.spyOn(hostGateway,'read').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Saved draft'}));
 const url='/v1/cards/'+source+'/platforms';
 const response=await request(url,'author',{},env.DB,{MODERATION_V2_ENABLED:'true'});
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({platforms:[{roleId:source,playable:true}]});
});

it('rechecks first-page visibility even inside the revision memo interval', async()=>{
 const {source}=await managedFixture();
 providerFixture('public');
 const vars={PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:'300',MODERATION_V2_ENABLED:'true'};
 const url='https://moderated-board.test/v1/cards?zone=zh&sort=day&offset=0&lang=zh';
 const {db}=recordD1(env.DB);
 const read=async()=> (await (await request(url,undefined,{},db,vars)).json<{items:unknown[]}>()).items;
 expect(await read()).toHaveLength(1);
 await env.DB.batch([
  env.DB.prepare("UPDATE cards SET status='unshared' WHERE source_role_id=?").bind(source),
  env.DB.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1"),
 ]);
 expect(await read()).toHaveLength(0);
});

it('refreshes a scheduled catalog proof one cron cycle early so D1 rolls over before the expiry minute',async()=>{
 await aggregateFixture(1);
 const started=Date.now();
 const clock=vi.spyOn(Date,'now').mockReturnValue(started);
 const period=300_000;
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 const build=vi.fn(async()=>[]);
 expect(await refreshScheduledAggregateProof(env.DB,period,'cron',build)).toBe(true);
 expect(await readScheduledAggregateProof(env.DB,revision!,period)).toEqual({expiresAt:started+period,excludedCardIds:[]});
 // Two minutes left (180s elapsed): still well above the early-refresh threshold.
 clock.mockReturnValue(started+180_000);
 expect(await refreshScheduledAggregateProof(env.DB,period,'cron',build)).toBe(false);
 // One minute left (240s elapsed): cron refreshes one full cycle early.
 clock.mockReturnValue(started+240_000);
 expect(await refreshScheduledAggregateProof(env.DB,period,'cron',build)).toBe(true);
 expect(await readScheduledAggregateProof(env.DB,revision!,period)).toEqual({expiresAt:started+240_000+period,excludedCardIds:[]});
 expect(build).toHaveBeenCalledTimes(2);

 // Shorter 1-minute period caps early refresh at half the period (30s).
 await env.DB.prepare('DELETE FROM public_aggregate_proof').run();
 const shortPeriod=60_000;
 clock.mockReturnValue(started+600_000);
 expect(await refreshScheduledAggregateProof(env.DB,shortPeriod,'cron',build)).toBe(true);
 clock.mockReturnValue(started+620_000);
 expect(await refreshScheduledAggregateProof(env.DB,shortPeriod,'cron',build)).toBe(false);
 clock.mockReturnValue(started+630_000);
 expect(await refreshScheduledAggregateProof(env.DB,shortPeriod,'cron',build)).toBe(true);
 expect(build).toHaveBeenCalledTimes(4);
});

it('replaces a nearly-expiring edge-cached scheduled proof from D1 without failing across the old expiry',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 const started=Date.now();
 let currentNow=started;
 vi.spyOn(Date,'now').mockImplementation(()=>currentNow);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 await env.DB.prepare("INSERT INTO public_aggregate_proof(scope,revision,expires_at) VALUES('scheduled-global-v2',?,?)")
  .bind(revision,started+300_000).run();
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5',
  PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'0',
  EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}},
 };
 const url='https://expiry-edge-rollover.test/v1/tags/counts?zone=zh';
 const warm=await request(url,undefined,{},env.DB,vars);
 expect(warm.status).toBe(200);
 expect(warm.headers.get('Server-Timing')).toContain('aggregate-proof;desc="scheduled"');
 const proofCache=await caches.open(`${boardCache.namespace}-aggregate-proof-v2`);
 const storedScheduled=await proofCache.match(`https://expiry-edge-rollover.test/__aggregate-proof/scheduled?revision=${revision}&period=300000`);
 expect(storedScheduled?.headers.get('Cache-Control')).toBe('public, max-age=295');
 expect(storedScheduled?.headers.get('X-Proof-Expires-At')).toBe(String(started+300_000));

 // Cron rolled D1 forward one minute early while the edge cache still held the old expiry.
 await env.DB.prepare("UPDATE public_aggregate_proof SET expires_at=? WHERE scope='scheduled-global-v2'")
  .bind(started+540_000).run();

 // Request arrives 1s before the old proof expires and its D1 query takes 1.5s.
 currentNow=started+299_000;
 let advanced=false;
 const wrapStatement=(statement:D1PreparedStatement,advance:boolean):D1PreparedStatement=>new Proxy(statement,{get(target,key){
  if(key==='bind')return (...args:unknown[])=>wrapStatement(target.bind(...args),advance);
  if(key==='all'||key==='first')return async(...args:unknown[])=>{
   if(advance&&!advanced){advanced=true;currentNow+=1_500;}
   return (target[key] as (...a:unknown[])=>Promise<unknown>)(...args);
  };
  return Reflect.get(target,key);
 }});
 const wrapDb=<T extends D1Database|D1DatabaseSession>(db:T):T=>new Proxy(db,{get(target,key){
  if(key==='withSession'&&'withSession' in target)return (constraint:string)=>wrapDb(target.withSession(constraint));
  if(key==='prepare')return (sql:string)=>{
   const isAggregateQuery=sql.includes('GROUP BY c.tags, r')||sql.includes('GROUP BY j.value');
   return wrapStatement(target.prepare(sql),isAggregateQuery);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const response=await request(url+'&rating=G',undefined,{},wrapDb(env.DB),vars);
 expect(response.status).toBe(200);
 expect(advanced).toBe(true);
 expect(response.headers.get('Server-Timing')).toContain('aggregate-proof;desc="scheduled"');
 expect(network).not.toHaveBeenCalled();
 expect(events.at(-1)?.doubles?.[8]).toBe(241_000);
});

it('skips a nearly-expiring D1 scheduled proof and computes a fresh zoned proof instead of expiring mid-query',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 const started=Date.now();
 let currentNow=started;
 vi.spyOn(Date,'now').mockImplementation(()=>currentNow);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 await env.DB.prepare("INSERT INTO public_aggregate_proof(scope,revision,expires_at) VALUES('scheduled-global-v2',?,?)")
  .bind(revision,started+2_000).run();
 let advanced=false;
 const wrapStatement=(statement:D1PreparedStatement,advance:boolean):D1PreparedStatement=>new Proxy(statement,{get(target,key){
  if(key==='bind')return (...args:unknown[])=>wrapStatement(target.bind(...args),advance);
  if(key==='all'||key==='first')return async(...args:unknown[])=>{
   if(advance&&!advanced){advanced=true;currentNow+=3_000;}
   return (target[key] as (...a:unknown[])=>Promise<unknown>)(...args);
  };
  return Reflect.get(target,key);
 }});
 const wrapDb=<T extends D1Database|D1DatabaseSession>(db:T):T=>new Proxy(db,{get(target,key){
  if(key==='withSession'&&'withSession' in target)return (constraint:string)=>wrapDb(target.withSession(constraint));
  if(key==='prepare')return (sql:string)=>{
   const isAggregateQuery=sql.includes('GROUP BY c.tags, r')||sql.includes('GROUP BY j.value');
   return wrapStatement(target.prepare(sql),isAggregateQuery);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5',
  PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'0',
  EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}},
 };
 const response=await request('https://expiry-d1-margin.test/v1/tags/counts?zone=zh',undefined,{},wrapDb(env.DB),vars);
 expect(response.status).toBe(200);
 expect(response.headers.get('Server-Timing')).toContain('aggregate-proof;desc="miss"');
 expect(network).toHaveBeenCalledTimes(1);
 expect(events.at(-1)?.doubles?.[8]).toBe(30_000);
});

it.each([
 ['/v1/tags/counts',{counts:{story:0}}],
 ['/v1/tags',{items:[]}],
] as const)('retries %s once when a valid proof expires mid-query and records expired_recovered',async(path,expected)=>{
 await aggregateFixture(1);
 const {current,network}=providerFixture('public');
 const started=Date.now();
 let currentNow=started;
 vi.spyOn(Date,'now').mockImplementation(()=>currentNow);
 let stalledOnce=false;
 const wrapStatement=(statement:D1PreparedStatement,advance:boolean):D1PreparedStatement=>new Proxy(statement,{get(target,key){
  if(key==='bind')return (...args:unknown[])=>wrapStatement(target.bind(...args),advance);
  if(key==='all'||key==='first')return async(...args:unknown[])=>{
   if(advance&&!stalledOnce){
    stalledOnce=true;
    current.access='private';
    currentNow+=31_000;
   }
   return (target[key] as (...a:unknown[])=>Promise<unknown>)(...args);
  };
  return Reflect.get(target,key);
 }});
 const wrapDb=<T extends D1Database|D1DatabaseSession>(db:T):T=>new Proxy(db,{get(target,key){
  if(key==='withSession'&&'withSession' in target)return (constraint:string)=>wrapDb(target.withSession(constraint));
  if(key==='prepare')return (sql:string)=>{
   const isAggregateQuery=sql.includes('GROUP BY c.tags, r')||sql.includes('GROUP BY j.value');
   return wrapStatement(target.prepare(sql),isAggregateQuery);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={
  PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'0',
  EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}},
 };
 const response=await request(`https://expiry-mid-query-retry.test${path}?zone=zh`,undefined,{},wrapDb(env.DB),vars);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject(expected);
 expect(network).toHaveBeenCalledTimes(2);
 expect(events.map(point=>point.blobs?.[16])).toEqual(['expired_recovered']);
 expect(events.at(-1)?.doubles?.[8]).toBe(30_000);
});

it('returns 503 public_proof_expired after one expired retry and never retries a proof that took over 30s to build',async()=>{
 await aggregateFixture(1);
 const {network}=providerFixture('public');
 const started=Date.now();
 let currentNow=started;
 vi.spyOn(Date,'now').mockImplementation(()=>currentNow);
 const wrapStatement=(statement:D1PreparedStatement,advance:boolean):D1PreparedStatement=>new Proxy(statement,{get(target,key){
  if(key==='bind')return (...args:unknown[])=>wrapStatement(target.bind(...args),advance);
  if(key==='all'||key==='first')return async(...args:unknown[])=>{
   if(advance)currentNow+=31_000;
   return (target[key] as (...a:unknown[])=>Promise<unknown>)(...args);
  };
  return Reflect.get(target,key);
 }});
 const wrapDb=<T extends D1Database|D1DatabaseSession>(db:T):T=>new Proxy(db,{get(target,key){
  if(key==='withSession'&&'withSession' in target)return (constraint:string)=>wrapDb(target.withSession(constraint));
  if(key==='prepare')return (sql:string)=>{
   const isAggregateQuery=sql.includes('GROUP BY c.tags, r')||sql.includes('GROUP BY j.value');
   return wrapStatement(target.prepare(sql),isAggregateQuery);
  };
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
 }});
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={
  PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'0',
  EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}},
 };
 const exhausted=await request('https://expiry-exhausted.test/v1/tags/counts?zone=zh',undefined,{},wrapDb(env.DB),vars);
 expect(exhausted.status).toBe(503);
 expect(network).toHaveBeenCalledTimes(2);
 expect(events.at(-1)?.blobs?.[13]).toBe('public_proof_expired');
 expect(events.at(-1)?.blobs?.[16]).toBe('expired');
 expect(events.at(-1)?.doubles?.[8]).toBe(30_000);

 // A single proof build that itself exceeds 30s must fail closed without retrying.
 network.mockClear();
 events.length=0;
 const read=network.getMockImplementation()!;
 network.mockImplementationOnce(async(input,init)=>{
  const res=await read(input,init);
  currentNow+=31_000;
  return res;
 });
 const slowBuild=await request('https://expiry-slow-build.test/v1/tags?zone=zh',undefined,{},env.DB,vars);
 expect(slowBuild.status).toBe(503);
 expect(network).toHaveBeenCalledTimes(1);
 expect(events.at(-1)?.blobs?.[13]).toBe('public_proof_expired');
 expect(events.at(-1)?.blobs?.[16]).toBe('expired');
});

it('records proofRemainingMs in double9 across public aggregate routes',async()=>{
 await aggregateFixture(1);
 providerFixture('public');
 const started=Date.now();
 vi.spyOn(Date,'now').mockReturnValue(started);
 const revision=await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
 await env.DB.prepare("INSERT INTO public_aggregate_proof(scope,revision,expires_at) VALUES('scheduled-global-v2',?,?)")
  .bind(revision,started+123_456).run();
 const events:AnalyticsEngineDataPoint[]=[];
 const vars={
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'5',
  PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS:'0',
  EVENTS:{writeDataPoint:(point:AnalyticsEngineDataPoint)=>{events.push(point);}},
 };
 for(const path of ['/v1/tags/counts?zone=zh','/v1/tags?zone=zh','/v1/authors?zone=zh','/v1/fandoms?zone=zh','/v1/suggest?zone=zh&q=Aggregate']){
  const res=await request('https://proof-remaining-ae.test'+path,undefined,{},env.DB,vars);
  expect(res.status,path).toBe(200);
 }
 expect(events).toHaveLength(5);
 expect(events[0]!.doubles?.slice(5)).toEqual([expect.any(Number),expect.any(Number),expect.any(Number),123_456]);
 for(const point of events.slice(1)){
  expect(point.doubles?.slice(5)).toEqual([0,0,0,123_456]);
 }
});
