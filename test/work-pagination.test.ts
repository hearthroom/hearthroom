import {createExecutionContext,env,waitOnExecutionContext} from 'cloudflare:test';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import worker from '../src/index';
import {hashSession} from '../src/session-read';
import {ADULT_CONSENT_VERSION} from '../shared/adult-consent';
import {publicCandidates,publicCandidatePage,publicPosition} from '../src/work-pagination';
import {getCard,upsertCard} from '../src/cards';
import {DEFAULT_PROVIDER} from '../src/providers';
import {buildSearchBody,buildSearchName,buildSearchText} from '../src/upstream';
import {bearer,identities,makeMember,resetDb,restoreUpstream,role} from './helpers';
beforeEach(resetDb);afterEach(()=>{vi.restoreAllMocks();restoreUpstream();});
async function fixture(count=5, sourceIds: readonly string[] = []){
 const member=await makeMember(11),ids:string[]=[],denied=new Set<string>();
 // Pagination exercises reads, not publication. Keep the same rows as upsertCard,
 // including allocated card numbers and FTS fields, but avoid eight D1 RPCs per card.
 // Bound each batch to 25 cards (100 statements); ordering and FK checks stay intact.
 const statements:D1PreparedStatement[]=[];
 for(let i=0;i<count;i++){
  const source=sourceIds[i] ?? crypto.randomUUID(),target=crypto.randomUUID(),work=crypto.randomUUID();ids.push(source);
  const card=role({roleId:source,authorNumId:11,name:'Card '+i}),now=count-i;
  statements.push(
   env.DB.prepare("INSERT INTO card_numbers(provider,source_role_id) VALUES ('arkolink',?)").bind(source),
   env.DB.prepare(`INSERT INTO cards (id,source_role_id,zone,author_num_id,author_name,author_avatar,names,summaries,
    background_url,share_image_url,landscape_url,slug,tags,talk_num,follow_num,search_name,search_text,search_body,
    last_synced_at,talk_num_prev,registered_at,provider,status,approved_hosted_role_id)
    SELECT num,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'arkolink','approved',? FROM card_numbers WHERE provider='arkolink' AND source_role_id=?`)
    .bind(source,card.zone,card.authorNumId,card.authorName,card.authorAvatar,JSON.stringify(card.names),JSON.stringify(card.summaries),
     card.backgroundUrl||card.avatarUrl,card.shareImageUrl||null,card.backgroundLandscapeUrl||null,card.slug,JSON.stringify(card.tags),
     card.talkNum,card.followNum,buildSearchName(card),buildSearchText(card),buildSearchBody(card),now,card.talkNum,now,target,source),
   env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,1)').bind(work,member,'arkolink',source),
   env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink',?,'public',1,'none',?)").bind(work,source,target),
  );
  if(statements.length===100){await env.DB.batch(statements);statements.length=0;}
 }
 if(statements.length)await env.DB.batch(statements);
 const batches:number[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
  if(!String(input).endsWith('/hosting/work-access/batch'))throw new Error('Unexpected request');
  const {items}=JSON.parse(String(init?.body));batches.push(items.length);
  return Response.json({items:items.map((r:any)=>({...r,managed:true,access:denied.has(r.sourceRoleId)?'private':'public',epoch:2,restriction:'none',approvedRoleId:r.targetRoleId,shareRoleId:denied.has(r.sourceRoleId)?'':r.targetRoleId,targetReadable:!denied.has(r.sourceRoleId),listed:!denied.has(r.sourceRoleId)}))});
 });return {ids,denied,batches};
}
const testEnv=()=>({...env,HOSTING_SERVICE_KEY:'fixture-issuer',AUTH_ENABLED:'true',AUTH_ALLOWED_ORIGINS:'https://c.test',AUTH_KEYRING:JSON.stringify({active:'test',keys:{test:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='}})});
async function adultSessionCookie(){
 const member=await makeMember(22),raw='pagination-session';
 await env.DB.prepare('UPDATE members SET show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION,member).run();
 await env.DB.prepare('INSERT INTO account_sessions VALUES(?,?,?,?,?,?,?)').bind(await hashSession(raw),member,DEFAULT_PROVIDER,'22','https://c.test',Date.now(),Date.now()+86400000).run();
 return '__Host-hr-session='+raw;
}
async function page(query='',headers:Record<string,string>={},db=env.DB){
 const ctx=createExecutionContext();const response=await worker.fetch(new Request('https://c.test/v1/cards?sort=new&limit=2'+query,{headers}),{...testEnv(),DB:db},ctx);await waitOnExecutionContext(ctx);
 return {response,body:await response.json() as any};
}
it('fills a visible page and follows a cursor from the legacy local policy query without duplicates',async()=>{
 const {ids,denied}=await fixture();denied.add(ids[0]);denied.add(ids[2]);
 const legacyPolicySql="SELECT * FROM managed_work_access WHERE provider='arkolink' AND source_role_id IN(SELECT value FROM json_each(?))";
 const legacyRead=vi.fn((db:D1Database|D1DatabaseSession)=>db.prepare(legacyPolicySql));
 function withLegacyPolicy<T extends D1Database|D1DatabaseSession>(db:T):T{
  return new Proxy(db,{
   get(target,key){
    if(key==='prepare')return (sql:string)=>sql===legacyPolicySql||sql.includes('CROSS JOIN managed_work_access')
     ?legacyRead(target):target.prepare(sql);
    if(key==='withSession'&&'withSession' in target)return (bookmark?:string)=>withLegacyPolicy(target.withSession(bookmark));
    const value=Reflect.get(target,key);
    return typeof value==='function'?value.bind(target):value;
   },
  });
 }
 const first=await page('',{},withLegacyPolicy(env.DB));expect(first.response.status).toBe(200);expect(legacyRead).toHaveBeenCalled();
 expect(first.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[1],ids[3]]);expect(first.body.total).toBeNull();expect(first.body.hasNext).toBe(true);expect(first.body.nextCursor).toEqual(expect.any(String));
 const next=await page('&offset=2&cursor='+encodeURIComponent(first.body.nextCursor));expect(next.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[4]]);expect(next.body.hasNext).toBe(false);
 const previous=await page('&cursor='+encodeURIComponent(next.body.previousCursor));expect(previous.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[1],ids[3]]);
});
it('refills a warm candidate cache and proves hasNext after an out-of-band private change',async()=>{
 const {ids,denied}=await fixture(3);const first=await page();expect(first.body.hasNext).toBe(true);denied.add(ids[0]);denied.add(ids[2]);
 const warm=await page();expect(warm.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[1]]);expect(warm.body.hasNext).toBe(false);expect(warm.body.total).toBeNull();
});
it('does not disclose stale totals when only an off-page managed work became private',async()=>{
 const {ids,denied}=await fixture();denied.add(ids.at(-1)!);
 const first=await page();expect(first.body.items).toHaveLength(2);expect(first.body.total).toBeNull();
});
it('scans multiple bounded batches and keeps warm continuations free of duplicates',async()=>{
 const {ids,denied,batches}=await fixture(260);ids.slice(0,200).forEach(id=>denied.add(id));
 const first=await page();expect(first.response.status).toBe(200);expect(first.body.items.map((r:any)=>r.sourceRoleId)).toEqual(ids.slice(200,202));expect(first.body.hasNext).toBe(true);expect(batches).toEqual([200,60]);
 const warm=await page();expect(warm.response.headers.get('X-Cache')).toBe('hit');expect(warm.body.items.map((r:any)=>r.sourceRoleId)).toEqual(ids.slice(200,202));
 const next=await page('&offset=2&cursor='+encodeURIComponent(first.body.nextCursor));expect(next.response.status).toBe(200);expect(next.body.items.map((r:any)=>r.sourceRoleId)).toEqual(ids.slice(202,204));
 const previous=await page('&cursor='+encodeURIComponent(next.body.previousCursor));expect(previous.body.items.map((r:any)=>r.sourceRoleId)).toEqual(ids.slice(200,202));expect(batches.every(n=>n<=200)).toBe(true);
});
it.each(['offline','missing','wrongWork'] as const)('fails closed when a later candidate batch is %s',async failure=>{
 const {ids,denied}=await fixture(201);ids.slice(0,199).forEach(id=>denied.add(id));
 const network=vi.mocked(globalThis.fetch),original=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  const {items}=JSON.parse(String(init?.body));
  if(items.some((r:any)=>r.sourceRoleId===ids[200])){
   if(failure==='offline')throw new TypeError('Synthetic later-batch reset');
   if(failure==='missing')return Response.json({items:[]});
   return Response.json({items:items.map((r:any)=>({...r,workId:crypto.randomUUID()}))});
  }
  return original(input,init);
 });
 const result=await page();expect(result.response.status).toBe(503);expect(result.body).toEqual({error:'visibility_provider_unavailable'});expect(network).toHaveBeenCalledTimes(failure==='offline'?3:2);
});
it('rejects tampered or cross-filter continuation tokens instead of trusting their position',async()=>{
 await fixture();const first=await page();expect(first.body.nextCursor).toEqual(expect.any(String));
 expect((await page('&offset=2&cursor='+encodeURIComponent(first.body.nextCursor+'x'))).response.status).toBe(400);
 expect((await page('&offset=2&tag=other&cursor='+encodeURIComponent(first.body.nextCursor))).response.status).toBe(400);
});
it('continues a cookie-derived first page when the client adds the redundant nsfw request flag',async()=>{
 await fixture();
 const cookie=await adultSessionCookie();
 const first=await page('',{Cookie:cookie});
 expect(first.response.headers.get('X-Adult-Content')).toBe('1');
 expect(first.body.hasNext).toBe(true);
 const next=await page('&nsfw=1&offset=2&cursor='+encodeURIComponent(first.body.nextCursor),{Cookie:cookie});
 // Both requests resolve to the same effective adult permission; only transport differs.
 expect(next.response.status).toBe(200);
 expect(next.body.items).toHaveLength(2);
 expect(next.body.items.map((r:any)=>r.id)).not.toEqual(first.body.items.map((r:any)=>r.id));
 expect(next.body.hasNext).toBe(true);
 const third=await page('&nsfw=1&offset=4&cursor='+encodeURIComponent(next.body.nextCursor),{Cookie:cookie});
 expect(third.response.status).toBe(200);expect(third.body.hasNext).toBe(false);
 const ids=[...first.body.items,...next.body.items,...third.body.items].map((r:any)=>r.id);
 expect(ids).toHaveLength(5);expect(new Set(ids).size).toBe(5);
});

