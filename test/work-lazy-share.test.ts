import {createExecutionContext,env,waitOnExecutionContext} from 'cloudflare:test';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import worker from '../src/index';
import {ensureCardNumber,getCard} from '../src/cards';
import {hostGateway} from '../src/hosting';
import {HttpError} from '../src/types';
import {opsMetrics} from '../src/ops-metrics';
import {identitiesFor,makeMember,resetDb,restoreUpstream,role} from './helpers';
import {upstream} from '../src/upstream';
import {ADULT_CONSENT_VERSION} from '../shared/adult-consent';
beforeEach(resetDb);afterEach(()=>{vi.restoreAllMocks();restoreUpstream();});
async function fixture(){
 identitiesFor({arkolink:{reader:42}});const reader=await makeMember(42),source=crypto.randomUUID();
 vi.spyOn(hostGateway,'read').mockRejectedValue(new HttpError(403,'role_not_author'));
 const content=vi.spyOn(upstream,'fetchRole').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Latest link content'}));
 const current={readable:true,managed:false};
 vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
  if(!String(input).endsWith('/hosting/work-access/batch'))throw new Error('Unexpected lazy request');
  const {items}=JSON.parse(String(init?.body));return Response.json({items:items.map((i:any)=>({...i,managed:current.managed,access:current.managed?'private':'',restriction:current.managed?'none':'',epoch:current.managed?1:0,approvedRoleId:'',shareRoleId:current.readable?source:'',targetReadable:current.readable,listed:false}))});
 });return {source,reader,content,current};
}
async function request(source:string,token='reader',extra:Record<string,string>={}){const ctx=createExecutionContext();const res=await worker.fetch(new Request('https://c.test/v1/cards/'+source,{headers:token?{Authorization:'Bearer '+token}:{}}),{...env,HOSTING_SERVICE_KEY:'fixture-issuer',WORK_SHARING_ENABLED:'true',...extra},ctx);await waitOnExecutionContext(ctx);return res;}
async function adult(member:string){await env.DB.prepare('UPDATE members SET show_nsfw=1,age_verified_at=1,adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION,member).run();}
it('lazily registers a verified legacy link once with social access and zero publication usage',async()=>{
 const {source,reader}=await fixture();await adult(reader);
 for(let i=0;i<2;i++){const response=await request(source);expect(response.status).toBe(200);expect(await response.json()).toMatchObject({sourceRoleId:source,status:'unlisted',name:'Latest link content',rating:null,canInteract:true,listed:false});expect(response.headers.get('X-Robots-Tag')).toContain('noindex');}
 expect(await getCard(env.DB,source)).toMatchObject({registered_at:0,status:'unlisted',rating:'R'});
 for(const table of ['card_registrations','hosting_versions','review_submissions','managed_work_access','visibility_operations'])expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({n:0});
 expect(await env.DB.prepare('SELECT count(*) AS n FROM cards').first()).toEqual({n:1});
});
it('checks the conservative adult gate before reading unreviewed source fields',async()=>{
 const {source,content}=await fixture();const response=await request(source);expect(response.status).toBe(403);expect(await response.json()).toMatchObject({error:'adult_content',reason:'unrated'});expect(content).not.toHaveBeenCalled();expect(await getCard(env.DB,source)).toBeNull();
});
it.each(['private','managed'])('never enrolls or registers unknown legacy authority when %s',async mode=>{
 const {source,reader,current}=await fixture();await adult(reader);current.readable=false;current.managed=mode==='managed';
 expect((await request(source)).status).toBe(mode==='managed'?503:404);expect(await getCard(env.DB,source)).toBeNull();
});

it.each([false,true])('lets the scoped author read a never-submitted private card (numbered=%s)',async numbered=>{
 const {source,content,current}=await fixture();current.readable=false;
 identitiesFor({arkolink:{owner:11,reader:42,profileOnly:11}});
 const read=vi.spyOn(hostGateway,'read').mockImplementation(async(_env,token,id)=>{
  if(token!=='owner')throw new HttpError(403,'insufficient_scope');
  return role({roleId:id,authorNumId:11,name:'Owned private draft'});
 });
 const id=numbered?String(await ensureCardNumber(env.DB,'arkolink',source)):source;
 const response=await request(id,'owner');expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({roleId:source,name:'Owned private draft',canInteract:false,listed:false});
 expect(response.headers.get('Cache-Control')).toContain('no-store');
 expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
 expect(read).toHaveBeenCalledWith(expect.anything(),'owner',source);
 expect(content).not.toHaveBeenCalled();
 for(const token of ['reader','profileOnly','']){
  const denied=await request(id,token);expect(denied.status).toBe(404);
  expect(await denied.text()).not.toContain('Owned private draft');
 }
 expect(await getCard(env.DB,source)).toBeNull();
 for(const table of ['works','managed_work_access','visibility_operations','card_registrations'])expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({n:0});
 expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_reads_total{surface="detail",outcome="allow"} 1');
 expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_reads_total{surface="detail",outcome="denied"} 3');
});

it('does not let a scoped reader impersonate the author of a private source',async()=>{
 const {source,current}=await fixture();current.readable=false;
 vi.spyOn(hostGateway,'read').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Private source'}));
 const denied=await request(source);expect(denied.status).toBe(404);
 expect(await denied.text()).not.toContain('Private source');
});

it('preserves public-link registration and social access when the visitor is its author',async()=>{
 const {source}=await fixture();identitiesFor({arkolink:{owner:11}});await adult(await makeMember(11));
 vi.spyOn(hostGateway,'read').mockResolvedValue(role({roleId:source,authorNumId:11}));
 const response=await request(source,'owner');expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({sourceRoleId:source,status:'unlisted',canInteract:true,listed:false});
 expect(await getCard(env.DB,source)).toMatchObject({status:'unlisted',registered_at:0});
});

it('tells the play page who can open the card and whether share contexts are on',async()=>{
 const {source,reader,current}=await fixture();await adult(reader);
 const link=await request(source);expect(await link.json()).toMatchObject({status:'unlisted',audience:'link'});
 const on=await request(source,'reader',{SHARE_CONTEXT_ENABLED:'true'});expect(await on.json()).toMatchObject({audience:'link',shareContext:true});
 const off=await request(source,'reader',{SHARE_CONTEXT_ENABLED:'false'});expect((await off.json() as any).shareContext).toBeUndefined();
});

it('tells the author of a private card that only they can open it',async()=>{
 const {source,current}=await fixture();current.readable=false;identitiesFor({arkolink:{owner:11}});
 vi.spyOn(hostGateway,'read').mockResolvedValue(role({roleId:source,authorNumId:11,name:'Owned private draft'}));
 const own=await request(source,'owner',{SHARE_CONTEXT_ENABLED:'true'});expect(own.status).toBe(200);
 expect(await own.json()).toMatchObject({name:'Owned private draft',audience:'author',shareContext:true});
});

it('returns 404 directly for non-existent numeric card numbers without calling work-access',async()=>{
 const fetchSpy=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{throw new Error('should not call upstream');});
 for(const path of ['/v1/cards/90000','/v1/cards/100000','/v1/cards/90000/leaderboard']){
  const ctx=createExecutionContext();
  const res=await worker.fetch(new Request('https://c.test'+path),{...env,HOSTING_SERVICE_KEY:'fixture-issuer',WORK_SHARING_ENABLED:'true'},ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status,path).toBe(404);
  expect(await res.json()).toMatchObject({error:'card not found'});
 }
 expect(fetchSpy).not.toHaveBeenCalled();
});

it('falls back to the author view when a readable link cannot be read anonymously',async()=>{
 // Test-account sources are link-readable by policy but hidden from anonymous content reads.
 const {source,content,reader}=await fixture();identitiesFor({arkolink:{owner:11,reader:42}});await adult(await makeMember(11));await adult(reader);
 content.mockRejectedValue(new HttpError(404,'role not found'));
 vi.spyOn(hostGateway,'read').mockImplementation(async(_env,token,id)=>{
  if(token!=='owner')throw new HttpError(403,'insufficient_scope');
  return role({roleId:id,authorNumId:11,name:'Owned hidden draft'});
 });
 const id=String(await ensureCardNumber(env.DB,'arkolink',source));
 const response=await request(id,'owner');expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({roleId:source,name:'Owned hidden draft',canInteract:false,listed:false,audience:'author'});
 expect(response.headers.get('Cache-Control')).toContain('no-store');
 const denied=await request(id,'reader');expect(denied.status).toBe(404);
 expect(await denied.text()).not.toContain('Owned hidden draft');
 expect(await getCard(env.DB,source)).toBeNull();
 for(const table of ['works','card_registrations','managed_work_access'])expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({n:0});
});
