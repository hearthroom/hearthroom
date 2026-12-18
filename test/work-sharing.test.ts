import {ownedHistory} from '../src/owned-history';
import {createExecutionContext,env,waitOnExecutionContext} from 'cloudflare:test';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import worker from '../src/index';
import {getCard,upsertCard} from '../src/cards';
import * as cards from '../src/cards';
import {gamesGate,identitiesFor,makeMember,makeReviewer,resetDb,restoreUpstream,role,ratingBody} from './helpers';
import {reconcileWorkAccess} from '../src/work-reconcile';
import {hostGateway} from '../src/hosting';
import {opsMetrics} from '../src/ops-metrics';
import {groupSubmissionIds} from '../src/review-drop';
import {unregister} from '../src/cards';
import {upstream} from '../src/upstream';
import {readScheduledAggregateProof} from '../src/scheduled-aggregate-proof';
import {applyWorkshopPublication} from '../src/workshop-publication';
import {unlistedCardRow} from '../src/work-read';
import {workshopUpstream, type WorkshopPublicationReceipt} from '../src/workshop-gateway';

beforeEach(resetDb);
afterEach(()=>{vi.restoreAllMocks();restoreUpstream();});
async function fixture(unmanaged=false){
 const source=crypto.randomUUID(),work=crypto.randomUUID(),approved=crypto.randomUUID();
 const member=await makeMember(11);identitiesFor({arkolink:{owner:11,readOnly:11,reader:42}});
 await upsertCard(env.DB,role({roleId:source,authorNumId:11}),Date.now(),{status:'approved'});
 const card=(await getCard(env.DB,source))!;
 await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=?,approved_version_id=? WHERE id=?').bind(approved,crypto.randomUUID(),card.id).run();
 await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(work,member,'arkolink',source,Date.now()).run();
 await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink',?,'private',2,'none',?)").bind(work,source,approved).run();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at) VALUES(?,?,'arkolink',?,'initial','approved',1,2)").bind(crypto.randomUUID(),card.id,source).run();
 const current={sourceRoleId:source,workId:work,managed:true,access:'private',epoch:2,restriction:'none',state:'complete',replayed:false,
  revisionState:'same',restorable:true,restoreReason:'same',approvalRevision:'approved-opaque-revision',policyRevision:'policy-opaque-revision',providerRestriction:'none',approvedRoleId:approved};
 const receipts=new Map<string,Record<string,unknown>>();
 const behavior={lostReply:false,unavailable:false,commands:0,refusalCode:"cover_required",refusalDetail:undefined as Record<string,unknown>|undefined,coverRefusal:false,advanceAfterCoverRefusal:false,ownerUnavailable:false,loseCoverReadback:false};
 vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11}));
 vi.spyOn(workshopUpstream, 'state').mockResolvedValue({workId: work, allowNew: false, revision: 1, items: []});
 if(unmanaged){
  await env.DB.prepare('DELETE FROM managed_work_access').run();await env.DB.prepare('DELETE FROM review_submissions').run();await env.DB.prepare('DELETE FROM cards').run();await env.DB.prepare('DELETE FROM works').run();
  current.managed=false;current.workId='00000000-0000-0000-0000-000000000000';current.epoch=0;current.restorable=false;current.revisionState='unknown';current.restoreReason='not_approved';
  current.approvedRoleId='';
  vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11,name:'New private draft'}));
 }
 const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
  const path=new URL(String(input)).pathname;
  if(path==='/open/v1/hosting/work-access/batch'){
   const {items}=JSON.parse(String(init?.body)) as {items:{sourceRoleId:string;workId:string;targetRoleId:string}[]};
   return Response.json({items:items.map(item=>({...current,...item,shareRoleId:current.access==='public'?current.approvedRoleId:current.access==='unlisted'?source:'',targetReadable:current.access!=='private'&&current.restriction!=='suspended',listed:current.access==='public'&&current.restriction==='none'}))});
  }
  if(path.startsWith(`/open/v1/hosting/work-access/${source}/operations/`)){
   const receipt=receipts.get(path.split('/').at(-1)!);return receipt?Response.json(receipt):Response.json({error:'not_found'},{status:404});
  }
  if(path!==`/open/v1/hosting/work-access/${source}`)throw new Error('Unexpected owner fixture request');
  if((init?.method??'GET')==='GET'&&behavior.ownerUnavailable)return Response.json({error:'unavailable'},{status:503});
  if((init?.method??'GET')==='GET'&&!new URL(String(input)).searchParams.has('include'))return Response.json(current);
  const bearer=new Headers(init?.headers).get('Authorization');
  const issuerPrepare=init?.method==='POST'&&JSON.parse(String(init.body)).action==='prepare'&&new Headers(init?.headers).get('X-Hosting-Key')==='fixture-issuer';
  if(!issuerPrepare&&bearer!=='Bearer owner'&&bearer!=='Bearer readOnly')return Response.json({error:'role_not_author'},{status:403});
  if(bearer==='Bearer readOnly'&&(new URL(String(input)).searchParams.get('intent')==='write'||init?.method==='POST'))return Response.json({error:'insufficient_scope'},{status:403});
  if(init?.method==='POST'){
   if(behavior.unavailable)return Response.json({error:'hosting_unavailable'},{status:503});
   if(behavior.coverRefusal){
    if(behavior.advanceAfterCoverRefusal){current.epoch++;current.policyRevision='newer-owner-revision';}
    if(behavior.loseCoverReadback)behavior.ownerUnavailable=true;
    return Response.json({error:behavior.refusalCode,detail:behavior.refusalDetail},{status:422});
   }
   const command=JSON.parse(String(init.body)) as {operationId:string;workId:string;expectedEpoch:number;expectedOwnerRevision?:string;action:string;access?:string;versionRoleId?:string};
   const prior=receipts.get(command.operationId);if(prior)return Response.json({...prior,replayed:true});
   if(command.expectedEpoch!==current.epoch||command.expectedOwnerRevision!==current.policyRevision)return Response.json({error:'work_access_conflict'},{status:409});
   behavior.commands++;
   if(command.action!=='prepare'){current.epoch++;current.policyRevision='policy-opaque-revision-'+current.epoch;}
   if(command.action==='bind'){current.managed=true;current.workId=command.workId;current.access=command.access!;current.approvedRoleId=command.versionRoleId??'';}
   current.access=command.action==='private'?'private':command.action==='unlisted'?'unlisted':command.action==='restore'?'public':current.access;
   const receipt={sourceRoleId:source,workId:current.workId,operationId:command.operationId,access:current.access,epoch:current.epoch,restriction:current.restriction,state:command.action==='prepare'?'prepared':'complete',replayed:false};
   receipts.set(command.operationId,receipt);
   if(behavior.lostReply){behavior.lostReply=false;throw new Error('Fixture reply lost after commit');}
   return Response.json(receipt);
  }
  return Response.json(current);
 });
 return {source,work,member,card,current,network,behavior};
}
it('only advertises author visibility controls when the server rollout flag is enabled',async()=>{
 const enabled=await request('/v1/providers','');expect(enabled.status).toBe(200);
 expect(await enabled.json()).toMatchObject({capabilities:{workVisibility:true}});
 const disabled=await request('/v1/providers','',undefined,false);const body=await disabled.json() as {capabilities?:{workVisibility?:boolean}};
 expect(body.capabilities?.workVisibility??false).toBe(false);
});
async function request(path:string,token='owner',body?:unknown,enabled=true,proofMinutes='0'){
 const ctx=createExecutionContext();const response=await worker.fetch(new Request('https://c.test'+path,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:`Bearer ${token}`} :{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})}),{...env,HOSTING_SERVICE_KEY:'fixture-issuer',WORK_SHARING_ENABLED:enabled?'true':'false',PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:proofMinutes},ctx);
 await waitOnExecutionContext(ctx);return response;
}

function privateDLCRelease(workId: string, sourceRoleId: string): WorkshopPublicationReceipt {
  return {
    workId, sourceRoleId, workshopId: crypto.randomUUID(), releaseId: crypto.randomUUID(),
    authorPublicNo: 11, cardOwnerPublicNo: 11, version: 2, publicationRevision: 3,
    draftRevision: 4, publishedAt: Date.now(), policyVersion: 2, kind: 'dlc', status: 'published',
    ownerState: 'visible', ownerGeneration: 0, residentChars: 0, contentHash: 'synthetic',
    sealed: { name: 'Updated in private', summary: '', readme: '', coverUrl: '', rating: 'G',
      worldbook: [], rules: { rules: [] }, opening: { mode: 'greeting' }, updateNote: '', defaultAttach: true },
  };
}

it('rejects a submission backfill after the approved source has been made private', async () => {
  const {work, source, card} = await fixture();
  await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
  const release = privateDLCRelease(work, source);
  await expect(applyWorkshopPublication(env, 'arkolink', release, {submittedBase: true}))
    .rejects.toMatchObject({status: 409, message: 'workshop_base_unlisted'});
  expect(await env.DB.prepare('SELECT id FROM workshops WHERE id=?').bind(release.workshopId).first()).toBeNull();
});

it.each(['none', 'upstream', 'card-read'] as const)('projects a release saved in private when restoring public, with failure=%s', async (failure) => {
  const {work, source, card, behavior} = await fixture();
  await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
  const release = privateDLCRelease(work, source);
  const read = vi.spyOn(workshopUpstream, 'state').mockResolvedValue({
    workId: work, allowNew: true, revision: 2, items: [{
      workshopId: release.workshopId, moderationState: 'approved', ownerState: 'visible', publication: release,
    }],
  });
  const intent = await command(card.id, 'public');
  if (failure === 'upstream') read.mockRejectedValueOnce(new Error('Fixture state read unavailable'));
  if (failure === 'card-read') {
    const readCard = cards.getCard;
    let failed = false;
    vi.spyOn(cards, 'getCard').mockImplementation(async (db, id, provider) => {
      if (!failed && id === source) {
        const operation = await db.prepare('SELECT state FROM author_visibility_operations WHERE operation_id=?')
          .bind(intent.operationId).first<{state: string}>();
        if (operation?.state === 'complete') {
          failed = true;
          throw new Error('Fixture card read failed after the visibility write');
        }
      }
      return readCard(db, id, provider);
    });
  }

  const path = `/v1/me/cards/${card.id}/visibility`;
  const restored = await request(path, 'owner', intent);
  expect(restored.status).toBe(failure === 'none' ? 200 : 202);
  if (failure !== 'none') {
    expect(await restored.json()).toMatchObject({operation: {operationId: intent.operationId, state: 'pending'}});
    expect(await env.DB.prepare('SELECT id FROM workshops WHERE id=?').bind(release.workshopId).first()).toBeNull();
    expect((await request(`${path}/operations/${intent.operationId}`)).status).toBe(200);
  }
  expect(await env.DB.prepare('SELECT version_no,default_attach FROM workshops WHERE id=?').bind(release.workshopId).first())
    .toEqual({version_no: 2, default_attach: 1});
  expect(behavior.commands).toBe(1);
});
it('returns the owner-only full restore projection without changing policy or creating an operation',async()=>{
 const {source,card,member}=await fixture();
 const response=await request(`/v1/me/cards/${card.id}/visibility`);
 expect(response.status).toBe(200);
 const body=await response.json() as {workVisibility:Record<string,unknown>};
 expect(body.workVisibility).toMatchObject({access:'private',effectiveAccess:'owner',everPublic:true,revisionState:'same',restorable:true,restoreReason:'none',restriction:'none',review:'none',update:'none',syncState:'complete'});
 expect(body.workVisibility.actions).toContain('restore_public');expect(body.workVisibility.policyRevision).toMatch(/^[a-f0-9]{64}$/);
 expect(JSON.stringify(body)).not.toContain(member);expect(response.headers.get('Cache-Control')).toContain('no-store');
 expect((await env.DB.prepare('SELECT count(*) AS n FROM visibility_operations').first<{n:number}>())?.n).toBe(0);
 expect((await env.DB.prepare('SELECT access FROM managed_work_access WHERE source_role_id=?').bind(source).first<{access:string}>())?.access).toBe('private');
});

it.each(['new', 'registered', 'superseded'] as const)('projects first-registration eligibility for an author’s %s source',async kind=>{
 const {source}=await fixture(true);
 if(kind==='registered'){
  await env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES('arkolink',11,?,?)").bind(source,Date.now()-8*86400000).run();
 }
 if(kind==='superseded'){
  await upsertCard(env.DB,role({roleId:source,authorNumId:11}),Date.now(),{status:'pending'});
  const card=(await getCard(env.DB,source))!;
  await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at) VALUES(?,?,'arkolink',?,'initial','superseded',1)").bind(crypto.randomUUID(),card.id,source).run();
 }
 const response=await request(`/v1/me/cards/${source}/visibility`);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({workVisibility:{access:'private',review:'none',everPublic:false,firstRegistrationRequired:kind==='new'}});
});

it('reads approval history and update review through canonical work lineage when reviews name hosted revisions',async()=>{
 const {source,work,member,card,current}=await fixture();
 await env.DB.prepare('DELETE FROM review_submissions').run();
 for(const [kind,status,created] of [['first','approved',1],['re','pending',9]] as const){
  const submission=crypto.randomUUID(),version=crypto.randomUUID(),hosted=crypto.randomUUID();
  await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at) VALUES(?,?,'arkolink',?,?,?,?)").bind(submission,card.id,hosted,kind,status,created).run();
  await env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,card_id,submission_id,state,created_at) VALUES(?,?,?,?,?,'arkolink',?,?,?,?,?)").bind(version,work,member,crypto.randomUUID(),source,hosted,card.id,submission,status,created).run();
 }
 const f=await request(`/v1/me/cards/${card.id}/visibility`);
 const projection=await f.json() as {workVisibility:{everPublic:boolean;review:string;update:string}};
 expect(projection.workVisibility.everPublic).toBe(true);
 // Private/unlisted pending re-review is a public application, not a public update.
 expect(projection.workVisibility.review).toBe('pending');expect(projection.workVisibility.update).toBe('none');
 current.access='public';await env.DB.prepare("UPDATE managed_work_access SET access='public' WHERE work_id=?").bind(work).run();
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{review:'none',update:'pending',everPublic:true,syncState:'complete'}});
});