it('continues a legacy regional heat cursor across an all/zh tie', async () => {
 const {ids} = await fixture(6, ['heat-z-a','heat-all-a','heat-z-b','heat-all-b','heat-z-c','heat-en']);
 await env.DB.prepare("UPDATE cards SET heat=7,talk_num=5,registered_at=1000,zone=CASE WHEN source_role_id LIKE 'heat-all-%' THEN 'all' WHEN source_role_id='heat-en' THEN 'en' ELSE 'zh' END").run();
 const url = 'https://c.test/v1/cards?zone=zh&sort=hot&limit=2';
 const source = {zone:'zh',allowNsfw:false,sort:'hot',limit:2,offset:0} as const;
 const legacyDb = new Proxy(env.DB, {
  get(target,key){
   if(key==='prepare')return (sql:string)=>target.prepare(sql.replace('FROM cards c LEFT JOIN','FROM cards c INDEXED BY idx_cards_provider_zone LEFT JOIN'));
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  },
 });
 const config = testEnv();
 const legacy = await publicCandidates({...config,DB:legacyDb},{...source,provider:'arkolink'},0);
 const first = await publicCandidatePage(config,legacy,await publicPosition(config,url,0,false),{limit:2,offset:0,lang:'zh',allowNsfw:false},source);
 expect(first.items.map(row=>row.sourceRoleId)).toEqual([ids[1],ids[3]]);
 expect(first.nextCursor).toEqual(expect.any(String));
 async function read(query:string){
  const ctx=createExecutionContext();
  const response=await worker.fetch(new Request(url+query),config,ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(200);
  return response.json<{items:{sourceRoleId:string}[];hasNext:boolean;nextCursor:string;previousCursor:string}>();
 }
 const second=await read('&offset=2&cursor='+encodeURIComponent(first.nextCursor!));
 expect(second.items.map(row=>row.sourceRoleId)).toEqual([ids[0],ids[2]]);
 const third=await read('&offset=4&cursor='+encodeURIComponent(second.nextCursor));
 expect(third.items.map(row=>row.sourceRoleId)).toEqual([ids[4]]);
 expect(third.hasNext).toBe(false);
 const previous=await read('&cursor='+encodeURIComponent(second.previousCursor));
 expect(previous.items.map(row=>row.sourceRoleId)).toEqual([ids[1],ids[3]]);
});

it('keeps a legacy compensated day cursor across a complete regional tie', async () => {
 const {ids} = await fixture(6, ['day-zh-a','day-all-a','day-zh-b','day-all-b','day-zh-c','day-en']);
 const now = Date.now();
 await env.DB.batch([
  env.DB.prepare(`UPDATE cards SET heat=7,talk_num=5,registered_at=?,zone=CASE
    WHEN source_role_id LIKE 'day-all-%' THEN 'all' WHEN source_role_id='day-en' THEN 'en' ELSE 'zh' END`).bind(now-3600_000),
  ...['nov19_rank_outage_exposure_started','nov20_rank_outage_reexposure_started','nov20_rank_outage_partial_reexposure_started'].map(key =>
   env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES(?,'true',?)").bind(key,now-7*3600_000)),
 ]);
 const url = 'https://day-cursor.test/v1/cards?zone=zh&sort=day&limit=2';
 const source = {zone:'zh',allowNsfw:false,sort:'hot',boardWindow:'day',since:now-86400_000,dailyRankExtension:6*3600_000,limit:2,offset:0} as const;
 const legacyDb = new Proxy(env.DB, {
  get(target,key){
   if(key==='prepare')return (sql:string)=>target.prepare(sql.replace('FROM cards c LEFT JOIN','FROM cards c INDEXED BY idx_cards_provider_zone LEFT JOIN'));
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  },
 });
 const config = {...testEnv(),NOV_20_DAILY_RANK_EXTENSION_MINUTES:'360'};
 const old = await publicCandidates({...config,DB:legacyDb},{...source,provider:DEFAULT_PROVIDER},0);
 const first = await publicCandidatePage(config,old,await publicPosition(config,url,0,false),{limit:2,offset:0,lang:'zh',allowNsfw:false},source);
 expect(first.items.map(row=>row.sourceRoleId)).toEqual([ids[1],ids[3]]);
 expect(first.nextCursor).toEqual(expect.any(String));
 async function read(query:string){
  const ctx=createExecutionContext();
  const response=await worker.fetch(new Request(url+query),config,ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(200);
  return response.json<{items:{sourceRoleId:string}[];hasNext:boolean;nextCursor:string;previousCursor:string}>();
 }
 const second=await read('&offset=2&cursor='+encodeURIComponent(first.nextCursor!));
 expect(second.items.map(row=>row.sourceRoleId)).toEqual([ids[0],ids[2]]);
 const third=await read('&offset=4&cursor='+encodeURIComponent(second.nextCursor));
 expect(third.items.map(row=>row.sourceRoleId)).toEqual([ids[4]]);
 expect(third.hasNext).toBe(false);
 const previous=await read('&cursor='+encodeURIComponent(second.previousCursor));
 expect(previous.items.map(row=>row.sourceRoleId)).toEqual([ids[1],ids[3]]);
});

it.each([true, false])('keeps an old author heat cursor across a complete tie (adult=%s)', async allowNsfw => {
 const { ids } = await fixture(5, ['heat-e','heat-d','heat-c','heat-b','heat-a']);
 await env.DB.prepare('UPDATE cards SET heat=7,talk_num=5,registered_at=1000').run();
 const authorMemberId = 'member-11';
 const author = await env.DB.prepare('SELECT handle FROM members WHERE id=?').bind(authorMemberId).first<string>('handle');
 const url = 'https://c.test/v1/cards?sort=hot&limit=2&author=' + author;
 const source = { authorMemberId, allowNsfw, sort: 'hot' as const, limit: 2, offset: 0 };
 const cookie = allowNsfw ? await adultSessionCookie() : undefined;
 // Seed a cursor using the old production query plan's full-tie order.
 const legacyDb = new Proxy(env.DB, {
  get(target, key) {
   if (key === 'prepare') return (sql: string) => target.prepare(
    sql.replace('FROM cards c LEFT JOIN', 'FROM cards c INDEXED BY uniq_cards_provider_role LEFT JOIN'),
   );
   const value = Reflect.get(target, key);
   return typeof value === 'function' ? value.bind(target) : value;
  },
 });
 const legacyCandidates = await publicCandidates({ ...testEnv(), DB: legacyDb }, { ...source, provider: 'arkolink' }, 0);
 const legacy = await publicCandidatePage(testEnv(), legacyCandidates, await publicPosition(testEnv(), url, 0, allowNsfw),
  { limit: 2, offset: 0, lang: 'zh', allowNsfw }, source);
 const ordered = ids.slice().sort();
 expect(legacy.items.map(row => row.sourceRoleId)).toEqual(ordered.slice(0, 2));
 expect(legacy.nextCursor).toEqual(expect.any(String));
 async function read(query: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url + query, { headers: cookie ? { Cookie: cookie } : undefined }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  expect(res.headers.get('X-Adult-Content')).toBe(allowNsfw ? '1' : '0');
  return res.json<{ items: { sourceRoleId: string }[]; hasNext: boolean; previousCursor: string }>();
 }
 const first = await read('');
 expect(first.items.map(row => row.sourceRoleId)).toEqual(ordered.slice(0, 2));
 expect(first.hasNext).toBe(true);
 const next = await read('&offset=2&cursor=' + encodeURIComponent(legacy.nextCursor!));
 expect(next.items.map(row => row.sourceRoleId)).toEqual(ordered.slice(2, 4));
 expect(next.hasNext).toBe(true);
 const previous = await read('&cursor=' + encodeURIComponent(next.previousCursor));
 expect(previous.items.map(row => row.sourceRoleId)).toEqual(ordered.slice(0, 2));
});

it('keeps effective adult permission and real filters bound even when nsfw syntax changes',async()=>{
 await fixture();
 const cookie=await adultSessionCookie();
 const first=await page('',{Cookie:cookie});
 const continuation='&nsfw=1&offset=2&cursor='+encodeURIComponent(first.body.nextCursor);
 expect((await page(continuation)).response.status).toBe(400);
 for(const filter of ['&tag=other','&hide=horror','&rating=PG12']){
  expect((await page(continuation+filter,{Cookie:cookie})).response.status).toBe(400);
 }
});
it('continues a signed-in cookie page with bearer access and rejects a later permission downgrade',async()=>{
 await fixture();
 identities({'viewer-token':22});
 const cookie={Cookie:await adultSessionCookie()};
 const first=await page('',cookie);
 expect(first.response.headers.get('X-Adult-Content')).toBe('1');
 const headers={...cookie,Authorization:'Bearer viewer-token'};
 const continuation='&nsfw=1&offset=2&cursor='+encodeURIComponent(first.body.nextCursor);
 const next=await page(continuation,headers);
 expect(next.response.status).toBe(200);
 expect(next.response.headers.get('X-Adult-Content')).toBe('1');
 const third=await page('&nsfw=1&offset=4&cursor='+encodeURIComponent(next.body.nextCursor),headers);
 expect(third.response.status).toBe(200);expect(third.body.hasNext).toBe(false);
 const ids=[...first.body.items,...next.body.items,...third.body.items].map((r:any)=>r.id);
 expect(ids).toHaveLength(5);expect(new Set(ids).size).toBe(5);
 expect((await page('&offset=2&cursor='+encodeURIComponent(first.body.nextCursor),headers)).response.status).toBe(400);
 await env.DB.prepare('UPDATE members SET show_nsfw=0 WHERE id=?').bind('member-22').run();
 expect((await page(continuation,headers)).response.status).toBe(400);
});
it('accepts an unexpired pre-deployment token that included nsfw in its binding',async()=>{
 await fixture();
 const url=new URL('https://c.test/v1/cards?sort=new&limit=2&nsfw=1');url.searchParams.sort();
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([url.pathname,url.search,false,'']))));
 const binding=btoa(String.fromCharCode(...digest)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
 const candidates=await publicCandidates(testEnv(),{sort:'new',limit:2,offset:0},0);
 const first=await publicCandidatePage(testEnv(),candidates,{raw:0,trail:[],binding},{limit:2,offset:0,lang:'zh',allowNsfw:false},{sort:'new',limit:2,offset:0});
 const next=await page('&nsfw=1&offset=2&cursor='+encodeURIComponent(first.nextCursor!));
 expect(next.response.status).toBe(200);
 expect(next.body.items).toHaveLength(2);
});

it('uses one random ordering across authority batches so a sparse recommendation remains discoverable',async()=>{
 const {ids,denied,batches}=await fixture(201);ids.slice(0,200).forEach(id=>denied.add(id));
 const source={sort:'random' as const,limit:2,offset:0,randomSeed:1};
 const candidates=await publicCandidates(testEnv(),source,0);
 expect(candidates.ids).toEqual((await env.DB.prepare('SELECT id FROM cards ORDER BY id LIMIT 200').all<{id:number}>()).results.map(r=>String(r.id)));
 const result=await publicCandidatePage(testEnv(),candidates,{raw:0,trail:[],binding:'random-fixture'}, {limit:2,offset:0,lang:'zh',allowNsfw:false},source);
 expect(result.items.map(r=>r.sourceRoleId)).toEqual([ids[200]]);expect(result.hasNext).toBe(false);expect(batches).toEqual([200,1]);
});

it.each(['day','week','month','search','author','feed'] as const)('preserves %s discovery scope while scanning beyond one authority batch',async surface=>{
 const {ids,denied,batches}=await fixture(201);ids.slice(0,200).forEach(id=>denied.add(id));
 await env.DB.prepare('UPDATE cards SET registered_at=registered_at+?').bind(Date.now()).run();
 let url='https://c.test/v1/cards?limit=2&sort='+surface;
 if(surface==='search')url='https://c.test/v1/cards?limit=2&sort=new&q=Card';
 if(surface==='author'){
  const member=await env.DB.prepare('SELECT handle FROM members WHERE id=?').bind('member-11').first<{handle:string}>();
  url='https://c.test/v1/cards?limit=2&sort=new&author='+member!.handle;
 }
 const headers:Record<string,string>={};
 if(surface==='feed'){
  identities({'reader-token':22});await makeMember(22);
  await env.DB.prepare('INSERT INTO member_follows(member_id,author_id,created_at) VALUES(?,?,?)').bind('member-22','member-11',Date.now()).run();
  headers.Authorization='Bearer reader-token';url='https://c.test/v1/me/feed?limit=2';
 }
 const ctx=createExecutionContext(),response=await worker.fetch(new Request(url,{headers}),testEnv(),ctx);await waitOnExecutionContext(ctx);
 expect(response.status).toBe(200);const body=await response.json() as any;expect(body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[200]]);expect(body.hasNext).toBe(false);expect(batches).toEqual([200,1]);
});

