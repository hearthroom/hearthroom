import {env,createExecutionContext} from 'cloudflare:test';
import {afterEach,beforeEach,expect,it} from 'vitest';
import worker from '../src/index';
import {bearer,identities,resetDb,restoreUpstream,reviewOn,reviewOff,reviewUpstream,rolesOnMainSite,ratingBody} from './helpers';
import {legacyPolicyFixture} from './work-policy-fixture';

let revision:string;
const ask=(sourceRoleIds:unknown,key='fixture-key')=>worker.fetch(new Request('https://c.test/internal/review/version-states',{method:'POST',headers:{'X-Hosting-Key':key,'Content-Type':'application/json'},body:JSON.stringify({sourceRoleIds})}),{...env,HOSTING_SERVICE_KEY:'fixture-key'},createExecutionContext());
const states=async(...ids:string[])=>((await (await ask(ids)).json()) as {items:any[]}).items;
beforeEach(async()=>{
 await resetDb();legacyPolicyFixture();identities({'author':10001});rolesOnMainSite({roleId:'draft',authorNumId:10001});reviewUpstream();reviewOn();
 const submitted=await worker.fetch(new Request('https://c.test/v1/cards',{method:'POST',headers:{...bearer('author'),'Content-Type':'application/json'},body:JSON.stringify({roleId:'draft',...ratingBody(true),operationId:crypto.randomUUID()})}),env,createExecutionContext());
 expect(submitted.status).toBe(201);
 revision=(await env.DB.prepare('SELECT hosted_revision_id AS id FROM hosting_versions').first<{id:string}>())!.id;
});
afterEach(()=>{restoreUpstream();reviewOff();});

it('follows one version from the queue to a decision',async()=>{
 expect(await states('draft','never-submitted')).toEqual([
  {sourceRoleId:'draft',pendingRoleIds:[revision],approvedRoleIds:[],publicRoleId:null,sealing:false},
  {sourceRoleId:'never-submitted',pendingRoleIds:[],approvedRoleIds:[],publicRoleId:null,sealing:false},
 ]);
 await env.DB.prepare("UPDATE review_submissions SET status='rejected'").run();
 expect((await states('draft'))[0]).toMatchObject({pendingRoleIds:[],approvedRoleIds:[],publicRoleId:null});
});
it('names the public version and every approved one',async()=>{
 await env.DB.prepare("UPDATE review_submissions SET status='approved'").run();
 expect((await states('draft'))[0]).toMatchObject({pendingRoleIds:[],approvedRoleIds:[revision],publicRoleId:revision});
});
it('says a submission is still being stored, but not for one abandoned long ago',async()=>{
 await env.DB.prepare("UPDATE hosting_versions SET state='preparing',hosted_revision_id=NULL,created_at=?").bind(Date.now()).run();
 expect((await states('draft'))[0]).toMatchObject({sealing:true,pendingRoleIds:[]});
 await env.DB.prepare('UPDATE hosting_versions SET created_at=?').bind(Date.now()-3_600_000).run();
 expect((await states('draft'))[0]).toMatchObject({sealing:false});
});
it('answers only the publisher key, and only a bounded list',async()=>{
 expect((await ask(['draft'],'wrong')).status).toBe(401);
 for(const bad of [[],'draft',[1],Array.from({length:51},(_,i)=>String(i))])expect((await ask(bad)).status).toBe(400);
});