it('does not call a legacy public approval revoked merely because the source is not enrolled',async()=>{
 const {card,current}=await fixture();await env.DB.prepare('DELETE FROM managed_work_access').run();
 current.managed=false;current.epoch=0;current.workId='00000000-0000-0000-0000-000000000000';current.approvedRoleId='';current.restorable=false;current.restoreReason='not_approved';
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{access:'public',everPublic:true,review:'none'}});
});

it('registers an unreviewed unlisted share once without consuming publication quota or a first-publication timestamp',async()=>{
 const {source,behavior}=await fixture(true);const intent=await command(source);
 const response=await request(`/v1/me/cards/${source}/visibility`,'owner',intent);
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({workVisibility:{access:'unlisted',everPublic:false,restorable:false,syncState:'complete'}});
 const shared=await getCard(env.DB,source);expect(shared).toMatchObject({registered_at:0,status:'unshared',rating:'R',approved_version_id:null,approved_hosted_role_id:null});
 expect((await env.DB.prepare('SELECT count(*) AS n FROM card_registrations').first<{n:number}>())?.n).toBe(0);
 expect((await env.DB.prepare('SELECT count(*) AS n FROM hosting_versions').first<{n:number}>())?.n).toBe(0);
 expect((await env.DB.prepare('SELECT count(*) AS n FROM review_submissions').first<{n:number}>())?.n).toBe(0);
 expect((await request(`/v1/me/cards/${source}/visibility`,'owner',intent)).status).toBe(200);expect(behavior.commands).toBe(1);
 expect((await getCard(env.DB,source))?.id).toBe(shared?.id);
});

it('shows the current source rounds for a link shared before first publication', async () => {
  const {source} = await fixture(true);
  const share = await request(`/v1/me/cards/${source}/visibility`, 'owner', await command(source));
  expect(share.status).toBe(200);
  const row = (await getCard(env.DB, source))!;
  expect(row).toMatchObject({approved_hosted_role_id:null,talk_num:0});
  vi.spyOn(upstream, 'fetchRole').mockResolvedValue(role({roleId:source,authorNumId:11,talkNum:7}));
  expect(await unlistedCardRow(env, row)).toMatchObject({talk_num:7});
});

it('shows the published rounds to the author of a previously published private work', async () => {
  const {source,card} = await fixture();
  await env.DB.prepare('UPDATE cards SET talk_num=31 WHERE id=?').bind(card.id).run();
  vi.spyOn(hostGateway, 'read').mockResolvedValue(role({roleId:source,authorNumId:11,talkNum:7}));

  const detail = await request(`/v1/cards/${card.id}?view=0`);
  expect(detail.status).toBe(200);
  expect(await detail.json()).toMatchObject({talkNum:31,canInteract:false,listed:false});
  expect((await request(`/v1/cards/${card.id}?view=0`, '')).status).toBe(404);
});

it('makes legacy withdrawal private without deleting the stable card or its favorites',async()=>{
 const {source,card,member,behavior,current}=await fixture();
 await env.DB.prepare('DELETE FROM managed_work_access').run();
 current.managed=false;current.epoch=0;current.workId='00000000-0000-0000-0000-000000000000';current.approvedRoleId='';
 vi.spyOn(hostGateway,'read').mockResolvedValue(role({roleId:source,authorNumId:11}));
 await env.DB.prepare('INSERT INTO member_favorites VALUES(?,?,?)').bind(member,card.id,1).run();
 await unregister(env.DB,card.id,11,'arkolink',{...env,HOSTING_SERVICE_KEY:'fixture-issuer'},'owner');
 expect(await getCard(env.DB,card.id)).toMatchObject({id:card.id,status:'unshared'});
 expect(await env.DB.prepare('SELECT 1 FROM member_favorites WHERE member_id=? AND card_id=?').bind(member,card.id).first()).not.toBeNull();
 expect(behavior.commands).toBe(1);
});

async function command(cardId:string,targetAccess='unlisted'){
 const response=await request(`/v1/me/cards/${cardId}/visibility`);const body=await response.json() as {workVisibility:{policyRevision:string;approvalRevision:string}};
 return {operationId:crypto.randomUUID(),targetAccess,expectedPolicyRevision:body.workVisibility.policyRevision,expectedApprovalRevision:body.workVisibility.approvalRevision};
}
it('keeps author mutation disabled unless explicitly enabled',async()=>{
 const {card,behavior}=await fixture();const intent=await command(card.id);
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent,false);
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'visibility_disabled'});expect(behavior.commands).toBe(0);
});
it('completes unlisted after Provider and D1 agree, with one durable command and stable community data',async()=>{
 const {card,work,behavior}=await fixture();
 await env.DB.prepare('UPDATE cards SET heat=777 WHERE id=?').bind(card.id).run();
 const intent=await command(card.id);
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({workVisibility:{access:'unlisted',syncState:'complete',review:'none'},operation:{operationId:intent.operationId,state:'complete'}});
 const stored=await getCard(env.DB,card.id);expect(stored).toMatchObject({id:card.id,heat:777,registered_at:card.registered_at});
 expect((await env.DB.prepare('SELECT access,epoch,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first())).toMatchObject({access:'unlisted',epoch:3,sync_state:'complete'});
 const replay=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);expect(replay.status).toBe(200);expect(behavior.commands).toBe(1);
 const conflict=await request(`/v1/me/cards/${card.id}/visibility`,'owner',{...intent,targetAccess:'private'});expect(conflict.status).toBe(409);expect(behavior.commands).toBe(1);
});
it('rejects a stale author projection before accepting a durable operation',async()=>{
 const {card,behavior}=await fixture();const intent=await command(card.id);
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',{...intent,expectedApprovalRevision:'stale'.repeat(13)});
 expect(response.status).toBe(409);expect(behavior.commands).toBe(0);
 expect((await env.DB.prepare('SELECT count(*) AS n FROM visibility_operations').first<{n:number}>())?.n).toBe(0);
});
it('refreshes the shared receipt after the actual author visibility command',async()=>{
 const {card,current,work,network}=await fixture();
 const period=300_000;
 const revision=async()=>Number(await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision'));
 const publish=await command(card.id,'public');
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',publish,true,'5')).status).toBe(200);
 expect(current.access).toBe('public');
 const publicRevision=await revision();
 expect((await readScheduledAggregateProof(env.DB,publicRevision,period))?.expiresAt).toBeGreaterThan(Date.now());
 expect(network.mock.calls.filter(([url])=>String(url).endsWith('/work-access/batch'))).toHaveLength(1);
 const hide=await command(card.id,'private');
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',hide,true,'5')).status).toBe(200);
 expect(current.access).toBe('private');
 expect(await readScheduledAggregateProof(env.DB,publicRevision,period)).toBeNull();
 expect((await readScheduledAggregateProof(env.DB,await revision(),period))?.expiresAt).toBeGreaterThan(Date.now());
 expect(await env.DB.prepare("SELECT access FROM managed_work_access WHERE work_id=?").bind(work).first('access')).toBe('private');
});

it('does not invalidate an author snapshot because a scheduler changed only its attempt timestamp',async()=>{
 const {card}=await fixture();const intent=await command(card.id);
 await env.DB.prepare('UPDATE managed_work_access SET reconcile_at=?').bind(Date.now()).run();
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(200);
});
it('does not manufacture a cancellation when there is no pending review',async()=>{
 const {card,behavior}=await fixture();const {targetAccess,...base}=await command(card.id);
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',{...base,action:'cancel_review'});
 expect(response.status).toBe(409);expect(behavior.commands).toBe(0);
});
it('recovers a lost Provider reply through the original operation key without another command',async()=>{
 const {card,behavior}=await fixture();const intent=await command(card.id);behavior.lostReply=true;
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status).toBe(202);expect(await response.json()).toMatchObject({operation:{operationId:intent.operationId,state:'pending'}});
 const recovered=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 expect(recovered.status).toBe(200);expect(await recovered.json()).toMatchObject({workVisibility:{access:'unlisted',syncState:'complete'},operation:{operationId:intent.operationId,state:'complete'}});
 expect(behavior.commands).toBe(1);
});

it('keeps the whole operation pending and atomically retries D1 finalization after a confirmed Provider change',async()=>{
 const {card,behavior}=await fixture();const intent=await command(card.id);
 await env.DB.exec("CREATE TRIGGER fixture_author_finalize_failure BEFORE UPDATE OF status ON cards WHEN NEW.status='unshared' BEGIN SELECT RAISE(FAIL,'fixture D1 finalize failure'); END;");
 try{
  const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
  expect(response.status).toBe(202);
  expect((await env.DB.prepare('SELECT state FROM author_visibility_operations').first())).toMatchObject({state:'pending'});
  expect((await env.DB.prepare('SELECT state FROM visibility_operations').first())).toMatchObject({state:'complete'});
  expect((await env.DB.prepare('SELECT sync_state,access FROM managed_work_access').first())).toMatchObject({sync_state:'changing',access:'private'});
  expect((await getCard(env.DB,card.id))?.status).toBe('approved');
 }finally{await env.DB.exec('DROP TRIGGER fixture_author_finalize_failure');}
 const response=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 expect(response.status).toBe(200);expect(behavior.commands).toBe(1);
});

it('cancels only pending review while keeping the current public access and approval history',async()=>{
 const {card,source,work,member,current,behavior}=await fixture();current.access='public';
 await env.DB.prepare("UPDATE managed_work_access SET access='public' WHERE work_id=?").bind(work).run();
 const pending=crypto.randomUUID();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,claimed_by,claimed_at) VALUES(?,?,'arkolink',?,'update','pending',9,'reviewer-fixture',10)").bind(pending,card.id,source).run();
 const version=crypto.randomUUID(),permit=crypto.randomUUID();
 await env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,submission_id,state,created_at) VALUES(?,?,?,?,?,'arkolink',?,?,'pending',9)").bind(version,work,member,crypto.randomUUID(),source,card.id,pending).run();
 await env.DB.prepare("INSERT INTO work_publication_permits(version_id,operation_id,epoch,state) VALUES(?,?,2,'prepared')").bind(version,permit).run();
 const {targetAccess,...base}=await command(card.id);const intent={...base,action:'cancel_review'};
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({workVisibility:{access:'public',update:'none',everPublic:true}});
 expect((await env.DB.prepare('SELECT status,claimed_by,claimed_at FROM review_submissions WHERE id=?').bind(pending).first())).toMatchObject({status:'superseded',claimed_by:null,claimed_at:null});
 expect((await getCard(env.DB,card.id))?.status).toBe('approved');expect(behavior.commands).toBe(1);
 expect(await env.DB.prepare('SELECT state FROM hosting_versions WHERE version_id=?').bind(version).first()).toEqual({state:'superseded'});
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits WHERE version_id=?').bind(version).first()).toEqual({state:'cancelled'});
});