it('finishes an all-denied 401-candidate catalog without returning partial totals or looping',async()=>{
 const {ids,denied,batches}=await fixture(401);ids.forEach(id=>denied.add(id));
 const result=await page();expect(result.response.status).toBe(200);expect(result.body).toMatchObject({items:[],total:null,hasNext:false});expect(batches).toEqual([200,200,1]);
 const warm=await page();expect(warm.response.headers.get('X-Cache')).toBe('hit');expect(warm.body).toMatchObject({items:[],total:null,hasNext:false});expect(batches).toEqual([200,200,1,200,200,1]);
});

it('does not count a cached candidate twice after it moves across the live batch boundary',async()=>{
 const {ids,denied}=await fixture(203);ids.slice(0,199).forEach(id=>denied.add(id));
 const cold=await page();expect(cold.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[199],ids[200]]);
 // Keep the cached head, but move its one visible card to the live second batch.
 await env.DB.prepare('UPDATE cards SET registered_at=2.5 WHERE source_role_id=?').bind(ids[199]).run();
 const warm=await page();expect(warm.response.headers.get('X-Cache')).toBe('hit');expect(warm.response.status).toBe(200);
 expect(warm.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[199],ids[201]]);expect(warm.body.hasNext).toBe(true);
 const next=await page('&offset=2&cursor='+encodeURIComponent(warm.body.nextCursor));expect(next.body.items.map((r:any)=>r.sourceRoleId)).toEqual([ids[202]]);expect(next.body.hasNext).toBe(false);
});

