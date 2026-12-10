import {approveFixtureResponse} from './hosted-fixture';
import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ratingBody, bearer, resetDb, restoreUpstream, identitiesFor, rolesOnProviders, myRolesOnUpstream } from './helpers';
import { resolveMember } from '../src/members';

const headers = (provider='arkolink') => ({...bearer(provider), 'X-Provider':provider,'Content-Type':'application/json'});
const profile = async (provider='arkolink') => await (await SELF.fetch('https://c.test/v1/me',{headers:headers(provider)})).json() as any;
const register = async (roleId:string,provider='arkolink') => approveFixtureResponse(await SELF.fetch('https://c.test/v1/cards',{method:'POST',headers:headers(provider),body:JSON.stringify({operationId:crypto.randomUUID(),...({roleId,...ratingBody(false)})})}));
beforeEach(async()=>{
 await resetDb(); identitiesFor({arkolink:{arkolink:11}});
 rolesOnProviders({arkolink:['a','b','c','d','copy'].map(roleId=>({roleId,authorNumId:11}))});
 myRolesOnUpstream({arkolink:[]});
});
afterEach(restoreUpstream);
it('shares three weekly publications across all services of one community',async()=>{
 for(const id of ['a','b','c']) expect((await register(id)).status).toBe(201);
 const fourth=await register('d','arkolink');expect(fourth.status).toBe(403);
 expect(await fourth.json()).toEqual({error:'weekly_quota_exceeded'});
 const mine=await SELF.fetch('https://c.test/v1/me/cards',{headers:headers('arkolink')});
 expect((await mine.json() as any).quota.used).toBe(3);
});
it('a mapped copy cannot become a second community publication',async()=>{
 await register('a');
 const member=await resolveMember(env.DB,'arkolink',11,Date.now());
 const work=await env.DB.prepare("SELECT id FROM works WHERE source_provider='arkolink' AND source_role_id='a'").first<{id:string}>();
 await env.DB.prepare('INSERT INTO work_copies(work_id,provider,external_id,role_id,status,updated_at) VALUES (?,?,?,?,?,?)').bind(work!.id,'arkolink',11,'copy','published',Date.now()).run();
 const duplicate=await register('copy','arkolink');expect(duplicate.status).toBe(409);
 expect(await duplicate.json()).toEqual({error:'publication_use_original'});
 expect((await env.DB.prepare('SELECT * FROM cards').all()).results).toHaveLength(1);
});
it('concurrent publications cannot exceed the community weekly limit',async()=>{

 const responses=await Promise.all([register('a'),register('b'),register('c'),register('d','arkolink')]);
 expect(responses.map(r=>r.status).sort()).toEqual([201,201,201,403]);
 expect((await env.DB.prepare('SELECT * FROM cards').all()).results).toHaveLength(3);
});
it('retains publication usage recorded before retirement',async()=>{
 await profile();const member=await resolveMember(env.DB,'arkolink',11,Date.now());
 await env.DB.prepare("INSERT INTO member_identities(provider,external_id,member_id,linked_at) VALUES ('retired','22',?,0)").bind(member).run();
 await env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('retired',22,'legacy',?)").bind(Date.now()).run();
 await register('a');await register('b');expect((await register('c')).status).toBe(403);
});
// 來源供應商退役後，轉入作品仍記得原來源，只有現行供應商的副本能編輯。
// 以前會被當成「副本」：我的卡片把提交鈕停用（原作尚未載入），送審也回 publication_use_original。
it('a copy whose original lives on a retired service is the original now', async () => {
 const member = await resolveMember(env.DB, 'arkolink', 11, Date.now());
 await env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES ('w-old',?,'retired','luna-1',?)").bind(member, Date.now()).run();
 await env.DB.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,status,updated_at) VALUES ('w-old','arkolink',11,'a','published',?)").bind(Date.now()).run();
 myRolesOnUpstream({ arkolink: [{ roleId: 'a', authorNumId: 11 }] as any });
 const mine = await (await SELF.fetch('https://c.test/v1/me/cards?fresh=1', { headers: headers('arkolink') })).json() as any;
 const card = mine.items.find((i: any) => i.roleId === 'a');
 expect(card.sourceProvider).toBe('arkolink');
 expect(card.sourceRoleId).toBe('a');
 expect((await register('a')).status).toBe(201);
 // 送審後原作改指向 Harbor 這一份，仍是同一個作品，不另立一個
 const works = await env.DB.prepare("SELECT id,source_provider,source_role_id FROM works").all<any>();
 expect(works.results).toEqual([{ id: 'w-old', source_provider: 'arkolink', source_role_id: 'a' }]);
 expect((await env.DB.prepare("SELECT count(*) n FROM work_copies WHERE work_id='w-old' AND provider='arkolink'").first<any>()).n).toBe(0);
});