it('blocks a claimed review while the author cancellation owns its publication permit',async()=>{
 const {card,source,work,member,current,behavior}=await fixture();
 await env.DB.prepare("DELETE FROM review_submissions WHERE card_id=?").bind(card.id).run();
 await env.DB.prepare("UPDATE cards SET status='pending',approved_hosted_role_id=NULL,approved_version_id=NULL").run();
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted',approved_role_id=NULL").run();
 current.access='unlisted';
 current.approvedRoleId='';
 const reviewer=await makeReviewer(42);
 const submission=crypto.randomUUID(),version=crypto.randomUUID(),permit=crypto.randomUUID();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,review_length_total) VALUES(?,?,'arkolink',?,'first','pending',9,10000)").bind(submission,card.id,source),
  env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,submission_id,state,created_at) VALUES(?,?,?,?,?,'arkolink',?,?,'pending',9)").bind(version,work,member,crypto.randomUUID(),source,card.id,submission),
  env.DB.prepare("INSERT INTO work_publication_permits(version_id,operation_id,epoch,state) VALUES(?,?,2,'prepared')").bind(version,permit),
 ]);
 const reviewPath=`/v1/review/${submission}`;
 const claim=await request(`${reviewPath}/claim`,'reader',{});
 expect(claim.status).toBe(200);
 const {generation}=await claim.json() as {generation:string};
 expect(await (await request('/v1/review/me','reader')).json()).toMatchObject({reviews:1});
 const {targetAccess,...base}=await command(card.id);
 const intent={...base,action:'cancel_review'};
 behavior.unavailable=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);

 const attempted=await request(`${reviewPath}/stamp`,'reader',{generation,verdict:'approve',note:''});
 expect(attempted.status).toBe(409);
 expect(await env.DB.prepare('SELECT 1 FROM review_stamps WHERE submission_id=?').bind(submission).first()).toBeNull();
 expect(await attempted.json()).toMatchObject({error:'review_withdrawal_pending'});
 expect(await env.DB.prepare("SELECT 1 FROM review_events WHERE submission_id=? AND action='approve'").bind(submission).first()).toBeNull();
 expect(await env.DB.prepare('SELECT 1 FROM work_review_decisions WHERE submission_id=?').bind(submission).first()).toBeNull();
 // An already-started request that reached the write after the cancellation must lose too.
 await expect(env.DB.prepare("INSERT INTO review_stamps(submission_id,member_id,verdict,created_at,claim_generation) VALUES(?,?,'approve',?,?)")
  .bind(submission,reviewer,Date.now(),generation).run()).rejects.toThrow('review_withdrawal_blocked');
 expect(await opsMetrics(env.DB)).toContain('hearthroom_review_stamps_total{operation="approve",outcome="conflict"} 1');
 const inFlightAi=await request(`${reviewPath}/stamp`,'reader',{generation,finalSource:'ai'});
 expect(inFlightAi.status).toBe(409);
 expect(await inFlightAi.json()).toMatchObject({error:'review_withdrawal_pending'});
 const waiting=await request(`${reviewPath}/detail`,'reader');
 expect(waiting.status).toBe(409);
 expect(await waiting.json()).toMatchObject({error:'review_withdrawal_pending'});
 expect(await (await request('/v1/review/queue','reader')).json()).toMatchObject({items:[],counts:{new:0}});
 expect(await (await request('/v1/review/me','reader')).json()).toMatchObject({reviews:0});
 expect(await groupSubmissionIds(env.DB,submission,'author')).toEqual([]);
 expect((await request(`${reviewPath}/drop`,'reader',{})).status).toBe(409);

 const statusPath=`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`;
 const status=await request(statusPath);
 expect(status.status).toBe(202);
 expect(await status.json()).toMatchObject({operation:{state:'pending',retryable:true}});
 expect((await request(statusPath,'reader')).status).toBe(403);
 const ownerState=await request(`/v1/me/cards/${card.id}/visibility`);
 expect(await ownerState.json()).toMatchObject({workVisibility:{syncState:'changing'},pendingCancellation:intent});
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'reader')).status).toBe(403);
 expect(behavior.commands).toBe(0);
 behavior.unavailable=false;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(200);
 const withdrawn=await request(`${reviewPath}/detail`,'reader');
 expect(withdrawn.status).toBe(410);
 expect(await withdrawn.json()).toMatchObject({error:'review_author_withdrawn'});
 expect((await request(`${reviewPath}/claim`,'reader',{})).status).toBe(410);
 expect((await request(`${reviewPath}/stamp`,'reader',{generation,verdict:'approve',note:''})).status).toBe(410);
 expect(await env.DB.prepare('SELECT status,approved_version_id FROM cards WHERE id=?').bind(card.id).first()).toEqual({status:'unshared',approved_version_id:null});
 expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(submission).first()).toEqual({status:'superseded'});
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits WHERE operation_id=?').bind(permit).first()).toEqual({state:'cancelled'});
 expect(behavior.commands).toBe(1);
});

it('does not accept an author write with a read-only bearer or implicitly submit a review',async()=>{
 const {card,current,behavior}=await fixture();const intent=await command(card.id,'public');
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'readOnly')).status).toBe(200);
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'readOnly',intent)).status).toBe(403);
 current.restorable=false;current.restoreReason='not_approved';
 const fresh=await command(card.id,'public');const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',fresh);
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'review_required'});
 expect(behavior.commands).toBe(0);expect((await env.DB.prepare('SELECT count(*) AS n FROM author_visibility_operations').first<{n:number}>())?.n).toBe(0);
 expect((await env.DB.prepare('SELECT count(*) AS n FROM card_registrations').first<{n:number}>())?.n).toBe(0);
});

it('does not let a historical accepted receipt overwrite a newer private policy',async()=>{
 const {card,current,behavior}=await fixture();const intent=await command(card.id);behavior.lostReply=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
 current.access='private';current.epoch++;current.policyRevision='newer-private-revision';
 const response=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 expect(response.status).toBe(409);expect(behavior.commands).toBe(1);
 expect((await env.DB.prepare('SELECT access FROM managed_work_access').first())).toMatchObject({access:'private'});
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:1,pending:0});
 expect((await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`)).status).toBe(409);
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{access:'private',syncState:'complete'}});
});

it('recovers accepted author operations in the bounded scheduler without replaying an unaccepted command',async()=>{
 const {card,behavior}=await fixture();const intent=await command(card.id);behavior.unavailable=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
 await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 expect(behavior.commands).toBe(0);
 behavior.unavailable=false;behavior.lostReply=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
 expect((await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).complete).toBe(1);
 expect(behavior.commands).toBe(1);
 expect((await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`)).status).toBe(200);
});
it('requires the actual author bearer rather than a local card ownership claim',async()=>{
 const {card,network}=await fixture();
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'reader')).status).toBe(403);
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'')).status).toBe(401);
 expect(network).toHaveBeenCalledTimes(1);
});
it('keeps an unknown full revision distinct from changed and disables restore',async()=>{
 const {card,current}=await fixture();current.revisionState='unknown';current.restorable=false;current.restoreReason='content_unavailable';
 const response=await request(`/v1/me/cards/${card.id}/visibility`);
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({workVisibility:{revisionState:'unknown',restorable:false,draftChanged:false,restoreReason:'revision_unknown'}});
});
it('distinguishes a missing operation on a verified owned source from a missing card',async()=>{
 const {card}=await fixture();
 const response=await request(`/v1/me/cards/${card.id}/visibility/operations/${crypto.randomUUID()}`);
 expect(response.status).toBe(404);expect(await response.json()).toMatchObject({error:'visibility_operation_not_found'});
});
it('does not report a stale D1 epoch as a completed sharing projection',async()=>{
 const {card,current}=await fixture();current.epoch=3;current.access='unlisted';
 const response=await request(`/v1/me/cards/${card.id}/visibility`);
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({workVisibility:{syncState:'changing',restorable:false,actions:[],effectiveAccess:'unavailable'}});
});

it('does not restore from a D1 approval pointer that differs from current Provider approval',async()=>{
 const {card,current}=await fixture();current.approvedRoleId=crypto.randomUUID();
 const response=await request(`/v1/me/cards/${card.id}/visibility`);
 expect(await response.json()).toMatchObject({workVisibility:{syncState:'changing',restorable:false,actions:[]}});
});