it('applies managed visibility before pinning and fills both directions of an author cursor',async()=>{
 const {ids,denied}=await fixture(6);
 const {testHandle}=await import('./helpers');
 const {savePins}=await import('../src/author-card-pins');
 const member=await makeMember(11);
 const cards=(await env.DB.prepare('SELECT CAST(id AS TEXT) id FROM cards ORDER BY registered_at DESC').all<{id:string}>()).results.map(row=>row.id);
 const pins=[cards[5],cards[3],cards[4]];
 denied.add(ids[5]);
 await expect(savePins(testEnv(),member,"en",false,{expectedIds:[],cardIds:pins})).rejects.toThrow("pin_unavailable");
 denied.clear();
 await savePins(testEnv(),member,"en",false,{expectedIds:[],cardIds:pins});
 denied.add(ids[3]);
 const query='&profile=1&author='+testHandle(11);
 const first=await page(query);
 expect(first.body.items.map((v:any)=>[v.sourceRoleId,v.pinned])).toEqual([[ids[5],true],[ids[4],true]]);
 const next=await page(query+'&offset=2&cursor='+encodeURIComponent(first.body.nextCursor));
 expect(next.body.items.map((v:any)=>[v.sourceRoleId,v.pinned])).toEqual([[ids[0],undefined],[ids[1],undefined]]);
 const back=await page(query+'&cursor='+encodeURIComponent(next.body.previousCursor));
 expect(back.body.items.map((v:any)=>v.sourceRoleId)).toEqual([ids[5],ids[4]]);
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE source_role_id=?").bind(ids[3]).run();
 await env.DB.prepare("UPDATE managed_work_access SET access='public' WHERE source_role_id=?").bind(ids[3]).run();
 denied.clear();
 expect((await page(query+'&offset=2')).body.items.map((v:any)=>v.sourceRoleId)).toEqual([ids[0],ids[1]]);
 expect((await env.DB.prepare("SELECT card_id FROM author_card_pins ORDER BY position").all()).results).toHaveLength(2);
});

it("uses the same live pin order for the owner, stale tab conflicts and removal before D1 catches up",async()=>{
 const {ids,denied}=await fixture(5);
 const {savePins,readPins}=await import('../src/author-card-pins');
 const member=await makeMember(11);
 const pins=(await env.DB.prepare('SELECT CAST(id AS TEXT) id FROM cards ORDER BY registered_at DESC LIMIT 3').all<{id:string}>()).results.map(row=>row.id);
 await savePins(testEnv(),member,"en",false,{expectedIds:[],cardIds:pins});
 denied.add(ids[1]);
 const visible=[pins[0],pins[2]];
 await env.DB.prepare("UPDATE managed_work_access SET epoch=3 WHERE source_role_id=?").bind(ids[1]).run();
 await expect(savePins(testEnv(),member,"en",false,{expectedIds:visible,cardIds:[pins[2]]})).rejects.toMatchObject({status:503});
 expect((await env.DB.prepare("SELECT card_id FROM author_card_pins").all()).results).toHaveLength(3);
 await env.DB.prepare("UPDATE managed_work_access SET epoch=1 WHERE source_role_id=?").bind(ids[1]).run();
 const current=await readPins(testEnv(),member,"en",false);
 expect(current.pins.map(p=>p.id)).toEqual(visible);
 await expect(savePins(testEnv(),member,"en",false,{expectedIds:pins,cardIds:[pins[2]]})).rejects.toMatchObject({status:409,extra:expect.objectContaining({pins:current.pins})});
 const after=await savePins(testEnv(),member,"en",false,{expectedIds:visible,cardIds:[pins[2]]});
 expect(after.pins.map(p=>p.id)).toEqual([pins[2]]);
});