it.each(['private','unlisted'] as const)('restores a retained %s card after Provider acceptance without a new review',async access=>{
 const {work,card,current,behavior}=await fixture();current.access=access;
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 await env.DB.prepare('UPDATE managed_work_access SET access=? WHERE work_id=?').bind(access,work).run();
 const before=await env.DB.prepare('SELECT count(*) AS n FROM review_submissions').first();
 const intent=await command(card.id,'public');const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status,await response.clone().text()).toBe(200);
 expect(await response.json()).toMatchObject({operation:{state:'complete'},workVisibility:{access:'public',syncState:'complete'}});
 expect(await env.DB.prepare('SELECT access,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({access:'public',sync_state:'complete',sync_operation_id:null});
 expect(await env.DB.prepare('SELECT status FROM cards WHERE id=?').bind(card.id).first()).toEqual({status:'approved'});
 expect(await env.DB.prepare('SELECT count(*) AS n FROM review_submissions').first()).toEqual(before);
 expect((await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`)).status).toBe(200);
 expect(behavior.commands).toBe(1);
});

it('reconciles a newer public policy before marking a retained unshared card approved',async()=>{
 const {card,current,behavior}=await fixture();
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 current.access='public';current.epoch++;
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:1,pending:0});
 expect(await env.DB.prepare('SELECT status FROM cards WHERE id=?').bind(card.id).first()).toEqual({status:'approved'});
 expect(behavior.commands).toBe(0);
});

it('finishes the original accepted restore key after a local projection rollback without another Provider command',async()=>{
 const {work,card,current,behavior}=await fixture();current.access='unlisted';
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(work).run();
 const intent=await command(card.id,'public');
 await env.DB.prepare("CREATE TRIGGER qa_restore_projection_fault BEFORE UPDATE OF status ON cards WHEN NEW.status='approved' BEGIN SELECT RAISE(ABORT,'synthetic_projection_fault'); END").run();
 try{
  expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
  expect(current.access).toBe('public');expect(behavior.commands).toBe(1);
  expect(await env.DB.prepare('SELECT access,sync_state,sync_operation_id IS NOT NULL AS has_key FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({access:'unlisted',sync_state:'changing',has_key:1});
 }finally{await env.DB.prepare('DROP TRIGGER qa_restore_projection_fault').run();}
 const response=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 expect(response.status,await response.clone().text()).toBe(200);
 expect(await response.json()).toMatchObject({operation:{operationId:intent.operationId,state:'complete'},workVisibility:{access:'public',syncState:'complete'}});
 expect(behavior.commands).toBe(1);
});

it('refreshes a complete projection after a source save advances only the Provider epoch',async()=>{
 const {work,card,current,behavior}=await fixture();current.epoch++;
 const result=await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 expect(result).toEqual({complete:1,pending:0});expect(behavior.commands).toBe(0);
 expect(await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({epoch:3,sync_state:'complete'});
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{syncState:'complete',restorable:true}});
});

it.each(['current', 'first', 'newer prepare', 'stale', 'unconfirmed', 'different revision', 'changed access'] as const)(
 'keeps only a confirmed current review when refresh catches up to the issuer (%s)',async mode=>{
  const {source,work,member,card,current,behavior,network}=await fixture();
  const submission=crypto.randomUUID(),version=crypto.randomUUID(),hosted=crypto.randomUUID(),permit=crypto.randomUUID();
  const first=mode==='first';
  const permitEpoch=mode==='newer prepare'?60:mode==='stale'?58:59;
  const localAccess=first?'unlisted':'public';
  Object.assign(current,{access:mode==='changed access'?'private':localAccess,epoch:59,restorable:false,revisionState:'changed'});
  await env.DB.prepare('UPDATE managed_work_access SET access=?,epoch=47 WHERE work_id=?').bind(localAccess,work).run();
  if(first){
   current.approvedRoleId='';
   await env.DB.batch([
    env.DB.prepare("UPDATE cards SET status='pending',approved_hosted_role_id=NULL,approved_version_id=NULL WHERE id=?").bind(card.id),
    env.DB.prepare('UPDATE managed_work_access SET approved_role_id=NULL WHERE work_id=?').bind(work),
    env.DB.prepare('DELETE FROM review_submissions WHERE card_id=?').bind(card.id),
   ]);
  }
  const command={workId:work,operationId:permit,expectedEpoch:permitEpoch,action:'prepare',
   versionRoleId:mode==='different revision'?crypto.randomUUID():hosted};
  const receipt={sourceRoleId:source,workId:work,operationId:permit,access:current.access,epoch:permitEpoch,restriction:'none',state:'prepared'};
  const submitted=[
   env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,claimed_by,claimed_at) VALUES(?,?,'arkolink',?,?,'pending',9,'reviewer-fixture',10)").bind(submission,card.id,source,first?'first':'re'),
   env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,submission_id,state,created_at,hosted_revision_id) VALUES(?,?,?,?,?,'arkolink',?,?,'pending',9,?)")
    .bind(version,work,member,crypto.randomUUID(),source,card.id,submission,hosted),
   env.DB.prepare("INSERT INTO review_snapshots(submission_id,detail,created_at) VALUES(?,'fixture',9)").bind(submission),
   env.DB.prepare("INSERT INTO work_publication_permits(version_id,operation_id,epoch,state) VALUES(?,?,?,'prepared')").bind(version,permit,permitEpoch),
   env.DB.prepare("INSERT INTO visibility_operations(work_id,operation_id,root_operation_id,command,intent_hash,state,receipt,updated_at) VALUES(?,?,?,?,?,?,?,9)")
    .bind(work,permit,permit,JSON.stringify(command),'fixture',mode==='unconfirmed'?'conflict':'complete',mode==='unconfirmed'?null:JSON.stringify(receipt)),
  ];
  if(mode==='newer prepare'){
   const respond=network.getMockImplementation()!;
   network.mockImplementation(async(input,init)=>{
    const response=await respond(input,init);
    if(new URL(String(input)).pathname==='/open/v1/hosting/work-access/batch'){
     // The issuer read has captured epoch 59. A new revision arrives before D1 applies it.
     current.epoch=60;
     await env.DB.batch(submitted);
    }
    return response;
   });
  }else await env.DB.batch(submitted);
  expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:1,pending:0});
  const projection=(await env.DB.prepare('SELECT epoch,reconcile_at,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first())!;
  expect(projection).toMatchObject({epoch:59,sync_state:'complete'});
  const kept=mode==='current'||first||mode==='newer prepare';
  expect(await env.DB.prepare('SELECT status,decided_at,claimed_by FROM review_submissions WHERE id=?').bind(submission).first()).toEqual({
   status:kept?'pending':'superseded',decided_at:kept?null:projection.reconcile_at,claimed_by:kept?'reviewer-fixture':null,
  });
  expect(await env.DB.prepare('SELECT state FROM hosting_versions WHERE version_id=?').bind(version).first()).toEqual({state:kept?'pending':'superseded'});
  expect(await env.DB.prepare('SELECT detail FROM review_snapshots WHERE submission_id=?').bind(submission).first()).toEqual(kept?{detail:'fixture'}:null);
  if(first)expect(await env.DB.prepare('SELECT status FROM cards WHERE id=?').bind(card.id).first()).toEqual({status:'pending'});
  expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_operations_total{operation="reconcile",outcome="success"} 1');
  expect(behavior.commands).toBe(0);
 }
);

it.each(['private','unlisted','public'] as const)('naturally reads back saved %s content without waiting for maintenance',async access=>{
 const {work,card,current,behavior}=await fixture();current.access=access;
 await env.DB.prepare('UPDATE managed_work_access SET access=? WHERE work_id=?').bind(access,work).run();
 current.epoch+=3;current.revisionState='changed';current.restorable=false;current.restoreReason='content_changed';
 const response=await request(`/v1/me/cards/${card.id}/visibility`);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({workVisibility:{access,syncState:'complete',actions:expect.arrayContaining(['set_private','set_unlisted',access==='public'?'submit_update':'submit_review'])}});
 expect(await env.DB.prepare('SELECT access,epoch,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({access,epoch:5,sync_state:'complete'});
 expect(behavior.commands).toBe(0);
});

it('does not retire a changing operation fence during an author read after saving',async()=>{
 const {work,card,current,behavior}=await fixture();current.epoch++;
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id='original-operation' WHERE work_id=?").bind(work).run();
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{syncState:'changing',actions:[]}});
 expect(await env.DB.prepare('SELECT epoch,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({epoch:2,sync_state:'changing',sync_operation_id:'original-operation'});
 expect(behavior.commands).toBe(0);
});

it.each(['approval','moderation','offline','racing_command'])('keeps saved-content author readback fenced for %s',async mode=>{
 const {work,card,current,network,behavior}=await fixture();current.epoch++;
 if(mode==='approval')current.approvedRoleId=crypto.randomUUID();
 if(mode==='moderation')await env.DB.prepare('UPDATE managed_work_access SET moderation_revision=moderation_revision+1 WHERE work_id=?').bind(work).run();
 const original=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  if(String(input).endsWith('/work-access/batch')){
   if(mode==='offline')throw new Error('Synthetic issuer offline');
   if(mode==='racing_command')await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id='original-key' WHERE work_id=?").bind(work).run();
  }
  return original(input,init);
 });
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{syncState:'changing',actions:[]}});
 expect(await env.DB.prepare('SELECT epoch FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({epoch:2});
 expect(behavior.commands).toBe(0);
});

it('invalidates the old pending snapshot after saving without canceling it by a new Provider command',async()=>{
 const {card,current,behavior}=await fixture();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at) VALUES(?,?,'arkolink',?,'re','pending',99)").bind(crypto.randomUUID(),card.id,current.sourceRoleId).run();
 current.epoch++;current.revisionState='changed';current.restorable=false;current.restoreReason='content_changed';
 expect(await(await request(`/v1/me/cards/${card.id}/visibility`)).json()).toMatchObject({workVisibility:{syncState:'complete',review:'none',actions:expect.arrayContaining(['submit_review'])}});
 expect(await env.DB.prepare("SELECT count(*) AS n FROM review_submissions WHERE status='pending'").first()).toEqual({n:0});
 expect(await env.DB.prepare("SELECT count(*) AS n FROM review_submissions WHERE status='approved'").first()).toEqual({n:1});
 expect(behavior.commands).toBe(0);
});

it.each(['private','unlisted','public'] as const)('refreshes current %s without changing stable community identity or sending a command',async access=>{
 const {card,current,behavior}=await fixture();
 const before=await env.DB.prepare('SELECT id,registered_at,talk_num,approved_hosted_role_id FROM cards WHERE id=?').bind(card.id).first();
 current.epoch++;current.access=access;
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:1,pending:0});
 expect(await env.DB.prepare('SELECT id,registered_at,talk_num,approved_hosted_role_id FROM cards WHERE id=?').bind(card.id).first()).toEqual(before);
 expect(behavior.commands).toBe(0);
});

it('keeps a newer local fence when a command starts during the current-policy batch',async()=>{
 const {work,network}=await fixture();const original=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  if(String(input).endsWith('/work-access/batch'))await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id='new-local-command' WHERE work_id=?").bind(work).run();
  return original(input,init);
 });
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:0,pending:1});
 expect(await env.DB.prepare('SELECT sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({sync_state:'changing',sync_operation_id:'new-local-command'});
});

it.each(['approval','restriction','same_epoch','offline'])('does not relax or fabricate completion for unsafe refresh %s',async mode=>{
 const {work,current,network}=await fixture();
 if(mode==='approval'){current.epoch++;current.approvedRoleId=crypto.randomUUID();}
 if(mode==='restriction')await env.DB.prepare("UPDATE managed_work_access SET restriction='suspended' WHERE work_id=?").bind(work).run();
 if(mode==='same_epoch')current.access='unlisted';
 if(mode==='offline')network.mockRejectedValue(new Error('Fixture unavailable'));
 const before=await env.DB.prepare('SELECT access,epoch,restriction,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first();
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:0,pending:1});
 expect(await env.DB.prepare('SELECT access,epoch,restriction,sync_state FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual(before);
});

async function submissionBody(cardId:string,source:string){
 const view=await(await request(`/v1/me/cards/${cardId}/visibility`)).json() as {workVisibility:{policyRevision:string;approvalRevision:string}};
 return {roleId:source,operationId:crypto.randomUUID(),...ratingBody(false),expectedPolicyRevision:view.workVisibility.policyRevision,expectedApprovalRevision:view.workVisibility.approvalRevision};
}
it('rejects stale submission consent before sealing, quota or review writes',async()=>{
 const {card,source}=await fixture();vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11}));
 const body=await submissionBody(card.id,source);body.expectedPolicyRevision='stale-opaque-revision';
 const response=await request('/v1/cards','owner',body);expect(response.status).toBe(409);
 for(const table of ['hosting_versions','card_registrations'])expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({n:0});
});
it('prepares a managed submission against the exact author consent without changing private access',async()=>{
 const {card,source,current}=await fixture();current.restorable=false;current.revisionState='changed';current.restoreReason='content_changed';vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11}));
 const body=await submissionBody(card.id,source);const response=await request('/v1/cards','owner',body);expect(response.status,await response.clone().text()).toBe(200);
 expect(current.access).toBe('private');
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits').first()).toEqual({state:'prepared'});
 const changed={...body,expectedPolicyRevision:'different-opaque-revision'};expect((await request('/v1/cards','owner',changed)).status).toBe(409);
});
it('enrolls the first consented public application as private until an actual review approves it',async()=>{
 const {source,current}=await fixture(true);const body=await submissionBody(source,source);
 const response=await request('/v1/cards','owner',body);expect(response.status,await response.clone().text()).toBe(201);expect(current.access).toBe('private');
 expect(await env.DB.prepare('SELECT access,sync_state FROM managed_work_access').first()).toEqual({access:'private',sync_state:'complete'});
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits').first()).toEqual({state:'prepared'});
 expect(await env.DB.prepare('SELECT status FROM review_submissions').first()).toEqual({status:'pending'});
});

it('resumes the original consent after a lost seal reply without rebinding or acquiring a later CAS',async()=>{
 const {source,behavior}=await fixture(true);const body=await submissionBody(source,source),seal=hostGateway.seal.bind(hostGateway);
 const spy=vi.spyOn(hostGateway,'seal').mockImplementationOnce(async(...args)=>{await seal(...args);throw new Error('Fixture seal reply lost');}).mockImplementation(seal);
 expect((await request('/v1/cards','owner',body)).status).toBe(503);
 const readback=await request(`/v1/me/cards/${source}/publication/operations/${body.operationId}`);
 expect(readback.status).toBe(200);expect(await readback.json()).toMatchObject({operation:{operationId:body.operationId,state:'pending'}});
 expect(await env.DB.prepare('SELECT count(*) AS n FROM card_registrations').first()).toEqual({n:0});
 const response=await request('/v1/cards','owner',body);expect(response.status,await response.clone().text()).toBe(201);expect(behavior.commands).toBe(2);
 expect(spy.mock.calls[0][4]).toBe(spy.mock.calls[1][4]);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM hosting_versions').first()).toEqual({n:1});
 expect(await env.DB.prepare('SELECT count(*) AS n FROM card_registrations').first()).toEqual({n:1});
 expect(await(await request(`/v1/me/cards/${source}/publication/operations/${body.operationId}`)).json()).toMatchObject({operation:{state:'complete'},card:{status:'pending'}});
});
it('rejects a changed source between consent and prepare without auto-rebasing or using quota',async()=>{
 const {source,card,current}=await fixture();current.restorable=false;current.revisionState='changed';current.restoreReason='content_changed';
 vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11}));
 const body=await submissionBody(card.id,source),seal=hostGateway.seal.bind(hostGateway);
 vi.spyOn(hostGateway,'seal').mockImplementation(async(...args)=>{const receipt=await seal(...args);current.epoch++;current.policyRevision='newer-source-revision';return receipt;});
 expect((await request('/v1/cards','owner',body)).status).toBe(409);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM card_registrations').first()).toEqual({n:0});
 expect(await env.DB.prepare("SELECT count(*) AS n FROM review_submissions WHERE status='pending'").first()).toEqual({n:0});
 expect(await(await request(`/v1/me/cards/${source}/publication/operations/${body.operationId}`)).json()).toMatchObject({operation:{state:'conflict'}});
});
it('distinguishes an unaccepted publication operation after checking the actual read owner',async()=>{
 const {source,card}=await fixture();
 const response=await request(`/v1/me/cards/${source}/publication/operations/${crypto.randomUUID()}`);
 expect(response.status).toBe(404);expect(await response.json()).toMatchObject({error:'publication_operation_not_found',workVisibility:{access:'private'}});
 expect((await request(`/v1/me/cards/${card.id}/publication/operations/${crypto.randomUUID()}`,'reader')).status).toBe(403);
});


it.each(['direct','crash-gap'])('resolves a definitive Provider CAS conflict without permanent pending after %s',async mode=>{
 const {card,source,current,network}=await fixture();const intent=await command(card.id);
 const prior=network.getMockImplementation()!;let switched=false;
 network.mockImplementation(async(input,init)=>{
  if(!switched&&init?.method==='POST'&&new URL(String(input)).pathname===`/open/v1/hosting/work-access/${source}`){switched=true;current.epoch++;current.policyRevision='concurrent-save-policy-revision';}
  return prior(input,init);
 });
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status).toBe(409);
 const before=await env.DB.prepare('SELECT state FROM author_visibility_operations').first();
 const providerOp=await env.DB.prepare('SELECT state FROM visibility_operations').first();
 const syncBefore=await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first();
 if(mode==='crash-gap')await env.DB.prepare("UPDATE author_visibility_operations SET state='pending'").run();
 const readback=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 const reconcile=await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 const after=await env.DB.prepare('SELECT state FROM author_visibility_operations').first();
 const syncAfter=await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first();
 expect(before).toMatchObject({state:'conflict'});expect(providerOp).toMatchObject({state:'conflict'});
 expect(readback.status).toBe(409);expect(await readback.json()).toMatchObject({operation:{state:'conflict'}});
 expect(reconcile).toMatchObject({complete:1,pending:0});
 expect(after).toMatchObject({state:'conflict'});
 expect(syncAfter).toMatchObject({epoch:current.epoch,sync_state:'complete'});
});


it('recovers a definitively refused first bind without inventing a managed policy',async()=>{
 const {source,current,network}=await fixture(true);const intent=await command(source);
 const prior=network.getMockImplementation()!;let switched=false;
 network.mockImplementation(async(input,init)=>{
  if(!switched&&init?.method==='POST'&&new URL(String(input)).pathname===`/open/v1/hosting/work-access/${source}`){switched=true;current.policyRevision='concurrent-unmanaged-save-revision';}
  return prior(input,init);
 });
 const response=await request(`/v1/me/cards/${source}/visibility`,'owner',intent);
 expect(response.status).toBe(409);
 const op=await env.DB.prepare('SELECT state FROM author_visibility_operations').first();
 const low=await env.DB.prepare('SELECT state FROM visibility_operations').first();
 const before=await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first();
 const readback=await request(`/v1/me/cards/${source}/visibility/operations/${intent.operationId}`);
 const reconcile=await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 const after=await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first();
 const latest=await request(`/v1/me/cards/${source}/visibility`);
 expect(op).toMatchObject({state:'conflict'});expect(low).toMatchObject({state:'conflict'});expect(before).toMatchObject({epoch:0,sync_state:'changing'});expect(readback.status).toBe(409);expect(reconcile).toEqual({complete:1,pending:0});
 expect(after).toBeNull();expect(latest.status).toBe(200);
 const identity=await getCard(env.DB,source);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM author_visibility_operations').first()).toEqual({n:1});
 const fresh=await command(source);expect(fresh.operationId).not.toBe(intent.operationId);
 expect((await request(`/v1/me/cards/${source}/visibility`,'owner',fresh)).status).toBe(200);
 expect((await getCard(env.DB,source))?.id).toBe(identity?.id);
 expect(await env.DB.prepare('SELECT count(*) AS n FROM review_submissions').first()).toEqual({n:0});
 expect(await env.DB.prepare('SELECT count(*) AS n FROM card_registrations').first()).toEqual({n:0});

});

it('recovers a refused first bind when the author retries the card list before maintenance',async()=>{
 const {source,current,network,behavior}=await fixture(true);
 vi.spyOn(upstream,'fetchMyRoles').mockResolvedValue({
  items:[{roleId:source,name:'Draft',summary:'',avatarUrl:null,backgroundUrl:null,zone:'all',visibility:'private',talkNum:0}],
  total:1,hasNext:false,
 });
 const intent=await command(source);
 const prior=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  const pathname=new URL(String(input)).pathname;
  if(pathname==='/open/v1/hosting/work-access/owner-batch')return Response.json({items:[current]});
  if(pathname===`/open/v1/hosting/work-access/${source}`&&init?.method==='POST'){
   current.policyRevision='concurrent-unmanaged-save-revision';
  }
  return prior(input,init);
 });
 const visibilityPath=`/v1/me/cards/${source}/visibility`;
 expect((await request(visibilityPath,'owner',intent)).status).toBe(409);
 expect(await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first()).toEqual({epoch:0,sync_state:'changing'});
 const response=await request('/v1/me/cards?fresh=1');
 expect(await response.json()).toMatchObject({
  items:[{roleId:source,workVisibility:{access:'private',effectiveAccess:'owner',syncState:'complete'}}],
 });
 expect(response.status).toBe(200);
 expect(await env.DB.prepare('SELECT epoch FROM managed_work_access').first()).toBeNull();
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toEqual({state:'conflict'});
 expect(await env.DB.prepare('SELECT state FROM visibility_operations').first()).toEqual({state:'conflict'});
 expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='work_access' AND operation='reconcile' AND outcome='success'").first()).toEqual({value:1});
 expect(behavior.commands).toBe(0);
});

it.each(['offline','receipt','managed','moderation','new_fence','other_intent','low_pending'])('retains a refused first-bind fence when cleanup proof is %s',async mode=>{
 const {source,current,network}=await fixture(true);const intent=await command(source);
 const prior=network.getMockImplementation()!;let switched=false;
 network.mockImplementation(async(input,init)=>{
  if(!switched&&init?.method==='POST'&&new URL(String(input)).pathname===`/open/v1/hosting/work-access/${source}`){switched=true;current.policyRevision='concurrent-unmanaged-save-revision';}
  return prior(input,init);
 });
 expect((await request(`/v1/me/cards/${source}/visibility`,'owner',intent)).status).toBe(409);
 const op=(await env.DB.prepare('SELECT * FROM author_visibility_operations').first<{work_id:string;provider_operation_id:string}>())!;
 if(mode==='managed'){current.managed=true;current.workId=op.work_id;current.epoch=1;}
 if(mode==='low_pending')await env.DB.prepare("UPDATE visibility_operations SET state='pending'").run();
 const postConflict=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  if(mode==='offline')throw new Error('Fixture Provider offline');
  const path=new URL(String(input)).pathname;
  if(mode==='receipt'&&path.endsWith('/operations/'+op.provider_operation_id))return Response.json({...current,workId:op.work_id,operationId:op.provider_operation_id,epoch:1,state:'complete'});
  if(path.endsWith('/work-access/batch')){
   if(mode==='moderation')await env.DB.prepare('UPDATE managed_work_access SET moderation_revision=moderation_revision+1').run();
   if(mode==='new_fence')await env.DB.prepare('UPDATE managed_work_access SET sync_operation_id=?').bind(crypto.randomUUID()).run();
   if(mode==='other_intent')await env.DB.prepare("INSERT INTO visibility_operations(work_id,operation_id,root_operation_id,command,intent_hash,state,updated_at) VALUES(?,?,?,'{\"action\":\"bind\",\"expectedEpoch\":0}','new-intent','pending',1)").bind(op.work_id,crypto.randomUUID(),crypto.randomUUID()).run();
  }
  return postConflict(input,init);
 });
 await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 expect(await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first()).toEqual({epoch:0,sync_state:'changing'});
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toEqual({state:'conflict'});
});

it('projects reward retention and rejects author visibility changes before persisting intent',async()=>{
 const f=await fixture();const until=new Date(Date.now()+86400000).toISOString();
 Object.assign(f.current,{access:'public',rewardRetention:{publicUntil:until,days:30,recoveryCredits:10000}});
 await env.DB.prepare("UPDATE managed_work_access SET access='public' WHERE work_id=?").bind(f.work).run();
 const response=await request(`/v1/me/cards/${f.source}/visibility`);expect(response.status).toBe(200);
 const body=await response.json() as {workVisibility:{rewardRetention?:unknown;actions:string[];policyRevision:string;approvalRevision:string}};
 expect(body.workVisibility.rewardRetention).toEqual({publicUntil:until,days:30,recoveryCredits:10000});
 expect(body.workVisibility.actions).not.toContain('set_private');expect(body.workVisibility.actions).not.toContain('set_unlisted');
 const result=await request(`/v1/me/cards/${f.source}/visibility`,'owner',{operationId:crypto.randomUUID(),targetAccess:'private',expectedPolicyRevision:body.workVisibility.policyRevision,expectedApprovalRevision:body.workVisibility.approvalRevision});
 expect(result.status).toBe(409);expect(await result.json()).toMatchObject({error:'card_reward_public_locked',publicUntil:until,requiredCredits:10000});
 expect(f.behavior.commands).toBe(0);
 expect((await env.DB.prepare('SELECT count(*) AS n FROM author_visibility_operations').first<{n:number}>())!.n).toBe(0);
});

it.each([409,503,200])('only withdraws the community listing after confirmed Provider deletion (%i)',async status=>{
 const f=await fixture();await env.DB.prepare("UPDATE cards SET status='approved' WHERE id=?").bind(f.card.id).run();
 const prior=f.network.getMockImplementation()!;
 f.network.mockImplementation(async(input,init)=>{
  if(init?.method!=='DELETE')return prior(input,init);
  expect(new URL(String(input)).pathname).toBe(`/open/v1/role/${f.source}`);expect(init?.method).toBe('DELETE');
  expect(JSON.parse(String(init?.body))).toEqual({rewardRecoveryCredits:13700});
  return Response.json(status===200?{message:'success'}:{error:status===409?'card_reward_recovery_insufficient':'temporarily_unavailable',requiredCredits:13700,availableCredits:300,shortfallCredits:13400,publicDays:30,publicUntil:'2030-01-01T00:00:00Z'},{status});
 });
 const response=await request(`/v1/me/cards/${f.source}/delete`,'owner',{rewardRecoveryCredits:13700});expect(response.status).toBe(status);
 const saved=await env.DB.prepare('SELECT status FROM cards WHERE id=?').bind(f.card.id).first<{status:string}>();expect(saved?.status).toBe(status===200?'unshared':'approved');
 if(status===409)expect(await response.json()).toMatchObject({error:'card_reward_recovery_insufficient',requiredCredits:13700,availableCredits:300});
});

it('resumes confirmed Provider deletion after a failed local cleanup without deleting twice',async()=>{
 const f=await fixture();const original=f.network.getMockImplementation()!;let deletes=0;
 f.network.mockImplementation(async(input,init)=>{if(init?.method!=='DELETE')return original(input,init);deletes++;return Response.json(deletes===1?{message:'success'}:{error:'role_not_found'},{status:deletes===1?200:404});});
 await env.DB.prepare("CREATE TRIGGER synthetic_delete_cleanup_fail BEFORE UPDATE OF status ON cards WHEN NEW.status='unshared' BEGIN SELECT RAISE(ABORT,'synthetic_cleanup_failure'); END").run();
 try{const first=await request(`/v1/me/cards/${f.source}/delete`,'owner',{rewardRecoveryCredits:0});expect(first.status).toBeGreaterThanOrEqual(500);}finally{await env.DB.prepare('DROP TRIGGER synthetic_delete_cleanup_fail').run();}
 const retried=await request(`/v1/me/cards/${f.source}/delete`,'owner',{rewardRecoveryCredits:0});expect(retried.status).toBe(200);expect(deletes).toBe(1);
 expect((await env.DB.prepare('SELECT status FROM cards WHERE id=?').bind(f.card.id).first<{status:string}>())?.status).toBe('unshared');
});

async function firstBindWithoutProjection(){
 const f=await fixture(true),intent=await command(f.source,'private');
 const original=f.network.getMockImplementation()!;
 f.network.mockImplementation(async(input,init)=>{
  const url=new URL(String(input));
  if((init?.method??'GET')==='GET'&&url.pathname.endsWith('/work-access/'+f.source)&&!url.search)return Response.json({error:'unavailable'},{status:503});
  return original(input,init);
 });
 expect((await request(`/v1/me/cards/${f.source}/visibility`,'owner',intent)).status).toBe(202);
 expect(await env.DB.prepare('SELECT state FROM visibility_operations').first()).toEqual({state:'complete'});
 f.network.mockImplementation(async(input,init)=>{
  if(new URL(String(input)).pathname.includes('/operations/'))return Response.json({error:'not_found'},{status:404});
  if(init?.method==='DELETE')return Response.json({message:'success'});
  return original(input,init);
 });
 return {...f,intent};
}

it.each(['original policy','confirmed deletion'] as const)('settles a first bind from its saved receipt and %s',async scenario=>{
 const f=await firstBindWithoutProjection();
 if(scenario==='confirmed deletion'){
  f.current.epoch+=2;
  await env.DB.prepare("INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at) VALUES(?,?,0,'complete',?)")
   .bind(f.member,f.source,Date.now()).run();
  expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'})).toEqual({complete:0,pending:1});
  expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toEqual({state:'pending'});
 }
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer',WORK_LEGACY_BIND_RECOVERY_ENABLED:'true'})).toEqual({complete:1,pending:0});
 expect(await env.DB.prepare('SELECT epoch,access,sync_state,sync_operation_id FROM managed_work_access').first())
  .toEqual({epoch:f.current.epoch,access:'private',sync_state:'complete',sync_operation_id:null});
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toEqual({state:'complete'});
 expect(await env.DB.prepare('SELECT status FROM cards').first()).toEqual({status:'unshared'});
 expect(f.behavior.commands).toBe(1);
});

it('keeps a deleted-source bind fenced when the current work differs from its saved receipt',async()=>{
 const f=await firstBindWithoutProjection();
 f.current.epoch+=2;f.current.workId=crypto.randomUUID();
 await env.DB.prepare("INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at) VALUES(?,?,0,'complete',?)")
  .bind(f.member,f.source,Date.now()).run();
 expect(await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer',WORK_LEGACY_BIND_RECOVERY_ENABLED:'true'})).toEqual({complete:0,pending:1});
 expect(await env.DB.prepare('SELECT epoch,sync_state FROM managed_work_access').first()).toEqual({epoch:0,sync_state:'changing'});
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toEqual({state:'pending'});
});

it('waits for an in-flight first bind before starting source deletion',async()=>{
 const f=await firstBindWithoutProjection();
 const response=await request(`/v1/me/cards/${f.source}/delete`,'owner',{rewardRecoveryCredits:0});
 expect(response.status).toBe(503);
 expect(await response.json()).toMatchObject({error:'visibility_sync_pending'});
 expect(f.network.mock.calls.some(([,init])=>init?.method==='DELETE')).toBe(false);
 expect(await env.DB.prepare('SELECT state FROM author_card_deletions').first()).toBeNull();
});

it('allows source deletion once a different confirmed policy has replaced an old author fence',async()=>{
 const f=await firstBindWithoutProjection();
 f.current.epoch++;
 await env.DB.prepare("UPDATE managed_work_access SET epoch=?,sync_state='complete',sync_operation_id=NULL WHERE source_role_id=?")
  .bind(f.current.epoch,f.source).run();
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toEqual({state:'pending'});
 const response=await request(`/v1/me/cards/${f.source}/delete`,'owner',{rewardRecoveryCredits:0});
 expect(response.status).toBe(200);
 expect(await env.DB.prepare('SELECT state FROM author_card_deletions').first()).toEqual({state:'complete'});
});

it.each([true,false])('does not start a visibility change while source deletion is pending (unmanaged: %s)',async unmanaged=>{
 const f=await fixture(unmanaged),intent=await command(f.source,'private');
 await env.DB.prepare("INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at) VALUES(?,?,0,'pending',?)")
  .bind(f.member,f.source,Date.now()).run();
 expect((await request(`/v1/me/cards/${f.source}/visibility`,'owner',intent)).status).toBe(409);
 expect(f.behavior.commands).toBe(0);
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations').first()).toBeNull();
});

it('does not acquire a legacy withdrawal fence while source deletion is pending',async()=>{
 const f=await fixture();
 await env.DB.prepare("INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at) VALUES(?,?,0,'pending',?)")
  .bind(f.member,f.source,Date.now()).run();
 await expect(unregister(env.DB,f.source,11,'arkolink',{...env,HOSTING_SERVICE_KEY:'fixture-issuer'},'owner')).rejects.toMatchObject({status:409});
 expect(await env.DB.prepare('SELECT sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(f.work).first())
  .toEqual({sync_state:'complete',sync_operation_id:null});
 expect(f.network.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('keeps the confirmed amount and resumes a lost Provider reply without reading the deleted owner view',async()=>{
 const f=await fixture();const original=f.network.getMockImplementation()!;let deletes=0,gone=false;
 f.network.mockImplementation(async(input,init)=>{
  if(init?.method!=='DELETE'){if(gone)return Response.json({error:'role_not_found'},{status:404});return original(input,init);}
  deletes++;if(deletes===1){gone=true;throw new Error('synthetic reply lost after Provider commit');}return Response.json({message:'success'});
 });
 const endpoint=`/v1/me/cards/${f.source}/delete`;
 expect((await request(endpoint,'owner',{rewardRecoveryCredits:13700})).status).toBe(503);
 const saved=await request(endpoint);expect(await saved.json()).toMatchObject({deletion:{sourceRoleId:f.source,rewardRecoveryCredits:13700,state:'pending'}});
 expect((await request(endpoint,'reader')).status).toBe(403);
 expect((await request(endpoint,'owner',{rewardRecoveryCredits:0})).status).toBe(409);expect(deletes).toBe(1);
 expect((await request(endpoint,'owner',{rewardRecoveryCredits:13700})).status).toBe(200);expect(deletes).toBe(2);
 expect((await request(endpoint,'owner',{rewardRecoveryCredits:13700})).status).toBe(200);expect(deletes).toBe(2);
 expect(await (await request(endpoint)).json()).toMatchObject({deletion:{state:'complete'}});
});


it('offers submission for a delisted public update while keeping restore and suspended updates unavailable',async()=>{
 const {source,work,card,current}=await fixture();current.access='public';current.restriction='delisted';current.restorable=false;
 await env.DB.prepare("UPDATE managed_work_access SET access='public',restriction='delisted' WHERE work_id=?").bind(work).run();
 await env.DB.prepare('UPDATE cards SET board_hidden=1 WHERE id=?').bind(card.id).run();
 await env.DB.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id)
  VALUES('delist-reason','arkolink',?1,'reviewer','tags','Public work explanation','','',1,'delist-reason'),
        ('landing-event','arkolink',?1,'reviewer','landing','','','',2,'landing-event')`).bind(source).run();
 vi.spyOn(hostGateway,'read').mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11}));
 const view=await(await request(`/v1/me/cards/${card.id}/visibility`)).json() as {workVisibility:{actions:string[];effectiveAccess:string}};
 expect(view.workVisibility.effectiveAccess).toBe('link');
 expect(view.workVisibility).toMatchObject({restrictionNote:'Public work explanation'});
 expect(view.workVisibility.actions).toContain('submit_update');expect(view.workVisibility.actions).not.toContain('restore_public');
 const response=await request('/v1/cards','owner',await submissionBody(card.id,source));expect(response.status,await response.clone().text()).toBe(200);
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits').first()).toEqual({state:'prepared'});
 current.restriction='suspended';await env.DB.prepare("UPDATE managed_work_access SET restriction='suspended' WHERE work_id=?").bind(work).run();
 await env.DB.prepare("INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES('arkolink',?)").bind(source).run();
 await env.DB.prepare(`INSERT INTO moderation_cases(id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
  SELECT 'suspend-for-reason',provider,source_role_id,COALESCE(approved_version_id,reviewed_hash),'Fixture','unrelated-member','suspend','Fix the image','reviewer','suspend-for-reason',1,id,rating,'{}' FROM cards WHERE id=?`).bind(card.id).run();
 await env.DB.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id)
  VALUES('unrelated-event','arkolink',?,'reviewer','fandom','Wrong reason for suspension','','',2,'unrelated-event')`).bind(source).run();
 const blocked=await(await request(`/v1/me/cards/${card.id}/visibility`)).json() as {workVisibility:{actions:string[]}};
 expect(blocked.workVisibility.actions).not.toContain('submit_update');
 expect(blocked.workVisibility).toMatchObject({restrictionNote:'Fix the image'});
});


it('reads only the latest author review with version metadata and no reviewer or private content',async()=>{
 const {source,work,member,card,current}=await fixture();
 current.access='public';await env.DB.prepare("UPDATE managed_work_access SET access='public' WHERE work_id=?").bind(work).run();
 const publicVersion=(await env.DB.prepare('SELECT approved_version_id AS id FROM cards WHERE id=?').bind(card.id).first<{id:string}>())!.id;
 let latest='';
 for(const [status,at] of [['approved',10],['rejected',20],['pending',20]] as const){
  latest=crypto.randomUUID();const version=crypto.randomUUID(),hosted=crypto.randomUUID();
  await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,note,claimed_by) VALUES(?,?,'arkolink',?,'re',?,?,?,?)").bind(latest,card.id,hosted,status,at,'Author-visible rejection','private-reviewer').run();
  await env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,card_id,submission_id,state,created_at,update_kind,public_role) VALUES(?,?,?,?,?,'arkolink',?,?,?,?,?,'minor',?)").bind(version,work,member,crypto.randomUUID(),source,hosted,card.id,latest,status,at,JSON.stringify({privateInstructions:'secret'})).run();
 }
 const res=await request(`/v1/me/cards/${card.id}/review-status`,'readOnly');
 expect(res.status).toBe(200);expect(res.headers.get('Cache-Control')).toContain('private, no-store');
 const body=await res.json();
 expect(body).toMatchObject({publicVersionId:publicVersion,latestSubmission:{id:latest,kind:'re',status:'pending',submittedAt:20,updateKind:'minor',silentUpdate:true,rejectionReason:null}});
 expect(Object.keys(body as object).sort()).toEqual(['latestSubmission','publicVersionId']);
 const text=JSON.stringify(body);expect(text).not.toContain('private-reviewer');expect(text).not.toContain('secret');expect(text).not.toContain(member);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_review_status_reads_total{operation="read",outcome="success"} 1');
 expect((await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='review_status' AND operation='read' AND outcome='success'").first<{value:number}>())?.value).toBe(1);
 // A rejected result keeps the same author's reason.
 await env.DB.prepare("UPDATE review_submissions SET status='rejected' WHERE id=?").bind(latest).run();
 expect(await(await request(`/v1/me/cards/${source}/review-status`)).json()).toMatchObject({latestSubmission:{status:'rejected',rejectionReason:'Author-visible rejection',silentUpdate:true}});
 const major=crypto.randomUUID();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at) VALUES(?,?,'arkolink',?,'re','approved',21)").bind(major,card.id,source).run();
 await env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,card_id,submission_id,state,created_at,update_kind,update_note) VALUES(?,?,?,?,?,'arkolink',?,?,?,'approved',21,'major','New opening and choices')").bind(crypto.randomUUID(),work,member,crypto.randomUUID(),source,crypto.randomUUID(),card.id,major).run();
 expect(await(await request(`/v1/me/cards/${source}/review-status`)).json()).toMatchObject({latestSubmission:{id:major,status:'approved',silentUpdate:false,updateKind:'major',rejectionReason:null}});
 await env.DB.prepare('UPDATE cards SET public_blocked=1 WHERE id=?').bind(card.id).run();
 expect(await(await request(`/v1/me/cards/${source}/review-status`)).json()).toMatchObject({publicVersionId:null,latestSubmission:{id:major}});
 await env.DB.prepare('UPDATE cards SET public_blocked=0 WHERE id=?').bind(card.id).run();
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing' WHERE work_id=?").bind(work).run();
 expect(await(await request(`/v1/me/cards/${source}/review-status`)).json()).toMatchObject({publicVersionId:null});


});

it('review status rejects anonymous and other authors and returns explicit empty history',async()=>{
 const {source}=await fixture(true);
 expect((await request(`/v1/me/cards/${source}/review-status`,'')).status).toBe(401);
 expect((await request(`/v1/me/cards/${source}/review-status`,'reader')).status).toBe(403);
 expect(await(await request(`/v1/me/cards/${source}/review-status`)).json()).toEqual({publicVersionId:null,latestSubmission:null});
 expect((await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='review_status' AND operation='read' AND outcome='denied'").first<{value:number}>())?.value).toBe(2);
});

it('returns unknown metadata for legacy reviews and counts unavailable owner authority',async()=>{
 const {source,network}=await fixture();
 expect(await(await request(`/v1/me/cards/${source}/review-status`)).json()).toMatchObject({publicVersionId:null,latestSubmission:{versionId:null,updateKind:null,silentUpdate:null,status:'approved'}});
 network.mockRejectedValue(new Error('fixture unavailable'));
 expect((await request(`/v1/me/cards/${source}/review-status`)).status).toBe(503);
 expect((await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='review_status' AND operation='read' AND outcome='error'").first<{value:number}>())?.value).toBe(1);
});

it.each([
 ['owner visibility', 'FROM managed_work_access', 'D1_ERROR: database admission failed (7429)', 503, 'd1_overloaded'],
 ['latest submission', 'FROM review_submissions s LEFT JOIN hosting_versions v', 'D1_ERROR: D1 DB is overloaded. Requests queued for too long.', 503, 'd1_overloaded'],
 ['queued seal', 'FROM hosting_seal_jobs j', 'D1_ERROR: D1 DB is overloaded. Too many requests queued.', 503, 'd1_overloaded'],
 ['transient timeout', 'FROM hosting_seal_jobs j', 'D1_ERROR: operation timed out', 503, 'd1_timeout'],
 ['unexpected SQL error', 'FROM hosting_seal_jobs j', 'D1_ERROR: no such table: fixture', 500, 'other'],
] as const)('classifies D1 failure on review status %s read (%s)',async(_kind,query,failure,status,reason)=>{
 const {source}=await fixture();
 const reject=vi.fn(async()=>{throw new Error(failure);});
 const db=new Proxy(env.DB,{
  get(target,key){
   if(key==='withSession')return undefined;
   if(key==='prepare')return (sql:string)=>sql.includes(query)
    ?{bind:()=>({first:reject,all:reject})}
    :target.prepare(sql);
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  },
 });
 const events:AnalyticsEngineDataPoint[]=[];
 const ctx=createExecutionContext();
 const res=await worker.fetch(new Request(`https://c.test/v1/me/cards/${source}/review-status`,{
  headers:{Authorization:'Bearer owner'},
 }),{
  ...env,
  DB:db,
  HOSTING_SERVICE_KEY:'fixture-issuer',
  WORK_SHARING_ENABLED:'true',
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'0',
  EVENTS:{writeDataPoint:(point)=>{if(point)events.push(point);}},
 },ctx);
 await waitOnExecutionContext(ctx);

 const transient=status===503;
 expect(res.status).toBe(status);
 expect(await res.json()).toEqual({error:transient?'review_status_unavailable':'internal error'});
 expect(res.headers.get('Retry-After')).toBe(transient?'2':null);
 expect(res.headers.get('Cache-Control')).toBe('private, no-store');
 expect(reject).toHaveBeenCalledTimes(1);
 expect(events.map(point=>[point.blobs?.[2],point.doubles?.[3],point.blobs?.[11],point.blobs?.[13]]))
  .toEqual([['/v1/me/cards/:id/review-status',status,transient?'unavailable':'internal',transient?`review_status_${reason}`:'']]);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain(`hearthroom_review_status_reads_total{operation="read",outcome="${transient?'unavailable':'error'}"} 1\n`);
 expect(metrics).toContain(`hearthroom_route_5xx_total{route="other",outcome="${reason}"} 1\n`);
});