it("rejects an obsolete profile cursor when the author changes the pinned order",async()=>{
 const {testHandle}=await import('./helpers');
 await fixture(5);
 const query='&profile=1&author='+testHandle(11);
 const first=await page(query);
 const member=await makeMember(11);
 await env.DB.prepare("INSERT INTO author_card_pins SELECT ?,0,id FROM cards ORDER BY registered_at LIMIT 1").bind(member).run();
 const stale=await page(query+'&offset=2&cursor='+encodeURIComponent(first.body.nextCursor));
 expect(stale.response.status).toBe(400);
 expect(stale.body.error).toBe('invalid_cursor');
});

it("pins public managed cards with work, identity and connection ownership through the real PUT",async()=>{
 const {ids,batches}=await fixture(4);
 identities({"author-token":11});
 const member=await makeMember(11);
 const second=await makeMember(22);
 await env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','11',?,1)").bind(member).run();
 const cards=(await env.DB.prepare('SELECT CAST(id AS TEXT) id FROM cards ORDER BY registered_at DESC').all<{id:string}>()).results.map(row=>row.id);
 const put=async(expectedIds:string[],cardIds:string[])=>{
  const ctx=createExecutionContext();
  const res=await worker.fetch(new Request("https://c.test/v1/me/card-pins?lang=zh-Hant",{
   method:"PUT",headers:{...bearer(),"Content-Type":"application/json"},body:JSON.stringify({expectedIds,cardIds}),
  }),testEnv(),ctx);
  await waitOnExecutionContext(ctx);
  return {status:res.status,body:await res.json<{error?:string;pins:{id:string}[]}>()};
 };
 const first=await put([],cards.slice(0,1));
 expect(first.status).toBe(200);
 expect(first.body.pins.map(p=>p.id)).toEqual(cards.slice(0,1));
 expect(batches).toEqual([1]);
 const full=await put(cards.slice(0,1),cards.slice(0,3));
 expect(full.status).toBe(200);
 await env.DB.prepare("UPDATE works SET member_id=? WHERE source_role_id=?").bind(second,ids[3]).run();
 const mismatch=await put(cards.slice(0,3),cards.slice(1));
 expect(mismatch).toMatchObject({status:403,body:{error:"pin_unavailable"}});
 expect((await put(cards.slice(0,3),[])).status).toBe(200);
});