it.each([
 ['/v1/cards/:id', 'D1_ERROR: D1 DB is overloaded. Requests queued for too long.', 503, 'temporarily_unavailable', 'd1_overloaded'],
 ['/v1/cards/:id', 'D1_ERROR: operation timed out', 503, 'temporarily_unavailable', 'd1_timeout'],
 ['/v1/cards/:id', 'D1_ERROR: no such table: fixture', 500, 'internal error', 'other'],
 ['/v1/cards/:roleId/platforms', 'D1_ERROR: database admission failed (7429)', 503, 'play_platforms_unavailable', 'd1_overloaded'],
 ['/v1/cards/:roleId/platforms', 'D1_ERROR: no such table: fixture', 500, 'internal error', 'other'],
] as const)('classifies D1 failure on %s (%s -> %d)',async(route,failure,status,errorCode,reason)=>{
 const {card}=await fixture();
 const path=route.replace(':id',String(card.id)).replace(':roleId',String(card.id));
 const reject=vi.fn(async()=>{throw new Error(failure);});
 const db=new Proxy(env.DB,{
  get(target,key){
   if(key==='withSession')return undefined;
   if(key==='prepare')return (sql:string)=>sql.includes('FROM cards c')
    ?{bind:()=>({first:reject,all:reject})}
    :target.prepare(sql);
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  },
 });
 const events:AnalyticsEngineDataPoint[]=[];
 const ctx=createExecutionContext();
 const res=await worker.fetch(new Request(`https://c.test${path}`),{
  ...env,
  DB:db,
  HOSTING_SERVICE_KEY:'fixture-issuer',
  WORK_SHARING_ENABLED:'true',
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'0',
  EVENTS:{writeDataPoint:(point)=>{if(point)events.push(point);}},
 },ctx);
 await waitOnExecutionContext(ctx);

 const transient=status===503;
 expect(res.status).toBe(status);
 expect(await res.json()).toEqual({error:errorCode});
 expect(res.headers.get('Retry-After')).toBe(transient?'2':null);
 expect(res.headers.get('Cache-Control')).toContain('no-store');
 expect(reject).toHaveBeenCalledTimes(1);
 expect(events.map(point=>[point.blobs?.[2],point.doubles?.[3],point.blobs?.[11],point.blobs?.[13]]))
  .toEqual([[route,status,transient?'unavailable':'internal',transient?reason:'']]);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain(`hearthroom_route_5xx_total{route="${route}",outcome="${reason}"} 1\n`);
});

it('returns retryable 503 with Retry-After on GET /v1/me/cards/:id/visibility D1 overload',async()=>{
 const {source}=await fixture();
 const reject=vi.fn(async()=>{throw new Error('D1_ERROR: database admission failed (7429)');});
 const db=new Proxy(env.DB,{
  get(target,key){
   if(key==='withSession')return undefined;
   if(key==='prepare')return (sql:string)=>sql.includes('FROM managed_work_access')
    ?{bind:()=>({first:reject,all:reject})}
    :target.prepare(sql);
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  },
 });
 const ctx=createExecutionContext();
 const res=await worker.fetch(new Request(`https://c.test/v1/me/cards/${source}/visibility`,{
  headers:{Authorization:'Bearer owner'},
 }),{
  ...env,
  DB:db,
  HOSTING_SERVICE_KEY:'fixture-issuer',
  WORK_SHARING_ENABLED:'true',
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES:'0',
 },ctx);
 await waitOnExecutionContext(ctx);

 expect(res.status).toBe(503);
 expect(await res.json()).toEqual({error:'temporarily_unavailable'});
 expect(res.headers.get('Retry-After')).toBe('2');
 expect(res.headers.get('Cache-Control')).toBe('private, no-store');
});

it.each(['cover_required','publication_fields_required'])('recovers an older pending restore rejected by %s without leaving its author fence',async code=>{
 const {work,card,behavior}=await fixture();
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 const intent=await command(card.id,'public');
 behavior.unavailable=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
 behavior.unavailable=false;behavior.coverRefusal=true;behavior.refusalCode=code;
 if(code==='publication_fields_required')behavior.refusalDetail={missing:['opening'],unexpected:'synthetic private value'};
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status).toBe(409);
 const body=await response.json();
 expect(body).toMatchObject({error:code,operation:{state:'conflict'}});
 if(code==='publication_fields_required'){
  expect(body).toMatchObject({detail:{missing:['opening']}});
  const readback=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
  expect(await readback.json()).toMatchObject({error:code,detail:{missing:['opening']}});
  expect(JSON.stringify(body)).not.toContain('synthetic private value');
 }
 expect(await env.DB.prepare('SELECT access,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({access:'private',sync_state:'complete',sync_operation_id:null});
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations WHERE operation_id=?').bind(intent.operationId).first('state')).toBe('conflict');
 expect(behavior.commands).toBe(0);
});

it('keeps a refused restore fenced when owner authority advanced after the refusal',async()=>{
 const {work,card,current,behavior}=await fixture();
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 const intent=await command(card.id,'public');
 behavior.unavailable=true;await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 behavior.unavailable=false;behavior.coverRefusal=true;behavior.advanceAfterCoverRefusal=true;
 const response=await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 expect(response.status).toBe(202);expect(current.epoch).toBe(3);
 expect(await env.DB.prepare('SELECT sync_state FROM managed_work_access WHERE work_id=?').bind(work).first('sync_state')).toBe('changing');
 expect(await env.DB.prepare('SELECT state FROM author_visibility_operations WHERE operation_id=?').bind(intent.operationId).first('state')).toBe('pending');
 expect(behavior.commands).toBe(0);
});

it('finishes the same refused operation after a temporarily unavailable owner readback',async()=>{
 const {work,card,behavior}=await fixture();
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 const intent=await command(card.id,'public');
 behavior.unavailable=true;await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent);
 behavior.unavailable=false;behavior.coverRefusal=true;behavior.loseCoverReadback=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
 behavior.ownerUnavailable=false;
 const response=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'cover_required',operation:{state:'conflict'}});
 expect(await env.DB.prepare('SELECT sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first()).toEqual({sync_state:'complete',sync_operation_id:null});
 expect(behavior.commands).toBe(0);
});