it("saves pins without a writable view, keeping the previous order on a failed replacement",async()=>{
 await fixture(4);
 const {savePins,profilePins}=await import('../src/author-card-pins');
 const member=await makeMember(11);
 const cards=(await env.DB.prepare('SELECT CAST(id AS TEXT) id FROM cards ORDER BY registered_at DESC').all<{id:string}>()).results.map(row=>row.id);
 const db=new Proxy(env.DB,{get(target,key){
  if(key==="prepare")return (sql:string)=>{
   if(/\bauthor_pin_orders\b/i.test(sql)) throw new Error("Pin order view unavailable");
   return target.prepare(sql);
  };
  const value=Reflect.get(target,key);
  return typeof value==="function"?value.bind(target):value;
 }});
 const save=(expectedIds:string[],cardIds:string[])=>savePins({...testEnv(),DB:db},member,"en",false,{expectedIds,cardIds});
 const original=cards.slice(0,3);
 await save([],original);
 const swapped=[cards[1],cards[0],cards[2]];
 await save(original,swapped);
 expect(await profilePins(db,member)).toEqual(swapped);
 // A conflicting unique slot makes the second statement fail after deletion.
 const other=await makeMember(22);
 await env.DB.prepare("INSERT INTO author_card_pins VALUES(?,0,?)").bind(other,cards[3]).run();
 await expect(save(swapped,cards.slice(1))).rejects.toThrow(/UNIQUE/);
 expect(await profilePins(db,member)).toEqual(swapped);
 await save(swapped,[]);
 expect(await profilePins(db,member)).toEqual([]);
});

it("does not resurrect pins when another device clears them during visibility proof",async()=>{
 await fixture(4);
 const {savePins,profilePins}=await import('../src/author-card-pins');
 const member=await makeMember(11);
 const cards=(await env.DB.prepare('SELECT CAST(id AS TEXT) id FROM cards ORDER BY registered_at DESC').all<{id:string}>()).results.map(row=>row.id);
 const before=cards.slice(0,2);
 await savePins(testEnv(),member,"en",false,{expectedIds:[],cardIds:before});
 const proof=vi.mocked(globalThis.fetch).getMockImplementation()!;
 vi.mocked(globalThis.fetch).mockImplementationOnce(async(input,init)=>{
  await env.DB.prepare("DELETE FROM author_card_pins WHERE member_id=?").bind(member).run();
  return proof(input,init);
 });
 await expect(savePins(testEnv(),member,"en",false,{expectedIds:before,cardIds:cards.slice(1,3)})).rejects.toMatchObject({status:409});
 expect(await profilePins(env.DB,member)).toEqual([]);
});