it('keeps authenticated operation GET checks read-only while a restore is pending',async()=>{
 const {card,behavior}=await fixture();
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 const intent=await command(card.id,'public');
 behavior.unavailable=true;
 expect((await request(`/v1/me/cards/${card.id}/visibility`,'owner',intent)).status).toBe(202);
 behavior.unavailable=false;
 const response=await request(`/v1/me/cards/${card.id}/visibility/operations/${intent.operationId}`);
 expect(response.status).toBe(202);
 expect(behavior.commands).toBe(0);
});

async function suspendedFixture() {
 const data=await fixture();
 const {source,member,card,current}=data;
 current.access='public';
 current.restriction='suspended';
 await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(card.id).run();
 await env.DB.prepare("INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES('arkolink',?)").bind(source).run();
 await env.DB.prepare(`INSERT INTO moderation_cases(id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
 SELECT 'case',provider,source_role_id,approved_version_id,'Synthetic',?,'suspend','Fixture reason','reviewer','fixture-suspend',1,id,rating,'{}' FROM cards WHERE id=?`).bind(member,card.id).run();
 await env.DB.prepare("UPDATE managed_work_access SET access='public',restriction='suspended',sync_state='complete',confirmed_moderation_revision=moderation_revision WHERE source_role_id=?").bind(source).run();
 return {...data,detail:'/v1/cards/'+card.id,reference:'/v1/me/cards/'+card.id+'/author-reference'};
}

it('keeps suspended works off public surfaces while opening only the verified author source',async()=>{
 const {detail,reference,member,source,card}=await suspendedFixture();
 const platforms=detail+'/platforms';
 expect((await cards.listCards(env.DB,{authorMemberId:member,provider:'arkolink',sort:'new',limit:24,offset:0,allowNsfw:true})).rows).toHaveLength(0);
 for(const path of [detail,reference,platforms])expect((await request(path,'reader')).status).toBe(404);
 expect((await request(detail,'')).status).toBe(404);
 expect((await request(platforms+'?revisionCheck=1')).status).not.toBe(200);
 const preview=await request(detail);
 expect(preview.status).toBe(200);
 expect(preview.headers.get('Cache-Control')).toContain('no-store');
 expect(preview.headers.get('X-Robots-Tag')).toContain('noindex');
 expect(await preview.json()).toMatchObject({roleId:source,audience:'author',status:'private',listed:false,canInteract:false});
 expect(await (await request(reference)).json()).toMatchObject({sourceRoleId:source,num:Number(card.id)});
 expect(await (await request(platforms)).json()).toMatchObject({platforms:[{roleId:source,playable:true}]});
 await env.DB.prepare("UPDATE cards SET rating='R'").run();
 expect((await request(detail)).status).toBe(403);
 expect((await request(platforms)).status).toBe(403);
 expect((await request(reference)).status).toBe(200);
});

it('keeps a delisted game card readable by its author with game fields only inside the test group, and nobody after deletion',async()=>{
 const {source,work,card,current}=await fixture();
 current.access='public';current.restriction='delisted';
 await env.DB.prepare("UPDATE managed_work_access SET access='public',restriction='delisted',sync_state='complete',confirmed_moderation_revision=moderation_revision WHERE work_id=?").bind(work).run();
 // 已確認的遊戲卡：下架後的連結檢視照樣是遊戲卡
 const promo=['https://media.example/promo.webp'];
 const version=(await env.DB.prepare('SELECT approved_version_id AS v FROM cards WHERE id=?').bind(card.id).first<string>('v'))!;
 await env.DB.batch([
  env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at) VALUES (?,?,'fixture','op',?,'arkolink',?,'approved',1)`).bind(version,work,source,card.id),
  env.DB.prepare(`INSERT INTO card_game_reviews(version_id,card_id,engine,how_to_play,status,generation,created_at,author_tags,promo_images) VALUES (?,?,'none','','confirmed','test',1,'[]',?)`).bind(version,card.id,JSON.stringify(promo)),
  env.DB.prepare('UPDATE cards SET approved_version_id=NULL WHERE id=?').bind(card.id),
  env.DB.prepare('UPDATE cards SET approved_version_id=? WHERE id=?').bind(version,card.id),
 ]);
 const detail='/v1/cards/'+card.id;
 await gamesGate('group',11);
 const member=await request(detail);
 expect(member.status).toBe(200);
 expect(await member.json()).toMatchObject({isGame:true,promoImages:promo});
 await gamesGate('group');
 const outsider=await request(detail);
 expect(outsider.status).toBe(200);
 const body=await outsider.json() as Record<string,unknown>;
 expect(body).toMatchObject({id:String(card.id),isGame:false});
 for(const key of ['promoImages','gameTagVotes','gameVote','usedComponents'])expect(body).not.toHaveProperty(key);
 // 刪卡：作者也讀不到
 await gamesGate('group',11);
 await env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE id=?").bind(card.id).run();
 await env.DB.prepare("INSERT INTO reviewer_card_deletions(removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at) VALUES('r',?,'arkolink',?,'reviewer','fixture',0,'hidden',1)").bind(card.id,source).run();
 expect((await request(detail)).status).toBe(404);
 expect((await request(detail,'reader')).status).toBe(404);
});

it('keeps the suspended author entry for test-group members and non-members, with game fields only for members',async()=>{
 const {detail,source}=await suspendedFixture();
 const promo=['https://media.example/promo.webp'];
 vi.mocked(hostGateway.read).mockImplementation(async(_e,_t,id)=>({...role({roleId:id,authorNumId:11}),gameProjection:{promoImages:promo}}) as never);
 // 作者在分組裡：預覽帶宣傳圖
 await gamesGate('group',11);
 const member=await request(detail);
 expect(member.status).toBe(200);
 expect(await member.json()).toMatchObject({roleId:source,audience:'author',status:'private',promoImages:promo});
 // 作者不在分組：原稿入口照留，遊戲欄位被遮
 await gamesGate('group');
 const outsider=await request(detail);
 expect(outsider.status).toBe(200);
 const body=await outsider.json() as Record<string,unknown>;
 expect(body).toMatchObject({roleId:source,audience:'author',status:'private'});
 for(const key of ['promoImages','gameTagVotes','gameVote','usedComponents'])expect(body).not.toHaveProperty(key);
 expect(body.isGame??false).toBe(false);
 // 非作者：不論分組都跟沒有這張卡一樣
 for(const members of [[11,42],[]]){
  await gamesGate('group',...members);
  expect((await request(detail,'reader')).status).toBe(404);
  expect((await request(detail,'')).status).toBe(404);
 }
});

it('serves neutral HTML for suspended detail and source play without exposing metadata',async()=>{
 const {card,source}=await suspendedFixture();
 for(const path of ['/cards/'+card.id,'/play/'+card.id+'?mode=source']){
  const ctx=createExecutionContext();
  const res=await worker.fetch(new Request('https://sukisuki.ai'+path,{headers:{Accept:'text/html'}}),{...env,WORK_SHARING_ENABLED:'true',ASSETS:{fetch:async()=>new Response('<html><head></head><body></body></html>',{headers:{'Content-Type':'text/html'}})} as unknown as Fetcher},ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
  expect(res.headers.get('Cache-Control')).toContain('no-store');
  const html=await res.text();
  expect(html).toContain('<html>');
  expect(html).not.toContain(source);
  expect(html).not.toContain('og:image');
 }
});

it('denies suspended author access on conflicting policy, missing source, hiding or permanent removal',async()=>{
 const {current,reference,detail,card,source}=await suspendedFixture();
 const denied=async()=>{for(const path of [reference,detail,detail+'/platforms'])expect((await request(path)).status).toBe(404)};
 current.epoch--;await denied();current.epoch++;
 current.providerRestriction='takedown';await denied();current.providerRestriction='none';
 await env.DB.prepare('UPDATE cards SET provider_public_blocked=1').run();await denied();
 await env.DB.prepare('UPDATE cards SET provider_public_blocked=0').run();
 await env.DB.prepare("INSERT INTO reviewer_card_deletions(removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at) VALUES('r',?,'arkolink',?,'reviewer','fixture',1,'hidden',1)").bind(card.id,source).run();
 await denied();
 await env.DB.prepare("UPDATE reviewer_card_deletions SET state='restored'").run();
 await env.DB.prepare("INSERT INTO permanent_card_removals VALUES('arkolink',?,1,1,1)").bind(source).run();
 await denied();
 await env.DB.prepare("UPDATE permanent_card_removals SET removed=0").run();
 vi.mocked(hostGateway.read).mockResolvedValue(role({roleId:'other',authorNumId:11}));
 await denied();
});

it('allows exact suspended resume only for the bound author and a live generation capability',async()=>{
 const {current,member}=await suspendedFixture();
 const conversationId=crypto.randomUUID(),roleId=current.approvedRoleId;
 const reader=await makeMember(42);
 for(const owner of [member,reader])await env.DB.prepare("INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at) VALUES(?,'arkolink',?,?,1,1)").bind(owner,roleId,conversationId).run();
 const read=vi.spyOn(ownedHistory,'read').mockResolvedValue({conversationId,roleId,canGenerate:true});
 const pointer=(token='owner')=>request('/v1/me/conversations/'+conversationId+'?provider=arkolink',token);
 expect(await (await pointer()).json()).toMatchObject({roleId,canResumeExact:true,exactOnly:true});
 expect(await (await pointer('reader')).json()).toMatchObject({canResumeExact:false});
 current.epoch++;
 expect(await (await pointer()).json()).toMatchObject({canResumeExact:false});
 current.epoch--;
 read.mockResolvedValue({conversationId,roleId,canGenerate:false,reason:'restricted'});
 expect(await (await pointer()).json()).toMatchObject({canResumeExact:false});
 read.mockResolvedValue({conversationId,roleId:'unrelated',canGenerate:true});
 expect((await pointer()).status).toBe(404);
});

it.each(['source','migrated'])('resumes the suspended author’s G-rated %s save without adult opt-in',async mode=>{
 const {source,member,current}=await suspendedFixture();
 const conversationId=crypto.randomUUID(),roleId=mode==='source'?source:current.approvedRoleId;
 const add=(role:string)=>env.DB.prepare("INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at) VALUES(?,'arkolink',?,?,1,1)").bind(member,role,conversationId).run();
 await add(source);
 if(mode==='migrated')await add(roleId);
 vi.spyOn(ownedHistory,'read').mockResolvedValue({conversationId,roleId,canGenerate:true});
 const pointer=()=>request('/v1/me/conversations/'+conversationId+'?provider=arkolink');
 expect(await (await pointer()).json()).toMatchObject({roleId,canResumeExact:true,exactOnly:true});
 await env.DB.prepare("UPDATE cards SET rating='R'").run();
 expect(await (await pointer()).json()).toMatchObject({canResumeExact:false});
 await add(crypto.randomUUID());
 expect((await pointer()).status).toBe(404);
});

it.each(['public','private','unlisted'] as const)('reopens the saved suspended %s source by number before a visibility read or scheduled refresh',async access=>{
 const {current,reference,detail,source,card,work,behavior}=await suspendedFixture();
 current.access=access;
 await env.DB.prepare("UPDATE managed_work_access SET access=? WHERE work_id=?").bind(access,work).run();
 if(access!=='public')await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 const visibility='/v1/me/cards/'+card.id+'/visibility';
 expect((await request(reference)).status).toBe(200);
 expect((await request('/v1/cards/'+source+'/edit','owner',{})).status).toBe(200);
 // Provider content triggers advance the epoch even without a visibility command.
 current.epoch+=3;current.revisionState='changed';current.policyRevision='new-source-policy-revision';
 current.restorable=false;current.restoreReason='restricted';
 vi.mocked(hostGateway.read).mockResolvedValue(role({roleId:source,authorNumId:11,name:'Saved source'}));
 expect((await request(reference,'reader')).status).toBe(404);
 for(const path of [detail,detail+'/platforms'])expect((await request(path)).status).toBe(404);
 expect((await request(reference)).status).toBe(200);
 expect(await (await request(detail)).json()).toMatchObject({name:'Saved source',listed:false,canInteract:false});
 expect(await (await request(visibility)).json()).toMatchObject({workVisibility:{restriction:'suspended',effectiveAccess:'denied',syncState:'complete'}});
 expect(await env.DB.prepare('SELECT epoch,access,restriction FROM managed_work_access WHERE work_id=?').bind(work).first())
  .toEqual({epoch:5,access,restriction:'suspended'});
 expect(behavior.commands).toBe(0);
 for(const path of [detail,reference,detail+'/platforms'])expect((await request(path,'reader')).status).toBe(404);
});

it('converges the suspended visibility notice when the editor checks it first',async()=>{
 const {current,card,reference}=await suspendedFixture();
 current.epoch++;current.revisionState='changed';
 expect(await (await request('/v1/me/cards/'+card.id+'/visibility')).json()).toMatchObject({
  workVisibility:{restriction:'suspended',syncState:'complete',effectiveAccess:'denied'}});
 expect(await env.DB.prepare("SELECT outcome,value FROM ops_metrics WHERE metric='work_access' AND operation='reconcile'").all().then(r=>r.results))
  .toEqual([{outcome:'success',value:1}]);
 expect((await request(reference)).status).toBe(200);
});

it.each(['approval','access','readable','listed','lag','command','moderation','takedown','rating','owner-change'] as const)(
 'keeps a newer suspended draft fenced on %s conflict',async mode=>{
 const {current,reference,work,network}=await suspendedFixture();
 current.epoch++;
 if(mode==='approval')current.approvedRoleId=crypto.randomUUID();
 if(mode==='access')current.access='unlisted';
 if(mode==='takedown')current.providerRestriction='takedown';
 const original=network.getMockImplementation()!;
 network.mockImplementation(async(input,init)=>{
  const response=await original(input,init);
  if(!String(input).endsWith('/work-access/batch'))return response;
  const {items}=await response.json() as {items:Record<string,unknown>[]};
  if(mode==='readable')items[0].targetReadable=true;
  if(mode==='listed')items[0].listed=true;
  if(mode==='lag')items[0].epoch=2;
  if(mode==='command')await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id='new-command'").run();
  if(mode==='moderation')await env.DB.prepare("UPDATE managed_work_access SET moderation_revision=moderation_revision+1").run();
  if(mode==='rating')await env.DB.prepare("UPDATE cards SET rating='R'").run();
  if(mode==='owner-change')current.providerRestriction='takedown';
  return Response.json({items});
 });
 expect((await request(reference)).status).toBe(404);
 expect(hostGateway.read).not.toHaveBeenCalled();
 const state=await env.DB.prepare('SELECT epoch,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first();
 expect(state).toEqual({epoch:mode==='owner-change'||mode==='rating'?3:2,sync_state:mode==='command'?'changing':'complete',sync_operation_id:mode==='command'?'new-command':null});
});

it('requires a fresh review after moderation even if the provider still advertises restore',async()=>{
 const {card,current,behavior}=await fixture();
 Object.assign(current,{requiresReview:true});
 await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(card.id).run();
 const path='/v1/me/cards/'+card.id+'/visibility';
 expect(await (await request(path)).json()).toMatchObject({workVisibility:{
  requiresReview:true,access:'private',restorable:false,actions:['submit_review'],
 }});
 for(const access of ['public','unlisted']){
  const response=await request(path,'owner',await command(card.id,access));
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({error:'review_required'});
 }
 expect(behavior.commands).toBe(0);
});

it('commits a private projection and invalidates pending submissions only for the matching fence',async()=>{
 const {card,work,source,current}=await fixture();
 current.restorable=false;
 const body=await submissionBody(card.id,source);
 const response=await request('/v1/cards','owner',body);
 expect(response.status,await response.clone().text()).toBe(200);
 const operationId=crypto.randomUUID();
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id=? WHERE work_id=?").bind(operationId,work).run();
 const {privateProjectionStatements}=await import('../src/work-sharing-moderation');
 const project=(id:string)=>env.DB.batch(privateProjectionStatements(env.DB,{
  provider:'arkolink',sourceRoleId:source,workId:work,operationId:id,expectedEpoch:2,epoch:3,restriction:'none',now:Date.now(),
 }));
 await expect(project(crypto.randomUUID())).rejects.toThrow();
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits').first('state')).toBe('prepared');
 await project(operationId);
 expect(await env.DB.prepare('SELECT * FROM managed_work_access').first()).toMatchObject({
  epoch:3,access:'private',requires_review:1,review_epoch_floor:3,sync_state:'complete',sync_operation_id:null,
 });
 expect(await env.DB.prepare('SELECT status FROM cards').first('status')).toBe('unshared');
 expect(await env.DB.prepare('SELECT state FROM work_publication_permits').first('state')).toBe('cancelled');
 expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE submitted_at>1').first('status')).toBe('superseded');
 await expect(project(operationId)).rejects.toThrow();
});

it('keeps moderated works private during an identical resubmission and a withdrawal',async()=>{
 const {card,source,current}=await fixture();
 Object.assign(current,{requiresReview:true});
 await env.DB.prepare("UPDATE managed_work_access SET requires_review=1,review_epoch_floor=2").run();
 await env.DB.prepare("UPDATE cards SET status='unshared'").run();
 const legacy=await request('/v1/cards','owner',{roleId:source,operationId:crypto.randomUUID(),...ratingBody(false)});
 expect(legacy.status).toBe(409);
 expect(await legacy.json()).toMatchObject({error:'review_required'});
 expect(await env.DB.prepare('SELECT count(*) FROM hosting_versions').first('count(*)')).toBe(0);
 const response=await request('/v1/cards','owner',await submissionBody(card.id,source));
 expect(response.status,await response.clone().text()).toBe(200);
 expect(await env.DB.prepare('SELECT status FROM cards').first('status')).toBe('unshared');
 expect(await env.DB.prepare('SELECT epoch,state FROM work_publication_permits').first()).toEqual({epoch:2,state:'prepared'});
 const path='/v1/me/cards/'+card.id+'/visibility';
 expect(await (await request(path)).json()).toMatchObject({workVisibility:{actions:['cancel_review'],review:'pending'}});
 const {targetAccess,...intent}=await command(card.id);
 const cancel=await request(path,'owner',{...intent,action:'cancel_review'});
 expect(cancel.status,await cancel.clone().text()).toBe(200);
 expect(await cancel.json()).toMatchObject({workVisibility:{access:'private',actions:['submit_review'],requiresReview:true}});
 expect(await env.DB.prepare("SELECT requires_review FROM managed_work_access").first('requires_review')).toBe(1);
});

it.each([false,true])('keeps author edits resubmittable until a matching new approval (restored=%s)',async restored=>{
 const {card,source,current,work}=await fixture();
 const operationId=crypto.randomUUID();
 const version=await env.DB.prepare('SELECT approved_version_id FROM cards').first('approved_version_id');
 await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(card.id).run();
 await env.DB.prepare("UPDATE managed_work_access SET access='public',sync_state='changing',sync_operation_id=? WHERE work_id=?").bind(operationId,work).run();
 const {privateProjectionStatements}=await import('../src/work-sharing-moderation');
 await env.DB.batch(privateProjectionStatements(env.DB,{
  provider:'arkolink',sourceRoleId:source,workId:work,operationId,expectedEpoch:2,epoch:3,restriction:'none',now:Date.now(),restored,
 }));
 // Provider requirePrivateReview retires the active approval, preserving the sealed history.
 Object.assign(current,{approvedRoleId:'',requiresReview:true,reviewEpochFloor:3,epoch:3,
  restorable:false,revisionState:'unknown',restoreReason:'restricted'});
 const visibility=()=>request('/v1/me/cards/'+source+'/visibility');
 const ready={workVisibility:{access:'private',requiresReview:true,syncState:'complete',actions:['submit_review']}};
 expect(await (await visibility()).json()).toMatchObject(ready);
 expect(await env.DB.prepare('SELECT approved_role_id FROM managed_work_access').first()).toEqual({approved_role_id:null});
 expect(await env.DB.prepare('SELECT approved_hosted_role_id,approved_version_id FROM cards').first())
  .toEqual({approved_hosted_role_id:null,approved_version_id:version});
 expect((await request('/v1/cards/'+source+'/edit','owner',{})).status).toBe(200);
 vi.mocked(hostGateway.read).mockImplementation(async(_e,_t,id)=>role({roleId:id,authorNumId:11,name:'Edited draft'}));
 current.epoch+=2;
 current.policyRevision='saved-policy-revision';
 expect((await request('/v1/me/card-identities','owner',{roleId:source})).status).toBe(200);
 const reference='/v1/me/cards/'+card.id+'/author-reference';
 expect((await request(reference)).status).toBe(200);
 expect((await request(reference,'reader')).status).toBe(404);
 expect(await (await request('/v1/cards/'+card.id+'?view=0')).json()).toMatchObject({name:'Edited draft'});
 expect(await (await visibility()).json()).toMatchObject(ready);
 const response=await request('/v1/cards','owner',await submissionBody(card.id,source));
 expect(response.status,await response.clone().text()).toBe(200);
 expect(await (await visibility()).json()).toMatchObject({workVisibility:{actions:['cancel_review'],review:'pending'}});
 const v=await env.DB.prepare(`SELECT v.submission_id,v.hosted_revision_id,g.operation_id FROM hosting_versions v
  JOIN work_publication_permits g ON g.version_id=v.version_id`).first<{submission_id:string;hosted_revision_id:string;operation_id:string}>();
 await env.DB.prepare('INSERT INTO work_review_decisions VALUES(?,?)').bind(v!.submission_id,Date.now()).run();
 const {finalizeManagedReview}=await import('../src/work-publication');
 const {workPolicyGateway}=await import('../src/work-policy');
 const receipt={sourceRoleId:source,workId:work,operationId:v!.operation_id,epoch:6,access:'public',restriction:'none',state:'complete',replayed:false} as const;
 const operation=vi.spyOn(workPolicyGateway,'operation').mockResolvedValue(receipt);
 const state=vi.spyOn(workPolicyGateway,'state').mockResolvedValue(receipt);
 await expect(finalizeManagedReview(env,v!.submission_id,'stamp')).rejects.toMatchObject({status:503});
 expect(await env.DB.prepare('SELECT status FROM cards').first('status')).toBe('unshared');
 expect(await env.DB.prepare('SELECT requires_review FROM managed_work_access').first('requires_review')).toBe(1);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_work_publication_failures_total{stage="provider_state",outcome="unavailable"} 1');
 const confirmed={...receipt,requiresReview:false,reviewEpochFloor:3,approvedRoleId:v!.hosted_revision_id};
 operation.mockResolvedValue(confirmed);state.mockResolvedValue(confirmed);
 await finalizeManagedReview(env,v!.submission_id);
 expect(await env.DB.prepare('SELECT * FROM managed_work_access').first()).toMatchObject({access:'public',requires_review:0,review_epoch_floor:3,approved_role_id:v!.hosted_revision_id});
 expect(await env.DB.prepare('SELECT status,approved_hosted_role_id FROM cards').first()).toEqual({status:'approved',approved_hosted_role_id:v!.hosted_revision_id});
});

it('does not hand an active moderation operation to a background or edit fence',async()=>{
 const {card,source,work,behavior}=await fixture();
 const key=crypto.randomUUID();
 await env.DB.prepare(`INSERT INTO moderation_operations(operation_id,provider,source_role_id,work_id,card_id,action,state,intent_hash,created_at,updated_at)
  VALUES(?,'arkolink',?,?,?,'make_private','applying','fixture',1,1)`).bind(key,source,work,card.id).run();
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id=? WHERE work_id=?").bind(key,work).run();
 await reconcileWorkAccess(env,10,work);
 const {fenceManagedWork}=await import('../src/work-fence');
 await expect(fenceManagedWork(env,'arkolink',source,'edit:fixture','cancel')).rejects.toMatchObject({status:503});
 expect(await env.DB.prepare("SELECT sync_operation_id FROM managed_work_access").first('sync_operation_id')).toBe(key);
 expect(behavior.commands).toBe(0);
});

it('hides pre-moderation rejection reasons until the author submits a new version',async()=>{
 const {card,current,source}=await fixture();
 Object.assign(current,{requiresReview:true,reviewEpochFloor:2});
 await env.DB.prepare("UPDATE managed_work_access SET requires_review=1,review_epoch_floor=2,moderation_reason='author note'").run();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,note,submitted_at,decided_at) VALUES(?,?,'arkolink',?,'update','rejected','obsolete',3,4)").bind(crypto.randomUUID(),card.id,source).run();
 const body=await (await request('/v1/me/cards/'+card.id+'/visibility')).json();
 expect(body).toMatchObject({workVisibility:{review:'none',moderationNote:'author note',everPublic:true}});
 expect(JSON.stringify(body)).not.toContain('obsolete');
});

it('rejects edit and publication readback during reviewer deletion before a Provider round-trip',async()=>{
 const {card,source,network}=await fixture();
 const removal=crypto.randomUUID();
 await env.DB.prepare(`INSERT INTO reviewer_card_deletions(removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
  VALUES(?,?,'arkolink',?,'fixture','',0,'restoring',1)`).bind(removal,card.id,source).run();
 try{
  expect((await request('/v1/cards/'+source+'/edit','owner',{})).status).toBe(404);
  expect((await request('/v1/me/cards/'+card.id+'/publication/operations/'+crypto.randomUUID())).status).toBe(404);
  expect(network).not.toHaveBeenCalled();
 }finally{await env.DB.prepare("DELETE FROM reviewer_card_deletions WHERE removal_id=?").bind(removal).run();}
});
